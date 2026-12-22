/**
 * Tests for the lick-practice state module's lookahead and super-phrase
 * builder. These verify the math used to schedule continuous and
 * call-response practice sessions across all 12 keys.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// localStorage stub — the lead-sheet pass cases seed unlock counts and
// rolling scores through the persistence store.
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: vi.fn((key: string) => store.get(key) ?? null),
	setItem: vi.fn((key: string, val: string) => store.set(key, val)),
	removeItem: vi.fn((key: string) => store.delete(key)),
	key: vi.fn((i: number) => [...store.keys()][i] ?? null),
	get length() {
		return store.size;
	},
	clear: vi.fn(() => store.clear())
});

import {
	lickPractice,
	getPlannedKey,
	buildLickSuperPhrase,
	getKeyBars,
	getLickCycle,
	getKeyPasses,
	getKeyPauses,
	getLickBars,
	getProgressionBars,
	getCurrentHarmony,
	advance,
	startInterLickTransition,
	recordKeyAttempt
} from '$lib/state/lick-practice.svelte';
import { cyclePositionAt, planCycleWindows, LEAD_SHEET_PASSES, LEAD_SHEET_PAUSE_BARS } from '$lib/state/lick-practice-rotation';
import { bumpUnlockedKeyCount, updateKeyProgress } from '$lib/persistence/lick-practice-store';
import type { Phrase } from '$lib/types/music';
import type { LickPracticePlanItem } from '$lib/types/lick-practice';
import { fractionToFloat } from '$lib/music/intervals';
import type { Score } from '$lib/types/scoring';

// Use the real lick library — short-ii-V-maj-001 is a 1-bar lick
// curated against a 2-bar progression template.
const SHORT_LICK_ID = 'short-ii-V-maj-001';

function plan(...items: Array<{ id: string; keys: string[] }>): LickPracticePlanItem[] {
	return items.map((item, idx) => ({
		phraseId: item.id,
		phraseName: item.id,
		phraseNumber: idx + 1,
		category: 'short-ii-V-I-major' as const,
		keys: item.keys as LickPracticePlanItem['keys'],
		progressionType: lickPractice.config.progressionType
	}));
}

beforeEach(() => {
	store.clear();
	lickPractice.progress = {};
	lickPractice.config.progressionType = 'ii-V-I-major';
	lickPractice.config.practiceMode = 'continuous';
	lickPractice.currentLickIndex = 0;
	lickPractice.currentKeyIndex = 0;
	lickPractice.currentTempo = 100;
	lickPractice.keyResults = [];
	lickPractice.allAttempts = [];
	lickPractice.plan = [];
	lickPractice.mode = 'standard';
	lickPractice.demoNextCycle = true;
});

describe('getPlannedKey lookahead', () => {
	it('returns null when plan is empty', () => {
		expect(getPlannedKey(0)).toBeNull();
		expect(getPlannedKey(1)).toBeNull();
	});

	it('returns the current key for offset 0', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb'] });
		const result = getPlannedKey(0);
		expect(result?.lickIndex).toBe(0);
		expect(result?.keyIndex).toBe(0);
		expect(result?.key).toBe('C');
		expect(result?.lickId).toBe(SHORT_LICK_ID);
	});

	it('returns the next key for offset 1', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb'] });
		const result = getPlannedKey(1);
		expect(result?.keyIndex).toBe(1);
		expect(result?.key).toBe('F');
	});

	it('crosses lick boundaries when looking ahead past the end of the current lick', () => {
		lickPractice.plan = plan(
			{ id: SHORT_LICK_ID, keys: ['C', 'F'] },
			{ id: SHORT_LICK_ID, keys: ['G', 'D'] }
		);
		// At lick 0, key 1 (F): offset 1 should be lick 1, key 0 (G)
		lickPractice.currentKeyIndex = 1;
		const next = getPlannedKey(1);
		expect(next?.lickIndex).toBe(1);
		expect(next?.keyIndex).toBe(0);
		expect(next?.key).toBe('G');

		// offset 2 should be lick 1, key 1 (D)
		const afterNext = getPlannedKey(2);
		expect(afterNext?.lickIndex).toBe(1);
		expect(afterNext?.keyIndex).toBe(1);
		expect(afterNext?.key).toBe('D');
	});

	it('returns null when looking ahead past the end of the plan', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C'] });
		expect(getPlannedKey(1)).toBeNull();
		expect(getPlannedKey(5)).toBeNull();
	});

	it('the planned key carries the transposed harmony for its target key', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['F'] });
		const result = getPlannedKey(0);
		expect(result?.harmony.length).toBeGreaterThan(0);
		// ii-V-I in F → Gm7 (the ii) should be the first chord
		expect(result?.harmony[0].chord.root).toBe('G');
		expect(result?.harmony[0].chord.quality).toBe('min7');
	});
});

describe('getPlannedKey offsets', () => {
	it('returns the current, next and after-next planned keys', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb', 'Eb'] });
		expect(getPlannedKey(0)?.key).toBe('C');
		expect(getPlannedKey(1)?.key).toBe('F');
		expect(getPlannedKey(2)?.key).toBe('Bb');
	});

	it('returns null past the end of the plan', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C'] });
		expect(getPlannedKey(0)?.key).toBe('C');
		expect(getPlannedKey(1)).toBeNull();
		expect(getPlannedKey(2)).toBeNull();
	});
});

describe('getKeyBars and getProgressionBars', () => {
	it('continuous mode: keyBars equals progressionBars', () => {
		lickPractice.config.practiceMode = 'continuous';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C'] });
		// ii-V-I-major progression is 2 bars
		expect(getProgressionBars()).toBe(2);
		expect(getKeyBars()).toBe(2);
	});

	it('call-response mode: keyBars equals 2 × progressionBars', () => {
		lickPractice.config.practiceMode = 'call-response';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C'] });
		expect(getProgressionBars()).toBe(2);
		expect(getKeyBars()).toBe(4);
	});
});

describe('buildLickSuperPhrase — continuous mode', () => {
	// Continuous mode prepends a demo cycle (1 progression's worth of bars
	// where the app plays the lick in keys[0]) before the 12 user keys.
	// For a 3-key plan on a 2-bar progression that means:
	//   - 1 demo segment-set at offset [0, 2)
	//   - 3 user segment-sets at offsets [2, 4), [4, 6), [6, 8)
	// Plus the demo's melody notes (the lick transposed to keys[0]).

	beforeEach(() => {
		lickPractice.config.practiceMode = 'continuous';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb'] });
	});

	it('returns null for an out-of-range lick index', () => {
		expect(buildLickSuperPhrase(99)).toBeNull();
	});

	it('emits the demo notes (the lick transposed to keys[0]) — exactly once', () => {
		const sp = buildLickSuperPhrase(0);
		// short-ii-V-maj-001 has 4 notes; the demo plays them once and the
		// 12 user keys do NOT add any further notes (the user plays them).
		expect(sp?.notes.length).toBe(4);
	});

	it('demo notes are at the start of the phrase (offset < 1 bar)', () => {
		const sp = buildLickSuperPhrase(0);
		for (const note of sp!.notes) {
			expect(fractionToFloat(note.offset)).toBeLessThan(1);
		}
	});

	it('concatenates harmony for the demo + all keys', () => {
		const sp = buildLickSuperPhrase(0);
		// (1 demo + 3 keys) × 3 segments per ii-V-I-major progression = 12 segments
		expect(sp?.harmony.length).toBe(12);
	});

	it('demo segment is the first key (C → Dm7) at offset 0', () => {
		const sp = buildLickSuperPhrase(0);
		expect(fractionToFloat(sp!.harmony[0].startOffset)).toBe(0);
		expect(sp!.harmony[0].chord.root).toBe('D'); // ii of C = Dm7
	});

	it('user-key 0 starts at progressionBars (offset 2 for a 2-bar progression)', () => {
		const sp = buildLickSuperPhrase(0);
		const segsPerKey = 3;
		const progressionBars = 2;
		// segments[0..2] are the demo (key C). segments[3] is the start
		// of user key 0 (also C, since keys[0] = 'C'), shifted by demoBars.
		expect(fractionToFloat(sp!.harmony[segsPerKey].startOffset)).toBe(progressionBars);
		expect(sp!.harmony[segsPerKey].chord.root).toBe('D');
	});

	it('each user key transposes the chord roots correctly', () => {
		const sp = buildLickSuperPhrase(0);
		const segsPerKey = 3;
		// Demo (key C): segments[0..2] = Dm7 G7 Cmaj7
		expect(sp!.harmony[0].chord.root).toBe('D');
		// User key 0 = C → ii-V-I = Dm7 G7 Cmaj7
		expect(sp!.harmony[segsPerKey].chord.root).toBe('D');
		// User key 1 = F → Gm7 C7 Fmaj7
		expect(sp!.harmony[segsPerKey * 2].chord.root).toBe('G');
		// User key 2 = Bb → Cm7 F7 Bbmaj7
		expect(sp!.harmony[segsPerKey * 3].chord.root).toBe('C');
	});

	it('total span equals (1 demo + keys.length) × progressionBars', () => {
		const sp = buildLickSuperPhrase(0);
		// (1 demo + 3 user keys) × 2 bars = 8 bars
		const lastSeg = sp!.harmony[sp!.harmony.length - 1];
		const endOffset =
			fractionToFloat(lastSeg.startOffset) + fractionToFloat(lastSeg.duration);
		expect(endOffset).toBe(8);
	});

	it('reports total length in difficulty.lengthBars', () => {
		const sp = buildLickSuperPhrase(0);
		// 3 user keys × 2 bars + 2 demo bars = 8
		expect(sp?.difficulty.lengthBars).toBe(8);
	});
});

describe('buildLickSuperPhrase — lead-sheet passes', () => {
	// Three keys unlocked from C: C, G, F — F is the newest. The plan runs
	// [C, F, Bb]; F under the floor reveals and gets LEAD_SHEET_PASSES windows.
	beforeEach(() => {
		lickPractice.config.sessionType = 'focused';
		bumpUnlockedKeyCount(lickPractice.progress, SHORT_LICK_ID);
		bumpUnlockedKeyCount(lickPractice.progress, SHORT_LICK_ID);
		lickPractice.progress = updateKeyProgress(lickPractice.progress, SHORT_LICK_ID, 'F', {
			lastPracticedAt: 1,
			rollingScore: 0.5
		});
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb'] });
	});

	/** Segments starting at whole-note offset `bar` (bars, in 4/4). */
	function startsAt(sp: Phrase, bar: number) {
		return sp.harmony.filter((seg) => fractionToFloat(seg.startOffset) === bar);
	}

	it('lays the revealed key\'s harmony once per pass, in consecutive slots after its reading pause', () => {
		expect(getKeyPasses(0)).toEqual([1, LEAD_SHEET_PASSES, 1]);
		expect(getKeyPauses(0)).toEqual([0, LEAD_SHEET_PAUSE_BARS, 0]);
		const sp = buildLickSuperPhrase(0)!;
		// demo C @0, C @2, reading pause 4–6, F @6 @8 @10, Bb @12.
		// ii of C = D, ii of F = G (three times), ii of Bb = C.
		expect(startsAt(sp, 0)[0].chord).toEqual({ root: 'D', quality: 'min7' });
		expect(startsAt(sp, 2)[0].chord).toEqual({ root: 'D', quality: 'min7' });
		for (const bar of [6, 8, 10]) {
			expect(startsAt(sp, bar)[0].chord).toEqual({ root: 'G', quality: 'min7' });
			// A full lick slot, not a pause bar: the ii lasts half a bar, the I a bar.
			expect(fractionToFloat(startsAt(sp, bar + 1)[0].duration)).toBe(1);
		}
		expect(startsAt(sp, 12)[0].chord).toEqual({ root: 'C', quality: 'min7' });
	});

	it('joins Daily sheet passes directly to the preceding key', () => {
		lickPractice.config.sessionType = 'daily';
		expect(getKeyPasses(0)).toEqual([1, 3, 1]);
		expect(getKeyPauses(0)).toEqual([0, 0, 0]);
		const sp = buildLickSuperPhrase(0)!;
		for (const bar of [4, 6, 8]) {
			expect(startsAt(sp, bar)[0].chord).toEqual({ root: 'G', quality: 'min7' });
		}
		expect(startsAt(sp, 10)[0].chord).toEqual({ root: 'C', quality: 'min7' });
		expect(sp.difficulty.lengthBars).toBe(12);
	});

	it('fills the reading pause with the band vamping a ii-V into the revealed key', () => {
		// Two bars of | Gm7 C7 | Gm7 C7 | before the F slot — the cycle-join
		// turnaround, repeated: "vamp till ready".
		const sp = buildLickSuperPhrase(0)!;
		const pause = sp.harmony.filter((seg) => {
			const at = fractionToFloat(seg.startOffset);
			return at >= 4 && at < 6;
		});
		expect(
			pause.map((seg) => [
				fractionToFloat(seg.startOffset),
				seg.chord.root,
				seg.chord.quality,
				fractionToFloat(seg.duration)
			])
		).toEqual([
			[4, 'G', 'min7', 0.5],
			[4.5, 'C', '7', 0.5],
			[5, 'G', 'min7', 0.5],
			[5.5, 'C', '7', 0.5]
		]);
		// Harmony stays in playing order for the backing engine.
		const offsets = sp.harmony.map((seg) => fractionToFloat(seg.startOffset));
		expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
	});

	it('extends the total length by the extra passes and the pause', () => {
		const sp = buildLickSuperPhrase(0)!;
		// 2 demo + 2 (C) + 2 (pause) + 3 × 2 (F) + 2 (Bb) = 14 bars
		expect(sp.difficulty.lengthBars).toBe(14);
	});

	it('still plays the demo exactly once', () => {
		expect(buildLickSuperPhrase(0)!.notes.length).toBe(4);
	});

	it('inserts no pause when the revealed key opens the cycle — the demo heralds it', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['F', 'C', 'Bb'] });
		expect(getKeyPauses(0)).toEqual([0, 0, 0]);
		const sp = buildLickSuperPhrase(0)!;
		// demo F @0, F @2 @4 @6, C @8, Bb @10 — six lick slots of three
		// segments and nothing else: no vamp bars anywhere.
		expect(sp.difficulty.lengthBars).toBe(12);
		expect(sp.harmony.length).toBe(6 * 3);
		expect(startsAt(sp, 2)[0].chord).toEqual({ root: 'G', quality: 'min7' });
		expect(startsAt(sp, 8)[0].chord).toEqual({ root: 'D', quality: 'min7' });
	});

	it('starts a no-demo Deep sheet cycle directly with the first of three passes', () => {
		// A deep-practice refill cycle: F just cleared but is still under the
		// floor, so it is revealed AND at the head of a cycle that never demos.
		// Its sheet is already visible; the cycle needs no sheet-only vamp.
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['F', 'C', 'Bb'] });
		lickPractice.mode = 'single-lick';
		lickPractice.demoNextCycle = false;
		expect(getKeyPauses(0)).toEqual([0, 0, 0]);
		const sp = buildLickSuperPhrase(0)!;
		// F @0 @2 @4, C @6, Bb @8 — no demo notes or sheet-preparation bars.
		expect(sp.notes).toHaveLength(0);
		expect(sp.difficulty.lengthBars).toBe(10);
		expect(sp.harmony.length).toBe(5 * 3);
		expect(startsAt(sp, 0)[0].chord).toEqual({ root: 'G', quality: 'min7' });
		expect(startsAt(sp, 6)[0].chord).toEqual({ root: 'D', quality: 'min7' });
		expect(startsAt(sp, 2)[0].chord).toEqual({ root: 'G', quality: 'min7' });
		expect(fractionToFloat(startsAt(sp, 3)[0].duration)).toBe(1); // a lick slot, not a vamp bar
		expect(startsAt(sp, 8)[0].chord).toEqual({ root: 'C', quality: 'min7' });
	});
});

