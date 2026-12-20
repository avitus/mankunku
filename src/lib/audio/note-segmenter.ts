/**
 * Note segmentation: combine pitch readings + onset timestamps into DetectedNote[].
 *
 * Each onset starts a new note. The pitch is picked by a clarity-weighted
 * pitch-class vote followed by a nearest-octave tie-break. Duration is the
 * time to the next onset (or end of recording).
 */

/**
 * Speaker→mic latency window for treating a worklet onset as bleed from a
 * scheduled audible event (metronome click, backing-track hit). Below the
 * lower bound, a worklet onset that close to a scheduled event is more
 * likely the player articulating on the beat than acoustic bleed; above
 * the upper bound, the event is too far in the past to plausibly be the
 * cause. The 50–200 ms range covers typical Web Audio buffer + room
 * propagation while staying clear of fast tongued re-articulations on a
 * beat (worklet detection latency ~30–50 ms on direct instrument input).
 */
const BLEED_LATENCY_MIN = 0.050;
const BLEED_LATENCY_MAX = 0.200;

import type { DetectedNote } from '$lib/types/audio';
import type { PitchReading } from './pitch-detector';
import { OCTAVE_CONFIRM_FRAMES, WARMUP_FRAMES } from './pitch-frame';
import { isTonguedNotch, type PitchStretch, type StretchNotch } from './level-notch';
import { TAIL_RISE_DB } from './release-tail';
import { median } from '$lib/util/median';

/**
 * Warmup frames (emitted during the octave stabilizer's warmup window) are
 * down-weighted because raw MIDI passes through unstabilized and often
 * reflects attack-transient partials.
 */
const WARMUP_WEIGHT_FACTOR = 0.25;

/**
 * Length of the pitch analyser's window: fftSize 4096 at 44.1 kHz (85 ms at
 * 48 kHz — the longer value is used so a reading is never credited to an
 * onset it could not have heard). A reading describes the audio inside ONE
 * such window, so a reading that starts less than this before the next onset
 * is already looking at that attack, not at the event before it.
 */
const ANALYSER_WINDOW_SECONDS = 4096 / 44100;

function readingWeight(r: PitchReading): number {
	const w = r.clarity * r.clarity;
	return r.warmup ? w * WARMUP_WEIGHT_FACTOR : w;
}

/**
 * Validate worklet onsets against pitch readings.
 *
 * An onset is only valid if there's a pitch reading within a short window
 * after it. This filters out false onsets from metronome bleed (percussion
 * sounds have low clarity and don't produce pitch readings) or other
 * environmental noise picked up by the mic.
 *
 * The reading has to be the onset's OWN. A pitched reading that starts within
 * one analyser window of the NEXT onset is looking at that attack — so it can
 * vouch for the next onset, never for this one. The 2026-09-09 "blue-note-drop"
 * take is the reference: the capture is pre-armed, so the downbeat click the
 * player came in on sits 135 ms ahead of the first note's attack. The worklet
 * fired on the click, and the A3's first reading — a window starting 91 ms
 * after the click and already reaching past the A3's own onset — validated it.
 * The A3 was cut into a 177 ms head and a body, both A3, each behind a real
 * attack, and DTW matched the head to the first expected note and the body to
 * the second (a G3): a correct take saved as 2 of 3. A click produces no
 * pitched window of its own; only borrowing the note's could keep it.
 *
 * Returns the surviving onsets in ascending order.
 *
 * @param onsets - Raw onset timestamps (seconds, relative to recording start)
 * @param readings - Pitch readings (sorted by time)
 * @param window - Max time after onset to look for a pitch reading (seconds)
 * @returns Filtered onsets confirmed by pitch data
 */
export function validateOnsets(
	onsets: number[],
	readings: PitchReading[],
	window: number = 0.15
): number[] {
	if (readings.length === 0) return [];

	const sorted = [...onsets].sort((a, b) => a - b);
	return sorted.filter((onset, i) => {
		const next = i + 1 < sorted.length ? sorted[i + 1] : Infinity;
		// A reading vouches for this onset only inside [onset, onset + window]
		// AND with its whole analyser window ahead of the next onset.
		const latest = Math.min(onset + window, next - ANALYSER_WINDOW_SECONDS);
		for (const r of readings) {
			if (r.time > latest) break; // readings are sorted
			if (r.time >= onset) return true;
		}
		return false;
	});
}

/**
 * Segment pitch readings into discrete notes using onset boundaries.
 *
 * @param readings - Pitch readings from the pitch detector (sorted by time)
 * @param onsets - Onset timestamps in seconds (sorted, relative to recording start)
 * @param recordingDuration - Total recording duration in seconds
 * @param minNoteDuration - Minimum note duration to keep (filters glitches)
 * @param workletOnsets - Optional raw AudioWorklet onset timestamps. When
 *   supplied (and non-empty), consecutive same-MIDI notes whose boundary
 *   has no nearby worklet onset are merged — the pitch detector can split
 *   a sustained note via brief clarity dropouts or sub-harmonic glitches,
 *   and the absence of an amplitude attack proves the split is artificial.
 *   Pass the unprocessed worklet onsets (not the resolved/validated set),
 *   since resolveOnsets mixes in pitch-derived starts that we explicitly
 *   want to ignore here.
 * @param weakReadings - Optional sub-threshold frames from the same capture
 *   (`getWeakReadings()` / `ReplayResult.weakReadings`, same time base as
 *   `readings`). When supplied, ghosted notes recovered from them
 *   (`findGhostNotes`) are carved into the result — omitting them at a call
 *   site silently drops every ghosted note the player played.
 */
export function segmentNotes(
	readings: PitchReading[],
	onsets: number[],
	recordingDuration: number,
	minNoteDuration: number = 0.05,
	onsetGuard: number = 0.08,
	minReadings: number = 3,
	workletOnsets?: number[],
	bleedOnsets?: number[],
	articulationOnsets?: number[],
	weakReadings?: PitchReading[]
): DetectedNote[] {
	if (readings.length === 0) return [];

	/** Carve the capture's ghost notes into `merged` — last, so no merge pass reaches across one. */
	const withGhosts = (merged: DetectedNote[]): DetectedNote[] =>
		weakReadings && weakReadings.length > 0
			? insertGhostNotes(merged, findGhostNotes(readings, weakReadings), minNoteDuration)
			: merged;

	// If no onsets detected, treat all readings as one note
	const boundaries = onsets.length > 0
		? onsets
		: [readings[0].time];

	// Amplitude-derived boundary times, for the onset-guard provenance check
	// below. Null when the caller supplies neither list (legacy callers) —
	// in that mode every boundary is guarded, preserving prior behaviour.
	const amplitudeOnsets =
		workletOnsets !== undefined || articulationOnsets !== undefined
			? [...(workletOnsets ?? []), ...(articulationOnsets ?? [])].sort((a, b) => a - b)
			: null;

	const sortedArticulations =
		articulationOnsets !== undefined ? [...articulationOnsets].sort((a, b) => a - b) : null;

	const notes: DetectedNote[] = [];

	for (let i = 0; i < boundaries.length; i++) {
		const segStart = boundaries[i];
		const segEnd = i < boundaries.length - 1
			? boundaries[i + 1]
			: recordingDuration;

		const duration = segEnd - segStart;
		if (duration < minNoteDuration) continue;

		// Collect pitch readings within this segment.
		// For segments after the first, skip readings within the onset guard
		// window — the FFT buffer still contains audio from the previous note,
		// so early readings report stale pitch values. That rationale only
		// holds for AMPLITUDE-derived boundaries (worklet or articulation
		// onsets): a pitch-derived boundary (stable-run prepend, reading-gap
		// or legato-transition onset) starts exactly where the readings
		// already show the new pitch — guarding those throws away the very
		// frames that define the note. The 2026-07-25 "root-frame" diagnostic
		// is the reference: the guard ate five of the six B♭ frames of a
		// stable-run segment, a McLeod C3 subharmonic glitch won the vote,
		// and the sandwich collapse then swallowed C–B♭–C into one long C.
		//
		// Inside the guard window only a frame that reads the previous note is
		// stale — that is the whole charge against it. A frame on another
		// pitch is the new note, and may be all of it: the 2026-09-16
		// "sharp-9-flat-9-dom" A3 was tracked for five frames before the
		// downbeat kick blanked it, every one inside the window, and the G#
		// that followed without an onset of its own took the segment over.
		const guarded =
			i > 0 &&
			(amplitudeOnsets === null ||
				hasOnsetNear(amplitudeOnsets, segStart, ONSET_GUARD_MATCH_WINDOW));
		const effectiveStart = guarded ? segStart + onsetGuard : segStart;
		const staleMidi = notes.length > 0 ? notes[notes.length - 1].midi : null;
		// A tongued REPEAT is the previous note's pitch, so the same charge
		// would throw the repeat itself away — see `envelopeRestartsAt`.
		const repeats =
			guarded &&
			staleMidi !== null &&
			sortedArticulations !== null &&
			hasOnsetNear(sortedArticulations, segStart, ONSET_GUARD_MATCH_WINDOW) &&
			envelopeRestartsAt(readings, segStart, effectiveStart, staleMidi);
		let segReadings = readings.filter(
			(r) =>
				r.time < segEnd &&
				(r.time >= effectiveStart ||
					(r.time >= segStart && (repeats || (staleMidi !== null && r.midi !== staleMidi))))
		);
		// Fallback: if the guard window ate all readings (very short note),
		// use the unguarded range so the note isn't silently dropped.
		if (segReadings.length === 0 && guarded) {
			segReadings = readings.filter(
				(r) => r.time >= segStart && r.time < segEnd
			);
		}

		if (segReadings.length === 0) continue;

		// Split on durable pitch changes (legato transitions produce no
		// amplitude-based onset). Each sub-segment becomes its own note.
		// Use segStart (not effectiveStart) so the emitted note's onsetTime
		// matches the caller's onset — the guard only affects which readings
		// are scanned, not the reported note boundary.
		const subSegments = splitByPitchChange(segReadings, segStart, segEnd);
		const completedWarmup = completedWarmupFrames(segReadings);

		for (const sub of subSegments) {
			const prevMidi = notes.length > 0 ? notes[notes.length - 1].midi : null;
			const note = emitNote(
				sub.readings,
				sub.start,
				sub.end - sub.start,
				prevMidi,
				minReadings,
				minNoteDuration,
				completedWarmup
			);
			if (note) notes.push(note);
		}
	}

	// Cross-segment octave-artifact collapse. A McLeod subharmonic glitch
	// at a note's attack can produce a brief ±12 sub-segment in the PREVIOUS
	// segment (the glitch frames sit before the worklet onset boundary).
	// The within-segment collapseOctaveArtifacts can't see across boundaries,
	// so apply the same shape here. Walk in reverse so an earlier splice
	// doesn't reindex elements still under inspection. Threshold mirrors
	// MIN_DURABLE_SUB_DURATION (0.15s) — real grace notes ≥ 150ms are kept.
	//
	// The fragment is as long as its own frames, not as its segment: a
	// reading-derived onset sits ATTACK_LATENCY ahead of the first frame after
	// a hole, and the 2026-07-25 Root Frame C3 head, six frames (0.1 s), then
	// spanned exactly 0.15 s from its onset at two frame phases of five and
	// stood as a note. Two octaves count as one does: a pick at a quarter of
	// the pitch is the same artifact (see `isOctaveArtifactInterval`).
	for (let k = notes.length - 2; k >= 0; k--) {
		const cur = notes[k];
		const next = notes[k + 1];
		if (cur.duration >= next.duration) continue;
		const end = cur.onsetTime + cur.duration;
		const own = readings.filter((r) => r.time >= cur.onsetTime && r.time < end);
		if (!isOctaveArtifactInterval(cur.midi, next.midi, own)) continue;
		const sounded = own.length > 0 ? Math.min(cur.duration, end - own[0].time) : cur.duration;
		if (sounded < MIN_DURABLE_SUB_DURATION) notes.splice(k, 1);
	}

	// Octave RESPELL of a re-attacked sliver — the counterpart of the deletion
	// walk above for the note BEFORE the sliver. A sub-150 ms note exactly an
	// octave from the longer note it follows, whose octave the note after it
	// does not continue, and around which the raw frequencies carry the
	// neighbour's fundamental on ≥ OCTAVE_ARTIFACT_RAW_MATCH of frames, is that
	// note's pitch spoken on the wrong partial. It keeps its attack (the
	// boundary may well be a real tongue, which is exactly why
	// mergeOctaveBoundariesWithoutAttack below refuses to merge it) and takes
	// the neighbour's octave.
	//
	// Reference: the 2026-09-09 "climb-to-five" take — a re-tongued G3 whose
	// first ~70 ms speak on the 2nd harmonic (392 Hz carries 5–7× the
	// fundamental's energy until the reed settles). The shape tier found the
	// tongue at 1.38 s and the worklet reported the same attack's energy rise
	// 78 ms later, so the transient became a 5-frame note of its own that voted
	// G4 and scored the second G3 as a wrong pitch. A genuinely played G4
	// contains no 196 Hz, so its raw frames never read it; here the 196 Hz pick
	// returns on the sliver's last frame and the frame after it. The frames
	// judged are the sliver's own plus the first analyser window past the
	// boundary that ended it: an amplitude onset that brings no new pitch
	// within a window of itself did not end the note (the octave stabiliser's
	// confirm inertia also shifts the reported octave a frame or two late, so
	// a 5-frame sliver can carry only one of its own fundamental frames). A
	// frame that DOES read the next note's pitch counts against the respell,
	// so a real leap into a different note stays as played, and a leap whose
	// upper octave CONTINUES into the next note is skipped outright — that
	// sliver is the leap's own attack.
	for (let k = 1; k < notes.length; k++) {
		const prev = notes[k - 1];
		const cur = notes[k];
		const next = notes[k + 1];
		if (Math.abs(cur.midi - prev.midi) !== 12) continue;
		if (cur.duration >= MIN_DURABLE_SUB_DURATION || cur.duration >= prev.duration) continue;
		if (next && next.midi === cur.midi) continue;
		const until = cur.onsetTime + cur.duration + ANALYSER_WINDOW_SECONDS;
		const frames = readings.filter((r) => r.time >= cur.onsetTime && r.time < until);
		if (rawMidiMatchFraction(frames, prev.midi) < OCTAVE_ARTIFACT_RAW_MATCH) continue;
		notes[k] = { ...cur, midi: prev.midi };
	}

	const boundaryMerged = mergeSemitoneBoundaryFragments(
		notes, readings,
		workletOnsets === undefined && articulationOnsets === undefined ? onsets : workletOnsets ?? [],
		bleedOnsets ?? [], articulationOnsets ?? []
	);

	// Sandwich rule: a note that is ±12 from BOTH neighbors when those
	// neighbors share the same midi is a stuck-octave artifact — typically
	// the pitch detector locking onto the 2nd harmonic for a stretch in the
	// middle of a sustained note. Merge the three into one continuous note
	// regardless of the middle note's duration. Genuine fast octave
	// displacement is rare enough, and bracketing same-pitch neighbors is
	// strong evidence the middle is detection error rather than music.
	const sandwiched = collapseSandwichArtifacts(boundaryMerged);

	// Same-pitch attack-evidence merge. Both extractOnsetsFromReadings and
	// splitOnReadingGaps can manufacture a same-MIDI boundary from a pure
	// clarity dropout — there is no audio attack there, only the pitch
	// tracker losing the signal for a few frames. When the caller passes
	// the raw worklet onsets we can prove the boundary is artificial: a
	// real re-articulation produces an amplitude transient the worklet
	// catches, so an unsupported same-MIDI boundary collapses.
	const haveAttackEvidence =
		(workletOnsets && workletOnsets.length > 0) ||
		(articulationOnsets && articulationOnsets.length > 0);
	if (!haveAttackEvidence) return withGhosts(mergeWholeNoteOctaveUpLocks(sandwiched, readings));

	const samePitchMerged = mergeSamePitchWithoutAttack(
		sandwiched,
		workletOnsets ?? [],
		undefined,
		bleedOnsets,
		articulationOnsets
	);

	// Octave-boundary merge. McLeod can sustainably lock onto the second
	// harmonic of a low note (its half-period), producing a spurious
	// upper-octave segment adjacent to the true fundamental segment.
	// When two adjacent notes are exactly an octave apart, no real attack
	// at the boundary, AND the higher segment's RAW frequencies contain
	// multiple frames matching the lower segment's pitch (which they
	// wouldn't if the upper octave were genuinely present in the audio),
	// the upper segment is a stabilizer-locked harmonic. Collapse to lower.
	const octaveMerged = mergeOctaveBoundariesWithoutAttack(
		samePitchMerged,
		readings,
		workletOnsets ?? [],
		undefined,
		bleedOnsets
	);

	// Whole-note octave-up locks: a low note whose fundamental never surfaces as
	// its own segment reads an octave high across the entire note, so the
	// adjacent-segment merge above can't reach it. Drop it here on a strong
	// majority of octave-up-flagged frames.
	return withGhosts(mergeWholeNoteOctaveUpLocks(octaveMerged, readings));
}

/**
 * How far back from a re-articulation onset the stop is looked for, and how
 * far under the repeat's floor it must have fallen — `hasBandStopAtOnset`'s
 * stop window and ratio.
 */
const REPEAT_STOP_WINDOW = 0.15;
const REPEAT_STOP_RATIO = 0.5;

/**
 * Whether the frames just after a re-articulation onset that still read the
 * previous note's MIDI are a REPEAT of that note and not its tail: the
 * envelope floor stopped before the onset and those frames carry it restarted.
 *
 * The onset guard drops such frames as stale, and for a repeat that is long
 * enough nothing is lost. For a short one it is most of the note. 2026-11-15
 * "through-the-blue-to-the-root-2": the envelope tier found the tongued F3
 * repeat at 0.863 s, the guard dropped its first five frames as the previous
 * F, and with no onset for the G3 that follows 0.19 s later the two F frames
 * left never made a stable run. The G took the segment from 0.863 s and the
 * repeat the tiers had just found was scored MISSED.
 *
 * Not every re-articulation onset is a repeat, though, which is why the floor
 * is asked. The HF and shape tiers also fire on the transient of a slur into
 * another note, and there the frames after the onset are the old pitch
 * gliding away; kept, they become a sliver note of their own. Lowest floor
 * (`rmsMin`) over the REPEAT_STOP_WINDOW before the onset against the median
 * floor of the previous-MIDI frames inside the guard window:
 *
 *   through-the-blue-to-the-root-2, tongued F3 repeat ............. 0.23
 *   recorder corpus, chromatic-below-chord-tones Db4 slurring to C . 0.88
 *   recorder corpus, go-chromatic Ab3 slurring to F#3 .............. 0.93
 *
 * Only a re-articulation onset is asked. Those are found inside a same-MIDI
 * run, so the pitch on both sides is one note's by construction; a worklet
 * onset says nothing about pitch, and extending the rule to it took the A3
 * out of the 2026-10-03 Honeysuckle Rose take. Readings without `rmsMin`
 * (pre-2026-07-25 diagnostic JSON) keep the guard.
 */
function envelopeRestartsAt(
	readings: PitchReading[],
	onset: number,
	guardEnd: number,
	midi: number
): boolean {
	let stopFloor = Infinity;
	const repeat: number[] = [];
	for (const r of readings) {
		if (r.time < onset - REPEAT_STOP_WINDOW) continue;
		if (r.time >= guardEnd) break;
		if (r.midi !== midi || r.rmsMin == null) continue;
		if (r.time < onset) stopFloor = Math.min(stopFloor, r.rmsMin);
		else repeat.push(r.rmsMin);
	}
	if (stopFloor === Infinity || repeat.length < PITCH_CHANGE_MIN_HOLD) return false;
	return stopFloor < median(repeat) * REPEAT_STOP_RATIO;
}

/**
 * Match window for deciding whether a segment boundary IS an amplitude
 * onset (worklet or articulation). Boundaries inherit their exact float
 * values from those lists when amplitude-derived, so this only needs to
 * absorb resolveOnsets' dedup adjustments — deliberately much tighter than
 * SAME_PITCH_ATTACK_WINDOW, which asks the different question "is there an
 * attack anywhere NEAR this boundary".
 */
const ONSET_GUARD_MATCH_WINDOW = 0.02;

/**
 * Window for treating a worklet onset as evidence of a real attack at a
 * segment boundary. 75 ms is wider than typical worklet detection latency
 * (~20–40 ms after the transient) but narrower than even 32nd-note
 * articulations at 200 BPM (75 ms apart), so real repeated articulations
 * never get merged.
 */
const SAME_PITCH_ATTACK_WINDOW = 0.075;

/**
 * A held pitch near a rounding boundary can alternate between adjacent MIDI
 * numbers without changing note (2026-11-17 soprano Third–Fifth Rise: roughly
 * 70.48–70.57 became five notes). Join only continuous, attack-free fragments
 * whose central 80% of measured pitches all stay within 15 cents of ONE
 * shared rounding boundary. Real semitone steps, silence and re-articulations
 * keep their boundaries. The whole run is checked so gradual drift cannot
 * chain together different pitches. No expected phrase enters this decision.
 */
function mergeSemitoneBoundaryFragments(
	notes: DetectedNote[],
	readings: PitchReading[],
	workletOnsets: number[],
	bleedOnsets: number[],
	articulationOnsets: number[]
): DetectedNote[] {
	const sortedWorklet = [...workletOnsets].sort((a, b) => a - b);
	const sortedBleed = [...bleedOnsets].sort((a, b) => a - b);
	const sortedArticulations = [...articulationOnsets].sort((a, b) => a - b);
	const result: DetectedNote[] = [];
	let group: DetectedNote[] = [];
	// Use the measured frequency: the stabilizer's warmup vote can shift
	// midiFloat by a semitone at this very boundary (70.50 reported as 69.50
	// while the seed still says MIDI 70). That is not a physical pitch change.
	const measuredPitch = (r: PitchReading) => 69 + 12 * Math.log2(r.frequency / 440);
	const framesFor = (parts: DetectedNote[]) => readings.filter(r =>
		r.time >= parts[0].onsetTime &&
		r.time < parts[parts.length - 1].onsetTime + parts[parts.length - 1].duration);
	const flush = () => {
		if (group.length === 0) return;
		if (group.length === 1) result.push(group[0]);
		else {
			const frames = framesFor(group);
			const pitch = median(frames.filter(r => !r.warmup).map(measuredPitch));
			const midi = Math.round(pitch);
			result.push({
				midi,
				// Include both sides of the boundary in the intonation estimate.
				cents: Math.round(100 * (pitch - midi)),
				onsetTime: group[0].onsetTime,
				duration: group[group.length - 1].onsetTime + group[group.length - 1].duration - group[0].onsetTime,
				clarity: frames.reduce((sum, r) => sum + r.clarity, 0) / frames.length
			});
		}
	};
	for (const cur of notes) {
		const candidate = [...group, cur];
		const low = Math.min(...candidate.map(n => n.midi));
		const high = Math.max(...candidate.map(n => n.midi));
		const boundary = low + 0.5;
		const nearBoundary = high - low === 1 && candidate.every(n =>
			Math.abs(n.midi + n.cents / 100 - boundary) <= 0.15);
		const hasAttack = hasRealAttackNear(sortedWorklet, cur.onsetTime, SAME_PITCH_ATTACK_WINDOW, sortedBleed) ||
			hasOnsetNear(sortedArticulations, cur.onsetTime, SAME_PITCH_ATTACK_WINDOW);
		if (group.length > 0 && nearBoundary && !hasAttack) {
			const frames = framesFor(candidate);
			const pitches = frames.map(measuredPitch).sort((a, b) => a - b);
			const continuous = frames.every((r, i) => i === 0 || r.time - frames[i - 1].time <= 0.05);
			// A leading fragment may be entirely warmup. Keep those frames for
			// continuity, but choose the nearest semitone from the confirmed
			// body's median so attack transients cannot choose its pitch.
			if (frames.length >= PITCH_CHANGE_MIN_HOLD * 2 &&
				frames.filter(r => !r.warmup).length >= PITCH_CHANGE_MIN_HOLD && continuous &&
				pitches[Math.floor(pitches.length * 0.1)] >= boundary - 0.15 &&
				pitches[Math.ceil(pitches.length * 0.9) - 1] <= boundary + 0.15) {
				group.push(cur);
				continue;
			}
		}
		flush();
		group = [cur];
	}
	flush();
	return result;
}

/** How far a note's start may sit from the onset that made it and still be that onset. */
const ONSET_MATCH_TOLERANCE = 0.005;

/**
 * Merge consecutive same-MIDI notes whose boundary has no worklet onset
 * within ±window. The merged note spans the union of the two; cents and
 * clarity are duration-weighted averages so a long sustain isn't overridden
 * by a brief glitch fragment.
 *
 * Different-MIDI neighbours are passed through untouched — pitch transitions
 * are handled upstream by splitByPitchChange and don't need attack evidence.
 *
 * `bleedOnsets` (optional): scheduled times of audible events that bleed
 * into the mic (typically metronome clicks). A worklet onset that falls
 * in the speaker→mic latency window after one of these is treated as
 * acoustic bleed, not an instrument attack, so the same-MIDI split it
 * caused collapses. Without this, a metronome click sitting in the
 * middle of a sustained note manufactures a phantom re-articulation.
 */
export function mergeSamePitchWithoutAttack(
	notes: DetectedNote[],
	workletOnsets: number[],
	window: number = SAME_PITCH_ATTACK_WINDOW,
	bleedOnsets?: number[],
	articulationOnsets?: number[]
): DetectedNote[] {
	if (notes.length < 2) return notes;
	const articulations = articulationOnsets ?? [];
	if (workletOnsets.length === 0 && articulations.length === 0) return notes;

	// hasRealAttackNear's early-return assumes ascending order. The live
	// worklet emits in time order so this is usually true, but sort a
	// shallow copy defensively so an unsorted caller can't silently
	// produce wrong merges.
	const sortedOnsets = [...workletOnsets].sort((a, b) => a - b);
	const sortedArticulations = [...articulations].sort((a, b) => a - b);
	const sortedBleed =
		bleedOnsets && bleedOnsets.length > 0
			? [...bleedOnsets].sort((a, b) => a - b)
			: [];

	const result: DetectedNote[] = [];
	for (const cur of notes) {
		const last = result[result.length - 1];
		// Articulation onsets are pitch-detector-derived (clarity + RMS dip
		// evidence) and aren't subject to the speaker→mic latency that the
		// worklet's bleed filter guards against, so they count as attack
		// evidence even when adjacent to a scheduled bleed event.
		const hasAttack =
			hasRealAttackNear(sortedOnsets, cur.onsetTime, window, sortedBleed) ||
			hasOnsetNear(sortedArticulations, cur.onsetTime, window);
		// One note marked twice. A frame holds the analyser window after its
		// stamp (or before it, on the live clock), so anything read from frames
		// (a re-articulation check, a change of pitch) can place a note's start
		// up to a window away from the attack detector's onset for it, and the
		// piece between the two marks is no note of its own. Two boundaries on
		// one pitch within a window of each other are one, unless both are the
		// attack detector's. 2026-12-14 Cry on the Blue: the clarity check at
		// 1.197 s and the attack at 1.278 s, a 78 ms C5 between them at one
		// frame phase of five. 2026-09-03 Tonic Turn with Leading Tone: the C4
		// read from 1.827 s by frames whose windows reach its attack at 1.912 s.
		const oneNote =
			last !== undefined &&
			cur.onsetTime - last.onsetTime <= ANALYSER_WINDOW_SECONDS &&
			!(
				hasOnsetNear(sortedOnsets, last.onsetTime, ONSET_MATCH_TOLERANCE) &&
				hasOnsetNear(sortedOnsets, cur.onsetTime, ONSET_MATCH_TOLERANCE)
			);
		if (last && last.midi === cur.midi && (!hasAttack || oneNote)) {
			const totalDuration = cur.onsetTime + cur.duration - last.onsetTime;
			const wLast = last.duration;
			const wCur = cur.duration;
			const wSum = wLast + wCur;
			result[result.length - 1] = {
				midi: last.midi,
				cents: Math.round((last.cents * wLast + cur.cents * wCur) / wSum),
				onsetTime: last.onsetTime,
				duration: totalDuration,
				clarity: (last.clarity * wLast + cur.clarity * wCur) / wSum
			};
			continue;
		}
		result.push(cur);
	}
	return result;
}

/**
 * Minimum number of "wrong-octave" raw-frequency frames inside the higher
 * of two adjacent ±12 segments before we treat the upper segment as a
 * McLeod second-harmonic lock. Each frame is a McLeod detection event
 * where the underlying frequency matched the LOWER octave's MIDI — strong
 * evidence the lower octave's fundamental is acoustically present (which
 * couldn't happen if the upper octave were the true pitch, since a real
 * upper-octave note's audio doesn't contain the lower-octave fundamental).
 * Three independent events is well above noise; the bc-016 fixture has 7.
 */
const MIN_LOWER_FUNDAMENTAL_FRAMES = 3;

/**
 * Count readings in `[startTime, endTime)` whose RAW frequency (not the
 * octave-stabilized `midi` field) rounds to `lowerMidi`. McLeod's raw
 * pick is the source of truth here — the stabilizer can lie about the
 * octave for a long stretch while the underlying autocorrelation
 * occasionally pulls toward the true fundamental.
 */
function countLowerFundamentalFrames(
	readings: PitchReading[],
	lowerMidi: number,
	startTime: number,
	endTime: number
): number {
	let count = 0;
	for (const r of readings) {
		if (r.time < startTime) continue;
		if (r.time >= endTime) break;
		const rawMidi = Math.round(12 * Math.log2(r.frequency / 440) + 69);
		if (rawMidi === lowerMidi) count++;
	}
	return count;
}

/**
 * Merge two adjacent notes exactly an octave apart when (a) there is no
 * real worklet attack at the boundary AND (b) the higher segment's raw
 * frequencies show ≥ `MIN_LOWER_FUNDAMENTAL_FRAMES` frames pulled toward
 * the lower fundamental. The merged note adopts the lower MIDI (the
 * fundamental) and spans the union of both notes' times; cents and
 * clarity are duration-weighted, mirroring `mergeSamePitchWithoutAttack`.
 *
 * Rationale: McLeod's failure mode on low-register notes is locking
 * onto the half-period, which corresponds to the second harmonic an
 * octave above. The stabilizer holds that lock against momentary
 * fundamental detections, producing a spurious upper-octave segment
 * adjacent to the true note. The raw-frequency evidence is the smoking
 * gun — a genuinely-played upper-octave note's audio contains no lower
 * fundamental, so the count is zero; a stabilizer-locked harmonic has
 * many frames of leaked-through fundamental detection.
 *
 * Sub-octave artifacts (McLeod returning lower-than-true) don't get
 * touched here — the rule is asymmetric (merge to lower) because they
 * are vanishingly rare and the existing within-segment
 * `collapseOctaveArtifacts` already handles brief variants.
 *
 * `readings` is the full sorted pitch-reading stream; the function
 * filters by segment time range internally.
 */
