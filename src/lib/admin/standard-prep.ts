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
}

export interface Standard<T = Clip> {
	id: string;
	title: string;
	alias?: string;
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
	length: 'Note count', beats: 'Beats', cut: 'Truncation', year: 'Year',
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
		case 'level': case 'cut': return clip?.[key];
		default: return tune[key];
	}
}

const collator = new Intl.Collator('en', { sensitivity: 'base', ignorePunctuation: true, numeric: true });
const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface Selection {
	query: string;
	view: string;
	scale: string;
	range: string;
	cut: string;
	blind: boolean;
	stars: string[];
	sort: SortKey;
	descending: boolean;
}

function matches({ tune, clip }: Entry, f: Selection): boolean {
	if (!clip && (f.blind || f.scale || f.range || f.cut)) return false;
	if (f.scale && clip?.type !== f.scale) return false;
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
		'Feel reference', 'Source', 'Score', 'Truncation', 'Boundary note', 'Catalog match'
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
				c?.source, c?.score, c?.cut, c?.boundary, c?.catalog
			]);
		}
	}
	return '\uFEFF' + rows.map(row => row.map(v => {
		const value = String(v ?? '').replace(/^[=+@-]/, "'$&");
		return '"' + value.replaceAll('"', '""') + '"';
	}).join(',')).join('\r\n') + '\r\n';
}
