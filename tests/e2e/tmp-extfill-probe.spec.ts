// TEMPORARY diagnostic for the WebKit extended-fill stall on CI (2026-12-13).
// It always passes: the evidence is its lines, printed and also written to
// playwright-report/extfill-probe.txt, which the CI job stores as an artifact.
// Removed again once the cause is known; it is not part of the suite.
import { readFile } from 'node:fs/promises';
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { devices, webkit, type Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { observeListeningOutput } from './fixtures/listening-output';

type ProbeWindow = { __probeContexts: Set<AudioContext> };

async function installProbe(page: Page, say: (line: string) => void): Promise<void> {
 page.on('console', message => { if (message.text().startsWith('PROBE')) say(message.text()); });
 page.on('pageerror', error => say(`PAGEERROR ${error.message}`));
 page.on('crash', () => say('PAGE CRASHED'));
 await page.addInitScript(() => {
  const contexts = new Set<BaseAudioContext>();
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
   if (!contexts.has(this.context)) {
    contexts.add(this.context);
    const context = this.context;
    context.addEventListener('statechange', () => console.log(`PROBE statechange ${context.state} at ${context.currentTime.toFixed(3)}`));
   }
   return Reflect.apply(connect, this, args);
  } as typeof connect;
  Object.assign(window, { __probeContexts: contexts });
  // How much decoded audio the page holds: every buffer it decoded or created.
  const audio = { decoded: 0, decodedBytes: 0, created: 0, createdBytes: 0, encodedBytes: 0, sources: 0 };
  const bytesOf = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4;
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (this: BaseAudioContext, data: ArrayBuffer, ...rest: unknown[]) {
   audio.encodedBytes += data.byteLength;
   const result = Reflect.apply(decode, this, [data, ...rest]) as Promise<AudioBuffer>;
   result?.then?.(buffer => { audio.decoded++; audio.decodedBytes += bytesOf(buffer); }, () => {});
   return result;
  } as typeof decode;
  const create = BaseAudioContext.prototype.createBuffer;
  BaseAudioContext.prototype.createBuffer = function (this: BaseAudioContext, ...args: unknown[]) {
   const buffer = Reflect.apply(create, this, args) as AudioBuffer;
   audio.created++; audio.createdBytes += bytesOf(buffer);
   return buffer;
  } as typeof create;
  const source = BaseAudioContext.prototype.createBufferSource;
  BaseAudioContext.prototype.createBufferSource = function (this: BaseAudioContext) { audio.sources++; return Reflect.apply(source, this, []); } as typeof source;
  setInterval(() => console.log(`PROBE audio decoded=${audio.decoded} decodedMB=${(audio.decodedBytes / 1048576).toFixed(0)} encodedMB=${(audio.encodedBytes / 1048576).toFixed(0)} created=${audio.created} createdMB=${(audio.createdBytes / 1048576).toFixed(0)} sourcesStarted=${audio.sources} rate=${[...contexts][0]?.sampleRate}`), 30_000);
  let fast = 0;
  setInterval(() => { fast++; }, 25);
  let frames = 0;
  const frame = () => { frames++; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  for (const type of ['visibilitychange', 'pagehide', 'pageshow', 'freeze', 'resume']) {
   document.addEventListener(type, () => console.log(`PROBE document ${type} ${document.visibilityState}`));
  }
  for (const type of ['blur', 'focus']) window.addEventListener(type, () => console.log(`PROBE window ${type}`));
  let lastWall = performance.now();
  setInterval(() => {
   const wall = performance.now();
   const position = document.querySelector('[data-testid="listening-position"]');
   const clocks = [...contexts].map(context => `${context.state}:${context.currentTime.toFixed(2)}`).join(',');
   console.log(`PROBE wall=${(wall / 1000).toFixed(1)} gap=${(wall - lastWall).toFixed(0)} ticks25=${fast} raf=${frames} ctx=[${clocks}] bar=${position?.getAttribute('data-bar-index') ?? '-'} status=${position?.querySelector('strong')?.textContent ?? '-'}`);
   lastWall = wall; fast = 0; frames = 0;
  }, 2000);
 });
}


/** One line of evidence: to the console, and to the artifact CI keeps. */
function record(line: string): void {
 console.log(line);
 try { mkdirSync('playwright-report', { recursive: true }); appendFileSync('playwright-report/extfill-probe.txt', `${line}\n`); } catch { /* the console has it */ }
}
const slurp = (file: string) => { try { return readFileSync(file, 'utf8').trim(); } catch (error) { return `!${(error as NodeJS.ErrnoException).code}`; } };
/** Every process whose name matches, with its memory, thread count and CPU ticks. */
function processes(pattern: RegExp) {
 return readdirSync('/proc').filter(name => /^\d+$/.test(name)).map(pid => {
  const comm = slurp(`/proc/${pid}/comm`);
  if (!pattern.test(comm)) return null;
  const status = slurp(`/proc/${pid}/status`);
  const stat = slurp(`/proc/${pid}/stat`).split(') ')[1]?.split(' ') ?? [];
  return { pid: Number(pid), comm, rssMb: Math.round(Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024),
   threads: Number(/Threads:\s+(\d+)/.exec(status)?.[1] ?? 0), ticks: Number(stat[11]) + Number(stat[12]), state: stat[0] };
 }).filter(entry => entry !== null);
}
const WEBKIT = /WebKit|MiniBrowser|WPE|pw_run/i;
function threadsOf(pid: number) {
 let tids: string[] = [];
 try { tids = readdirSync(`/proc/${pid}/task`); } catch { /* gone */ }
 return tids.map(tid => {
  const stat = slurp(`/proc/${pid}/task/${tid}/stat`).split(') ')[1]?.split(' ') ?? [];
  return { tid: Number(tid), comm: slurp(`/proc/${pid}/task/${tid}/comm`), state: stat[0], ticks: Number(stat[11]) + Number(stat[12]),
   syscall: slurp(`/proc/${pid}/task/${tid}/syscall`).split(' ').slice(0, 3).join(' '), wchan: slurp(`/proc/${pid}/task/${tid}/wchan`) };
 });
}
/** What every WebKit thread is doing, and which of them used CPU over three seconds. */
async function inspectHang(say: (line: string) => void): Promise<void> {
 say(`memory: cgroup current=${slurp('/sys/fs/cgroup/memory.current')} max=${slurp('/sys/fs/cgroup/memory.max')} events=${slurp('/sys/fs/cgroup/memory.events').replace(/\n/g, ' ')}`);
 const first = processes(WEBKIT).map(entry => ({ ...entry, threadList: threadsOf(entry.pid) }));
 await new Promise(resolve => setTimeout(resolve, 3000));
 for (const entry of first) {
  const later = new Map(threadsOf(entry.pid).map(thread => [thread.tid, thread]));
  say(`process ${entry.pid} ${entry.comm} state=${entry.state} rss=${entry.rssMb}MB threads=${entry.threads}`);
  const groups = new Map<string, number>();
  for (const thread of entry.threadList) {
   const after = later.get(thread.tid);
   const used = after ? after.ticks - thread.ticks : -1;
   const main = thread.tid === entry.pid;
   if (main || used > 0 || thread.state !== 'S') say(`   ${main ? 'MAIN ' : ''}tid=${thread.tid} "${thread.comm}" state=${thread.state}->${after?.state} cpuTicks/3s=${used} syscall=[${thread.syscall}] wchan=${thread.wchan}`);
   const key = `${thread.comm.replace(/\d+/g, '#')} ${thread.state} sys=${thread.syscall.split(' ')[0]}`;
   groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  say(`   threads by name/state/syscall: ${[...groups].map(([key, count]) => `${count}x ${key}`).join(' | ')}`);
 }
 for (const tool of ['gdb', 'eu-stack', 'pstack', 'strace', 'perf']) {
  try { say(`tool ${tool}: ${execSync(`command -v ${tool}`, { encoding: 'utf8' }).trim()}`); } catch { say(`tool ${tool}: absent`); }
 }
 say(`whoami=${slurp('/proc/self/loginuid')} uid=${process.getuid?.()} ptrace_scope=${slurp('/proc/sys/kernel/yama/ptrace_scope')}`);
}

/** Play the take to its end, or to a stall; report which. Never throws for a stall. */
async function playTake(page: Page, keyboard: 'piano' | 'organ', say: (line: string) => void): Promise<void> {
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 // The choice counts only once the page has hydrated: until then the select takes the value and the app never hears it.
 const select = page.getByTestId('listening-keyboard');
 let attempts = 0;
 await expect(async () => {
  attempts++;
  await select.selectOption(keyboard);
  await page.getByTestId('listening-extended-fill').click();
  await expect(page.locator('text[data-marker-id="listening-cue-52"]')).toHaveText('Fill in 3', { timeout: 2500 });
  expect(await select.inputValue()).toBe(keyboard);
 }).toPass({ timeout: 90_000 });
 say(`KEYBOARD chosen=${await select.inputValue()} after ${attempts} attempt(s)`);
 await page.getByTestId('listening-play').click();
 await page.getByTestId('listening-status').filter({ hasText: 'Playing' }).waitFor({ timeout: 90_000 });
 const read = () => page.evaluate(() => {
  const contexts = [...(window as unknown as ProbeWindow).__probeContexts];
  const position = document.querySelector('[data-testid="listening-position"]');
  return { clocks: contexts.map(context => ({ state: context.state, time: context.currentTime })),
   status: position?.querySelector('strong')?.textContent ?? '', bar: position?.getAttribute('data-bar-index') ?? '' };
 });
 let previous = await read();
 let unchanged = 0;
 let lastMemory = 0;
 for (;;) {
  await new Promise(resolve => setTimeout(resolve, 2000));
  if (Date.now() - lastMemory > 10_000) {
   lastMemory = Date.now();
   const stat = slurp('/sys/fs/cgroup/memory.stat');
   const mb = (name: string) => Math.round(Number(new RegExp(`^${name} (\\d+)`, 'm').exec(stat)?.[1] ?? 0) / 1048576);
   const meminfo = slurp('/proc/meminfo');
   const kb = (name: string) => Math.round(Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1] ?? 0) / 1024);
   say(`MEM cgroup=${Math.round(Number(slurp('/sys/fs/cgroup/memory.current')) / 1048576)}MB anon=${mb('anon')} file=${mb('file')} inactive_file=${mb('inactive_file')} active_file=${mb('active_file')} shmem=${mb('shmem')} | host total=${kb('MemTotal')} available=${kb('MemAvailable')} | ` +
    processes(/WPE|MiniBrowser|chrome|headless_shell|ffmpeg|node/i).filter(entry => entry.rssMb >= 150).map(entry => `${entry.comm}:${entry.pid}=${entry.rssMb}MB`).join(' '));
  }
  const now = await Promise.race([read(), new Promise<null>(resolve => setTimeout(() => resolve(null), 10_000))]);
  if (now === null) {
   say(`HUNG: the page did not answer an evaluate within 10 s (last: status="${previous.status}" bar=${previous.bar})`);
   await inspectHang(say);
   return;
  }
  if (now.status !== 'Playing' && now.status !== 'Letting the last chord ring') { say(`ENDED status="${now.status}" bar=${now.bar}`); return; }
  unchanged = now.status === 'Playing' && now.bar === previous.bar ? unchanged + 2 : 0;
  previous = now;
  if (unchanged < 14) continue;
  say(`STALLED bar=${now.bar} clocks=${JSON.stringify(now.clocks)}`);
  await page.waitForTimeout(1500);
  say(`STALLED +1.5s clocks=${JSON.stringify((await read()).clocks)}`);
  // What the player itself recorded, before anything is disturbed.
  try {
   await page.getByTestId('listening-stop').click();
   say(`after Stop: status="${(await read()).status}"`);
   await page.locator('details.take-notes > summary').click();
   const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), page.getByTestId('listening-export').click()]);
   const take = JSON.parse(await readFile((await download.path())!, 'utf8')).playback;
   const dispatches: { status: string; audioTime: number; diagnostic?: unknown }[] = take.provenance?.dispatches ?? [];
   const count: Record<string, number> = {};
   for (const entry of dispatches) count[entry.status] = (count[entry.status] ?? 0) + 1;
   const played = dispatches.filter(entry => entry.status === 'played').map(entry => entry.audioTime);
   say(`EXPORT status=${take.status} error=${take.error} start=${take.startAudioTime} audioTime=${take.audioTime} barIndex=${take.barIndex} ` +
    `session=${take.provenance?.sessionStatus} committedBars=${take.provenance?.committedBars}/${take.provenance?.totalBars} ` +
    `dispatches=${JSON.stringify(count)} lastPlayedAt=${played.length ? Math.max(...played) : '-'} ` +
    `firstNotPlayed=${JSON.stringify(dispatches.find(entry => entry.status !== 'played') ?? null)} ` +
    `lastTimings=${JSON.stringify((take.provenance?.renderTimings ?? []).slice(-3))}`);
  } catch (error) { say(`EXPORT failed: ${String(error).slice(0, 300)}`); }
  // Is it this context, or audio in the whole page? Does a suspend/resume wake it?
  try {
   const detail = await page.evaluate(async () => {
    const contexts = [...(window as unknown as ProbeWindow).__probeContexts];
    const before = contexts.map(context => ({ state: context.state, time: context.currentTime, rate: context.sampleRate }));
    const fresh = new AudioContext();
    const oscillator = fresh.createOscillator();
    oscillator.connect(fresh.destination); oscillator.start();
    const freshStart = fresh.currentTime;
    await new Promise(resolve => setTimeout(resolve, 1500));
    const freshAfter = { state: fresh.state, advanced: fresh.currentTime - freshStart };
    const resumed: unknown[] = [];
    for (const context of contexts) {
     const start = context.currentTime;
     try { await context.suspend(); await context.resume(); } catch (error) { resumed.push(String(error)); continue; }
     await new Promise(resolve => setTimeout(resolve, 1500));
     resumed.push({ state: context.state, advanced: context.currentTime - start });
    }
    return { before, freshAfter, resumed };
   });
   say(`AFTERWARDS ${JSON.stringify(detail)}`);
  } catch (error) { say(`AFTERWARDS failed: ${String(error).slice(0, 300)}`); }
  return;
 }
}

