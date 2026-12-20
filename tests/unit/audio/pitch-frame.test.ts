import { describe, it, expect, vi } from 'vitest';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { INSTRUMENTS } from '$lib/types/instruments';
import {
	createOctaveStabilizer,
	detectFrame,
	OCTAVE_CONFIRM_FRAMES,
	WARMUP_FRAMES,
	DEFAULT_CLARITY_THRESHOLD,
	DEFAULT_MIN_FREQUENCY,
	DEFAULT_MAX_FREQUENCY,
	WEAK_CLARITY_FLOOR,
	measureShapeBreak,
	measureTimbre,
	measureUpperBandRms,
	isOctaveUpLock,
	isTwelfthUpLock,
} from '$lib/audio/pitch-frame';

type MockDetector = { findPitch: () => [number, number] };

function makeMockDetector(frequency: number, clarity: number): MockDetector {
	return { findPitch: (): [number, number] => [frequency, clarity] };
}

describe('createOctaveStabilizer', () => {
	describe('warmup phase', () => {
		it('passes through raw MIDI during first 4 frames with warmup=true', () => {
			const stab = createOctaveStabilizer(OCTAVE_CONFIRM_FRAMES, 5);
			for (let i = 0; i < 4; i++) {
				const result = stab.process(60, 0.9);
				expect(result.midi).toBe(60);
				expect(result.warmup).toBe(true);
			}
		});

		it('on frame 5 (last warmup) returns stabilized MIDI with warmup=true', () => {
			const stab = createOctaveStabilizer(OCTAVE_CONFIRM_FRAMES, 5);
			// First 4 frames pass through
			for (let i = 0; i < 4; i++) {
				stab.process(60, 0.9);
			}
			// 5th frame triggers warmup finish
			const result = stab.process(60, 0.9);
			expect(result.warmup).toBe(true);
			// After warmup, stableMidi is set so next frame is steady-state
			const next = stab.process(60, 0.9);
			expect(next.warmup).toBe(false);
		});

		it('seeds the stable MIDI with the most recent key when weights tie', () => {
			// A late-stabilising sustain must beat an equal-weight attack
			// transient; `weightedMode` breaks ties toward the later index.
			const stab = createOctaveStabilizer(3, 4);
			stab.process(48, 0.9);
			stab.process(48, 0.9);
			stab.process(60, 0.9);
			stab.process(60, 0.9); // warmup ends: 48 and 60 tie at 1.62 each
			// Seeded on 60 this is steady state; seeded on 48 it would be a
			// suppressed +12 jump reported as 48.
			const result = stab.process(60, 0.9);
			expect(result.midi).toBe(60);
			expect(result.warmup).toBe(false);
		});

		it('higher-clarity frames dominate via clarity-squared weighting', () => {
			const stab = createOctaveStabilizer(OCTAVE_CONFIRM_FRAMES, 5);
			// 2 frames at MIDI 60, clarity 0.5 => weight 0.25 each => total 0.50
			stab.process(60, 0.5);
			stab.process(60, 0.5);
			// 3 frames at MIDI 72, clarity 0.8 => weight 0.64 each => total 1.92
			stab.process(72, 0.8);
			stab.process(72, 0.8);
			const last = stab.process(72, 0.8);
			// weightedMode should pick 72 (1.92 > 0.50)
			expect(last.midi).toBe(72);
			// After warmup, stable MIDI is 72
			const next = stab.process(72, 0.9);
			expect(next.midi).toBe(72);
			expect(next.warmup).toBe(false);
		});
	});

	describe('steady state', () => {
		function warmUp(stab: ReturnType<typeof createOctaveStabilizer>, midi: number): void {
			for (let i = 0; i < WARMUP_FRAMES; i++) {
				stab.process(midi, 0.9);
			}
		}

		it('returns same MIDI when input matches stable MIDI', () => {
			const stab = createOctaveStabilizer();
			warmUp(stab, 60);
			const result = stab.process(60, 0.9);
			expect(result.midi).toBe(60);
			expect(result.warmup).toBe(false);
		});

		it('accepts non-octave pitch change immediately', () => {
			const stab = createOctaveStabilizer();
			warmUp(stab, 60);
			const result = stab.process(65, 0.9);
			expect(result.midi).toBe(65);
			expect(result.warmup).toBe(false);
		});

		it('suppresses +12 octave jump for first 2 frames', () => {
			const stab = createOctaveStabilizer(3);
			warmUp(stab, 60);
			// Frame 1: suppressed
			const r1 = stab.process(72, 0.9);
			expect(r1.midi).toBe(60);
			// Frame 2: still suppressed (need 3 consecutive)
			const r2 = stab.process(72, 0.9);
			expect(r2.midi).toBe(60);
		});

		it('accepts +12 octave jump after 3 consecutive frames at new pitch', () => {
			const stab = createOctaveStabilizer(3);
			warmUp(stab, 60);
			stab.process(72, 0.9); // count=1
			stab.process(72, 0.9); // count=2
			const r3 = stab.process(72, 0.9); // count=3 => accepted
			expect(r3.midi).toBe(72);
		});

		it('suppresses -12 octave jump until confirmed', () => {
			const stab = createOctaveStabilizer(3);
			warmUp(stab, 72);
			const r1 = stab.process(60, 0.9);
			expect(r1.midi).toBe(72);
			const r2 = stab.process(60, 0.9);
			expect(r2.midi).toBe(72);
			const r3 = stab.process(60, 0.9);
			expect(r3.midi).toBe(60);
		});

		it('suppresses +24 double-octave jump until confirmed', () => {
			const stab = createOctaveStabilizer(3);
			warmUp(stab, 48);
			const r1 = stab.process(72, 0.9);
			expect(r1.midi).toBe(48);
			const r2 = stab.process(72, 0.9);
			expect(r2.midi).toBe(48);
			const r3 = stab.process(72, 0.9);
			expect(r3.midi).toBe(72);
		});

		it('resets confirm counter when octave jump direction changes', () => {
			const stab = createOctaveStabilizer(3);
			warmUp(stab, 60);
			// Start jumping to 72 (+12)
			stab.process(72, 0.9); // count=1 for 72
			stab.process(72, 0.9); // count=2 for 72
			// Change direction: now jump to 48 (-12)
			const r = stab.process(48, 0.9); // resets to count=1 for 48
			expect(r.midi).toBe(60); // still suppressed
			// Continue at 48: needs 2 more
			stab.process(48, 0.9); // count=2
			const r3 = stab.process(48, 0.9); // count=3 => accepted
			expect(r3.midi).toBe(48);
		});

		it('non-octave change during octave confirmation resets and accepts immediately', () => {
			const stab = createOctaveStabilizer(3);
			warmUp(stab, 60);
			// Start octave jump confirmation for 72
			stab.process(72, 0.9); // count=1
			stab.process(72, 0.9); // count=2
			// Non-octave change interrupts: 65 is not +-12 or +-24 from 60
			const r = stab.process(65, 0.9);
			expect(r.midi).toBe(65);
			expect(r.warmup).toBe(false);
		});
	});

	describe('reset', () => {
		it('returns to warmup phase after reset()', () => {
			const stab = createOctaveStabilizer();
			// Complete warmup
			for (let i = 0; i < WARMUP_FRAMES; i++) {
				stab.process(60, 0.9);
			}
			// Verify steady state
			const steady = stab.process(60, 0.9);
			expect(steady.warmup).toBe(false);

			stab.reset();

			// First frame after reset is warmup
			const result = stab.process(60, 0.9);
			expect(result.warmup).toBe(true);
		});

		it('after reset, next warmupFrames frames are warmup=true', () => {
			const stab = createOctaveStabilizer(OCTAVE_CONFIRM_FRAMES, 3);
			// Complete warmup with 3 frames
			for (let i = 0; i < 3; i++) {
				stab.process(60, 0.9);
			}
			// Steady state
			expect(stab.process(60, 0.9).warmup).toBe(false);

			stab.reset();

			// All 3 warmup frames should have warmup=true
			for (let i = 0; i < 3; i++) {
				const result = stab.process(60, 0.9);
				expect(result.warmup).toBe(true);
			}
			// After warmup completes, steady state
			const post = stab.process(60, 0.9);
			expect(post.warmup).toBe(false);
		});
	});
});

