import { mkdir, writeFile } from 'node:fs/promises';
import { encodeWavMono16 } from '$lib/audio/wav';
import { describe, expect, it, vi } from 'vitest';
import { createSoloListener, type SoloListenerOptions, type SoloListenerDependencies } from '$lib/audio/solo-listener';
import { createSoloObserver, type SoloObservationFrame, type SoloObservationWindow, type SoloObserver } from '$lib/audio/solo-observer';
import { buildSchedule, type BackingTrackSchedule } from '$lib/audio/backing-track-schedule';
import { PitchDetector } from 'pitchy';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar } from '$lib/audio/backing-rolling';
import { createRollingSession } from '$lib/audio/backing-rolling-session';
import { BACKING_LAB_PRESETS } from '$lib/audio/backing-lab-presets';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { renderSyntheticSax, syntheticSoloBars, syntheticSoloScore, syntheticSoloTempo } from '$lib/musicality/synthetic-sax';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}


function stream() {
	const track = { kind: 'audio', readyState: 'live', enabled: true, muted: false, stop: vi.fn() };
	return {
		track,
		value: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
	};
}

function harness(extra: Partial<SoloListenerOptions> = {}, dependencies: Partial<SoloListenerDependencies> = {}, pcm?: Float32Array) {
	const pendingFrames = new Map<number, FrameRequestCallback>();
	let nextId = 0;
	let playing = false;
	let amplitude = 0.1;
	const context = { currentTime: 100, sampleRate: 48_000, state: 'running' };
	const sources: { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
	const analysers: { fftSize: number; smoothingTimeConstant: number; getFloatTimeDomainData: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
	const audioContext = {
		...context,
		createMediaStreamSource: vi.fn(() => {
			const node = { connect: vi.fn(), disconnect: vi.fn() };
			sources.push(node);
			return node;
		}),
		createAnalyser: vi.fn(() => {
			const node = {
				fftSize: 2048, smoothingTimeConstant: 0.8,
				getFloatTimeDomainData: vi.fn((buffer: Float32Array) => {
					if (pcm) {
						// Match the live analyser's trailing window. No samples after the clock read.
						const end = Math.round((audioContext.currentTime - 100) * context.sampleRate);
						const start = end - buffer.length;
						buffer.fill(0);
						if (end > 0) buffer.set(pcm.subarray(Math.max(start, 0), end), Math.max(0, -start));
						return;
					}
					for (let i = 0; i < buffer.length; i++) buffer[i] = amplitude * Math.sin(2 * Math.PI * 440 * i / 48_000);
				}), disconnect: vi.fn()
			};
			analysers.push(node);
			return node;
		})
	};
	const captures: ReturnType<typeof stream>[] = [];
	const getUserMedia = vi.fn(async () => {
		const owned = stream(); captures.push(owned); return owned.value;
	});
	const observers: { frames: SoloObservationFrame[]; finish: ReturnType<typeof vi.fn>; handle: SoloObserver }[] = [];
	const createObserver = vi.fn(() => {
		const frames: SoloObservationFrame[] = [];
		const windows: SoloObservationWindow[] = [];
		const complete = (time: number) => {
			const added: SoloObservationWindow[] = [];
			for (let bar = windows.length; bar < Math.min(4, Math.floor(time / 2)); bar++) {
				const window = Object.freeze({ barIndex: bar, availableAtSeconds: time }) as SoloObservationWindow;
				windows.push(window); added.push(window);
			}
			return Object.freeze(added);
		};
		const finish = vi.fn(complete);
		const handle: SoloObserver = {
			push(frame) { frames.push(frame); return complete(frame.timeSeconds); },
			finish, snapshot: () => Object.freeze([...windows]), preview: () => undefined
		};
		observers.push({ frames, finish, handle });
		return handle;
	});
	const onWindow = vi.fn();
	const onComplete = vi.fn();
	const getPositionSeconds = vi.fn((time: number) => playing ? time - 100 : null);
	const schedule = buildSchedule([{ time: '192i', midi: 69, duration: 0.5 }], [], [{ time: '192i' }], 0, 192, 120);
	const createDetector = vi.fn(async () => ({ findPitch: () => [440, 0.99] as [number, number] }) as never);
	const listener = createSoloListener({
		sessionId: 'owned-lab-take', tempo: 120, beatsPerBar: 4, totalBars: 4,
		getPositionSeconds, getBackingSchedule: () => schedule, onWindow, onComplete, ...extra
	}, {
		initAudio: async () => audioContext as unknown as AudioContext,
		getUserMedia, createDetector, createObserver,
		requestFrame(callback) { const id = ++nextId; pendingFrames.set(id, callback); return id; },
		cancelFrame(id) { pendingFrames.delete(id); },
		...dependencies
	});
	function tick(position: number) {
		audioContext.currentTime = 100 + position;
		const pending = [...pendingFrames.entries()];
		for (const [id, callback] of pending) { pendingFrames.delete(id); callback(0); }
	}
	return {
		listener, getUserMedia, getPositionSeconds, onWindow, onComplete, createObserver, createDetector,
		audioContext, sources, analysers, captures, observers, pendingFrames, tick,
		play() { playing = true; }, amplitude(value: number) { amplitude = value; }
	};
}

describe('owned listening-lab microphone lifecycle', () => {
	it.each([0, 5])('distinguishes a Mac from an iPad in desktop mode (%i touch points)', async maxTouchPoints => {
		vi.stubGlobal('navigator', { platform: 'MacIntel', maxTouchPoints });
		const h = harness();
		try {
			await h.listener.start();
			expect(h.getUserMedia).toHaveBeenCalledWith({
				audio: { echoCancellation: maxTouchPoints === 5, noiseSuppression: false, autoGainControl: false }
			});
		} finally {
			h.listener.stop();
			vi.unstubAllGlobals();
		}
	});

	it('cancels a pending permission promise immediately and stops only its late stream', async () => {
		const h = harness();
		const permission = deferred<MediaStream>();
		h.getUserMedia.mockReturnValueOnce(permission.promise);
		const start = h.listener.start();
		const outcome = start.catch((error) => error);
		await vi.waitFor(() => expect(h.getUserMedia).toHaveBeenCalledOnce());
		expect(h.listener.stop()).toEqual([]);
		expect(await outcome).toMatchObject({ name: 'AbortError' });
		const late = stream(); permission.resolve(late.value); await vi.waitFor(() => expect(late.track.stop).toHaveBeenCalledOnce());
		expect(late.track.stop).toHaveBeenCalledOnce();
		expect(h.sources).toHaveLength(0);
		expect(h.pendingFrames.size).toBe(0);
		expect(h.onWindow).not.toHaveBeenCalled();
		expect(h.onComplete).not.toHaveBeenCalled();
	});

	it('does not let an old permission completion release a restarted listener', async () => {
		const h = harness();
		const oldPermission = deferred<MediaStream>();
		h.getUserMedia.mockReturnValueOnce(oldPermission.promise);
		const oldStart = h.listener.start().catch((error) => error);
		await vi.waitFor(() => expect(h.getUserMedia).toHaveBeenCalledOnce()); h.listener.stop(); await oldStart;
		await h.listener.start();
		const current = h.captures[0];
		const late = stream(); oldPermission.resolve(late.value); await vi.waitFor(() => expect(late.track.stop).toHaveBeenCalledOnce());
		expect(late.track.stop).toHaveBeenCalledOnce();
		expect(current.track.stop).not.toHaveBeenCalled();
		h.play(); h.tick(0.1);
		expect(h.observers.at(-1)!.frames).toHaveLength(1);
		h.listener.stop();
		expect(current.track.stop).toHaveBeenCalledOnce();
	});

	it('deduplicates starts and releases connected nodes once without touching shared audio', async () => {
		const h = harness();
		await Promise.all([h.listener.start(), h.listener.start()]);
		expect(h.getUserMedia).toHaveBeenCalledOnce();
		expect(h.analysers[0]).toMatchObject({ fftSize: 4096, smoothingTimeConstant: 0 });
		expect(h.sources[0].connect).toHaveBeenCalledWith(h.analysers[0]);
		h.listener.stop(); h.listener.stop();
		expect(h.sources[0].disconnect).toHaveBeenCalledOnce();
		expect(h.analysers[0].disconnect).toHaveBeenCalledOnce();
		expect(h.captures[0].track.stop).toHaveBeenCalledOnce();
		expect(h.pendingFrames.size).toBe(0);
	});

	it('releases a stream when audio graph creation fails and permits retry', async () => {
		const h = harness();
		h.audioContext.createAnalyser.mockImplementationOnce(() => { throw new Error('graph failure'); });
		await expect(h.listener.start()).rejects.toThrow('graph failure');
		expect(h.captures[0].track.stop).toHaveBeenCalledOnce();
		expect(h.sources[0].disconnect).toHaveBeenCalledOnce();
		await h.listener.start(); h.listener.stop();
		expect(h.captures[1].track.stop).toHaveBeenCalledOnce();
	});

	it('does not request permission after cancellation during detector loading', async () => {
		const h = harness(); const detector = deferred<never>();
		h.createDetector.mockReturnValueOnce(detector.promise);
		const result = h.listener.start().catch((error) => error);
		await vi.waitFor(() => expect(h.createDetector).toHaveBeenCalledOnce()); h.listener.stop();
		expect(await result).toMatchObject({ name: 'AbortError' });
		detector.resolve({ findPitch: () => [440, 0.99] } as never);
		// Let the settled detector's continuation drain before checking absence.
		await new Promise<void>(resolve => setImmediate(resolve));
		expect(h.getUserMedia).not.toHaveBeenCalled();
	});
});

describe('audio-clock evidence and finite capture', () => {
	it('ignores pre-playback frames then sends raw RMS, end-anchored clock and committed bleed evidence', async () => {
		const h = harness(); await h.listener.start();
		h.tick(0.2);
		expect(h.observers[0].frames).toEqual([]);
		h.play(); h.tick(0.5);
		const frame = h.observers[0].frames[0];
		expect(frame.timeSeconds).toBeCloseTo(0.5, 8);
		expect(frame.availableAtSeconds).toBeGreaterThanOrEqual(frame.timeSeconds);
		expect(frame.rms).toBeCloseTo(0.1 / Math.sqrt(2), 3);
		expect(frame).toMatchObject({ inputAvailable: true, backingMidi: [69], nearBackingTransient: true });
		expect(h.getPositionSeconds).toHaveBeenCalledWith(100.5);
		h.listener.stop();
	});

	it('marks ended, muted and suspended input unavailable without treating analyser zeroes as rest', async () => {
		const h = harness(); await h.listener.start(); h.play();
		h.captures[0].track.muted = true; h.tick(0.1);
		h.captures[0].track.muted = false; h.audioContext.state = 'suspended'; h.tick(0.2);
		h.audioContext.state = 'running'; h.captures[0].track.readyState = 'ended'; h.tick(0.3);
		expect(h.observers[0].frames).toHaveLength(3);
		for (const frame of h.observers[0].frames) expect(frame).toMatchObject({ inputAvailable: false, midi: null, clarity: 0 });
		expect(h.analysers[0].getFloatTimeDomainData).not.toHaveBeenCalled();
		h.listener.stop();
	});

	it('marks read failures unavailable, and rejects duplicate or backwards audio times', async () => {
		const h = harness(); await h.listener.start(); h.play();
		h.analysers[0].getFloatTimeDomainData.mockImplementationOnce(() => { throw new Error('lost device'); });
		h.tick(0.4); h.tick(0.4); h.tick(0.3); h.tick(0.5);
		expect(h.observers[0].frames).toHaveLength(2);
		expect(h.observers[0].frames[0].inputAvailable).toBe(false);
		expect(h.observers[0].frames[1].inputAvailable).toBe(true);
		h.listener.stop();
	});

	it('does not classify input while the committed backing schedule is unavailable', async () => {
		const h = harness({ getBackingSchedule: () => null });
		await h.listener.start(); h.play(); h.amplitude(0); h.tick(0.1);
		expect(h.observers[0].frames[0].inputAvailable).toBe(false);
		h.listener.stop();
	});

	it('marks out-of-range samples and nonfinite detector results unavailable instead of poisoning the observer', async () => {
		const h = harness();
		h.createDetector.mockImplementationOnce(async () => ({ findPitch: () => [440, Number.NaN] }) as never);
		await h.listener.start(); h.play();
		h.analysers[0].getFloatTimeDomainData.mockImplementationOnce((buffer: Float32Array) => buffer.fill(2));
		h.tick(0.1); h.tick(0.2);
		expect(h.observers[0].frames).toHaveLength(2);
		for (const frame of h.observers[0].frames) expect(frame).toMatchObject({ inputAvailable: false, rms: 0, midi: null, clarity: 0 });
		h.listener.stop();
	});

	it('finishes at the finite audible end once, releases capture and never samples another loop', async () => {
		const h = harness(); await h.listener.start(); h.play();
		h.tick(0.1); h.tick(2.1); h.tick(4.1); h.tick(6.1); h.tick(8.04);
		expect(h.onComplete).toHaveBeenCalledOnce();
		expect(h.onComplete.mock.calls[0][0]).toHaveLength(4);
		expect(h.onWindow).toHaveBeenCalledTimes(4);
		expect(h.observers[0].finish).toHaveBeenCalledWith(expect.closeTo(8.04, 8));
		expect(h.pendingFrames.size).toBe(0);
		expect(h.captures[0].track.stop).toHaveBeenCalledOnce();
		h.tick(10); h.listener.stop();
		expect(h.onComplete).toHaveBeenCalledOnce();
		expect(h.listener.snapshot()).toHaveLength(4);
	});

	it('gives a committing band an early reading of the bar still sounding, only while it is capturing a playing soloist', async () => {
		const h = harness({ getBackingSchedule: () => buildSchedule([], [], [], 0, 192, 120) }, {
			createObserver: createSoloObserver,
			createDetector: async (size) => PitchDetector.forFloat32Array(size)
		});
		expect(h.listener.preview(1.5)).toBeUndefined();
		await h.listener.start(); h.play();
		const early: Record<number, ReturnType<typeof h.listener.preview>> = {};
		// Bar 0 has no frame at its start, bars 1 and 2 hold a tone, bar 3 is quiet. Ask three quarters of the way through each.
		for (let frame = 1; frame <= 450; frame++) {
			const seconds = frame / 60;
			h.amplitude(seconds >= 2 && seconds < 6 ? 0.1 : 0);
			h.tick(seconds);
			if (frame % 120 === 90) early[Math.floor(seconds / 2)] = h.listener.preview(seconds);
		}
		expect(early[0]).toBeUndefined();
		expect(early[1]).toMatchObject({ barIndex: 1, provisional: true, status: 'active', registerCenter: 69, endSeconds: 3.5, availableAtSeconds: 3.5 });
		expect(early[1]!.feature).toMatchObject({ barIndex: 2, observedAtBar: 1, source: 'microphone' });
		expect(early[2]!.feature).toMatchObject({ barIndex: 3, observedAtBar: 2 });
		expect(early[3]).toBeUndefined();
		// Asking published nothing and changed no finished bar.
		expect(h.onWindow.mock.calls.map(([window]) => [window.barIndex, window.provisional ?? false])).toEqual([[0, false], [1, false], [2, false]]);
		h.listener.stop();
		expect(h.listener.preview(7.5)).toBeUndefined();
	});

	it('manual stop keeps only completed bars and prevents an already queued callback from publishing', async () => {
		const h = harness(); await h.listener.start(); h.play();
		h.tick(2.5);
		const staleCallback = [...h.pendingFrames.values()][0];
		const beforeStop = h.onWindow.mock.calls.length;
		expect(h.listener.stop()).toHaveLength(1);
		h.audioContext.currentTime = 108; staleCallback(0);
		expect(h.onWindow).toHaveBeenCalledTimes(beforeStop);
		expect(h.onComplete).not.toHaveBeenCalled();
		expect(h.pendingFrames.size).toBe(0);
	});

	it('stopping inside a window callback prevents later callbacks and rescheduling', async () => {
		const h = harness(); await h.listener.start(); h.play();
		h.onWindow.mockImplementationOnce(() => h.listener.stop());
		h.tick(4.1);
		expect(h.onWindow).toHaveBeenCalledOnce();
		expect(h.onComplete).not.toHaveBeenCalled();
		expect(h.pendingFrames.size).toBe(0);
	});

	it('releases capture even when a consumer window callback throws', async () => {
		const h = harness(); await h.listener.start(); h.play();
		h.onWindow.mockImplementationOnce(() => { throw new Error('consumer failure'); });
		expect(() => h.tick(2.1)).toThrow('consumer failure');
		expect(h.captures[0].track.stop).toHaveBeenCalledOnce();
		expect(h.pendingFrames.size).toBe(0);
		h.listener.stop();
		expect(h.captures[0].track.stop).toHaveBeenCalledOnce();
	});

	it('retains actual detector availability after analysis instead of claiming a boundary was observed early', async () => {
		const h = harness();
		h.createDetector.mockImplementationOnce(async () => ({ findPitch() {
			h.audioContext.currentTime += 0.03;
			return [440, 0.99];
		} }) as never);
		await h.listener.start(); h.play(); h.tick(1.99);
		const frame = h.observers[0].frames[0];
		expect(frame.timeSeconds).toBeCloseTo(1.99, 8);
		expect(frame.availableAtSeconds).toBeCloseTo(2.02, 8);
		h.listener.stop();
	});

	it('feeds real Pitchy and observer with bounded quiet and active windows without saving audio frames', async () => {
		const h = harness({ getBackingSchedule: () => buildSchedule([], [], [], 0, 192, 120) }, {
			createObserver: createSoloObserver,
			createDetector: async (size) => PitchDetector.forFloat32Array(size)
		});
		await h.listener.start(); h.play();
		// Actual browser sampling starts after the downbeat. Do not manufacture
		// a time-zero quiet frame to fill that initial, genuinely unknown gap.
		for (let frame = 1; frame <= 481; frame++) {
			const seconds = frame / 60;
			h.amplitude(seconds >= 2 && seconds < 6 ? 0.1 : 0);
			h.tick(seconds);
		}
		const windows = h.listener.snapshot();
		expect(windows).toHaveLength(4);
		expect(windows.map((window) => window.status)).toEqual(['unknown', 'active', 'active', 'resting']);
		expect(windows[0].reason).toBe('missing_frames');
		expect(windows[1].registerCenter).toBe(69);
		expect(windows[1].noteDensity).toBeGreaterThan(0);
		expect(windows[1].feature?.barIndex).toBeGreaterThan(windows[1].barIndex);
		expect(windows.every((window) => Object.isFrozen(window))).toBe(true);
		expect(Object.isFrozen(windows)).toBe(true);
		expect(h.onComplete).toHaveBeenCalledOnce();
		expect(h.pendingFrames.size).toBe(0);
	});

	it('keeps a clear nonmatching live pitch usable through actual backing transient masks', async () => {
		const bass = Array.from({ length: 16 }, (_, beat) => ({ time: `${beat * 192}i`, midi: 48, duration: 0.4 }));
		const comp = Array.from({ length: 4 }, (_, bar) => ({ time: `${(bar * 4 + 1.5) * 192}i`, notes: [60, 64, 67], duration: 0.2 }));
		const drums = Array.from({ length: 4 }, (_, bar) => [0, 1, 1 + 2 / 3, 2, 3, 3 + 2 / 3]
			.map((beat) => ({ time: `${Math.round((bar * 4 + beat) * 192)}i` }))).flat();
		const schedule = buildSchedule(bass, comp, drums, 0, 192, 120);
		const h = harness({ getBackingSchedule: () => schedule }, {
			createObserver: createSoloObserver,
			createDetector: async (size) => PitchDetector.forFloat32Array(size)
		});
		await h.listener.start(); h.play();
		for (let frame = 1; frame <= 481; frame++) {
			const seconds = frame / 60;
			h.amplitude(seconds >= 2 && seconds < 6 ? 0.1 : 0);
			h.tick(seconds);
		}
		const windows = h.listener.snapshot();
		expect(windows[1].status).toBe('active');
		expect(windows[1].feature).toBeDefined();
		expect(windows[2].status).toBe('active');
		expect(windows[2].registerCenter).toBe(69);
		expect(windows[2].attackCount).toBe(0); // Mask crossings do not invent repeated attacks.
		expect(windows[3].status).toBe('resting');
	});
});

describe('synthetic sax solo through the live listener and coordinated band', () => {
	const preset = BACKING_LAB_PRESETS.find(p => p.id === 'backing-mixer-loop')!;
	const tempo = syntheticSoloTempo;
	const sampleRate = 48000;
	const score = createRollingBacking(preset.phrase.harmony, BACKING_STYLES.swing, {
		phraseId: preset.phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing: 0.65, ensemble: {},
		performanceForm: preset.phrase.performanceForm, sectionMap: preset.phrase.sectionMap
	}, { loopCount: 3 });
	const noSpill = buildSchedule([], [], [], 0, score.ppq, tempo);

	const out = 'test-results/synthetic-solo';
	async function exportEvents(name: string, bars: RollingBackingBar[]): Promise<void> {
		await mkdir(out + '/events', { recursive: true });
		const events = { phraseId: score.phraseId, tempo, style: 'swing',
			bassEvents: bars.flatMap(b => b.bassEvents), compEvents: bars.flatMap(b => b.compEvents),
			drumEvents: bars.flatMap(b => b.drumEvents) };
		await writeFile(out + '/events/' + name + '.json', JSON.stringify(events));
	}

	async function perform(pcm: Float32Array, listen: boolean, schedule: BackingTrackSchedule | 'committed' = noSpill) {
		let now = 0;
		const bars: RollingBackingBar[] = [];
		let backing = schedule === 'committed' ? noSpill : schedule;
		const session = createRollingSession({
			definition: score, startAudioTime: 0.5, observationSessionId: 'synthetic-take',
			renderer: {
				horizon: () => ({ audioNow: now, dispatchThrough: now + 0.14, renderSafeFrom: now + 0.165 }),
				commit: bar => {
					bars.push(bar);
					if (schedule === 'committed') {
						backing = buildSchedule(bars.flatMap(b => b.bassEvents), bars.flatMap(b => b.compEvents),
							bars.flatMap(b => b.drumEvents), 0, score.ppq, tempo);
					}
					return { accepted: true };
				},
				snapshot: () => ({ status: 'active', dispatches: [] }), stop() {}
			},
			measureNow: () => now, generate: advanceRollingBacking
		});
		const h = harness({
			totalBars: syntheticSoloBars, tempo, sessionId: 'synthetic-take', getBackingSchedule: () => backing,
			onWindow: window => { if (listen) session.observe(window); }
		}, { createObserver: createSoloObserver, createDetector: async size => PitchDetector.forFloat32Array(size) }, pcm);
		await h.listener.start();
		h.play();
		session.start();
		for (let frame = 0; frame <= syntheticSoloBars * 4 * 60 / tempo * 60; frame++) {
			const position = frame / 60 + 0.004;
			now = 0.5 + position;
			h.tick(position);
			session.pump();
		}
		expect(session.snapshot().status).toBe('complete');
		return { windows: h.listener.snapshot(), bars, receipts: session.snapshot().receipts };
	}

	it('hears the run, hold and rest and changes only later band events against a matched control', async () => {
		const pcm = renderSyntheticSax(syntheticSoloScore, sampleRate);
		const adaptive = await perform(pcm, true);
		const neutral = await perform(pcm, false);
		expect(neutral.windows).toEqual(adaptive.windows);
		const { windows, bars } = adaptive;
		expect(windows).toHaveLength(syntheticSoloBars);
		for (const run of windows.slice(1, 3)) {
			expect(run.status).toBe('active');
			expect(run.attackCount).toBeGreaterThanOrEqual(6);
			expect(run.noteDensity).toBeGreaterThanOrEqual(0.75);
		}
		for (const held of windows.slice(4, 6)) {
			expect(held).toMatchObject({ status: 'active', registerCenter: 69, restBeats: 0 });
			expect(held.attackCount).toBeLessThanOrEqual(1);
		}
		expect(windows[5].attackCount).toBe(0);
		expect(windows[7]).toMatchObject({ status: 'resting', attackCount: 0 });
		expect(windows[7].restBeats).toBeGreaterThanOrEqual(4);
		expect(bars.slice(0, 2)).toEqual(neutral.bars.slice(0, 2));
		const targets = adaptive.receipts.filter(r => r.windowBar === 1 || r.windowBar === 2);
		expect(targets).toHaveLength(2);
		for (const receipt of targets) {
			const target = receipt.feature.barIndex;
			expect(target).toBeGreaterThan(receipt.windowBar);
			expect(target).toBeGreaterThanOrEqual(receipt.nextBarAtReceipt);
			expect(bars[target].ensemblePlan.trace[0].reasons).toContain('soloist_dense');
			const intent = bars[target].ensemblePlan.bars[0];
			expect(intent.piano.maxAttacks).toBeLessThanOrEqual(1);
			expect(bars[target].compEvents.length).toBeLessThanOrEqual(intent.piano.maxAttacks);
			expect(bars[target].drumEvents.some(e => e.role === 'commentary')).toBe(false);
			expect(bars[target].bassEvents.length).toBeGreaterThan(0);
			expect(bars[target].drumEvents.some(e => e.role === 'timekeeping')).toBe(true);
		}
		expect(targets.some(({ feature }) => {
			const i = feature.barIndex;
			return neutral.bars[i].compEvents.length > bars[i].compEvents.length ||
				neutral.bars[i].drumEvents.some(e => e.role === 'commentary');
		})).toBe(true);
		await exportEvents('neutral', neutral.bars);
		await exportEvents('isolated', adaptive.bars);
		await writeFile(out + '/solo.wav', new Uint8Array(encodeWavMono16(pcm, sampleRate)));
		await writeFile(out + '/observations.json', JSON.stringify({ tempo, sampleRate, notes: syntheticSoloScore,
			windows, receipts: adaptive.receipts }, null, 2));
	});

	it('runs the same dry solo with the played notes and drum transients available to the bleed filter', async () => {
		const masked = await perform(renderSyntheticSax(syntheticSoloScore, sampleRate), true, 'committed');
		expect(masked.windows[7]).toMatchObject({ status: 'resting', attackCount: 0 });
		expect(masked.windows[5].status).not.toBe('resting');
		expect(masked.windows.slice(1, 3).every(w => w.status !== 'resting')).toBe(true);
		await exportEvents('with-schedule', masked.bars);
		await writeFile(out + '/with-backing-schedule.json', JSON.stringify(masked.windows, null, 2));
	});

	it('withholds mic-driven responses when the only sound matches a scheduled backing pitch', async () => {
		const bleed = renderSyntheticSax([{ beat: 0, beats: 48, midi: 60 }], sampleRate);
		const schedule = buildSchedule([{ time: '0i', midi: 60, duration: 24 }], [], [], 0, 192, tempo);
		const control = await perform(bleed, true, schedule);
		expect(control.windows.slice(1).every(w => w.status === 'unknown' && !w.feature)).toBe(true);
		expect(control.receipts).toHaveLength(0);
		expect(control.bars.every(b => b.ensemblePlan.trace[0].soloEvidence === 'unavailable')).toBe(true);
	});
});