describe('buildLickSuperPhrase — call-response mode', () => {
	beforeEach(() => {
		lickPractice.config.practiceMode = 'call-response';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F'] });
	});

	it('emits melody notes for each key (the app plays the lick)', () => {
		const sp = buildLickSuperPhrase(0);
		// Each key gets the lick's notes once. short-ii-V-maj-001 has 4 notes.
		// 2 keys × 4 notes = 8 melody notes total
		expect(sp?.notes.length).toBe(8);
	});

	it('harmony spans the full keyBars (= 2 × progressionBars) per key', () => {
		const sp = buildLickSuperPhrase(0);
		// 3 segments × 2 (app + user halves) × 2 keys = 12 segments
		expect(sp?.harmony.length).toBe(12);
	});

	it('first key user-bars harmony starts at progressionBars', () => {
		const sp = buildLickSuperPhrase(0);
		// Key 0 app bars start at 0, user bars start at 2 (progressionBars)
		// The 3 app-bar segments come first, then the 3 user-bar segments.
		expect(fractionToFloat(sp!.harmony[3].startOffset)).toBe(2);
	});

	it('second key starts at 2 × progressionBars (not 1 × progressionBars)', () => {
		const sp = buildLickSuperPhrase(0);
		// Key 1 app bars start at 4 (= 1 × keyBars = 1 × 4)
		expect(fractionToFloat(sp!.harmony[6].startOffset)).toBe(4);
	});

	it('total span equals keys × 2 × progressionBars', () => {
		const sp = buildLickSuperPhrase(0);
		const lastSeg = sp!.harmony[sp!.harmony.length - 1];
		const endOffset =
			fractionToFloat(lastSeg.startOffset) + fractionToFloat(lastSeg.duration);
		// 2 keys × 4 bars (2 app + 2 user) = 8 bars
		expect(endOffset).toBe(8);
	});
});