describe('detectFrame', () => {
	const sampleRate = 48000;
	const buffer = new Float32Array(2048);
	const baseOpts = { sampleRate };

	it.each([44100, 48000])('preserves the actual analysis-window duration at %i Hz', (rate) => {
		const detector = makeMockDetector(440, 0.95);
		for (const size of [2048, 4096]) {
			const result = detectFrame(new Float32Array(size), 1, detector as any, null, { sampleRate: rate });
			expect(result.reading!.analysisWindowSeconds).toBeCloseTo(size / rate, 10);
		}
	});

	it('returns null reading when clarity is below threshold', () => {
		const detector = makeMockDetector(440, 0.5);
		const result = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result.reading).toBeNull();
		expect(result.rawClarity).toBe(0.5);
	});

	it('returns null reading when frequency is below minFrequency', () => {
		const detector = makeMockDetector(50, 0.95);
		const result = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result.reading).toBeNull();
	});

	it('returns null reading when frequency is above maxFrequency', () => {
		const detector = makeMockDetector(1500, 0.95);
		const result = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result.reading).toBeNull();
	});

	it('rawClarity is always populated even when reading is null', () => {
		const detector = makeMockDetector(50, 0.42);
		const result = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result.reading).toBeNull();
		expect(result.rawClarity).toBe(0.42);
	});

	it('produces correct midi for A4 (440 Hz)', () => {
		const detector = makeMockDetector(440, 0.95);
		const result = detectFrame(buffer, 1.0, detector as any, null, baseOpts);
		expect(result.reading).not.toBeNull();
		expect(result.reading!.midi).toBe(69);
		expect(result.reading!.cents).toBe(0);
		expect(result.reading!.frequency).toBe(440);
		expect(result.reading!.time).toBe(1.0);
	});

	it('produces correct midi for C4 (261.63 Hz)', () => {
		const detector = makeMockDetector(261.63, 0.95);
		const result = detectFrame(buffer, 0.5, detector as any, null, baseOpts);
		expect(result.reading).not.toBeNull();
		expect(result.reading!.midi).toBe(60);
		expect(result.reading!.frequency).toBe(261.63);
	});

	it('applies stabilizer when provided', () => {
		const detector = makeMockDetector(440, 0.95);
		const stabilizer = createOctaveStabilizer();
		const processSpy = vi.spyOn(stabilizer, 'process');

		const result = detectFrame(buffer, 0, detector as any, stabilizer, baseOpts);
		expect(processSpy).toHaveBeenCalledWith(69, 0.95);
		expect(result.reading).not.toBeNull();
	});

	it('passes through raw MIDI when stabilizer is null', () => {
		const detector = makeMockDetector(440, 0.95);
		const result = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result.reading).not.toBeNull();
		expect(result.reading!.midi).toBe(69);
		expect(result.reading!.warmup).toBeUndefined();
	});

	it('warmup flag propagated from stabilizer to reading', () => {
		const detector = makeMockDetector(440, 0.95);
		const stabilizer = createOctaveStabilizer();
		// First frame is warmup
		const result = detectFrame(buffer, 0, detector as any, stabilizer, baseOpts);
		expect(result.reading).not.toBeNull();
		expect(result.reading!.warmup).toBe(true);
	});

	it('uses custom thresholds from opts when provided', () => {
		// Frequency 90 is above default min (80) but below custom min (100)
		const detector = makeMockDetector(90, 0.95);
		const result = detectFrame(buffer, 0, detector as any, null, {
			sampleRate,
			minFrequency: 100,
		});
		expect(result.reading).toBeNull();

		// With default opts, 90 Hz passes
		const result2 = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result2.reading).not.toBeNull();
	});
});

describe('detectFrame octave-up flag', () => {
	const sampleRate = 48000;

	// Weak 165 Hz (E3) fundamental under a dominant 330 Hz (E4) 2nd harmonic plus
	// full odd harmonics — a 2nd-harmonic lock: isOctaveUpLock is true when the
	// detector reports 330 (E4), false when it reports the true 165 (E3).
	function maskedE3Buffer(n = 4096): Float32Array {
		const partials: Array<[number, number]> = [
			[165, 0.02],
			[330, 0.5],
			[495, 0.09],
			[660, 0.05],
			[825, 0.06],
		];
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of partials) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	it('flags a steady 2nd-harmonic lock the stabilizer has NOT corrected (midi = rawMidi)', () => {
		const buf = maskedE3Buffer();
		const detector = makeMockDetector(330, 0.95); // reports E4 (64) every frame
		const stab = createOctaveStabilizer();
		// Warm up on the E4 pick, then a steady frame.
		for (let i = 0; i < WARMUP_FRAMES; i++) detectFrame(buf, i * 0.016, detector as any, stab, { sampleRate });
		const steady = detectFrame(buf, 1.0, detector as any, stab, { sampleRate });
		expect(steady.reading!.warmup).toBeUndefined();
		expect(steady.reading!.midi).toBe(64);
		expect(steady.reading!.octaveUp).toBe(true);
	});

	it('does NOT flag a lock frame the stabilizer already pulled down an octave', () => {
		// Regression: if the stabilizer is already holding E3 (52) while the raw
		// pick is the E4 (64) lock, octaveCorrection is -12. Flagging here would let
		// the note-level `mergeWholeNoteOctaveUpLocks` drop take the note a SECOND
		// octave down (E3 → E2). The `octaveCorrection === 0` guard prevents it.
		const buf = maskedE3Buffer();
		const stab = createOctaveStabilizer();
		// Seed a stable E3 (52) via warmup on the true fundamental.
		const e3det = makeMockDetector(165, 0.95);
		for (let i = 0; i < WARMUP_FRAMES; i++) detectFrame(buf, i * 0.016, e3det as any, stab, { sampleRate });
		// A lock frame arrives: raw pick is E4 (64) but the stabilizer holds E3.
		const lockDet = makeMockDetector(330, 0.95);
		const held = detectFrame(buf, 1.0, lockDet as any, stab, { sampleRate });
		expect(held.reading!.midi).toBe(52); // stabilizer held the true octave
		expect(held.reading!.octaveUp).toBeUndefined(); // not flagged → no double drop
	});
});

