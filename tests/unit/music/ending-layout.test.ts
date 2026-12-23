import { describe, it, expect } from 'vitest';
import {
	planEndingPlacements,
	endingAlignTransform,
	endingAlignMatrix,
	endingGlyphTranslateDx,
	endingGlyphTranslate,
	endingLineArtTransform,
	rigidGlyphScreenSpanAfterTranslate,
	endingChordGroupNudge,
	endingLabelHookNudge,
	endingChordVerticalMatchDy,
	fitEndingChords,
	meanFinite,
	planStackedEndingRigidGlyphs,
	ENDING_LABEL_CHORD_MIN_GAP,
	ENDING_LABEL_HOOK_MIN_GAP,
	placeEndingSection,
	advanceEndingLayout,
	initialEndingLayoutState
} from '$lib/music/ending-layout';

describe('planEndingPlacements', () => {
	it('flows [1] inline after a partial system and stacks [2] with align flag', () => {
		const plan = planEndingPlacements(
			[
				{ bars: 2 },
				{ bars: 1, ending: 1 },
				{ bars: 1, ending: 2 },
				{ bars: 2 }
			],
			4
		);
		expect(plan[0]).toMatchObject({ startsNewLine: true, startColumn: 0 });
		expect(plan[1]).toMatchObject({
			startsNewLine: false,
			startColumn: 2,
			alignUnderFirstEnding: false
		});
		expect(plan[2]).toMatchObject({
			startsNewLine: true,
			startColumn: 0,
			alignUnderFirstEnding: true,
			alignToColumn: 2
		});
		expect(plan[3]).toMatchObject({ startsNewLine: true, startColumn: 0 });
	});

	it('does not request align when [1] already starts at the left margin', () => {
		const plan = planEndingPlacements(
			[
				{ bars: 4 },
				{ bars: 1, ending: 1 },
				{ bars: 1, ending: 2 }
			],
			4
		);
		expect(plan[1].startColumn).toBe(0);
		expect(plan[1].startsNewLine).toBe(true);
		expect(plan[2].alignUnderFirstEnding).toBe(false);
	});

	it('never invents pad columns for [2] (startColumn always 0)', () => {
		const plan = planEndingPlacements(
			[
				{ bars: 2 },
				{ bars: 2, ending: 1 },
				{ bars: 2, ending: 2 }
			],
			4
		);
		expect(plan[2].startColumn).toBe(0);
		expect(plan[2].alignUnderFirstEnding).toBe(true);
	});
});

describe('endingAlignTransform', () => {
	it('maps a full-width [2] onto a compact [1] span', () => {
		const t = endingAlignTransform({ x: 300, width: 120 }, { x: 40, width: 500 })!;
		expect(t.sx).toBeCloseTo(120 / 500, 5);
		expect(t.sx * 40 + t.tx).toBeCloseTo(300, 5);
		expect(t.sx * (40 + 500) + t.tx).toBeCloseTo(300 + 120, 5);
	});

	it('returns null when already aligned and same width', () => {
		expect(
			endingAlignTransform({ x: 100, width: 80 }, { x: 100, width: 80 })
		).toBeNull();
	});

	it('emits a valid SVG matrix string', () => {
		const t = endingAlignTransform({ x: 200, width: 100 }, { x: 50, width: 200 })!;
		expect(endingAlignMatrix(t)).toMatch(/^matrix\([-\d.]+ 0 0 1 [-\d.]+ 0\)$/);
	});

	it('never shifts a same-width [2] leftward, only rightward (translate-only guard)', () => {
		expect(endingAlignTransform({ x: 100, width: 100 }, { x: 300, width: 100 })).toBeNull();
		expect(endingAlignTransform({ x: 300, width: 100 }, { x: 100, width: 100 })).toEqual({ sx: 1, tx: 200 });
	});

	it('falls back to translate-only when the width ratio is pathological', () => {
		// A single-glyph [1] against a full-staff [2] would compress 50×.
		expect(endingAlignTransform({ x: 300, width: 10 }, { x: 40, width: 500 })).toEqual({ sx: 1, tx: 260 });
	});
});