export function mergeOctaveBoundariesWithoutAttack(
	notes: DetectedNote[],
	readings: PitchReading[],
	workletOnsets: number[],
	window: number = SAME_PITCH_ATTACK_WINDOW,
	bleedOnsets?: number[]
): DetectedNote[] {
	if (notes.length < 2 || workletOnsets.length === 0 || readings.length === 0) {
		return notes;
	}

	const sortedOnsets = [...workletOnsets].sort((a, b) => a - b);
	const sortedBleed =
		bleedOnsets && bleedOnsets.length > 0
			? [...bleedOnsets].sort((a, b) => a - b)
			: [];

	const result: DetectedNote[] = [];
	for (const cur of notes) {
		const last = result[result.length - 1];
		if (
			last &&
			Math.abs(last.midi - cur.midi) === 12 &&
			!hasRealAttackNear(sortedOnsets, cur.onsetTime, window, sortedBleed)
		) {
			const higher = last.midi > cur.midi ? last : cur;
			const lower = last.midi < cur.midi ? last : cur;
			const lowerFundCount = countLowerFundamentalFrames(
				readings,
				lower.midi,
				higher.onsetTime,
				higher.onsetTime + higher.duration
			);
			if (lowerFundCount >= MIN_LOWER_FUNDAMENTAL_FRAMES) {
				const totalDuration = cur.onsetTime + cur.duration - last.onsetTime;
				const wLast = last.duration;
				const wCur = cur.duration;
				const wSum = wLast + wCur;
				result[result.length - 1] = {
					midi: lower.midi,
					cents: Math.round((last.cents * wLast + cur.cents * wCur) / wSum),
					onsetTime: last.onsetTime,
					duration: totalDuration,
					clarity: (last.clarity * wLast + cur.clarity * wCur) / wSum
				};
				continue;
			}
		}
		result.push(cur);
	}
	return result;
}

/**
 * A note is a whole-note 2nd-harmonic lock when at least this fraction of its
 * confident (non-warmup) frames carry the octave-up flag. A genuine
 * mid-register note only trips the per-frame spectral test on its 1–2 attack
 * frames (broadband onset energy leaking into the odd-half bins), so its
 * flagged fraction stays well under half; a real lock carries the flag on
 * essentially every frame. 0.6 sits in the empty gap between the two.
 */
const OCTAVE_UP_LOCK_MIN_FRACTION = 0.6;
/**
 * Don't judge a lock on scant evidence — a note needs at least this many
 * confident frames before the flagged-fraction vote can drop it an octave.
 */
const OCTAVE_UP_LOCK_MIN_FRAMES = 3;

/**
 * Drop a whole note an octave when a strong majority of its frames are flagged
 * as a 2nd-harmonic (octave-up) lock (see `isOctaveUpLock` in pitch-frame.ts).
 *
 * This is the whole-note complement to `mergeOctaveBoundariesWithoutAttack`:
 * that pass needs a correctly-detected lower-octave segment ADJACENT to the
 * locked one to collapse toward, so it can't help when the ENTIRE note locks to
 * the 2nd harmonic and no fundamental segment ever forms — the failure mode of a
 * low note whose fundamental radiates almost nothing (the 2026-07-29 Sixth–Octave
 * Lift fixture: a concert E3 detected as E4 across all 93 frames).
 *
 * Deciding at the note level — rather than rewriting each frame in pitch-frame —
 * is what makes it safe: the per-frame test misfires on a note's attack
 * transient, but those blips are a small minority of a genuine note's frames and
 * never a majority, so the fraction gate ignores them. Cents is octave-invariant
 * (deviation from the nearest semitone), so it carries over unchanged.
 */
export function mergeWholeNoteOctaveUpLocks(
	notes: DetectedNote[],
	readings: PitchReading[]
): DetectedNote[] {
	if (notes.length === 0 || readings.length === 0) return notes;
	// Notes and readings are both time-sorted and notes don't overlap, so a
	// single moving read pointer keeps this O(n) rather than rescanning all
	// readings per note (tune-practice recordings run to thousands of frames).
	let ri = 0;
	return notes.map((note) => {
		const end = note.onsetTime + note.duration;
		while (ri < readings.length && readings[ri].time < note.onsetTime) ri++;
		let confident = 0;
		let flagged = 0;
		for (let k = ri; k < readings.length && readings[k].time < end; k++) {
			const r = readings[k];
			if (r.warmup) continue;
			confident++;
			// Only count a flag whose reported octave still MATCHES this note. An
			// earlier octave-collapse pass (mergeOctaveBoundariesWithoutAttack /
			// collapseSandwichArtifacts) may already have dropped a masked-fundamental
			// note to its true octave while its time range still holds the flagged
			// higher-octave frames; without this guard those stale flags would form a
			// majority and drop the already-correct note a SECOND octave (E3 → E2).
			if (r.octaveUp && r.midi === note.midi) flagged++;
		}
		if (confident < OCTAVE_UP_LOCK_MIN_FRAMES) return note;
		if (flagged / confident < OCTAVE_UP_LOCK_MIN_FRACTION) return note;
		return { ...note, midi: note.midi - 12 };
	});
}

/**
 * Whether a worklet onset's timing matches the speaker→mic latency window
 * after any known bleed event. Bleed times must be sorted ascending; the
 * scan walks past bleed events that are too far in the past (latency >
 * `BLEED_LATENCY_MAX`) and bails once it lands on one too close to (or
 * past) the worklet onset (latency < `BLEED_LATENCY_MIN`).
 */
function isLikelyBleed(workletOnsetTime: number, sortedBleed: number[]): boolean {
	for (const t of sortedBleed) {
		const latency = workletOnsetTime - t;
		if (latency > BLEED_LATENCY_MAX) continue;
		if (latency < BLEED_LATENCY_MIN) return false;
		return true;
	}
	return false;
}

/**
 * True iff there is a worklet onset within ±window of `target` that is
 * NOT plausibly bleed from a scheduled audible event. When `sortedBleed`
 * is empty this matches the legacy "any nearby onset counts" behaviour.
 */
function hasRealAttackNear(
	sortedOnsets: number[],
	target: number,
	window: number,
	sortedBleed: number[]
): boolean {
	for (const o of sortedOnsets) {
		if (o > target + window) return false;
		if (Math.abs(o - target) <= window && !isLikelyBleed(o, sortedBleed)) return true;
	}
	return false;
}

/**
 * True iff `sortedOnsets` contains any element within ±window of `target`.
 * Used for pitch-detector-derived articulation onsets, which (unlike raw
 * worklet onsets) aren't subject to speaker→mic bleed latency, so the
 * scheduled-event filter doesn't apply.
 */
function hasOnsetNear(
	sortedOnsets: number[],
	target: number,
	window: number
): boolean {
	for (const o of sortedOnsets) {
		if (o > target + window) return false;
		if (Math.abs(o - target) <= window) return true;
	}
	return false;
}

/**
 * Recording-time positions of metronome clicks during a capture window.
 * Used as bleed evidence by `mergeSamePitchWithoutAttack`. The metronome
 * schedules a click on every beat starting at Transport time 0 (see
 * `audio/metronome.ts`), so click times in Transport seconds are integer
 * multiples of `60 / tempo * 4 / denominator`; legacy captures default to
 * quarter notes. We convert to recording-time by subtracting
 * `recordingTransportSeconds`.
 *
 * Includes a 250 ms pre-recording lookback so a click that fired just
 * before capture but whose speaker→mic propagation arrived inside the
 * recording window is still represented.
 */
export function getMetronomeBleedOnsets(
	recordingTransportSeconds: number,
	tempo: number,
	recordingDuration: number,
	denominator = 4,
	gridOriginSeconds = 0
): number[] {
	if (!Number.isFinite(tempo) || tempo <= 0 || recordingDuration <= 0 || ![1,2,4,8,16,32,64].includes(denominator)) return [];
	const beatDuration = 60 / tempo * 4 / denominator;
	const PRE_RECORDING_LOOKBACK = 0.250;
	const scanStartTransport = recordingTransportSeconds - PRE_RECORDING_LOOKBACK;
	const scanEndTransport = recordingTransportSeconds + recordingDuration;
	const out: number[] = [];
	let beat = gridOriginSeconds + Math.ceil((scanStartTransport - gridOriginSeconds) / beatDuration) * beatDuration;
	while (beat <= scanEndTransport) {
		out.push(beat - recordingTransportSeconds);
		beat += beatDuration;
	}
	return out;
}

function collapseSandwichArtifacts(notes: DetectedNote[]): DetectedNote[] {
	if (notes.length < 3) return notes;
	const result: DetectedNote[] = [];
	for (let k = 0; k < notes.length; k++) {
		const cur = notes[k];
		const last = result[result.length - 1];
		const next = notes[k + 1];
		if (
			last &&
			next &&
			last.midi === next.midi &&
			Math.abs(cur.midi - last.midi) === 12
		) {
			result[result.length - 1] = {
				...last,
				duration: next.onsetTime + next.duration - last.onsetTime
			};
			k++; // skip `next` — already consumed by the merge
			continue;
		}
		result.push(cur);
	}
	return result;
}

/**
 * Number of consecutive frames a different MIDI must persist to count as
 * a pitch-change split point. At ~60 fps this is ~50 ms — rejects transient
 * glitches, catches genuine legato transitions.
 */
const PITCH_CHANGE_MIN_HOLD = 3;

/**
 * How far the pitch may move across the PITCH_CHANGE_MIN_HOLD frames that
 * establish a note, in semitones.
 *
 * Three frames on one MIDI used to be the whole test of a pitch change, and a
 * slur crosses the semitone between its two notes in about three frames. At
 * some frame phases the crossing took three and stood as a 50 ms note of
 * that semitone; at others it took two and did not. Scoring frees such a
 * sliver, but it can take a slot from the note beside it (the 2026-10-03
 * Honeysuckle Rose read 2 of 5 with its F# sliver and 4 of 5 without, pinned
 * `it.fails` for two months), and the recorder writes it down as a note.
 *
 * A pitch passing through moves; a pitch held does not. Every pitch change in
 * both corpora at five frame phases (1248 of them), measured over the first
 * three frames of the run:
 *   - the 13 crossings (50 ms, between the notes either side): 0.57–0.93 st;
 *   - every note that lasts 0.12 s or more: 0.50 at most (a note that scoops
 *     in), and it settles a frame or two later;
 *   - every other note under 0.12 s: 0.26 at most.
 * 0.4 is the middle of the gap for the short ones. A run that moves more
 * goes on being tested, three frames at a time, so a note that scoops or
 * bends in is established as soon as it settles and still starts where its
 * run started; a fall or a glissando establishes nothing until it stops.
 *
 * On and off over both corpora at five phases, both clocks, trimmed or not,
 * with worklet onsets and without (3120 replays): 136 differ, every one by
 * a 50–100 ms note of the semitone a slur crosses and nothing else. Five
 * scored takes left the frame-phase list. On a private archive of 277
 * practice takes through the recorder, at five phases, with the hole rule
 * in `splitOnReadingGaps`: 256 fewer notes of 16809, 6548 corrections
 * before and 6514 after, 19 takes better and 9 worse.
 */
const PITCH_HOLD_SPAN = 0.4;

/** Whether the three frames ending at `end` stay within PITCH_HOLD_SPAN of each other. */
function holdsPitch(readings: PitchReading[], end: number): boolean {
	let low = Infinity;
	let high = -Infinity;
	for (let k = end - PITCH_CHANGE_MIN_HOLD + 1; k <= end; k++) {
		low = Math.min(low, readings[k].midiFloat);
		high = Math.max(high, readings[k].midiFloat);
	}
	// A hair over the span for the sum of two rounded readings.
	return high - low <= PITCH_HOLD_SPAN + 1e-9;
}

/**
 * Minimum frames for a stable run that is flanked by clarity-dropout gaps
 * on both sides. Real but brief notes (transient pitches during fast
 * lines) often only register 2 frames before the detector loses
 * confidence. The flanking-gap context distinguishes these from
 * mid-sustain glitches, which never have gaps around them.
 */
const EPHEMERAL_RUN_MIN_HOLD = 2;

/** Minimum frame-to-frame gap that flags a clarity dropout. ~3 frames at 60fps. */
const EPHEMERAL_FLANKING_GAP = 0.05;

/**
 * Sub-segments shorter than this that are exactly ±12 semitones from a
 * longer neighbor are treated as McLeod subharmonic glitches and merged.
 * Chosen at ~150 ms — shorter than a fast quarter note (~250 ms at 240 BPM),
 * longer than a PITCH_CHANGE_MIN_HOLD window (~50 ms at 60 fps).
 */
const MIN_DURABLE_SUB_DURATION = 0.15;

/**
 * Whether two pitches are an octave or two octaves apart: the intervals at
 * which a short fragment beside a note is taken for that note read on a
 * multiple of its period. McLeod can pick twice the period at an attack and,
 * more rarely, four times it: the recorder corpus's Chromatic Below Chord
 * Tones starts its last F#4 with one frame of F#2, which the octave
 * stabilizer holds for two more, and at two frame phases of five those three
 * frames were a 50 ms note of their own because the fold asked exactly 12.
 *
 * Two octaves count only while the fragment's own `frames` do not bear it out:
 * fewer than OCTAVE_CONFIRM_FRAMES of them picked its pitch (one, in that
 * F#2). A short note that its frames read is a leap, and stays.
 */
function isOctaveArtifactInterval(fragment: number, neighbour: number, frames: PitchReading[]): boolean {
	const interval = Math.abs(fragment - neighbour);
	return interval === 12 || (interval === 24 && rawMidiMatchCount(frames, fragment) < OCTAVE_CONFIRM_FRAMES);
}

interface SubSegment {
	start: number;
	end: number;
	readings: PitchReading[];
	/** The stable MIDI run that defined this sub-segment */
	primaryMidi: number;
}

/**
 * Walk the readings looking for stable runs of a consistent MIDI. When the
 * stable MIDI changes, split the segment at the transition point. This
 * catches legato pitch changes that don't produce an amplitude-based onset.
 * After splitting, collapses short octave-artifact sub-segments (see
 * collapseOctaveArtifacts).
 */
function splitByPitchChange(
	rawSegReadings: PitchReading[],
	segStart: number,
	segEnd: number
): SubSegment[] {
	const segReadings = settleBoundaryRuns(rawSegReadings);
	if (segReadings.length < PITCH_CHANGE_MIN_HOLD * 2) {
		const primaryMidi = segReadings[0]?.midi ?? 0;
		return foldTwelfthUpLocks([{ start: segStart, end: segEnd, readings: segReadings, primaryMidi }]);
	}

	const subs: SubSegment[] = [];
	let subStart = segStart;
	let subStartIdx = 0;
	let stableMidi: number | null = null;

	let runMidi: number | null = null;
	let runCount = 0;
	let runStartIdx = 0;

	for (let i = 0; i < segReadings.length; i++) {
		const m = segReadings[i].midi;
		if (m === runMidi) {
			runCount++;
		} else {
			runMidi = m;
			runCount = 1;
			runStartIdx = i;
		}

		// A new pitch is held once three frames in a row on it stay put
		// (`holdsPitch`); until then the run is a pitch on its way somewhere.
		if (runCount >= PITCH_CHANGE_MIN_HOLD && runMidi !== stableMidi && holdsPitch(segReadings, i)) {
			if (stableMidi !== null) {
				const splitTime = segReadings[runStartIdx].time;
				subs.push({
					start: subStart,
					end: splitTime,
					readings: segReadings.slice(subStartIdx, runStartIdx),
					primaryMidi: stableMidi
				});
				subStart = splitTime;
				subStartIdx = runStartIdx;
			}
			stableMidi = runMidi;
		}
	}

	subs.push({
		start: subStart,
		end: segEnd,
		readings: segReadings.slice(subStartIdx),
		primaryMidi: stableMidi ?? segReadings[0].midi
	});

	return splitOnReadingGaps(
		mergeConsecutiveSameMidi(collapseOctaveArtifacts(foldOctaveUpLocks(foldTwelfthUpLocks(subs))))
	);
}

/**
 * How near a rounding boundary a frame must read to belong to a boundary
 * run, in semitones: `mergeSemitoneBoundaryFragments`' band.
 */
const BOUNDARY_RUN_TOLERANCE = 0.15;
/** The longest step between two frames of one boundary run: a hole ends it. */
const BOUNDARY_RUN_MAX_STEP = 0.05;

/**
 * The rounding boundary a frame sits on, as the lower of its two MIDI
 * numbers, or null when the frame is warmup, reads farther than
 * BOUNDARY_RUN_TOLERANCE from every boundary, or reports a MIDI that is
 * neither side of it (a stabilizer vote that moved the frame).
 */
function boundaryBelow(r: PitchReading): number | null {
	if (r.warmup) return null;
	const low = Math.floor(r.midiFloat);
	if (Math.abs(r.midiFloat - (low + 0.5)) > BOUNDARY_RUN_TOLERANCE) return null;
	return r.midi === low || r.midi === low + 1 ? low : null;
}

/**
 * Give a pitch held ON a rounding boundary one MIDI number, so the
 * pitch-change rule below can see it.
 *
 * That rule asks PITCH_CHANGE_MIN_HOLD frames in a row on one MIDI. A note
 * that reads x.5 rounds either way from frame to frame and never holds one,
 * however steady it is, so a slurred note there was no pitch change at all
 * and the note before it kept its frames. The 2026-12-16 Honeysuckle Rose Db4
 * is the reference: a soft passing note slurred from an Eb4, about as long as
 * the 93 ms analyser window, so each of its frames also held the Eb's glide
 * or the note's own dying rise and read 61.38–61.67 (46 ms windows put its
 * body at 61.1–61.2). Live it went 62 · 61 · 61 · 62 · 62, the Eb was saved
 * 0.48 s long and the take lost the Db (3 of 5, 0.671). Replayed at 21 frame
 * phases the same recording lost it at 10.
 *
 * A boundary run is PITCH_CHANGE_MIN_HOLD or more confident frames in a row,
 * no step between them over BOUNDARY_RUN_MAX_STEP, each within
 * BOUNDARY_RUN_TOLERANCE of ONE rounding boundary. It is settled only where
 * the old rule is blind and the answer is not in doubt:
 *   - it holds both MIDI numbers, and no frame of it belongs to
 *     PITCH_CHANGE_MIN_HOLD frames in a row on one MIDI that run on past the
 *     run's ends: where a pitch is held beyond the band, the rule that sees
 *     it decides as before. Three in a row INSIDE the run are rounding, not
 *     a pitch held, while the run is shorter than MIN_DURABLE_SUB_DURATION
 *     (see below);
 *   - a note was established before it in this segment, and that note is
 *     neither of the run's two semitones. A held note sagging onto its OWN
 *     boundary is one note (`mergeSemitoneBoundaryFragments` joins those),
 *     and here the run is at least 1.35 st from the note it left;
 *   - neither semitone is an octave, a twelfth or two octaves from that
 *     note (`isBoundaryRunAfter`);
 *   - the next pitch held after it is not that note again: a held note bent
 *     to the boundary and back with no attack is one note (`nextHeldMidi`).
 * The run takes the semitone FARTHER from that note. A frame after a slur
 * still holds the note it left, which pulls the reading towards it, so of
 * two sides within 0.15 st the far one is the less contaminated: the take's
 * lowest frame reads 61.38–61.47 at every phase while its median crosses the
 * boundary. Only `midi` and `cents` move. `midiFloat` and `frequency` keep
 * what was measured, so the note is reported up to 65 cents off its
 * semitone, not snapped to it. No expected phrase enters this decision.
 *
 * Both corpora (78 recordings), under the default lock bands and the
 * instrument's, at five frame phases, on the replay and the live clock,
 * trimmed and untrimmed, with worklet onsets and without, 5480 replays: no
 * other take holds such a run, and no other note moves. The first form of
 * the rule lacked the last two conditions and reached two more takes at
 * other frame phases: the slur up to the D of the 2026-11-17 Third–Fifth
 * Rise (73.42 · 73.60 · 73.64, the head of a run the D then holds, whose
 * onset moved a frame early) and a held C4 of the recorder corpus's Blue
 * Monk, a quarter-tone sharp, whose five octave-low frames at 48.42–48.50
 * turned the whole note into C3.
 *
 * Until 2026-12-19 three frames in a row on one MIDI anywhere in the run left
 * it to the pitch-change rule. The 2026-12-19 Sharp 9 Flat 9 Dom has a C
 * between a D and a B, about 120 ms long, C + 38 cents in the samples: it
 * reads 60.39–60.58 on every frame at all five frame phases, which rounds
 * 61 · 61 · 60 · 60 · 61 · 61 · 61 · 60 at two of them. The three 61s stood
 * as a C# from the fifth frame with the first four left in the D (saved so,
 * a wrong note), at a third phase the run was a C and then a C#, and at two
 * it was a C. Every frame of that run is within 0.1 st of the line, so which
 * three round alike is where the frames fell. Such a streak now counts as a
 * pitch held only when it runs on past the run's ends (the Third–Fifth Rise's
 * D above, which the rule still leaves alone), or when the run lasts
 * MIN_DURABLE_SUB_DURATION or more: the far side is the answer for a note
 * about as long as the analyser window, each of whose frames still holds the
 * note before it, and a note that outlasts the window is left to its frames'
 * vote as before. Both corpora at five frame phases, each take on its own
 * path: this take's C is the one note that changes.
 */
function settleBoundaryRuns(readings: PitchReading[]): PitchReading[] {
	// How many frames in a row share each frame's MIDI, and where that streak
	// starts: what the pitch-change rule counts.
	const streak = new Array<number>(readings.length);
	const streakStart = new Array<number>(readings.length);
	for (let a = 0; a < readings.length; ) {
		let b = a + 1;
		while (b < readings.length && readings[b].midi === readings[a].midi) b++;
		streak.fill(b - a, a, b);
		streakStart.fill(a, a, b);
		a = b;
	}
	let out = readings;
	let stableMidi: number | null = null;
	let runMidi: number | null = null;
	let runCount = 0;
	let i = 0;
	while (i < readings.length) {
		const low = stableMidi === null ? null : boundaryBelow(readings[i]);
		if (low !== null && stableMidi !== null && isBoundaryRunAfter(stableMidi, low)) {
			let j = i + 1;
			while (
				j < readings.length &&
				boundaryBelow(readings[j]) === low &&
				readings[j].time - readings[j - 1].time <= BOUNDARY_RUN_MAX_STEP
			) {
				j++;
			}
			// A streak that stays inside a short run is its frames rounding alike.
			const short = readings[j - 1].time - readings[i].time < MIN_DURABLE_SUB_DURATION;
			let held = false;
			let sawLow = false;
			let sawHigh = false;
			for (let k = i; k < j; k++) {
				if (streak[k] >= PITCH_CHANGE_MIN_HOLD) {
					const inside = streakStart[k] >= i && streakStart[k] + streak[k] <= j;
					if (!inside || !short) held = true;
				}
				if (readings[k].midi === low) sawLow = true;
				else sawHigh = true;
			}
			if (
				j - i >= PITCH_CHANGE_MIN_HOLD &&
				sawLow &&
				sawHigh &&
				!held &&
				nextHeldMidi(readings, streak, j) !== stableMidi
			) {
				const settled: number = stableMidi > low ? low : low + 1;
				if (out === readings) out = readings.slice();
				for (let k = i; k < j; k++) {
					out[k] = { ...readings[k], midi: settled, cents: Math.round((readings[k].midiFloat - settled) * 100) };
				}
				stableMidi = settled;
				runMidi = settled;
				runCount = j - i;
				i = j;
				continue;
			}
		}
		// The pitch-change rule's own bookkeeping: the note in force is the last
		// MIDI held PITCH_CHANGE_MIN_HOLD frames in a row.
		const m = readings[i].midi;
		if (m === runMidi) runCount++;
		else {
			runMidi = m;
			runCount = 1;
		}
		if (runCount >= PITCH_CHANGE_MIN_HOLD) stableMidi = runMidi;
		i++;
	}
	return out;
}

/**
 * The first MIDI held PITCH_CHANGE_MIN_HOLD frames in a row from reading
 * `from` on, or null when none is. `streak` is how many frames in a row share
 * each frame's MIDI.
 */
function nextHeldMidi(readings: PitchReading[], streak: number[], from: number): number | null {
	for (let k = from; k < readings.length; k++) {
		if (streak[k] >= PITCH_CHANGE_MIN_HOLD) return readings[k].midi;
	}
	return null;
}

/** Semitones from a note to its 2nd, 3rd and 4th harmonics. */
const HARMONIC_INTERVALS = [12, 19, 24];

/**
 * Whether a run on the boundary between `low` and `low + 1` can be a new
 * note after `stableMidi`: neither semitone is that note, and neither is a
 * harmonic or subharmonic of it. A held note that itself sits near a rounding
 * boundary puts its octave glitches on one too.
 */
function isBoundaryRunAfter(stableMidi: number, low: number): boolean {
	for (const side of [low, low + 1]) {
		const interval = Math.abs(side - stableMidi);
		if (interval === 0 || HARMONIC_INTERVALS.includes(interval)) return false;
	}
	return true;
}

/**
 * A sub-segment is a 3rd-harmonic (twelfth-up) lock when at least this
 * fraction of its confident (non-warmup) frames carry the `twelfthUp` flag —
 * the same gate as the whole-note octave-up drop: a genuine note trips the
 * per-frame test on an attack frame or two at most, a lock on nearly all.
 */
const TWELFTH_UP_LOCK_MIN_FRACTION = 0.6;
/** Don't judge a lock on scant evidence — at least this many confident frames. */
const TWELFTH_UP_LOCK_MIN_FRAMES = 3;
/** Semitones from a fundamental to its 3rd harmonic: an octave and a fifth. */
const TWELFTH = 19;

/**
 * Fold a sub-segment that is a 3rd-harmonic lock a twelfth down onto the
 * fundamental it was sounding (see `isTwelfthUpLock` in pitch-frame.ts).
 *
 * The 2026-10-17 "Third Walks Back to Root" final D3: as the note swells its
 * 440 Hz partial takes the pick for 19 frames, a 19-semitone jump the octave
 * stabilizer does not question, and `splitByPitchChange` cuts the held note
 * into D3 · A4 · D3. No octave pass can reach it (the neighbours are not ±12),
 * and the sandwich rule would have to accept a slurred leap of a twelfth and
 * back on no evidence. The spectrum IS evidence: every frame of the stretch
 * carries D3's harmonic series with nothing between the partials.
 *
 * Acting on the SUB-segment — before the octave collapse and the same-MIDI
 * merge of the segment's subs — is what reunites a mid-note lock with the
 * note around it: once folded it reads the neighbours' pitch and
 * `mergeConsecutiveSameMidi` joins the three, so the note keeps its own
 * attack and runs to its own release. A note that locked from attack to
 * release is one sub and folds the same way. Only the frames on the locked
 * pitch move (a stray fundamental frame inside the stretch already reads
 * right); their raw `frequency` is kept, so the raw-pick checks downstream
 * still see what McLeod reported. Cents is the deviation from the nearest
 * semitone and a 3:1 ratio is 2 cents off a twelfth, so it carries over.
 */
function foldTwelfthUpLocks(subs: SubSegment[]): SubSegment[] {
	return foldLockSubs(subs, TWELFTH_UP_LOCK);
}

/**
 * Fold a sub-segment that is a 2nd-harmonic (octave-up) lock an octave down
 * onto the fundamental it was sounding (see `isOctaveUpLock` in
 * pitch-frame.ts) — the octave twin of `foldTwelfthUpLocks`, same gate as
 * `mergeWholeNoteOctaveUpLocks`.
 *
 * That whole-note vote needs the lock to hold a strong majority of the NOTE.
 * The 2026-11-02 Root–Flat Third Ab3 locked for its first 0.2 s and its whole
 * decay and spoke its own fundamental, at clarity 1.00, for the sustain
 * between: 36 flagged frames of 72, so the vote could never form, and the
 * subs read Ab4 · Ab3 · Ab4 — a sandwich whose two matching OUTER notes are
 * the artifact, which `collapseSandwichArtifacts` takes as the note. Folded
 * here, each flagged edge reads Ab3 before the subs merge, and the note keeps
 * its own attack and runs to its own release. A note that locked from attack
 * to release folds the same way, and the whole-note vote cannot drop it a
 * second octave: it counts only flags whose reported MIDI still matches the
 * note.
 */
function foldOctaveUpLocks(subs: SubSegment[]): SubSegment[] {
	return foldLockSubs(subs, OCTAVE_UP_LOCK);
}

/** A per-frame harmonic-lock flag, the interval it folds down by, and its vote. */
interface HarmonicLock {
	flag: 'twelfthUp' | 'octaveUp';
	interval: number;
	minFrames: number;
	minFraction: number;
}
const TWELFTH_UP_LOCK: HarmonicLock = {
	flag: 'twelfthUp',
	interval: TWELFTH,
	minFrames: TWELFTH_UP_LOCK_MIN_FRAMES,
	minFraction: TWELFTH_UP_LOCK_MIN_FRACTION
};
const OCTAVE_UP_LOCK: HarmonicLock = {
	flag: 'octaveUp',
	interval: 12,
	minFrames: OCTAVE_UP_LOCK_MIN_FRAMES,
	minFraction: OCTAVE_UP_LOCK_MIN_FRACTION
};

/** What a lock fold leaves for the frames that follow it: the pitch it folded onto, on how many flagged frames, and its last frame's time. */
interface LockFold {
	onto: number;
	flagged: number;
	lastTime: number;
}

/** The longest step between a folded lock's last frame and a release that continues it: `BOUNDARY_RUN_MAX_STEP`. */
const LOCK_RELEASE_MAX_STEP = 0.05;

/**
 * Whether flagged frames on `midi` are the release of the note a lock was
 * just folded onto, read on its fundamental, and so not a lock of their own.
 *
 * A flag means "fold from the pitch this frame reports", and the vote that
 * acts on it (a strong majority of three frames or more) exists to outvote a
 * transient. A release defeats it. The 2026-12-19 Sharp 9 Flat 9 Dom ends on a
 * G#3 that reads on its 416 Hz 2nd harmonic and folds onto G#3, rightly. As
 * it dies away its last three or four frames read 208 Hz, the fundamental
 * itself, 9–18 dB under the note with the band playing, and two or three of
 * them are flagged. They were folded a second octave, and the piece, the
 * last of its segment, stood as a G#2 until the next note 0.6 s later (the
 * octave respell would have put a sliver back; that long it is not one).
 *
 * The frames are that release when all of these hold:
 *   - the piece just before them, no more than LOCK_RELEASE_MAX_STEP earlier,
 *     was folded by this lock onto the pitch they report: the lock said where
 *     the fundamental is, and these frames read it there;
 *   - they hold fewer flagged frames than that piece did: the weaker
 *     evidence gives way, so a long lock after a short one still folds;
 *   - their level only falls, never more than TAIL_RISE_DB over their first
 *     frame (the release-tail rule's test). A note coming in an octave under
 *     the one before it, itself read on its 2nd harmonic, rises.
 *
 * Both corpora (81 recordings) at five frame phases: one lock is folded onto
 * the pitch of flagged frames beside it, this G#, at every phase (3–4 frames
 * with 2–3 flagged, after 13–14 with 11–12; level 0.012–0.034 against 0.092).
 */
function isLockRelease(frames: PitchReading[], midi: number, flagged: number, before: LockFold | null): boolean {
	if (!before || before.onto !== midi || flagged >= before.flagged || frames.length === 0) return false;
	if (frames[0].time - before.lastTime > LOCK_RELEASE_MAX_STEP) return false;
	const first = frames[0].rms;
	if (first === undefined || !(first > 0)) return false;
	const ceiling = first * 10 ** (TAIL_RISE_DB / 20);
	return frames.every((r) => r.rms !== undefined && r.rms <= ceiling);
}

