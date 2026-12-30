import type { DifficultyMetadata, Note, Phrase, PitchClass } from '$lib/types/music';

export interface DraftClip {
	id: string;
	label: string;
	root: PitchClass;
	type: string;
	offset: number;
	/** Concert MIDI (null for rest), duration at 24 ticks/beat, display spelling. */
	notes: [number | null, number, string][];
	source: string;
	score: string;
	style: string;
	ratio: number;
	styleNote: string;
	styleSource: string;
	cut: string;
	boundary: string;
	catalog?: string;
	firstListen?: boolean;
	added?: boolean;
	revised?: boolean;
	/** Which list supplied the excerpt. Absent means the original collection. */
	collection?: 'claude' | 'both';
	/** The matching excerpt in the other list, kept when two identical excerpts are stored once. */
	also?: { id: string; source: string; score: string; note: string };
	/** Scale degrees outside `type` when no Ear Training scale holds every note. */
	outside?: string;
	/** Uncertain information that needs an editor's judgement. */
	review?: string;
}

export type Form = 'Fragment' | 'Complete' | 'Extended';

export interface Standard<T = Clip> {
	id: string;
	title: string;
	alias?: string;
	/** Which list names the standard. Absent means the original collection only. */
	collection?: 'claude' | 'both';
	rank?: number;
	year?: number;
	composer?: string;
	info?: string;
	guide?: string;
	ref?: string;
	clips: T[];
}

export interface Clip extends DraftClip {
	difficulty: DifficultyMetadata;
	level: number;
	/** A cut excerpt, a whole phrase, or a whole phrase that contains a shorter version. */
	form: Form;
	/** Versions of one phrase share a number from 1. Zero means no related version. */
	family: number;
	/** Longer versions of this phrase at the same level or above. */
	fuller: string[];
}

export interface Relation {
	/** How the second excerpt stands to the first. */
	kind: 'same' | 'longer' | 'shorter' | 'alternative';
	/** False when the shared notes carry different note values. */
	rhythm: boolean;
}

function outline(clip: DraftClip): { pitch: number[]; onset: number[] } {
	const pitch: number[] = [], onset: number[] = [];
	let tick = 0;
	for (const [p, duration] of clip.notes) {
		if (p !== null) { pitch.push(p); onset.push(tick); }
		tick += duration;
	}
	return { pitch, onset };
}

/** Where `small` lies inside `big`, compared by intervals so that the key does not matter. */
function inside(big: DraftClip, small: DraftClip): boolean | undefined {
	const b = outline(big), s = outline(small);
	// Two excerpts on one tonic must also share scale degrees: a sequence is a different phrase.
	const fixed = big.root === small.root;
	let found: boolean | undefined;
	for (let i = 0; i + s.pitch.length <= b.pitch.length; i++) {
		const move = b.pitch[i] - s.pitch[0];
		if (fixed && move % 12 !== 0) continue;
		if (!s.pitch.every((p, j) => b.pitch[i + j] - p === move)) continue;
		const rhythm = s.onset.every((t, j) => b.onset[i + j] - b.onset[i] === t - s.onset[0]);
		if (rhythm) return true;
		found = false;
	}
	return found;
}

/** Compare two excerpts of one standard across transposition. */
export function relate(a: DraftClip, b: DraftClip): Relation {
	const x = outline(a).pitch.length, y = outline(b).pitch.length;
	// Across keys one interval proves nothing; ask for three notes in common.
	if (Math.min(x, y) < (a.root === b.root ? 2 : 3)) return { kind: 'alternative', rhythm: false };
	const rhythm = x <= y ? inside(b, a) : inside(a, b);
	if (rhythm === undefined) return { kind: 'alternative', rhythm: false };
	return { kind: x === y ? 'same' : x < y ? 'longer' : 'shorter', rhythm };
}