describe('endingGlyphTranslate — no horizontal squash', () => {
	const first = { x: 300, width: 120 };
	const second = { x: 40, width: 500 };
	const xform = endingAlignTransform(first, second)!;

	it('maps centers under [1] without changing glyph size', () => {
		// A whole note at local cx=110 must land at sx*110+tx, width still 18.
		const localX = 100;
		const localW = 18;
		const cx = localX + localW / 2;
		const dx = endingGlyphTranslateDx(xform.sx, xform.tx, cx);
		const screenCx = cx + dx;
		expect(screenCx).toBeCloseTo(xform.sx * cx + xform.tx, 5);
		// Screen width == local width (pure translate, not scale).
		const span = rigidGlyphScreenSpanAfterTranslate(xform.sx, xform.tx, localX, localW);
		expect(span.right - span.left).toBeCloseTo(localW, 5);
		expect(span.right - span.left).toBeGreaterThan(xform.sx * localW * 2);
	});

	it('emits a translate(...) string or null', () => {
		expect(endingGlyphTranslate(1, 0, 100)).toBeNull();
		expect(endingGlyphTranslate(xform.sx, xform.tx, 200)).toMatch(/^translate\([-\d.]+,0\)$/);
	});
});

describe('endingLineArtTransform — line art follows the glyphs it joins (2026-10-25)', () => {
	// A full-staff [2] compressed onto a compact [1]: notes move by their centres.
	const xform = endingAlignTransform({ x: 300, width: 120 }, { x: 40, width: 500 })!;
	const head = { x: 200, width: 10 };
	const stemUp = head.x + head.width; // a stem-up beam end sits at the head's right
	/** How far the rigid pass moves a glyph with this box: by its centre. */
	const dxOf = (box: { x: number; width: number }) =>
		endingGlyphTranslateDx(xform.sx, xform.tx, box.x + box.width / 2);
	/** Where a scale-and-translate transform sends `x`. */
	const map = (t: { sx: number; tx: number }, x: number) => t.sx * x + t.tx;

	it('lands each end where the glyph under it went', () => {
		const last = { x: 260, width: 10 };
		const t = endingLineArtTransform(stemUp, last.x + last.width, dxOf(head), dxOf(last))!;
		expect(map(t, stemUp)).toBeCloseTo(stemUp + dxOf(head), 6);
		expect(map(t, last.x + last.width)).toBeCloseTo(last.x + last.width + dxOf(last), 6);
	});

	it('is what the volta matrix misses by: (1 − sx) × the end’s offset from its glyph’s centre', () => {
		// Before: beams kept no transform at all (abcjs draws `path.abcjs-beam-elem`,
		// never the `g.abcjs-beam` the pass selected), and the volta matrix alone
		// would leave a stem-up beam end half a notehead × (1 − sx) off its stem.
		const t = endingLineArtTransform(stemUp, 270, dxOf(head), dxOf({ x: 260, width: 10 }))!;
		const offset = stemUp - (head.x + head.width / 2);
		expect(map(t, stemUp) - map(xform, stemUp)).toBeCloseTo((1 - xform.sx) * offset, 6);
	});

	it('refuses a span too short to scale', () => {
		expect(endingLineArtTransform(100, 100.2, 0, 0)).toBeNull();
		expect(endingLineArtTransform(100, 90, 0, 0)).toBeNull();
	});
});

