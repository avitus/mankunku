/**
 * Trim a pre-armed capture down to the user's performance.
 *
 * Ear-training arms the mic, the onset worklet and the MediaRecorder when the
 * listening window opens — BEFORE the user plays — so the first note's attack
 * is inside the capture. That is the whole point: a capture armed by the note
 * it is meant to record can never contain that note's attack, because the
 * trigger (a confident pitch reading) needs most of an analyser window
 * (fftSize/sampleRate ≈ 93 ms at 4096/44.1k) of the note before it fires.
 *
 * The cost of arming early is a lead-in of arbitrary length — the user's
 * reaction time. That lead-in cannot simply be kept: `scoreAttempt` runs DTW
 * on raw onset times, and `rhythmDistance` saturates at one beat, so once the
 * whole performance sits more than ~a quarter-second late every match cost
 * pins to its ceiling and timing stops disambiguating the alignment. Measured
 * over the 21 diagnostic fixtures carrying a saved score, 12 change their
 * grade somewhere between a 0.25 s and a 0.5 s lead-in — takes with a missed
 * note are the sensitive ones, because there the rhythm term is precisely what
 * decides WHICH expected note went missing. (Since 2026-10-06 the aligner
 * removes the constant delay before pairing, so the lead-in no longer moves
 * the pairing; the trim keeps the frame the corpus was tuned in.)
 *
 * So the capture is armed early and then trimmed back to a fixed, small
 * pre-roll before the first PERFORMANCE reading. That reconstructs the frame
 * the old trigger-armed capture had (first note near t=0, which is what the
 * corpus was tuned against) while keeping the attack, which it did not have.
 *
 * "Performance" is not the same as "confident". McLeod clarity is amplitude-
 * invariant, so a pure tone at the noise floor reads as a confident pitch: the
 * metronome's ringing tail — a single ~271 Hz line at −58 dBFS decaying for
 * ~400 ms after each click on the 2026-09-03 tonic-turn take — produced 1.2 s
 * of clarity-0.9 readings before the player came in, 35–40 dB under the notes
 * that followed. Anchoring on those put the real first note at 1.6 s and the
 * segmenter cut three phantom notes out of the ring, which DTW then matched
 * against the expected line (1 of 4 hit, try-again, for a correct take). So a
 * run of readings that never comes within `PERFORMANCE_FLOOR_DB` of the
 * take's loudest reading is dropped before the trim anchors — wherever it
 * sits, since a click rings in a mid-phrase rest and after the last note
 * too. The unit is the RUN, not the reading: a run that reached performance
 * level keeps every reading, decay tail included, so the segmenter's tiers
 * see exactly the evidence they were tuned on (the corpus tracks real decays
 * down to −46 dB, and the re-articulation tiers read those tails).
 *
 * The rule is deliberately a pure function of the capture itself — gate,
 * then first surviving reading minus a constant — so the live path, the
 * authoritative replay rescore and /diagnostics all derive the same offset
 * from the same audio without threading a stored value through IndexedDB.
 * A short, isolated sound already present at arm can be the end of the
 * call itself. Only the completed capture applies the stricter opening
 * check below. The listening timer already knows when the call ends.
 */

import type { PitchReading, ReadingStream } from './pitch-frame';
import type { StretchNotch } from './level-notch';

/**
 * Audio kept ahead of the first confident pitch reading.
 *
 * Must exceed the detection lag it exists to undo — one analyser window
 * (~93 ms) plus a rAF tick (~17 ms), measured at ~190 ms on the 2026-08-10
 * pent-run capture — while staying under the ~250 ms where DTW alignment
 * used to flip (the aligner has removed the delay itself since 2026-10-06). 0.35 s clears the measured lag by ~160 ms and lands the
 * first note at ~0.16 s, essentially where the trigger-armed capture put it.
 */
export const PERFORMANCE_PREROLL_SECONDS = 0.35;

/**
 * Offsets below this are treated as no trim at all.
 *
 * Subtracting the offset leaves the first reading at `preroll` only to within
 * float rounding, so re-trimming an already-trimmed capture would otherwise
 * compute a residue on the order of 1e-17 s, rebuild every array and return a
 * "changed" capture. A microsecond is far below the 1/60 s reading grid, so
 * nothing real is ever discarded by rounding it away.
 */