describe('advance() — no retry logic', () => {
	beforeEach(() => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb'] });
		lickPractice.currentKeyIndex = 0;
	});

	it('always moves to the next key, regardless of pass/fail', () => {
		expect(advance()).toBe('next-key');
		expect(lickPractice.currentKeyIndex).toBe(1);

		expect(advance()).toBe('next-key');
		expect(lickPractice.currentKeyIndex).toBe(2);
	});

	it('returns end-of-lick when at the last key', () => {
		lickPractice.currentKeyIndex = 2;
		expect(advance()).toBe('end-of-lick');
		// currentKeyIndex stays at last key (the inter-lick transition resets it)
		expect(lickPractice.currentKeyIndex).toBe(2);
	});
});

describe('startInterLickTransition', () => {
	const fakeScore = (overall: number): Score => ({
		overall,
		pitchAccuracy: overall,
		rhythmAccuracy: overall,
		grade: 'good',
		noteResults: [],
		notesHit: 0,
		notesTotal: 0,
		timing: {
			meanOffsetMs: 0,
			medianOffsetMs: 0,
			stdDevMs: 0,
			latencyCorrectionMs: 0,
			perNoteOffsetMs: []
		}
	});

	it('archives keyResults and moves to the next lick', () => {
		lickPractice.plan = plan(
			{ id: SHORT_LICK_ID, keys: ['C'] },
			{ id: SHORT_LICK_ID, keys: ['F'] }
		);
		lickPractice.currentLickIndex = 0;
		lickPractice.currentKeyIndex = 0;
		recordKeyAttempt(fakeScore(0.5));

		expect(startInterLickTransition()).toBe('next-lick');
		expect(lickPractice.currentLickIndex).toBe(1);
		expect(lickPractice.currentKeyIndex).toBe(0);
		expect(lickPractice.allAttempts.length).toBe(1);
		expect(lickPractice.keyResults.length).toBe(0);
	});

	it('completes the session when on the last lick', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C'] });
		recordKeyAttempt(fakeScore(0.5));
		expect(startInterLickTransition()).toBe('complete');
		expect(lickPractice.phase).toBe('complete');
	});

	it('adjusts tempo based on average score (now always-on)', () => {
		lickPractice.plan = plan(
			{ id: SHORT_LICK_ID, keys: ['C', 'F'] },
			{ id: SHORT_LICK_ID, keys: ['G'] }
		);
		lickPractice.currentTempo = 100;
		recordKeyAttempt(fakeScore(0.5)); // C: weak
		lickPractice.currentKeyIndex = 1;
		recordKeyAttempt(fakeScore(0.9)); // F: proficient
		startInterLickTransition();
		// avg = 0.7 → -3 band; worstScore 0.5 also breaches the 0.75 floor,
		// so the floor caps the delta at min(0, -3) = -3. Tempo: 100 → 97.
		expect(lickPractice.currentTempo).toBe(97);
	});
});

