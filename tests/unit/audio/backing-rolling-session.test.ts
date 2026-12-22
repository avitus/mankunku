import { describe, expect, it, vi } from 'vitest';
import { createRollingSession, type RollingSession } from '$lib/audio/backing-rolling-session';
import type { RollingBackingBar, RollingBackingDefinition } from '$lib/audio/backing-rolling';
import { createSoloObserver, type SoloObservationWindow } from '$lib/audio/solo-observer';

/**
 * A rolling session over stub parts for these tests: an eight-bar 4/4
 * definition at 240 BPM (one-second bars) that starts at audio time 10.5, a
 * renderer that accepts every bar, a generator that returns a bare bar
 * numbered after the checkpoint it is given, and spies for errors and
 * completion. `time(value)` sets the audio clock the renderer's horizon reports.
 */
function harness(releaseTailSeconds?: number, captureRenderTiming = false,
	beforeCommit?: (observe: (window: SoloObservationWindow) => boolean, barIndex: number, nowSeconds: number) => void) {
	let audioNow = 10;
	let measured = 0;
	const definition = { sessionId: 'score', tempo: 240, ppq: 192, beatsPerBar: 4, totalBars: 8 } as RollingBackingDefinition;
	const renderer = { horizon: () => ({ audioNow, dispatchThrough: audioNow + 0.14, renderSafeFrom: audioNow + 0.165 }), commit: vi.fn((_bar: RollingBackingBar) => ({ accepted: true })), snapshot: vi.fn(() => ({ status: 'active', dispatches: [{ status: 'played' }] })), stop: vi.fn() };
	const generate = vi.fn((_definition, checkpoint, _features) => {
		const fromBar = checkpoint?.nextBar ?? 0;
		return { fromBar, toBarExclusive: fromBar + 1, checkpoint: { nextBar: fromBar + 1 } } as RollingBackingBar;
	});
	const onError = vi.fn(); const onComplete = vi.fn();
	const session: RollingSession = createRollingSession({ definition, renderer, generate, startAudioTime: 10.5, observationSessionId: 'take',
		releaseTailSeconds, captureRenderTiming, measureNow: () => measured += 0.001, onError, onComplete,
		...(beforeCommit ? { beforeCommit: (barIndex: number, nowSeconds: number) => beforeCommit(window => session.observe(window), barIndex, nowSeconds) } : {}) });
	return { session, renderer, generate, onError, onComplete, time(value: number) { audioNow = value; } };
}
function observation(barIndex = 0, availableAtSeconds = 1.02): SoloObservationWindow {
	return { version: 1, sessionId: 'take', source: 'microphone', barIndex, startSeconds: barIndex, endSeconds: barIndex + 1, availableAtSeconds,
		feature: { barIndex: Math.ceil(availableAtSeconds), observedAtBar: Math.floor(availableAtSeconds), source: 'microphone', confidence: 1, noteDensity: 0.9, restBeats: 0 } } as SoloObservationWindow;
}

/** A reading of a bar that is still sounding, addressed to the very next bar. */
function earlyReading(barIndex: number, availableAtSeconds: number, change: Partial<SoloObservationWindow> = {}): SoloObservationWindow {
	return { version: 1, sessionId: 'take', source: 'microphone', barIndex, provisional: true, status: 'active',
		startSeconds: barIndex, endSeconds: availableAtSeconds, availableAtSeconds,
		feature: { barIndex: barIndex + 1, observedAtBar: barIndex, source: 'microphone', confidence: 1, noteDensity: 0.4, restBeats: 0, intensity: 0.1 },
		...change } as SoloObservationWindow;
}