describe('isOctaveUpLock — a lock whose odd partials are weak (2026-10-24 Slow Climb to the Third)', () => {
	const sampleRate = 44100;

	/** A sum of sines at the given [frequency, amplitude] partials. */
	function partials(list: Array<[number, number]>, n = 4096): Float32Array {
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of list) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	// The take's E3 as measured: the 2nd harmonic dominates (~20× the
	// fundamental), the 4th carries a fifth of it, and the 3rd and 5th
	// partials are nearly gone — so the odd-harmonic rank reads ~0.04, a third
	// of the 0.12 the first test asks. The fundamental is still there, and
	// nothing sits between the partials.
	/** A tenor E3 locked onto its 2nd harmonic, with weak odd partials. */
	const weakOddE3 = () =>
		partials([[164.81, 0.012], [329.63, 0.23], [494.4, 0.004], [659.3, 0.05], [824, 0.004]]);

	it('flags E4 reported over the series of E3 when the odd partials alone are too weak', () => {
		expect(isOctaveUpLock(weakOddE3(), 329.63, sampleRate)).toBe(true);
	});

	it('does not flag the same E3 reported at its own fundamental', () => {
		expect(isOctaveUpLock(weakOddE3(), 164.81, sampleRate)).toBe(false);
	});

	it('does not flag a genuine E4', () => {
		expect(isOctaveUpLock(partials([[329.63, 1.0], [659.3, 0.3], [988.9, 0.1]]), 329.63, sampleRate)).toBe(false);
	});

	it('does not flag a trace of the lower series too faint to be the note', () => {
		// The same shape at a tenth of the strength: the series is real but the
		// fundamental it implies carries under 0.05 of the reported partials.
		const trace = partials([[164.81, 0.0012], [329.63, 0.23], [494.4, 0.0004], [659.3, 0.05], [824, 0.0004]]);
		expect(isOctaveUpLock(trace, 329.63, sampleRate)).toBe(false);
	});

	it('does not flag broadband energy under a genuine E4 — the bins between the series hold as much', () => {
		// Equal energy at every bin the test reads: the would-be E3's odd series
		// (enough to pass the series ratio) and the half-series bins between it.
		const g = 329.63 / 2;
		const broadband: Array<[number, number]> = [1, 1.5, 2.5, 3, 3.5, 4.5, 5].map((k) => [k * g, 0.01]);
		const buf = partials([[329.63, 0.23], [659.3, 0.05], ...broadband]);
		expect(isOctaveUpLock(buf, 329.63, sampleRate)).toBe(false);
	});

	it('detectFrame flags the lock frame', () => {
		const lock = detectFrame(weakOddE3(), 0, makeMockDetector(329.63, 0.95) as any, null, { sampleRate });
		expect(lock.reading!.midi).toBe(64);
		expect(lock.reading!.octaveUp).toBe(true);
	});

	it('flags the frame when McLeod picked the E3 and the subharmonic pass doubled it', () => {
		// The subharmonic pass asks the first test's question (are 3f and 5f
		// there?) and doubles the pick when they are weak; the series test is
		// the fuller answer and overrules it at the note level. 12 of the
		// take's E frames were picked at 164.5 Hz and doubled to E4.
		const doubled = detectFrame(weakOddE3(), 0, makeMockDetector(164.81, 0.99) as any, null, { sampleRate });
		expect(doubled.reading!.frequency).toBeCloseTo(329.62, 1);
		expect(doubled.reading!.midi).toBe(64);
		expect(doubled.reading!.octaveUp).toBe(true);
	});

	it('leaves a doubled subharmonic of a genuine E4 unflagged', () => {
		const e4 = partials([[329.63, 1.0], [659.3, 0.3], [988.9, 0.1]]);
		const doubled = detectFrame(e4, 0, makeMockDetector(164.81, 0.99) as any, null, { sampleRate });
		expect(doubled.reading!.midi).toBe(64);
		expect(doubled.reading!.octaveUp).toBeUndefined();
	});
});

describe('measureShapeBreak', () => {
	const sampleRate = 44100;
	const f0 = 196; // G3 — the "Climb to Five" pitch

	/**
	 * A three-harmonic reed-ish tone. `breakAt` optionally re-starts the
	 * oscillator there with a different harmonic balance and a phase jump —
	 * what a tongue does to the reed: same pitch, same amplitude, new shape.
	 */
	function tone(
		length: number,
		opts: { breakAt?: number; amplitudeAt?: (i: number) => number } = {}
	): Float32Array {
		const buf = new Float32Array(length);
		for (let i = 0; i < length; i++) {
			const restarted = opts.breakAt != null && i >= opts.breakAt;
			const phase = restarted ? i - opts.breakAt! : i;
			const t = phase / sampleRate;
			const secondWeight = restarted ? 0.45 : 0.2;
			const thirdWeight = restarted ? 0.25 : 0.1;
			buf[i] =
				(opts.amplitudeAt?.(i) ?? 1) *
				(0.3 * Math.sin(2 * Math.PI * f0 * t) +
					secondWeight * Math.sin(2 * Math.PI * f0 * 2 * t) +
					thirdWeight * Math.sin(2 * Math.PI * f0 * 3 * t));
		}
		return buf;
	}

	it('reports near-perfect similarity for a steady tone', () => {
		const result = measureShapeBreak(tone(4096), f0, sampleRate);
		expect(result).not.toBeNull();
		expect(result!.value).toBeGreaterThan(0.99);
	});

	it('stays near-perfect through a crescendo — amplitude change is not a shape break', () => {
		// The signal this tier exists for RISES in amplitude across the
		// articulation, so a loudness ramp on its own must not register.
		const swell = tone(4096, { amplitudeAt: (i) => 0.5 + i / 4096 });
		const result = measureShapeBreak(swell, f0, sampleRate);
		expect(result!.value).toBeGreaterThan(0.98);
	});

	it('drops where the waveform shape restarts, and locates it', () => {
		const breakAt = 2000;
		const result = measureShapeBreak(tone(4096, { breakAt }), f0, sampleRate);
		expect(result!.value).toBeLessThan(0.95);
		// Localized to within a few milliseconds of the true discontinuity.
		expect(result!.offsetSeconds).toBeGreaterThan(breakAt / sampleRate - 0.015);
		expect(result!.offsetSeconds).toBeLessThan(breakAt / sampleRate + 0.015);
	});

	it('tolerates a slow bend — the lag search absorbs local period drift', () => {
		// Without the lag search a 2% period drift decorrelates the upper
		// harmonics and fakes a break on every expressive note.
		const buf = new Float32Array(4096);
		let phase = 0;
		for (let i = 0; i < buf.length; i++) {
			const f = f0 * (1 + 0.02 * (i / buf.length));
			phase += (2 * Math.PI * f) / sampleRate;
			buf[i] = 0.3 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase);
		}
		expect(measureShapeBreak(buf, f0, sampleRate)!.value).toBeGreaterThan(0.98);
	});

	it('returns null when the pitch is too low for the window to hold a scan', () => {
		expect(measureShapeBreak(tone(1024), 60, sampleRate)).toBeNull();
		expect(measureShapeBreak(tone(4096), 0, sampleRate)).toBeNull();
	});

	it('is deterministic across calls despite the reused scratch buffer', () => {
		const a = tone(4096, { breakAt: 1500 });
		const b = tone(2048);
		const first = measureShapeBreak(a, f0, sampleRate);
		measureShapeBreak(b, f0, sampleRate); // different length, same scratch
		const second = measureShapeBreak(a, f0, sampleRate);
		expect(second).toEqual(first);
	});
});

describe('detectFrame shapeBreak window anchoring', () => {
	const sampleRate = 44100;

	function brokenTone(): Float32Array {
		const buf = new Float32Array(4096);
		for (let i = 0; i < buf.length; i++) {
			const restarted = i >= 2000;
			const t = (restarted ? i - 2000 : i) / sampleRate;
			buf[i] =
				0.3 * Math.sin(2 * Math.PI * 196 * t) +
				(restarted ? 0.45 : 0.2) * Math.sin(2 * Math.PI * 392 * t);
		}
		return buf;
	}

	it('points at the same instant of audio under either window anchor', () => {
		const buf = brokenTone();
		const det = makeMockDetector(196, 0.95);
		// Replay: `time` is the window START, so the same physical window is
		// timestamped windowSeconds later when anchored at its END.
		const windowSeconds = buf.length / sampleRate;
		const fromStart = detectFrame(buf, 1.0, det as any, null, { sampleRate });
		const fromEnd = detectFrame(buf, 1.0 + windowSeconds, det as any, null, {
			sampleRate,
			windowAnchor: 'end'
		});

		expect(fromStart.reading!.shapeBreak).toBeCloseTo(fromEnd.reading!.shapeBreak!, 10);
		const startEvent = fromStart.reading!.time + fromStart.reading!.shapeBreakAt!;
		const endEvent = fromEnd.reading!.time + fromEnd.reading!.shapeBreakAt!;
		expect(endEvent).toBeCloseTo(startEvent, 10);
		// And it really is where the waveform restarted.
		expect(startEvent).toBeGreaterThan(1.0 + 2000 / sampleRate - 0.015);
		expect(startEvent).toBeLessThan(1.0 + 2000 / sampleRate + 0.015);
	});
});

describe('measureShapeBreak silence handling', () => {
	const sampleRate = 44100;

	it('never reports an unmeasurable position as a real similarity', () => {
		// A note ending into hard digital silence: positions whose LAGGED span
		// is all zeros have no valid lag at all. Reporting the -1 sentinel for
		// those would be a fabricated "total shape break" — and would drag the
		// run's baseline median down, silently disabling the tier.
		const buf = new Float32Array(4096);
		for (let i = 0; i < 2200; i++) {
			buf[i] = 0.3 * Math.sin((2 * Math.PI * 196 * i) / sampleRate);
		}
		const result = measureShapeBreak(buf, 196, sampleRate);
		expect(result).not.toBeNull();
		expect(result!.value).toBeGreaterThan(-1);
		expect(Number.isFinite(result!.value)).toBe(true);
	});

	it('returns null when nothing in the buffer is measurable', () => {
		expect(measureShapeBreak(new Float32Array(4096), 196, sampleRate)).toBeNull();
	});
});

