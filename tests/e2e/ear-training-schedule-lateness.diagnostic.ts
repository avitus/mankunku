import { readFile } from 'node:fs/promises';
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { coveredMs } from './fixtures/covered-time';

/**
 * Where in the bar the page's main thread stalls during an Ear Training run,
 * what runs in each stall, and which sounds were handed to the audio clock
 * after their time had passed.
 *
 * Tone hands each event to Web Audio about a tenth of a second ahead. A main
 * thread that is busy for longer than that hands the next events over late,
 * and a late click or drum hit sounds when it is handed over: a stutter.
 *
 * Every `start(when)` on a source node is logged with the audio clock at the
 * call; a 5 ms interval logs the stalls; the CPU profile names what ran in
 * them (the diagnostics build carries source maps). The metronome's kick is
 * an oscillator, so its starts give the downbeats.
 *
 * The census works on every engine: each timer, animation-frame, event and
 * message callback is wrapped and logged, a stall is put down to the callbacks
 * that began in it, and a timer in a worker says whether the machine, and not
 * the page's thread, was what stood still.
 *
 * The profile is Chromium's (CDP); the stalls and late sounds are read on any
 * engine. The sandbox is not the player's machine: the place of a stall in
 * the bar and what runs in it are the findings, its length is not.
 */

const RUN_SECONDS = 150;

/**
 * How often, and for how long in all, the kernel held this container's
 * processes back for using up its CPU allowance (cgroup v2 `cpu.stat`). The
 * sandbox runs with two CPUs; a browser that paints in software can spend
 * more than that in a burst, and every thread of every process then stands
 * still until the next 100 ms period. Null where the file is not there.
 */
async function cpuThrottling(): Promise<{ periods: number; throttled: number; throttledMs: number } | null> {
	const text = await readFile('/sys/fs/cgroup/cpu.stat', 'utf8').catch(() => null);
	if (!text) return null;
	/** One counter of `cpu.stat` by name; NaN where the file has no such line. */
	const field = (name: string): number => Number(new RegExp(`^${name} (\\d+)`, 'm').exec(text)?.[1] ?? Number.NaN);
	return { periods: field('nr_periods'), throttled: field('nr_throttled'), throttledMs: Math.round(field('throttled_usec') / 1000) };
}

interface CallFrame { functionName: string; url: string; lineNumber: number; columnNumber: number }
interface ProfileNode { id: number; callFrame: CallFrame; children?: number[] }
interface Profile { nodes: ProfileNode[]; startTime: number; samples?: number[]; timeDeltas?: number[] }