describe('an early reading of the bar still sounding', () => {
	it('is asked for as each bar is committed and reaches that very bar, after the readings taken at bar lines', () => {
		const asked: [number, number][] = [];
		const accepted: boolean[] = [];
		const h = harness(undefined, false, (observe, barIndex, nowSeconds) => {
			asked.push([barIndex, nowSeconds]);
			if (barIndex === 2) accepted.push(observe(earlyReading(1, nowSeconds)));
		});
		h.session.start();
		// Bars 0 and 1 are primed before anything has sounded.
		expect(asked.map(([bar]) => bar)).toEqual([0, 1]);
		h.time(11.53); expect(h.session.observe(observation())).toBe(true);
		h.time(12.10); h.session.pump();
		expect(asked[2][0]).toBe(2);
		expect(asked[2][1]).toBeCloseTo(1.6, 6);
		expect(accepted).toEqual([true]);
		// Bar 2 hears bar 0's finished reading and then, last, what has sounded of bar 1.
		expect(h.generate.mock.calls[2][2]).toEqual([observation().feature, earlyReading(1, 1.6).feature]);
		expect(h.session.snapshot().receipts.map(receipt => [receipt.windowBar, receipt.provisional ?? false, receipt.nextBarAtReceipt]))
			.toEqual([[0, false, 2], [1, true, 2]]);
		// Bar 1's own reading still arrives at its bar line and is kept as well.
		h.time(12.53); expect(h.session.observe(observation(1, 2.02))).toBe(true);
		expect(h.session.snapshot().receipts).toHaveLength(3);
	});
	it('refuses one that is late, misaddressed, repeated, foreign or of a rest', () => {
		const results: Record<string, boolean> = {};
		const h = harness(undefined, false, (observe, barIndex, now) => {
			if (barIndex !== 2) return;
			// Bar 1 is sounding and bar 2 is being decided.
			results.otherBar = observe(earlyReading(0, now));
			results.nextBar = observe(earlyReading(2, now));
			results.afterTheBar = observe(earlyReading(1, 2.01));
			results.fromTheFuture = observe(earlyReading(1, now + 0.2));
			results.heardPastNow = observe(earlyReading(1, now, { endSeconds: now + 0.1 }));
			results.barAfterNext = observe(earlyReading(1, now, { feature: { ...earlyReading(1, now).feature!, barIndex: 3 } }));
			results.wrongEvidenceBar = observe(earlyReading(1, now, { feature: { ...earlyReading(1, now).feature!, observedAtBar: 2 } }));
			results.unsure = observe(earlyReading(1, now, { feature: { ...earlyReading(1, now).feature!, confidence: 0.6 } }));
			results.rest = observe(earlyReading(1, now, { status: 'resting' }));
			results.foreign = observe(earlyReading(1, now, { sessionId: 'other' }));
			results.good = observe(earlyReading(1, now));
			results.again = observe(earlyReading(1, now));
		});
		h.session.start();
		h.time(12.10); h.session.pump();
		expect(results).toEqual({ otherBar: false, nextBar: false, afterTheBar: false, fromTheFuture: false, heardPastNow: false,
			barAfterNext: false, wrongEvidenceBar: false, unsure: false, rest: false, foreign: false, good: true, again: false });
		expect(h.generate.mock.calls[2][2]).toEqual([earlyReading(1, 1.6).feature]);
		// Outside a commit the bar about to be decided has moved on, so the same reading is refused.
		expect(h.session.observe(earlyReading(1, 1.65))).toBe(false);
	});
	it('stops the take if the listener fails while being asked', () => {
		const h = harness(undefined, false, (_observe, barIndex) => { if (barIndex === 2) throw new Error('listener_failed'); });
		h.session.start();
		h.time(12.10); h.session.pump();
		expect(h.session.snapshot()).toMatchObject({ status: 'failed', error: 'listener_failed' });
		expect(h.generate).toHaveBeenCalledTimes(2);
	});
});

