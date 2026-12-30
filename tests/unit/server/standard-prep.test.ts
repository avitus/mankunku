import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rateClip, standards } from '$lib/server/standard-prep';
import { stageEnds } from '$lib/server/standard-progressions';
import {
	beats, describeVersions, entryId, exportStandards, previewPhrase, relate, ridePattern, scaleLabel,
	selectEntries, type DraftClip, type Selection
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
		expect(standards.length).toBe(358);
		expect(clips).toHaveLength(416);
		expect(list({ view: 'restored' })).toHaveLength(210);
		expect(clips.every(c => c.cut === 'Complete')).toBe(true);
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
			expect(clip.overLimit).toBe(count > earTrainingNoteLimit(100));
			if (!clip.overLimit) expect(earTrainingNoteLimit(clip.level)).toBeGreaterThanOrEqual(count);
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
		expect(list(pair)[0].clip?.level).toBe(66);
		expect(list({ query: 'Avalon' })[0].clip?.cut).toBe('Complete');
		expect(list({ query: 'Les feuilles mortes' })[0].tune.title).toBe('Autumn Leaves');
	});

	it('finds both Blue Monk and Epistrophy under Thelonious Monk', () => {
		const titles = list({ query: 'Thelonious Monk' }).map(r => r.tune.title);
		expect(titles).toEqual(expect.arrayContaining(['Blue Monk', 'Epistrophy']));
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
		const draft = standards.find(t => t.id === 'embraceable-you')!.clips.find(c => c.id === 'head-1024') as DraftClip;
		expect(draft.root).toBe('G');
		const levels = PITCH_CLASSES.map((root, i) => rateClip({
			...draft, root, notes: draft.notes.map(([p, d, name]) => [p === null ? null : p - 7 + i, d, name])
		}).level);
		expect(new Set(levels)).toEqual(new Set([6]));
	});

	it('merges title lists with one entry per standard', () => {
		const titles = standards.map(t => t.title.toLowerCase().replace(/[^a-z0-9]/g, ''));
		expect(new Set(titles).size).toBe(titles.length);
		expect(standards.filter(t => !t.collection)).toHaveLength(111);
		expect(standards.filter(t => t.collection === 'both')).toHaveLength(63);
		expect(standards.filter(t => t.collection === 'claude')).toHaveLength(95);
		// Identical full statements still carry both sources after the boundary audit.
		const shared = clips.filter(c => c.collection === 'both');
		expect(shared.map(c => c.also?.id).sort()).toEqual(
			['std-001', 'std-018', 'std-019', 'std-085', 'std-101', 'std-144', 'std-148']);
		expect(shared.every(c => c.id.startsWith('head-'))).toBe(true);
		expect(clips.some(c => shared.some(s => s.also?.id === c.id))).toBe(false);
		expect(standards.filter(t => !t.clips.length && !t.pending)).toHaveLength(5);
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
		expect(relate({ ...clip('head-2'), notes: clip('head-2').notes.slice(0, 2) }, clip('std-052')).kind).toBe('alternative');
	});

	it('prefers the whole phrase and retains matching calls regardless of level', () => {
		for (const { clips } of standards) {
			const counts = clips.map(c => c.notes.filter(n => n[0] !== null).length);
			expect(counts).toEqual([...counts].sort((a, b) => b - a));
		}
		const [full, call] = standards.find(t => t.id === 'embraceable-you')!.clips;
		expect([full.form, full.family, full.fuller]).toEqual(['Extended', 1, []]);
		expect(describeVersions([{ ...call, level: 99 }, full])[0].fuller).toEqual([full.id]);
	});

	it('keeps the complete St. Thomas opening in calypso time up to the silent fourth bar', () => {
		const query = 'St. Thomas';
		const [{ clip, tune }] = list({ query, source: 'openbook' });
		expect(tune.clips).toHaveLength(1);
		expect(clip).toMatchObject({ root: 'C', type: 'Major', offset: 24, ratio: 0.5, style: 'Latin' });
		expect(clip!.notes.filter(([p]) => p !== null)).toHaveLength(12);
		expect(clip!.notes.filter(([p]) => p === null)).toHaveLength(2);
		expect(clip!.notes.reduce((sum, [, d]) => sum + d, clip!.offset)).toBe(3 * 96);
		expect(clip!.level).toBe(66);
		expect(list({ query, range: '1-30' })).toEqual([]);
		expect(list({ query, view: 'progressions' })).toEqual([]);
		expect(ridePattern(clip!)).toEqual([]);
	});

	it('distinguishes local score readings from the earlier lists and checks the composer', () => {
		const local = list({ source: 'openbook' });
		expect(local).toHaveLength(224);
		expect(local.filter(r => r.clip?.overLimit)).toHaveLength(22);
		expect(local.every(r => r.clip?.score.includes('book-openbook/blob/') && r.tune.composer)).toBe(true);
		expect(list({ source: 'openbook', view: 'early' })).toEqual([]);
		expect(list({ source: 'openbook', view: 'progressions' })).toHaveLength(113);
		expect(list({ view: 'ranked' }).every(r => r.clip)).toBe(true);
		expect(list({ view: 'missing', source: 'claude' }).map(r => r.tune.title)).toEqual(['Sugar']);
		const [sugar] = list({ query: 'Stanley Turrentine' });
		expect(sugar.clip).toBeUndefined();
		expect(exportStandards([sugar.tune])).toContain('George W. Meyer');
		expect(list({ query: 'Sugar', blind: true })).toEqual([]);
	});

	it('tracks new Learn Jazz Standards titles separately from their score sources', () => {
		const source = 'ljs';
		expect(list({ source })).toHaveLength(89);
		const playable = list({ source, blind: true });
		expect(playable).toHaveLength(85);
		expect(playable.every(r => r.clip?.collection === 'openbook')).toBe(true);
		expect(list({ source, view: 'progressions' })).toHaveLength(36);
		expect(list({ source, view: 'missing' }).map(r => r.tune.id).sort()).toEqual([
			'chi-chi', 'fee-fi-fo-fum', 'milestones-original', 'take-the-coltrane'
		]);
		expect(list({ source: 'original' }).some(r => r.tune.collection === 'ljs')).toBe(false);
		expect(list({ query: 'Milestones' })).toHaveLength(2);
		expect(list({ query: 'Milestones', blind: true })[0].tune.composer).toBe('Miles Davis');
		const head = list({ source, query: 'Black Nile' })[0];
		expect(head.clip?.notes).toHaveLength(19);
		expect(head.clip?.notes.at(-1)?.[1]).toBe(168);
		expect(exportStandards([head.tune])).toContain('"Learn Jazz Standards"');
		expect(list({ source, query: 'Ceora' })[0].clip).toMatchObject({ style: 'Latin', ratio: 0.5 });
		expect(list({ source, query: 'Ugly Beauty' })[0].clip).toMatchObject({ meter: '3/4', ratio: 0.5 });
		expect(list({ source, query: 'West Coast Blues' })[0].clip?.ratio).toBeGreaterThan(0.5);
	});

	it('keeps cut references out of playback even when a filter selects one', () => {
		const tune = { ...standards[0], clips: [], pending: [
			{ id: 'unresolved', cut: 'Both cut', boundary: 'Missing both ends.', source: 'Draft', score: '' }
		] };
		const filter = { ...defaults, view: 'pending', cut: 'Both cut' };
		expect(selectEntries([tune], filter, {})).toEqual([{ tune, clip: undefined }]);
		expect(selectEntries([tune], { ...filter, blind: true }, {})).toEqual([]);
		expect(exportStandards([tune])).toContain('Needs complete phrase');
	});

	it('leaves an over-limit line intact with its score and no eligible level', () => {
		const query = 'Tea for Two';
		const [row] = list({ query, range: 'over' });
		expect(row.clip?.notes).toHaveLength(25);
		expect(row.clip?.difficulty.level).toBeGreaterThan(0);
		expect(list({ query, range: '1-100' })).toEqual([]);
		expect(exportStandards([row.tune])).toContain('"Over limit"');
	});

	it('filters by source list, phrase form, feel and longer versions', () => {
		const ids = (options: Partial<Selection>) => list(options).map(r => r.clip?.collection ?? r.tune.collection);
		expect(ids({ source: 'original' }).includes('claude')).toBe(false);
		expect(ids({ source: 'claude' }).every(v => v === 'claude' || v === 'both')).toBe(true);
		expect(list({ source: 'claude' })).toHaveLength(82);
		expect(list({ source: 'both' })).toHaveLength(7);
		expect(list({ source: 'shared' })).toHaveLength(63);
		for (const form of ['Complete', 'Extended']) {
			expect(list({ form }).every(r => r.clip?.form === form), form).toBe(true);
		}
		expect(list({ form: 'Extended' }).length).toBeGreaterThanOrEqual(3);
		expect(list({ feel: 'Latin' }).map(r => r.tune.title)).toContain('One Note Samba');
		expect(list({ feel: 'Latin' }).every(r => r.clip?.ratio === 0.5)).toBe(true);
		expect(list({ view: 'fuller' }).every(r => r.clip!.fuller.length > 0)).toBe(true);
		expect(list({ view: 'fuller', query: 'Embraceable' })[0].clip?.id).toBe('head-1024');
		expect(list({ view: 'review' }).every(r => r.clip?.review || r.clip?.unverifiedFeel)).toBe(true);
		expect(list({ view: 'missing', source: 'claude' }).map(r => r.tune.id)).toContain('sugar');
		expect(list({ view: 'versions' })).toHaveLength(55);
	});

	it('keeps every draft nested within one complete phrase with a reason for each shorter ending', () => {
		const paths = list({ view: 'progressions' });
		expect(paths.map(row => row.clip?.sourceId).sort()).toEqual(Object.keys(stageEnds).sort());
		expect(paths.some(r => r.tune.progression![0].level > 30)).toBe(true);
		for (const { tune } of paths) {
			const stages = tune.progression!;
			const last = stages.at(-1)!;
			const source = tune.clips.find(c => c.id === last.sourceId)!;
			expect(source.cut).toBe('Complete');
			expect(last.notes).toEqual(source.notes);
			expect(stages.map(c => c.stage)).toEqual(stages.length === 3
				? ['Introduction', 'Development', 'Complete phrase'] : ['Introduction', 'Complete phrase']);
			for (const [i, c] of stages.entries()) {
				expect(c.notes).toEqual(source.notes.slice(0, c.notes.length));
				expect([c.root, c.offset, c.ratio, c.meter]).toEqual([source.root, source.offset, source.ratio, source.meter]);
				expect(c.level).toBe(rateClip(c).level);
				expect(entryId({ tune, clip: c })).toBe(source.id);
				const fits = SCALE_UNLOCK_ORDER.filter(k => melodyFitsScale(previewPhrase(c), k));
				if (c.outside) expect(fits).toHaveLength(0);
				else expect(fits.map(key => SCALE_TYPE_NAMES[key])).toContain(c.type);
				expect(c.cut).toBe('Complete');
				if (c === last) continue;
				const [count, reason] = stageEnds[source.id][i];
				expect(c.boundary).toBe(reason);
				expect(reason.length).toBeGreaterThan(20);
				expect(c.notes.at(-1)?.[0]).not.toBeNull();
				// Even a short ending must have room to breathe before the next attack.
				const held = c.notes.at(-1)![1] >= 24;
				const rest = source.notes[c.notes.length][0] === null;
				expect(held || rest, source.id).toBe(true);
				expect(c.notes.filter(n => n[0] !== null)).toHaveLength(count);
				expect(c.notes.length).toBeLessThan(stages[i + 1].notes.length);
				expect(clips.some(s => s.id === c.id)).toBe(false);
			}
		}
		expect(list({ view: 'progressions', query: 'All the Things You Are' })[0].clip?.notes).toHaveLength(18);
		expect(list({ view: 'progressions', query: 'Fly Me to the Moon' })[0].clip?.notes).toHaveLength(13);
	});

	it('distinguishes the difficulty estimate from a scale match', () => {
		const outside = clips.filter(c => c.outside);
		expect(outside).toHaveLength(136);
		expect(outside.every(c => scaleLabel(c) === 'Chromatic')).toBe(true);
		expect(list({ scale: 'Minor', query: 'Giant Steps' })).toEqual([]);
		expect(list({ scale: 'Chromatic', query: 'Giant Steps' })[0].clip?.id).toBe('book-giant-steps');
		expect(list({ scale: 'Chromatic', query: 'Giant Steps', range: '1-30' })[0].clip?.level).toBe(24);
		expect(exportStandards(standards, ['std-102'])).toContain('"Chromatic"');
		expect(beats(28)).toBe('1 1/6');
	});

	it('compares independent calls only with rhythmically matching full versions', () => {
		expect(list({ view: 'completion' }).map(row => row.tune.title)).toEqual(expect.arrayContaining([
			'Embraceable You', 'But Not for Me', 'Memories of You'
		]));
		expect(list({ view: 'completion', query: 'Fly Me to the Moon' })[0].clip?.id).toBe('head-4');
	});

	it('documents the feel of each reviewed version without recording a listening decision', () => {
		const reviewed = clips.filter(c => c.feelEvidence === 'written');
		expect(reviewed).toHaveLength(160);
		expect(list({ view: 'documented' })).toHaveLength(135);
		expect(list({ view: 'listen' })).toHaveLength(38);
		for (const clip of reviewed) {
			expect(clip.styleSource, clip.id).toMatch(/^https:\/\//);
			expect(clip.styleNote, clip.id).not.toMatch(/general knowledge|earlier feel assignment|listening proposal/i);
		}
		const csv = exportStandards(standards, ['book-all-blues']);
		expect(csv).toContain('"written"');
		expect(csv).toContain('https://www.patreon.com/');
		expect(csv).not.toContain('"keep"');
	});

	it('uses the head feel for every reading and retains it through the progression', () => {
		for (const [id, style, ratio] of [
			['days-of-wine-and-roses', 'Ballad', 0.5], ['mood-indigo', 'Ballad', 0.5],
			['juju', 'Latin', 0.5], ['minority', 'Swing', 0.62],
			['giant-steps', 'Swing', 0.58], ['moanin', 'Swing', 0.66]
		] as const) {
			const tune = standards.find(t => t.id === id)!;
			for (const c of [...tune.clips, ...tune.progression ?? []]) {
				expect(c, c.id).toMatchObject({ style, ratio, feelEvidence: 'written' });
				expect(ridePattern(c).length > 0).toBe(ratio > 0.5);
			}
		}
	});

	it('keeps unverified feel decisions local to each source', () => {
		expect(clips.filter(c => c.unverifiedFeel)).toHaveLength(42);
		const filter = { view: 'listen', query: 'All Blues' };
		const id = list(filter)[0].clip!.id;
		const listening = { [id]: 'revisit' as const };
		const next = list({ ...filter, listening })[0].clip!.id;
		expect(next).not.toBe(id);
		expect(list({ view: 'revisit', listening })[0].clip?.id).toBe(id);
		expect(list({ ...filter, listening: { ...listening, [next]: 'keep' } })).toEqual([]);
		expect(exportStandards(standards, [id], listening)).toContain('"revisit"');
	});

	it('anchors ride accents to the written metre and pickup and leaves straight clips alone', () => {
		const patterns = [
			['Bluesette', 3, [2, 5]],
			['All Blues', 6, [2, 5, 8, 11]], ['Footprints', 6, [2, 5, 8, 11]], ['Take Five', 5, [2, 4, 7, 9]]
		] as const;
		for (const [name, beats, offbeats] of patterns) {
			const c = list({ query: name })[0].clip!;
			expect(previewPhrase(c).timeSignature).toEqual([beats, 4]);
			const hits = ridePattern({ ...c, offset: 0, notes: [[null, beats * 48, 'Rest']] });
			expect(hits.filter(([time]) => !Number.isInteger(time)).map(([time]) => Math.floor(time))).toEqual(offbeats);
		}
		const five = { ...clips[0], meter: '5/4' as const, ratio: 0.65, offset: 0 };
		const hits = ridePattern({ ...five, notes: [[null, 240, 'Rest']] });
		expect(hits[0]).toEqual([0, 0.35]);
		expect(hits.filter(([time]) => !Number.isInteger(time)).map(([time]) => Math.floor(time))).toEqual([2, 4, 7, 9]);
		for (const c of clips.filter(c => c.ratio === 0.5)) expect(ridePattern(c)).toEqual([]);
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
