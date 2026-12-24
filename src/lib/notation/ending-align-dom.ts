/**
 * Post-render DOM alignment for stacked second endings.
 *
 * Extracted from NotationDisplay so the geometry can be unit-tested against
 * real SVG trees without mounting Svelte.
 *
 * Strategy (no more "scale everything then un-squash"):
 * - **Rigid glyphs** (notes, rests, bars, chords, decorations): pure
 *   `translate` so centers map under [1] but shapes stay full size.
 * - **Line art** (volta path, beams, slurs, ties, triplet brackets):
 *   `matrix(sx,0,0,1,tx,0)`. The volta takes the [1] span; the rest take the
 *   map that carries each end with the note it rests on.
 * - **Volta number text**: pure translate (never scaled) + extra inset so
 *   the digit clears the left hook after the path is compressed.
 * - **Chords**: pure translate + clearance past the (nudged) "2".
 * - Ending group is re-appended last so the "2" paints above chords.
 * - The pass RETURNS every transform it applied, keyed by staff wrapper,
 *   because the hit-zone / marker geometry is derived from abcjs's
 *   pre-alignment layout and has to be mapped through the same rule
 *   (`alignSystemLayouts` in abcjs-adapter) or it draws beside the music.
 */

import type { TuneSection } from '$lib/types/tune';
import {
	endingAlignTransform,
	endingAlignMatrix,
	endingGlyphTranslateDx,
	endingLineArtTransform,
	planStackedEndingRigidGlyphs,
	endingChordVerticalMatchDy,
	fitEndingChords,
	meanFinite,
	ENDING_LABEL_CHORD_MIN_GAP,
	ENDING_LABEL_HOOK_MIN_GAP,
	type EndingAlignTransform
} from '$lib/music/ending-layout';

/**
 * How far (local units, about a notehead) a line-art end may sit from a note
 * or rest and still be taken to rest on it.
 */
const LINE_ART_GLYPH_REACH = 8;

/**
 * Slack (local units) for the barline that opens a stacked [2]: the
 * bracket's left hook stands on its right edge, so it sits exactly at the
 * threshold, and Firefox measures a thin barline narrower than Chromium does.
 */
const OPENING_BAR_SLACK = 2;

function prependTransform(el: Element, t: string): void {
	const prior = el.getAttribute('transform');
	el.setAttribute('transform', prior ? `${t} ${prior}` : t);
}

function localBox(
	el: SVGGraphicsElement
): { x: number; width: number; cx: number } | null {
	try {
		const b = el.getBBox();
		if (!Number.isFinite(b.x) || !Number.isFinite(b.width) || b.width < 0) return null;
		return { x: b.x, width: b.width, cx: b.x + b.width / 2 };
	} catch {
		return null;
	}
}

/** Convert a screen-pixel delta to layer-local user units via the CTM. */
function screenToLocal(
	layer: SVGGElement,
	needPx: number,
	axis: 'x' | 'y' = 'x'
): number {
	if (needPx <= 0.5) return 0;
	let scale = 1;
	try {
		const ctm = layer.getScreenCTM();
		if (ctm) {
			const s = axis === 'y' ? ctm.d : ctm.a;
			if (Number.isFinite(s) && Math.abs(s) > 1e-6) scale = s;
		}
	} catch {
		scale = 1;
	}
	const local = needPx / scale;
	return local > 0.5 ? local : 0;
}

/** One stacked [2] whose glyphs this pass moved, and the map it applied. */
export interface AppliedEndingAlignment {
	/** The [2] system's `g.abcjs-staff-wrapper`. */
	wrapper: Element;
	transform: EndingAlignTransform;
}

/**
 * Align every stacked [2] under its preceding [1] inside `container`.
 * Mutates the SVG DOM in place and returns the alignments it applied.
 */
export function alignStackedEndingsInContainer(container: ParentNode, leftMargin: readonly boolean[] = []): AppliedEndingAlignment[] {
	const applied: AppliedEndingAlignment[] = [];
	for (const svg of container.querySelectorAll('svg')) {
		applied.push(...alignStackedEndingsInSvg(svg, leftMargin));
	}
	return applied;
}