/** The sub-segment fold both harmonic locks share; see `foldTwelfthUpLocks`. */
function foldLockSubs(subs: SubSegment[], lock: HarmonicLock): SubSegment[] {
	// The fold of the sub just before the one in hand, when the lock folded it.
	let before: LockFold | null = null;
	return subs.map((sub) => {
		const previous = before;
		before = null;
		let confident = 0;
		let flagged = 0;
		for (const r of sub.readings) {
			if (r.warmup) continue;
			confident++;
			if (r[lock.flag] && r.midi === sub.primaryMidi) flagged++;
		}
		if (confident < lock.minFrames) return sub;
		if (flagged / confident < lock.minFraction) return sub;
		if (isLockRelease(sub.readings, sub.primaryMidi, flagged, previous)) return sub;
		const locked = sub.primaryMidi;
		before = { onto: locked - lock.interval, flagged, lastTime: sub.readings[sub.readings.length - 1].time };
		return {
			...sub,
			primaryMidi: locked - lock.interval,
			readings: sub.readings.map((r) =>
				r.midi === locked
					? { ...r, midi: r.midi - lock.interval, midiFloat: r.midiFloat - lock.interval }
					: r
			)
		};
	});
}

/**
 * Fold every 3rd-harmonic lock RUN of a reading stream a twelfth down — the
 * same gate as `foldTwelfthUpLocks`, over consecutive frames on one MIDI
 * (warmup frames ride along uncounted) — for `extractOnsetsFromReadings`.
 *
 * Live ear training has no worklet onsets (the worklet never attaches), so
 * that extractor derives them from the readings and cuts a note at every
 * MIDI change: the lock's two edges became two attacks, and nothing after
 * could question them — `foldTwelfthUpLocks` reunites the subs of ONE
 * segment, and with no attack evidence `mergeSamePitchWithoutAttack` never
 * runs (CodeRabbit on PR #280). Folded here, the stream reads D3 · D3 · D3
 * and no onset is born at the lock; the segment then folds its own sub as
 * before. A genuine leap of a twelfth trips the per-frame flag on an attack
 * frame or two at most and keeps its onset; a gap still earns one.
 */
export function foldTwelfthUpLockRuns(readings: PitchReading[]): PitchReading[] {
	return foldLockRuns(readings, TWELFTH_UP_LOCK);
}

/**
 * Fold every 2nd-harmonic lock RUN of a reading stream an octave down — the
 * octave twin of `foldTwelfthUpLockRuns`, for the same two readers: the live
 * onset extractor, which would otherwise cut a note at the lock's edges, and
 * the re-articulation scan, whose tiers read same-MIDI runs. The Root–Flat
 * Third Ab3's edges (see `foldOctaveUpLocks`) read as Ab4 on the stream, so
 * live ear training would have born an onset at 1.40, 1.62 and 2.22 s and
 * kept three notes even after the sub-segment fold.
 */
export function foldOctaveUpLockRuns(readings: PitchReading[]): PitchReading[] {
	return foldLockRuns(readings, OCTAVE_UP_LOCK);
}

/**
 * Fold both harmonic locks on a stream, the twelfth first: a flag means
 * "fold from the pitch this frame REPORTS", and no frame carries both.
 */
function foldHarmonicLockRuns(readings: PitchReading[]): PitchReading[] {
	return foldOctaveUpLockRuns(foldTwelfthUpLockRuns(readings));
}

/**
 * The stream-level fold both harmonic locks share; see `foldTwelfthUpLockRuns`.
 *
 * A run too short for the vote folds only when every confident frame is
 * flagged and the fundamental reads on BOTH sides: nobody leaps a twelfth and
 * back inside 33 ms, and with another note on either side it stays a leap. The
 * vote's minimum exists to outvote an attack frame, which has no such
 * neighbours. The 2026-11-04 Through the Blue to the Root take needs this:
 * locks of 1 and 2 frames at the bottom of a tongue's −12 dB dip ended the run
 * the re-articulation tiers scan, so the dip never recovered inside it. Across
 * the 50-take corpus only that take changes.
 */
function foldLockRuns(readings: PitchReading[], lock: HarmonicLock): PitchReading[] {
	const out = readings.slice();
	// The fold of the run just before the one in hand, when the lock folded it.
	let before: LockFold | null = null;
	let i = 0;
	while (i < out.length) {
		const previous = before;
		before = null;
		const midi = out[i].midi;
		let j = i;
		let confident = 0;
		let flagged = 0;
		while (j < out.length && out[j].midi === midi) {
			if (!out[j].warmup) {
				confident++;
				if (out[j][lock.flag]) flagged++;
			}
			j++;
		}
		const fundamental = midi - lock.interval;
		const voted = confident >= lock.minFrames && flagged / confident >= lock.minFraction;
		const sandwiched =
			confident > 0 &&
			confident < lock.minFrames &&
			flagged === confident &&
			i > 0 &&
			j < out.length &&
			out[i - 1].midi === fundamental &&
			out[j].midi === fundamental;
		// A note's release, read on the fundamental its lock was folded onto,
		// is not a second lock (`isLockRelease`).
		if ((voted && !isLockRelease(out.slice(i, j), midi, flagged, previous)) || sandwiched) {
			before = { onto: fundamental, flagged, lastTime: out[j - 1].time };
			for (let k = i; k < j; k++) {
				out[k] = { ...out[k], midi: midi - lock.interval, midiFloat: out[k].midiFloat - lock.interval };
			}
		}
		i = j;
	}
	return out;
}

/**
 * Fraction of readings whose RAW (pre-stabilization) MIDI matches the given
 * target. Computed from `frequency` because `midiFloat` carries the
 * stabilizer's octave correction. The McLeod subharmonic glitch is
 * characterized by the stabilizer locking on one octave while the
 * underlying frequencies drift between the two — exactly what we want
 * to count here.
 */
function rawMidiMatchFraction(readings: PitchReading[], target: number): number {
	if (readings.length === 0) return 0;
	return rawMidiMatchCount(readings, target) / readings.length;
}

/** Number of readings whose RAW (pre-stabilization) MIDI is `target`. */
function rawMidiMatchCount(readings: PitchReading[], target: number): number {
	let matches = 0;
	for (const r of readings) {
		const rawMidi = Math.round(12 * Math.log2(r.frequency / 440) + 69);
		if (rawMidi === target) matches++;
	}
	return matches;
}

/** Threshold for raw-frequency-match collapse — see collapseOctaveArtifacts. */
const OCTAVE_ARTIFACT_RAW_MATCH = 0.25;

/**
 * How many readings pick `midi` after the last one that picks `other`: how
 * long the raw pick has sat on one octave since it left the other.
 */
function rawPicksSince(readings: PitchReading[], midi: number, other: number): number {
	let count = 0;
	for (const r of readings) {
		const raw = Math.round(12 * Math.log2(r.frequency / 440) + 69);
		if (raw === other) count = 0;
		else if (raw === midi) count++;
	}
	return count;
}

/**
 * Whether `cur` is an attack that cracked into the octave of the sub-segment
 * `next` that follows it: the octave stabilizer never CONFIRMED `cur`'s pitch,
 * and the raw pick then sat in `next`'s octave on more frames than it ever sat
 * in `cur`'s, or, since 2026-12-17, for `OCTAVE_CONFIRM_FRAMES` frames after
 * it last sat in `cur`'s.
 *
 * The second test is the one that does not depend on where the frames fall.
 * On a quick note the crack and the note are about as long as each other
 * (2026-10-10 Climb Through the Blue: about 80 ms and 90; 2026-10-03
 * Honeysuckle Rose in G: about 110 and 100), so which had the more frames was
 * three against six at one frame phase and five against five at another, and
 * the crack stood as a note of its own, or took the note's octave, at one
 * phase of five. The order holds at every phase: the octave nobody confirmed
 * comes first, and the pick then stays on the other one.
 *
 * A confirmation is a frame past the warmup window whose raw pick is the
 * pitch. The other frames reported on it are not: a warmup frame is the raw
 * pick passed straight through, and a frame the stabilizer holds on the old
 * octave after the raw pick has moved is its inertia, not the audio. The
 * stabilizer asks `OCTAVE_CONFIRM_FRAMES` frames of any octave change before
 * it believes it, and a pitch it never confirmed that often is the attack's,
 * not the line's.
 *
 * Both octaves are measured in raw-pick frames rather than span, which is what
 * sounded: a span would credit the crack with the lead-in between its onset
 * and the horn and with the inertia frames, and it depends on the time base —
 * the live detector stamps frames at window END while onsets keep their own
 * times, which lengthens a head sub by a whole analyser window.
 */
function isUnconfirmedOctaveCrack(cur: SubSegment, next: SubSegment): boolean {
	if (isOctaveConfirmed(cur)) return false;
	const crack = rawMidiMatchCount(cur.readings, cur.primaryMidi);
	const settled =
		rawMidiMatchCount(cur.readings, next.primaryMidi) + rawMidiMatchCount(next.readings, next.primaryMidi);
	if (settled > crack) return true;
	return (
		rawPicksSince([...cur.readings, ...next.readings], next.primaryMidi, cur.primaryMidi) >= OCTAVE_CONFIRM_FRAMES
	);
}

/**
 * Whether the octave stabilizer confirmed a sub-segment's pitch: at least
 * OCTAVE_CONFIRM_FRAMES frames past the warmup window whose raw pick is it.
 */
function isOctaveConfirmed(sub: SubSegment): boolean {
	let confirmed = 0;
	for (const r of sub.readings) {
		if (r.warmup) continue;
		if (Math.round(12 * Math.log2(r.frequency / 440) + 69) !== sub.primaryMidi) continue;
		if (++confirmed >= OCTAVE_CONFIRM_FRAMES) return true;
	}
	return false;
}

/**
 * Merge sub-segments whose primaryMidi is exactly ±12 semitones from a
 * longer neighbor's. Catches McLeod subharmonic glitches at legato
 * transitions and during sustained-note pitch bends.
 *
 * A sub merges into a ±12 neighbor when ANY of:
 *   1. it's shorter than MIN_DURABLE_SUB_DURATION (handles attack-time
 *      glitches that resolve quickly), OR
 *   2. ≥ OCTAVE_ARTIFACT_RAW_MATCH of its raw frequencies match the
 *      neighbor's pitch (handles longer glitches where the stabilizer
 *      locked on a subharmonic while the underlying audio drifted between
 *      the fundamental and the half-frequency), OR
 *   3. it is followed by that neighbor, the stabilizer never confirmed its
 *      octave, and the neighbor's octave sounded longer
 *      (`isUnconfirmedOctaveCrack`) — an attack that cracks into the
 *      neighboring octave before settling on the note it continues as.
 *      Rules 1 and 2 need the neighbor to be longer in span; rule 3 measures
 *      both in frames instead.
 *
 * Rule 3 is the 2026-09-16 "sharp-9-flat-9-dom" first D: a tenor D4 whose
 * attack speaks as D3 for ~110 ms before the octave vent takes over, with no
 * new attack at the switch. The stabilizer resets at the attack, so the D3 is
 * five warmup frames, two confirmed ones and the two its inertia holds after
 * the raw pick has moved up. Its span runs from the onset (there, the downbeat
 * click, 50 ms before the horn) to the REPORTED switch, 190 ms, past rule 1,
 * and two upper frames in nine miss rule 2. Rule 2 folds the same crack when
 * the head confirms at most one frame, because the two inertia frames are
 * then a quarter of it — that is how the 2026-08-11 curl-to-the-floor D and
 * blue-note-climb C were folded (the raw pick jumped inside the warmup window
 * on both, which confirmed nothing), and rule 3 alone folds both as well.
 * A slurred leap from a real lower note confirms it: a straight eighth at
 * 129 BPM holds about nine frames past the warmup, and three are enough to
 * keep it.
 *
 * Only triggers on exact-octave differences, so genuine short non-octave
 * notes (e.g. grace notes in a real phrase) are preserved.
 */
function collapseOctaveArtifacts(subs: SubSegment[]): SubSegment[] {
	if (subs.length <= 1) return subs;

	const result: SubSegment[] = [];
	for (let i = 0; i < subs.length; i++) {
		const cur = subs[i];
		const curDuration = cur.end - cur.start;
		const last = result[result.length - 1];
		const next = subs[i + 1];

		const isShort = curDuration < MIN_DURABLE_SUB_DURATION;

		if (
			next &&
			isOctaveArtifactInterval(cur.primaryMidi, next.primaryMidi, cur.readings) &&
			((next.end - next.start > curDuration &&
				(isShort || rawMidiMatchFraction(cur.readings, next.primaryMidi) >= OCTAVE_ARTIFACT_RAW_MATCH)) ||
				isUnconfirmedOctaveCrack(cur, next))
		) {
			subs[i + 1] = {
				start: cur.start,
				end: next.end,
				readings: [...cur.readings, ...next.readings],
				primaryMidi: next.primaryMidi
			};
			continue;
		}
		if (
			last &&
			isOctaveArtifactInterval(cur.primaryMidi, last.primaryMidi, cur.readings) &&
			last.end - last.start > curDuration &&
			(isShort || rawMidiMatchFraction(cur.readings, last.primaryMidi) >= OCTAVE_ARTIFACT_RAW_MATCH) &&
			// Never into an octave the stabilizer did not confirm: that sub is an
			// attack's crack, and what follows it is the note. The 2026-10-10
			// Climb Through the Blue D4 cracks for five frames and is tracked
			// for five more before a hole. The crack rule above declines a tie,
			// and at one frame phase of five this branch then folded the D4
			// into its own crack, because the crack's span was the longer.
			isOctaveConfirmed(last)
		) {
			result[result.length - 1] = {
				start: last.start,
				end: cur.end,
				readings: [...last.readings, ...cur.readings],
				primaryMidi: last.primaryMidi
			};
			continue;
		}
		result.push(cur);
	}
	return result;
}

/**
 * Merge consecutive same-MIDI sub-segments produced by collapseOctaveArtifacts.
 * When a glitch sub-segment merges into one of its octave neighbors, the
 * other neighbor (same MIDI, opposite side) is left adjacent — this
 * second-pass collapses them into one continuous note.
 */
function mergeConsecutiveSameMidi(subs: SubSegment[]): SubSegment[] {
	if (subs.length <= 1) return subs;
	const result: SubSegment[] = [subs[0]];
	for (let i = 1; i < subs.length; i++) {
		const prev = result[result.length - 1];
		const cur = subs[i];
		if (prev.primaryMidi === cur.primaryMidi) {
			result[result.length - 1] = {
				start: prev.start,
				end: cur.end,
				readings: [...prev.readings, ...cur.readings],
				primaryMidi: prev.primaryMidi
			};
		} else {
			result.push(cur);
		}
	}
	return result;
}

/**
 * Minimum reading gap that signals a re-articulation of the same pitch.
 * Pitchy emits at ~60fps (16.67ms intervals); a 75ms gap = ~4.5 missed frames.
 * Empirically, real-recording sustain dropouts reach ~67ms (4 frames); soft
 * re-articulation gaps start at ~84ms. 75ms cleanly separates the two classes.
 */
const READING_GAP_SPLIT_THRESHOLD = 0.075;

/**
 * Split same-MIDI sub-segments on internal reading gaps. A clarity-driven
 * gap of >= READING_GAP_SPLIT_THRESHOLD inside a sub-segment signals a
 * soft re-articulation that the HFC onset worklet missed.
 */
function splitOnReadingGaps(
	subs: SubSegment[],
	threshold: number = READING_GAP_SPLIT_THRESHOLD
): SubSegment[] {
	const result: SubSegment[] = [];
	for (const sub of subs) {
		if (sub.readings.length < 2) {
			result.push(sub);
			continue;
		}
		let curStart = sub.start;
		let curStartIdx = 0;
		for (let i = 1; i < sub.readings.length; i++) {
			const gap = sub.readings[i].time - sub.readings[i - 1].time;
			// Only split where both flanking readings match the primaryMidi.
			// Gaps that straddle a pitch-class transition are already handled by
			// splitByPitchChange; splitting them here would fragment a sub-segment
			// whose edges contain residual off-pitch warmup or attack frames.
			const bothOnPrimary =
				sub.readings[i - 1].midi === sub.primaryMidi &&
				sub.readings[i].midi === sub.primaryMidi;
			// And the pitch has to come BACK after the hole, not just be read once
			// more: the first window after a hole in a slur can still hold the
			// note being left. The 2026-08-13 Blue Note Roll-Off read 62.98 after
			// its hole and then 62.26 · 61.72 on the way to the Db; at four frame
			// phases of five that one reading made the hole a repeat of the Eb,
			// and the three-frame piece it cut voted D. The last reading of a
			// sub-segment has nothing after it and splits as it did.
			const resumes = i + 1 >= sub.readings.length || sub.readings[i + 1].midi === sub.primaryMidi;
			if (gap >= threshold && bothOnPrimary && resumes) {
				result.push({
					start: curStart,
					end: sub.readings[i].time,
					readings: sub.readings.slice(curStartIdx, i),
					primaryMidi: sub.primaryMidi
				});
				curStart = sub.readings[i].time;
				curStartIdx = i;
			}
		}
		result.push({
			start: curStart,
			end: sub.end,
			readings: sub.readings.slice(curStartIdx),
			primaryMidi: sub.primaryMidi
		});
	}
	return result;
}

/**
 * Turn one sub-segment's readings into a note, or null when they don't make
 * one: nothing but a partial warmup burst, or too few readings (the 2 to
 * `minReadings − 1` case keeps its single clearest reading at half clarity).
 * Otherwise the pitch comes from `pickMidi`, with the median cents and mean
 * clarity of the readings on the chosen MIDI. `completedWarmup` holds the
 * frames of every completed warmup window in the sub-segment's segment
 * (`completedWarmupFrames`).
 */
function emitNote(
	subReadings: PitchReading[],
	subStart: number,
	subDuration: number,
	prevMidi: number | null,
	minReadings: number,
	minNoteDuration: number,
	completedWarmup: ReadonlySet<PitchReading>
): DetectedNote | null {
	if (subReadings.length === 0) return null;

	// Reject sub-segments composed entirely of warmup readings. The
	// stabilizer never confirmed a steady pitch on a partial warmup burst, so
	// it isn't a real note — it's transient noise (mouthpiece artifacts,
	// post-reset bursts, etc.) that the emit-time aggregation would otherwise
	// crystallize into a phantom MIDI. A full warmup window on ONE pitch is
	// the exception: the warmup vote completed there, on that pitch. The
	// 2026-09-16 "sharp-9-flat-9-dom" A3 is exactly that — five frames on
	// 57 before the downbeat kick blanked tracking.
	//
	// The window is judged across the whole SEGMENT, not the sub-segment: the
	// stabilizer counts only confident frames, so a stretch under the clarity
	// threshold inside the window leaves the vote whole while the reading-gap
	// split cuts its frames into pieces too short to pass on their own. The
	// 2026-10-28 "little-cry" F3 is the reference — a breathy eighth whose
	// five warmup frames, all F, were split 4 + 1 by 100 ms of sub-0.80
	// clarity, so both pieces were dropped and the Ebs either side merged
	// across the F into one long note (3 of 5 saved, 0.590). A window an
	// ONSET cuts stays judged piece by piece: the boundary claims a new note,
	// and the piece before it is a fragment (the 2026-05-22 blues-curl-up and
	// 2026-08-10 pent-run takes each grew a phantom repeat when the window
	// was judged across one).
	if (
		subReadings.every((r) => r.warmup) &&
		!isCompletedWarmup(subReadings) &&
		!subReadings.every((r) => completedWarmup.has(r))
	) {
		return null;
	}

	// Short-note fallback (4d): when a segment has some data but not enough
	// to run the full vote, pick the single highest-clarity reading so a
	// quarter note at fast tempo isn't silently dropped. Requires at least
	// 2 readings so a single stray frame can't invent a phantom note.
	if (subReadings.length < minReadings) {
		if (subReadings.length < 2 || subDuration < minNoteDuration) return null;
		const pick = subReadings.reduce((best, r) =>
			r.clarity > best.clarity ? r : best
		);
		return {
			midi: pick.midi,
			cents: pick.cents,
			onsetTime: subStart,
			duration: subDuration,
			clarity: pick.clarity * 0.5
		};
	}

	// Clarity-weighted pitch-class + nearest-octave aggregation (4c).
	// Sustained, high-clarity frames dominate the vote; attack transients
	// and subharmonic glitches get outvoted. Tie-break the octave by
	// proximity to the previous note so cross-note flips don't happen.
	const chosenMidi = pickMidi(subReadings, prevMidi);

	const matchingReadings = subReadings.filter((r) => r.midi === chosenMidi);
	const centsList = matchingReadings.map((r) => r.cents).sort((a, b) => a - b);
	const medianCents = centsList[Math.floor(centsList.length / 2)];

	const avgClarity =
		matchingReadings.reduce((sum, r) => sum + r.clarity, 0) / matchingReadings.length;

	return {
		midi: chosenMidi,
		cents: medianCents,
		onsetTime: subStart,
		duration: subDuration,
		clarity: avgClarity
	};
}

/**
 * True when the readings hold at least a full stabilizer warmup window
 * (`WARMUP_FRAMES`) and every one of them reads the same MIDI.
 */
function isCompletedWarmup(readings: PitchReading[]): boolean {
	return readings.length >= WARMUP_FRAMES && readings.every((r) => r.midi === readings[0].midi);
}

/**
 * The frames of every completed warmup window in a run of readings: each
 * maximal run of consecutive warmup readings that `isCompletedWarmup`
 * accepts. Consecutive in the confident stream, whatever the time between
 * them, because that is how the stabilizer counts its window.
 */
function completedWarmupFrames(readings: PitchReading[]): Set<PitchReading> {
	const frames = new Set<PitchReading>();
	let runStart = 0;
	for (let i = 0; i <= readings.length; i++) {
		if (i < readings.length && readings[i].warmup) continue;
		const run = readings.slice(runStart, i);
		if (isCompletedWarmup(run)) for (const r of run) frames.add(r);
		runStart = i + 1;
	}
	return frames;
}

/**
 * Pick the MIDI note for a segment using a two-stage weighted vote:
 *   1. Pitch class (midi % 12) with the largest summed weight wins.
 *   2. Among readings at that pitch class, the octave with the largest
 *      summed weight wins. Ties (or near-ties) are broken by proximity to
 *      the previous note's MIDI.
 */
function pickMidi(readings: PitchReading[], prevMidi: number | null): number {
	const pcWeights = new Map<number, number>();
	for (const r of readings) {
		const pc = ((r.midi % 12) + 12) % 12;
		pcWeights.set(pc, (pcWeights.get(pc) ?? 0) + readingWeight(r));
	}

	let winningPc = 0;
	let bestPcWeight = -Infinity;
	for (const [pc, w] of pcWeights) {
		if (w > bestPcWeight) {
			bestPcWeight = w;
			winningPc = pc;
		}
	}

	const octaveWeights = new Map<number, number>();
	for (const r of readings) {
		const pc = ((r.midi % 12) + 12) % 12;
		if (pc !== winningPc) continue;
		octaveWeights.set(r.midi, (octaveWeights.get(r.midi) ?? 0) + readingWeight(r));
	}

	// Octave pick: highest weight, with ties (and near-ties within 5%)
	// broken by proximity to the previous note's MIDI.
	let bestMidi = 0;
	let bestWeight = -Infinity;
	const TIE_EPSILON = 0.05;
	for (const [midi, w] of octaveWeights) {
		if (w > bestWeight * (1 + TIE_EPSILON)) {
			bestMidi = midi;
			bestWeight = w;
		} else if (prevMidi !== null && w >= bestWeight * (1 - TIE_EPSILON)) {
			if (Math.abs(midi - prevMidi) < Math.abs(bestMidi - prevMidi)) {
				bestMidi = midi;
				bestWeight = w;
			}
		}
	}
	// A short note can end before the stabilizer catches up with its raw
	// fundamental (2026-10-10 Climb Through the Blue: D4 held as D3 for two
	// inertia frames after warmup). Only reconsider an UNCONFIRMED octave,
	// and only for an octave present in the readings with more raw support.
	const confirmed = readings.filter(
		(r) => !r.warmup && r.midi === bestMidi &&
			Math.round(12 * Math.log2(r.frequency / 440) + 69) === bestMidi
	).length;
	if (confirmed < OCTAVE_CONFIRM_FRAMES) {
		for (const midi of octaveWeights.keys()) {
			if (Math.abs(midi - bestMidi) !== 12) continue;
			const rawCount = rawMidiMatchCount(readings, midi);
			// More of the note, or the octave the pick settled on after it last
			// sat on this one (see `isUnconfirmedOctaveCrack`).
			if (
				(rawCount >= OCTAVE_CONFIRM_FRAMES && rawCount > rawMidiMatchCount(readings, bestMidi)) ||
				rawPicksSince(readings, midi, bestMidi) >= OCTAVE_CONFIRM_FRAMES
			) {
				bestMidi = midi;
				break;
			}
		}
	}
	return bestMidi;
}

// ---------------------------------------------------------------------------
// Onset helpers (moved from score-pipeline to decouple scoring from audio)
// ---------------------------------------------------------------------------

/**
 * Fallback onset extractor used when the worklet produced nothing useful
 * (metronome-only recordings, permission races, etc.). Inferred from
 * gaps and pitch changes in the readings themselves.
 */
export function extractOnsetsFromReadings(rawReadings: PitchReading[]): number[] {
	const readings = foldHarmonicLockRuns(rawReadings);
	if (readings.length === 0) return [];
	const onsets: number[] = [readings[0].time];
	const GAP_THRESHOLD = 0.1;
	const MIN_ONSET_INTERVAL = 0.08;
	const ATTACK_LATENCY = 0.05;
	for (let i = 1; i < readings.length; i++) {
		const timeSinceLastOnset = readings[i].time - onsets[onsets.length - 1];
		if (timeSinceLastOnset < MIN_ONSET_INTERVAL) continue;
		const gap = readings[i].time - readings[i - 1].time;
		const noteChanged = readings[i].midi !== readings[i - 1].midi;
		if (gap > GAP_THRESHOLD) {
			onsets.push(readings[i].time - ATTACK_LATENCY);
		} else if (noteChanged) {
			onsets.push(readings[i].time);
		}
	}
	return onsets;
}

/**
 * Resolve the final onset list for segmentation. Worklet onsets are
 * validated against pitch data; if nothing survives, fall back to the
 * reading-derived onsets; finally, prepend onsets for any notes the
 * live worklet missed before the first detected attack — legato lines
 * and recordings that start with the user already playing don't
 * provide the silence→signal HFC ratio the worklet needs to fire.
 *
 * Pre-onset prepend uses stable-pitch-run starts (not just readings[0])
 * so multiple missed notes are recovered, and warmup readings are
 * skipped so the McLeod subharmonic at attack doesn't seed a ghost.
 * A noise burst at capture start can't synthesize an onset because it
 * never forms a stable run after warmup.
 *
 * When the trailing stable-run start lands within ATTACK_DEDUP_WINDOW of
 * the first worklet onset they describe the same attack — the pitch
 * detector caught it earlier than the HFC peak. We replace the worklet
 * onset with the earlier stable-run start so the resulting note isn't
 * fragmented across that boundary.
 */
/** Window inside which a prepended stable-run start and a worklet onset are treated as the same attack. */
const ATTACK_DEDUP_WINDOW = 0.15;

export function resolveOnsets(
	workletOnsets: number[],
	readings: PitchReading[]
): number[] {
	const validated = validateOnsets(workletOnsets, readings);
	const onsets = validated.length > 0 ? validated : extractOnsetsFromReadings(readings);

	if (readings.length === 0 || onsets.length === 0) return onsets;

	const firstOnset = onsets[0];
	const preOnset = readings.filter((r) => r.time < firstOnset);
	const stableStarts = findStableRunStarts(preOnset, firstOnset);

	if (stableStarts.length > 0) {
		const lastStable = stableStarts[stableStarts.length - 1];
		if (firstOnset - lastStable.time < ATTACK_DEDUP_WINDOW) {
			// Same-attack dedup: collapse only when both sources point at the
			// same note. The post-onset readings are scanned skipping warmup
			// because warmup MIDI is unstabilized and may carry the McLeod
			// attack subharmonic — exactly the noise this dedup needs to
			// avoid being fooled by. When no non-warmup post-onset reading
			// exists (recording ends right at/after the onset) default to
			// deduping, preserving prior behavior for that edge case.
			const post = readings.find((r) => !r.warmup && r.time >= firstOnset);
			if (post === undefined || post.midi === lastStable.midi) {
				onsets[0] = lastStable.time;
				stableStarts.pop();
			}
		}
	}

	return [...stableStarts.map((s) => s.time), ...onsets];
}

interface StableRunStart {
	time: number;
	midi: number;
}

/**
 * Find the start time of every stable pitch run in a sequence of readings.
 * A "stable run" is `minHold` consecutive frames at the same MIDI note.
 * Warmup readings are skipped because the McLeod attack subharmonic can
 * dominate the warmup mode pick and seed a ghost run one octave below
 * the actual note.
 *
 * @param nextEventTime When provided, the LAST candidate run uses
 *   `nextEventTime - lastReadingTime` as `gapAfter` (instead of the
 *   edge-of-array sentinel 0). Lets a 2-frame run that sits between a
 *   clarity-dropout gap and the upcoming worklet onset qualify as
 *   gap-flanked. Caller in `resolveOnsets` passes the first worklet
 *   onset for this purpose.
 *
 * The function operates in four phases:
 *
 * Phase 1 — Collect: gather every contiguous same-MIDI run of length >=
 * EPHEMERAL_RUN_MIN_HOLD (2 frames) as a candidate.
 *
 * Phase 2 — Filter with ephemeral acceptance: keep runs of length >=
 * minHold unconditionally. For shorter runs (>= EPHEMERAL_RUN_MIN_HOLD),
 * require a clarity-dropout gap on BOTH sides — a real but brief note
 * registers 2 frames between two pitch-detection gaps, while sustain-noise
 * glitches sit in the middle of a continuous reading stream (no flanking
 * gaps). This distinguishes genuine transient pitches during fast lines from
 * mid-sustain wobbles produced by vibrato or McLeod detector noise.
 *
 * Phase 3 — Dedup: collapse consecutive accepted runs of the same MIDI.
 * Only emit on a MIDI change.
 *
 * Phase 4 — Octave-artifact collapse (Fix #1, preserved): if a run is
 * exactly ±12 semitones from the next run AND shorter than it, drop it.
 * This handles the case where Pitchy's octave stabilizer locks onto
 * the half-frequency for a few frames at a note attack before settling
 * on the true fundamental — without the collapse, those 3-4 glitch
 * frames would seed their own pre-onset and split the real note in two.
 */