const MIN_TRIM_SECONDS = 1e-6;

/**
 * How far under the take's loudest reading a run may sit and still be the
 * performance.
 *
 * Relative, not absolute: the mic runs with auto-gain OFF (capture.ts), so
 * absolute levels track the user's gain, while a bleed artefact scales with
 * the monitor and the played notes do not. Measured margins: the 2026-09-03
 * click ring peaks at RMS 0.0016 against a 0.185 loudest reading (−41 dB),
 * the 2026-07-08 four-to-five phantom at 0.0014 against 0.159 (−41 dB); the
 * corpus's softest real note peaks ~15 dB under its take's loudest. −30 dB
 * clears both by more than 10 dB.
 */
export const PERFORMANCE_FLOOR_DB = -30;

/**
 * A hole between consecutive readings longer than this ends a run.
 *
 * Readings arrive on a ~1/60 s grid and the detector drops frames at
 * clarity dips, so a decaying tail carries short holes; six frames keeps such
 * a tail attached to its note. A click's ring starts ≥ 100 ms after the click
 * and the silence before the player's entry is longer still, so phantoms
 * always stand as runs of their own.
 */
export const READING_RUN_GAP_SECONDS = 0.1;

/**
 * Fifth–Octave Resolve (2026-12-30): the call's Eb was in the mic from
 * sample zero, gone by 0.31 s even on the live clock, then over a second
 * without pitch. Its peak was 25.5–25.6 dB below the take's across five
 * replay phases. Of the other 70 WAVs the faintest first run surviving
 * the ordinary floor was 17.2 dB down. Keep even a faint opening if it
 * lasts past the pre-roll or the answer follows without a full pre-roll
 * of separation: the attack of an immediate answer belongs in the take.
 */
const CALL_TAIL_FLOOR_DB = -21;

/**
 * Drop every run of readings whose peak never reaches `floorDb` below the
 * loudest reading in `readings`.
 *
 * Returns the input array itself when nothing is dropped. A capture with no
 * performance at all (every run at the floor) keeps its loudest run — the
 * floor is relative, so there is nothing to measure it against, and the take
 * scores as it always did.
 */
export function dropSubFloorRuns(
	readings: PitchReading[],
	floorDb: number = PERFORMANCE_FLOOR_DB,
	gapSeconds: number = READING_RUN_GAP_SECONDS
): PitchReading[] {
	return gateRuns(readings, 'floor-only', floorDb, gapSeconds);
}

/** Only the final trim can compare a sound at arm with the whole answer. */
function gateRuns(
	readings: PitchReading[],
	mode: 'floor-only' | 'trim',
	floorDb: number = PERFORMANCE_FLOOR_DB,
	gapSeconds: number = READING_RUN_GAP_SECONDS
): PitchReading[] {
	if (readings.length === 0) return readings;

	let loudest = 0;
	for (const r of readings) if (r.rms > loudest) loudest = r.rms;
	const floor = loudest * Math.pow(10, floorDb / 20);
	const callFloor = loudest * Math.pow(10, CALL_TAIL_FLOOR_DB / 20);

	const kept: PitchReading[] = [];
	let dropped = false;
	let runStart = 0;
	let runPeak = 0;
	const flush = (end: number) => {
		const callTail = mode === 'trim' && runStart === 0 && end < readings.length &&
			readings[0].time <= READING_RUN_GAP_SECONDS &&
			readings[end - 1].time <= PERFORMANCE_PREROLL_SECONDS &&
			readings[end].time - readings[end - 1].time >= PERFORMANCE_PREROLL_SECONDS &&
			runPeak < callFloor;
		if (runPeak >= floor && !callTail) {
			for (let i = runStart; i < end; i++) kept.push(readings[i]);
		} else {
			dropped = true;
		}
	};

	for (let i = 0; i < readings.length; i++) {
		// A sub-floor trace just before the attack can be exactly six frames
		// away (2.667 - 2.567 s here). Roundoff must not join it to the
		// answer. Keep the original, inclusive gap for played notes and tails.
		const leadingTrace = mode === 'trim' && kept.length === 0 && runPeak < floor;
		const gap = i > runStart ? readings[i].time - readings[i - 1].time : 0;
		if (gap > gapSeconds || (leadingTrace && gap >= gapSeconds - MIN_TRIM_SECONDS)) {
			flush(i);
			runStart = i;
			runPeak = 0;
		}
		if (readings[i].rms > runPeak) runPeak = readings[i].rms;
	}
	flush(readings.length);

	return dropped ? kept : readings;
}