// ─── Pickup-bar handling for the 3-bar major lick ────────────────────
//
// `major-chord-pickup-001` is a 3-bar lick (`lengthBars: 3`, `pickupBars: 1`):
// rests + a triplet pickup on beat 4 of lick bar 0, melodic bulk on lick bar 1,
// and a final note on beat 1 of lick bar 2. The engine shifts the
// `major-chord` category's base alignment left by `pickupBars` (clamped at
// `[0,1]`) so the pickup lands on the V chord wherever V exists; when the
// shifted lick wouldn't fit inside the progression cycle, the per-key window
// stretches and the progression's last chord sustains through the tail.

const PICKUP_LICK_ID = 'major-chord-pickup-001';

function planMajorChord(...items: Array<{ id: string; keys: string[] }>): LickPracticePlanItem[] {
	return items.map((item, idx) => ({
		phraseId: item.id,
		phraseName: item.id,
		phraseNumber: idx + 1,
		category: 'major-chord' as const,
		keys: item.keys as LickPracticePlanItem['keys'],
		progressionType: lickPractice.config.progressionType
	}));
}

describe('3-bar pickup major lick over major-vamp', () => {
	beforeEach(() => {
		lickPractice.config.progressionType = 'major-vamp';
		lickPractice.config.practiceMode = 'continuous';
		lickPractice.plan = planMajorChord({ id: PICKUP_LICK_ID, keys: ['C'] });
	});

	it('getKeyBars stretches to fit the 3-bar lick (progressionBars 2 → keyBars 3)', () => {
		expect(getProgressionBars()).toBe(2);
		expect(getKeyBars()).toBe(3);
	});

	it('super-phrase total span = (1 demo + 1 user) × 3 bars = 6', () => {
		const sp = buildLickSuperPhrase(0);
		const lastSeg = sp!.harmony[sp!.harmony.length - 1];
		const endOffset =
			fractionToFloat(lastSeg.startOffset) + fractionToFloat(lastSeg.duration);
		expect(endOffset).toBe(6);
		expect(sp?.difficulty.lengthBars).toBe(6);
	});

	it('each cycle is one Cmaj7 segment with duration extended to 3 bars', () => {
		const sp = buildLickSuperPhrase(0);
		// 1 segment per cycle × 2 cycles (demo + 1 user key) = 2 segments
		expect(sp?.harmony.length).toBe(2);
		expect(sp!.harmony[0].chord.root).toBe('C');
		expect(sp!.harmony[0].chord.quality).toBe('maj7');
		expect(fractionToFloat(sp!.harmony[0].duration)).toBe(3);
		expect(fractionToFloat(sp!.harmony[1].startOffset)).toBe(3);
		expect(fractionToFloat(sp!.harmony[1].duration)).toBe(3);
	});

	it('demo notes keep their original offsets — pickup at beat 4, final at bar 2 beat 1', () => {
		const sp = buildLickSuperPhrase(0);
		// Continuous mode: only the demo cycle emits melody (12 notes for this lick)
		expect(sp?.notes.length).toBe(12);
		// First note (pickup triplet's first eighth) is at beat 4 of lick bar 0
		expect(fractionToFloat(sp!.notes[0].offset)).toBe(0.75);
		// Last note (resolution) is at beat 1 of lick bar 2
		expect(fractionToFloat(sp!.notes[sp!.notes.length - 1].offset)).toBe(2);
	});
});