function findStableRunStarts(
	readings: PitchReading[],
	nextEventTime?: number,
	minHold: number = PITCH_CHANGE_MIN_HOLD
): StableRunStart[] {
	const filtered = readings.filter((r) => !r.warmup);
	if (filtered.length < EPHEMERAL_RUN_MIN_HOLD) return [];

	// Phase 1: collect every contiguous run of length >= EPHEMERAL_RUN_MIN_HOLD.
	type Run = { midi: number; startIdx: number; endIdx: number };
	const candidates: Run[] = [];
	let curStart = 0;
	for (let i = 1; i <= filtered.length; i++) {
		const isBoundary = i === filtered.length || filtered[i].midi !== filtered[curStart].midi;
		if (isBoundary) {
			const length = i - curStart;
			if (length >= EPHEMERAL_RUN_MIN_HOLD) {
				candidates.push({ midi: filtered[curStart].midi, startIdx: curStart, endIdx: i - 1 });
			}
			curStart = i;
		}
	}

	// Phase 2: keep runs of length >= minHold; for shorter runs (>=
	// EPHEMERAL_RUN_MIN_HOLD), require a clarity-dropout gap on BOTH sides
	// — a real but brief note registers 2 frames between two pitch-detection
	// gaps, while sustain-noise glitches sit in the middle of a continuous
	// reading stream.
	const accepted: Run[] = [];
	for (const cur of candidates) {
		const length = cur.endIdx - cur.startIdx + 1;
		if (length >= minHold) {
			accepted.push(cur);
			continue;
		}
		// A real clarity-dropout gap requires an actual prior/next reading.
		// Edge-of-array means no flanking context — treat as gap=0 so
		// isolated 2-frame runs at the start or end of the readings
		// window don't self-promote without genuine surrounding evidence.
		// EXCEPTION: when the run is the LAST in the filtered array AND a
		// nextEventTime (worklet onset) is supplied, use the time to that
		// upcoming event as gapAfter — a brief note that sits right before
		// the next attack still has flanking-gap evidence.
		const gapBefore =
			cur.startIdx > 0
				? filtered[cur.startIdx].time - filtered[cur.startIdx - 1].time
				: 0;
		const gapAfter =
			cur.endIdx < filtered.length - 1
				? filtered[cur.endIdx + 1].time - filtered[cur.endIdx].time
				: nextEventTime !== undefined
					? nextEventTime - filtered[cur.endIdx].time
					: 0;
		if (gapBefore >= EPHEMERAL_FLANKING_GAP && gapAfter >= EPHEMERAL_FLANKING_GAP) {
			accepted.push(cur);
		}
	}

	// Phase 3: dedup consecutive same-MIDI runs (only emit on MIDI change).
	const dedup: Run[] = [];
	let lastMidi: number | null = null;
	for (const run of accepted) {
		if (run.midi !== lastMidi) {
			dedup.push(run);
			lastMidi = run.midi;
		}
	}

	// Phase 4: collapse cross-run octave artifacts (Fix #1, preserved).
	// If run[i] is exactly ±12 from run[i+1] AND shorter, it's a
	// McLeod-method octave glitch at the next note's attack — drop it.
	const collapsed: Run[] = [];
	for (let i = 0; i < dedup.length; i++) {
		const cur = dedup[i];
		const next = dedup[i + 1];
		const curLen = cur.endIdx - cur.startIdx + 1;
		if (next) {
			const nextLen = next.endIdx - next.startIdx + 1;
			if (Math.abs(cur.midi - next.midi) === 12 && curLen < nextLen) {
				continue;
			}
		}
		collapsed.push(cur);
	}

	return collapsed.map((r) => ({ time: filtered[r.startIdx].time, midi: r.midi }));
}

/**
 * Re-articulation detection thresholds. The HFC worklet misses soft tongue
 * attacks on a sustained same-pitch note: amplitude dips ~55% for ~50 ms
 * and climbs back, but the recovery's HFC ratio against the EMA only
 * reaches ~1.4× — well below the 3.0× worklet trigger. We find these
 * inside-segment by looking for a paired clarity dip and RMS dip-and-rise
 * in the pitch readings (both signals required so vibrato (RMS-only) and
 * McLeod glitches (clarity-only) don't trigger).
 *
 * The clarity dip can precede the RMS dip by ~100 ms — the tongue stop
 * muddies the harmonic structure before the amplitude follows — so the
 * algorithm anchors on whichever fires first and looks forward up to
 * RE_ARTICULATION_PAIR_WINDOW for the other.
 */
const RE_ARTICULATION_CLARITY_DROP = 0.07;
const RE_ARTICULATION_RMS_DROP_RATIO = 0.30;
const RE_ARTICULATION_RMS_RECOVERY_RATIO = 0.75;
const RE_ARTICULATION_RMS_ONSET_RATIO = 0.65;
const RE_ARTICULATION_PAIR_WINDOW = 0.20;
const RE_ARTICULATION_MIN_INTERVAL = 0.06;
const RE_ARTICULATION_PRE_CONTEXT_FRAMES = 4;
const RE_ARTICULATION_SCAN_WINDOW_FRAMES = 12;
const RE_ARTICULATION_ONSET_GUARD = 0.05;
const RE_ARTICULATION_ATTACK_LATENCY = 0.02;
/**
 * Same-MIDI reading-time gap above which a re-articulation is inferred even
 * without a measurable RMS dip in the readings. Deliberately higher than
 * READING_GAP_SPLIT_THRESHOLD (75 ms): the segmenter splits aggressively at
 * 75 ms, but mid-sustain detector glitches can leave a ~100 ms hole on a
 * single held note (RMS fading + clarity briefly under threshold) that we
 * do NOT want to count as a re-articulation. The 2026-05-22 dropout-gap
 * fixtures show real tongue stops produce gaps ≥ 200 ms (the pitch
 * detector quits emitting AND skips a long warmup window before resuming),
 * so 150 ms gives a comfortable margin on both sides. The dip-and-rise
 * path below catches the softer case where the pitch detector kept
 * emitting through the articulation.
 *
 * Tempo caveat: this is a physical-time threshold, not beat-relative.
 * At very fast tempos (~200 BPM+) the player can't sustain a 150 ms
 * silence between tongued sixteenths, so this pass won't fire — the
 * dip-and-rise scan below is expected to carry those cases because the
 * brief clarity drop will still register even when no gap forms. The
 * fixtures here are all 100 BPM; if a fast-tempo re-articulation MISS
 * shows up in a diagnostic, revisit whether this should become
 * `max(0.15, X * beatDuration)` and capture a fast-tempo fixture before
 * tuning.
 */
const RE_ARTICULATION_READING_GAP = 0.15;

/**
 * Short-gap re-articulation corroboration. A same-MIDI reading gap below
 * RE_ARTICULATION_READING_GAP (so the bare-gap pass won't fire) but at or
 * above READING_GAP_SPLIT_THRESHOLD still marks a tongue re-attack when the
 * amplitude clearly steps UP across the gap. These slip past both existing
 * passes: the bare-gap pass needs ≥ 150 ms, and the dip-and-rise pass needs a
 * measurable RMS dip — but here the pitch detector drops a few frames through
 * the attack transient while the RMS never falls below the pre-gap level, it
 * only jumps higher on the louder re-attack. The HFC worklet misses it too
 * because the energy only roughly doubles (ratio ~1.4×, under the 3.0× trigger).
 *
 * Require the post-gap RMS window to average ≥ RE_ARTICULATION_GAP_ATTACK_RISE
 * times the pre-gap window. A mid-sustain detector dropout leaves RMS flat or
 * fading across the hole (ratio ≲ 1.0), so the rise requirement cleanly
 * separates a real re-articulation from a sustain glitch — without lowering the
 * bare-gap floor that RE_ARTICULATION_READING_GAP deliberately keeps high.
 *
 * Reference: the 2026-06-21 "flat-five-chromatic-up" diagnostic (concert G,
 * 100 BPM) — two tongued C4 quarter-notes, 100 ms reading gap, RMS stepping
 * ~0.044 → ~0.089 (≈2×) across it. Previously merged into one note, dropping
 * the score to 0.62 ("fair") with the second note marked MISSED.
 *
 * 1.5 → 1.2 (2026-06-24): the "blues-curl-up" concert-D diagnostic is the same
 * soft-tongue shape but with a WEAKER measured step-up (~1.26×). The pitch
 * detector resumed on the new note's decay shoulder — the attack peak fell
 * inside the 117 ms reading gap and was never sampled — so the rise across the
 * gap reads lower than the true ~1.8× energy jump in the raw audio. Lowering
 * the floor to 1.2 admits it. This is only safe because the short-gap pass now
 * ALSO requires a true reading-time silence (see the gap pass below): the
 * dangerous false positive — the C-D-C upper-neighbor recording, whose final-C
 * "gap" is a warmup-bridged stabilizer reset rising ~1.27× (HIGHER than this
 * real re-attack) — is rejected by the silence gate, not by the ratio. The
 * remaining true-gap non-re-attacks (a McLeod subharmonic flicker during a
 * note bend, mid-sustain dropouts) sit at ≤ ~1.12, comfortably below 1.2.
 *
 * No fixture test pins the silence gate: that recording's pitch-replay tests
 * never call findReArticulations (with the gate removed it gains a phantom
 * onset at 1.43 s), and the replayed corpus passes without the gate
 * (2026-09-10). Its pin is 'findReArticulations: the short-gap tier demands a
 * true detector silence' in tests/unit/audio/note-segmenter.test.ts — the same
 * 1.27× step-up across a true vs a warmup-bridged hole.
 */
const RE_ARTICULATION_GAP_ATTACK_RISE = 1.2;
const RE_ARTICULATION_GAP_RMS_FRAMES = 3;

/**
 * Slow-bloom acceptance for the same short-gap tier. The step-up test above
 * compares the three frames straight after the hole (50 ms) against the three
 * before it, which assumes the re-attack is already at full level when pitch
 * tracking resumes. A reed attack BLOOMS: it takes 100–200 ms to pass the
 * level the previous note was dying at, so whenever the hole swallows the
 * whole attack transient the tier measures the wrong 50 ms and the note is
 * lost.
 *
 * Reference: the 2026-08-01 "flat-five-chromatic-down" fixture (concert Bb,
 * 105 BPM). The third note's attack lands under the metronome's DOWNBEAT KICK
 * — a MembraneSynth thump sweeping ~2 kHz → 33 Hz over 40 ms with a 200 ms
 * decay, an order of magnitude more disruptive than the ride clicks the
 * earlier fixtures cover — which blanks pitch tracking for 100 ms. On
 * resumption the new note reads 0.84× the pre-gap mean (step-up test: 0.89,
 * rejected) and only peaks at 1.20× it 170 ms later. Saved score 0.655 with
 * the third note MISSED.
 *
 * So the bloom path asks for the full V instead of an instantaneous step:
 *
 *   TROUGH  the hole ends BELOW where the note was (≤ 0.95× the pre-gap
 *           mean) — a stop, not a swell. This is what keeps a crescendo
 *           through a dropout from fabricating a note: a swell has no dip.
 *   RISE    the peak within BLOOM_WINDOW of resumption stands ≥ 1.25× above
 *           the resumption level — energy is climbing, i.e. something is
 *           being attacked rather than tracked back on.
 *   EXCEED  and that peak also clears the pre-gap mean by ≥ 1.10× — the
 *           climb overtakes the previous note rather than merely recovering
 *           to it.
 *
 * The counterexample the three gates are measured against is the kick-induced
 * 117 ms hole in the same day's "down-to-the-third" fixture, mid-way through a
 * genuinely held Db: trough 0.96 (fails the ≤ 0.95 gate, by 1%), rise 1.03,
 * exceed 0.99 — the note never climbs, because there is no attack. Measured
 * margins on the two fixtures are 14% (rise) and 9% (exceed).
 *
 * This is an additional acceptance path, not a replacement: a sharp re-attack
 * that IS at full level on resumption still passes through the step-up test
 * above, which every fixture predating this one relies on.
 *
 * The reference fixture no longer depends on this path: with it removed, the
 * stop-and-hold path (RE_ARTICULATION_GAP_BAND_STOP) recovers the same note and
 * the replayed corpus still passes (2026-09-10; the fixture fails only with
 * both removed). The path and each of its three gates are pinned by
 * 'findReArticulations: slow-bloom short-gap path' in
 * tests/unit/audio/note-segmenter.test.ts.
 */
const RE_ARTICULATION_GAP_BLOOM_WINDOW = 0.2;
const RE_ARTICULATION_GAP_BLOOM_TROUGH = 0.95;
const RE_ARTICULATION_GAP_BLOOM_RISE = 1.25;
const RE_ARTICULATION_GAP_BLOOM_EXCEED = 1.1;

/**
 * Envelope-floor gate the clarity dip-and-recover pass applies when a reading
 * gap sits inside its span — see the block comment at that gate. A tongue stop
 * silences the horn, so the ~11.6 ms `rmsMin` floor collapses well under the
 * pre-gap floor; a click blanks tracking without touching the tone underneath,
 * so the floor barely moves. Measured across an identical 117 ms hole:
 * 2026-05-20 "blues-curl-up" (real tongue) 0.45, 2026-08-01
 * "down-to-the-third" (downbeat kick on a held Db) 0.82.
 */
const RE_ARTICULATION_GAP_SPAN_FLOOR = 0.6;

/** Instrument-band floor gate for `bandFloorDips` — see that function. */
const BAND_FLOOR_DIP_RATIO = 0.9;
const BAND_FLOOR_CONTEXT_FRAMES = 8;

/**
 * Gates for `bandFloorDips`' second acceptance shape: the tongue stop that
 * PRECEDES the spike. The in-span test above assumes the dip and the spike
 * coincide within window resolution (2026-08-01 "down-to-the-third": both on
 * the same frames). But the stop physically comes first — and when the attack
 * transient also blanks pitch tracking, the spike frames don't appear until
 * tracking resumes AFTER the re-attack, so the dip sits entirely in the
 * frames BEFORE the span. The in-span test then measures its baseline from
 * exactly the dipped frames and sees a floor that only ever RISES.
 *
 * Reference: 2026-08-11 "curl-to-the-floor" (concert G, 105 BPM, metronome).
 * Second of two tongued C4 eighths: band floor collapses 0.080 → 0.020
 * (0.25×) over the ~120 ms before the spike, the re-attack's tongue noise
 * spikes hfRms at the resumption frame, and the span floor recovers to 0.046
 * (2.3× the collapse). A click 219 ms earlier put the spike inside the
 * suppression window and the in-span test failed to rescue it, so the two
 * C4s merged and the second was scored MISSED.
 *
 * The stop gate reuses the 0.6 tongue-vs-click cut established for
 * RE_ARTICULATION_GAP_SPAN_FLOOR (real tongue stops measure ≤ 0.47 against
 * their pre-stop level, clicks on held notes ≥ 0.82 — and in the instrument
 * band a click contributes nothing at all). The recovery gates are what
 * exclude the one impostor the stop gate alone would admit — a note
 * DECAYING toward silence under a click: its floor keeps falling, so it
 * neither climbs back over the collapse (curl-to-the-floor measures 2.3×
 * against the 1.5 gate; a monotone decay sits ≤ ~1.0) nor back toward the
 * pre-stop sustain level (0.57× measured, against the 0.4 gate — this is
 * the gate a shallow stop-and-keep-falling shape can't fake, since ratios
 * off the collapse bottom say nothing about where the note ended up).
 *
 * All three are ratios, so at noise-floor levels they'd be satisfied by
 * measurement jitter alone — a bare ride measures ~0.004 in this band, and
 * jitter around that clears 0.6×/1.5× trivially. The absolute sustain
 * minimum is the ENV_MIN_LEVEL analog that keeps the shape anchored to a
 * note that was actually SOUNDING in-band before the stop: 0.02 sits 4×
 * over the ride/noise level and 4× under curl-to-the-floor's measured
 * 0.080 sustain. Below it the click keeps its suppression — the
 * conservative direction, and where a quiet-playing fixture would tune.
 */
const BAND_FLOOR_STOP_RATIO = 0.6;
const BAND_FLOOR_STOP_RECOVER = 1.5;
const BAND_FLOOR_STOP_RECOVER_TO_SUSTAIN = 0.4;
const BAND_FLOOR_STOP_MIN_SUSTAIN = 0.02;

/**
 * Energy-sustain floor for the bare-gap (≥ 150 ms) re-articulation tier.
 * The tier's premise — "a sustained reed note never loses pitch tracking
 * that long except at a tongue stop" — turned out to have a counterexample:
 * a metronome click landing on a DECAYING note wipes out McLeod clarity for
 * 150 ms+ (2026-07-25 "blue-step-down": click at 2.10 s on the fading final
 * C → 167 ms hole, post/pre RMS 0.67 and still falling), which fabricated a
 * re-articulation and split the held note. A real tongue stop ends in a
 * fresh attack, so energy is sustained across the hole: the 2026-05-22
 * curl-up fixtures (real ≥ 200 ms tongue stops) measure post/pre at 0.94
 * and 0.97. The floor sits at 0.85 — comfortably below every measured true
 * re-attack, comfortably above the decaying-note counterexample.
 */
const RE_ARTICULATION_GAP_SUSTAIN = 0.85;

/**
 * Broken-entry acceptance for the short-gap tier: the tongue that DAMPS the
 * reed before the hole. The step-up and bloom paths both read the energy
 * envelope, and a player who crescendos through the articulation defeats
 * both: the 2026-08-18 "blues-curl-up" fixture (concert D, 105 BPM, repeated
 * F4 tongued ON the beat) measures 1.12 across the hole — exactly the
 * mid-sustain-dropout ceiling the 1.2 step-up floor was cut against
 * (blue-note-climb's 1.883 s dropout: 1.120) — and its resumption level sits
 * ABOVE the pre-gap mean, so the bloom trough can never form. The energy
 * envelope is simply the wrong instrument for this articulation.
 *
 * What the tongue does leave is a waveform-shape collapse on the frames
 * BEFORE the hole, while pitch is still tracked: damping is progressive, so
 * shapeBreak falls to 0.06/0.17 across the last TWO stable readings (clarity
 * 0.88/0.84 — dipped but confident) before the stop+attack transient blanks
 * tracking. Both frames must be that deep:
 *
 *   DEPTH  every impulsive contaminant measured in the corpus that leaves a
 *          TRACKED reading sits at ≥ 0.33 (Blue Monk thump 0.33, root-frame
 *          click 0.54, pent-run click edge 0.69, blue-note-climb 0.75 s
 *          anomaly 0.37, curl-to-the-floor's post-collapse turbulence
 *          0.40–0.46) — a click or thump superimposes on an intact tone and
 *          only partially decorrelates it, while the tongue collapses the
 *          periodic waveform itself. The 0.25 ceiling sits between this
 *          fixture's 0.17 and the 0.41 turbulence impostor.
 *   TWO FRAMES  an impulse abrupt enough to blank tracking gets at most ONE
 *          tracked straddling window before the blank — down-to-the-third's
 *          downbeat kick measures −0.18 preceded by 0.99. The one measured
 *          contaminant with two deep tracked frames (the Blue Monk thump,
 *          0.07/0.08) sits behind a warmup-BRIDGED hole, which the tier's
 *          silence gate already rejects — this path lives strictly on the
 *          true-silence branch.
 *   SUSTAIN  energy must hold across the hole at the bare-gap tier's
 *          true-re-attack floor (RE_ARTICULATION_GAP_SUSTAIN, 0.85): a
 *          release flutter or decaying note that happens to break shape
 *          loses energy through its hole (corpus non-re-attacks with a deep
 *          pre-edge frame: 0.69–0.82).
 *
 * The scheduled-click schedule is deliberately NOT consulted: this take's
 * click arrives ~5 ms after the shape break (the player re-attacked on the
 * beat), and the suppression-window edge misses the break time by 1 ms —
 * evidence-order, not schedule geometry, is what separates the two here.
 */
const RE_ARTICULATION_BROKEN_ENTRY_SHAPE = 0.25;

/**
 * A quieter tongue can partially break periodicity without increasing
 * broadband noise (2026-10-10 Flat Five Chromatic Down: shape 0.33/0.65,
 * no HF rise, a band-floor dip and sustained energy across an 83 ms hole).
 * Partial breaks need all that extra evidence; shape alone still needs the
 * deep broken-entry gate above. A click normally raises HF energy instead.
 */
const QUIET_ENTRY_MAX_SHAPE = 0.7;
const QUIET_ENTRY_MAX_HF_RISE = 1.5;
const QUIET_ENTRY_CONTEXT_FRAMES = 8;

/** Partial reed break plus a quiet instrument-band dip at a short gap. */
function hasQuietBrokenEntry(stable: PitchReading[], gapIndex: number): boolean {
	const entry = stable.slice(gapIndex - 2, gapIndex);
	if (entry.length !== 2 || entry.some((r) => r.shapeBreak == null || r.shapeBreak >= QUIET_ENTRY_MAX_SHAPE)) {
		return false;
	}
	const pre = stable.slice(Math.max(0, gapIndex - QUIET_ENTRY_CONTEXT_FRAMES), gapIndex - 2);
	const hf = median(pre.map((r) => r.hfRms ?? 0));
	return (
		pre.length >= 3 && hf > 0 &&
		median(pre.map((r) => r.shapeBreak ?? 0)) >= SHAPE_CLEAN_BASELINE &&
		stable.slice(gapIndex - 2, gapIndex + 3).every(
			(r) => r.hfRms != null && r.hfRms < hf * QUIET_ENTRY_MAX_HF_RISE
		) &&
		bandFloorDips(stable, gapIndex - 2, Math.min(stable.length, gapIndex + 3))
	);
}

/**
 * Stop-and-hold acceptance for the short-gap tier: the tongue that stops the
 * horn and restarts it a shade softer, ON a click.
 *
 * Reference: the 2026-09-09 "blue-note-drop" fixture (concert D, 100 BPM,
 * A3 · G3 · G3 on the beats). The second G3 is tongued on beat 3, under the
 * ride click: a reed reset (cycle correlation 0.60 in the raw audio, a
 * low-band thump) that blanks tracking for 117 ms, after which the note
 * resumes at 0.81× and holds ~0.84× for the rest of the half note. Every
 * energy path reads that as a dropout — no step-up (0.81), no bloom (peak
 * 0.88× within 200 ms), and the shape collapse at the hole's entry is a
 * single frame at 0.65, not the two ≤ 0.25 frames the broken-entry path was
 * cut for. A correct take saved as 2 of 3.
 *
 * What the tongue does leave is a collapse of the instrument-band floor
 * (`bandRmsMin`, 250–5000 Hz) ACROSS the hole: 0.65× the pre-hole floor.
 * That is click-immune evidence by construction — a click only ADDS energy,
 * so it can raise the sub-window minimum but never lower it — and it is not
 * enough on its own: a note DECAYING under a click drops its floor just as
 * far. So the path asks for both halves of a stop-and-restart, measured on
 * the 22 true-silence short holes in the fixture corpus (2026-09-09):
 *
 *   STOP   band floor across the hole ≤ 0.75×. Tongues: 0.42 (2026-05-20
 *          blues-curl-up), 0.65 (2026-08-01 flat-five-chromatic-down, this
 *          take 0.65). Clicks on a held note never get there: 0.83 is the
 *          nearest (2026-08-01 down-to-the-third's downbeat kick, the impostor
 *          the cut is measured against), 0.91–1.2 for the rest.
 *   HOLD   the note's level 100–400 ms after tracking resumes ≥ 0.75× the
 *          pre-hole level. Tongues: 0.83 / 1.17 / 0.84. Decaying notes under a
 *          click drop their floor to 0.16–0.50 and would pass STOP, but their
 *          level keeps falling: 0.05–0.54 across the corpus (the 2026-07-30
 *          climb-to-five A3 tail is the highest, 0.54).
 *
 * Both are ratios, so the pre-hole floor must clear
 * BAND_FLOOR_STOP_MIN_SUSTAIN as for the other band-floor shapes.
 */
const RE_ARTICULATION_GAP_BAND_STOP = 0.75;
const RE_ARTICULATION_GAP_HOLD = 0.75;
const RE_ARTICULATION_GAP_HOLD_FROM = 0.1;
const RE_ARTICULATION_GAP_HOLD_TO = 0.4;

/**
 * Energy floor the bare-gap tier demands instead when a scheduled click sits
 * INSIDE the hole — the note must have got louder across it, not merely held.
 *
 * `RE_ARTICULATION_GAP_SUSTAIN` separates a click-wiped sustain from a real
 * tongue stop by how much energy survives the hole, and the two populations it
 * was cut between are close: the decaying-note counterexample measured 0.67,
 * true re-attacks 0.94 and 0.97. The 2026-08-10 pent-run capture landed
 * between them at ~0.85 — a metronome click on a *held* (not decaying) G, so
 * the note neither faded enough to be vetoed nor stepped up like an attack.
 * It split the held G in two, and the phantom note restored the count to four,
 * which let DTW find a clean 1:1 diagonal one position off and turn a single
 * missed note into three wrong ones.
 *
 * Rather than squeeze the floor further into that gap, the click supplies an
 * orthogonal fact the ratio cannot: a click only ever ADDS energy and masks
 * tracking — it can never make the note louder. So when one lands in the hole,
 * demand the same genuine step-up the short-gap tier requires
 * (`RE_ARTICULATION_GAP_ATTACK_RISE`). A real tongue re-attack on the beat
 * still clears it; a masked sustain cannot.
 *
 * Blast radius, measured across the fixture corpus: exactly one recording has
 * a scheduled click inside a bare gap — the pent run this was written for.
 *
 * That count was taken with the test replays' click grids shifted by a
 * double-counted capture trim (corrected 2026-10-03). Under the grids the app
 * really uses, three holes have a click inside, and one of them is a real
 * tongue this demand refuses: 2026-08-11 "blue-note-climb", C4 halves tongued
 * ON the beat, 1.19× across the hole. What separates it from the pent run's
 * held G is on the way INTO the hole — see `bandFloorFellIntoHole`.
 */
const RE_ARTICULATION_GAP_CLICK_RISE = RE_ARTICULATION_GAP_ATTACK_RISE;

/**
 * Allowance for a click that lands just before the last reading of a run.
 *
 * Readings are timestamped at the END of their analyser window
 * (`windowAnchor: 'end'`), so a click arriving slightly ahead of the final
 * clean reading is already inside that window and is still what wiped the
 * tracking that follows. One bleed-latency floor is enough to cover it.
 */
const GAP_CLICK_LEAD_ALLOWANCE = BLEED_LATENCY_MIN;

/** Whether a scheduled bleed event lands inside a reading hole. */
function hasBleedInsideGap(sortedBleed: number[], gapStart: number, gapEnd: number): boolean {
	const from = gapStart - GAP_CLICK_LEAD_ALLOWANCE;
	for (const t of sortedBleed) {
		if (t > gapEnd) return false;
		if (t >= from) return true;
	}
	return false;
}

/**
 * Suppression window for HF-tier candidates around a scheduled audible
 * event (metronome click). The recorder mixes the metronome into the
 * captured audio, and a click is a broadband burst that perturbs the
 * McLeod pitch estimate — at the reading level it is indistinguishable
 * from the softest legato tongue (hfRms spike + ~0.1 st fundamental
 * wobble + sustained energy; the 2026-07-25 "root-frame" click matches
 * every HF-tier gate). Scheduled click times are the one discriminator
 * the signal itself cannot fake. The window is asymmetric: each reading's
 * analysis window looks ~93 ms ahead (so readings BEFORE the click carry
 * its burst), and the click's own bleed/latency can land it up to ~200 ms
 * after its scheduled time.
 */
const HF_BLEED_SUPPRESS_BEFORE = 0.10;
const HF_BLEED_SUPPRESS_AFTER = 0.28;

/**
 * Envelope dip-recover re-articulation tier. A tongue stop interrupts the
 * airflow, dipping the raw envelope sharply (20–60 ms) before the re-attack
 * restores it. The window-level `rms` (~93 ms average) smooths these dips
 * out of existence — the 2026-07-25 "blue-note-step-up" tongue dips the raw
 * envelope 45% while window RMS moves only 17%, under every existing tier's
 * threshold. The per-reading `rmsMin` (min 128-sample-block RMS inside the
 * analysis window, added 2026-07-25) preserves the true dip floor, so this
 * pass detects: a same-MIDI run frame whose rmsMin falls below
 * ENV_DIP_RATIO × the trailing local RMS level, recovering to
 * ENV_RECOVER_RATIO × that level within a few frames.
 *
 * Four corroborators keep it specific — a bare amplitude dip also matches a
 * breath pulse or diaphragm wobble on a held note (the 2026-07-23 Blue Monk
 * held E contains a 42%/25 ms dip at ~4.0 s that must NOT split):
 *   - a broadband burst (hfRms ≥ ENV_HF_CORROBORATION × run median: tongue
 *     noise), OR
 *   - a fundamental perturbation ≥ ENV_PITCH_PERTURB semitones against the
 *     trailing local median (the reed resetting) — the 2026-07-25
 *     "blue-step-down" tongue is nearly silent in hfRms but wobbles the
 *     fundamental 0.12 st, OR
 *   - a shallow waveform-shape break inside the dip (`resetsReed`): the reed
 *     was damped and restarted, measured with the shape tier's own gates. The
 *     2026-09-18 "blues-curl-up" Db tongue fell short of both gates above
 *     (tongue noise 1.86×, wobble 0.057 st) but read 0.958 on a 0.988 shape
 *     baseline right at the bottom of the dip. The shape tier saw that reset
 *     and correctly refused it: it requires sustained energy, because it
 *     exists for tongues that leave no energy evidence. A breath pulse keeps
 *     the reed vibrating, so its shape does not move: the Blue Monk take's
 *     one uncorroborated dip (its opening G, 0.45 s into the recording)
 *     never reads below its 0.993 baseline, OR
 *   - a damped reed (`dampsReed`): the 1.5–5 kHz level (`upperRms`) falls
 *     ENV_DAMPED_DB from where the note sat and comes back as far — the
 *     damped-reed tier's V (see the UPPER_* block), on a note whose level
 *     did dip. The 2026-12-16 "root-climb" Bb pair moved none of the three
 *     gates above (tongue noise 1.16×, wobble 0.021 st, shape 0.991 on a
 *     0.99 tone): the tongue rested on the reed, so the upper partials were
 *     6 dB down before the level moved, then the floor fell to 0.58 of the
 *     note for 100 ms and the repeat came back at 1.77×. The damped-reed
 *     tier refuses that V by its own rule, a level that holds (here ×0.80
 *     at the trough and ×1.77 at the return), and hands a tongue with a
 *     level dip to this tier, so each held half the evidence. A breath
 *     pulse darkens the tone with the level and far less: the Blue Monk G
 *     falls as deep in level (floor 0.55) and 2.5 dB in the band.
 * A metronome click can fabricate the perturbation but never the dip
 * (clicks ADD energy), so the pass is click-immune by construction.
 *
 * ENV_DAMPED_DB, measured 2026-12-15 on every dip in both corpora that
 * recovered and that the three older gates left uncorroborated (63
 * ear-training and lick-practice WAVs on both time bases, with worklet
 * onsets and with none, the saved readings of every export, and the 14
 * recorder takes), as dB down / dB back:
 *
 *   root-climb tongued Bb4 .................. 9.9 / 10.9
 *   Dexter Gordon's Bb3 (4.97 s) ............ 7.2 / 7.1
 *   octave-flat-seven-drop D4 ............... 7.8 / 4.0
 *   four-to-five final A, fading ............ 10.1 / 1.7
 *   locrian-descent F3, fading .............. 9.2 / 2.5
 *   every other one ......................... under 2 on the shallower side
 *
 * It sits between the tongue and Dexter Gordon's Bb3, which is also the
 * deepest V the damped-reed tier must not split, and both sides are asked
 * for because a fade goes down as far and never comes back. Only the
 * root-climb dip changes, on every one of its variants. Tongues the older
 * gates find read either way: 10.9 or more on both sides for the four whose
 * floor fell under a third (2026-11-15, 2026-11-25), 6.6 and less on the
 * rest, so the V is one tongue's signature and not a test every tongue
 * passes.
 *
 * The Blue Monk take no longer depends on the corroborators: the replayed
 * corpus passes with them removed (2026-09-10). They are pinned by
 * 'findReArticulations: envelope dip-recover tier' in
 * tests/unit/audio/note-segmenter.test.ts — each corroborator alone splits, a
 * bare dip does not.
 *
 * Recovery has two more shapes for a repeat that lands softer than the note
 * before it — see `reBloomsAndHolds`, and `floorDipUndone` for one too short
 * to hold.
 *
 * Dips that coincide with a reading gap ≥ READING_GAP_SPLIT_THRESHOLD are
 * left to the gap tiers (they own that evidence class; double-firing here
 * would bypass their warmup-bridge and sustain gates).
 */