/**
 * When a listening window that allows `allowedSeconds` for the line should
 * close, on the readings' clock: that long after the first reading of the
 * performance, which is the reading `trimToPerformance` anchors the take on.
 * Null with no readings.
 *
 * The window used to be counted from the first confident reading of any
 * level. On the 2026-12-18 Root Climb take the band's decay read as a pitch
 * 0.09 s after the window opened, at 1% of the level of the notes; the player
 * came in 1.9 s later and the take's 3.6 s ran out inside the fourth note of
 * five. The floor is relative to the loudest reading so far, so a caller asks
 * again as readings arrive. Successively louder runs can move this estimate
 * more than once. The listening timer accepts only the first correction.
 *
 * `listenFrom` is from when the page listened for the entrance
 * (`entranceListeningStart`); readings before it take no part. Since
 * 2026-12-19 the capture can open on the call's own last note, which through
 * speakers reads 26 to 31 dB under the player (2026-12-22 Pent 1-3-5 Up
 * against two of the same player's takes): inside the floor, so it is kept,
 * and as the first reading of the capture it would anchor this count at the
 * arm instant. A take begun by a faint trace and answered a bar later would
 * then never have its time moved to the player, the fault of 2026-12-18 again.
 */
export function listeningDeadline(
	readings: PitchReading[],
	allowedSeconds: number,
	listenFrom: number = 0
): number | null {
	const heard = listenFrom > 0 ? readings.filter((r) => r.time >= listenFrom) : readings;
	const performance = dropSubFloorRuns(heard);
	return performance.length === 0 ? null : performance[0].time + allowedSeconds;
}

/**
 * How long after a call is over a reading can first be the player coming in.
 * It is how long the window took to open after that instant while the window
 * opened there: 0.051–0.127 s over the 651 Ear Training takes saved before
 * 2026-12-19, median 0.068 s.
 */
export const ENTRANCE_AFTER_CALL_SECONDS = 0.07;

/**
 * When, on a capture's clock (0 is the instant it was armed), a reading can
 * first be the player coming in. `secondsToCallEnd` is how long after the arm
 * instant the call is over (`getSecondsToCallEnd` in playback.ts): a beat
 * after its last sounding note. Zero when the call had been over for
 * `ENTRANCE_AFTER_CALL_SECONDS` by the time the capture opened, or there is
 * no call.
 *
 * Opening the capture and listening for the entrance were one thing until
 * 2026-12-19, both a beat after the call's last note. Since then the capture
 * opens half a beat before the answer's downbeat (`getHandoffTicks`), so that
 * a player who answers on the downbeat keeps the attack. Through speakers the
 * call's last note is then in the capture, and the detector reads it as a
 * confident pitch at once. On the 2026-12-22 Pent 1-3-5 Up take that reading
 * began the take, the tail faded 0.3 s later, the 2 s silence limit ended the
 * take, and the player, who came in a bar later, was not in the recording at
 * all (saved 1 of 3, the note "hit" being the call's own). In the 650 takes
 * before that change the player answers a bar later after 237 of the 524
 * calls that run to within a beat and a half of their bar line, and a bar at
 * 100 BPM is longer than the silence limit.
 *
 * So the two are apart again: the capture keeps its early start, and the
 * entrance is listened for from the instant it was until that day. A player
 * already playing by then begins the take with the first reading after it,
 * with the attack in the recording. Such a take's time (the line and two
 * beats) is counted from up to a beat after the entrance, as it was before
 * 2026-12-19 and up to a beat longer than in the two days after.
 *
 * An answer that starts and stops before this instant begins no take: the
 * page goes on waiting, as it did before 2026-12-19, when the window was not
 * open during that beat at all. An answer played in time cannot end there. It
 * has the call's shape, so its last note ends where the call's did, late in
 * the bar: of the 688 archive takes saved with their line, 557 follow such a
 * call and every one of those lines spans three beats or more. What can end
 * there is an answer given up inside its first beat.
 * The capture keeps it, and it is in the take that begins when the player
 * plays again. Telling it from the call's tail would take a level to compare
 * with, and before the player has played there is none.
 */