describe('planStackedEndingRigidGlyphs — stacked [2] invariants', () => {
	// A Train–like: compact inline [1], full-staff [2], "2" hard against first chord.
	const first = { x: 300, width: 120 };
	const second = { x: 40, width: 500 };
	const xform = endingAlignTransform(first, second)!;

	it('computes a compress+translate align (not identity)', () => {
		expect(xform.sx).toBeLessThan(0.5);
		expect(xform.sx * second.x + xform.tx).toBeCloseTo(first.x, 5);
	});

	it('keeps notehead / barline screen width equal to local width', () => {
		const note = rigidGlyphScreenSpanAfterTranslate(xform.sx, xform.tx, 120, 18);
		const bar = rigidGlyphScreenSpanAfterTranslate(xform.sx, xform.tx, 520, 3);
		expect(note.right - note.left).toBeCloseTo(18, 5);
		expect(bar.right - bar.left).toBeCloseTo(3, 5);
	});

	it('nudges the volta "2" clear of the left hook after path compression', () => {
		// Path hook at local x=40; digit near the hook. After sx≈0.24 the
		// full-size digit overlaps the hook unless labelExtraDx is applied.
		const hookLocalX = 40;
		const label = { x: 45, width: 14 };
		const plan = planStackedEndingRigidGlyphs(xform, label, [], hookLocalX);

		expect(plan.labelExtraDx).toBeGreaterThan(0);
		expect(plan.hookScreenX).toBeCloseTo(xform.sx * hookLocalX + xform.tx, 5);
		expect(plan.labelScreen).not.toBeNull();
		const gap = plan.labelScreen!.left - plan.hookScreenX!;
		expect(gap).toBeGreaterThanOrEqual(ENDING_LABEL_HOOK_MIN_GAP - 0.01);
	});

	it('nudges chords so the volta "2" and first chord do not overlap', () => {
		const label = { x: 45, width: 12 };
		const chords = [
			{ x: 50, width: 36 }, // A7 — would collide with "2"
			{ x: 280, width: 28 } // D7
		];
		const plan = planStackedEndingRigidGlyphs(xform, label, chords, 40);

		expect(plan.chordExtraDx).toBeGreaterThan(0);
		expect(plan.labelScreen).not.toBeNull();
		const gap = plan.chordScreens[0].left - plan.labelScreen!.right;
		expect(gap).toBeGreaterThanOrEqual(ENDING_LABEL_CHORD_MIN_GAP - 0.01);

		// Uniform nudge preserves inter-chord spacing.
		const raw0 = rigidGlyphScreenSpanAfterTranslate(
			xform.sx,
			xform.tx,
			chords[0].x,
			chords[0].width
		);
		const raw1 = rigidGlyphScreenSpanAfterTranslate(
			xform.sx,
			xform.tx,
			chords[1].x,
			chords[1].width
		);
		expect(plan.chordScreens[1].left - plan.chordScreens[0].left).toBeCloseTo(
			raw1.left - raw0.left,
			5
		);
	});

	it('does not nudge when the first chord is already clear of the label', () => {
		const plan = planStackedEndingRigidGlyphs(
			xform,
			{ x: 45, width: 12 },
			[
				{ x: 200, width: 36 },
				{ x: 350, width: 28 }
			]
		);
		expect(plan.chordExtraDx).toBe(0);
	});
});

describe('endingLabelHookNudge', () => {
	it('returns 0 when the digit already clears the hook', () => {
		expect(endingLabelHookNudge(100, 110, 5)).toBe(0);
	});

	it('returns the deficit when the digit sits on the hook', () => {
		// Hook at 100; digit left at 98; need 100+5-98 = 7
		expect(endingLabelHookNudge(100, 98, 5)).toBe(7);
	});
});

describe('endingChordVerticalMatchDy', () => {
	it('drops [2] when it sits higher above the staff than [1]', () => {
		// [1] gap 20, [2] gap 32 → need +12 to drop [2]
		expect(endingChordVerticalMatchDy(20, 32)).toBe(12);
	});

	it('does not raise [2] when it is already lower than [1]', () => {
		expect(endingChordVerticalMatchDy(30, 20)).toBe(0);
	});

	it('ignores sub-pixel noise', () => {
		expect(endingChordVerticalMatchDy(20, 20.3)).toBe(0);
	});
});

describe('meanFinite', () => {
	it('averages finite values and skips non-finite', () => {
		expect(meanFinite([10, 20, Number.NaN])).toBe(15);
		expect(meanFinite([])).toBeNull();
	});
});