const ENV_DIP_RATIO = 0.72;
const ENV_RECOVER_RATIO = 0.9;
const ENV_MAX_SPAN_FRAMES = 12;
const ENV_RECOVER_WINDOW = 0.2;
const ENV_LOCAL_FRAMES = 8;
const ENV_MIN_LEVEL = 0.03;
const ENV_HF_CORROBORATION = 2.0;
const ENV_PITCH_PERTURB = 0.08;
const ENV_DAMPED_DB = 8.5;

/**
 * High-frequency-transient re-articulation tier. The softest legato ("doodle")
 * tongue re-attacks leave NO reading gap, NO envelope dip (the airflow never
 * stops, so rms holds or rises), and a clarity dip too shallow to clear
 * RE_ARTICULATION_CLARITY_DROP — yet they inject a sharp broadband
 * high-frequency burst (tongue noise) that spikes `hfRms` to several times the
 * run baseline. The worklet misses it because its "HFC" is amplitude-weighted
 * (≈Σ|s|·i) and the amplitude barely moves; the captured `hfRms` (RMS of the
 * first-difference high-pass) is the signal that exposes it.
 *
 * A bare hfRms spike is NOT specific. Two corroborators are required, each
 * rejecting a distinct broadband-transient impostor:
 *   1. A coincident perturbation of the FUNDAMENTAL, measured against a LOCAL
 *      baseline (the non-spike frames bracketing the spike, not the whole-run
 *      median). A tongue stop momentarily resets the reed, wobbling `midiFloat`
 *      by ≳0.1 semitone; a key click rides on top of an unbroken fundamental
 *      (midiFloat steady). The local baseline keeps a click landing on a bent or
 *      vibrato'd note from clearing the gate just because the run median sits far
 *      from the local pitch.
 *   2. Sustained energy across the spike: post-spike rms ≥ pre-spike rms ×
 *      HF_RE_ARTICULATION_MIN_RMS_SUSTAIN. A real re-attack adds/holds energy; a
 *      McLeod octave/harmonic flip (broadband AND pitch-unstable, so it clears
 *      the spike + perturbation gates) happens on a decaying note and loses
 *      energy. This also keeps the pass from emitting a spurious split inside an
 *      upper-octave artifact run, which would block the octave-collapse pass.
 * Together with the spike these reject clicks, vibrato/bends, McLeod clarity
 * flickers (no HF spike), and McLeod octave artifacts.
 *
 * Reference: the 2026-06-25 "blues-curl-down" diagnostic (concert Bb, 100 BPM) —
 * two tongued Db4 quarters; the second was a soft legato tongue at ~0.47 s with
 * hfRms spiking 0.012 → 0.067 (≈5.5×), midiFloat dipping ~0.1 st against the
 * local baseline, and rms rising ~1.1× across it — but zero reading gap. The
 * 2026-05-19 "octave-flat-seven-drop" McLeod C5 artifact is the counter-case it
 * must reject: a bigger pitch swing (0.33 st) but a falling envelope (post/pre
 * rms ≈ 0.61). Previously merged the two Dbs into one note, dropping the score
 * to 0.63 ("fair") with the second Db marked MISSED.
 */
const HF_RE_ARTICULATION_SPIKE_RATIO = 3.0;
const HF_RE_ARTICULATION_MIN_PITCH_PERTURB = 0.1;
const HF_RE_ARTICULATION_MIN_RMS_SUSTAIN = 0.9;

/**
 * Shape-corroborated "feather tongue" acceptance for the HF tier — the third
 * tongue signature, after the in-span band-floor dip (down-to-the-third) and
 * the pre-spike stop-and-recover (curl-to-the-floor): a doodle tongue so
 * light the airflow never falters. It leaves no band-floor dent for
 * `bandFloorDips` to find and may not wobble the fundamental at all, so both
 * the click-suppression rescue and the reed-reset corroborator reject it —
 * the 2026-08-13 repeated-Eb pair (slide-back-down / blue-note-roll-off)
 * merged on exactly those two gates (the first suppressed at 0.133 st
 * perturbation, the second's perturbation only 0.064 st).
 *
 * What it does leave is the shape tier's signature at a depth that tier's
 * SHAPE_MIN_PERIODICITY floor refuses: the reed is damped and restarts, so
 * cycle-to-cycle similarity dips SHALLOWLY and recovers, while the airflow
 * (rms, band floor) holds. The acceptance is a band, not a threshold,
 * because both neighbours are impostors — measured across every HF spike
 * span in the fixture corpus (2026-08-13):
 *
 *   metronome clicks (root-frame, step-up, blue-step-down)  null (tracking lost)
 *   thumps, octave flips, releases, hard tongue stops ....  0.30 – 0.65
 *   flat-five held-Eb wobble (must NOT split) ............  0.762
 *   blues-curl-down true tongue ..........................  0.804
 *   slide-back-down / blue-note-roll-off true tongues ....  0.848 / 0.877
 *   tied-E shallow flicker (must NOT split, 1 frame) .....  0.956
 *
 * A click is disqualified twice over: its burst destroys period tracking
 * (shapeBreak null on the spike frames — every measured click) or, when
 * tracking survives, drives similarity deep. Hence: every span frame must
 * carry a measurable shapeBreak, the minimum must land inside
 * [FLOOR, CEILING], the span must be ≥ MIN_FRAMES (single-frame residues —
 * pent-run attack tail 0.79, tied-E 0.956 — are categorically out), and the
 * run's own shape baseline must clear SHAPE_CLEAN_BASELINE (the shape
 * signal's precision precondition; breathy tones measure noise, not reeds).
 *
 * Energy floor for this path is RE_ARTICULATION_GAP_SUSTAIN (0.85), the
 * established true-re-attack vs decaying-note cut, not the perturbation
 * path's 0.9: slide-back-down measures 0.89 (the swung eighth decays a
 * little before the tap), and the decay impostors this floor exists for
 * measure ≤ 0.78 — all of them already outside the shape band anyway.
 */
const HF_SHAPE_TONGUE_FLOOR = 0.8;
const HF_SHAPE_TONGUE_CEILING = 0.92;
const HF_SHAPE_TONGUE_MIN_FRAMES = 2;

/** Whether the HF spike span [from, to) carries the feather-tongue shape signature. */
function feathersTongueShape(stable: PitchReading[], from: number, to: number): boolean {
	if (to - from < HF_SHAPE_TONGUE_MIN_FRAMES) return false;
	const runShapes: number[] = [];
	for (const r of stable) {
		if (r.shapeBreak != null) runShapes.push(r.shapeBreak);
	}
	if (runShapes.length === 0 || median(runShapes) < SHAPE_CLEAN_BASELINE) return false;
	let minShape = Infinity;
	for (let p = from; p < to; p++) {
		const s = stable[p].shapeBreak;
		if (s == null) return false;
		if (s < minShape) minShape = s;
	}
	return minShape >= HF_SHAPE_TONGUE_FLOOR && minShape <= HF_SHAPE_TONGUE_CEILING;
}

/**
 * Whether the envelope-dip span [from, to) carries a reed reset: a waveform-
 * shape break judged by the shape tier's own gates. The run's shape baseline
 * must clear SHAPE_CLEAN_BASELINE, and the span's deepest break must stand
 * SHAPE_MIN_DROP below it. A shallow break retains SHAPE_MIN_PERIODICITY.
 * A deeper break also needs an instrument-band floor dip AND recovery.
 *
 * The deep path takes a second baseline: the ENV_LOCAL_FRAMES before the
 * span, the frames the dip's own level was measured over. A whole-run median
 * needs a run long enough for the clean tone to outnumber everything else,
 * and a swung eighth is not. The 2026-11-15 "through-the-blue-to-the-root" F3
 * is 28 frames, of which the tongue takes seven and the beat-2 click six, so
 * the run median reads 0.883 on a tone that sat at 0.985 before the dip; the
 * reset itself reads 0.843, with the band floor at 0.64 of its level and back
 * at 1.35× that floor. The shallow path keeps the whole-run median only: its
 * 0.015 drop is the size of the measurement noise, and against the eight
 * frames before the dip a held note clears it (2026-08-13 blue-note-roll-off
 * 0.995 → 0.980, 2026-05-19 octave-flat-seven-drop 0.985 → 0.972). A deep
 * break is five times that drop and brings its own band evidence.
 * Full-band recovery alone can come from a click during a fade; the band
 * must independently restart (2026-10-10 Blue Note Step-Up).
 * Without that evidence, destroyed periodicity is contamination or a
 * note's own attack settling (2026-09-16 sharp-9-flat-9-dom: the D
 * re-blooming after a ghost-note hole reads 0.842 across a dip of the same
 * depth). Every span frame must carry a measurable break, as in
 * `feathersTongueShape`: a frame the tracker could not measure is not
 * evidence of a reset.
 */
function resetsReed(stable: PitchReading[], from: number, to: number): boolean {
	const runShapes: number[] = [];
	for (const r of stable) {
		if (r.shapeBreak != null) runShapes.push(r.shapeBreak);
	}
	if (runShapes.length === 0) return false;
	const baseline = median(runShapes);
	let minShape = Infinity;
	for (let p = from; p < to; p++) {
		const s = stable[p].shapeBreak;
		if (s == null) return false;
		if (s < minShape) minShape = s;
	}
	if (minShape >= SHAPE_MIN_PERIODICITY) {
		return baseline >= SHAPE_CLEAN_BASELINE && minShape <= baseline - SHAPE_MIN_DROP;
	}
	if (baseline < SHAPE_CLEAN_BASELINE) {
		const before: number[] = [];
		for (let p = Math.max(0, from - ENV_LOCAL_FRAMES); p < from; p++) {
			const s = stable[p].shapeBreak;
			if (s != null) before.push(s);
		}
		if (before.length < ENV_LOCAL_FRAMES || median(before) < SHAPE_CLEAN_BASELINE) return false;
	}
	return bandFloorDips(stable, from, to) && bandFloorRecovers(stable, from, to);
}

/**
 * How deep a V the 1.5–5 kHz level (`upperRms`) cuts at the dip span
 * [from, to): `down`, the dB from the brightest level the note sat at in the
 * UPPER_PRE_WINDOW before the span's darkest reading to that reading, and
 * `back`, the dB from it up to the brightest level in the UPPER_POST_WINDOW
 * after. Both bright levels are medians of UPPER_SMOOTH_FRAMES readings, the
 * damped-reed tier's measure and its windows and guards, so a level the tone
 * did not stay at does not count, and one that cannot be measured (the edge
 * of the run, a reading with no band level) reads as no depth. Only readings
 * joined to the darkest one without a reading gap count, in the medians too:
 * the tone past a gap is the gap tiers' evidence. Null when a
 * span reading carries no band level: readings restored from pre-2026-12-12
 * diagnostic JSON.
 */
function upperBandV(
	stable: PitchReading[],
	from: number,
	to: number,
	segStart: number
): { down: number; back: number } | null {
	let trough = -1;
	for (let p = from; p < to; p++) {
		const u = stable[p].upperRms;
		if (u == null || u <= 0) return null;
		if (trough === -1 || u < stable[trough].upperRms!) trough = p;
	}
	if (trough === -1) return null;
	let first = trough;
	while (first > 0 && stable[first].time - stable[first - 1].time < READING_GAP_SPLIT_THRESHOLD) first--;
	let last = trough;
	while (last + 1 < stable.length && stable[last + 1].time - stable[last].time < READING_GAP_SPLIT_THRESHOLD) last++;
	const half = (UPPER_SMOOTH_FRAMES - 1) / 2;
	/** Median dB level of the UPPER_SMOOTH_FRAMES readings centred on `k`. */
	const around = (k: number): number => {
		if (k - half < first || k + half > last) return NaN;
		const levels: number[] = [];
		for (let q = k - half; q <= k + half; q++) {
			const u = stable[q].upperRms;
			if (u == null || u <= 0) return NaN;
			levels.push(20 * Math.log10(u));
		}
		return median(levels);
	};
	const t = stable[trough].time;
	let before = -Infinity;
	let after = -Infinity;
	for (let k = first; k <= last; k++) {
		const tk = stable[k].time;
		if (tk > t + UPPER_POST_WINDOW) break;
		if (tk >= segStart + SHAPE_EDGE_GUARD && tk >= t - UPPER_PRE_WINDOW && tk <= t - UPPER_GUARD) {
			const level = around(k);
			if (level > before) before = level;
		} else if (tk >= t + UPPER_GUARD) {
			const level = around(k);
			if (level > after) after = level;
		}
	}
	const floor = 20 * Math.log10(stable[trough].upperRms!);
	return { down: before - floor, back: after - floor };
}

/**
 * The envelope tier's fourth corroborator: the tongue rested on the reed.
 * Across the dip span [from, to) the 1.5–5 kHz level falls ENV_DAMPED_DB
 * from where the note sat and comes back as far (`upperBandV`).
 */
function dampsReed(stable: PitchReading[], from: number, to: number, segStart: number): boolean {
	const v = upperBandV(stable, from, to, segStart);
	return v !== null && v.down >= ENV_DAMPED_DB && v.back >= ENV_DAMPED_DB;
}

/**
 * Require instrument-band recovery after a deep shape reset. The median over
 * the envelope recovery window must rise from the dip by the same bloom ratio
 * used for soft re-attacks. Three measured frames prevent a single click or a
 * truncated tail from vouching for recovery; missing band data cannot prove it.
 */
function bandFloorRecovers(stable: PitchReading[], from: number, to: number): boolean {
	let floor = Infinity;
	for (let i = from; i < to; i++) {
		const band = stable[i].bandRmsMin;
		if (band == null) return false;
		floor = Math.min(floor, band);
	}
	const post: number[] = [];
	for (let i = to; i < stable.length && stable[i].time - stable[to - 1].time <= ENV_RECOVER_WINDOW; i++) {
		const band = stable[i].bandRmsMin;
		if (band == null) return false;
		post.push(band);
	}
	return post.length >= 3 && median(post) > floor * RE_ARTICULATION_GAP_BLOOM_RISE;
}

/**
 * The envelope tier's second recovery shape: a stop whose re-attack lands
 * SOFTER than the note before it. ENV_RECOVER_RATIO asks the window RMS to
 * return to 0.9 of the pre-dip level, which tells a re-attack from a fade but
 * also assumes the repeat is as loud as the first note. The 2026-10-03
 * "four-to-five" G pair came back at 0.897 and merged.
 *
 * What a fade cannot do is rise and stay. So the dip span [from, to) also
 * recovers when the window RMS climbs RE_ARTICULATION_GAP_BLOOM_RISE× from
 * the span's trough within ENV_RECOVER_WINDOW, and the level over
 * RE_ARTICULATION_GAP_HOLD_FROM–HOLD_TO after the span averages at least
 * RE_ARTICULATION_GAP_HOLD of the pre-dip level `local`. These are the gap
 * tier's bloom and hold measures, applied to a dip that never lost tracking.
 * The hold needs ENV_LOCAL_FRAMES frames to be measured at all, as many as
 * the pre-dip level was taken over.
 *
 * Measured on every unrecovered dip in the corpus with a tail to measure
 * (2026-10-03):
 *
 *   four-to-five tongued G .................. rise 1.41, hold 0.81
 *   down-to-the-third held Db, kick ripple .. rise 1.12, hold 0.20
 *   blues-curl-down decaying F .............. rise 0.98, hold 0.51
 *   blues-curl-up-b decaying Bb ............. rise 0.92, hold 0.40
 *
 * Returns the first frame reaching the re-bloom threshold (the onset
 * anchor), or -1. A later volume peak must not move a soft attack in time.
 */
function reBloomsAndHolds(stable: PitchReading[], from: number, to: number, local: number): number {
	let trough = Infinity;
	for (let k = from; k < to; k++) {
		if (stable[k].rms < trough) trough = stable[k].rms;
	}
	const spanEnd = stable[to - 1].time;
	if (!(trough > 0)) return -1;
	let recovery = -1;
	for (let k = to; k < stable.length && stable[k].time - spanEnd <= ENV_RECOVER_WINDOW; k++) {
		if (stable[k].rms >= trough * RE_ARTICULATION_GAP_BLOOM_RISE) {
			recovery = k;
			break;
		}
	}
	if (recovery === -1) return -1;
	let held = 0;
	let count = 0;
	for (let k = to; k < stable.length; k++) {
		const dt = stable[k].time - spanEnd;
		if (dt <= RE_ARTICULATION_GAP_HOLD_FROM) continue;
		if (dt > RE_ARTICULATION_GAP_HOLD_TO) break;
		held += stable[k].rms;
		count++;
	}
	if (count < ENV_LOCAL_FRAMES) return -1;
	return held / count >= local * RE_ARTICULATION_GAP_HOLD ? recovery : -1;
}

/**
 * The envelope tier's third recovery shape: a tongued repeat that lands softer
 * than the note before it AND is over before a hold can be measured. A swung
 * eighth repeated and then left for the next pitch gives `reBloomsAndHolds`
 * one to six frames in its 100–400 ms hold window, where it needs
 * ENV_LOCAL_FRAMES. Three of the five 2026-11-15 takes are that note: the
 * window RMS came back to 0.90, 0.81 and 0.79 of the pre-dip level, on
 * repeats that had 0.12–0.18 s left once the dip was over.
 *
 * What this shape asks is whether the dip itself was undone, in the measure
 * that found it. The span is frames whose `rmsMin` floor sits under
 * ENV_DIP_RATIO of the trailing window RMS, and a note that is only fading
 * gets there without any dip of its own, because a falling floor runs under a
 * trailing level. So compare the floor with ITSELF: its median over the
 * ENV_LOCAL_FRAMES before the span, its minimum inside, and its median over
 * ENV_RECOVER_WINDOW after. The dip is undone when the floor climbs back at
 * least ENV_FLOOR_UNDONE of the way it fell. The median, because a bounce
 * that fades again must not count; ENV_FLOOR_UNDONE_MIN_FRAMES, as
 * `bandFloorRecovers` asks, because one frame proves nothing.
 *
 * Share of the fall recovered, for every dip that neither other shape
 * recovers, across the 55 ear-training takes × replay / live × trimmed /
 * untrimmed × worklet onsets / none (2026-11-15):
 *
 *   through-the-blue-to-the-root, -3, blue-note-step-up-2 . 0.79, 0.75, 0.66
 *   locrian-descent F3 (uncorroborated, stays unsplit) .... 0.69
 *   through-the-blue G3 release, blue-note-roll-off Db4 ... 0.20, 0.15
 *   the other eight: decays and click ripples ............. below zero
 *
 * Returns the first frame whose floor is back over the halfway mark (the
 * onset anchor), or -1. The corroborators still decide whether it splits.
 */
const ENV_FLOOR_UNDONE = 0.5;
const ENV_FLOOR_UNDONE_MIN_FRAMES = 3;

/** The dip span [from, to) of `stable`, judged by `ENV_FLOOR_UNDONE`. */
function floorDipUndone(stable: PitchReading[], from: number, to: number): number {
	const pre: number[] = [];
	for (let k = Math.max(0, from - ENV_LOCAL_FRAMES); k < from; k++) {
		const f = stable[k].rmsMin;
		if (f != null) pre.push(f);
	}
	if (pre.length < ENV_LOCAL_FRAMES) return -1;
	const preFloor = median(pre);
	let dip = Infinity;
	for (let k = from; k < to; k++) {
		const f = stable[k].rmsMin;
		if (f != null && f < dip) dip = f;
	}
	if (!(dip < preFloor)) return -1;
	const target = dip + (preFloor - dip) * ENV_FLOOR_UNDONE;
	const spanEnd = stable[to - 1].time;
	const post: number[] = [];
	let first = -1;
	for (let k = to; k < stable.length && stable[k].time - spanEnd <= ENV_RECOVER_WINDOW; k++) {
		const f = stable[k].rmsMin;
		if (f == null) return -1;
		post.push(f);
		if (first === -1 && f >= target) first = k;
	}
	if (post.length < ENV_FLOOR_UNDONE_MIN_FRAMES || first === -1) return -1;
	return median(post) >= target ? first : -1;
}

/**
 * Waveform-shape ("reed reset") re-articulation tier — the last resort, for a
 * legato tongue that leaves NO energy evidence whatsoever.
 *
 * Every tier above measures energy: a reading gap, an envelope dip, a
 * high-frequency burst. The 2026-07-30 "Climb to Five" G3 pair defeats all of
 * them because the player never interrupted the airflow. Across the second
 * attack the period-synchronous envelope does not dip at all — it is still
 * RISING (rms ×1.23) — brightness climbs smoothly over 130 ms instead of
 * spiking, and the tracker never drops a frame. What the ear hears is purely
 * timbral: the reed is damped and restarts, so the cycle-to-cycle waveform
 * shape breaks for a few milliseconds and then settles into a new, brighter
 * shape. `shapeBreak` (pitch-frame.ts) is the only reading-level signal that
 * sees it — here 0.981 → 0.957.
 *
 * Four gates make it specific. They are not independent knobs; each rejects a
 * distinct impostor that the others let through:
 *
 *   1. SHAPE_CLEAN_BASELINE — the run's own similarity floor must be high.
 *      This is a precision instrument: on a breathy or noisy tone (the
 *      "upper-neighbor-on-root" sustained C sits at 0.81, "sixth-octave-lift"
 *      at 0.91) its measurement noise is larger than the effect, so it must
 *      not be trusted there at all.
 *   2. SHAPE_MIN_DROP — the dip must stand clear of that floor.
 *   3. SHAPE_MIN_PERIODICITY — and it must NOT go deeper than this. The
 *      inversion is the crux: an impulsive contaminant (a metronome click, a
 *      key click, a thump) ADDS an uncorrelated signal and drives similarity
 *      towards zero, while a legato tongue only reshapes an oscillation that
 *      never stops, so it barely moves. Every false positive in the fixture
 *      corpus is DEEP — Blue Monk's held E at 4.50 s 0.33, the root-frame
 *      click 0.54, "third-fifth-rise" 0.86 — and both true legato tongues are
 *      shallow (0.957, 0.961). Anything that destroys periodicity is either
 *      contamination or a pitch instability, and belongs to another tier.
 *   4. SHAPE_SETTLE_TIME — the tone must have been sounding steadily for this
 *      long, measured from the run start AND from the most recent onset any
 *      other tier emitted. A note's own attack settles over 100–200 ms
 *      (Blue Monk's breathy G blooms until 1.39 s, 170 ms in) and reads as a
 *      shape break; so does the tail of a re-attack another tier already
 *      found ("blues-curl-down" 90 ms after its 0.481 s tongue).
 *
 * Plus energy sustain (SHAPE_MIN_SUSTAIN: a re-attack holds or adds energy —
 * a release does not) and the same scheduled-click suppression the HF tier
 * uses, as defence in depth.
 *
 * Tempo caveat, as for RE_ARTICULATION_READING_GAP: SHAPE_SETTLE_TIME is
 * physical, not beat-relative. It admits the swung-eighth pair this tier was
 * built for (0.34 s at 105 BPM) but not straight sixteenths at fast tempos.
 * That is the intended conservatism for a last-resort tier — a re-articulation
 * that fast will disturb the envelope enough for the tiers above to see it.
 */
const SHAPE_CLEAN_BASELINE = 0.975;
const SHAPE_MIN_DROP = 0.015;
const SHAPE_MIN_PERIODICITY = 0.9;
const SHAPE_SETTLE_TIME = 0.2;
const SHAPE_MIN_SUSTAIN = 1.0;
const SHAPE_EDGE_GUARD = 0.1;
const SHAPE_MIN_TRAILING_FRAMES = 2;

/**
 * Timbre-switch re-articulation tier — the shape tier's spectral twin, for a
 * legato tongue whose reed reset is too gradual for cycle-to-cycle shape.
 *
 * The 2026-10-17 Blue Note Step-Up take tongued a repeated D3 with no reading
 * gap, no tongue noise, a 6-cent sag and a 15% / 20 ms level notch (window
 * RMS never dipped: the note was swelling), and the reset spread over three
 * cycles, so `shapeBreak` stayed at its 0.991 baseline. What the ear hears is
 * a new tone: across the notch the 5th–9th partials came back 6–10 dB stronger
 * and stayed. The take saved one 1.2 s D3, 2 of 3. `measureTimbre`
 * (pitch-frame.ts) gives each reading the window's `brightness` and, where a
 * brightening rides a level dip inside the window, a `brightnessLift`.
 *
 * Brightness wanders on a held tone, swells with loudness and collapses on a
 * release, so the tier asks three things of one lift:
 *   1. TIMBRE_LIFT_MIN — the switch was abrupt: ≥ 4.25 dB across ~40 ms with
 *      the level dipping.
 *   2. TIMBRE_PERSIST_MIN — the new tone lasts: the brightness of the
 *      TIMBRE_PERSIST_FRAMES readings whose windows lie wholly after the lift
 *      is ≥ 3.6 dB over those wholly before it.
 *   3. The note held its energy without swelling: the same readings' RMS
 *      ratio in [SHAPE_MIN_SUSTAIN, TIMBRE_MAX_SWELL]. A tone that gets
 *      louder gets brighter; a re-attack brightens at the same level.
 * plus the shape tier's clean-baseline, settle and trailing-frame gates, and
 * it defers to any onset within SHAPE_SETTLE_TIME either side.
 *
 * Replayed across the fixture corpus (43 takes, both time bases), every lift
 * against the gates it fails:
 *
 *   this tongue ............................ lift 5.44, persist 4.74, ×1.125
 *   Blue Monk held A (0.99 s) .............. lift 3.06  (persist 4.96, ×1.07)
 *   Third Walks' D3 flicker (0.80 s) ....... persist 2.47  (lift 4.22, ×1.13)
 *   Third Walks' D3 swell (0.67 s) ......... ×1.495  (lift 4.46, persist 5.45)
 *   Third Walks' E3 bloom (2.92 s) ......... 0.14 s into its run (lift 4.37)
 *   releases and decays .................... ×0.06–0.64
 * Each threshold sits midway between this tongue and the nearest impostor
 * that only it rejects. Known tongues the other tiers find also lift, and
 * defer: Climb to Five's G3 (8.99) and the 2026-10-10 Blue Note Step-Up C
 * (4.99) both sit inside their own onset's settle window.
 *
 * No click suppression: the band stops two octaves under the ride and hi-hat
 * corners, and no beat-1 kick in the corpus survives the gates (a kick adds
 * low energy, so the tone after it reads quieter, not as loud).
 */
const TIMBRE_LIFT_MIN = 4.25;
const TIMBRE_PERSIST_MIN = 3.6;
const TIMBRE_PERSIST_FRAMES = 2;
const TIMBRE_PERSIST_GUARD = 0.01;
const TIMBRE_MAX_SWELL = 1.3;

/**
 * Damped-reed re-articulation tier — for a tongue that touches the reed
 * without stopping the note.
 *
 * The 2026-12-12 Up to the Seventh take tongued a repeated D4 so that nothing
 * the six tiers above read moved. The fundamental held (it grew about 1 dB),
 * so `rms` and the `rmsMin` floor never dipped, no frame was lost, the pitch
 * did not wobble and `shapeBreak` stayed at its 0.987 baseline. The take
 * saved one 1.16 s D4, 3 of 4. What the tongue did is damp the reed: from
 * 0.84 s the partials from the 4th up fell 10–25 dB, stayed down for a
 * quarter of a second and came back inside 40 ms at 1.09 s. The timbre-switch
 * tier reads the share of the harmonic energy under 2 kHz carried from 600 Hz
 * up, and on a D4 that band cannot see it: the 2nd partial sits under the
 * split and the 3rd ROSE 3 dB as the rest fell, so the largest
 * `brightnessLift` across the repeat was 2.96 dB.
 *
 * `upperRms` (pitch-frame.ts) is the window's 1.5–5 kHz level. The tier reads
 * a V in it on a note whose level holds:
 *   1. UPPER_DIP_DB — the level at the trough sits this far under the
 *      brightest level the note sustained in the UPPER_PRE_WINDOW before it
 *      (a median of UPPER_SMOOTH_FRAMES readings).
 *   2. UPPER_REBOUND_DB — and within UPPER_POST_WINDOW it comes back this
 *      far above the trough and stays (the same median). A tone that
 *      darkens and stays darker is a decay. The return is the FIRST such
 *      level, and rules 3 on are read there: a brighter level later in the
 *      window can belong to another touch.
 *   3. UPPER_MIN_SUSTAIN — the full-band level never falls: the lowest `rms`
 *      from the trough to the end of the return's median and the `rms` at
 *      the return both hold this share of the level at the bright point
 *      before, and the tone does not come back more than TIMBRE_MAX_SWELL
 *      louder. Until 2026-12-16 the lowest level was read only as far as the
 *      return's middle reading, and a release passed for a return: a dropout
 *      click, then the release click half a second later, 0.94 of the level
 *      at the middle reading and 0.72 two readings on. A hairpin
 *      darkens and brightens because the whole note got quieter and louder;
 *      a tongue with a level dip is the envelope tier's, which takes this V
 *      as a corroborator (`dampsReed`, 2026-12-16 root-climb).
 * plus the shape tier's settle gate from the run start, no reading gap from
 * the bright point to the return (the gap tiers own that evidence), and it
 * defers to any onset within SHAPE_SETTLE_TIME either side. The onset is the
 * first reading whose level is half-way back, which is the reading whose
 * window is half new tone — where a pitch change would be stamped.
 *
 * Replayed across both corpora (58 ear-training and lick-practice takes, 14
 * recorder takes, both time bases), the deepest Vs. `back` is each V's full
 * depth to the brightest level after it and the ratios were read there, as
 * the first form of the rule did; the return a touch is now judged at comes
 * no later, and both corpora segment the same under either reading:
 *
 *   on a note that held its level
 *     this tongue ........................... dip 13.5, back 11.6  (×1.16, ×1.08)
 *     Climb to Five's G3 (2026-07-30) ....... dip 5.5, back 6.8    (×0.91, ×1.13)
 *     Blue Note Climb's C4 (2026-08-11) ..... dip 5.4, back 6.2    (×1.03, ×1.27)
 *   on a note whose level fell (dip ≥ 10, back ≥ 9)
 *     four tongues the tiers above find ..... ×0.24–0.46 at the trough
 *     Sonny Stitt's Bb3 release (12.65 s) ... ×0.47, back at ×0.69
 *   Dexter Gordon's Bb3 (4.97 s) ............ dip 7.2, back 7.1    (×0.82)
 * UPPER_DIP_DB and UPPER_REBOUND_DB sit between this tongue and Dexter
 * Gordon's Bb3, the deepest V it must not split, and UPPER_MIN_SUSTAIN
 * between the two groups. Climb to Five's is a legato tongue the shape tier
 * finds. No take in either corpus needs the swell bound; it is there for a
 * note that speaks bright, settles and then crescendos.
 *
 * No click suppression, as for the timbre switch: the band's top is
 * `bandRmsMin`'s low-pass, an octave under the hi-hat's corner, and a click
 * can only add energy for one window, which a 5-reading median outlasts
 * only when it also outweighs the horn's own upper partials.
 *
 * These are frames, 93 ms each, and a V narrower than that reads at a
 * fraction of its depth: 2026-12-18 Step Up Blue's tongue is 11 dB deep for
 * 41 ms in the samples and 5.7 dB here. Where the samples are held,
 * `findUpperNotches` (level-notch.ts) reads the same band in 6 ms steps and
 * finds it; this tier is all the live paths have.
 */