export function alignStackedEndingsInSvg(svg: Element, leftMargin: readonly boolean[] = []): AppliedEndingAlignment[] {
	const applied: AppliedEndingAlignment[] = [];
	const endings = [...svg.querySelectorAll<SVGGElement>('g.abcjs-ending')];
	type Labeled = { g: SVGGElement; label: string; x: number; width: number };
	const labeled: Labeled[] = [];
	for (const g of endings) {
		const label = (g.querySelector('text')?.textContent ?? '').trim();
		if (label !== '1' && label !== '2') continue;
		const box = localBox(g);
		if (!box || box.width < 1) continue;
		labeled.push({ g, label, x: box.x, width: box.width });
	}

	const secondEndings = labeled.filter(e => e.label === '2');
	for (let i = 0; i < labeled.length; i++) {
		if (labeled[i].label !== '1') continue;
		const second = labeled.slice(i + 1).find((e) => e.label === '2');
		if (!second || leftMargin[secondEndings.indexOf(second)]) continue;
		const first = labeled[i];
		const xform = endingAlignTransform(
			{ x: first.x, width: first.width },
			{ x: second.x, width: second.width }
		);
		if (!xform) continue;
		const moved = alignOneSecondEnding(second.g, first.g, xform, second.x);
		if (moved) applied.push(moved);
	}
	return applied;
}

/**
 * Move one stacked `[2]` ending's glyphs onto its `[1]`'s span: everything
 * from the `[2]` onward is gathered into an `abcjs-ending-align` layer, line
 * art (volta, beams, ties, slurs, triplet brackets) is stretched with its ends
 * anchored to the notes they join, and notes, rests, bars and chords are only
 * translated so they keep their size. Returns the wrapper and transform for
 * the zone builder, or null when there is nothing to move.
 */