describe('3-bar pickup major lick over short ii-V-I-major', () => {
	beforeEach(() => {
		lickPractice.config.progressionType = 'ii-V-I-major';
		lickPractice.config.practiceMode = 'continuous';
		lickPractice.plan = planMajorChord({ id: PICKUP_LICK_ID, keys: ['C'] });
	});

	it('pickupBars shift moves alignment from [1,1] to [0,1]; keyBars stretches 2 → 3', () => {
		expect(getProgressionBars()).toBe(2);
		expect(getKeyBars()).toBe(3);
	});

	it('Cmaj7 (last segment) sustains an extra bar; Dm7/G7 unchanged', () => {
		const sp = buildLickSuperPhrase(0);
		// 3 segments per cycle × 2 cycles = 6 segments
		expect(sp?.harmony.length).toBe(6);
		// Demo cycle:
		//   [0]   Dm7  startOffset 0     duration 0.5
		//   [1]   G7   startOffset 0.5   duration 0.5
		//   [2]   Cmaj7 startOffset 1    duration 2 (extended from 1 → 2)
		expect(sp!.harmony[0].chord.root).toBe('D');
		expect(fractionToFloat(sp!.harmony[0].duration)).toBe(0.5);
		expect(sp!.harmony[1].chord.root).toBe('G');
		expect(fractionToFloat(sp!.harmony[1].duration)).toBe(0.5);
		expect(sp!.harmony[2].chord.root).toBe('C');
		expect(sp!.harmony[2].chord.quality).toBe('maj7');
		expect(fractionToFloat(sp!.harmony[2].duration)).toBe(2);
	});

	it('pickup falls on G7\'s last beat (beat 4 of progression bar 0)', () => {
		const sp = buildLickSuperPhrase(0);
		// First demo note is the start of the triplet pickup at beat 4
		expect(fractionToFloat(sp!.notes[0].offset)).toBe(0.75);
		// At offset 0.75 the harmony segment is G7 (covers [0.5, 1.0))
		// Sanity check: G7 starts at 0.5 with duration 0.5, so 0.75 falls inside it
		expect(fractionToFloat(sp!.harmony[1].startOffset)).toBe(0.5);
		expect(fractionToFloat(sp!.harmony[1].startOffset) + fractionToFloat(sp!.harmony[1].duration)).toBe(1);
	});

	it('total span = (1 demo + 1 user) × 3 bars = 6', () => {
		const sp = buildLickSuperPhrase(0);
		const lastSeg = sp!.harmony[sp!.harmony.length - 1];
		const endOffset =
			fractionToFloat(lastSeg.startOffset) + fractionToFloat(lastSeg.duration);
		expect(endOffset).toBe(6);
	});
});

