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
	meter?: '2/4' | '2/2' | '3/4' | '4/4' | '5/4' | '6/4';
	unverifiedFeel?: boolean;
	/** Editorial timing based on written sources, separate from personal listening decisions. */
	feelEvidence?: 'written';
	ratio: number;
	styleNote: string;
	styleSource: string;
	cut: string;
	boundary: string;
	catalog?: string;
	firstListen?: boolean;
	added?: boolean;
	revised?: boolean;
	restored?: boolean;
	/** Which list supplied the excerpt. Absent means the original collection. */
	collection?: 'claude' | 'both' | 'openbook';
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
	collection?: 'claude' | 'both' | 'ljs';
	rank?: number;
	year?: number;
	composer?: string;
	info?: string;
	guide?: string;
	ref?: string;
	clips: T[];
	/** Why a title still needs a matching source. */
	scoreNote?: string;
	/** Source references only. These cuts cannot be previewed or used as stages. */
	pending?: Pick<DraftClip, 'id' | 'cut' | 'boundary' | 'source' | 'score'>[];
	/** Listening drafts derived from a single complete source, separate from the catalog of excerpts. */
	progression?: T[];
}

export interface Clip extends DraftClip {
	stage?: 'Introduction' | 'Development' | 'Complete phrase';
	sourceId?: string;
	difficulty: DifficultyMetadata;
	level: number;
	/** No level admits this many attacks. The calculated difficulty is still available. */
	overLimit?: boolean;
	/** A cut excerpt, a whole phrase, or a whole phrase that contains a shorter version. */
	form: Form;
	/** Versions of one phrase share a number from 1. Zero means no related version. */
	family: number;
	/** Longer versions of this phrase regardless of difficulty. */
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
			fuller: clips.filter((_, j) => links[i][j]?.kind === 'longer').map(c => c.id)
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
		timeSignature: (clip.meter ?? '4/4').split('/').map(Number) as [number, number],
		notes: writtenNotes(clip, offset),
		harmony: [], tags: [], difficulty: clip.difficulty
	};
}

export function beats(ticks: number): string {
	const whole = Math.floor(ticks / 24);
	const fractions: Record<number, string> = { 0: '', 6: '¼', 8: '⅓', 12: '½', 16: '⅔', 18: '¾' };
	const remainder = ticks % 24;
	if (remainder === 0) return String(whole);
	if (fractions[remainder]) return (whole ? String(whole) : '') + fractions[remainder];
	let divisor = 24;
	while (remainder % divisor || 24 % divisor) divisor--;
	return (whole ? whole + ' ' : '') + remainder / divisor + '/' + 24 / divisor;
}

export function scaleLabel(clip: DraftClip): string {
	return clip.outside ? 'Chromatic' : clip.type;
}

/** Compare a self-contained call with a longer version in the same rhythm. */
export function completion(tune: Standard, clip: Clip): Clip | undefined {
	return tune.clips.find(other => other.cut === 'Complete' &&
		clip.fuller.includes(other.id) && relate(clip, other).rhythm);
}

export type ListeningNotes = Record<string, 'keep' | 'revisit'>;

/** Relative quarter beats. The offset anchors the bar even if the preview starts with a pickup. */
export function ridePattern(clip: DraftClip): [number, number][] {
	const start = Math.floor(clip.offset / 24);
	const length = (clip.offset % 24 + clip.notes.reduce((sum, [, ticks]) => sum + ticks, 0)) / 24;
	// Accent the downbeats of groups in triple time, 3+3 and 3+2.
	const pattern = clip.meter === '3/4' ? [2, 0, 1]
		: clip.meter === '6/4' ? [2, 0, 1, 2, 0, 1]
		: clip.meter === '5/4' ? [2, 0, 1, 2, 1] : [0, 1, 0, 1];
	const hits: [number, number][] = [];
	if (clip.ratio <= 0.5) return hits;
	for (let i = 0; i < length; i++) {
		const beat = pattern[(start + i) % pattern.length];
		hits.push([i, beat === 2 ? 0.35 : beat === 1 ? 0.32 : 0.22]);
		if (beat === 1 && i + clip.ratio < length) hits.push([i + clip.ratio, 0.15]);
	}
	return hits;
}