function alignOneSecondEnding(
	endingG: SVGGElement,
	firstEndingG: SVGGElement,
	xform: EndingAlignTransform,
	secondLeftX: number
): AppliedEndingAlignment | null {
	const wrapper = endingG.closest('g.abcjs-staff-wrapper');
	if (!wrapper) return null;

	const threshold = secondLeftX - 0.5;
	// abcjs draws a beam as `path.abcjs-beam-elem` with no group around it.
	const selector =
		'g.abcjs-note, g.abcjs-rest, g.abcjs-bar, g.abcjs-ending, path.abcjs-beam-elem, g.abcjs-triplet, text.abcjs-chord, path.abcjs-slur, path.abcjs-tie, g.abcjs-decoration, g.abcjs-annotation';
	const nodes = [...wrapper.querySelectorAll<SVGGraphicsElement>(selector)];
	const roots = nodes.filter((n) => !nodes.some((o) => o !== n && o.contains(n)));
	const movers: SVGGraphicsElement[] = [];
	for (const el of roots) {
		const b = localBox(el);
		const slack = el.classList.contains('abcjs-bar') ? OPENING_BAR_SLACK : 0;
		if (!b || b.x + b.width < threshold - slack) continue;
		if (el.closest('.abcjs-clef, .abcjs-key-signature, .abcjs-time-signature')) continue;
		movers.push(el);
	}
	if (movers.length === 0) return null;

	const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
	layer.setAttribute('class', 'abcjs-ending-align');
	layer.setAttribute('data-ending-align', '2');
	// Layer itself is identity — per-element transforms do the work so we
	// never squash noteheads under a parent matrix.
	wrapper.insertBefore(layer, movers[0]);
	for (const el of movers) layer.appendChild(el);

	const { sx, tx } = xform;

	// Measure label / chords / hook **before** mutating transforms (local space).
	const labelText = layer.querySelector<SVGGraphicsElement>('g.abcjs-ending text');
	const chordEls = [...layer.querySelectorAll<SVGGraphicsElement>('text.abcjs-chord')];
	const labelBox = labelText ? localBox(labelText) : null;
	const chordBoxes = chordEls.map((el) => {
		const b = localBox(el);
		return b ? { x: b.x, width: b.width } : { x: 0, width: 0 };
	});
	// Left hook ≈ left edge of the ending path (pre-scale local coords).
	const endingPath = layer.querySelector<SVGGraphicsElement>('g.abcjs-ending path, g.abcjs-ending line');
	const hookLocalX = endingPath ? (localBox(endingPath)?.x ?? secondLeftX) : secondLeftX;

	const plan = planStackedEndingRigidGlyphs(
		xform,
		labelBox ? { x: labelBox.x, width: labelBox.width } : null,
		chordBoxes,
		hookLocalX
	);

	// ── Line art: horizontal scale is OK (paths, not noteheads) ─────────
	const lineArtSel =
		'g.abcjs-ending, path.abcjs-beam-elem, g.abcjs-triplet, path.abcjs-slur, path.abcjs-tie';
	const lineArt = [...layer.querySelectorAll<SVGGraphicsElement>(lineArtSel)].filter(
		(n, _, all) => !all.some((o) => o !== n && o.contains(n))
	);
	const matrix = endingAlignMatrix(xform);

	// Where each note and rest goes (the rigid pass below translates it by its
	// centre). A beam, tie or slur end that rests on one moves with it; under
	// the volta map alone a beam stopped short of its stems (2026-10-25).
	const glyphMoves = [...layer.querySelectorAll<SVGGraphicsElement>('g.abcjs-note, g.abcjs-rest')]
		.map((el) => localBox(el))
		.filter((b): b is NonNullable<typeof b> => b !== null)
		.map((b) => ({ x0: b.x, x1: b.x + b.width, dx: endingGlyphTranslateDx(sx, tx, b.cx) }));
	/** The x shift for a line-art end at `x`: the nearest note's or rest's move within reach, else the volta map. */
	const moveAt = (x: number): number => {
		let best: { gap: number; dx: number } | null = null;
		for (const g of glyphMoves) {
			const gap = x < g.x0 ? g.x0 - x : x > g.x1 ? x - g.x1 : 0;
			if (gap <= LINE_ART_GLYPH_REACH && (!best || gap < best.gap)) best = { gap, dx: g.dx };
		}
		// An end on no glyph (a tie running in from the line before) keeps the volta map.
		return best ? best.dx : (sx - 1) * x + tx;
	};
	/** The matrix that stretches `el` so both of its ends land where `moveAt` sends them. */
	const anchoredMatrix = (el: SVGGraphicsElement): string => {
		const b = localBox(el);
		const t = b ? endingLineArtTransform(b.x, b.x + b.width, moveAt(b.x), moveAt(b.x + b.width)) : null;
		return t ? endingAlignMatrix(t) : matrix;
	};
	for (const el of lineArt) {
		// Ending number text must NOT inherit the scale — handle separately.
		if (el.classList.contains('abcjs-ending')) {
			// Scale only the path/line children; leave the number text alone.
			for (const ink of el.querySelectorAll('path, line')) {
				prependTransform(ink, matrix);
				ink.setAttribute('vector-effect', 'non-scaling-stroke');
			}
			// Volta number: pure translate (full size) + hook-clearance inset.
			for (const text of el.querySelectorAll<SVGGraphicsElement>('text')) {
				const b = localBox(text);
				if (!b) continue;
				let dx = endingGlyphTranslateDx(sx, tx, b.cx);
				if (plan.labelExtraDx > 0.5) dx += plan.labelExtraDx;
				if (Math.abs(dx) >= 0.5) {
					prependTransform(text, `translate(${dx.toFixed(2)},0)`);
				}
			}
		} else if (el.classList.contains('abcjs-triplet')) {
			// The bracket follows the notes it spans; the number keeps its shape.
			for (const ink of el.querySelectorAll<SVGGraphicsElement>('path, line')) {
				prependTransform(ink, anchoredMatrix(ink));
				ink.setAttribute('vector-effect', 'non-scaling-stroke');
			}
			for (const text of el.querySelectorAll<SVGGraphicsElement>('text')) {
				const b = localBox(text);
				const dx = b ? endingGlyphTranslateDx(sx, tx, b.cx) : 0;
				if (Math.abs(dx) >= 0.5) prependTransform(text, `translate(${dx.toFixed(2)},0)`);
			}
		} else {
			prependTransform(el, anchoredMatrix(el));
			el.setAttribute('vector-effect', 'non-scaling-stroke');
		}
	}

	// ── Rigid glyphs: pure translate (size preserved) ───────────────────
	const rigidSel =
		'g.abcjs-note, g.abcjs-rest, g.abcjs-bar, text.abcjs-chord, g.abcjs-decoration, g.abcjs-annotation';
	const rigidNodes = [...layer.querySelectorAll<SVGGraphicsElement>(rigidSel)];
	const rigidRoots = rigidNodes.filter(
		(n) => !rigidNodes.some((o) => o !== n && o.contains(n))
	);

	for (const el of rigidRoots) {
		const b = localBox(el);
		if (!b) continue;
		let dx = endingGlyphTranslateDx(sx, tx, b.cx);
		const cls = el.getAttribute('class') ?? '';
		const isChord = cls.includes('abcjs-chord') || cls.split(/\s+/).includes('chord');
		if (isChord && plan.chordExtraDx > 0.5) dx += plan.chordExtraDx;
		if (Math.abs(dx) < 0.5) continue;
		prependTransform(el, `translate(${dx.toFixed(2)},0)`);
	}

	// Paint volta (hooks + "2") above chords so the number is never buried.
	const endingEl = layer.querySelector('g.abcjs-ending');
	if (endingEl) layer.appendChild(endingEl);

	// Screen-space cleanup: fonts / CTM can still leave a hair of overlap.
	clearLabelFromEndingHook(layer);
	clearChordsFromEndingLabel(layer);
	// Drop [2] chords to the same height above the staff as [1]'s chord row.
	matchSecondEndingChordHeight(firstEndingG, layer);

	return { wrapper, transform: xform };
}