const UPPER_DIP_DB = 10;
const UPPER_REBOUND_DB = 9;
const UPPER_PRE_WINDOW = 0.5;
const UPPER_POST_WINDOW = 0.3;
const UPPER_GUARD = 0.05;
const UPPER_SMOOTH_FRAMES = 5;
const UPPER_TROUGH_FRAMES = 3;
const UPPER_MIN_SUSTAIN = 0.9;

/** Mean RMS over readings[from, to), clamped to bounds; 0 if the range is empty. */
function meanRms(readings: PitchReading[], from: number, to: number): number {
	const lo = Math.max(0, from);
	const hi = Math.min(readings.length, to);
	if (hi <= lo) return 0;
	let sum = 0;
	for (let k = lo; k < hi; k++) sum += readings[k].rms;
	return sum / (hi - lo);
}

/**
 * Whether a WARMUP reading falls strictly inside the open interval (from, to).
 * `readings` must be sorted ascending by time. Used to tell a genuine
 * detector silence across a same-MIDI hole from a warmup-bridged one: a
 * same-MIDI run skips warmup frames, so a stabilizer reset mid-note leaves a
 * phantom "gap" between two stable readings even though warmup frames were
 * emitted throughout. Passing the FULL reading stream (warmup included) lets
 * the short-gap re-articulation pass reject those phantom gaps.
 *
 * Only warmup frames bridge. Until 2026-11-15 nothing else could sit in a
 * run's hole, so the test read "any reading"; a run now continues across a
 * stray-pitch excursion (`findSameMidiRuns`), and those one or two frames are
 * the re-attack speaking, not the note carrying on.
 */
function hasWarmupInOpenInterval(readings: PitchReading[], from: number, to: number): boolean {
	for (const r of readings) {
		if (r.time <= from) continue;
		if (r.time >= to) return false; // sorted ascending — nothing left in range
		if (r.warmup) return true;
	}
	return false;
}

/**
 * A tongue read from the samples (`isTonguedNotch`, level-notch.ts) and an
 * onset the frames already hold are the same tongue when the onset falls
 * from NOTCH_SAME_TONGUE_BEFORE ahead of the middle of the notch to
 * NOTCH_SAME_TONGUE_AFTER past it, inside the notch's own stretch. The
 * frames report a tongue where the tone comes BACK, and after a long stop
 * that is well past the notch: 2026-08-11 Blue Note Climb's C is down at
 * 1.65 s and tracked again at 1.79 s. Then the notch adds no
 * boundary of its own. If the onset is a frame tier's it stands as it is; if
 * it is a baseline onset the notch vouches for it as an attack, as
 * `hasBandStopAtOnset` does, so a click's onset on the same instant is not
 * merged away. With no onset there, the notch is the boundary.
 *
 * Two tongues can fall inside one such window, so a baseline onset goes to the
 * nearest notch and to that one only, and a boundary one notch made never
 * answers for another. Two dips within RE_ARTICULATION_MIN_INTERVAL are one
 * tongue, as in every frame tier.
 */
const NOTCH_SAME_TONGUE_BEFORE = 0.1;
const NOTCH_SAME_TONGUE_AFTER = 0.2;
/**
 * An upper-band notch (`findUpperNotches`) within this of a tongue another
 * notch already made is that tongue: the two bands bottom out up to 63 ms
 * apart on one tongue (2026-06-24 Blues Curl Up), and the high partials
 * ripple once more as the note settles (0.14 s after 2026-12-18 Step Up
 * Blue's tongue).
 */
const NOTCH_UPPER_SAME_TONGUE = 0.15;

/**
 * Detect re-articulations (tongued repeats of the same pitch) within same-MIDI
 * runs of the pitch readings, through seven evidence tiers.
 *
 * Returns extra onset times (relative to recording start) that the worklet
 * missed. These are meant to be merged into the baseline onset list AND
 * threaded through as attack evidence so `mergeSamePitchWithoutAttack`
 * doesn't collapse the new boundaries.
 *
 * The scan operates on contiguous same-MIDI runs in the readings (not on
 * segments defined by the baseline onset list) because a re-articulation
 * can straddle a baseline boundary: `extractOnsetsFromReadings` may have
 * already emitted an onset at the clarity-dropout gap in the middle of
 * the run, but the segmenter's `mergeSamePitchWithoutAttack` then
 * collapses it back together. Looking at the readings directly catches
 * both the "no baseline boundary" case (Blues Curl Down) and the
 * "baseline boundary present but merged away" case (Blues Curl Up).
 *
 * Tiers, in the order `findReArticulationsInSegment` runs them on each run
 * (gates documented at each tier's constants):
 *   1. Reading gap. A hole ≥ RE_ARTICULATION_READING_GAP fires when energy is
 *      sustained across it (RE_ARTICULATION_GAP_SUSTAIN), or steps up
 *      (RE_ARTICULATION_GAP_CLICK_RISE) when a scheduled click lands inside it.
 *      A shorter hole (≥ READING_GAP_SPLIT_THRESHOLD) must be a TRUE detector
 *      silence — no warmup frames bridging it — and pass one of four paths:
 *      step-up (RE_ARTICULATION_GAP_ATTACK_RISE), slow bloom
 *      (RE_ARTICULATION_GAP_BLOOM_*), broken entry
 *      (RE_ARTICULATION_BROKEN_ENTRY_SHAPE), or stop-and-hold
 *      (RE_ARTICULATION_GAP_BAND_STOP).
 *   2. HF spike. An `hfRms` burst with a fundamental perturbation and held
 *      energy, or with the feather-tongue shape band; inside a click's window
 *      it is suppressed unless `bandFloorDips` or `feathersTongueShape` rescues it.
 *   3. Envelope dip. An `rmsMin` floor dip that recovers (three shapes:
 *      ENV_RECOVER_RATIO, `reBloomsAndHolds`, `floorDipUndone`), corroborated
 *      by tongue noise, a pitch wobble or a reed reset; dips at a reading gap
 *      are left to tier 1.
 *   4. Clarity dip-and-recover. A clarity drop paired with an RMS dip and
 *      recovery, anchored where the RMS climbs back. Across a reading gap it
 *      also needs the `rmsMin` floor to collapse (RE_ARTICULATION_GAP_SPAN_FLOOR),
 *      and it defers to a hole an earlier onset already marks — one hole, one onset.
 *   5. Waveform shape. A shallow `shapeBreak` dip on a clean, settled tone with
 *      held energy (SHAPE_*); its settle gate sees every earlier onset.
 *   6. Timbre switch. A `brightnessLift` whose brighter tone lasts on a note
 *      that held its energy without swelling (TIMBRE_*), on the shape tier's
 *      clean, settled runs; it defers to every onset found above.
 *   7. Damped reed. The 1.5–5 kHz level (`upperRms`) falls from the note's own
 *      bright level and comes back while the full-band level never dips
 *      (UPPER_*); last, so it defers to every onset found above.
 * Each run's onsets from all tiers are merged, sorted and deduped within
 * RE_ARTICULATION_MIN_INTERVAL; runs are concatenated in time order.
 *
 * Those seven read the detector's frames, and where the frames fall against
 * the playing changes what several of them find (pitch-replay-frame-phase
 * .test.ts). On a path that holds the samples the caller also passes
 * `notches`, read from the samples with no frame grid (level-notch.ts): a
 * tongued notch no tier marked becomes an onset, or vouches for a baseline
 * onset on the same tongue (NOTCH_SAME_TONGUE_*). It adds; it removes nothing
 * a tier found. Since 2026-12-18 the notches are of two bands: the horn
 * band's level, and the band above 1.5 kHz, where a tongue that only rests
 * on the reed shows (the seventh tier's shape, which 93 ms frames smear).
 * `bleedOnsets` (scheduled click times) feed tier 1's click rule and the click
 * suppression in tiers 2 and 5 — dropping them at a call site restores phantoms.
 */
export function findReArticulations(
	rawReadings: PitchReading[],
	baseOnsets: number[],
	bleedOnsets?: number[],
	onReedReset?: (time: number) => void,
	notches?: StretchNotch[]
): number[] {
	if (rawReadings.length === 0) return [];

	// Fold 3rd-harmonic lock RUNS a twelfth down before anything reads MIDI
	// here (`foldTwelfthUpLockRuns`, the live onset extractor's fold). The
	// tiers scan contiguous same-MIDI runs, so a lock inside a held note
	// chops it into fragments and a tongue whose dip straddles a lock edge
	// is never seen whole: the 2026-10-24 Up to the Seventh D3 pair read A4
	// on 46 of 63 frames (runs of 6, 18, 4 and 16), and its envelope floor
	// fell 0.195 → 0.113 with tongue noise doubled across a run boundary —
	// the segmenter's own sub-segment fold then reunited the pieces into
	// ONE 1.22 s note, after the tiers had run. Only `midi`/`midiFloat`
	// move; every energy, shape and timbre field the tiers measure is
	// untouched, and an unflagged leap keeps its own runs. The corpus
	// segments byte-identically with the fold in place. The octave fold
	// joined it on 2026-11-02 (`foldOctaveUpLockRuns`): the Root–Flat Third
	// Ab3's locked attack and decay would otherwise bound the run the tiers
	// scan to its sustain.
	const readings = foldHarmonicLockRuns(rawReadings);

	const sortedBleed =
		bleedOnsets && bleedOnsets.length > 0 ? [...bleedOnsets].sort((a, b) => a - b) : [];

	const sortedBase = [...baseOnsets].sort((a, b) => a - b);

	const onsets: number[] = [];
	const runs = findSameMidiRuns(readings);
	const bandStops = sortedBase.filter((onset) => hasBandStopAtOnset(readings, onset));
	for (const run of runs) {
		// Pass the FULL reading stream so the gap pass can distinguish a true
		// detector silence from a warmup-bridged hole (findSameMidiRuns drops
		// warmup frames, which can manufacture a phantom gap inside a run).
		// `sortedBase` lets the shape pass treat an attack the baseline already
		// found inside this run as the start of a settle window.
		onsets.push(
			...findReArticulationsInSegment(
				run.readings,
				run.start,
				run.end,
				readings,
				sortedBleed,
				sortedBase,
				onReedReset
			)
		);
	}

	// Sample-level notches — see the NOTCH_SAME_TONGUE_* block comment. After
	// every frame tier, so a tongue a tier already marked keeps the tier's time.
	if (notches) {
		/** Whether a boundary at `t` was made by the tongue this notch shows. */
		const sameTongue = (notch: StretchNotch, t: number): boolean =>
			t >= notch.time - NOTCH_SAME_TONGUE_BEFORE &&
			t <= Math.min(notch.time + NOTCH_SAME_TONGUE_AFTER, notch.stretchEnd);
		const tongues: StretchNotch[] = [];
		// Level notches first: where both bands show one tongue, the level's
		// notch is the boundary, as it was before the upper band was read.
		for (const notch of [...notches].sort((a, b) => Number(a.upper ?? false) - Number(b.upper ?? false))) {
			if (!isTonguedNotch(notch) || onsets.some((t) => sameTongue(notch, t))) continue;
			if (tongues.some((o) => Math.abs(o.time - notch.time) <=
				(notch.upper ? NOTCH_UPPER_SAME_TONGUE : RE_ARTICULATION_MIN_INTERVAL))) continue;
			tongues.push(notch);
		}
		// A baseline onset answers for one tongue, one the band floor vouches for
		// included: it is returned whatever the notches say, and it must not
		// also hide a second tongue beside it. Those are served first, so an
		// onset nothing vouches for cannot take their notch.
		const vouched = new Map<StretchNotch, number>();
		for (const t of new Set([...bandStops, ...sortedBase])) {
			const [nearest] = tongues
				.filter((n) => sameTongue(n, t))
				.sort((a, b) => Math.abs(a.time - t) - Math.abs(b.time - t));
			if (nearest && !vouched.has(nearest)) vouched.set(nearest, t);
		}
		onsets.push(...tongues.map((n) => vouched.get(n) ?? n.time).filter((t) => !bandStops.includes(t)));
	}
	onsets.push(...bandStops);

	// Articulation onsets that coincide with an existing baseline onset (within
	// ATTACK_DEDUP_WINDOW) don't create a new boundary, but we keep them in the
	// output because the caller uses the list as attack evidence so the merge
	// pass keeps the split — duplicates are harmless once sorted.
	return onsets.sort((a, b) => a - b);
}

/**
 * A baseline onset can coincide with a metronome click AND a real tongue.
 * Climb Through the Blue (2026-10-10) loses its C repeat because the click
 * rule erases the worklet boundary while an octave glitch and warmup split
 * the same-MIDI run. Its instrument-band floor falls by over half and then
 * recovers. Measure that evidence across octaves and warmup frames, which
 * still contain valid energy measurements; require the same pitch class
 * throughout, so a neighbouring note's attack cannot vouch for this one.
 * This only corroborates an existing boundary; it invents no new times.
 */
function hasBandStopAtOnset(readings: PitchReading[], onset: number): boolean {
	const pre = readings.filter((r) => r.time >= onset - 0.25 && r.time < onset - 0.15);
	const stop = readings.filter((r) => r.time >= onset - 0.15 && r.time < onset);
	const post = readings.filter((r) => r.time >= onset && r.time < onset + ENV_RECOVER_WINDOW);
	if (pre.length < 3 || stop.length < 2 || post.length < 3) return false;
	const pc = pre[0].midi % 12;
	if ([...pre, ...stop, ...post].some((r) => r.midi % 12 !== pc || r.bandRmsMin == null)) return false;
	const baseline = median(pre.map((r) => r.bandRmsMin!));
	const floor = Math.min(...stop.map((r) => r.bandRmsMin!));
	const recovered = median(post.map((r) => r.bandRmsMin!));
	return (
		baseline >= BAND_FLOOR_STOP_MIN_SUSTAIN &&
		stop.filter((r) => r.bandRmsMin! < baseline * 0.5).length >= 2 &&
		recovered >= baseline * RE_ARTICULATION_GAP_HOLD &&
		recovered >= floor * 2
	);
}

export interface SameMidiRun {
	start: number;
	end: number;
	readings: PitchReading[];
}

/**
 * Group readings into contiguous same-MIDI runs (skipping warmup frames).
 * Two adjacent readings on the same MIDI are part of the same run; a
 * MIDI change starts a new run. Runs shorter than 4 frames are dropped
 * because a re-articulation needs at least a baseline-dip-recovery
 * spread of frames to be detectable.
 *
 * A MIDI change needs PITCH_CHANGE_MIN_HOLD frames, as it does in the
 * segmenter's own `splitByPitchChange`: an excursion shorter than that which
 * returns to the run's MIDI is left out of the run and does not end it. The
 * 2026-11-15 "blue-note-step-up" F4 pair is the reference. The re-attack
 * spoke for one frame each on G4 and E4 (clarity 0.81, after two unconfident
 * frames), which ended the run at the bottom of the tongue's dip and began a
 * new one after it. The floor fell to 0.17 of the note in the first
 * run and the level came back to 0.98 in the second, so no tier saw a dip
 * that recovered, and the segmenter, to which a two-frame excursion was
 * never a note, kept one 0.67 s F. The hole the excursion leaves is the gap
 * tiers' to judge, and there the step-up is 1.9×.
 *
 * Warmup frames count towards the excursion's length although they are never
 * part of a run. A breathy note can be all warmup but one frame (2026-10-28
 * "little-cry": an F3 of one confident and five warmup frames between two
 * Eb3s), and joining the Ebs across it put a re-articulation onset on the
 * second Eb that cut the F's warmup window in two.
 *
 * The excursion is measured from its FIRST frame. A note whose warmup frames
 * lead holds a different MIDI for every one of them, and judged again from
 * its last two frames it would read as a two-frame stray (CodeRabbit on #306:
 * five warmup frames and one confident one joined the runs either side).
 * Exported for tests.
 */
export function findSameMidiRuns(readings: PitchReading[]): SameMidiRun[] {
	const runs: SameMidiRun[] = [];
	let curMidi: number | null = null;
	let curStart = 0;
	let curReadings: PitchReading[] = [];

	const flush = () => {
		if (curReadings.length >= 4) {
			runs.push({
				start: curStart,
				end: curReadings[curReadings.length - 1].time + 0.001,
				readings: curReadings
			});
		}
	};

	for (let i = 0; i < readings.length; i++) {
		const r = readings[i];
		// Only the excursion's first frame decides; a later frame of the same
		// excursion would see only what remains of it.
		if (curMidi !== null && r.midi !== curMidi && readings[i - 1]?.midi === curMidi) {
			let k = i;
			while (k < readings.length && k - i < PITCH_CHANGE_MIN_HOLD && readings[k].midi !== curMidi) k++;
			if (k < readings.length && k - i < PITCH_CHANGE_MIN_HOLD && readings[k].midi === curMidi) {
				i = k - 1;
				continue;
			}
		}
		if (r.warmup) continue;
		if (curMidi === null || r.midi !== curMidi) {
			flush();
			curMidi = r.midi;
			curStart = r.time;
			curReadings = [r];
		} else {
			curReadings.push(r);
		}
	}
	flush();
	return runs;
}

/** Two runs this far apart at most are one stretch of a pitch. */
const STRETCH_MAX_GAP = 0.5;

/**
 * The stretches of one pitch in a reading stream, for the sample-level notch
 * scan (level-notch.ts): neighbouring same-MIDI runs, lock runs folded as
 * the re-articulation tiers see them, joined across a hole of up to
 * STRETCH_MAX_GAP. A tongue's own hole is inside its stretch that way, and
 * where a run happens to end at one frame phase and not at another changes
 * only the stretch's far ends, which the scan does not judge.
 *
 * Runs an octave or two apart join as well, at the lower pitch: a few frames
 * on another partial at a tongue are the same note (2026-11-25 Climb to
 * Five reads the first of its two Cs an octave low at one phase of five),
 * and two whole cycles of the lower note are whole cycles of the upper.
 *
 * `windowCentre` is what to add to a reading's time to reach the centre of
 * its analysis window on the samples' clock: half a window when frames are
 * stamped at their start, minus half when at their end.
 */
export function samePitchStretches(rawReadings: PitchReading[], windowCentre: number): PitchStretch[] {
	// A run has no gap rule of its own: cut each at a hole too long to be a tongue.
	const pieces: PitchReading[][] = [];
	for (const run of findSameMidiRuns(foldHarmonicLockRuns(rawReadings))) {
		let from = 0;
		for (let i = 1; i <= run.readings.length; i++) {
			if (i === run.readings.length || run.readings[i].time - run.readings[i - 1].time > STRETCH_MAX_GAP) {
				pieces.push(run.readings.slice(from, i));
				from = i;
			}
		}
	}
	const groups: { midi: number; start: number; end: number; readings: PitchReading[] }[] = [];
	for (const piece of pieces) {
		const midi = piece[0].midi;
		const start = piece[0].time + windowCentre;
		const end = piece[piece.length - 1].time + windowCentre;
		const last = groups[groups.length - 1];
		const interval = last ? Math.abs(last.midi - midi) : -1;
		if (last && (interval === 0 || interval === 12 || interval === 24) && start - last.end <= STRETCH_MAX_GAP) {
			last.end = end;
			if (midi < last.midi) {
				last.midi = midi;
				last.readings = [...piece];
			} else if (midi === last.midi) {
				last.readings.push(...piece);
			}
		} else {
			groups.push({ midi, start, end, readings: [...piece] });
		}
	}
	return groups.map((group) => {
		const pitches = group.readings.map((r) => r.midiFloat).sort((a, b) => a - b);
		return {
			start: group.start,
			end: group.end,
			frequency: 440 * 2 ** ((pitches[pitches.length >> 1] - 69) / 12)
		};
	});
}

/**
 * Does the INSTRUMENT-band envelope floor dip across `stable[from..to)`?
 *
 * This is the one question a scheduled click cannot answer for itself. A click
 * only ever ADDS energy, so it can raise the floor or leave it flat — it can
 * never pull it down. In the full band it can also FILL a dip in, which is how
 * a genuine tongue stop that lands on the beat disappears; `bandRmsMin`
 * (250–5000 Hz, see pitch-frame.ts) removes that masking because nothing the
 * metronome emits lives in that band.
 *
 * Measured across the corpus, floor against its own trailing median:
 *
 *   2026-07-25 root-frame, ride on a genuinely held G ......... 0.98  (flat)
 *   2026-08-01 down-to-the-third, Eb tongued on a ride ........ 0.82  (dip)
 *   2026-07-25 blue-note-step-up, soft tongue on a ride ....... 0.47
 *   2026-05-20 / 05-22 blues-curl-up, tongue .................. 0.42 / 0.45
 *
 * The gate sits at 0.90 — clear of the flat control, clear of every tongue.
 *
 * Scope note: this only ever runs on HF-tier spikes inside a click window, and
 * those are always CYMBAL clicks. The downbeat kick sweeps ~2 kHz → 33 Hz and
 * so does contaminate the instrument band, which would make this measurement
 * untrustworthy — but a kick cannot reach the HF tier in the first place:
 * measured against each run's own hfRms median, the corpus's kicks come in at
 * 0.95×–1.56×, nowhere near the 3× the tier requires. Rides, whose 8 kHz
 * noise burst is exactly what that tier keys on, are 25 dB down in this band.
 *
 * Returns false when the readings carry no `bandRmsMin` (pre-2026-08-01
 * diagnostic JSON), which preserves the unconditional suppression those
 * payloads were measured under.
 */
function bandFloorDips(stable: PitchReading[], from: number, to: number): boolean {
	const preStart = Math.max(0, from - BAND_FLOOR_CONTEXT_FRAMES);
	const pre: number[] = [];
	for (let i = preStart; i < from; i++) {
		const v = stable[i].bandRmsMin;
		if (v != null) pre.push(v);
	}
	if (pre.length === 0) return false;

	let spanFloor = Infinity;
	for (let i = from; i < to; i++) {
		const v = stable[i].bandRmsMin;
		if (v != null && v < spanFloor) spanFloor = v;
	}
	if (spanFloor === Infinity) return false;

	const baseline = median(pre);
	if (baseline > 0 && spanFloor < baseline * BAND_FLOOR_DIP_RATIO) return true;

	// Second shape: the stop PRECEDED the spike (see BAND_FLOOR_STOP_RATIO).
	// The dip lives in the pre-span frames, measured against the sustain
	// level before THEM; the span floor must climb back over the collapse,
	// which a decaying note under a click never does.
	const earlyStart = Math.max(0, preStart - BAND_FLOOR_CONTEXT_FRAMES);
	const early: number[] = [];
	for (let i = earlyStart; i < preStart; i++) {
		const v = stable[i].bandRmsMin;
		if (v != null) early.push(v);
	}
	if (early.length === 0) return false;

	const stopFloor = Math.min(...pre);
	const sustain = median(early);
	// The sustain-relative recovery gate also keeps the collapse-relative one
	// meaningful when the collapse bottomed out at or near zero — a ratio
	// against zero proves nothing on its own.
	return (
		sustain >= BAND_FLOOR_STOP_MIN_SUSTAIN &&
		stopFloor < sustain * BAND_FLOOR_STOP_RATIO &&
		spanFloor >= stopFloor * BAND_FLOOR_STOP_RECOVER &&
		spanFloor >= sustain * BAND_FLOOR_STOP_RECOVER_TO_SUSTAIN
	);
}

/**
 * Whether the instrument-band floor was already falling on the way INTO the
 * hole that ends at `stable[g]`: the lowest floor of the last
 * RE_ARTICULATION_GAP_RMS_FRAMES readings before the hole against the median
 * of the BAND_FLOOR_CONTEXT_FRAMES before those.
 *
 * A click in the hole can explain lost tracking, but it only ever adds
 * energy: it cannot pull the floor down, least of all in readings before it
 * sounded. So a floor that fell ≤ RE_ARTICULATION_GAP_BAND_STOP on entry is
 * the horn stopping, and the bare-gap tier may then accept plain sustain
 * across the hole instead of demanding a step-up. Measured on every ≥ 150 ms
 * hole with a click inside (2026-10-03, production grids):
 *
 *   2026-08-10 pent run, click on a held G ....... 1.03  (flat)
 *   2026-08-11 blue-note-climb, tongued on beat .. 0.59
 *   2026-09-16 sharp-9, D stopping into a ghost .. 0.28  (0.81× across: fails sustain)
 *
 * False when the readings carry no `bandRmsMin`, when fewer than
 * RE_ARTICULATION_GAP_RMS_FRAMES readings precede the entry (no level to
 * measure against), or when that level is under BAND_FLOOR_STOP_MIN_SUSTAIN.
 */
function bandFloorFellIntoHole(stable: PitchReading[], g: number): boolean {
	const entryStart = Math.max(0, g - RE_ARTICULATION_GAP_RMS_FRAMES);
	const baseStart = Math.max(0, entryStart - BAND_FLOOR_CONTEXT_FRAMES);
	if (g - entryStart < RE_ARTICULATION_GAP_RMS_FRAMES) return false;
	if (entryStart - baseStart < RE_ARTICULATION_GAP_RMS_FRAMES) return false;
	const before: number[] = [];
	for (let k = baseStart; k < entryStart; k++) {
		const v = stable[k].bandRmsMin;
		if (v == null) return false;
		before.push(v);
	}
	let entryFloor = Infinity;
	for (let k = entryStart; k < g; k++) {
		const v = stable[k].bandRmsMin;
		if (v == null) return false;
		if (v < entryFloor) entryFloor = v;
	}
	const sustain = median(before);
	return sustain >= BAND_FLOOR_STOP_MIN_SUSTAIN && entryFloor <= sustain * RE_ARTICULATION_GAP_BAND_STOP;
}

/**
 * Whether the instrument-band floor collapsed before or across the hole
 * ending at `stable[g]` and the note then held its level — see
 * RE_ARTICULATION_GAP_BAND_STOP. `preRms` is the pre-hole level the hold is
 * measured against.
 */
function bandFloorStopsAndHolds(stable: PitchReading[], g: number, preRms: number): boolean {
	const pre = stable.slice(Math.max(0, g - RE_ARTICULATION_GAP_RMS_FRAMES), g);
	const post = stable.slice(g, g + RE_ARTICULATION_GAP_RMS_FRAMES);
	if (pre.length === 0 || post.length === 0 || preRms <= 0) return false;
	if (pre.some((r) => r.bandRmsMin == null) || post.some((r) => r.bandRmsMin == null)) return false;
	const preBand = pre.reduce((sum, r) => sum + (r.bandRmsMin as number), 0) / pre.length;
	const postBand = post.reduce((sum, r) => sum + (r.bandRmsMin as number), 0) / post.length;
	if (preBand < BAND_FLOOR_STOP_MIN_SUSTAIN) return false;
	// A tongue can stop the horn BEFORE tracking disappears. Blue Note Drop
	// (2026-11-10) falls to 0.208× its earlier band floor, then recovers across
	// the 100 ms hole (1.036×), so an across-hole-only comparison misses it.
	// Reuse the bare-gap entry evidence and retain this tier's true-silence
	// and hold gates (this take holds at 1.213×). No thresholds change. Across
	// 50 recordings × 8 replay variants plus 45 saved exports, only this take
	// changes; held-note clicks, fading tails and warmup bridges stay rejected.
	if (
		postBand > preBand * RE_ARTICULATION_GAP_BAND_STOP &&
		!bandFloorFellIntoHole(stable, g)
	) return false;
	const resumed = stable[g].time;
	let held = 0;
	let count = 0;
	for (let k = g + 1; k < stable.length; k++) {
		const dt = stable[k].time - resumed;
		if (dt <= RE_ARTICULATION_GAP_HOLD_FROM) continue;
		if (dt > RE_ARTICULATION_GAP_HOLD_TO) break;
		held += stable[k].rms;
		count++;
	}
	if (count === 0) return false;
	return held / count >= preRms * RE_ARTICULATION_GAP_HOLD;
}

/**
 * Scan one same-MIDI run for re-articulations the worklet missed and return
 * their onset times, in ascending order and deduped within
 * RE_ARTICULATION_MIN_INTERVAL. The tiers run in evidence order — reading
 * gap, HF transient, envelope dip, clarity dip-and-recover, waveform shape,
 * timbre switch —
 * each with the gates documented at its constants; `allReadings` (the full
 * stream, warmup included) lets the gap tiers tell a true detector silence
 * from a warmup-bridged hole, `sortedBleed` carries the scheduled click
 * times, and `sortedBaseOnsets` lets the shape tier treat an attack the
 * baseline already found as the start of a settle window.
 */