export const sortNames = {
	rank: 'Rank', title: 'Standard', level: 'Level', scale: 'Scale', feel: 'Feel',
	length: 'Note count', beats: 'Beats', cut: 'Truncation', form: 'Phrase form', source: 'Source list', year: 'Year',
	composer: 'Composer', audio: 'Playback', star: 'Starred'
};
export type SortKey = keyof typeof sortNames;

export function entryId(row: Entry): string {
	return row.clip?.sourceId ?? row.clip?.id ?? row.tune.id;
}

function sortValue({ tune, clip }: Entry, key: SortKey, stars: string[]): string | number | undefined {
	switch (key) {
		case 'audio': return Number(!!clip);
		case 'star': return Number(stars.includes(entryId({ tune, clip })));
		case 'scale': return clip && scaleLabel(clip) + ' ' + clip.root;
		case 'length': return clip?.notes.filter(([pitch]) => pitch !== null).length;
		case 'beats': return clip?.notes.reduce((t, [, d]) => t + d, 0);
		case 'feel': return clip?.style ?? tune.guide;
		case 'level': return clip?.overLimit ? Infinity : clip?.level;
		case 'cut': return clip?.cut ?? tune.pending?.[0].cut;
		case 'form': return clip?.form;
		case 'source': return sourceName(clip ? clip.collection : tune.collection);
		default: return tune[key];
	}
}

const collator = new Intl.Collator('en', { sensitivity: 'base', ignorePunctuation: true, numeric: true });
const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export const sourceName = (collection?: DraftClip['collection'] | Standard['collection']) =>
	collection === 'ljs' ? 'Learn Jazz Standards' :
	collection === 'openbook' ? 'Local Openbook' :
	collection === 'both' ? 'Both lists' : collection === 'claude' ? 'Claude' : 'Original';

export interface Selection {
	query: string;
	view: string;
	scale: string;
	range: string;
	cut: string;
	/** ljs (new titles), original, claude, openbook, both (phrase stored once for both lists) or shared (standard on both lists). */
	source?: string;
	form?: string;
	feel?: string;
	blind: boolean;
	stars: string[];
	listening?: ListeningNotes;
	sort: SortKey;
	descending: boolean;
}