/**
 * Chords on a short stacked-[2] system often sit higher than the inline [1]
 * row (abcjs's per-system anchor). Match mean gap-above-staff so the stacked
 * endings share one chord baseline.
 */
function matchSecondEndingChordHeight(
	firstEndingG: SVGGElement,
	layer: SVGGElement
): void {
	const firstWrapper = firstEndingG.closest('g.abcjs-staff-wrapper');
	const secondWrapper = layer.closest('g.abcjs-staff-wrapper');
	if (!firstWrapper || !secondWrapper) return;

	const firstStaff = firstWrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
	const secondStaff = secondWrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
	if (!firstStaff || !secondStaff) return;

	let firstEndingBox: DOMRect;
	try {
		firstEndingBox = firstEndingG.getBoundingClientRect();
	} catch {
		return;
	}

	// [1] chords whose ink overlaps the first-ending bracket's x-span.
	const firstChords = [
		...firstWrapper.querySelectorAll<SVGGraphicsElement>('text.abcjs-chord')
	].filter((c) => {
		try {
			const r = c.getBoundingClientRect();
			return r.right > firstEndingBox.left - 2 && r.left < firstEndingBox.right + 2;
		} catch {
			return false;
		}
	});
	const secondChords = [
		...layer.querySelectorAll<SVGGraphicsElement>('text.abcjs-chord')
	];
	if (firstChords.length === 0 || secondChords.length === 0) return;

	const gapAbove = (staff: Element, chord: Element): number | null => {
		try {
			const st = staff.getBoundingClientRect().top;
			const ct = chord.getBoundingClientRect().top;
			if (!Number.isFinite(st) || !Number.isFinite(ct)) return null;
			return st - ct; // + = chord above staff
		} catch {
			return null;
		}
	};

	const firstGap = meanFinite(
		firstChords.map((c) => gapAbove(firstStaff, c)).filter((v): v is number => v !== null)
	);
	const secondGap = meanFinite(
		secondChords.map((c) => gapAbove(secondStaff, c)).filter((v): v is number => v !== null)
	);
	if (firstGap === null || secondGap === null) return;

	const needPx = endingChordVerticalMatchDy(firstGap, secondGap);
	const localDy = screenToLocal(layer, needPx, 'y');
	if (localDy <= 0) return;
	const t = `translate(0,${localDy.toFixed(2)})`;
	for (const c of secondChords) prependTransform(c, t);
}

/**
 * Push the volta number right of the left hook if the compressed path left
 * the full-size digit sitting on the bracket.
 */
function clearLabelFromEndingHook(layer: SVGGElement): void {
	const ending = layer.querySelector<SVGGElement>('g.abcjs-ending');
	const labelEl = ending?.querySelector<SVGGraphicsElement>('text');
	const pathEl = ending?.querySelector<SVGGraphicsElement>('path, line');
	if (!labelEl || !pathEl) return;

	let hookLeft: number;
	let labelLeft: number;
	try {
		hookLeft = pathEl.getBoundingClientRect().left;
		labelLeft = labelEl.getBoundingClientRect().left;
	} catch {
		return;
	}
	if (!Number.isFinite(hookLeft) || !Number.isFinite(labelLeft)) return;

	const needPx = hookLeft + ENDING_LABEL_HOOK_MIN_GAP - labelLeft;
	const localDx = screenToLocal(layer, needPx, 'x');
	if (localDx <= 0) return;
	prependTransform(labelEl, `translate(${localDx.toFixed(2)},0)`);
}