export function entranceListeningStart(secondsToCallEnd: number | null): number {
	if (secondsToCallEnd === null) return 0;
	return Math.max(0, secondsToCallEnd + ENTRANCE_AFTER_CALL_SECONDS);
}

export interface TrimmedCapture {
	readings: PitchReading[];
	/**
	 * Sub-threshold frames (`PitchReading.weak`), rebased with `readings` and
	 * with anything in the discarded lead-in dropped. Not floor-gated: they are
	 * only ever read inside the holes of `readings` (`findGhostNotes`).
	 */
	weakReadings: PitchReading[];
	/** Worklet onsets, rebased and with anything before the window dropped. */
	workletOnsets: number[];
	/** Sample-level notches (level-notch.ts), rebased like the onsets. Absent on a live capture. */
	notches?: StretchNotch[];
	/**
	 * The take read at other frame phases (`ReplayResult.alternates`), each
	 * floor-gated as `readings` is and moved by the same offset. Absent unless
	 * the replay was asked for them.
	 */
	alternates?: ReadingStream[];
	duration: number;
	/**
	 * Seconds removed from the front. Add to the capture's
	 * `recordingTransportSeconds` to keep bleed evidence aligned to the beat
	 * grid; the untrimmed value still describes the stored blob's t=0.
	 */
	offset: number;
}

/**
 * Drop the runs that never reach performance level, then everything more than
 * `preroll` ahead of the first surviving reading, and rebase what is left to
 * the new origin.
 *
 * A capture with no readings is returned untouched (offset 0) — there is no
 * performance to centre on, and a silent take should still carry its full
 * duration so bleed evidence covers the window that was actually recorded.
 *
 * `weakReadings` (the detector's sub-threshold frames) ride the same offset;
 * pass them whenever the result is segmented, or ghosted notes are lost.
 */
export function trimToPerformance(
	readings: PitchReading[],
	workletOnsets: number[],
	duration: number,
	preroll: number = PERFORMANCE_PREROLL_SECONDS,
	weakReadings: PitchReading[] = [],
	notches?: StretchNotch[],
	alternates?: ReadingStream[]
): TrimmedCapture {
	const performance = gateRuns(readings, 'trim');
	/** The other phases' streams, gated as the first is and moved onto its trimmed clock. */
	const others = (offset: number): { alternates?: ReadingStream[] } =>
		alternates
			? {
					alternates: alternates.map((stream) => ({
						readings: gateRuns(stream.readings, 'trim')
							.filter((r) => !offset || r.time >= offset)
							.map((r) => (offset ? { ...r, time: r.time - offset } : r)),
						weakReadings: offset
							? stream.weakReadings.filter((r) => r.time >= offset).map((r) => ({ ...r, time: r.time - offset }))
							: stream.weakReadings
					}))
				}
			: {};
	// Without a primary anchor the other phases still vote on the original clock.
	const offset = performance.length ? performance[0].time - preroll : 0;
	if (offset < MIN_TRIM_SECONDS) {
		return { readings: performance, weakReadings, workletOnsets, notches, ...others(0), duration, offset: 0 };
	}

	return {
		...others(offset),
		readings: performance.map((r) => ({ ...r, time: r.time - offset })),
		weakReadings: weakReadings
			.filter((r) => r.time >= offset)
			.map((r) => ({ ...r, time: r.time - offset })),
		// Onsets inside the discarded lead-in describe audio the segmenter can
		// no longer see; keeping them would place attacks at negative times.
		workletOnsets: workletOnsets.filter((t) => t >= offset).map((t) => t - offset),
		notches: notches
			?.filter((n) => n.time >= offset)
			.map((n) => ({ ...n, time: n.time - offset, stretchEnd: n.stretchEnd - offset })),
		duration: Math.max(0, duration - offset),
		offset
	};
}

/**
 * Audio a live capture keeps past its last pitch reading, so the final note's
 * segment does not end on its last frame.
 */
export const LAST_READING_TAIL_SECONDS = 0.1;

/**
 * The duration a live capture is segmented over: through its last reading
 * plus `LAST_READING_TAIL_SECONDS`, or 0 with no readings.
 *
 * Not the notional phrase length — the player starts late by their reaction
 * latency, so the final note can land after the phrase end and a
 * phrase-length bound truncates it. Not the blob's length either: the
 * recorder runs on to wherever the window closed.
 */