function findReArticulationsInSegment(
	readings: PitchReading[],
	segStart: number,
	segEnd: number,
	allReadings: PitchReading[],
	sortedBleed: number[] = [],
	sortedBaseOnsets: number[] = [],
	onReedReset?: (time: number) => void
): number[] {
	// Restrict to the segment's stable-MIDI run. Skip warmup frames and a
	// short post-onset guard so the segment-start attack transient isn't
	// mistaken for a re-articulation.
	const inSegment = readings.filter(
		(r) =>
			!r.warmup &&
			r.time >= segStart + RE_ARTICULATION_ONSET_GUARD &&
			r.time < segEnd
	);
	if (inSegment.length < RE_ARTICULATION_PRE_CONTEXT_FRAMES + 4) return [];

	// Determine the segment's primary MIDI by clarity-weighted vote, then
	// keep only readings on that MIDI so legato pitch transitions and brief
	// octave glitches don't seed a dip.
	const midiWeights = new Map<number, number>();
	for (const r of inSegment) {
		midiWeights.set(r.midi, (midiWeights.get(r.midi) ?? 0) + readingWeight(r));
	}
	let primaryMidi = inSegment[0].midi;
	let bestWeight = -Infinity;
	for (const [midi, w] of midiWeights) {
		if (w > bestWeight) {
			bestWeight = w;
			primaryMidi = midi;
		}
	}
	const stable = inSegment.filter((r) => r.midi === primaryMidi);
	if (stable.length < RE_ARTICULATION_PRE_CONTEXT_FRAMES + 4) return [];

	const onsets: number[] = [];

	// Gap pass: a same-MIDI reading-time gap is itself evidence of an
	// articulation. On a sustained reed note the pitch detector practically
	// never loses tracking for >75 ms except at a tongue stop, so the gap
	// stands in for the RMS dip the dip-and-rise scan below can't see (the
	// readings stop being emitted before RMS bottoms out, then resume already
	// recovered). A bare gap ≥ RE_ARTICULATION_READING_GAP fires when energy
	// is sustained across the hole (a fresh attack — see
	// RE_ARTICULATION_GAP_SUSTAIN); a shorter gap (≥
	// READING_GAP_SPLIT_THRESHOLD, where the segmenter already splits) fires
	// only when the RMS clearly steps up across it, which marks a re-attack
	// and rules out a mid-sustain dropout. Anchor at the resumption of the
	// gap, minus the attack-latency adjustment used elsewhere.
	for (let g = 1; g < stable.length; g++) {
		const gap = stable[g].time - stable[g - 1].time;
		if (gap < READING_GAP_SPLIT_THRESHOLD) continue;
		if (gap >= RE_ARTICULATION_READING_GAP) {
			// Bare-gap tier: a ≥ 150 ms hole is a tongue stop ONLY when the
			// energy on the far side is consistent with a fresh attack. A
			// metronome click on a decaying note wipes tracking just as long,
			// but the note keeps fading — see RE_ARTICULATION_GAP_SUSTAIN.
			const preRms = meanRms(stable, g - RE_ARTICULATION_GAP_RMS_FRAMES, g);
			const postRms = meanRms(stable, g, g + RE_ARTICULATION_GAP_RMS_FRAMES);
			// When a click lands in the hole ITSELF the ratio can't settle it,
			// so demand a real step-up — see RE_ARTICULATION_GAP_CLICK_RISE —
			// unless the horn was already stopping before the click sounded
			// (`bandFloorFellIntoHole`), which a click cannot fake.
			const energyFloor =
				hasBleedInsideGap(sortedBleed, stable[g - 1].time, stable[g].time) &&
				!bandFloorFellIntoHole(stable, g)
					? RE_ARTICULATION_GAP_CLICK_RISE
					: RE_ARTICULATION_GAP_SUSTAIN;
			if (preRms <= 0 || postRms < preRms * energyFloor) {
				continue;
			}
		} else {
			// A genuine soft-tongue re-attack the worklet missed produces a
			// true detector silence — no frames of any kind across the hole.
			// If warmup frames bridge it, the gap is a stabilizer-reset
			// artifact (findSameMidiRuns skipped them, manufacturing a phantom
			// gap), not a missed attack, so the corroborated step-up tier must
			// not fire. (The ≥ 150 ms bare-gap tier above skips this silence
			// check: a long enough hole is meaningful even when the stabilizer
			// re-warms as the new note blooms — it requires energy sustain
			// across the hole instead.)
			if (hasWarmupInOpenInterval(allReadings, stable[g - 1].time, stable[g].time)) {
				continue;
			}
			const preRms = meanRms(stable, g - RE_ARTICULATION_GAP_RMS_FRAMES, g);
			const postRms = meanRms(stable, g, g + RE_ARTICULATION_GAP_RMS_FRAMES);
			if (preRms <= 0) continue;
			const stepsUp = postRms >= preRms * RE_ARTICULATION_GAP_ATTACK_RISE;
			// Slow-bloom path: the attack transient fell inside the hole, so the
			// step-up window lands on a note still climbing. See the
			// RE_ARTICULATION_GAP_BLOOM_* block comment.
			let blooms = false;
			if (!stepsUp) {
				const resumeRms = stable[g].rms;
				let bloomMax = resumeRms;
				for (
					let k = g + 1;
					k < stable.length &&
					stable[k].time - stable[g].time <= RE_ARTICULATION_GAP_BLOOM_WINDOW;
					k++
				) {
					if (stable[k].rms > bloomMax) bloomMax = stable[k].rms;
				}
				blooms =
					resumeRms > 0 &&
					resumeRms <= preRms * RE_ARTICULATION_GAP_BLOOM_TROUGH &&
					bloomMax >= resumeRms * RE_ARTICULATION_GAP_BLOOM_RISE &&
					bloomMax >= preRms * RE_ARTICULATION_GAP_BLOOM_EXCEED;
			}
			// Broken-entry path: the reed was audibly damped on the way INTO the
			// hole — see the RE_ARTICULATION_BROKEN_ENTRY_SHAPE block comment.
			let brokenEntry = false;
			if (!stepsUp && !blooms && g >= 2) {
				const s1 = stable[g - 1].shapeBreak;
				const s2 = stable[g - 2].shapeBreak;
				brokenEntry =
					s1 != null &&
					s2 != null &&
					s1 <= RE_ARTICULATION_BROKEN_ENTRY_SHAPE &&
					s2 <= RE_ARTICULATION_BROKEN_ENTRY_SHAPE &&
					postRms >= preRms * RE_ARTICULATION_GAP_SUSTAIN;
				brokenEntry ||= hasQuietBrokenEntry(stable, g) &&
					postRms >= preRms * RE_ARTICULATION_GAP_SUSTAIN;
			}
			// Stop-and-hold path: the horn audibly stopped across the hole and
			// then held its level — see the RE_ARTICULATION_GAP_BAND_STOP block
			// comment.
			const stopsAndHolds =
				!stepsUp && !blooms && !brokenEntry && bandFloorStopsAndHolds(stable, g, preRms);
			if (!stepsUp && !blooms && !brokenEntry && !stopsAndHolds) continue;
		}
		const onsetTime = stable[g].time - RE_ARTICULATION_ATTACK_LATENCY;
		if (onsetTime > segStart + RE_ARTICULATION_ONSET_GUARD) {
			onsets.push(onsetTime);
		}
	}

	// HF-transient pass: catch the softest legato-tongue re-attacks that leave
	// no gap and no envelope dip but spike hfRms (broadband tongue noise) while
	// perturbing the fundamental. See HF_RE_ARTICULATION_SPIKE_RATIO. Gated on
	// hfRms being present so readings restored from pre-2026-06-25 diagnostic
	// JSON (no hfRms field) simply skip this pass.
	if (stable.some((r) => r.hfRms != null)) {
		const baseHf = median(stable.map((r) => r.hfRms ?? 0));
		if (baseHf > 0) {
			let k = 0;
			while (k < stable.length) {
				if ((stable[k].hfRms ?? 0) < baseHf * HF_RE_ARTICULATION_SPIKE_RATIO) {
					k++;
					continue;
				}
				// Span the contiguous spike and track its hfRms peak.
				let peak = k;
				let j = k;
				while (j < stable.length && (stable[j].hfRms ?? 0) >= baseHf * HF_RE_ARTICULATION_SPIKE_RATIO) {
					if ((stable[j].hfRms ?? 0) > (stable[peak].hfRms ?? 0)) peak = j;
					j++;
				}
				// A scheduled click's broadband burst clears every gate below —
				// hfRms spike, fundamental perturbation (the burst corrupts the
				// McLeod estimate by the same ~0.1 st a reed reset does), and
				// energy sustain — so the schedule is the only usable
				// discriminator. Discard spikes inside a click's contamination
				// window (see HF_BLEED_SUPPRESS_*). The 2026-07-25 "root-frame"
				// diagnostic is the reference: the click at 2.74 s on the held G
				// split it in two and dropped a clean take to "try-again".
				// Two rescues, for two tongue shapes a click cannot fake: a
				// band-floor dip (the stop silenced the horn — bandFloorDips)
				// and a shallow-banded shape break (the feather tongue that
				// never stops the air — feathersTongueShape).
				const shapeTongue = feathersTongueShape(stable, k, j);
				if (
					sortedBleed.length > 0 &&
					sortedBleed.some(
						(b) =>
							stable[k].time <= b + HF_BLEED_SUPPRESS_AFTER &&
							stable[j - 1].time >= b - HF_BLEED_SUPPRESS_BEFORE
					) &&
					!bandFloorDips(stable, k, j) &&
					!shapeTongue
				) {
					k = j;
					continue;
				}
				// Measure the fundamental perturbation against a LOCAL baseline —
				// the non-spike frames immediately bracketing the spike — not the
				// whole-run median. A vibrato swing or an expressive bend moves the
				// run median far from the local pitch, so a key click landing on the
				// bent portion would clear the gate against the run median even
				// though the fundamental is locally steady. The local baseline
				// tracks the bend, so only a genuine reed reset (which dips the
				// pitch relative to its immediate neighbours) clears the gate.
				const context = [
					...stable.slice(Math.max(0, k - RE_ARTICULATION_PRE_CONTEXT_FRAMES), k),
					...stable.slice(j, Math.min(stable.length, j + RE_ARTICULATION_PRE_CONTEXT_FRAMES))
				];
				const localMidiFloat = median(
					(context.length > 0 ? context : stable).map((r) => r.midiFloat)
				);
				let maxPerturb = 0;
				for (let p = k; p < j; p++) {
					const dev = Math.abs(stable[p].midiFloat - localMidiFloat);
					if (dev > maxPerturb) maxPerturb = dev;
				}
				// A genuine re-attack sustains or adds energy; a McLeod octave/
				// harmonic flip (or any HF artifact on a decaying note) loses it.
				const preRms = meanRms(stable, k - RE_ARTICULATION_PRE_CONTEXT_FRAMES, k);
				const postRms = meanRms(stable, j, j + RE_ARTICULATION_PRE_CONTEXT_FRAMES);
				const sustainsEnergy =
					preRms > 0 && postRms >= preRms * HF_RE_ARTICULATION_MIN_RMS_SUSTAIN;
				// The shape-corroborated path accepts the RE_ARTICULATION_GAP_SUSTAIN
				// true-re-attack floor instead — see HF_SHAPE_TONGUE_FLOOR.
				const featherSustains =
					preRms > 0 && postRms >= preRms * RE_ARTICULATION_GAP_SUSTAIN;
				if (
					(maxPerturb >= HF_RE_ARTICULATION_MIN_PITCH_PERTURB && sustainsEnergy) ||
					(shapeTongue && featherSustains)
				) {
					const onsetTime = stable[peak].time - RE_ARTICULATION_ATTACK_LATENCY;
					if (onsetTime > segStart + RE_ARTICULATION_ONSET_GUARD) {
						onsets.push(onsetTime);
					}
				}
				k = j; // skip past this spike
			}
		}
	}

	const envelopeRecovery = new Map<PitchReading, number>();

	// Envelope dip-recover pass (see the ENV_DIP_RATIO block comment). Uses
	// the per-reading rmsMin sub-window floor, so it only runs on readings
	// that carry it (2026-07-25+); older diagnostic JSON skips this pass.
	if (stable.some((r) => r.rmsMin != null)) {
		const runHf = median(stable.map((r) => r.hfRms ?? 0));
		let e = ENV_LOCAL_FRAMES;
		while (e < stable.length) {
			const local = median(
				stable.slice(Math.max(0, e - ENV_LOCAL_FRAMES), e).map((r) => r.rms)
			);
			if (local < ENV_MIN_LEVEL || (stable[e].rmsMin ?? Infinity) >= local * ENV_DIP_RATIO) {
				e++;
				continue;
			}
			// Span the contiguous dip evidence. Successive readings' analysis
			// windows overlap the same physical dip, so a 20–30 ms dip shows
			// up on several consecutive frames.
			let j = e;
			while (
				j < stable.length && j - e <= ENV_MAX_SPAN_FRAMES &&
				(stable[j].rmsMin ?? Infinity) < local * ENV_DIP_RATIO
			) j++;

			// Reading gaps in or around the span belong to the gap tiers —
			// firing here too would bypass their warmup-bridge and energy
			// gates. A span much longer than the dip evidence a tongue stop
			// can produce is a fade or a bend, not an articulation.
			let hasGap = false;
			for (let k = Math.max(1, e - 1); k <= Math.min(stable.length - 1, j); k++) {
				if (stable[k].time - stable[k - 1].time >= READING_GAP_SPLIT_THRESHOLD) {
					hasGap = true;
					break;
				}
			}
			if (j - e > ENV_MAX_SPAN_FRAMES) {
				// Rebase the local level instead of skipping the entire fade: a
				// real tongue can occur later inside a gradual decrescendo
				// (2026-10-10 Blue Note Step-Up). The bounded scan above keeps
				// this linear even for a long fading sustain.
				e++;
				continue;
			}
			if (hasGap) {
				e = j + 1;
				continue;
			}

			// Recovery: window-level RMS back near the pre-dip level shortly
			// after the span. A note fading out (or ending) never recovers.
			let recoveryIdx = -1;
			for (
				let k = j;
				k < stable.length && stable[k].time - stable[j - 1].time <= ENV_RECOVER_WINDOW;
				k++
			) {
				if (stable[k].rms >= local * ENV_RECOVER_RATIO) {
					recoveryIdx = k;
					break;
				}
			}
			// A repeat may land softer than the note before it — see
			// `reBloomsAndHolds` — and be over too soon to hold: `floorDipUndone`.
			if (recoveryIdx === -1) recoveryIdx = reBloomsAndHolds(stable, e, j, local);
			if (recoveryIdx === -1) recoveryIdx = floorDipUndone(stable, e, j);
			if (recoveryIdx === -1) {
				e = j + 1;
				continue;
			}

			// Corroborator: tongue noise (hfRms burst over the run baseline),
			// or a reed reset — a fundamental perturbation against the trailing
			// local median, or a shallow waveform-shape break — or a damped
			// reed, the upper partials falling and coming back. A breath pulse
			// on a held note has none of them.
			let corroborated = false;
			if (runHf > 0) {
				for (let k = e; k < j && !corroborated; k++) {
					if ((stable[k].hfRms ?? 0) >= runHf * ENV_HF_CORROBORATION) corroborated = true;
				}
			}
			if (!corroborated) {
				const localMf = median(
					stable.slice(Math.max(0, e - ENV_LOCAL_FRAMES), e).map((r) => r.midiFloat)
				);
				for (let k = e; k < j && !corroborated; k++) {
					if (Math.abs(stable[k].midiFloat - localMf) >= ENV_PITCH_PERTURB) corroborated = true;
				}
			}
			const reedReset = (!corroborated || !!onReedReset) && resetsReed(stable, e, j);
			const damped = !corroborated && !reedReset && dampsReed(stable, e, j, segStart);
			if (!corroborated && !reedReset && !damped) {
				e = j + 1;
				continue;
			}

			const onsetTime = stable[recoveryIdx].time - RE_ARTICULATION_ATTACK_LATENCY;
			if (onsetTime > segStart + RE_ARTICULATION_ONSET_GUARD) {
				onsets.push(onsetTime);
				// Waiting for full RMS recovery can span another tongue stop.
				// Only associate clarity minima with an uninterrupted recovery.
				const crossesAnotherDip = stable.slice(j, recoveryIdx + 1).some(
					r => (r.rmsMin ?? Infinity) < local * ENV_DIP_RATIO
				);
				if (!crossesAnotherDip) {
					for (let k = e; k <= recoveryIdx; k++) envelopeRecovery.set(stable[k], onsetTime);
				}
				// The timestamp is the recovery of the dip. By then the tone
				// may already be steady; retain the observed reed reset.
				if (onReedReset && reedReset && bandFloorDips(stable, e, j) && bandFloorRecovers(stable, e, j)) onReedReset(onsetTime);
			}
			e = recoveryIdx + 1;
		}
	}

	let i = RE_ARTICULATION_PRE_CONTEXT_FRAMES;

	while (i < stable.length - 3) {
		// Pre-window: max clarity and RMS over the trailing N frames. These
		// are the "baseline" we're comparing the dip against.
		let preMaxClarity = 0;
		let preMaxRms = 0;
		const preStart = Math.max(0, i - RE_ARTICULATION_PRE_CONTEXT_FRAMES);
		for (let j = preStart; j < i; j++) {
			if (stable[j].clarity > preMaxClarity) preMaxClarity = stable[j].clarity;
			if (stable[j].rms > preMaxRms) preMaxRms = stable[j].rms;
		}
		if (preMaxClarity <= 0 || preMaxRms <= 0) {
			i++;
			continue;
		}

		// Trigger only on a clarity dip below the pre-window baseline.
		if (preMaxClarity - stable[i].clarity <= RE_ARTICULATION_CLARITY_DROP) {
			i++;
			continue;
		}

		// Find the clarity minimum in a short forward window.
		const clarityScanEnd = Math.min(
			stable.length,
			i + RE_ARTICULATION_SCAN_WINDOW_FRAMES
		);
		let clarityMinIdx = i;
		for (let j = i + 1; j < clarityScanEnd; j++) {
			if (stable[j].clarity < stable[clarityMinIdx].clarity) clarityMinIdx = j;
			// Don't track past the clarity recovery point.
			if (stable[j].clarity > stable[clarityMinIdx].clarity + 0.04) break;
		}

		// From the clarity minimum, look forward up to PAIR_WINDOW for the
		// RMS minimum — the tongue stop muddies harmonics first and dips
		// amplitude shortly after on most reed instruments.
		const rmsSearchEndTime = stable[clarityMinIdx].time + RE_ARTICULATION_PAIR_WINDOW;
		let rmsMinIdx = clarityMinIdx;
		for (let j = clarityMinIdx; j < stable.length && stable[j].time <= rmsSearchEndTime; j++) {
			if (stable[j].rms < stable[rmsMinIdx].rms) rmsMinIdx = j;
		}

		const rmsDropRatio = 1 - stable[rmsMinIdx].rms / preMaxRms;
		if (rmsDropRatio < RE_ARTICULATION_RMS_DROP_RATIO) {
			i = clarityMinIdx + 1;
			continue;
		}

		// Across a reading gap the clarity trigger is uninformative: tracking
		// was LOST, which says nothing about whether the tone stopped. Any
		// impulsive contaminant hands this pass a free trigger that way, and
		// the RMS dip it then pairs with may be up to PAIR_WINDOW (200 ms)
		// later — far enough to reach an unrelated trough. 2026-08-01
		// "down-to-the-third": the metronome's downbeat kick at 2.190 s blanks
		// 117 ms mid-way through a held Db whose envelope ripples ~4 Hz
		// throughout; the pass married the two into a phantom onset at 2.28
		// that split the note and slid DTW by one for the rest of the phrase.
		//
		// So when a gap sits in or around the span, fall back on the one piece
		// of evidence a click cannot fake: a click only ADDS energy, so the
		// note underneath keeps sounding, while a tongue stop drives the
		// short-window envelope FLOOR (`rmsMin`, ~11.6 ms) toward silence.
		// Measured against the pre-window floor: 2026-05-20 "blues-curl-up",
		// a real tongue stop behind an identical 117 ms hole, collapses to
		// 0.45; the down-to-the-third kick only reaches 0.82.
		//
		// Readings restored from pre-2026-07-25 diagnostic JSON carry no
		// `rmsMin`; those keep the historical behaviour rather than being
		// blocked on evidence they cannot supply.
		let spanHasGap = false;
		for (let k = Math.max(1, i - 1); k <= Math.min(stable.length - 1, rmsMinIdx); k++) {
			if (stable[k].time - stable[k - 1].time >= READING_GAP_SPLIT_THRESHOLD) {
				spanHasGap = true;
				break;
			}
		}
		if (spanHasGap) {
			// One hole, one onset. When the gap pass above already marked the
			// hole inside this span, the recovery-anchored onset this pass would
			// place 50–150 ms later is the same articulation seen from its
			// re-bloom — defer to the pass anchored on the resumption itself.
			// 2026-09-09: the stop-and-hold path found the 2026-05-20
			// blues-curl-up tongue at 1.097 s; this pass then re-emitted it at
			// 1.163 s, past the 60 ms dedupe, and the sliver between the two
			// became a fourth note.
			let holeAlreadyMarked = false;
			for (let k = Math.max(1, i - 1); k <= Math.min(stable.length - 1, rmsMinIdx); k++) {
				if (stable[k].time - stable[k - 1].time < READING_GAP_SPLIT_THRESHOLD) continue;
				const holeStart = stable[k - 1].time;
				const holeEnd = stable[k].time;
				if (
					onsets.some(
						(o) =>
							o >= holeStart - RE_ARTICULATION_ONSET_GUARD &&
							o <= holeEnd + RE_ARTICULATION_ATTACK_LATENCY
					)
				) {
					holeAlreadyMarked = true;
					break;
				}
			}
			if (holeAlreadyMarked) {
				i = rmsMinIdx + 1;
				continue;
			}
			const preFloors: number[] = [];
			for (let k = preStart; k < i; k++) {
				if (stable[k].rmsMin != null) preFloors.push(stable[k].rmsMin as number);
			}
			let spanFloor = Infinity;
			for (let k = i; k <= rmsMinIdx; k++) {
				const f = stable[k].rmsMin;
				if (f != null && f < spanFloor) spanFloor = f;
			}
			const preFloor = median(preFloors);
			if (
				preFloors.length > 0 &&
				spanFloor !== Infinity &&
				preFloor > 0 &&
				spanFloor > preFloor * RE_ARTICULATION_GAP_SPAN_FLOOR
			) {
				i = rmsMinIdx + 1;
				continue;
			}
		}

		// Walk forward from the RMS min until rms crosses the onset
		// threshold going up. Also track the post-min max for the
		// recovery-strength check.
		const onsetTarget = preMaxRms * RE_ARTICULATION_RMS_ONSET_RATIO;
		let recoveryIdx = -1;
		let postMaxRms = stable[rmsMinIdx].rms;
		const recoveryEndIdx = Math.min(
			stable.length,
			rmsMinIdx + RE_ARTICULATION_SCAN_WINDOW_FRAMES + 4
		);
		for (let j = rmsMinIdx + 1; j < recoveryEndIdx; j++) {
			if (stable[j].rms > postMaxRms) postMaxRms = stable[j].rms;
			if (recoveryIdx === -1 && stable[j].rms >= onsetTarget) recoveryIdx = j;
		}

		if (
			recoveryIdx === -1 ||
			postMaxRms / preMaxRms < RE_ARTICULATION_RMS_RECOVERY_RATIO
		) {
			i = rmsMinIdx + 1;
			continue;
		}

		const onsetTime = stable[recoveryIdx].time - RE_ARTICULATION_ATTACK_LATENCY;
		// Both measures can see one tongue at different stages of recovery.
		// Use the confirmed envelope attack if the two timestamps would be
		// counted separately and both troughs belong to that very dip.
		const envelopeOnset = envelopeRecovery.get(stable[rmsMinIdx]);
		if (envelopeOnset !== undefined && envelopeRecovery.get(stable[clarityMinIdx]) === envelopeOnset &&
			Math.abs(onsetTime - envelopeOnset) > RE_ARTICULATION_MIN_INTERVAL) {
			i = recoveryIdx + 1;
			continue;
		}
		if (onsetTime > segStart + RE_ARTICULATION_ONSET_GUARD) {
			onsets.push(onsetTime);
		}
		i = recoveryIdx + 1;
	}

	// Waveform-shape ("reed reset") pass — see the SHAPE_* block comment. Runs
	// LAST so its settle gate can see every onset the tiers above emitted for
	// this run: a shape break in the wake of an attack one of them already
	// found is that attack settling, not a second articulation. Gated on
	// `shapeBreak` being present, so readings restored from pre-2026-07-30
	// diagnostic JSON simply skip it.
	if (stable.some((r) => r.shapeBreak != null)) {
		const breakTime = (r: PitchReading): number => r.time + (r.shapeBreakAt ?? 0);
		// A reading whose analysis window straddles the run's start or end
		// measures the neighbouring note's transition, not this note — exclude
		// those from both the baseline and the candidates.
		//
		// The END exclusion counts READINGS, not seconds, because it must hold
		// under either window anchor. `breakTime` is a true audio time in both
		// paths, but `segStart`/reading times are not: replay stamps a window by
		// its start (so breakTime runs AHEAD of r.time) and the live path by its
		// end (so breakTime runs ~93 ms BEHIND). A `breakTime <= lastReadingTime`
		// test would therefore exclude nothing live, leaving the run's exit
		// transition a candidate on exactly the path the fixtures don't cover.
		// Reading index is anchor-free. The START gates below stay in seconds —
		// they are physical (an attack blooms for 100–200 ms regardless of frame
		// rate), and the anchor makes them STRICTER live, which is the safe
		// direction: at worst a re-articulation waits for the authoritative
		// rescore to be credited.
		const lastCandidate = stable.length - 1 - SHAPE_MIN_TRAILING_FRAMES;
		const interior = stable.filter(
			(r, k) =>
				r.shapeBreak != null &&
				breakTime(r) >= segStart + SHAPE_EDGE_GUARD &&
				k <= lastCandidate
		);
		const baseline = median(interior.map((r) => r.shapeBreak ?? 1));
		if (interior.length >= RE_ARTICULATION_PRE_CONTEXT_FRAMES && baseline >= SHAPE_CLEAN_BASELINE) {
			const settledAfter = [...onsets, ...sortedBaseOnsets].sort((a, b) => a - b);
			let c = 0;
			while (c < interior.length) {
				if ((interior[c].shapeBreak ?? 1) > baseline - SHAPE_MIN_DROP) {
					c++;
					continue;
				}
				// Successive readings' windows overlap the same physical break,
				// so span the contiguous evidence and judge its deepest frame.
				let end = c;
				let deepest = c;
				while (end < interior.length && (interior[end].shapeBreak ?? 1) <= baseline - SHAPE_MIN_DROP) {
					if ((interior[end].shapeBreak ?? 1) < (interior[deepest].shapeBreak ?? 1)) deepest = end;
					end++;
				}
				const candidate = interior[deepest];
				const t = breakTime(candidate);
				c = end;

				// Periodicity survived → a reed reset. Destroyed → impulsive
				// contamination or a pitch instability; not this tier's business.
				if ((candidate.shapeBreak ?? 1) < SHAPE_MIN_PERIODICITY) continue;

				// The tone must have been steady this long — since the run began
				// and since any attack the tiers above already found.
				if (t < segStart + SHAPE_SETTLE_TIME) continue;
				if (settledAfter.some((o) => o < t && t - o < SHAPE_SETTLE_TIME)) continue;

				// Enough same-MIDI readings must follow for this to be a
				// re-attack rather than the run's exit transition. Counted by
				// index for the anchor reason above; the `interior` filter
				// already enforces it, and this keeps the requirement explicit
				// at the point it is relied on.
				const idx = stable.indexOf(candidate);
				if (stable.length - 1 - idx < SHAPE_MIN_TRAILING_FRAMES) continue;

				// A re-attack holds or adds energy; a release loses it.
				const preRms = meanRms(stable, idx - RE_ARTICULATION_PRE_CONTEXT_FRAMES, idx);
				const postRms = meanRms(stable, idx + 2, idx + 2 + RE_ARTICULATION_PRE_CONTEXT_FRAMES);
				if (preRms <= 0 || postRms < preRms * SHAPE_MIN_SUSTAIN) continue;

				// A reading gap around the break is the gap tiers' evidence.
				if (
					idx > 0 &&
					(stable[idx].time - stable[idx - 1].time >= READING_GAP_SPLIT_THRESHOLD ||
						(idx + 1 < stable.length &&
							stable[idx + 1].time - stable[idx].time >= READING_GAP_SPLIT_THRESHOLD))
				) {
					continue;
				}

				// Defence in depth: a scheduled click is broadband contamination.
				// SHAPE_MIN_PERIODICITY rejected every click measured in the corpus
				// until the 2026-09-18 blues-curl-up take, whose beat clicks on a
				// loud held Db read 0.947 and 0.928. The energy-sustain gate
				// refused both, because the note was falling each time, so on a
				// held or swelling note the schedule is the guard left — and
				// ear-training's click grid is still off (AGENTS.md, the OPEN
				// click-grid note).
				if (
					sortedBleed.some(
						(b) => t <= b + HF_BLEED_SUPPRESS_AFTER && t >= b - HF_BLEED_SUPPRESS_BEFORE
					)
				) {
					continue;
				}

				onsets.push(t);
			}
		}
	}

	// Timbre-switch pass — see the TIMBRE_* block comment. Last, so it can
	// defer to every onset the tiers above found in this run. Gated on
	// `brightnessLift` being present: readings restored from pre-2026-10-17
	// diagnostic JSON skip it.
	if (stable.some((r) => r.brightnessLift != null)) {
		const shapes = stable.map((r) => r.shapeBreak).filter((s): s is number => s != null);
		if (shapes.length >= RE_ARTICULATION_PRE_CONTEXT_FRAMES && median(shapes) >= SHAPE_CLEAN_BASELINE) {
			const found = [...onsets, ...sortedBaseOnsets];
			/** Missing lift evidence cannot qualify as a timbre switch. */
			const lift = (r: PitchReading): number => r.brightnessLift ?? -Infinity;
			let c = 0;
			while (c < stable.length) {
				if (lift(stable[c]) < TIMBRE_LIFT_MIN) {
					c++;
					continue;
				}
				// Successive windows hold the same switch: judge the strongest.
				let end = c;
				let best = c;
				while (end < stable.length && lift(stable[end]) >= TIMBRE_LIFT_MIN) {
					if (lift(stable[end]) > lift(stable[best])) best = end;
					end++;
				}
				c = end;
				const candidate = stable[best];
				const at = candidate.brightnessLiftAt ?? 0;
				const t = candidate.time + at;

				if (t < segStart + SHAPE_SETTLE_TIME) continue;
				if (found.some((o) => Math.abs(o - t) < SHAPE_SETTLE_TIME)) continue;
				if (stable.length - 1 - best < SHAPE_MIN_TRAILING_FRAMES) continue;

				// The tone before and after: readings whose windows lie wholly on
				// one side of the switch. The offset is negative only under the
				// live path's window-end anchor (FrameOptions.windowAnchor), which
				// fixes where every window of this stream starts. New readings
				// carry their actual duration; old exports retain the legacy value.
				/** Read the measured window duration, preserving old diagnostic exports. */
				const windowDuration = (r: PitchReading): number =>
					r.analysisWindowSeconds ?? ANALYSER_WINDOW_SECONDS;
				/** Convert either timestamp anchor to the window's start in audio time. */
				const windowStart = (r: PitchReading): number =>
					at < 0 ? r.time - windowDuration(r) : r.time;
				const before = stable
					.filter((r) => r.brightness != null && windowStart(r) + windowDuration(r) <= t - TIMBRE_PERSIST_GUARD)
					.slice(-TIMBRE_PERSIST_FRAMES);
				const after = stable
					.filter((r) => r.brightness != null && windowStart(r) >= t + TIMBRE_PERSIST_GUARD)
					.slice(0, TIMBRE_PERSIST_FRAMES);
				if (before.length < TIMBRE_PERSIST_FRAMES || after.length < TIMBRE_PERSIST_FRAMES) continue;
				/** Average evidence across a nonempty persistence context. */
				const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;
				const persist = mean(after.map((r) => r.brightness!)) - mean(before.map((r) => r.brightness!));
				if (persist < TIMBRE_PERSIST_MIN) continue;
				const preRms = mean(before.map((r) => r.rms));
				const sustain = preRms > 0 ? mean(after.map((r) => r.rms)) / preRms : 0;
				if (sustain < SHAPE_MIN_SUSTAIN || sustain > TIMBRE_MAX_SWELL) continue;

				onsets.push(t);
			}
		}
	}

	// Damped-reed pass — see the UPPER_* block comment. After every other
	// tier, so it defers to each onset they found in this run. Gated on
	// `upperRms` being present: readings restored from pre-2026-12-12
	// diagnostic JSON skip it.
	const lit = stable.filter((r) => r.upperRms != null && r.upperRms > 0);
	if (lit.length >= RE_ARTICULATION_PRE_CONTEXT_FRAMES + 4) {
		const found = [...onsets, ...sortedBaseOnsets];
		const level = lit.map((r) => 20 * Math.log10(r.upperRms!));
		const levelRms = lit.map((r) => r.rms);
		const half = (UPPER_SMOOTH_FRAMES - 1) / 2;
		/** Median of the UPPER_SMOOTH_FRAMES values centred on `k`. */
		const around = (xs: number[], k: number): number => median(xs.slice(k - half, k + half + 1));
		let m = 0;
		while (m < lit.length) {
			const t = lit[m].time;
			const from = Math.max(0, m - UPPER_TROUGH_FRAMES);
			const to = Math.min(lit.length - 1, m + UPPER_TROUGH_FRAMES);
			// A trough: the lowest level for UPPER_TROUGH_FRAMES either side
			// (the first of equals), on a tone that has settled.
			let trough = t >= segStart + SHAPE_SETTLE_TIME;
			for (let k = from; trough && k <= to; k++) {
				if (level[k] < level[m] || (level[k] === level[m] && k < m)) trough = false;
			}
			if (!trough) {
				m++;
				continue;
			}

			// The brightest the note sat before the trough, and where the tone
			// came back after it: the FIRST level UPPER_REBOUND_DB above the
			// trough (a median, so it stayed there). Everything about this
			// touch is measured at that return and not at the brightest level
			// in the window, which can sit past a later touch: that touch's
			// level, gaps and brightness are its own. A median needs all its
			// readings, so neither point sits at the edge of the run: past its
			// last full median there is no telling a tone that came back from
			// the run's exit.
			let pre = -1;
			let ret = -1;
			for (let k = half; k < m; k++) {
				const tk = lit[k].time;
				if (tk < segStart + SHAPE_EDGE_GUARD || tk < t - UPPER_PRE_WINDOW || tk > t - UPPER_GUARD) continue;
				if (pre === -1 || around(level, k) > around(level, pre)) pre = k;
			}
			for (let k = m + 1; k < lit.length - half && ret === -1; k++) {
				const tk = lit[k].time;
				if (tk < t + UPPER_GUARD) continue;
				if (tk > t + UPPER_POST_WINDOW) break;
				if (around(level, k) - level[m] >= UPPER_REBOUND_DB) ret = k;
			}
			if (pre === -1 || ret === -1 || around(level, pre) - level[m] < UPPER_DIP_DB) {
				m++;
				continue;
			}
			const rebound = around(level, ret) - level[m];

			// The note held its level through the touch and came back no
			// quieter and not swelling. The lowest level is read all the way
			// from the trough to the last reading the return was judged on: a
			// sag between the two is a note that did not hold, whatever both
			// ends read, and a level falling inside the return's own median is
			// the note ending. The click of a release lights the upper band as
			// a tone coming back does.
			const preRms = around(levelRms, pre);
			let troughRms = Infinity;
			for (let k = from; k <= Math.max(to, ret + half); k++) if (levelRms[k] < troughRms) troughRms = levelRms[k];
			const sustain = preRms > 0 ? around(levelRms, ret) / preRms : 0;
			if (
				preRms <= 0 ||
				troughRms < preRms * UPPER_MIN_SUSTAIN ||
				sustain < UPPER_MIN_SUSTAIN ||
				sustain > TIMBRE_MAX_SWELL
			) {
				m++;
				continue;
			}

			// A reading gap between the bright point and the return is the gap
			// tiers' evidence.
			let gapped = false;
			for (let k = pre + 1; k <= ret && !gapped; k++) {
				gapped = lit[k].time - lit[k - 1].time >= READING_GAP_SPLIT_THRESHOLD;
			}

			// Half-way back: the reading whose window is half new tone.
			let back = m + 1;
			while (back < ret && level[back] < level[m] + rebound / 2) back++;
			const onset = lit[back].time;
			if (!gapped && !found.some((o) => Math.abs(o - onset) < SHAPE_SETTLE_TIME)) {
				onsets.push(onset);
				found.push(onset);
			}
			// Resume where this tone came back, so a later touch inside the
			// return window gets its own turn.
			m = back;
		}
	}

	// Sort + dedupe within MIN_INTERVAL. The dip scan walks forward so it
	// emits in time order on its own, but the gap pass above runs first and
	// can interleave its onsets with later dip detections, so a final sort
	// is required to make the dedupe correct.
	onsets.sort((a, b) => a - b);
	const deduped: number[] = [];
	for (const t of onsets) {
		if (
			deduped.length === 0 ||
			t - deduped[deduped.length - 1] > RE_ARTICULATION_MIN_INTERVAL
		) {
			deduped.push(t);
		}
	}
	return deduped;
}