/**
 * After transforms are applied, ensure every chord in the layer sits to the
 * right of the volta number with {@link ENDING_LABEL_CHORD_MIN_GAP} in screen
 * pixels (converted to local user units via the layer CTM).
 */
function clearChordsFromEndingLabel(layer: SVGGElement): void {
	const labelEl = layer.querySelector<SVGGraphicsElement>('g.abcjs-ending text');
	if (!labelEl) return;
	const chords = [...layer.querySelectorAll<SVGGraphicsElement>('text.abcjs-chord')];
	if (chords.length === 0) return;

	let labelRight: number;
	try {
		labelRight = labelEl.getBoundingClientRect().right;
	} catch {
		return;
	}
	if (!Number.isFinite(labelRight)) return;

	let needPx = 0;
	for (const c of chords) {
		try {
			const left = c.getBoundingClientRect().left;
			if (!Number.isFinite(left)) continue;
			const n = labelRight + ENDING_LABEL_CHORD_MIN_GAP - left;
			if (n > needPx) needPx = n;
		} catch {
			/* skip */
		}
	}
	const localDx = screenToLocal(layer, needPx, 'x');
	if (localDx <= 0) return;
	const t = `translate(${localDx.toFixed(2)},0)`;
	for (const c of chords) prependTransform(c, t);
}


// abcjs draws a new, unlabelled group when an ending crosses a system break.
// Only the numbered groups consume sections in either layout pass.
function numberedEndingGroups(container: ParentNode): SVGGElement[] {
	return [...container.querySelectorAll<SVGGElement>('g.abcjs-ending')].filter((group: SVGGElement): boolean =>
		/^[12]$/.test((group.querySelector('text')?.textContent ?? '').trim()));
}

/** Preserve a measured manuscript volta after any stacked-ending transforms.
 * The lower end of the opening hook stays on the native engraving's baseline. */
export function applyPrintedEndingBrackets(container: ParentNode, sections: TuneSection[]): void {
	const numbered = sections.filter(section => section.ending);
	if (!numbered.some(section => section.printedEndingBracket)) return;
	const groups = numberedEndingGroups(container);
	if (groups.length !== numbered.length) return;
	for (const [i, group] of groups.entries()) {
		const bracket = numbered[i].printedEndingBracket;
		const label = group.querySelector<SVGTextElement>('text');
		const path = group.querySelector<SVGPathElement>('path');
		const staff = group.closest('.abcjs-staff-wrapper')?.querySelector<SVGGElement>('.abcjs-staff');
		if (!bracket || !path || !staff || label?.textContent?.trim() !== String(numbered[i].ending)) continue;
		const lines = staff.querySelectorAll<SVGGraphicsElement>('path, line');
		if (lines.length !== 5) continue;
		const staffHeight = lines[4].getBBox().y - lines[0].getBBox().y;
		const spacing = staffHeight * (staff.getScreenCTM()?.d ?? 0) / 4;
		const transform = path.getScreenCTM();
		if (!transform || spacing <= 0 || transform.a <= 0 || transform.d <= 0) continue;
		const box = path.getBBox();
		const width = Math.min(box.width, bracket.width * spacing / transform.a);
		const height = bracket.height * spacing / transform.d;
		const bottom = box.y + box.height;
		const top = bottom - height;
		path.setAttribute('d', `M ${box.x} ${bottom} V ${top} h ${width}`);
		path.setAttribute('fill', 'none');
		prependTransform(label, `translate(0,${top - box.y})`);
	}
}

/** Add the two curved wings to a repeat only when both were visible in the
 * source. Match printed starts and ends independently to abcjs's dotted bars. */