describe('3-bar pickup major lick over long ii-V-I-major', () => {
	beforeEach(() => {
		lickPractice.config.progressionType = 'ii-V-I-major-long';
		lickPractice.config.practiceMode = 'continuous';
		lickPractice.plan = planMajorChord({ id: PICKUP_LICK_ID, keys: ['C'] });
	});

	it('lick fits in 4 bars: alignment shifts [2,1] → [1,1], no extension', () => {
		expect(getProgressionBars()).toBe(4);
		expect(getKeyBars()).toBe(4);
	});

	it('Cmaj7 last segment keeps its original 2-bar duration (no extension)', () => {
		const sp = buildLickSuperPhrase(0);
		// 3 segments per cycle × 2 cycles = 6 segments
		expect(sp?.harmony.length).toBe(6);
		expect(sp!.harmony[2].chord.root).toBe('C');
		expect(sp!.harmony[2].chord.quality).toBe('maj7');
		expect(fractionToFloat(sp!.harmony[2].duration)).toBe(2);
	});

	it('alignment offset [1,1] places pickup on G7\'s last beat (bar 1 beat 4)', () => {
		const sp = buildLickSuperPhrase(0);
		// Pickup's first note: original offset [3,4] (=0.75) shifted by [1,1] → 1.75
		expect(fractionToFloat(sp!.notes[0].offset)).toBe(1.75);
		// Final note: original [2,1] (=2) shifted by [1,1] → 3 (= bar 4 beat 1)
		expect(fractionToFloat(sp!.notes[sp!.notes.length - 1].offset)).toBe(3);
		// Bar 1 (G7) spans [1, 2) — 1.75 is inside
		expect(sp!.harmony[1].chord.root).toBe('G');
		expect(fractionToFloat(sp!.harmony[1].startOffset)).toBe(1);
		expect(fractionToFloat(sp!.harmony[1].duration)).toBe(1);
	});

	it('transposes to the body chord (I), not the pickup chord (V)', () => {
		// Lick is authored in C and rooted on Cmaj7. With session key C the
		// transposition target must be C — using the pickup-shifted alignment
		// would resolve to G (the V) and shift every note up a fifth.
		const sp = buildLickSuperPhrase(0);
		// First note in the lick file: pickup G3 (MIDI 55). After a no-op
		// C → C transpose the pitch must be unchanged.
		expect(sp!.notes[0].pitch).toBe(55);
		// Final resolution note in the lick file: C4 (MIDI 60).
		expect(sp!.notes[sp!.notes.length - 1].pitch).toBe(60);
	});

	it('total span = (1 demo + 1 user) × 4 bars = 8', () => {
		const sp = buildLickSuperPhrase(0);
		const lastSeg = sp!.harmony[sp!.harmony.length - 1];
		const endOffset =
			fractionToFloat(lastSeg.startOffset) + fractionToFloat(lastSeg.duration);
		expect(endOffset).toBe(8);
	});
});