/** Group the versions of each phrase and mark fragments, whole phrases and extensions. */
export function describeVersions<T extends DraftClip & { level: number }>(clips: T[]): (T & Pick<Clip, 'form' | 'family' | 'fuller'>)[] {
	const group = clips.map((_, i) => i);
	const find = (i: number): number => group[i] === i ? i : (group[i] = find(group[i]));
	const links = clips.map(a => clips.map(b => a === b ? undefined : relate(a, b)));
	links.forEach((row, i) => row.forEach((link, j) => {
		if (link && link.kind !== 'alternative') group[find(i)] = find(j);
	}));
	const numbers = new Map<number, number>();
	return clips.map((clip, i) => {
		const members = clips.filter((_, j) => find(j) === find(i)).length;
		if (members > 1 && !numbers.has(find(i))) numbers.set(find(i), numbers.size + 1);
		const holdsShorter = links[i].some(link => link?.kind === 'shorter');
		return {
			...clip,
			form: clip.cut !== 'Complete' ? 'Fragment' : holdsShorter ? 'Extended' : 'Complete',
			family: members > 1 ? numbers.get(find(i))! : 0,
			fuller: clips.filter((other, j) => links[i][j]?.kind === 'longer' && other.level >= clip.level).map(c => c.id)
		};
	});
}

export interface Entry {
	tune: Standard;
	clip?: Clip;
}

export function writtenNotes(clip: DraftClip, start = clip.offset): Note[] {
	let tick = start;
	return clip.notes.map(([pitch, duration]) => {
		const note: Note = { pitch, duration: [duration, 96], offset: [tick, 96] };
		tick += duration;
		return note;
	});
}

/** Ephemeral player input. Keep the pickup's phase without leading whole beats of silence. */
export function previewPhrase(clip: Clip, offset = clip.offset % 24): Phrase {
	return {
		id: clip.id, name: clip.label, key: clip.root, category: 'user', source: 'admin-preview',
		timeSignature: [4, 4], notes: writtenNotes(clip, offset),
		harmony: [], tags: [], difficulty: clip.difficulty
	};
}

export function beats(ticks: number): string {
	const whole = Math.floor(ticks / 24);
	const fractions: Record<number, string> = { 0: '', 6: '¼', 8: '⅓', 12: '½', 16: '⅔', 18: '¾' };
	return (whole ? String(whole) : '') + fractions[ticks % 24];
}

export const sortNames = {
	rank: 'Rank', title: 'Standard', level: 'Level', scale: 'Scale', feel: 'Feel',
	length: 'Note count', beats: 'Beats', cut: 'Truncation', form: 'Phrase form', source: 'Source list', year: 'Year',
	composer: 'Composer', audio: 'Playback', star: 'Starred'
};
export type SortKey = keyof typeof sortNames;

export function entryId(row: Entry): string {
	return row.clip?.id ?? row.tune.id;
}

function sortValue({ tune, clip }: Entry, key: SortKey, stars: string[]): string | number | undefined {
	switch (key) {
		case 'audio': return Number(!!clip);
		case 'star': return Number(stars.includes(clip?.id ?? tune.id));
		case 'scale': return clip && clip.type + ' ' + clip.root;
		case 'length': return clip?.notes.filter(([pitch]) => pitch !== null).length;
		case 'beats': return clip?.notes.reduce((t, [, d]) => t + d, 0);
		case 'feel': return clip?.style ?? tune.guide;
		case 'level': case 'cut': case 'form': return clip?.[key];
		case 'source': return sourceName(clip?.collection ?? tune.collection);
		default: return tune[key];
	}
}

const collator = new Intl.Collator('en', { sensitivity: 'base', ignorePunctuation: true, numeric: true });
const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export const sourceName = (collection?: 'claude' | 'both') =>
	collection === 'both' ? 'Both lists' : collection === 'claude' ? 'Claude' : 'Original';

export interface Selection {
	query: string;
	view: string;
	scale: string;
	range: string;
	cut: string;
	/** original, claude, both (phrase stored once for both lists) or shared (standard on both lists). */
	source?: string;
	form?: string;
	feel?: string;
	blind: boolean;
	stars: string[];
	sort: SortKey;
	descending: boolean;
}