describe('detectFrame on a window too short for the sub-window floors', () => {
	it('falls back rmsMin to the window rms and omits bandRmsMin', () => {
		// 256 samples is two 128-sample blocks: under the four a span needs.
		// The consumers treat an absent bandRmsMin as "skip that tier".
		const buf = new Float32Array(256);
		for (let i = 0; i < buf.length; i++) buf[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / 48000);
		const result = detectFrame(buf, 0, makeMockDetector(440, 0.95) as any, null, { sampleRate: 48000 });
		expect(result.reading).not.toBeNull();
		expect(result.reading!.rmsMin).toBe(result.reading!.rms);
		expect(result.reading!.bandRmsMin).toBeUndefined();
	});
});

describe('detectFrame instrument-band floor', () => {
	const sampleRate = 44100;
	const f0 = 400;

	/** A tone dipping to a fifth of its level over [1500, 2500); optionally an 8 kHz ride burst inside the dip. */
	function dippedTone(withRide: boolean): Float32Array {
		const buf = new Float32Array(4096);
		for (let i = 0; i < buf.length; i++) {
			const inDip = i >= 1500 && i < 2500;
			let s = (inDip ? 0.06 : 0.3) * Math.sin((2 * Math.PI * f0 * i) / sampleRate);
			if (withRide && inDip) s += 0.3 * Math.sin((2 * Math.PI * 8000 * i) / sampleRate);
			buf[i] = s;
		}
		return buf;
	}

	it('a ride burst fills the full-band floor but cannot fill the 250–5000 Hz floor', () => {
		// The click-schedule veto rests on this: a click only ADDS energy, and
		// in the instrument band it adds ~none, so a tongue stop under a ride
		// still reads as a dip there while `rmsMin` is filled in.
		const det = makeMockDetector(f0, 0.95);
		const clean = detectFrame(dippedTone(false), 0, det as any, null, { sampleRate }).reading!;
		const ridden = detectFrame(dippedTone(true), 0, det as any, null, { sampleRate }).reading!;
		expect(clean.bandRmsMin!).toBeLessThan(0.1); // the dip registered in-band
		expect(ridden.rmsMin!).toBeGreaterThan(clean.rmsMin! * 2);
		expect(ridden.bandRmsMin!).toBeLessThan(clean.bandRmsMin! * 1.15);
	});
});

/**
 * Sub-threshold frames are kept on a side channel so the segmenter can recover
 * a ghosted note from the hole it leaves in the confident readings.
 */
describe('detectFrame weak readings', () => {
	const sampleRate = 48000;
	const buffer = new Float32Array(2048);
	const baseOpts = { sampleRate };

	it('returns a weak reading, not a reading, between the floor and the threshold', () => {
		const detector = makeMockDetector(269, 0.65);
		const result = detectFrame(buffer, 0.5, detector as any, null, baseOpts);
		expect(result.reading).toBeNull();
		expect(result.weakReading).toBeDefined();
		expect(result.weakReading!.weak).toBe(true);
		expect(result.weakReading!.time).toBe(0.5);
		expect(result.weakReading!.clarity).toBe(0.65);
		expect(result.weakReading!.frequency).toBe(269);
		expect(result.weakReading!.midiFloat).toBeCloseTo(60.48, 2);
		expect(result.weakReading!.midi).toBe(60);
		expect(result.weakReading!.cents).toBe(48);
		expect(result.rawClarity).toBe(0.65);
	});

	it('includes a frame exactly at the floor', () => {
		const detector = makeMockDetector(269, WEAK_CLARITY_FLOOR);
		expect(detectFrame(buffer, 0, detector as any, null, baseOpts).weakReading).toBeDefined();
	});

	it('returns no weak reading below the floor', () => {
		const detector = makeMockDetector(269, WEAK_CLARITY_FLOOR - 0.01);
		expect(detectFrame(buffer, 0, detector as any, null, baseOpts).weakReading).toBeUndefined();
	});

	it('returns no weak reading out of range', () => {
		expect(detectFrame(buffer, 0, makeMockDetector(50, 0.65) as any, null, baseOpts).weakReading).toBeUndefined();
		expect(detectFrame(buffer, 0, makeMockDetector(1500, 0.65) as any, null, baseOpts).weakReading).toBeUndefined();
	});

	it('returns no weak reading for a confident frame', () => {
		const detector = makeMockDetector(440, DEFAULT_CLARITY_THRESHOLD);
		const result = detectFrame(buffer, 0, detector as any, null, baseOpts);
		expect(result.reading).not.toBeNull();
		expect(result.weakReading).toBeUndefined();
	});

	it('never feeds the octave stabilizer', () => {
		const stabilizer = createOctaveStabilizer();
		const processSpy = vi.spyOn(stabilizer, 'process');
		detectFrame(buffer, 0, makeMockDetector(269, 0.65) as any, stabilizer, baseOpts);
		expect(processSpy).not.toHaveBeenCalled();
	});
});

describe('isTwelfthUpLock / detectFrame twelfth-up flag', () => {
	const sampleRate = 44100;

	/** A sum of sines at the given [frequency, amplitude] partials. */
	function partials(list: Array<[number, number]>, n = 4096): Float32Array {
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of list) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	// The 2026-10-17 Third Walks Back to Root lock as measured: a D3 whose
	// 440 Hz 3rd harmonic carries ~10× its 147 Hz fundamental and ~8× its 2nd
	// harmonic, with the 4th and 5th partials present — and nothing between them.
/** A D3 whose tracker locked onto the third harmonic (the A4 partial dominates). */
	const lockedD3 = () =>
		partials([[146.83, 0.1], [293.66, 0.12], [440.5, 1.0], [587.3, 0.17], [734.2, 0.06], [881, 0.02]]);
	// A genuine A4: nothing at the thirds of 440.
/** A genuine A4 with a normal partial roll-off. */
	const realA4 = () => partials([[440, 1.0], [880, 0.3], [1320, 0.1]]);
	// A weak A4 partial under broadband energy — an attack transient. Every bin
	// is lifted alike, the thirds of 440 and the bins between them both.
/** An A4 attack transient: harmonics still settling, fundamental not yet dominant. */
	function attackA4(): Float32Array {
		const out = partials([[440, 0.1]]);
		let seed = 12345;
		for (let i = 0; i < out.length; i++) {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			out[i] += seed / 0x7fffffff - 0.5;
		}
		return out;
	}

	it('flags the measured lock: 440 Hz reported over the harmonic series of D3', () => {
		expect(isTwelfthUpLock(lockedD3(), 440.5, sampleRate)).toBe(true);
	});

	it('does not flag a real A4', () => {
		expect(isTwelfthUpLock(realA4(), 440, sampleRate)).toBe(false);
	});

	it('does not flag broadband energy under a weak partial — the series and the bins between it rise together', () => {
		expect(isTwelfthUpLock(attackA4(), 440, sampleRate)).toBe(false);
	});

	it('is bounded to the register whose partials can lock', () => {
		// The same series on g = 220 (reported 660) and on g = 70 (reported 210).
		const high = partials([[220, 0.1], [440, 0.12], [660, 1.0], [880, 0.17], [1100, 0.06]]);
		expect(isTwelfthUpLock(high, 660, sampleRate)).toBe(false);
		const low = partials([[70, 0.1], [140, 0.12], [210, 1.0], [280, 0.17], [350, 0.06]]);
		expect(isTwelfthUpLock(low, 210, sampleRate)).toBe(false);
	});

	it('detectFrame flags the lock frame and leaves the fundamental frame alone', () => {
		const buf = lockedD3();
		const lock = detectFrame(buf, 0, makeMockDetector(440.5, 0.9) as any, null, { sampleRate });
		expect(lock.reading!.midi).toBe(69);
		expect(lock.reading!.twelfthUp).toBe(true);
		const fundamental = detectFrame(buf, 0, makeMockDetector(146.83, 0.95) as any, null, { sampleRate });
		expect(fundamental.reading!.midi).toBe(50);
		expect(fundamental.reading!.twelfthUp).toBeUndefined();
	});

	it('does NOT flag a frame the stabilizer is holding in another octave', () => {
		// Mirror of the octave-up guard: a flag only means "fold a twelfth down
		// from the pitch this frame REPORTS". A frame the stabilizer has moved
		// reports something else, so the fold would land in the wrong place.
		const stab = createOctaveStabilizer();
		// Seed a stable A3 (57) on a real A3 so the subharmonic pass leaves it be.
		const a3 = partials([[220, 1.0], [440, 0.3], [660, 0.1]]);
		for (let i = 0; i < WARMUP_FRAMES; i++) detectFrame(a3, i * 0.016, makeMockDetector(220, 0.95) as any, stab, { sampleRate });
		// A lock frame arrives: the raw pick is A4 (69) but the stabilizer holds A3.
		const held = detectFrame(lockedD3(), 1.0, makeMockDetector(440.5, 0.9) as any, stab, { sampleRate });
		expect(held.reading!.midi).toBe(57); // the octave jump is still unconfirmed
		expect(held.reading!.twelfthUp).toBeUndefined();
	});
});