describe('3-bar pickup major lick — call-response mode', () => {
	beforeEach(() => {
		lickPractice.config.progressionType = 'ii-V-I-major';
		lickPractice.config.practiceMode = 'call-response';
		lickPractice.plan = planMajorChord({ id: PICKUP_LICK_ID, keys: ['C', 'F'] });
	});

	it('keyBars doubles the stretched lickBars (3 × 2 = 6)', () => {
		expect(getKeyBars()).toBe(6);
	});

	it('app and user halves of each key both span the stretched 3-bar window', () => {
		const sp = buildLickSuperPhrase(0);
		// Each key has the progression's 3 segments twice (app + user halves):
		// 3 × 2 × 2 keys = 12 segments
		expect(sp?.harmony.length).toBe(12);
		// User half of key 0 starts at offset 3 (= app phase of 3 stretched bars)
		// Segment index 3 is the start of the user half (Dm7 again)
		expect(sp!.harmony[3].chord.root).toBe('D');
		expect(fractionToFloat(sp!.harmony[3].startOffset)).toBe(3);
	});
});

describe('1-bar major-chord lick is unaffected by pickup-bar machinery', () => {
	const ONE_BAR_MAJOR_LICK_ID = 'major-chord-001';

	beforeEach(() => {
		lickPractice.config.practiceMode = 'continuous';
	});

	it('on short ii-V-I-major: keyBars stays 2 (progressionBars), no extension', () => {
		// `planMajorChord` reads config.progressionType at construction time,
		// so set the progression first, then build the plan.
		lickPractice.config.progressionType = 'ii-V-I-major';
		lickPractice.plan = planMajorChord({ id: ONE_BAR_MAJOR_LICK_ID, keys: ['C'] });
		expect(getKeyBars()).toBe(2);
		const sp = buildLickSuperPhrase(0);
		// Cmaj7 last segment keeps its original 1-bar duration
		expect(fractionToFloat(sp!.harmony[2].duration)).toBe(1);
	});

	it('on long ii-V-I-major: keyBars stays 4, alignment offset still [2,1]', () => {
		lickPractice.config.progressionType = 'ii-V-I-major-long';
		lickPractice.plan = planMajorChord({ id: ONE_BAR_MAJOR_LICK_ID, keys: ['C'] });
		expect(getKeyBars()).toBe(4);
		const sp = buildLickSuperPhrase(0);
		// First demo note's offset = original [0,1] + alignment [2,1] = 2
		expect(fractionToFloat(sp!.notes[0].offset)).toBe(2);
	});
});

// ─── Auto-detection of pickupBars for licks authored before the field ────
//
// User/community licks created via the entry page never set `pickupBars`
// because the field didn't exist (and there's no UI for it). The engine
// infers it from note positions: rests in bar 0 + bulk on a bar 1 downbeat
// → pickupBars = 1, identical to an explicit field. This test simulates
// such a user lick by passing a Phrase directly to `getLickBars` (bypassing
// the curated-library plumbing) and verifies the alignment math.

describe('pickupBars auto-detection — user/community licks without explicit field', () => {
	function userPickupLick(): Phrase {
		return {
			id: 'user-test-pickup',
			name: 'User Pickup Lick',
			timeSignature: [4, 4],
			key: 'C',
			notes: [
				// Triplet pickup on beat 4 of bar 0 (matches Dexter Gordon - Go Chromatic shape)
				{ pitch: 55, duration: [1, 12], offset: [3, 4] },
				{ pitch: 57, duration: [1, 12], offset: [5, 6] },
				{ pitch: 59, duration: [1, 12], offset: [11, 12] },
				// Bulk downbeat on bar 1
				{ pitch: 60, duration: [1, 8], offset: [1, 1] },
				{ pitch: 64, duration: [1, 8], offset: [9, 8] },
				// Final on bar 2
				{ pitch: 60, duration: [1, 4], offset: [2, 1] }
			],
			harmony: [
				{
					chord: { root: 'C', quality: 'maj7' },
					scaleId: 'major.ionian',
					startOffset: [0, 1],
					duration: [3, 1]
				}
			],
			difficulty: { level: 30, pitchComplexity: 25, rhythmComplexity: 35, lengthBars: 3 },
			category: 'major-chord',
			tags: ['user'],
			source: 'user-entered'
		};
	}

	it('lickBars on short ii-V-I-major matches the explicit-pickupBars case (3, not 4)', () => {
		const lick = userPickupLick();
		expect(lick.difficulty.pickupBars).toBeUndefined();
		expect(getLickBars(lick, 'ii-V-I-major', false)).toBe(3);
	});

	it('lickBars on major-vamp matches the explicit-pickupBars case (3)', () => {
		const lick = userPickupLick();
		expect(getLickBars(lick, 'major-vamp', false)).toBe(3);
	});

	it('lickBars on long ii-V-I-major still fits without extension (4)', () => {
		// Long progression has 4 bars; alignment shifts from [2,1] to [1,1].
		// Required = 1 + 3 = 4 ⇒ no extension.
		const lick = userPickupLick();
		expect(getLickBars(lick, 'ii-V-I-major-long', false)).toBe(4);
	});

	it('explicit pickupBars wins over auto-detection', () => {
		// Force pickupBars: 0 even though notes look like a pickup.
		// lickBars then degrades to 1 + 3 = 4 (the un-shifted behavior).
		const lick = { ...userPickupLick() };
		lick.difficulty = { ...lick.difficulty, pickupBars: 0 };
		expect(getLickBars(lick, 'ii-V-I-major', false)).toBe(4);
	});
});

