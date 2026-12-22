/**
 * Ending a looping Part at a bar line that has not come yet, on a running
 * transport, without dropping a hit.
 *
 * Tone's own way is `part.stop(barLine)`, and it loses hits (2026-12-21,
 * Andy: "a stutter in the count-in, between 3 and 4"). Setting a stop makes
 * every looping event of the Part rebuild its schedule: `ToneEvent.stop` →
 * `_rescheduleEvents` → `transport.scheduleRepeat` → a new
 * `TransportRepeatEvent`, whose `_restart` takes the transport's position at
 * `now()` and schedules the first occurrence at or after it. The clock has
 * only delivered ticks up to its last pass, which a browser runs every 25 ms
 * and later when the page is busy. An occurrence due between that pass and
 * `now()` is neither delivered nor rescheduled: it is never played. The band
 * was ended this way since 2026-11-10 (`retireBackingParts`), each time the
 * next call or key was queued, and a metronome changing meter the same way.
 * Ear Training queues the next call one bar after a take ends, and a take
 * ends two beats after the line, so for a line that fills its bar the lost
 * hit fell after beat 3 of the bar before the call.
 *
 * So the Part is never told to stop. Its callback is wrapped once, when the
 * Part is made, and plays a hit only while the hit's tick is before the
 * Part's end; ending the Part is writing that tick. Nothing is rescheduled,
 * so nothing can be skipped, and the end can be brought forward as often as
 * a caller likes. The Part goes on looping in silence until its owner
 * disposes it.
 *
 * A non-looping Part does not have the fault (its events are plain transport
 * events, re-added at their own ticks), but the band's Parts are built one
 * way whether they loop or not.
 */

/** Where a Part ends: the first transport tick it no longer plays. */
export interface PartEnd {
	tick: number;
}

/** The end of a Part nobody has ended yet. */
export function openEnd(): PartEnd {
	return { tick: Infinity };
}

/** The transport position of an audio-clock time, as Tone's Transport answers it. */
interface TickClock {
	getTicksAtTime(time: number): number;
}

/**
 * Wrap a Part or Sequence callback so it plays only hits before `end.tick`.
 * Hits sit on whole ticks; the position read back from a hit's time can be a
 * rounding error short of its tick, hence the round. An open end asks the
 * transport nothing.
 */
export function playBefore<A extends unknown[]>(
	transport: TickClock,
	end: PartEnd,
	play: (time: number, ...rest: A) => void
): (time: number, ...rest: A) => void {
	return (time, ...rest) => {
		if (end.tick !== Infinity && Math.round(transport.getTicksAtTime(time)) >= end.tick) return;
		play(time, ...rest);
	};
}

/** End a Part at `tick`, or sooner if it already ends sooner: an end never moves later. */
export function endBefore(end: PartEnd, tick: number): void {
	end.tick = Math.min(end.tick, tick);
}