describe('endingChordGroupNudge', () => {
	it('returns 0 when chords already clear the label', () => {
		expect(
			endingChordGroupNudge({ left: 10, right: 20 }, [{ left: 30, right: 50 }], 6)
		).toBe(0);
	});

	it('returns the max deficit so the leftmost chord clears minGap', () => {
		expect(
			endingChordGroupNudge(
				{ left: 10, right: 20 },
				[
					{ left: 18, right: 50 },
					{ left: 80, right: 100 }
				],
				6
			)
		).toBe(8);
	});
});

describe('placeEndingSection / advanceEndingLayout state machine', () => {
	it('records endingOneColumn when [1] is inline', () => {
		let state = initialEndingLayoutState();
		let p = placeEndingSection({ bars: 2 }, null, state, 4);
		state = advanceEndingLayout({ bars: 2 }, p, state, 4);
		expect(state.prevEndColumn).toBe(2);

		p = placeEndingSection({ bars: 1, ending: 1 }, { bars: 2 }, state, 4);
		expect(p.startsNewLine).toBe(false);
		expect(p.startColumn).toBe(2);
		state = advanceEndingLayout({ bars: 1, ending: 1 }, p, state, 4);
		expect(state.endingOneColumn).toBe(2);

		p = placeEndingSection({ bars: 1, ending: 2 }, { bars: 1, ending: 1 }, state, 4);
		expect(p.alignUnderFirstEnding).toBe(true);
		expect(p.alignToColumn).toBe(2);
	});
});

describe('placeEndingSection / advanceEndingLayout — pickup bars', () => {
	it('a pickup-only section opens the first system but fills no column', () => {
		let state = initialEndingLayoutState();
		const pickup = { bars: 1, pickupBar: true };
		const p = placeEndingSection(pickup, null, state, 4);
		expect(p.startsNewLine).toBe(true);
		state = advanceEndingLayout(pickup, p, state, 4);
		// The old `bars % bpl === 0 → bpl` branch must not fire for zero columns.
		expect(state.prevEndColumn).toBe(0);
		expect(state.lineColumn).toBe(0);
	});

	it('the section after a pickup-only section continues its line from column 0', () => {
		let state = initialEndingLayoutState();
		const pickup = { bars: 1, pickupBar: true };
		state = advanceEndingLayout(pickup, placeEndingSection(pickup, null, state, 4), state, 4);
		const a = { bars: 8 };
		const p = placeEndingSection(a, pickup, state, 4);
		expect(p).toEqual({ startsNewLine: false, startColumn: 0, alignUnderFirstEnding: false });
		state = advanceEndingLayout(a, p, state, 4);
		expect(state.prevEndColumn).toBe(4);
	});

	it('an ordinary section after an ordinary section still opens a new system', () => {
		let state = initialEndingLayoutState();
		const a = { bars: 8 };
		state = advanceEndingLayout(a, placeEndingSection(a, null, state, 4), state, 4);
		expect(placeEndingSection({ bars: 8 }, a, state, 4).startsNewLine).toBe(true);
	});

	it('a labelled section whose first bar is the pickup counts one column fewer', () => {
		const state = initialEndingLayoutState();
		const a = { bars: 17, pickupBar: true }; // Amazing Grace: partial + 16 full
		const p = placeEndingSection(a, null, state, 4);
		expect(advanceEndingLayout(a, p, state, 4).prevEndColumn).toBe(4);
		const b = { bars: 6, pickupBar: true }; // partial + 5 full → last line holds 1
		expect(advanceEndingLayout(b, placeEndingSection(b, null, state, 4), state, 4).prevEndColumn).toBe(1);
	});
});

describe('fitEndingChords', () => {
	const rail = { left: 200, right: 300 };
	it('preserves a clear attack and moves only the crowded symbols off the right edge', () => {
		const chords = [{ left: 219, width: 24 }, { left: 258, width: 27 }, { left: 280, width: 21 }];
		expect(fitEndingChords(chords, rail, 211, 3)).toEqual([0, -12, -4]);
	});
	it('lets the separate digit lane sit above the first symbol on a narrow row', () => {
		const chords = [{ left: 225, width: 51 }, { left: 254, width: 43 }];
		expect(fitEndingChords(chords, rail, 211, 3)).toEqual([-23, 1]);
	});
});