describe('measureTimbre', () => {
	const sampleRate = 44100;
	const f0 = 146.83; // D3 — the 2026-10-17 Blue Note Step-Up pitch

	// The take's partial balance before its tongue (h1–h9, 3rd dominant), then
	// h10–h13 rolling off under the 2 kHz band top.
	const BALANCE = [0.1, 0.13, 1.0, 0.17, 0.07, 0.04, 0.02, 0.045, 0.04, 0.03, 0.02, 0.015, 0.01];

	/**
	 * A continuous D3 (no phase restart, so only the timbre can move).
	 * `brightAt` multiplies every partial from 600 Hz up by `brightGain` from
	 * that sample on; `levelAt` scales the whole tone sample by sample.
	 */
	function d3(opts: { brightAt?: number; brightGain?: number; levelAt?: (i: number) => number } = {}): Float32Array {
		const buf = new Float32Array(4096);
		for (let i = 0; i < buf.length; i++) {
			const t = i / sampleRate;
			let s = 0;
			BALANCE.forEach((a, k) => {
				const f = f0 * (k + 1);
				const lifted = opts.brightAt != null && i >= opts.brightAt && f >= 600;
				s += (lifted ? a * (opts.brightGain ?? 2.5) : a) * Math.sin(2 * Math.PI * f * t);
			});
			buf[i] = 0.2 * s * (opts.levelAt?.(i) ?? 1);
		}
		return buf;
	}

	/** A 15% level notch about 20 ms wide centred on `at` — the tongue touching the reed. */
	const notch = (at: number) => (i: number) => (Math.abs(i - at) < 450 ? 0.85 : 1);

	it('reads a steady tone as one brightness with no lift', () => {
		const result = measureTimbre(d3(), f0, sampleRate);
		expect(result).not.toBeNull();
		expect(Number.isFinite(result!.brightness)).toBe(true);
		// No span of a steady tone dips in level, so nothing qualifies.
		expect(result!.lift).toBeNull();
		expect(result!.liftOffsetSeconds).toBeNull();
	});

	it('lifts where the upper partials step up across a level notch, and locates it', () => {
		const at = 2000;
		const result = measureTimbre(d3({ brightAt: at, levelAt: notch(at) }), f0, sampleRate);
		expect(result!.lift).toBeGreaterThan(5);
		expect(result!.liftOffsetSeconds!).toBeGreaterThan(at / sampleRate - 0.02);
		expect(result!.liftOffsetSeconds!).toBeLessThan(at / sampleRate + 0.02);
	});

	it('does not lift on the same brightening with no notch — the reed was never damped', () => {
		expect(measureTimbre(d3({ brightAt: 2000 }), f0, sampleRate)!.lift).toBeNull();
	});

	it('does not lift through a fade — the level falls but the timbre holds', () => {
		const fade = measureTimbre(d3({ levelAt: (i) => 1 - 0.5 * (i / 4096) }), f0, sampleRate);
		expect(fade!.lift ?? 0).toBeLessThan(1);
	});

	it('does not lift on a swell — the tone brightens as it gets louder, so its level never dips', () => {
		const swell = measureTimbre(
			d3({ brightAt: 2000, levelAt: (i) => 0.6 + 0.4 * (i / 4096) }),
			f0,
			sampleRate
		);
		expect(swell!.lift).toBeNull();
	});

	it('measures a brighter tone as brighter', () => {
		const dark = measureTimbre(d3(), f0, sampleRate)!.brightness;
		const bright = measureTimbre(d3({ brightAt: 0 }), f0, sampleRate)!.brightness;
		expect(bright - dark).toBeGreaterThan(6);
	});

	it('returns null where the band holds no partial on one side of 600 Hz, or no pitch', () => {
		// Every partial of a 700 Hz note sits above the split; a 1.1 kHz note
		// has only its fundamental under the 2 kHz band top.
		expect(measureTimbre(d3(), 700, sampleRate)).toBeNull();
		expect(measureTimbre(d3(), 1100, sampleRate)).toBeNull();
		expect(measureTimbre(d3(), 0, sampleRate)).toBeNull();
	});

	it('returns null on silence', () => {
		expect(measureTimbre(new Float32Array(4096), f0, sampleRate)).toBeNull();
	});

	it('detectFrame stamps the fields and points at the same instant under either window anchor', () => {
		const at = 2000;
		const buf = d3({ brightAt: at, levelAt: notch(at) });
		const det = makeMockDetector(f0, 0.95);
		const windowSeconds = buf.length / sampleRate;
		const fromStart = detectFrame(buf, 1.0, det as any, null, { sampleRate }).reading!;
		const fromEnd = detectFrame(buf, 1.0 + windowSeconds, det as any, null, {
			sampleRate,
			windowAnchor: 'end'
		}).reading!;
		expect(fromStart.brightness).toBeCloseTo(fromEnd.brightness!, 10);
		expect(fromStart.brightnessLift!).toBeGreaterThan(5);
		expect(fromStart.brightnessLiftAt!).toBeGreaterThan(0);
		expect(fromEnd.brightnessLiftAt!).toBeLessThan(0);
		expect(fromEnd.time + fromEnd.brightnessLiftAt!).toBeCloseTo(fromStart.time + fromStart.brightnessLiftAt!, 10);
	});

	it('detectFrame omits the lift on a steady tone but keeps the brightness', () => {
		const r = detectFrame(d3(), 0, makeMockDetector(f0, 0.95) as any, null, { sampleRate }).reading!;
		expect(r.brightness).toBeDefined();
		expect(r.brightnessLift).toBeUndefined();
		expect(r.brightnessLiftAt).toBeUndefined();
	});
});