function matches({ tune, clip }: Entry, f: Selection): boolean {
	if (!clip && (f.blind || f.scale || f.range || f.form || f.feel)) return false;
	if (f.scale && (!clip || scaleLabel(clip) !== f.scale)) return false;
	if (f.form && clip?.form !== f.form) return false;
	if (f.feel && clip?.style !== f.feel) return false;
	if (f.source) {
		const from = clip ? clip.collection : tune.collection;
		if (f.source === 'ljs' ? tune.collection !== 'ljs'
			: f.source === 'shared' ? tune.collection !== 'both'
			: f.source === 'both' ? clip?.collection !== 'both'
			: f.source === 'openbook' ? from !== 'openbook'
			: f.source === 'claude' ? from !== 'claude' && from !== 'both'
			: from !== undefined && from !== 'both') return false;
	}
	if (f.range === 'over') {
		if (!clip?.overLimit) return false;
	} else if (f.range && clip) {
		if (clip.overLimit) return false;
		const [low, high] = f.range.split('-').map(Number);
		if (clip.level < low || clip.level > high) return false;
	}
	if (f.cut) {
		const cuts = clip ? [clip] : tune.pending ?? [];
		if (!cuts.some(c => f.cut === 'Flagged' ? c.cut !== 'Complete' : c.cut === f.cut)) return false;
	}
	switch (f.view) {
		case 'all': return true;
		case 'ranked': return !!tune.rank;
		case 'missing': return !clip;
		case 'pending': return !clip && !!tune.pending?.length;
		case 'restored': return !!clip?.restored;
		case 'audio': return !!clip;
		case 'star': return f.stars.includes(clip?.id ?? tune.id);
		case 'versions': return tune.clips.length > 1;
		case 'fuller': return !!clip?.fuller.length;
		case 'completion': return !!clip && !!completion(tune, clip);
		case 'review': return !!clip?.review || !!clip?.unverifiedFeel;
		case 'listen': return !!clip?.unverifiedFeel && !f.listening?.[clip.id];
		case 'revisit': return !!clip && f.listening?.[clip.id] === 'revisit';
		case 'progressions': return !!clip?.stage;
		case 'added': return !!clip?.added;
		case 'first': return !!clip?.firstListen;
		case 'revised': return !!clip?.revised;
		case 'documented': return clip?.feelEvidence === 'written';
		case 'local': return !!clip?.score.startsWith('../');
		case 'early': return !!clip && !['claude', 'openbook'].includes(clip.collection ?? '') && clip.score.startsWith('https:');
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
		const versions = f.view === 'progressions' ? tune.progression ?? [] : tune.clips.length ? tune.clips : [undefined];
		const eligible = versions.filter(clip => matches({ tune, clip }, f));
		if (eligible.length) entries.push({
			tune, clip: eligible.find(c => c?.id === choices[tune.id]) ?? (f.view === 'progressions' ? eligible.at(-1) : eligible[0])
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
export function exportStandards(tunes: Standard[], stars?: string[], listening: ListeningNotes = {}): string {
	const rows: unknown[][] = [[
		'Standard', 'Standard ID', 'Rank', 'Year', 'Composer', 'Credits', 'Clip ID', 'Version',
		'Ear training level', 'Difficulty', 'Tonic', 'Scale', 'Lick (quarter beats)', 'Offset (ticks)',
		'MIDI (R = rest)', 'Durations (24 ticks per quarter)', 'Feel', 'Offbeat (%)', 'Feel note',
		'Feel reference', 'Source', 'Score', 'Truncation', 'Boundary note', 'Catalog match',
		'Source list', 'Also in', 'Phrase form', 'Phrase family', 'Fuller versions', 'Outside scale', 'Review note',
		'Nearest scale', 'Meter', 'Unverified feel', 'Listening decision', 'Stage', 'Source clip', 'Title list', 'Feel evidence'
	]];
	for (const tune of tunes) {
		for (const c of tune.clips.length ? tune.clips : [undefined]) {
			if (stars && !stars.includes(c?.id ?? tune.id)) continue;
			rows.push([
				tune.title, tune.id, tune.rank, tune.year, tune.composer, tune.info, c?.id,
				c?.label ?? (tune.pending ? 'Needs complete phrase' : 'Needs score'), c?.overLimit ? 'Over limit' : c?.level, c?.difficulty.level, c?.root, c && scaleLabel(c),
				c?.notes.map(([, d, note]) => note + ' (' + beats(d) + ')').join('  '), c?.offset,
				c?.notes.map(([p]) => p ?? 'R').join(' '), c?.notes.map(([, d]) => d).join(' '),
				c?.style ?? tune.guide, c && Math.round(c.ratio * 100), c?.styleNote, c?.styleSource ?? tune.ref,
				c?.source ?? tune.pending?.map(p => p.source).join(' | '),
				c?.score ?? tune.pending?.map(p => p.score).join(' | '),
				c?.cut ?? tune.pending?.map(p => p.cut).join(' | '),
				c?.boundary ?? tune.scoreNote ?? tune.pending?.map(p => p.id + ' · ' + p.boundary).join(' | '), c?.catalog,
				sourceName(c ? c.collection : tune.collection), c?.also && c.also.id + ' · ' + c.also.source + ' · ' + c.also.score,
				c?.form, c?.family || '', c?.fuller.join(' '), c?.outside, c?.review,
				c?.outside && c.type, c && (c.meter ?? '4/4'), c?.unverifiedFeel ? 'Yes' : '',
				c && listening[c.sourceId ?? c.id], c?.stage, c?.sourceId, sourceName(tune.collection), c?.feelEvidence
			]);
		}
	}
	return '\uFEFF' + rows.map(row => row.map(v => {
		const value = String(v ?? '').replace(/^[=+@-]/, "'$&");
		return '"' + value.replaceAll('"', '""') + '"';
	}).join(',')).join('\r\n') + '\r\n';
}