test.describe.configure({ mode: 'serial' });
for (const round of [1, 2, 3, 4, 5, 6]) {
 test(`probe: Chromium and WebKit play the extended-fill take side by side, round ${round}`, async ({ page }, info) => {
  requireRealtimeAudio(page);
  test.skip(info.project.name !== 'chromium', 'This probe launches its own WebKit beside the Chromium page.');
  test.setTimeout(420_000);
  const t0 = Date.now();
  const sayAs = (tag: string) => (line: string) => record(`${((Date.now() - t0) / 1000).toFixed(1)}s r${round} ${tag} ${line}`);
  const stderr: string[] = [];
  const debugGStreamer = false;
  const noPressureMonitor = round > 4;
  record(`node: cpus=${slurp('/sys/fs/cgroup/cpu.max')} memory.max=${slurp('/sys/fs/cgroup/memory.max')} MemTotal=${/MemTotal:\s+(\d+)/.exec(slurp('/proc/meminfo'))?.[1]}kB CI=${process.env.CI ?? ''}`);
  record(`r${round}: WebKit pressure monitor ${noPressureMonitor ? 'DISABLED' : 'on'}`);
  const browser = await webkit.launch({
   // The Chromium project's launch flags are not WebKit's.
   args: [],
   ...(noPressureMonitor ? { env: { ...process.env, WEBKIT_DISABLE_MEMORY_PRESSURE_MONITOR: '1' } as Record<string, string> } : {}),
   logger: { isEnabled: name => name === 'browser', log: (_name, _severity, message) => {
    const line = `${((Date.now() - t0) / 1000).toFixed(1)}s ${String(message).slice(0, 400)}`;
    stderr.push(line); if (stderr.length > 400) stderr.shift();
   } }
  });
  try {
   const context = await browser.newContext({ ...devices['Desktop Safari'], baseURL: info.project.use.baseURL,
    recordVideo: { dir: info.outputPath('webkit-video') } });
   const safari = await context.newPage();
   await installProbe(safari, sayAs('webkit'));
   await installProbe(page, sayAs('chromium'));
   await Promise.all([
    playTake(page, 'piano', sayAs('chromium')),
    playTake(safari, 'organ', sayAs('webkit'))
   ]);
   await context.close();
  } finally {
   record(`r${round} END memory: peak=${Math.round(Number(slurp('/sys/fs/cgroup/memory.peak')) / 1048576)}MB max=${slurp('/sys/fs/cgroup/memory.max')} swap=${slurp('/sys/fs/cgroup/memory.swap.current')} events=${slurp('/sys/fs/cgroup/memory.events').replace(/\n/g, ' ')} pressure=${slurp('/sys/fs/cgroup/memory.pressure').replace(/\n/g, ' | ')}`);
   await browser.close();
   console.log(`r${round} webkit browser log (${stderr.length} lines kept, GST_DEBUG ${debugGStreamer ? 'on' : 'off'}):\n${stderr.slice(-120).join('\n')}`);
  }
 });
}