describe('isOctaveUpLock above 370 Hz — a lock at the top of the lower register (2026-11-02 Root–Flat Third)', () => {
	const sampleRate = 44100;

	/** A sum of sines at the given [frequency, amplitude] partials. */
	function partials(list: Array<[number, number]>, n = 4096): Float32Array {
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of list) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	// The take's Ab3 (207.6 Hz) at its attack and through its decay: the 2nd
	// harmonic carries the note, the fundamental a few percent of it, and the
	// 3rd and 5th partials a fifth — so the odd-harmonic rank reads ~0.2 at
	// the reported 416 Hz, above the old 370 Hz ceiling.
	/** A tenor Ab3 locked onto its 2nd harmonic. */
	const lockedAb3 = () =>
		partials([[207.65, 0.03], [415.3, 0.5], [622.95, 0.08], [830.6, 0.12], [1038.3, 0.05]]);

	it('flags Ab4 reported over the series of Ab3', () => {
		expect(isOctaveUpLock(lockedAb3(), 415.3, sampleRate)).toBe(true);
	});

	it('does not flag the same Ab3 reported at its own fundamental', () => {
		expect(isOctaveUpLock(lockedAb3(), 207.65, sampleRate)).toBe(false);
	});

	it('does not flag a genuine Ab4', () => {
		expect(isOctaveUpLock(partials([[415.3, 1.0], [830.6, 0.3], [1245.9, 0.1]]), 415.3, sampleRate)).toBe(false);
	});

	it('does not flag an upper-register note leaking its first mode an octave down — the series test stops at 370 Hz', () => {
		// The 2026-05-19 Octave–Flat-Seven Drop's genuine C5: 0.13–0.16 of its
		// partials at 263 Hz, the octave-key fingering's first mode, and nothing
		// at 785 or 1308 Hz. The series test alone would call it a lock of C4.
		const c5 = partials([[261.63, 0.08], [523.25, 0.5], [1046.5, 0.15], [1569.75, 0.05]]);
		expect(isOctaveUpLock(c5, 523.25, sampleRate)).toBe(false);
	});

	it('stops the series test at 370 Hz even where the odd test still reads', () => {
		// C5 above is turned away by the odd test's 500 Hz gate and never reaches
		// the series ceiling. An A4 with the same leaked first mode does: its odd
		// bins are empty, so only the 370 Hz ceiling refuses it.
		const a4 = partials([[220, 0.08], [440, 0.5], [880, 0.15]]);
		expect(isOctaveUpLock(a4, 440, sampleRate)).toBe(false);
	});

	it('reads the odd test above 500 Hz too, since 2026-12-16', () => {
		// The lock shape on a 280 Hz fundamental, reported at 560 Hz: a soprano's
		// written Eb4. Until the Reach for the High Cry takes the test stopped at
		// 500 Hz, the tenor's ceiling, and this was refused.
		const high = partials([[280, 0.03], [560, 0.5], [840, 0.08], [1120, 0.12], [1400, 0.05]]);
		expect(isOctaveUpLock(high, 560, sampleRate)).toBe(true);
	});

	it('detectFrame flags the lock frame at 416 Hz', () => {
		const lock = detectFrame(lockedAb3(), 0, makeMockDetector(415.3, 0.9) as any, null, { sampleRate });
		expect(lock.reading!.midi).toBe(68);
		expect(lock.reading!.octaveUp).toBe(true);
	});
});

/**
 * A soprano's lower register runs to concert B4 (494 Hz), so its 2nd-harmonic
 * locks report up to 988 Hz: twice the tenor's ceiling, where the odd-partial
 * test used to stop (2026-12-16 Reach for the High Cry, an Ab4 saved as Ab5).
 */
describe('isOctaveUpLock above 500 Hz — a soprano lower-register note read an octave high (2026-12-16 Reach for the High Cry)', () => {
	const sampleRate = 44100;

	/** A sum of sines at the given [frequency, amplitude] partials. */
	function partials(list: Array<[number, number]>, n = 4096): Float32Array {
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of list) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	// The first take's Ab4 as measured: the 2nd harmonic carries the note, the
	// fundamental sits 20 dB under it, and the 3rd and 5th partials read about
	// 0.15 of the 2nd and 4th.
	/** A soprano Ab4 (419 Hz) locked onto its 2nd harmonic. */
	const lockedAb4 = () =>
		partials([[419, 0.1], [838, 1.0], [1257, 0.126], [1676, 0.035], [2095, 0.03]]);
	// The second take's: the same note with weaker odd partials, 0.10 of the
	// even ones. Half its frames are under the 0.12 the test asks below 500 Hz.
	/** The same lock with its odd partials at a tenth of the even ones. */
	const faintOddAb4 = () =>
		partials([[419, 0.1], [838, 1.0], [1257, 0.08], [1676, 0.035], [2095, 0.024]]);

	it('flags Ab5 reported over the series of Ab4', () => {
		expect(isOctaveUpLock(lockedAb4(), 838, sampleRate)).toBe(true);
	});

	it('flags it at a rank of 0.10, which the 0.12 asked below 500 Hz would refuse', () => {
		expect(isOctaveUpLock(faintOddAb4(), 838, sampleRate)).toBe(true);
	});

	it('still asks 0.12 below 500 Hz: the same shape reported at 440 Hz is not flagged', () => {
		// Genuine frames in 370–500 Hz reach 0.11 on the corpus; above 500 Hz
		// they stay under 0.07.
		const a4 = partials([[220, 0.1], [440, 1.0], [660, 0.08], [880, 0.035], [1100, 0.024]]);
		expect(isOctaveUpLock(a4, 440, sampleRate)).toBe(false);
	});

	it('does not flag the same Ab4 reported at its own fundamental', () => {
		expect(isOctaveUpLock(lockedAb4(), 419, sampleRate)).toBe(false);
	});

	it('does not flag a genuine Ab5', () => {
		expect(isOctaveUpLock(partials([[838, 1.0], [1676, 0.3], [2514, 0.1]]), 838, sampleRate)).toBe(false);
	});

	it('does not flag an octave-key note leaking its first mode, with or without a trace of odd partials', () => {
		// The 2026-05-19 Octave–Flat-Seven Drop's genuine C5 again: its odd bins
		// read 0.01–0.04 of the even ones. The loudest genuine frame above
		// 500 Hz in the corpus is one attack frame at 0.068.
		const c5 = partials([[263, 0.08], [526, 0.5], [789, 0.015], [1052, 0.15], [1315, 0.01]]);
		expect(isOctaveUpLock(c5, 526, sampleRate)).toBe(false);
		const attack = partials([[263, 0.08], [526, 0.5], [789, 0.03], [1052, 0.15], [1315, 0.014]]);
		expect(isOctaveUpLock(attack, 526, sampleRate)).toBe(false);
	});

	it('reaches the top of the soprano lower register, a sharp B4 reported at 1000 Hz', () => {
		const b4 = partials([[500, 0.1], [1000, 1.0], [1500, 0.15], [2000, 0.05], [2500, 0.05]]);
		expect(isOctaveUpLock(b4, 1000, sampleRate)).toBe(true);
	});

	it('does not read above 1020 Hz: no lower-register note of a saxophone locks there', () => {
		const high = partials([[550, 0.1], [1100, 1.0], [1650, 0.15], [2200, 0.05], [2750, 0.05]]);
		expect(isOctaveUpLock(high, 1100, sampleRate)).toBe(false);
	});

	it('detectFrame flags the lock frame at 838 Hz', () => {
		const lock = detectFrame(lockedAb4(), 0, makeMockDetector(838, 0.92) as any, null, { sampleRate });
		expect(lock.reading!.midi).toBe(80);
		expect(lock.reading!.octaveUp).toBe(true);
	});

	it('reads it only on an instrument that has the note: a soprano, not a tenor', () => {
		const soprano = harmonicLockBandsFor(INSTRUMENTS['soprano-sax']);
		const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']);
		expect(isOctaveUpLock(lockedAb4(), 838, sampleRate, soprano.octaveUp)).toBe(true);
		// A tenor's lower register ends at concert B3: 838 Hz is no lock of it.
		expect(isOctaveUpLock(lockedAb4(), 838, sampleRate, tenor.octaveUp)).toBe(false);
		const onTenor = detectFrame(lockedAb4(), 0, makeMockDetector(838, 0.92) as any, null, { sampleRate, lockBands: tenor });
		expect(onTenor.reading!.octaveUp).toBeUndefined();
		const onSoprano = detectFrame(lockedAb4(), 0, makeMockDetector(838, 0.92) as any, null, { sampleRate, lockBands: soprano });
		expect(onSoprano.reading!.octaveUp).toBe(true);
	});

	it('does not fold below the horn: a tenor E3\'s lock shape at 330 Hz is no lock on a soprano', () => {
		// The Sixth–Octave Lift shape. On a soprano the fold would land on E3,
		// a fourth under its lowest note.
		const e3 = partials([[165, 0.02], [330, 0.5], [495, 0.09], [660, 0.05], [825, 0.06]]);
		const soprano = harmonicLockBandsFor(INSTRUMENTS['soprano-sax']);
		const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']);
		expect(isOctaveUpLock(e3, 330, sampleRate)).toBe(true);
		expect(isOctaveUpLock(e3, 330, sampleRate, tenor.octaveUp)).toBe(true);
		expect(isOctaveUpLock(e3, 330, sampleRate, soprano.octaveUp)).toBe(false);
	});

	it('nor a twelfth below it: a tenor D3\'s 3rd-harmonic shape at 440 Hz is not flagged on a soprano', () => {
		// The Third Walks Back to Root shape: D3 (147 Hz) is under the soprano.
		const d3 = partials([[146.83, 0.1], [293.66, 0.12], [440.5, 1.0], [587.3, 0.17], [734.2, 0.06], [881, 0.02]]);
		const soprano = harmonicLockBandsFor(INSTRUMENTS['soprano-sax']);
		const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']);
		expect(isTwelfthUpLock(d3, 440.5, sampleRate)).toBe(true);
		expect(isTwelfthUpLock(d3, 440.5, sampleRate, tenor.twelfthUp)).toBe(true);
		expect(isTwelfthUpLock(d3, 440.5, sampleRate, soprano.twelfthUp)).toBe(false);
		const frame = detectFrame(d3, 0, makeMockDetector(440.5, 0.9) as any, null, { sampleRate, lockBands: soprano });
		expect(frame.reading!.twelfthUp).toBeUndefined();
	});
});

