/**
 * A tongued repeat is one the majority of frame phases found (2026-12-18).
 *
 * The seven re-articulation checks in note-segmenter.ts read the detector's
 * frames, a 93 ms window every 17 ms, and where the first frame falls against
 * the playing is arbitrary. A check whose measure sits near its line fires at
 * some frame phases and not at others, and the app reads each take at one
 * phase: the one the first sample set. Measured over both corpora at ten
 * phases, 14 of 64 scored takes read differently by phase, most of them by a
 * repeat found or added at some phases only.
 *
 * A path that holds the samples can read the take at several phases
 * (`ReplayOptions.votePhases`), run the checks on each stream of frames, and
 * ask them all. Their onsets are grouped into events (onsets within
 * VOTE_SAME_EVENT of each other, chained, since two checks stamp one tongue
 * up to 0.09 s apart), and an event is real when more than half the streams
 * hold it. In the corpora the events one or two phases of five found are all
 * false or a second mark on a tongue the majority found; those three or more
 * found are played repeats, bar two shape-check repeats on held notes found
 * at four.
 *
 * The take is then segmented from ONE stream, whole: the stream that agrees
 * with the majority at the most events, the first on a tie, with any onset
 * of its own that only a minority found dropped. An onset is never carried
 * from one stream into another. It is stamped on its own stream's frames,
 * and the segmenter's guards read the frames around it: the first prototype
 * inserted the other streams' median time, and 2026-10-28 Little Cry lost
 * its F to an onset that cut a warmup window a few milliseconds off.
 *
 * It costs one detector pass per phase, so only a path that can wait asks
 * for it. Lick Practice and Tune Practice score live frames and cannot.
 */

/** Frame phases the Ear Training rescore reads a take at, the first sample's included. */
export const REPLAY_VOTE_PHASES = 5;

/** Onsets this close, chained, are one event. */
export const VOTE_SAME_EVENT = 0.1;

export interface PhaseVote {
	/** Which stream to segment: an index into the streams given. */
	stream: number;
	/** That stream's own articulation onsets, less those only a minority of streams found. */
	onsets: number[];
}

/**
 * Vote on each stream's re-articulation onsets (`findReArticulations`, all on
 * one clock). See the module comment.
 */
export function voteOnArticulations(streams: number[][]): PhaseVote {
	if (streams.length <= 1) return { stream: 0, onsets: streams[0] ?? [] };

	const marks = streams
		.flatMap((onsets, stream) => onsets.map((time, index) => ({ time, stream, index })))
		.sort((a, b) => a.time - b.time);
	const events: (typeof marks)[] = [];
	for (const mark of marks) {
		const last = events[events.length - 1];
		if (last && mark.time - last[last.length - 1].time <= VOTE_SAME_EVENT) last.push(mark);
		else events.push([mark]);
	}
	const real = events.map((event) => new Set(event.map((m) => m.stream)).size * 2 > streams.length);

	let chosen = 0;
	let fewest = Infinity;
	for (let stream = 0; stream < streams.length; stream++) {
		let disagreements = 0;
		events.forEach((event, e) => {
			if (event.some((m) => m.stream === stream) !== real[e]) disagreements++;
		});
		if (disagreements < fewest) {
			fewest = disagreements;
			chosen = stream;
		}
	}

	const kept = new Set<number>();
	events.forEach((event, e) => {
		if (real[e]) for (const m of event) if (m.stream === chosen) kept.add(m.index);
	});
	return { stream: chosen, onsets: streams[chosen].filter((_, index) => kept.has(index)) };
}
