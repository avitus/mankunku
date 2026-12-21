import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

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
 * The profile is Chromium's (CDP); the stalls and late sounds are read on any
 * engine. The sandbox is not the player's machine: the place of a stall in
 * the bar and what runs in it are the findings, its length is not.
 */

const RUN_SECONDS = 150;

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
			let last = performance.now();
			setInterval(() => {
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

		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		const cdp = profiled ? await page.context().newCDPSession(page) : null;
		await cdp?.send('Profiler.enable');
		await cdp?.send('Profiler.setSamplingInterval', { interval: 500 });
		await cdp?.send('Profiler.start');
		const markerPerf = await page.evaluate(() => (window as unknown as { __syncMarker: () => number }).__syncMarker());
		await page.locator('[data-tour="play-button"]').click();
		await page.waitForTimeout(RUN_SECONDS * 1000);
		const profile: Profile = cdp
			? ((await cdp.send('Profiler.stop')) as unknown as { profile: Profile }).profile
			: { nodes: [], startTime: 0 };
		const log = await page.evaluate(() => (window as unknown as { __sched: { starts: number[][]; gaps: number[][] } }).__sched);

		// ── Clocks ──────────────────────────────────────────────────
		// Starts on the app's context carry a future time; the mock microphone's
		// oscillator starts at zero on a context of its own.
		const starts = log.starts.filter(([, when]) => when > 0);
		const offsets = starts.map(([, , now, perf]) => now - perf / 1000).sort((a, b) => a - b);
		const perfToAudio = (perf: number): number => perf / 1000 + offsets[Math.floor(offsets.length / 2)];
		const firstKick = starts.find(([kind]) => kind === 1)?.[1] ?? starts[0][1];
		/** Beat of the bar, 1-based, at an audio-clock time. */
		const beatAt = (audio: number): number => {
			const inBar = (((audio - firstKick) % BAR) + BAR) % BAR;
			return Math.round((inBar / BEAT + 1) * 100) / 100;
		};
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
		const profileToPerf = (micros: number): number => (micros - sampleTimes[markerIndex]) / 1000 + markerPerf;

		const maps = new Map<string, TraceMap | null>();
		const mapFor = async (url: string): Promise<TraceMap | null> => {
			if (!maps.has(url)) {
				const response = url.startsWith('http') ? await page.request.get(`${url}.map`).catch(() => null) : null;
				maps.set(url, response?.ok() ? new TraceMap(await response.text()) : null);
			}
			return maps.get(url) ?? null;
		};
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
			late, stalls: stalls.sort((a, b) => a.audio - b.audio)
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