/**
 * A lock is a note an octave down, and that note has a fundamental, however
 * weak (2026-12-16 Honeysuckle Rose). The take's soft Db4 was played over the
 * band: about 0.13 of its own two partials sat in the 426 Hz bin, 1.5 times
 * its pitch, with nothing at 142 Hz or 710 Hz. The odd-partial test read only
 * the 1.5f and 2.5f bins, flagged three of the note's four or five frames, and
 * the note was folded to Db3.
 */
describe('isOctaveUpLock — odd-bin energy with nothing an octave down is not a lock (2026-12-16 Honeysuckle Rose)', () => {
	const sampleRate = 44100;

	/** A sum of sines at the given [frequency, amplitude] partials. */
	function partials(list: Array<[number, number]>, n = 4096): Float32Array {
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of list) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	/** A Db4 at 284 Hz with `under` at 142 Hz and another sound in its 1.5f bin. */
	const dbOverTheBand = (under: number) =>
		partials([[142, under], [284, 0.5], [426, 0.09], [568, 0.12], [710, 0.008]]);

	it('does not flag a note whose 1.5f bin holds another sound', () => {
		// (0.09 + 0.008) / (0.5 + 0.12) = 0.16 of the note in the odd bins, over
		// the 0.12 the test asks; 0.005 of it an octave down.
		expect(isOctaveUpLock(dbOverTheBand(0.003), 284, sampleRate)).toBe(false);
	});

	it('flags the same odd energy over a fundamental an octave down', () => {
		expect(isOctaveUpLock(dbOverTheBand(0.02), 284, sampleRate)).toBe(true);
	});

	it('keeps the weakest fundamental a lock in the corpus showed', () => {
		// The Sixth–Octave Lift E3 at its faintest: 0.017 of its 330 and 660 Hz
		// partials at 165 Hz.
		const e3 = partials([[165, 0.0095], [330, 0.5], [495, 0.09], [660, 0.05], [825, 0.06]]);
		expect(isOctaveUpLock(e3, 330, sampleRate)).toBe(true);
	});

	it('asks the fundamental of the series test too', () => {
		// The Slow Climb shape with its fundamental taken away: 3g and 5g alone
		// reach the series ratio and rank, under the odd test's 0.12.
		const withG = partials([[164.81, 0.03], [329.63, 0.5], [494.4, 0.03], [659.3, 0.05], [824.1, 0.025]]);
		const without = partials([[164.81, 0.002], [329.63, 0.5], [494.4, 0.03], [659.3, 0.05], [824.1, 0.025]]);
		expect(isOctaveUpLock(withG, 329.63, sampleRate)).toBe(true);
		expect(isOctaveUpLock(without, 329.63, sampleRate)).toBe(false);
	});

	it('detectFrame leaves the frame unflagged', () => {
		const frame = detectFrame(dbOverTheBand(0.003), 0, makeMockDetector(284, 0.9) as any, null, { sampleRate });
		expect(frame.reading!.midi).toBe(61);
		expect(frame.reading!.octaveUp).toBeUndefined();
	});
});

/**
 * The upper-partial level: what a tongue that only damps the reed moves
 * (2026-12-12 Up to the Seventh). Read from the band, not from the pitch pick.
 */
describe('measureUpperBandRms', () => {
	const sampleRate = 44100;
	const f0 = 296.2; // D4, the take's pitch

	/** A D4 whose partials from the 4th up (1.18 kHz and above) are scaled by `upper`. */
	function d4(upper: number, extra?: (i: number) => number): Float32Array {
		const amps = [0.75, 0.2, 0.15, 0.2, 0.07, 0.1, 0.1, 0.04, 0.08, 0.03];
		const buf = new Float32Array(4096);
		for (let i = 0; i < buf.length; i++) {
			const t = i / sampleRate;
			let s = 0;
			amps.forEach((a, k) => {
				const f = f0 * (k + 1);
				s += (f >= 1000 ? a * upper : a) * Math.sin(2 * Math.PI * f * t);
			});
			buf[i] = 0.5 * s + (extra?.(i) ?? 0);
		}
		return buf;
	}

	it('reads the partials above 1.5 kHz and none of the fundamental', () => {
		const tone = new Float32Array(4096);
		const withPartial = new Float32Array(4096);
		for (let i = 0; i < tone.length; i++) {
			const t = i / sampleRate;
			tone[i] = 0.5 * Math.sin(2 * Math.PI * f0 * t);
			withPartial[i] = tone[i] + 0.05 * Math.sin(2 * Math.PI * 2400 * t);
		}
		// A half-scale fundamental alone leaves the band 60 dB down.
		expect(measureUpperBandRms(tone, sampleRate)!).toBeLessThan(0.0005);
		// A 2.4 kHz partial at 0.05 reads near its own RMS: the skirts of the
		// two cascades meet mid-band and cost it about 3 dB.
		const level = measureUpperBandRms(withPartial, sampleRate)!;
		expect(level).toBeGreaterThan((0.05 / Math.SQRT2) * 0.65);
		expect(level).toBeLessThan((0.05 / Math.SQRT2) * 0.85);
	});

	it('falls with the upper partials while the low ones hold', () => {
		const bright = measureUpperBandRms(d4(1), sampleRate)!;
		const damped = measureUpperBandRms(d4(0.1), sampleRate)!;
		// The 4th partial and up fell 20 dB; the 3rd (888 Hz) held, under the band.
		expect(20 * Math.log10(bright / damped)).toBeGreaterThan(15);
	});

	it('a ride burst above the band adds almost nothing', () => {
		const clean = measureUpperBandRms(d4(0.1), sampleRate)!;
		const ridden = measureUpperBandRms(
			d4(0.1, (i) => 0.1 * Math.sin((2 * Math.PI * 8000 * i) / sampleRate)),
			sampleRate
		)!;
		expect(ridden).toBeLessThan(clean * 1.1);
	});

	it('returns null on a window too short to settle the filters', () => {
		expect(measureUpperBandRms(new Float32Array(128), sampleRate)).toBeNull();
	});

	it('detectFrame stamps the level on confident readings only', () => {
		const confident = detectFrame(d4(1), 0, makeMockDetector(f0, 0.95) as any, null, { sampleRate });
		expect(confident.reading!.upperRms).toBeCloseTo(measureUpperBandRms(d4(1), sampleRate)!, 10);
		const weak = detectFrame(d4(1), 0, makeMockDetector(f0, 0.7) as any, null, { sampleRate });
		expect(weak.reading).toBeNull();
		expect(weak.weakReading!.upperRms).toBeUndefined();
	});

	it('reads the same level under either window anchor', () => {
		const det = makeMockDetector(f0, 0.95);
		const fromStart = detectFrame(d4(0.4), 1.0, det as any, null, { sampleRate }).reading!;
		const fromEnd = detectFrame(d4(0.4), 1.1, det as any, null, { sampleRate, windowAnchor: 'end' }).reading!;
		expect(fromEnd.upperRms).toBe(fromStart.upperRms);
	});
});

