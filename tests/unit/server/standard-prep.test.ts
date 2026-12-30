import { describe, expect, it } from 'vitest';
import { standards } from '$lib/server/standard-prep';
import { exportStandards, previewPhrase, selectEntries, type Selection } from '$lib/admin/standard-prep';
import { calculateDifficulty, effectiveDifficultyLevel } from '$lib/difficulty/calculate';
import { earTrainingNoteLimit } from '$lib/phrases/ear-training-pool';
import { melodyFitsScale } from '$lib/tonality/scale-compatibility';
import { SCALE_TYPE_NAMES, SCALE_UNLOCK_ORDER } from '$lib/tonality/tonality';
import { ALL_CURATED_LICKS } from '$lib/data/licks/index';

const defaults: Selection = {
	view: 'all', query: '', scale: '', range: '', cut: '', blind: false, stars: [], sort: 'rank', descending: false
};
const clips = standards.flatMap(t => t.clips);
const list = (options: Partial<Selection>) => selectEntries(standards, { ...defaults, ...options }, {});

describe('admin jazz standard preparation', () => {
	it('keeps the ranked titles and all versions out of the practice catalog', () => {
		expect(list({ view: 'ranked' }).map(r => r.tune.rank)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
		expect(standards.length).toBeGreaterThanOrEqual(174);
		expect(clips.length).toBeGreaterThanOrEqual(113);
		const ids = [...standards, ...clips].map(value => value.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ALL_CURATED_LICKS.some(lick => ids.includes(lick.id))).toBe(false);
	});

	it('links to external references over HTTPS and keeps local chart paths as text', () => {
		for (const tune of standards) {
			for (const link of [tune.info, tune.ref]) {
				if (link) expect(new URL(link).protocol).toBe('https:');
			}
			for (const clip of tune.clips) {
				for (const link of [clip.score, clip.styleSource]) {
					expect(link).toMatch(/^(https:\/\/|\.\.\/(Leadsheets|tests\/fixtures)\/)/);
				}
			}
		}
	});

	it('validates pitch, timing, scale, feel and first eligible level for each draft', () => {
		for (const clip of clips) {
			const phrase = previewPhrase(clip, clip.offset);
			const count = phrase.notes.filter(n => n.pitch !== null).length;
			const scale = SCALE_UNLOCK_ORDER.find(k => SCALE_TYPE_NAMES[k] === clip.type);
			expect(melodyFitsScale(phrase, scale!), clip.id).toBe(true);
			expect(phrase.difficulty).toEqual(calculateDifficulty(phrase));
			if (clip.style === 'Swing') {
				expect(clip.ratio).toBeGreaterThan(0.5);
				expect(clip.ratio).toBeLessThan(1);
			} else expect(clip.ratio).toBe(0.5);
			expect(count).toBeGreaterThan(0);
			expect(clip.level).toBeGreaterThanOrEqual(effectiveDifficultyLevel(phrase));
			expect(earTrainingNoteLimit(clip.level)).toBeGreaterThanOrEqual(count);
			if (effectiveDifficultyLevel(phrase) < clip.level) {
				expect(earTrainingNoteLimit(clip.level - 1)).toBeLessThan(count);
			}
			for (const [pitch, duration] of clip.notes) {
				expect(Number.isInteger(duration) && duration > 0).toBe(true);
				expect(pitch === null || (Number.isInteger(pitch) && pitch >= 0 && pitch <= 127)).toBe(true);
			}
		}
	});

	it('selects the matching version without joining separate excerpts', () => {
		const pair = { query: 'Memories of You' };
		expect(list({ ...pair, range: '1-30' })[0].clip?.level).toBe(16);
		expect(list({ ...pair, range: '31-100' })[0].clip?.level).toBe(66);
		expect(list({ query: 'Avalon', cut: 'Both cut' })[0].clip?.catalog).toBe('pfl-022');
		expect(list({ query: 'Avalon', cut: 'End cut' })[0].clip?.level).toBe(21);
		expect(list({ query: 'Les feuilles mortes' })[0].tune.title).toBe('Autumn Leaves');
	});

	it('sorts missing levels last and excludes unscored rows from blind listening', () => {
		for (const descending of [false, true]) {
			const rows = list({ sort: 'level', descending });
			expect(rows.at(-1)?.clip).toBeUndefined();
			expect(rows[0].clip).toBeDefined();
		}
		expect(list({ blind: true, view: 'missing' })).toEqual([]);
	});

	it('exports individual versions, preserving rests and omitting unselected variants', () => {
		const csv = exportStandards(standards, ['head-1024-full']);
		expect(csv).toContain('head-1024-full');
		expect(csv).not.toContain('"head-1024"');
		expect(csv).toContain('Rest');
		expect(csv.trim().split('\r\n')).toHaveLength(2);
	});
});
