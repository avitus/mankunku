import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rateClip, standards } from '$lib/server/standard-prep';
import {
	describeVersions, exportStandards, previewPhrase, relate, selectEntries, type DraftClip, type Selection
} from '$lib/admin/standard-prep';
import { PITCH_CLASSES } from '$lib/types/music';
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
		expect(standards.length).toBeGreaterThanOrEqual(269);
		expect(clips.length).toBeGreaterThanOrEqual(274);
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
					// An excerpt with no written source says so in its review note.
					if (!link) expect(clip.review, clip.id).toContain('no written source');
					else expect(link).toMatch(/^(https:\/\/|\.\.\/(Leadsheets|tests\/fixtures)\/)/);
				}
			}
		}
	});

	it('validates pitch, timing, scale, feel and first eligible level for each draft', () => {
		for (const clip of clips) {
			const phrase = previewPhrase(clip, clip.offset);
			const count = phrase.notes.filter(n => n.pitch !== null).length;
			const scale = SCALE_UNLOCK_ORDER.find(k => SCALE_TYPE_NAMES[k] === clip.type);
			// A declared outside note means no Ear Training scale on this tonic holds the excerpt.
			if (clip.outside) expect(SCALE_UNLOCK_ORDER.some(k => melodyFitsScale(phrase, k)), clip.id).toBe(false);
			else expect(melodyFitsScale(phrase, scale!), clip.id).toBe(true);
			expect(scale, clip.id).toBeDefined();
			// The level is the catalog's: the excerpt moved from its training tonic to C.
			const down = PITCH_CLASSES.indexOf(clip.root);
			const inC = { ...phrase, notes: phrase.notes.map(n => ({ ...n, pitch: n.pitch === null ? null : n.pitch - (down > 6 ? down - 12 : down) })) };
			phrase.difficulty = calculateDifficulty(inC);
			expect(clip.difficulty).toEqual(phrase.difficulty);
			if (clip.style === 'Swing' || clip.style === 'Jazz waltz') {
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
		expect(list({ ...pair, range: '1-30' })[0].clip?.level).toBe(13);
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

	it('rates a phrase the same in every key', () => {
		const draft = standards.find(t => t.id === 'embraceable-you')!.clips[0] as DraftClip;
		expect(draft.root).toBe('G');
		const levels = PITCH_CLASSES.map((root, i) => rateClip({
			...draft, root, notes: draft.notes.map(([p, d, name]) => [p === null ? null : p - 7 + i, d, name])
		}).level);
		expect(new Set(levels)).toEqual(new Set([6]));
	});

	it('holds both collections with one entry per standard', () => {
		const titles = standards.map(t => t.title.toLowerCase().replace(/[^a-z0-9]/g, ''));
		expect(new Set(titles).size).toBe(titles.length);
		expect(standards.filter(t => !t.collection)).toHaveLength(111);
		expect(standards.filter(t => t.collection === 'both')).toHaveLength(63);
		expect(standards.filter(t => t.collection === 'claude')).toHaveLength(95);
		expect(clips.filter(c => !c.collection)).toHaveLength(105);
		expect(clips.filter(c => c.collection === 'claude')).toHaveLength(161);
		// Eight excerpts were the same in both lists and are stored once, under the original ID.
		const shared = clips.filter(c => c.collection === 'both');
		expect(shared.map(c => c.also?.id).sort()).toEqual(
			['std-001', 'std-018', 'std-019', 'std-028', 'std-056', 'std-085', 'std-101', 'std-148']);
		expect(shared.every(c => c.id.startsWith('head-'))).toBe(true);
		expect(clips.some(c => shared.some(s => s.also?.id === c.id))).toBe(false);
		expect(standards.filter(t => !t.clips.length)).toHaveLength(28);
		expect(standards.find(t => t.id === 'sugar')?.clips).toEqual([]);
		for (const clip of clips.filter(c => c.collection === 'claude')) expect(clip.root, clip.id).toBe('C');
	});

	it('stores no excerpt twice within a standard', () => {
		for (const tune of standards) {
			for (const a of tune.clips) for (const b of tune.clips) {
				if (a === b) continue;
				const link = relate(a, b);
				expect(link.kind === 'same' && link.rhythm, a.id + ' and ' + b.id).toBe(false);
			}
		}
	});

	it('tells a longer version from another rhythm, a sequence and another excerpt', () => {
		const clip = (id: string) => clips.find(c => c.id === id)!;
		expect(relate(clip('head-1054'), clip('head-1054-full'))).toEqual({ kind: 'longer', rhythm: true });
		expect(relate(clip('head-1054-full'), clip('head-1054'))).toEqual({ kind: 'shorter', rhythm: true });
		// Fly Me to the Moon: the same five notes with other note values, in another key.
		expect(relate(clip('std-053'), clip('head-4'))).toEqual({ kind: 'same', rhythm: false });
		// Blue Train repeats its riff a third higher: the same shape on other scale degrees.
		expect(relate(clip('std-096'), clip('std-036')).kind).toBe('alternative');
		expect(relate(clip('head-2'), clip('std-086')).kind).toBe('alternative');
		// Across keys a two-note excerpt has one interval, which is too little to match.
		expect(relate(clip('head-26'), clip('std-052')).kind).toBe('alternative');
	});

	it('groups the versions of a phrase and orders them by level', () => {
		for (const tune of standards) {
			expect(tune.clips.map(c => c.level)).toEqual(tune.clips.map(c => c.level).sort((a, b) => a - b));
		}
		const [call, full] = standards.find(t => t.id === 'embraceable-you')!.clips;
		expect([call.form, call.family, call.fuller]).toEqual(['Complete', 1, ['head-1024-full']]);
		expect([full.form, full.family, full.fuller]).toEqual(['Extended', 1, []]);
		const avalon = standards.find(t => t.id === 'avalon')!.clips;
		expect(avalon.map(c => [c.form, c.family])).toEqual([['Fragment', 0], ['Fragment', 0]]);
		// A cut excerpt stays a fragment even when it holds a shorter one.
		const things = standards.find(t => t.id === 'all-the-things-you-are')!.clips;
		expect(things.map(c => c.form)).toEqual(['Fragment', 'Fragment']);
		expect(things.find(c => c.id === 'head-0')?.fuller).toEqual(['std-047']);
		// A longer version below the level of the shorter one is not offered as the next step.
		const raised = describeVersions(things.map(c => c.id === 'head-0' ? { ...c, level: 99 } : c));
		expect(raised.find(c => c.id === 'head-0')?.fuller).toEqual([]);
	});

	it('filters by source list, phrase form, feel and longer versions', () => {
		const ids = (options: Partial<Selection>) => list(options).map(r => r.clip?.collection ?? r.tune.collection);
		expect(ids({ source: 'original' }).includes('claude')).toBe(false);
		// 109 standards with a phrase from the original list and 27 it names without one.
		expect(list({ source: 'original' })).toHaveLength(136);
		expect(ids({ source: 'claude' }).every(v => v === 'claude' || v === 'both')).toBe(true);
		expect(list({ source: 'claude' })).toHaveLength(158);
		expect(list({ source: 'both' })).toHaveLength(8);
		expect(list({ source: 'shared' })).toHaveLength(63);
		for (const form of ['Fragment', 'Complete', 'Extended']) {
			expect(list({ form }).every(r => r.clip?.form === form), form).toBe(true);
		}
		expect(list({ form: 'Extended' })).toHaveLength(8);
		expect(list({ feel: 'Latin' }).map(r => r.tune.title)).toContain('Blue Bossa');
		expect(list({ feel: 'Latin' }).every(r => r.clip?.ratio === 0.5)).toBe(true);
		expect(list({ view: 'fuller' }).every(r => r.clip!.fuller.length > 0)).toBe(true);
		expect(list({ view: 'fuller', query: 'Embraceable' })[0].clip?.id).toBe('head-1024');
		expect(list({ view: 'review' }).every(r => !!r.clip?.review)).toBe(true);
		expect(list({ view: 'missing', source: 'claude' }).map(r => r.tune.id)).toEqual(['sugar']);
		expect(list({ view: 'versions' })).toHaveLength(31);
	});

	it('reaches the app through the guarded admin load alone', () => {
		const importers: string[] = [];
		const walk = (dir: string) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const file = join(dir, entry.name);
				if (entry.isDirectory()) walk(file);
				else if (/\.(ts|js|svelte)$/.test(entry.name) && /standard-prep(\.json)?['"]/.test(readFileSync(file, 'utf8'))) importers.push(file);
			}
		};
		walk('src');
		expect(importers.sort()).toEqual([
			'src/lib/admin/standard-player.svelte.ts',
			'src/lib/server/standard-prep.ts',
			'src/routes/admin/standards/+page.server.ts',
			'src/routes/admin/standards/+page.svelte'
		]);
	});
});
