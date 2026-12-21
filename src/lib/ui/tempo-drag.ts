// Each five BPM spans seven positions. One extra position on each side
// of the multiple makes it three times as wide as each intermediate tempo.
const pixelsPerPosition = 2;
const positionsPerFive = 7;

/** Convert vertical travel from the start of a drag to an unclamped tempo. */
export function dragTempo(initial: number, pixelsUp: number, fine: boolean): number {
	if (fine) return initial + Math.round(pixelsUp / 5);

	// Start in the middle of the current tempo, including saved values like 132.
	const five = Math.round(initial / 5);
	const remainder = initial - five * 5;
	const start = five * positionsPerFive + remainder + Math.sign(remainder);
	const position = start + Math.sign(pixelsUp) * Math.round(Math.abs(pixelsUp) / pixelsPerPosition);

	const nearest = Math.round(position / positionsPerFive);
	const offset = position - nearest * positionsPerFive;
	return nearest * 5 + offset - Math.sign(offset);
}