// ---------------------------------------------------------------------------
// Ghost notes
// ---------------------------------------------------------------------------
//
// A ghosted note — half-fingered, breathed rather than blown — is heard in the
// line but reads under the clarity threshold for its whole length, so the
// confident stream holds only a HOLE where it was and the segmenter hands the
// hole to the notes around it. The 2026-09-16 "sharp-9-flat-9-dom" take is the
// reference: D C D C D C B A G# with the three Cs ghosted on the off-beats,
// 9–12 dB under the Ds at McLeod clarity 0.54–0.76, each followed by a click
// that blanks tracking on the next attack. Every C vanished and the take
// scored 6 of 9. The detector's sub-threshold frames (`PitchReading.weak`) are
// the only record of those notes; `findGhostNotes` reads them inside the holes
// and `segmentNotes` carves the result into the note list.
//
// The frames inside a hole are mostly the edges of the notes around it — a
// decay sagging flat, the next attack blooming — so a ghost needs a PLATEAU:
// consecutive frames agreeing on one pitch, clear of both neighbours, at a
// level no click ring reaches. Replayed across the 34 fixture takes
// (2026-09-16) the only plateaus far enough from both flanks were the three
// ghosted Cs; every other candidate sat within 0.72 st of a neighbour.

/** Shortest reading hole that can hold a ghost — the reading-gap split's floor. */
const GHOST_MIN_HOLE = READING_GAP_SPLIT_THRESHOLD;

/**
 * Longest reading hole searched. The reference ghosts sit in 133–217 ms holes;
 * past 400 ms a hole is a rest or a breath, and a low-clarity plateau there is
 * room noise or backing bleed, not a note of the line.
 */
const GHOST_MAX_HOLE = 0.4;

/** Plateau frames required — ~50 ms of agreement at 60 fps. */
const GHOST_MIN_FRAMES = 3;

/** Largest step between consecutive plateau frames: one dropped rAF tick. */
const GHOST_MAX_FRAME_STEP = 0.04;

/**
 * How far a plateau frame may sit from the plateau's median. The reference
 * plateaus spread ±0.30 st (a breathy ghost wobbles); a glide between two
 * notes moves further than this inside three frames.
 */
const GHOST_PLATEAU_TOLERANCE = 0.35;

/**
 * Minimum pitch-class distance between the plateau and BOTH flanking notes.
 * The window mixes the louder neighbours into every ghost frame, dragging its
 * pitch toward them; the reference ghosts still sit 1.30–1.57 st clear, while
 * every decay tail and early attack in the corpus sits within 0.72 st.
 */
const GHOST_MIN_FLANK_DISTANCE = 0.75;

/**
 * Plateau level, as a fraction of the louder flank, below which it is not a
 * note (−20 dB). The reference ghosts sit at 0.47–0.58; the metronome's
 * ringing tail sits at −35 to −41 dB (see capture-window.ts).
 */
const GHOST_MIN_LEVEL = 0.1;

/**
 * A confident frame within this distance of the plateau belongs to the ghost:
 * the reference's third C cleared the threshold on one frame, so the first
 * reading after its hole was the C itself, not the B that followed it.
 */
const GHOST_ABSORB_TOLERANCE = 0.5;

/**
 * Most confident frames a ghost may absorb on either side of its hole. A
 * longer run on the plateau's pitch is a note the detector heard perfectly
 * well — the hole was its attack, not a ghost.
 */
const GHOST_MAX_ABSORBED = 2;

/**
 * How far a third harmonic sits over its fundamental: a twelfth and two
 * cents. In a hole between two notes the weak frames can read the dying
 * note's third harmonic (2026-10-17 Third Walks Back to Root: 441 Hz over a
 * D3 at 147), and folded by octaves that is a pitch a fourth under the note,
 * well clear of both flanks. `isTwelfthUpLock` cannot flag those frames,
 * because the next note coming in fills the bins it reads as empty, so the
 * pass reads the interval itself.
 */
const THIRD_HARMONIC_SEMITONES = 12 * Math.log2(3);

/** Readings a note's pitch is read from at the edge of a hole: its median over these. */
const GHOST_FLANK_FRAMES = 3;

/** Fractional MIDI of a reading's raw pick — `midiFloat` carries stabilizer corrections. */
function rawMidiFloat(r: PitchReading): number {
	return 12 * Math.log2(r.frequency / 440) + 69;
}

/**
 * Move `midi` by octaves to within a half-octave of `reference`. A breathy
 * ghost's frames flip between the fundamental and its doubled period (133 Hz
 * under a 266 Hz C on the reference take), and the line's register is the
 * only thing that says which one was played.
 */
function foldToward(midi: number, reference: number): number {
	let m = midi;
	while (m - reference > 6) m -= 12;
	while (reference - m > 6) m += 12;
	return m;
}

/** Distance between two pitches ignoring octave, in semitones (0–6). */
function pitchClassDistance(a: number, b: number): number {
	const d = Math.abs(a - b) % 12;
	return Math.min(d, 12 - d);
}

interface GhostPlateau {
	/** Index of the first plateau frame in the hole's weak frames. */
	start: number;
	/** Exclusive end index. */
	end: number;
	/** Median folded pitch. */
	pitch: number;
}

/**
 * The longest run of consecutive frames (`GHOST_MAX_FRAME_STEP` apart at most)
 * whose folded pitches all sit within `GHOST_PLATEAU_TOLERANCE` of the run's
 * median, or null when no run reaches `GHOST_MIN_FRAMES`. Ties keep the
 * earliest run.
 */
function findGhostPlateau(frames: PitchReading[], pitches: number[], from = 0, to = frames.length): GhostPlateau | null {
	let best: GhostPlateau | null = null;
	for (let s = from; s < to; s++) {
		for (let e = s + GHOST_MIN_FRAMES; e <= to; e++) {
			// Every gap inside the first window, then only the gap each wider
			// window adds. Checking the newest gap alone let a stray frame ahead
			// of a hole lead the plateau, and the ghost's onset with it.
			const firstGap = e === s + GHOST_MIN_FRAMES ? s + 1 : e - 1;
			let broken = false;
			for (let k = firstGap; k < e; k++) {
				if (frames[k].time - frames[k - 1].time > GHOST_MAX_FRAME_STEP) {
					broken = true;
					break;
				}
			}
			if (broken) break;
			const run = pitches.slice(s, e);
			const pitch = median(run);
			if (run.some((p) => Math.abs(p - pitch) > GHOST_PLATEAU_TOLERANCE)) continue;
			if (!best || e - s > best.end - best.start) best = { start: s, end: e, pitch };
		}
	}
	return best;
}

/**
 * Every plateau a hole holds, the longest first: the longest of all its
 * frames, then the longest of the frames before it and of the frames after
 * it, and so on. They share no frame, so a plateau that is refused is
 * refused whole and no piece of it is offered again in its place (a glide
 * away from a note is one long plateau by its near end and would be a
 * "ghost" by its far end).
 *
 * Until 2026-12-18 only the longest was judged. 2026-12-18 Honeysuckle Rose
 * (lick practice, 165 BPM) has a soft D3 of about 0.1 s between a Bb3 and an
 * F3: two confident frames and two weak ones. The Bb dies away through six
 * weak frames before it, which is the longer plateau and is rightly refused
 * as the Bb itself; the D's three frames behind it were never looked at, and
 * the take read 4 of 5 at three frame phases of five.
 */
function findGhostPlateaus(frames: PitchReading[], pitches: number[]): GhostPlateau[] {
	const found: GhostPlateau[] = [];
	/** Collect the longest plateau in this range and search both remaining intervals. */
	const search = (from: number, to: number): void => {
		const plateau = findGhostPlateau(frames, pitches, from, to);
		if (!plateau) return;
		found.push(plateau);
		search(from, plateau.start);
		search(plateau.end, to);
	};
	search(0, frames.length);
	// Longest first; the earlier of two as long, as a stable sort leaves them.
	return found.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
}

/**
 * Walk from `from` in `step` direction over confident readings that sit on
 * the plateau's pitch. Returns the index of the first reading that does not,
 * or null when the walk runs off the stream or past `GHOST_MAX_ABSORBED` —
 * either way there is no flanking note on that side to set the ghost against.
 */
function skipAbsorbed(
	readings: PitchReading[],
	from: number,
	step: 1 | -1,
	pitch: number
): number | null {
	let k = from;
	let absorbed = 0;
	while (k >= 0 && k < readings.length) {
		if (pitchClassDistance(rawMidiFloat(readings[k]), pitch) >= GHOST_ABSORB_TOLERANCE) return k;
		if (++absorbed > GHOST_MAX_ABSORBED) return null;
		k += step;
	}
	return null;
}

/**
 * Recover an opening ghost only when a weak plateau runs directly into an
 * incomplete, same-pitch-class warmup burst. Interior ghosts have two flanks;
 * at the recording edge the startup burst supplies the missing corroboration.
 * Reuse the ghost pass's plateau, continuity, level and duration limits, and
 * fold its octave toward the following note just as interior ghosts do.
 *
 * 2026-10-30 Pent Turn: four weak C frames (47.67–47.73 MIDI) lead into
 * four warmup C frames (48/60), then Bb. The weak plateau is 0.86x the
 * following attack's level, well above the existing 0.1 floor. Across all
 * 47 WAVs this is the only incomplete opening burst with a preceding plateau;
 * complete warmups and uncorroborated startup noise remain untouched.
 *
 * "Complete" is what `emitNote` keeps: a warmup window on ONE MIDI
 * (`isCompletedWarmup`). Until 2026-12-17 this rule counted frames of one
 * pitch CLASS and stepped aside at five, and at one frame phase of five the
 * same take's burst was five frames, C3 C3 C3 C4 C3: complete for this rule,
 * incomplete for that one, and the C was lost between them.
 *
 * The level gate includes the frame the note stabilizes on, because `next` can
 * be noise too: untrimmed, a 2026-11-04 Through the Blue to the Root take (not
 * kept in the corpus) opened on pre-entrance frames at rms 0.001, `next` among
 * them, and a weak plateau at 0.007 cleared a gate measured on those while the
 * D3 read 0.17.
 */
function findOpeningGhost(readings: PitchReading[], weak: PitchReading[]): DetectedNote | null {
	const first = readings[0];
	if (!first?.warmup) return null;
	let end = 0;
	while (
		end < readings.length &&
		readings[end].warmup &&
		pitchClassDistance(readings[end].midi, first.midi) === 0
	)
		end++;
	// A warmup window completed on one MIDI already belongs to the ordinary
	// segmentation path, and a burst longer than a window is not a startup.
	if (
		end < GHOST_MIN_FRAMES ||
		end > WARMUP_FRAMES ||
		end === readings.length ||
		isCompletedWarmup(readings.slice(0, end))
	)
		return null;
	const next = readings[end];
	if (pitchClassDistance(first.midi, next.midi) < GHOST_MIN_FLANK_DISTANCE) return null;
	// The following pitch must actually stabilize, not be another startup blip.
	const stable = readings.slice(end).find((r) => !r.warmup);
	if (!stable || stable.midi !== next.midi || stable.time - first.time > GHOST_MAX_HOLE)
		return null;
	const frames = weak.filter((r) => r.time < first.time && r.time >= next.time - GHOST_MAX_HOLE);
	const plateau = findGhostPlateau(
		frames,
		frames.map((r) => foldToward(rawMidiFloat(r), next.midi))
	);
	if (
		!plateau ||
		pitchClassDistance(Math.round(plateau.pitch), first.midi) !== 0 ||
		pitchClassDistance(plateau.pitch, next.midi) < GHOST_MIN_FLANK_DISTANCE
	)
		return null;
	const held = frames.slice(plateau.start, plateau.end);
	if (first.time - held[held.length - 1].time > GHOST_MAX_FRAME_STEP) return null;
	for (let i = 1; i < end; i++) {
		if (readings[i].time - readings[i - 1].time > GHOST_MAX_FRAME_STEP) return null;
	}
	if (
		median(held.map((r) => r.rms)) <
		GHOST_MIN_LEVEL * Math.max(next.rms, stable.rms, ...readings.slice(0, end).map((r) => r.rms))
	)
		return null;
	const onsetTime = held[0].time;
	const midi = Math.round(plateau.pitch);
	return {
		midi,
		cents: Math.round((plateau.pitch - midi) * 100),
		onsetTime,
		duration: next.time - onsetTime,
		clarity: held.reduce((sum, r) => sum + r.clarity, 0) / held.length,
		ghost: true
	};
}

/**
 * The confident readings that stand in runs too short to be a note: at most
 * `GHOST_MAX_ABSORBED` in a row, a frame step apart. A ghost reads under the
 * clarity line for most of its length, and which of its frames clear it
 * depends on where they fall; one that does is still the ghost's.
 */
function strayConfidentFrames(readings: PitchReading[]): Set<PitchReading> {
	const stray = new Set<PitchReading>();
	let runStart = 0;
	for (let i = 1; i <= readings.length; i++) {
		if (i < readings.length && readings[i].time - readings[i - 1].time <= GHOST_MAX_FRAME_STEP) continue;
		if (i - runStart <= GHOST_MAX_ABSORBED) {
			for (let k = runStart; k < i; k++) stray.add(readings[k]);
		}
		runStart = i;
	}
	return stray;
}

/**
 * Where the note at one edge of a hole sits: the median pitch of its
 * `GHOST_FLANK_FRAMES` readings nearest the hole, as far as they run a frame
 * step apart. One reading is not the note: the last before a hole sags and
 * the first after it is still on its way up.
 */
function flankPitch(readings: PitchReading[], from: number, step: 1 | -1): number {
	const run = [readings[from].midiFloat];
	for (let k = from + step; k >= 0 && k < readings.length && run.length < GHOST_FLANK_FRAMES; k += step) {
		if (Math.abs(readings[k].time - readings[k - step].time) > GHOST_MAX_FRAME_STEP) break;
		run.push(readings[k].midiFloat);
	}
	return median(run);
}

/**
 * The confident readings the pitch-change rule takes for no note: runs on one
 * MIDI, a frame step apart, in which no PITCH_CHANGE_MIN_HOLD frames in a row
 * hold their pitch (`holdsPitch`). One or two frames, or three that slide.
 */
function passingFrames(readings: PitchReading[]): Set<PitchReading> {
	const passing = new Set<PitchReading>();
	for (let a = 0; a < readings.length; ) {
		let b = a + 1;
		while (
			b < readings.length &&
			readings[b].midi === readings[a].midi &&
			readings[b].time - readings[b - 1].time <= GHOST_MAX_FRAME_STEP
		)
			b++;
		let held = false;
		for (let k = a + PITCH_CHANGE_MIN_HOLD - 1; k < b && !held; k++) held = holdsPitch(readings, k);
		if (!held) for (let k = a; k < b; k++) passing.add(readings[k]);
		a = b;
	}
	return passing;
}

/**
 * Neighbour tones the line dips to and comes straight back from: a hole
 * between two stretches of ONE note whose frames sit off that note.
 *
 * The 2026-12-19 Sharp 9 Flat 9 Dom is the reference (lick practice, tenor,
 * 148 BPM): D C D C D C B A G# with the off-beat Cs ghosted, the lick of the
 * 2026-09-16 take this pass was built on. Its first two Cs last about 100 ms
 * from leaving the D to being back on it, as long as the analyser window, so
 * every frame of them also holds a D and they read as a V: weak frames going
 * down, two to four frames at 60.7–61.4 (the samples say 60.5–60.6), then the
 * climb back. Nothing took a V for a note. The pitch-change rule asks three
 * frames that hold a pitch, and these slide (60.86 · 60.92 · 61.34 on the
 * saved take's second C: "a pitch passing through") or are two. The rule
 * below asks a plateau, and a V has none. So the Ds joined across the dip:
 * the take saved 5 of 9 with a 0.74 s D, and at another frame phase 2 of 9
 * with a 1.08 s one.
 *
 * A plateau is what tells a ghost from the glide between two notes: in a hole
 * between a D and a B the frames pass C on the way. Between two stretches of
 * the same note there is no way from one to the other to mistake it for. So
 * here the test is the dip itself: GHOST_MIN_FRAMES frames in a row, weak or
 * confident and never held (`passingFrames`), none of which rounds to the
 * note, all on one side of it, GHOST_MIN_FLANK_DISTANCE or more from it by
 * their median, at the plateau rule's level, and not the note's third
 * harmonic. The hole is the plateau rule's (GHOST_MIN_HOLE–GHOST_MAX_HOLE)
 * and runs between frames the pitch-change rule would hold.
 *
 * The note is the frames' median, as measured. The frames are pulled towards
 * the note either side, so it reads nearer that note than it was played: the
 * take's Cs come out 60.8–61.1, a C# to the scorer, where the samples put
 * them at C + 61 and C + 51 cents. No frame says more than that.
 *
 * Both corpora (81 recordings) at five frame phases: runs of three or more
 * such frames stand in two takes, this one and the 2026-09-16 one, on the
 * same two Cs, 3–9 frames at every phase, their medians 0.85–1.36 st under
 * the D. Every other candidate is two frames: a note's third harmonic folded
 * (5.00 st off, three takes) and one attack (2.4 st).
 *
 * @param readings - Confident pitch readings (sorted by time)
 * @param weak - Sub-threshold frames, sorted by time, on the same clock
 */
function findNeighbourDips(readings: PitchReading[], weak: PitchReading[]): DetectedNote[] {
	const passing = passingFrames(readings);
	const notes = readings.filter((r) => !passing.has(r));
	const loose = passing.size > 0 ? [...weak, ...passing].sort((a, b) => a.time - b.time) : weak;
	const dips: DetectedNote[] = [];
	for (let i = 1; i < notes.length; i++) {
		const before = notes[i - 1];
		const after = notes[i];
		const hole = after.time - before.time;
		if (hole < GHOST_MIN_HOLE || hole > GHOST_MAX_HOLE || before.midi !== after.midi) continue;
		const note = before.midi;
		const frames = loose.filter((w) => w.time > before.time && w.time < after.time);
		const pitches = frames.map((w) => foldToward(rawMidiFloat(w), note));

		// The longest run of frames in a row off the note, on one side of it.
		let start = 0;
		let end = 0;
		for (let s = 0; s < frames.length; ) {
			if (Math.round(pitches[s]) === note) {
				s++;
				continue;
			}
			const side = Math.sign(pitches[s] - note);
			let e = s + 1;
			while (
				e < frames.length &&
				Math.round(pitches[e]) !== note &&
				Math.sign(pitches[e] - note) === side &&
				frames[e].time - frames[e - 1].time <= GHOST_MAX_FRAME_STEP
			)
				e++;
			if (e - s > end - start) [start, end] = [s, e];
			s = e;
		}
		if (end - start < GHOST_MIN_FRAMES) continue;

		const dip = frames.slice(start, end);
		const pitch = median(pitches.slice(start, end));
		if (Math.abs(pitch - note) < GHOST_MIN_FLANK_DISTANCE) continue;
		// The third harmonic of the note as it was measured either side, as the
		// plateau rule reads it: a note held 40 cents sharp has its third harmonic
		// 40 cents sharp too, outside the tolerance from the rounded number.
		const picked = median(dip.map(rawMidiFloat));
		const flanks = [flankPitch(notes, i - 1, -1), flankPitch(notes, i, 1)];
		if (flanks.some((flank) => Math.abs(picked - flank - THIRD_HARMONIC_SEMITONES) <= GHOST_PLATEAU_TOLERANCE)) continue;
		if (median(dip.map((w) => w.rms)) < GHOST_MIN_LEVEL * Math.max(before.rms, after.rms)) continue;

		const midi = Math.round(pitch);
		dips.push({
			midi,
			cents: Math.round((pitch - midi) * 100),
			onsetTime: dip[0].time,
			duration: after.time - dip[0].time,
			clarity: dip.reduce((sum, w) => sum + w.clarity, 0) / dip.length,
			ghost: true
		});
	}
	return dips;
}

/**
 * Recover ghosted notes from sub-threshold frames inside reading holes, or
 * at the opening edge when an incomplete warmup corroborates the plateau
 * (`findOpeningGhost`). Interior recovery follows the rules below.
 *
 * A hole between two notes, `GHOST_MIN_HOLE`–`GHOST_MAX_HOLE` long, yields a
 * ghost when its frames hold a plateau (`findGhostPlateau`) that sits
 * `GHOST_MIN_FLANK_DISTANCE` or more from the note on each side (ignoring
 * octave, after absorbing up to `GHOST_MAX_ABSORBED` confident frames on the
 * plateau's own pitch) at `GHOST_MIN_LEVEL` or more of the louder of them.
 * The ghost runs from its first frame — or the first absorbed frame before
 * the hole — to the next note's first reading.
 *
 * Three rules keep the answer the same wherever the detector's frames fall
 * (2026-12-17, from the frame-phase sweep):
 *   - The hole runs between NOTES. A confident reading in a run too short to
 *     be one (`strayConfidentFrames`) is a frame of the hole, read beside the
 *     weak ones. Its octave is not taken over the line's register: the
 *     recorder's Basis of Everything has an Ab3 whose two confident frames
 *     read Ab4, a second-harmonic lock, and folded toward the F3 before it
 *     the note comes out where it was played.
 *   - A note's pitch at the hole's edge is `flankPitch`, not one reading's.
 *   - A plateau a third harmonic over either note is that note
 *     (`THIRD_HARMONIC_SEMITONES`), read on the pitch as picked: an octave
 *     fold would turn it into another pitch class.
 *
 * Its pitch is the plateau median, kept as measured: `midi` is the nearest
 * semitone and `cents` the rest. The scorer judges it like any other note, so
 * a ghost far enough out of tune to round to the next semitone is a wrong
 * note — two of the reference Cs (C + 62 and + 70 cents) score as C#.
 *
 * A hole between two stretches of ONE note is also read without a plateau
 * (`findNeighbourDips`), where this rule found nothing in it.
 *
 * @param readings - Confident pitch readings (sorted by time)
 * @param weakReadings - Sub-threshold frames from the same capture, same time base
 * @returns Ghost notes (`ghost: true`) in time order
 */
export function findGhostNotes(
	readings: PitchReading[],
	weakReadings: PitchReading[]
): DetectedNote[] {
	if (readings.length < 2) return [];
	const weak = [...weakReadings].sort((a, b) => a.time - b.time);

	const opening = findOpeningGhost(readings, weak);
	const ghosts: DetectedNote[] = opening ? [opening] : [];
	const stray = strayConfidentFrames(readings);
	const notes = readings.filter((r) => !stray.has(r));
	const loose = stray.size > 0 ? [...weak, ...stray].sort((a, b) => a.time - b.time) : weak;
	for (let i = 1; i < notes.length; i++) {
		const holeStart = notes[i - 1].time;
		const holeEnd = notes[i].time;
		const hole = holeEnd - holeStart;
		if (hole < GHOST_MIN_HOLE || hole > GHOST_MAX_HOLE) continue;

		const frames = loose.filter((w) => w.time > holeStart && w.time < holeEnd);
		if (frames.length < GHOST_MIN_FRAMES) continue;

		const register = notes[i - 1].midi;
		// The first plateau that passes every test below is the ghost: one to a hole.
		for (const plateau of findGhostPlateaus(frames, frames.map((w) => foldToward(rawMidiFloat(w), register)))) {
			const before = skipAbsorbed(notes, i - 1, -1, plateau.pitch);
			const after = skipAbsorbed(notes, i, 1, plateau.pitch);
			if (before === null || after === null) continue;
			const prevNote = notes[before];
			const nextNote = notes[after];
			const prevPitch = flankPitch(notes, before, -1);
			const nextPitch = flankPitch(notes, after, 1);
			if (pitchClassDistance(plateau.pitch, Math.round(prevPitch)) < GHOST_MIN_FLANK_DISTANCE) continue;
			if (pitchClassDistance(plateau.pitch, Math.round(nextPitch)) < GHOST_MIN_FLANK_DISTANCE) continue;

			const plateauFrames = frames.slice(plateau.start, plateau.end);
			const picked = median(plateauFrames.map(rawMidiFloat));
			if (
				[prevPitch, nextPitch].some(
					(note) => Math.abs(picked - note - THIRD_HARMONIC_SEMITONES) <= GHOST_PLATEAU_TOLERANCE
				)
			)
				continue;

			const level = median(plateauFrames.map((w) => w.rms));
			if (level < GHOST_MIN_LEVEL * Math.max(prevNote.rms, nextNote.rms)) continue;

			const onsetTime = before < i - 1 ? notes[before + 1].time : plateauFrames[0].time;
			const midi = Math.round(plateau.pitch);
			ghosts.push({
				midi,
				cents: Math.round((plateau.pitch - midi) * 100),
				onsetTime,
				duration: nextNote.time - onsetTime,
				clarity: plateauFrames.reduce((sum, w) => sum + w.clarity, 0) / plateauFrames.length,
				ghost: true
			});
			break;
		}
	}
	// A dip the plateau rule already read is that ghost.
	const dips = findNeighbourDips(readings, weak).filter((dip) =>
		ghosts.every((g) => dip.onsetTime + dip.duration <= g.onsetTime || dip.onsetTime >= g.onsetTime + g.duration));
	return dips.length === 0 ? ghosts : [...ghosts, ...dips].sort((a, b) => a.onsetTime - b.onsetTime);
}

/**
 * Carve each ghost's span out of the notes it overlaps and place it between
 * them: a note straddling the span keeps its head and its tail, a note
 * starting inside it starts where the ghost ends. A fragment shorter than
 * `minNoteDuration` is dropped, and a ghost that starts inside an earlier
 * ghost is skipped.
 */
export function insertGhostNotes(
	notes: DetectedNote[],
	ghosts: DetectedNote[],
	minNoteDuration: number
): DetectedNote[] {
	let result = notes;
	let lastGhostEnd = -Infinity;
	for (const ghost of ghosts) {
		const gStart = ghost.onsetTime;
		const gEnd = ghost.onsetTime + ghost.duration;
		if (gStart < lastGhostEnd) continue;
		lastGhostEnd = gEnd;

		const next: DetectedNote[] = [];
		let placed = false;
		/** Emit the ghost once, at the first position past the notes before it. */
		const place = () => {
			if (!placed) next.push(ghost);
			placed = true;
		};
		for (const n of result) {
			const nStart = n.onsetTime;
			const nEnd = n.onsetTime + n.duration;
			if (nEnd <= gStart) {
				next.push(n);
				continue;
			}
			if (nStart >= gEnd) {
				place();
				next.push(n);
				continue;
			}
			if (gStart - nStart >= minNoteDuration) next.push({ ...n, duration: gStart - nStart });
			place();
			if (nEnd - gEnd >= minNoteDuration) next.push({ ...n, onsetTime: gEnd, duration: nEnd - gEnd });
		}
		place();
		result = next;
	}
	return result;
}