/**
 * Each frame also reads its newest 23 ms by itself (fine-pitch.ts), so a note
 * shorter than the window leaves a trace the window's own pitch does not.
 */
describe('detectFrame fine pitch track', () => {
	const sampleRate = 44100;
	/** A reed-like tone at `hz`: five harmonics falling off. */
	const tone = (hz: number): Float32Array => {
		const out = new Float32Array(4096);
		for (let i = 0; i < out.length; i++) {
			for (let k = 1; k <= 5; k++) out[i] += (0.2 / k) * Math.sin((2 * Math.PI * k * hz * i) / sampleRate);
		}
		return out;
	};

	it('carries seven sub-window pitches, their levels and their spacing on a confident reading', () => {
		const { reading } = detectFrame(tone(311.13), 0.5, makeMockDetector(311.13, 0.95) as any, null, { sampleRate });
		expect(reading!.finePitch).toHaveLength(7);
		for (const pitch of reading!.finePitch!) expect(pitch).toBeCloseTo(63, 1);
		expect(reading!.fineLevel).toHaveLength(7);
		for (const level of reading!.fineLevel!) expect(level).toBeGreaterThan(0.1);
		expect(reading!.fineStep).toBeCloseTo(320 / sampleRate, 9);
	});

	it('searches a confident frame around the pitch it reports after the stabilizer, not the raw pick', () => {
		// The pick is an octave over the tone; with no stabilizer the reading
		// reports it, and its sub-windows stay in that octave or read nothing.
		const { reading } = detectFrame(tone(311.13), 0.5, makeMockDetector(622.26, 0.95) as any, null, { sampleRate });
		expect(reading!.midi).toBe(75);
		for (const pitch of reading!.finePitch!) expect(pitch === 0 || Math.abs(pitch - 75) < 1).toBe(true);
	});

	it('carries them on a weak reading, searched over every lag', () => {
		// A weak pick a fifth off the tone: searched around it the tone would be
		// out of reach.
		const { weakReading } = detectFrame(tone(311.13), 0.5, makeMockDetector(466.16, 0.65) as any, null, { sampleRate });
		expect(weakReading!.finePitch).toHaveLength(7);
		for (const pitch of weakReading!.finePitch!) expect(pitch).toBeCloseTo(63, 1);
	});

	it('leaves them off under about 130 Hz, and off a window shorter than they reach', () => {
		const low = detectFrame(tone(110), 0.5, makeMockDetector(110, 0.95) as any, null, { sampleRate });
		expect(low.reading).not.toBeNull();
		expect(low.reading!.finePitch).toBeUndefined();
		expect(low.reading!.fineLevel).toBeUndefined();
		expect(low.reading!.fineStep).toBeUndefined();
		const short = detectFrame(tone(311.13).subarray(0, 2048), 0.5, makeMockDetector(311.13, 0.95) as any, null, { sampleRate });
		expect(short.reading!.finePitch).toBeUndefined();
	});
});

describe('isOctaveUpLock — the series test across a saxophone\'s band (2026-12-19, concert Ab3 on tenor)', () => {
	const sampleRate = 44100;
	const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']).octaveUp;

	/** A sum of sines at the given [frequency, amplitude] partials. */
	function partials(list: Array<[number, number]>, n: number = 4096): Float32Array {
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (const [f, a] of list) s += a * Math.sin((2 * Math.PI * f * i) / sampleRate);
			out[i] = s;
		}
		return out;
	}

	// The archive's median Ab3 read as Ab4: against the 415 Hz partial and its
	// octave the fundamental carries 0.054, the 3rd partial 0.068 and the 5th
	// 0.031. The odd pair reads 0.10, under the odd test's 0.12; the series
	// reads 0.15, with nothing in the bins between.
	/** A tenor Ab3 on its 2nd harmonic, its odd partials too weak for the odd test. */
	const weakOddAb3 = (): Float32Array =>
		partials([[207.65, 0.07], [415.3, 1.0], [622.95, 0.088], [830.6, 0.3], [1038.25, 0.04]]);

	it('flags it on a tenor, whose band the series test reads whole', () => {
		expect(isOctaveUpLock(weakOddAb3(), 415.3, sampleRate, tenor)).toBe(true);
	});

	it('does not flag it with no instrument: the measured ceiling, 370 Hz, stands there', () => {
		expect(isOctaveUpLock(weakOddAb3(), 415.3, sampleRate)).toBe(false);
	});

	it('does not flag a first mode leaked an octave down: a fundamental with no odd partials is not a series', () => {
		// The shape that set the 370 Hz ceiling (2026-05-19, a palm-key C5),
		// moved inside the tenor's band.
		const leak = partials([[207.65, 0.2], [415.3, 1.0], [830.6, 0.3], [1245.9, 0.1]]);
		expect(isOctaveUpLock(leak, 415.3, sampleRate, tenor)).toBe(false);
	});

	it('does not flag a genuine Ab4', () => {
		expect(isOctaveUpLock(partials([[415.3, 1.0], [830.6, 0.3], [1245.9, 0.1]]), 415.3, sampleRate, tenor)).toBe(false);
	});

	it('does not flag an upper-register G4 whose attack leaks its lower octave: a fundamental and a 5th partial with next to no 3rd', () => {
		// 2026-12-17, the opening G4 of an Eric Alexander take (written A5, the
		// first note on the neck vent): 196 Hz at 0.05 of the even pair and
		// 980 Hz at 0.04 for a third of a second, 588 Hz at 0.01 or under. A
		// real G3 under it would carry its 3rd partial above all.
		const leakyG4 = partials([[196, 0.055], [392, 0.85], [588, 0.008], [784, 0.15], [980, 0.045]]);
		expect(isOctaveUpLock(leakyG4, 392, sampleRate, tenor)).toBe(false);
	});

	it('asks the series to stand six times over the bins between its partials, where four is enough under 370 Hz', () => {
		// The Ab3's series with sound in the half-series bins, as an attack or
		// the band puts there: five times over them is not a series up here.
		const between: Array<[number, number]> = [[311.5, 0.013], [519.1, 0.013], [726.8, 0.013], [934.4, 0.013]];
		const smeared = partials([[207.65, 0.07], [415.3, 1.0], [622.95, 0.088], [830.6, 0.3], [1038.25, 0.04], ...between]);
		expect(isOctaveUpLock(smeared, 415.3, sampleRate, tenor)).toBe(false);
		// The same shape a major third lower, under the old ceiling: a lock.
		const low = partials([[164.81, 0.07], [329.63, 1.0], [494.4, 0.088], [659.3, 0.3], [824.1, 0.04], [247.2, 0.013], [412.0, 0.013], [576.8, 0.013], [741.7, 0.013]]);
		expect(isOctaveUpLock(low, 329.63, sampleRate, tenor)).toBe(true);
	});

	it('still asks the lower note for a fundamental', () => {
		const noFundamental = partials([[415.3, 1.0], [622.95, 0.088], [830.6, 0.3], [1038.25, 0.04]]);
		expect(isOctaveUpLock(noFundamental, 415.3, sampleRate, tenor)).toBe(false);
	});

	it('stops at the band\'s own series ceiling', () => {
		const band = { minFrequency: 160, maxFrequency: 1020, seriesMaxFrequency: 400 };
		expect(isOctaveUpLock(weakOddAb3(), 415.3, sampleRate, band)).toBe(false);
		expect(isOctaveUpLock(weakOddAb3(), 415.3, sampleRate, { ...band, seriesMaxFrequency: 420 })).toBe(true);
	});

	it('reads the series under 370 Hz as it did, odd partials or none', () => {
		// The floor on the 3rd partial applies above the old ceiling only.
		const e3 = partials([[164.81, 0.08], [329.63, 1.0], [659.3, 0.3]]);
		expect(isOctaveUpLock(e3, 329.63, sampleRate, tenor)).toBe(true);
		expect(isOctaveUpLock(e3, 329.63, sampleRate)).toBe(true);
	});
});
