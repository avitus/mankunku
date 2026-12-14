/** The route owns the lifetime of both directions of the level signal. */
export const LEVEL_SIGNAL_MS = 2200;

const gold = ['#ffce68', '#fff1bb', '#ffac52', '#ffe5a1'];
const teal = ['#69e2d7', '#d4fffb', '#73c9ef', '#98f6e9'];
// Coordinates in the 368 × 80 design. Leave the centre clear for the scale and level.
const bursts = [
	{ x: 56, y: 34, radius: 29, at: 260, palette: gold },
	{ x: 313, y: 38, radius: 27, at: 415, palette: teal },
	{ x: 24, y: 49, radius: 17, at: 715, palette: teal },
	{ x: 344, y: 26, radius: 19, at: 925, palette: gold },
	{ x: 53, y: 31, radius: 23, at: 1190, palette: gold },
	{ x: 312, y: 40, radius: 23, at: 1250, palette: gold }
];

type Point = [number, number];

/** One animation per mounted canvas. Elapsed time keeps the bursts in sync on slow frames. */
export function levelFireworks(canvas: HTMLCanvasElement): (() => void) | void {
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	ctx.scale(2, 2);
	ctx.globalCompositeOperation = 'lighter';
	ctx.lineCap = 'round';

	/** Draw one line with the given width and colour; the opacity is clamped to 0–1. */
	const stroke = ([x, y]: Point, [endX, endY]: Point, width: number, color: string, alpha: number): void => {
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineTo(endX, endY);
		ctx.strokeStyle = color;
		ctx.lineWidth = width;
		ctx.globalAlpha = Math.min(1, Math.max(0, alpha));
		ctx.stroke();
	};

	const start = performance.now();
	/** Paint one frame: each burst's rising trail before it opens, then its halo and sparks. */
	const draw = (now: number): void => {
		const elapsed = now - start;
		ctx.clearRect(0, 0, 368, 80);
		for (const { x, y, radius, at, palette } of bursts) {
			const age = elapsed - at;
			if (age < -235 || age >= 900) continue;
			if (age < 0) {
				/** A short curved trail rises into each burst: its point at progress `t`. */
				const trail = (t: number): Point => [
					x + (x < 184 ? 10 : -10) * (1 - t),
					y + 29 * (1 - t) * (1 - .52 * t)
				];
				for (let i = 0; i < 7; i++) {
					const t = 1 + age / 235 - i * .05;
					if (t < 0) break;
					stroke(trail(t), trail(t - .045), 1.9 - .2 * i, palette[1], (1 - i / 7) * Math.min(1, t * 4));
				}
				continue;
			}

			const t = age / 900;
			const halo = ctx.createRadialGradient(x, y, 0, x, y, radius);
			halo.addColorStop(0, palette[0]);
			halo.addColorStop(1, palette[0] + '00');
			ctx.fillStyle = halo;
			ctx.globalAlpha = .42 * (1 - t) ** 4;
			ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);

			const count = radius > 20 ? 16 : 12;
			for (let i = 0; i < count; i++) {
				const angle = i * 2 * Math.PI / count + at * .073;
				const reach = radius * (.94 + .06 * Math.sin(i * 78)) * (i % 2 ? .71 : 1);
				const progress = Math.min(1, t * (1 + .16 * Math.sin(i * 16)));
				/** Drag slows the radial motion while gravity bends the tips down. */
				const position = (u: number): Point => {
					const distance = reach * (1 - Math.exp(-4.6 * u));
					return [x + Math.cos(angle) * distance, y + Math.sin(angle) * distance + 12 * u * u];
				};
				const tip = position(progress);
				const tail = position(Math.max(0, progress * .84 - .12));
				const alpha = (1 - progress ** 1.55) * (.87 + .13 * Math.sin(i * 5 + progress * 17));
				const color = palette[i % palette.length];
				stroke(tip, tail, 3.5, color, alpha * .09);
				stroke(tip, tail, 1.7 - progress * .65, color, alpha);
				stroke(tip, tip, 2.4 - progress, palette[1], alpha);
				if (i % 4 === 0) {
					const [a, b] = tip;
					const size = 3.6 * Math.max(0, Math.sin(progress * 5 + i * 1.8)) ** 4;
					stroke([a - size, b], [a + size, b], 1, color, alpha);
					stroke([a, b - size * 1.4], [a, b + size * 1.4], 1, color, alpha);
				}
			}
		}
		if (elapsed < LEVEL_SIGNAL_MS) frame = requestAnimationFrame(draw);
	};
	let frame = requestAnimationFrame(draw);
	return () => cancelAnimationFrame(frame);
}