for (const [backing, TEMPO] of [[true, 100], [true, 132], [false, 100]] as const) {
	const BEAT = 60 / TEMPO;
	const BAR = 4 * BEAT;
	test(`ear training: main-thread stalls and late sounds, backing ${backing ? 'on' : 'off'}, ${TEMPO} BPM`, async ({ page, browserName }) => {
		// The CPU profile is CDP: Chromium names what ran in a stall, the other
		// engines report the stalls and the late sounds alone.
		const profiled = browserName === 'chromium';
		test.setTimeout(400_000);

		await seedStorage(page, {
			settings: {
				...SETTINGS_ONBOARDED, defaultTempo: TEMPO, metronomeEnabled: true, backingTrackEnabled: backing,
				tonalityOverride: { key: 'C', scaleType: 'major' }
			},
			'tour-state': TOUR_DISMISSED
		});
		await installAudioMock(page, { fixturePath: '2026-09-18-blues-curl-up.wav', pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page);
		await page.addInitScript(() => {
			const log = { starts: [] as number[][], gaps: [] as number[][] };
			Object.assign(window, { __sched: log });
			type Start = (this: AudioScheduledSourceNode, when?: number, ...rest: unknown[]) => void;
			/** Log every start of this kind of source with the audio clock at the call. */
			const patch = (ctor: { prototype: { start: Start } } | undefined, kind: number): void => {
				if (!ctor) return;
				const start = ctor.prototype.start;
				ctor.prototype.start = function (when, ...rest) {
					log.starts.push([kind, when ?? 0, this.context.currentTime, performance.now()]);
					return start.call(this, when, ...rest);
				};
			};
			patch(window.AudioBufferSourceNode as never, 0);
			patch(window.OscillatorNode as never, 1);
			// ── Callback census: what the page ran, on any engine ──────
			// Every timer, animation-frame, event and message callback is logged
			// with its start and its own length. A stall is then put down to the
			// callbacks that began in it; time they do not account for is their
			// promise continuations, or the browser's own work.
			const nativeInterval = window.setInterval.bind(window);
			const census = { labels: [] as string[], calls: [] as number[][] };
			Object.assign(window, { __census: census });
			const labelIds = new Map<string, number>();
			/** A callback's identity: what it was registered as, its name, the start of its source. */
			const labelOf = (kind: string, fn: (...args: never[]) => unknown): number => {
				const label = `${kind}|${fn.name}|${String(fn).slice(0, 160)}`;
				if (!labelIds.has(label)) { labelIds.set(label, census.labels.length); census.labels.push(label); }
				return labelIds.get(label)!;
			};
			const wrapped = new WeakMap<object, Map<string, unknown>>();
			/** The same callback, logging each run; one wrapper per callback and kind so removal still finds it. */
			const timed = <F>(kind: string, fn: F): F => {
				if (typeof fn !== 'function') return fn;
				const byKind = wrapped.get(fn) ?? new Map<string, unknown>();
				wrapped.set(fn, byKind);
				if (!byKind.has(kind)) {
					const id = labelOf(kind, fn as never);
					byKind.set(kind, function (this: unknown, ...args: unknown[]) {
						const began = performance.now();
						try { return (fn as (...a: unknown[]) => unknown).apply(this, args); }
						finally { census.calls.push([id, began, performance.now() - began]); }
					});
				}
				return byKind.get(kind) as F;
			};
			const raf = window.requestAnimationFrame.bind(window);
			window.requestAnimationFrame = (callback) => raf(timed('frame', callback));
			const timeout = window.setTimeout.bind(window);
			window.setTimeout = ((callback: TimerHandler, ...rest: unknown[]) =>
				timeout(timed('timeout', callback), ...(rest as []))) as typeof window.setTimeout;
			window.setInterval = ((callback: TimerHandler, ...rest: unknown[]) =>
				nativeInterval(timed('interval', callback), ...(rest as []))) as typeof window.setInterval;
			const add = EventTarget.prototype.addEventListener;
			const remove = EventTarget.prototype.removeEventListener;
			EventTarget.prototype.addEventListener = function (type, listener, options) {
				return add.call(this, type, timed(`on ${type}`, listener), options);
			};
			EventTarget.prototype.removeEventListener = function (type, listener, options) {
				return remove.call(this, type, timed(`on ${type}`, listener), options);
			};
			// Tone's clock and the audio worklets speak through `onmessage`.
			for (const [name, proto] of [['worker', window.Worker?.prototype], ['port', window.MessagePort?.prototype]] as const) {
				const slot = proto && Object.getOwnPropertyDescriptor(proto, 'onmessage');
				if (!proto || !slot?.set) continue;
				Object.defineProperty(proto, 'onmessage', {
					...slot,
					/** Store the handler through the native setter, wrapped so each message it handles is logged. */
					set(handler) { slot.set!.call(this, timed(`${name} message`, handler)); }
				});
			}
			// A worker's own timer: if IT stalls, the machine was short of CPU or
			// the engine held timers back, and the page's thread is not to blame.
			const heartbeat = new Worker(URL.createObjectURL(new Blob([`
				let last = performance.now(); const gaps = [];
				setInterval(() => {
					const now = performance.now();
					if (now - last > 25) gaps.push([performance.timeOrigin + last, performance.timeOrigin + now]);
					last = now;
				}, 5);
				onmessage = () => postMessage(gaps);
			`], { type: 'text/javascript' })));
			Object.assign(window, {
				__workerGaps: () => new Promise<number[][]>((resolve) => {
					add.call(heartbeat, 'message', ((event: MessageEvent<number[][]>) =>
						resolve(event.data.map(([from, to]) => [from - performance.timeOrigin, to - performance.timeOrigin]))) as EventListener);
					heartbeat.postMessage(0);
				})
			});

			let last = performance.now();
			nativeInterval(() => {
				const now = performance.now();
				if (now - last > 25) log.gaps.push([last, now]);
				last = now;
			}, 5);
			Object.assign(window, {
				__syncMarker: function __syncMarker(): number {
					const t = performance.now();
					while (performance.now() - t < 60) { /* a stretch the profile can find */ }
					return t;
				}
			});
		});

		// The scripts the page loaded: a census label is the start of a callback's
		// source, and finding it in a script places it in a source file.
		const scripts = new Set<string>();
		page.on('response', (response) => { if (/\.js(\?|$)/.test(response.url())) scripts.add(response.url()); });
		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		const cdp = profiled ? await page.context().newCDPSession(page) : null;
		await cdp?.send('Profiler.enable');
		await cdp?.send('Profiler.setSamplingInterval', { interval: 500 });
		await cdp?.send('Profiler.start');
		const markerPerf = await page.evaluate(() => (window as unknown as { __syncMarker: () => number }).__syncMarker());
		const throttlingBefore = await cpuThrottling();
		await page.locator('[data-tour="play-button"]').click();
		await page.waitForTimeout(RUN_SECONDS * 1000);
		const throttlingAfter = await cpuThrottling();
		/** Over the run: periods in which the container was held back, and for how long. */
		const cpuHeldBack = throttlingBefore && throttlingAfter && {
			periods: throttlingAfter.periods - throttlingBefore.periods,
			throttled: throttlingAfter.throttled - throttlingBefore.throttled,
			throttledMs: throttlingAfter.throttledMs - throttlingBefore.throttledMs
		};
		const profile: Profile = cdp
			? ((await cdp.send('Profiler.stop')) as unknown as { profile: Profile }).profile
			: { nodes: [], startTime: 0 };
		const log = await page.evaluate(() => (window as unknown as { __sched: { starts: number[][]; gaps: number[][] } }).__sched);
		const census = await page.evaluate(() => (window as unknown as { __census: { labels: string[]; calls: number[][] } }).__census);
		const workerGaps = await page.evaluate(() => (window as unknown as { __workerGaps: () => Promise<number[][]> }).__workerGaps());

		// ── Clocks ──────────────────────────────────────────────────
		// Starts on the app's context carry a future time; the mock microphone's
		// oscillator starts at zero on a context of its own.
		const starts = log.starts.filter(([, when]) => when > 0);
		const offsets = starts.map(([, , now, perf]) => now - perf / 1000).sort((a, b) => a - b);
		/** A `performance.now()` time as audio-clock seconds, by the median offset between the two clocks over the logged starts. */
		const perfToAudio = (perf: number): number => perf / 1000 + offsets[Math.floor(offsets.length / 2)];
		const firstKick = starts.find(([kind]) => kind === 1)?.[1] ?? starts[0][1];
		/** Beat of the bar, 1-based, at an audio-clock time. */
		const beatAt = (audio: number): number => {
			const inBar = (((audio - firstKick) % BAR) + BAR) % BAR;
			return Math.round((inBar / BEAT + 1) * 100) / 100;
		};
		/** Bar number at an audio-clock time, counted from zero at the first kick. */
		const barAt = (audio: number): number => Math.floor((audio - firstKick) / BAR);

		// ── The profile on the page's clock ─────────────────────────
		const byId = new Map(profile.nodes.map((node) => [node.id, node]));
		const parent = new Map<number, number>();
		for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
		const sampleTimes: number[] = [];
		let clock = profile.startTime;
		for (const delta of profile.timeDeltas ?? []) { clock += delta; sampleTimes.push(clock); }
		const samples = profile.samples ?? [];
		const markerIndex = samples.findIndex((id) => byId.get(id)?.callFrame.functionName === '__syncMarker');
		if (profiled) expect(markerIndex, 'the sync marker must be in the profile').toBeGreaterThanOrEqual(0);
		/** A profile timestamp in microseconds as `performance.now()` ms, lined up on the sync marker both clocks saw. */
		const profileToPerf = (micros: number): number => (micros - sampleTimes[markerIndex]) / 1000 + markerPerf;

		const maps = new Map<string, TraceMap | null>();
		/** A script's source map, fetched once from `<url>.map` and kept; null where the address is not http or no map answers. */
		const mapFor = async (url: string): Promise<TraceMap | null> => {
			if (!maps.has(url)) {
				const response = url.startsWith('http') ? await page.request.get(`${url}.map`).catch(() => null) : null;
				maps.set(url, response?.ok() ? new TraceMap(await response.text()) : null);
			}
			return maps.get(url) ?? null;
		};
		/** A profile frame as `function @ file:line`: in the original source where a map places it, else in the built script. */
		const label = async (frame: CallFrame): Promise<string> => {
			const map = await mapFor(frame.url);
			const at = map && originalPositionFor(map, { line: frame.lineNumber + 1, column: frame.columnNumber });
			if (at?.source) return `${at.name ?? frame.functionName ?? '?'} @ ${at.source.replace(/^.*\/(src|node_modules)\//, '$1/')}:${at.line}`;
			return `${frame.functionName || '(anonymous)'} @ ${frame.url.replace(/^.*\//, '')}:${frame.lineNumber}`;
		};

		// ── Each stall: where in the bar, and what ran ─────────────
		const stalls = [];
		for (const [from, to] of log.gaps) {
			const inclusive = new Map<number, number>();
			const self = new Map<number, number>();
			for (let i = 0; i < samples.length; i++) {
				const perf = profileToPerf(sampleTimes[i]);
				if (perf < from || perf > to) continue;
				const micros = profile.timeDeltas?.[i + 1] ?? 500;
				self.set(samples[i], (self.get(samples[i]) ?? 0) + micros);
				for (let id: number | undefined = samples[i]; id !== undefined; id = parent.get(id)) {
					inclusive.set(id, (inclusive.get(id) ?? 0) + micros);
				}
			}
			/** The `count` profile nodes with the most time in this stall, `(root)` and `(program)` left out, as `ms  label` rows. */
			const top = async (times: Map<number, number>, count: number): Promise<string[]> => {
				const rows = [...times].sort((a, b) => b[1] - a[1])
					.filter(([id]) => !['(root)', '(program)'].includes(byId.get(id)!.callFrame.functionName)).slice(0, count);
				return Promise.all(rows.map(async ([id, micros]) => `${Math.round(micros / 1000)} ms  ${await label(byId.get(id)!.callFrame)}`));
			};
			const audio = perfToAudio(from);
			stalls.push({
				ms: Math.round(to - from), bar: barAt(audio), beat: beatAt(audio), audio: Math.round(audio * 1000) / 1000,
				inclusive: await top(inclusive, 25), self: await top(self, 10)
			});
		}

		// ── The census: each stall put down to the callbacks that began in it ──
		const sources = new Map<string, string>();
		for (const url of scripts) {
			const response = await page.request.get(url).catch(() => null);
			if (response?.ok()) sources.set(url, await response.text());
		}
		/** Where a callback's source text sits: `kind name @ file:line`. */
		const placeLabel = async (raw: string): Promise<string> => {
			const [kind, name, ...rest] = raw.split('|');
			const text = rest.join('|');
			if (text.length > 12 && !text.includes('[native code]')) {
				for (const [url, source] of sources) {
					const at = source.indexOf(text);
					if (at < 0) continue;
					const before = source.slice(0, at).split('\n');
					const map = await mapFor(url);
					const original = map && originalPositionFor(map, { line: before.length, column: before[before.length - 1].length });
					if (original?.source) return `${kind} ${name || original.name || ''} @ ${original.source.replace(/^.*\/(src|node_modules)\//, '$1/')}:${original.line}`;
					return `${kind} ${name} @ ${url.replace(/^.*\//, '')}`;
				}
			}
			return `${kind} ${name} ${text.slice(0, 50).replace(/\s+/g, ' ')}`;
		};
		const calls = census.calls.slice().sort((a, b) => a[1] - b[1]);
		const blame = new Map<number, { stalls: number; ms: number; longest: number }>();
		let unaccounted = 0;
		let stalledMs = 0;
		const samples_: { ms: number; beat: number; ran: string[]; unaccountedMs: number }[] = [];
		for (const [from, to] of log.gaps) {
			// A callback that began before the stall and ran into it counts too.
			const during = calls.filter(([, began, length]) => began < to && began + length > from - 1 && began > from - 200);
			// A callback can run inside another, so the spans are merged before they are measured.
			const own = coveredMs(from, to, during.map(([, began, length]) => [began, length] as const));
			stalledMs += to - from;
			unaccounted += Math.max(0, to - from - own);
			const worst = during.slice().sort((a, b) => b[2] - a[2])[0];
			if (worst) {
				const entry = blame.get(worst[0]) ?? { stalls: 0, ms: 0, longest: 0 };
				entry.stalls++; entry.ms += worst[2]; entry.longest = Math.max(entry.longest, worst[2]);
				blame.set(worst[0], entry);
			}
			if (samples_.length < 12 && perfToAudio(from) > firstKick + BAR) {
				samples_.push({
					ms: Math.round(to - from), beat: beatAt(perfToAudio(from)), unaccountedMs: Math.round(Math.max(0, to - from - own)),
					ran: await Promise.all(during.filter(([, , length]) => length >= 3).sort((a, b) => b[2] - a[2]).slice(0, 4)
						.map(async ([id, , length]) => `${Math.round(length)} ms ${await placeLabel(census.labels[id])}`))
				});
			}
		}
		// Every callback by the time it took in all, stalled or not.
		const totals = new Map<number, { runs: number; ms: number; longest: number; over16: number }>();
		for (const [id, , length] of calls) {
			const entry = totals.get(id) ?? { runs: 0, ms: 0, longest: 0, over16: 0 };
			entry.runs++; entry.ms += length; entry.longest = Math.max(entry.longest, length);
			if (length > 16) entry.over16++;
			totals.set(id, entry);
		}
		const loopGaps = log.gaps.filter(([from]) => perfToAudio(from) > firstKick + BAR);
		const censusReport = {
			stalls: log.gaps.length, stalledMs: Math.round(stalledMs), unaccountedMs: Math.round(unaccounted),
			stallsInLoop: loopGaps.length, longestInLoop: Math.round(Math.max(0, ...loopGaps.map(([from, to]) => to - from))),
			workerStalls: workerGaps.length, workerLongest: Math.round(Math.max(0, ...workerGaps.map(([from, to]) => to - from))),
			// How many of the page's stalls a worker's timer stalled through as well.
			stallsSharedWithWorker: log.gaps.filter(([from, to]) => workerGaps.some(([a, b]) => a < to && b > from)).length,
			cpuHeldBack,
			blamed: await Promise.all([...blame].sort((a, b) => b[1].stalls - a[1].stalls).slice(0, 8).map(async ([id, entry]) =>
				`${entry.stalls} stalls, longest ${Math.round(entry.longest)} ms: ${await placeLabel(census.labels[id])}`)),
			busiest: await Promise.all([...totals].sort((a, b) => b[1].ms - a[1].ms).slice(0, 10).map(async ([id, entry]) =>
				`${Math.round(entry.ms)} ms in ${entry.runs} runs, ${entry.over16} over 16 ms, longest ${Math.round(entry.longest)}: ${await placeLabel(census.labels[id])}`)),
			samples: samples_
		};
		console.log(`schedule census (${browserName}, backing ${backing ? 'on' : 'off'}, ${TEMPO}): ${JSON.stringify(censusReport, null, 1)}`);

		// ── Sounds handed over late ────────────────────────────────
		const late = starts.filter(([, when, now]) => when < now).map(([kind, when, now]) => ({
			kind: kind === 1 ? 'oscillator' : 'buffer', lateMs: Math.round((now - when) * 1000), bar: barAt(when), beat: beatAt(when)
		}));
		const margins = starts.map(([, when, now]) => when - now).sort((a, b) => a - b);
		const summary = {
			backing, tempo: TEMPO, starts: starts.length,
			marginMs: {
				min: Math.round(margins[0] * 1000), p1: Math.round(margins[Math.floor(margins.length * 0.01)] * 1000),
				median: Math.round(margins[Math.floor(margins.length / 2)] * 1000)
			},
			late, stalls: profiled ? stalls.sort((a, b) => a.audio - b.audio) : stalls.length
		};
		console.log(`schedule lateness (${browserName}, backing ${backing ? 'on' : 'off'}, ${TEMPO}): ${JSON.stringify(summary)}`);
		// Sounds started in each bar. The band loops between calls, so a bar
		// with fewer than the bar before it, in the bars after a call's own, is
		// a bar that lost a hit.
		const perBar: number[] = [];
		for (const [, when] of starts) {
			const bar = Math.floor((when - firstKick + 0.01) / BAR);
			if (bar >= 0) perBar[bar] = (perBar[bar] ?? 0) + 1;
		}
		console.log(`schedule bars (${browserName}, backing ${backing ? 'on' : 'off'}, ${TEMPO}): ${JSON.stringify(Array.from(perBar, (n) => n ?? 0))}`);
		await test.info().attach(`schedule-lateness-backing-${backing ? 'on' : 'off'}-${TEMPO}`, {
			body: JSON.stringify({ summary, starts }, null, 1), contentType: 'application/json'
		});
		expect(starts.length).toBeGreaterThan(20);
	});
}