describe('rolling session clock and evidence', () => {
	it('primes two bars, then uses freshly completed evidence only when the next bar becomes due', () => {
		const h = harness(); h.session.start();
		expect(h.generate).toHaveBeenCalledTimes(2);
		h.time(11.53); expect(h.session.observe(observation())).toBe(true);
		h.session.pump(); expect(h.generate).toHaveBeenCalledTimes(2);
		h.time(12.28); h.session.pump();
		expect(h.generate).toHaveBeenCalledTimes(3);
		expect(h.generate.mock.calls[2][2]).toEqual([observation().feature]);
		h.session.pump(); expect(h.generate).toHaveBeenCalledTimes(3);
		expect(h.renderer.commit.mock.calls[0][0].fromBar).toBe(0);
	});
	it('prepares the next bar before a 180 ms browser-task stall crosses the old decision window', () => {
		const h = harness(); h.session.start();
		// Next bar is at 12.5. Old 75 ms pump allowance waits until 12.26,
		// then a blocked task from 12.16 to 12.34 misses the 12.335 deadline.
		h.time(12.08); h.session.pump();
		expect(h.generate).toHaveBeenCalledTimes(2);
		h.time(12.10); h.session.pump();
		expect(h.generate).toHaveBeenCalledTimes(3);
		h.time(12.16); h.session.pump();
		h.time(12.34); h.session.pump();
		expect(h.session.snapshot().status).toBe('running');
		expect(h.generate).toHaveBeenCalledTimes(3);
		expect(h.onError).not.toHaveBeenCalled();
	});
	it('keeps evidence arriving after early commitment for the following decision without rewriting the committed bar', () => {
		const h = harness(); h.session.start();
		h.time(12.10); h.session.pump();
		expect(h.generate).toHaveBeenCalledTimes(3);
		expect(h.generate.mock.calls[2][2]).toEqual([]);
		h.time(12.20); expect(h.session.observe(observation(0, 1.65))).toBe(true);
		expect(h.session.snapshot().receipts[0]).toMatchObject({ nextBarAtReceipt: 3, availableAtSeconds: 1.65 });
		h.session.pump(); expect(h.generate).toHaveBeenCalledTimes(3);
		h.time(13.10); h.session.pump();
		expect(h.generate.mock.calls[3][2]).toEqual([observation(0, 1.65).feature]);
		expect(h.generate.mock.calls[2][2]).toEqual([]);
	});
	it('rejects foreign, future and duplicated observations without restamping stale evidence', () => {
		const h = harness(); h.session.start();
		expect(h.session.observe(observation())).toBe(false);
		h.time(11.53);
		expect(h.session.observe({ ...observation(), sessionId: 'old-take' })).toBe(false);
		expect(h.session.observe(observation())).toBe(true);
		expect(h.session.observe(observation())).toBe(false);
		h.time(12.28); h.session.pump(); h.time(13.28); h.session.pump();
		expect(h.generate.mock.calls[3][2][0]).toEqual(observation().feature);
	});
	it('stops on a missed scheduling horizon instead of playing a late catch-up burst', () => {
		const h = harness(); h.session.start(); h.time(12.5); h.session.pump();
		expect(h.generate).toHaveBeenCalledTimes(2);
		expect(h.renderer.stop).toHaveBeenCalledOnce();
		expect(h.onError).toHaveBeenCalledWith('deadline');
		h.session.pump(); expect(h.generate).toHaveBeenCalledTimes(2);
	});
	it('accepts continuous multi-bar rests from the real observer without capping them to one bar', () => {
		const h = harness(); h.session.start();
		const observer = createSoloObserver({ sessionId: 'take', tempo: 240, beatsPerBar: 4, totalBars: 8 });
		for (let frame = 0; frame <= 102; frame++) observer.push({ timeSeconds: frame / 50, availableAtSeconds: frame / 50,
			rms: 0, midi: null, clarity: 0, inputAvailable: true, backingMidi: [], nearBackingTransient: false });
		const second = observer.snapshot()[1];
		expect(second.feature!.restBeats).toBeGreaterThan(4);
		h.time(12.55); expect(h.session.observe(second)).toBe(true);
		expect(h.session.snapshot().receipts[0].feature.restBeats).toBe(second.feature!.restBeats);
	});
	it('releases the take when the audio context clock becomes unavailable', () => {
		const h = harness(); h.session.start();
		h.renderer.horizon = () => { throw new Error('suspended'); };
		expect(() => h.session.pump()).not.toThrow();
		expect(h.onError).toHaveBeenCalledWith('audio_clock');
		expect(h.renderer.stop).toHaveBeenCalledOnce();
		expect(h.session.observe(observation())).toBe(false);
	});
	it('fails startup after a committed native batch cannot be armed and never retries it', () => {
		const h = harness();
		h.renderer.snapshot.mockReturnValue({ status: 'underrun', dispatches: [{ status: 'failed' }] });
		h.session.start(); h.session.pump(); h.session.start();
		expect(h.session.snapshot().status).toBe('failed');
		expect(h.onError).toHaveBeenCalledWith('committed_playback_failed');
		expect(h.generate).toHaveBeenCalledOnce();
		expect(h.renderer.stop).toHaveBeenCalledOnce();
	});
	it('does not advance a rejected batch or restart after stop', () => {
		const h = harness(); h.renderer.commit.mockReturnValueOnce({ accepted: false }); h.session.start();
		expect(h.session.snapshot().nextBar).toBe(0);
		expect(h.generate).toHaveBeenCalledOnce();
		h.session.start(); h.session.pump(); expect(h.generate).toHaveBeenCalledOnce();
	});
	it('never marks a stalled final bar complete while callbacks remain undispatched', () => {
		const h = harness(); h.session.start();
		for (let bar = 2; bar < 8; bar++) { h.time(10.5 + bar - 0.22); h.session.pump(); }
		h.renderer.snapshot.mockReturnValue({ status: 'active', dispatches: [{ status: 'scheduled' }] });
		h.time(18.5); h.session.pump();
		expect(h.onComplete).not.toHaveBeenCalled();
		expect(h.onError).toHaveBeenCalledWith('incomplete_playback');
		expect(h.session.snapshot().status).toBe('failed');
	});
	it('completes at the actual form end and releases ownership exactly once', () => {
		const h = harness(); h.session.start();
		for (let bar = 2; bar < 8; bar++) { h.time(10.5 + bar - 0.22); h.session.pump(); }
		expect(h.generate).toHaveBeenCalledTimes(8);
		expect(h.onComplete).not.toHaveBeenCalled();
		h.time(18.5); h.session.pump(); h.session.pump();
		expect(h.onComplete).toHaveBeenCalledOnce();
		expect(h.renderer.stop).toHaveBeenCalledOnce();
	});
	it('lets a fully dispatched finite take ring through its optional audio-clock release tail', () => {
		const h = harness(2.5); h.session.start();
		for (let bar = 2; bar < 8; bar++) { h.time(10.5 + bar - 0.22); h.session.pump(); }
		h.time(18.5); h.session.pump();
		expect(h.session.snapshot().status).toBe('running');
		expect(h.renderer.stop).not.toHaveBeenCalled();
		expect(h.onComplete).not.toHaveBeenCalled();
		h.time(20.99); h.session.pump(); h.session.pump();
		expect(h.generate).toHaveBeenCalledTimes(8);
		expect(h.renderer.stop).not.toHaveBeenCalled();
		h.time(21); h.session.pump(); h.session.pump();
		expect(h.onComplete).toHaveBeenCalledOnce();
		expect(h.renderer.stop).toHaveBeenCalledOnce();
	});
	it('rejects an incomplete final dispatch immediately rather than hiding it inside the release tail', () => {
		const h = harness(2.5); h.session.start();
		for (let bar = 2; bar < 8; bar++) { h.time(10.5 + bar - 0.22); h.session.pump(); }
		h.renderer.snapshot.mockReturnValue({ status: 'active', dispatches: [{ status: 'scheduled' }] });
		h.time(18.5); h.session.pump();
		expect(h.onError).toHaveBeenCalledWith('incomplete_playback');
		expect(h.renderer.stop).toHaveBeenCalledOnce();
		h.time(21); h.session.pump();
		expect(h.onComplete).not.toHaveBeenCalled();
	});
	it('stops promptly on cancellation or a suspended audio context during the release tail', () => {
		for (const suspend of [false, true]) {
			const h = harness(2.5); h.session.start();
			for (let bar = 2; bar < 8; bar++) { h.time(10.5 + bar - 0.22); h.session.pump(); }
			h.time(18.5); h.session.pump();
			if (suspend) {
				h.renderer.horizon = () => { throw new Error('suspended'); };
				h.session.pump();
				expect(h.onError).toHaveBeenCalledWith('audio_clock');
			} else h.session.stop();
			expect(h.renderer.stop).toHaveBeenCalledOnce();
			h.time(21); h.session.pump(); h.session.stop();
			expect(h.renderer.stop).toHaveBeenCalledOnce();
			expect(h.onComplete).not.toHaveBeenCalled();
		}
	});
	it('bounds the optional release tail without changing the zero-tail diagnostics default', () => {
		for (const seconds of [-1, NaN, Infinity, 5.01]) expect(() => harness(seconds)).toThrow(/release tail/);
		for (const seconds of [0, 2.5, 5]) expect(() => harness(seconds)).not.toThrow();
	});
});

it('retains measured render attempts including rejected bars without advancing their checkpoint',()=>{
 const h=harness(undefined,true);h.session.start();const before=h.session.snapshot();
 expect(before.renderTimings).toHaveLength(2);
 expect(before.renderTimings![0]).toMatchObject({barIndex:0,renderStartedAt:10,accepted:true});
 expect(before.renderTimings![0].renderElapsedSeconds).toBeCloseTo(.001);
 h.renderer.commit.mockReturnValueOnce({accepted:false,reason:'compute_budget'} as {accepted:boolean});
 h.time(12.1);h.session.pump();const after=h.session.snapshot();
 expect(after.nextBar).toBe(2);expect(after.status).toBe('failed');
 expect(after.renderTimings).toHaveLength(3);expect(after.renderTimings![2]).toMatchObject({barIndex:2,accepted:false,reason:'compute_budget'});
 expect(before.renderTimings).toHaveLength(2);expect(Object.isFrozen(after.renderTimings)).toBe(true);expect(Object.isFrozen(after.renderTimings![2])).toBe(true);
 h.session.pump();expect(h.session.snapshot().renderTimings).toHaveLength(3);
 expect(harness().session.snapshot()).not.toHaveProperty('renderTimings');
});
