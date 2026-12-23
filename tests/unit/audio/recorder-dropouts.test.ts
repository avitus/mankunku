import { describe, expect, it } from 'vitest';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { transcribeTakeWithKey } from '$lib/audio/record-transcription';
import { quantizeRecorderRhythm } from '$lib/audio/recorder-rhythm';
import { replaySamples } from '$lib/audio/replay';
import { INSTRUMENTS } from '$lib/types/instruments';
import { loadWavFixture } from '../../helpers/audio-fixtures';

// Takes the browser test "even triplets" saved when it failed
// (2026-12-16, record-lick.spec.ts). One player, five notes, the last a D4
// held for two beats; the microphone stream lost audio inside that D. Each
// was saved with a sixth note that nobody played. Frames are 735 samples
// apart, and where they fall on the take depends on when the capture
// started, so each take is read at seven phases.
const PHASES = [0, 105, 210, 315, 420, 525, 630];

/** Transcribe a saved take as the app does: 0.25 s of capture before the entrance. */
async function transcribe(file: string, phase: number) {
	const { channel, sampleRate } = loadWavFixture(`recorder-dropouts/${file}`);
	const lead = Math.round(0.25 * sampleRate) + phase;
	const samples = new Float32Array(lead + channel.length);
	samples.set(channel, lead);
	const replay = await replaySamples(samples, sampleRate, {
		windowAnchor: 'end', lockBands: harmonicLockBandsFor(INSTRUMENTS['tenor-sax'])
	});
	const result = transcribeTakeWithKey({
		pcm: { samples, sampleRate }, readings: replay.readings, weakReadings: replay.weakReadings,
		workletOnsets: replay.onsets, anchorOffset: lead / sampleRate, tempo: 80
	});
	return result?.performedNotes.filter(n => n.pitch !== null)
		.map(n => [n.pitch, 24 * n.offset[0] / n.offset[1], 24 * n.duration[0] / n.duration[1]]);
}

describe('a held last note the microphone stream dropped audio from', () => {
	const played = [[60, 0, 2], [64, 2, 2], [67, 4, 2], [65, 6, 6], [62, 12, 12]];

	// One 128-sample block arrived blank at 2.52 s, with a cut either side.
	// The clicks light the 1.5–5 kHz band for a few frames, it goes dark
	// again, and the click of the release half a second later lit it once
	// more: the damped-reed tier took the two for a tongue.
	it.each(PHASES)('ends once when the dropout comes half a second before the release (phase %i)', async phase => {
		expect(await transcribe('even-triplets-block-dropout.wav', phase)).toEqual(played);
	});

	// A 10 ms packet of zeros at 1.87 s; the tone resumes at the value and
	// slope it stopped at. The boundary was recognised as a missing packet
	// and then kept as a tongued final repeat.
	it.each(PHASES)('is one note when a whole packet is missing (phase %i)', async phase => {
		expect(await transcribe('even-triplets-packet-dropout.wav', phase)).toEqual(played);
	});

	// 128 samples dropped, 128 played, then 11.6 ms of zeros and the tone
	// again from where it stopped. The cycle before the zeros holds the cut,
	// so compared whole it never matched the cycle after them.
	it.each(PHASES)('is one note when a packet goes missing just after a cut (phase %i)', async phase => {
		expect(await transcribe('even-triplets-cut-and-packet-dropout.wav', phase)).toEqual(played);
	});

	// A missing packet at 2.03 s and the same cut-and-zeros at 2.40 s: the
	// first was recognised, the second made a note on beat 4.
	it.each(PHASES)('is one note when the stream drops audio twice (phase %i)', async phase => {
		expect(await transcribe('even-triplets-two-dropouts.wav', phase)).toEqual(played);
	});
});

// Takes the browser test "preserves the recorded tenor register and written
// key in the editor" saved (2026-12-22, recorder-editor-pitch.spec.ts): a
// steady concert C3 that sounds from before the count-in to the end, so the
// take holds one note and no attack. In 12 of 60 the stream lost audio inside
// the note, the same way each time: it skips ahead (one block or four),
// plays one block, is silent for as long as it skipped, and is back on its
// own timeline. One cycle of C3 is 337 samples. A block 128 samples out of
// place and a block of zeros leave no analysis window a reading while they
// are in it, a tenth of a second, and the note was saved as two or three.
describe('a held low note the microphone stream skipped ahead in', () => {
	/**
	 * Transcribe a capture as the app does, from `phase` samples in: the
	 * recorder's own samples, armed 0.25 s before the entrance, at 100 BPM.
	 * `saved` is the review the test makes: first note on beat 1.
	 */
	async function transcribe(file: string, phase: number) {
		const { channel, sampleRate } = loadWavFixture(`recorder-dropouts/${file}`);
		const samples = channel.subarray(phase);
		const replay = await replaySamples(samples, sampleRate, {
			windowAnchor: 'end', lockBands: harmonicLockBandsFor(INSTRUMENTS['tenor-sax'])
		});
		const result = transcribeTakeWithKey({
			pcm: { samples, sampleRate }, readings: replay.readings, weakReadings: replay.weakReadings,
			workletOnsets: replay.onsets, notches: replay.notches, anchorOffset: 0.25 - phase / sampleRate, tempo: 100
		});
		if (!result) return null;
		const starts = (notes: typeof result.performedNotes) =>
			notes.filter(n => n.pitch !== null).map(n => [n.pitch, 24 * n.offset[0] / n.offset[1]]);
		return {
			transcribed: starts(result.performedNotes),
			saved: starts(quantizeRecorderRhythm(result.candidates.notes, 100, result.candidates.skipCosts, 0, result.endingRelease).notes)
		};
	}
	const held = { transcribed: [[48, 0]], saved: [[48, 0]] };

	// 128 samples skipped at 0.309 s, one block, 128 zeros. Saved as an
	// eighth and a half note; a second note at all seven phases.
	it.each(PHASES)('is one note when the stream skips one block (phase %i)', async phase => {
		expect(await transcribe('held-c3-block-skip.wav', phase)).toEqual(held);
	});

	// The same at 0.759 s and again at 1.383 s. Saved as three notes.
	it.each(PHASES)('is one note when it does so twice (phase %i)', async phase => {
		expect(await transcribe('held-c3-two-block-skips.wav', phase)).toEqual(held);
	});

	// 512 samples skipped at 1.110 s, one block, 512 zeros. Saved as two
	// half notes; a second note at five phases of seven.
	it.each(PHASES)('is one note when the stream skips four blocks (phase %i)', async phase => {
		expect(await transcribe('held-c3-four-block-skip.wav', phase)).toEqual(held);
	});

	// One block skipped at 1.478 s, a quarter of a second before the take
	// ends. This take was saved as one note: where its frames fell, two of
	// them read with the loss at the edge of their window and the hole was
	// 67 ms. At five phases of seven it is two notes.
	it.each(PHASES)('is one note when the skip comes near the end of the take (phase %i)', async phase => {
		expect(await transcribe('held-c3-block-skip-near-the-end.wav', phase)).toEqual(held);
	});
});