export function applyPrintedRepeatWings(container: ParentNode, sections: TuneSection[]): void {
	if (!sections.some(section => section.repeatWings)) return;
	type Repeat = { group: SVGGElement; stroke: DOMRect };
	const starts: Repeat[] = [];
	const ends: Repeat[] = [];
	for (const bar of container.querySelectorAll<SVGGElement>('g.abcjs-bar.abcjs-v0')) {
		const dots = bar.querySelectorAll<SVGPathElement>('path[data-name="dots.dot"]');
		if (!dots.length) continue;
		const strokes = [...bar.querySelectorAll<SVGGraphicsElement>('[data-name="bar"]')];
		const thick = strokes.reduce<DOMRect | undefined>((best, path) => {
			let box = path.getBBox();
			// abcjs draws vertical strokes as centered SVG lines in Firefox.
			// Their geometric boxes have zero width and omit the painted stroke.
			if (path.localName === 'line') {
				const width = Number(path.getAttribute('stroke-width'));
				box = new DOMRect(box.x - width / 2, box.y, width, box.height);
			}
			return !best || box.width > best.width ? box : best;
		}, undefined);
		if (!thick) continue;
		const centers = [...dots].map(dot => dot.getBBox().x);
		if (centers.some(x => x > thick.x + thick.width)) starts.push({ group: bar, stroke: thick });
		if (centers.some(x => x < thick.x)) ends.push({ group: bar, stroke: thick });
	}
	for (const side of [1, -1] as const) {
		const bars = side === 1 ? starts : ends;
		const written = sections.filter(section => side === 1 ? section.repeatStart : section.repeatEnd);
		if (bars.length !== written.length) continue;
		for (const [i, { group, stroke }] of bars.entries()) {
			const wings = written[i].repeatWings;
			if (wings !== 'both' && wings !== (side === 1 ? 'start' : 'end')) continue;
			const space = stroke.height / 4;
			const x = side === 1 ? stroke.x : stroke.x + stroke.width;
			const tip = x + side * 1.7 * space;
			const base = x + side * (stroke.width + 0.5 * space);
			const halves = [-1, 1].map(vertical => {
				const y = vertical === -1 ? stroke.y : stroke.y + stroke.height;
				return `M${x} ${y} Q${x + side * space} ${y} ${tip} ${y + vertical * 1.8 * space} ` +
					`Q${tip} ${y + vertical * 0.4 * space} ${base} ${y} Z`;
			});
			const ink = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			ink.setAttribute('class', 'tune-repeat-wings');
			ink.setAttribute('d', halves.join(' '));
			ink.setAttribute('fill', 'currentColor');
			group.append(ink);
		}
	}
}

/** Use the final, unscaled chord widths. The stacked system has been compressed
 * horizontally, so a rightward nudge past the number can overflow the staff.
 * Move only the symbols which need clearance, working back from the closing bar.
 * The label has its own vertical lane when the horizontal room is exhausted. */
export function clearEndingChords(container: ParentNode, sections: TuneSection[]): void {
	const numbered = sections.filter(s => s.ending);
	const endings = numberedEndingGroups(container);
	if (endings.length !== numbered.length) return;
	for (const [i, ending] of endings.entries()) {
		if (numbered[i]?.printedEndingBracket) continue;
		const path = ending.querySelector<SVGGraphicsElement>('path, line');
		const label = ending.querySelector('text');
		const row = ending.closest('g.abcjs-staff-wrapper');
		const scale = ending.getScreenCTM()?.a;
		if (!row || !path || !label || !scale) continue;
		const rail = path.getBoundingClientRect();
		const layer = ending.closest('g.abcjs-ending-align');
		const chords = [...(layer ?? row).querySelectorAll<SVGTextElement>('text.abcjs-chord')]
			.map(el => ({ el, box: el.getBoundingClientRect() }));
		if (!chords.length) continue;
		const top = Math.min(...chords.map(c => c.box.top));
		const digit = label.getBoundingClientRect();
		// Keep half a staff space free below the deeper of the hook and number.
		const depth = Math.max(rail.height, digit.height);
		const rise = (top - rail.top - depth) / scale - 4;
		const dy = (rail.top + depth - digit.bottom) / scale;
		prependTransform(label, `translate(0,${dy})`);
		prependTransform(ending, `translate(0,${rise})`);
		if (!layer) continue;
		const shifts = fitEndingChords(
			chords.map(c => c.box), rail, digit.right, 3 * scale
		);
		chords.forEach(({ el }, j) => {
			if (Math.abs(shifts[j]) > 0.01) prependTransform(el, `translate(${shifts[j] / scale},0)`);
		});
	}
}