function matches({ tune, clip }: Entry, f: Selection): boolean {
	if (!clip && (f.blind || f.scale || f.range || f.cut || f.form || f.feel)) return false;
	if (f.scale && clip?.type !== f.scale) return false;
	if (f.form && clip?.form !== f.form) return false;
	if (f.feel && clip?.style !== f.feel) return false;
	if (f.source) {
		const from = clip ? clip.collection : tune.collection;
		if (f.source === 'shared' ? tune.collection !== 'both'
			: f.source === 'both' ? from !== 'both'
			: f.source === 'claude' ? !from : from === 'claude') return false;
	}
	if (f.range && clip) {
		const [low, high] = f.range.split('-').map(Number);
		if (clip.level < low || clip.level > high) return false;
	}
	if (f.cut && clip) {
		if (f.cut === 'Flagged' ? clip.cut === 'Complete' : clip.cut !== f.cut) return false;
	}
	switch (f.view) {
		case 'all': return true;
		case 'ranked': return !!tune.rank;
		case 'missing': return !clip;
		case 'audio': return !!clip;
		case 'star': return f.stars.includes(clip?.id ?? tune.id);
		case 'versions': return tune.clips.length > 1;
		case 'fuller': return !!clip?.fuller.length;
		case 'review': return !!clip?.review;
		case 'added': return !!clip?.added;
		case 'first': return !!clip?.firstListen;
		case 'revised': return !!clip?.revised;
		case 'local': return !!clip?.score.startsWith('../');
		case 'early': return !!clip?.score.startsWith('https:');
		case 'new': return !!clip && !clip.catalog;
		default: return clip?.style === f.view;
	}
}

/** A title appears once. A level or boundary filter can bring a different version forward. */
export function selectEntries(tunes: Standard[], f: Selection, choices: Record<string, string>): Entry[] {
	const query = clean(f.query);
	const entries: Entry[] = [];
	for (const tune of tunes) {
		if (query && ![tune.title, tune.composer, tune.alias].some(v => v && clean(v).includes(query))) continue;
		const versions = tune.clips.length ? tune.clips : [undefined];
		const eligible = versions.filter(clip => matches({ tune, clip }, f));
		if (eligible.length) entries.push({
			tune, clip: eligible.find(c => c?.id === choices[tune.id]) ?? eligible[0]
		});
	}
	return entries.sort((a, b) => {
		const x = sortValue(a, f.sort, f.stars);
		const y = sortValue(b, f.sort, f.stars);
		if (x == null || y == null) return Number(x == null) - Number(y == null);
		const diff = typeof x === 'number' && typeof y === 'number' ? x - y : collator.compare(String(x), String(y));
		return f.descending ? -diff : diff;
	});
}

/** Include every variant, even when the active filter shows only one of a pair. */
export function exportStandards(tunes: Standard[], stars?: string[]): string {
	const rows: unknown[][] = [[
		'Standard', 'Standard ID', 'Rank', 'Year', 'Composer', 'Credits', 'Clip ID', 'Version',
		'Ear training level', 'Difficulty', 'Tonic', 'Scale', 'Lick (quarter beats)', 'Offset (ticks)',
		'MIDI (R = rest)', 'Durations (24 ticks per quarter)', 'Feel', 'Offbeat (%)', 'Feel note',
		'Feel reference', 'Source', 'Score', 'Truncation', 'Boundary note', 'Catalog match',
		'Source list', 'Also in', 'Phrase form', 'Phrase family', 'Fuller versions', 'Outside scale', 'Review note'
	]];
	for (const tune of tunes) {
		for (const c of tune.clips.length ? tune.clips : [undefined]) {
			if (stars && !stars.includes(c?.id ?? tune.id)) continue;
			rows.push([
				tune.title, tune.id, tune.rank, tune.year, tune.composer, tune.info, c?.id,
				c?.label ?? 'Needs score', c?.level, c?.difficulty.level, c?.root, c?.type,
				c?.notes.map(([, d, note]) => note + ' (' + beats(d) + ')').join('  '), c?.offset,
				c?.notes.map(([p]) => p ?? 'R').join(' '), c?.notes.map(([, d]) => d).join(' '),
				c?.style ?? tune.guide, c && Math.round(c.ratio * 100), c?.styleNote, c?.styleSource ?? tune.ref,
				c?.source, c?.score, c?.cut, c?.boundary, c?.catalog,
				sourceName(c ? c.collection : tune.collection), c?.also && c.also.id + ' · ' + c.also.source + ' · ' + c.also.score,
				c?.form, c?.family || '', c?.fuller.join(' '), c?.outside, c?.review
			]);
		}
	}
	return '\uFEFF' + rows.map(row => row.map(v => {
		const value = String(v ?? '').replace(/^[=+@-]/, "'$&");
		return '"' + value.replaceAll('"', '""') + '"';
	}).join(',')).join('\r\n') + '\r\n';
}