describe('getCurrentHarmony (the chord chart\'s source)', () => {
	it('is empty with no plan', () => {
		expect(getCurrentHarmony()).toEqual([]);
	});

	it('transposes the progression to the current key with the lick\'s tail extension applied', () => {
		// The 3-bar pickup lick stretches the 2-bar short ii-V-I to 3 bars, so
		// the I chord sustains through the tail — exactly what the backing plays.
		lickPractice.config.progressionType = 'ii-V-I-major';
		lickPractice.plan = planMajorChord({ id: PICKUP_LICK_ID, keys: ['F'] });
		const harmony = getCurrentHarmony();
		expect(harmony.map((seg) => seg.chord.root)).toEqual(['G', 'C', 'F']);
		expect(fractionToFloat(harmony[2].duration)).toBe(2);
	});

	it('falls back to the bare template when the plan item\'s lick cannot be resolved', () => {
		// A plan item pointing at a lick deleted mid-session: the chart still
		// shows the progression in the current key, with no extension.
		lickPractice.config.progressionType = 'ii-V-I-major';
		lickPractice.plan = plan({ id: 'no-such-lick', keys: ['Bb'] });
		const harmony = getCurrentHarmony();
		expect(harmony.map((seg) => seg.chord.root)).toEqual(['C', 'F', 'Bb']);
		expect(fractionToFloat(harmony[2].duration)).toBe(1);
	});
});

describe('planned phrase mode follows the PROGRESSION', () => {
	it('a major lick drilled over a minor ii-V-i carries mode minor; over a major ii-V-I, major', () => {
		lickPractice.config.progressionType = 'ii-V-I-minor';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F'] });
		expect(getPlannedKey(0)?.phrase.mode).toBe('minor');
		expect(getPlannedKey(0)?.phrase.key).toBe('C');

		lickPractice.config.progressionType = 'ii-V-I-major';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F'] });
		expect(getPlannedKey(0)?.phrase.mode).toBe('major');
	});
});

describe('resuming a rotation', () => {
	it('aligns the band, chart and recording windows on the unfinished rehearsal', () => {
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F', 'Bb'] });
		const cycle = {
			demoBars: 0, passes: [1, 3, 1], pauses: [0, 0, 0], firstKey: 1, firstPass: 1
		};
		const phrase = buildLickSuperPhrase(0, cycle)!;
		const timing = { ...cycle, audioStartTick: 400, ticksPerBar: 400, keyBars: getKeyBars() };
		const windows = planCycleWindows({ ...timing, keyCount: 3, userBarsOffsetTicks: 0 });
		expect(phrase.notes).toHaveLength(0);
		expect(phrase.harmony[0].chord.root).toBe('G');
		expect(windows.keyIndex).toEqual([1, 1, 2]);
		expect(windows.finalPass).toEqual([false, true, true]);
		expect(windows.opens).toEqual([400, 1200, 2000]);
		expect(phrase.difficulty.lengthBars).toBe((windows.cycleEndTick - 400) / 400);
		const layout = { ...timing, windows, ticksPerBeat: 100, loopBeats: 8 };
		expect(cyclePositionAt(100, layout).keyFraction).toBe(1);
		expect(cyclePositionAt(400, layout).keyFraction).toBeCloseTo(1 + 1 / 3);
		expect(cyclePositionAt(1200, layout).keyFraction).toBeCloseTo(1 + 2 / 3);
		expect(cyclePositionAt(2000, layout).keyFraction).toBe(2);
	});

	it('replays the interrupted call and opens the mic only for its answer', () => {
		lickPractice.config.practiceMode = 'call-response';
		lickPractice.plan = plan({ id: SHORT_LICK_ID, keys: ['C', 'F'] });
		const cycle = { ...getLickCycle(0), firstKey: 1 };
		const phrase = buildLickSuperPhrase(0, cycle)!;
		const windows = planCycleWindows({
			...cycle, audioStartTick: 400, ticksPerBar: 400, keyBars: getKeyBars(),
			keyCount: 2, userBarsOffsetTicks: 800
		});
		expect(phrase.key).toBe('F');
		expect(phrase.notes).toHaveLength(4);
		expect(phrase.difficulty.lengthBars).toBe(4);
		expect(windows.keyIndex).toEqual([1]);
		expect(windows.opens).toEqual([1200]);
		expect(windows.closes).toEqual([2000]);
	});
});