export function durationThroughLastReading(readings: PitchReading[]): number {
	const last = readings[readings.length - 1];
	return last ? last.time + LAST_READING_TAIL_SECONDS : 0;
}

/**
 * The frame /diagnostics replays a saved recording in: the one its own
 * scoring path segmented.
 *
 * Only ear training trims — live and in the authoritative blob rescore, which
 * segments over the blob's duration. Lick practice segments its window
 * untrimmed and ungated (one continuous detector, windows opening on a bar
 * line), so trimming its recordings here would move every time on the panel
 * and let the gate or the pre-roll change the segmentation the moment a
 * take's first note lands past the pre-roll. Its close path has no rescore,
 * so its duration is the live one, `durationThroughLastReading`, and the
 * blob's length would stretch the last note's segment to wherever the
 * recorder stopped. A recording with no stated `source` is replayed as given:
 * every writer has stamped metadata since 2026-04, months before the capture
 * was pre-armed (2026-08-09), so such a record is an ear-training take the
 * trim would not move.
 *
 * `raw` is a `ReplayResult`. The untrimmed frames hand its arrays back as
 * given, with `offset` 0.
 */
export function diagnosticsReplayFrame(
	source: string | null | undefined,
	raw: { readings: PitchReading[]; weakReadings: PitchReading[]; onsets: number[]; duration: number; notches?: StretchNotch[]; alternates?: ReadingStream[] }
): TrimmedCapture {
	if (source === 'ear-training') {
		// The rescore's frame, other frame phases included when the replay read them.
		return trimToPerformance(raw.readings, raw.onsets, raw.duration, undefined, raw.weakReadings, raw.notches, raw.alternates);
	}
	const untrimmed: TrimmedCapture = {
		readings: raw.readings,
		weakReadings: raw.weakReadings,
		workletOnsets: raw.onsets,
		notches: raw.notches,
		duration: raw.duration,
		offset: 0
	};
	if (source === 'lick-practice') {
		// Its close path scores the live frames: it never held the samples.
		return { ...untrimmed, notches: undefined, duration: durationThroughLastReading(raw.readings) };
	}
	return untrimmed;
}

/**
 * How far ahead of a fixed entrance the capture window opens.
 *
 * `rebaseToAnchor` keeps events slightly BEFORE the anchor because an attack
 * played exactly on the downbeat starts sounding before either detector can
 * report it at the anchor itself — the onset worklet fires on the transient
 * and a confident pitch reading needs most of an analyser window after that.
 * The tolerance must sit above attack-transient scale (the segmenter's own
 * attack windows are ~50-80 ms) and below one beat at the fastest supported
 * tempo (250 ms at 240 BPM), so the previous count-in click never survives.
 */
export const ANCHOR_EARLY_TOLERANCE_SECONDS = 0.15;

export interface RebasedCapture {
	readings: PitchReading[];
	workletOnsets: number[];
}

/**
 * Rebase a running capture onto a known entrance time.
 *
 * The counterpart of `trimToPerformance` for flows where the entrance is
 * scheduled rather than reacted to: record-a-lick keeps the pitch and onset
 * detectors running from the top of the count-in (arming at the downbeat
 * would clip the first attack — see the module header) and then, once the
 * take ends, discards the count-in and re-origins everything on the bar-3
 * downbeat. There is no reaction-time lead-in to trim, so no preroll; events
 * inside the small tolerance window come out at slightly negative times on
 * purpose, and the quantizer clamps them to the first beat.
 *
 * `anchorOffset` is the entrance in the capture's own timebase — anchor
 * context time minus the detectors' shared epoch.
 */
export function rebaseToAnchor(
	readings: PitchReading[],
	workletOnsets: number[],
	anchorOffset: number,
	tolerance: number = ANCHOR_EARLY_TOLERANCE_SECONDS
): RebasedCapture {
	const cutoff = anchorOffset - tolerance;
	return {
		readings: readings
			.filter((r: PitchReading) => r.time >= cutoff)
			.map((r: PitchReading) => ({ ...r, time: r.time - anchorOffset })),
		workletOnsets: workletOnsets
			.filter((t: number) => t >= cutoff)
			.map((t: number) => t - anchorOffset)
	};
}
