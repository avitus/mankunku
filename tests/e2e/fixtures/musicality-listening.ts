/**
 * Shared setup and assertions for the musicality-listening-*.spec.ts files.
 *
 * These were one spec file until 2026-11-12. Smarter Testing splits the e2e
 * suite by FILE, so its 53 minutes of real-audio-clock tests (all three
 * browsers) always ran on one CI node and set the whole job to ~41 minutes.
 * Keep each listening spec small enough to balance; add a new file rather than
 * growing one.
 */
import type { Download, Locator, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test, expect } from './test';
import { seedOnboardedAnonymous } from './storage';
import { stubCdnInstrumentSamples } from './audio';
import { requireRealtimeAudio } from './realtime-audio';
import type { MusicianDecisionCard } from '../../../src/lib/musicality/musician-decisions';
import type { CausalListeningProvenance, ListeningSnapshot } from '../../../src/lib/musicality/listening-player';
import type { ListeningTuneBar } from '../../../src/lib/musicality/listening-tunes';

export interface ListeningEvidence {
	session: { tuneId: string; headBars: number; chorusBars: number; soloChoruses: number; bars: ListeningTuneBar[]; source?: unknown };
	completion: 'complete' | 'partial';
	playback: ListeningSnapshot;
	marks: { barIndex: number; elapsedBeats: number; note: string }[];
	decisions: MusicianDecisionCard[];
	review?: { barIndex: number; decisions: MusicianDecisionCard[] };
}

/** What the three musician cards said in one page task while a bar was sounding, with runs of white space made one space. */
export interface BarShown { bar: number; bass: string; piano: string; drums: string }

/** The log `recordBars` keeps in the page, on `__listeningAudio`. */
interface BarLog {
	/** The take the log belongs to: the position row's start time. */
	take?: string | null;
	/** Bar → every different reading of the cards while that bar was sounding, oldest first. */
	shown?: Record<number, BarShown[]>;
	/** Bar → what to do in the first task that shows it sounding. */
	atBar?: Record<number, () => void>;
}

/** What the listening page shows for its bar, with the live audio clock, read in one page task. */
export interface DecisionPosition {
	origin: number;
	bar: number;
	now?: number;
	arc: { bar: number; phase: string | null } | null;
	pianoEvidence: string;
	cards: number[];
	counts: number[];
}

/**
 * The seed every take in this spec plays unless a test names another. The desk
 * draws a fresh energy seed on mount, and the seed decides which exchanges a
 * take contains: on the 0.16.1 engine the scalar bass continuation below
 * occurs under 209 of the first 300 seeds and the 180 BPM drum statement under
 * 16. Unpinned, each run auditioned a different take (main's first hosted run
 * of this spec failed 13 tests, 2026-11-12).
 */
export const TAKE_SEED = 2;

/** The desk's own pitch spelling (musician-decisions.ts `noteName`). */
export const noteName = (midi: number): string =>
	`${['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'][((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

export const TOP_NOTE_LINE = /Chord (\d) top-note target: ([A-G]♭?\d); actual top: ([A-G]♭?\d)/g;

/**
 * Wait until the piano card of the SOUNDING bar shows `pattern` at or after
 * `minBar`, and return that bar with the card's text, read in one page task.
 */
export async function awaitPianoEvidence(page: Page, pattern: RegExp, minBar: number, timeout: number): Promise<{ bar: number; text: string }> {
	const handle = await page.waitForFunction(([source, flags, minBar]) => {
		const row = document.querySelector('[data-testid="listening-position"]');
		const card = document.querySelector('[data-testid="musician-piano"]');
		const value = row?.getAttribute('data-bar-index');
		if (!card || value === null || value === undefined || value === '') return null;
		const bar = Number(value);
		if (bar < (minBar as number) || Number(card.getAttribute('data-bar-index')) !== bar) return null;
		const text = card.textContent ?? '';
		return new RegExp(source as string, flags as string).test(text) ? { bar, text } : null;
	}, [pattern.source, pattern.flags.replace('g', ''), minBar] as const, { timeout, polling: 40 });
	return handle.jsonValue() as Promise<{ bar: number; text: string }>;
}

/**
 * Every top-note line the card showed for `bar` must describe the chord the
 * take scheduled there: same chord number, same target, same sounding top.
 */
export function assertTopNoteLines(text: string, playback: ListeningSnapshot, bar: number): { chord: number; target: string; actual: string }[] {
	const generated = playback.generated!;
	const chords = generated.compEvents.filter(event => Math.floor(parseInt(event.time, 10) / playback.ppq / 4) === bar);
	const lines = [...text.matchAll(TOP_NOTE_LINE)].map(match => ({ chord: Number(match[1]), target: match[2], actual: match[3] }));
	expect(lines.length).toBeGreaterThan(0);
	for (const line of lines) {
		const event = chords[line.chord - 1];
		expect(event).toBeDefined();
		const trace = generated.ensembleDevelopment!.pianoVoicings!.find(entry => entry.time === event.time && entry.absBeat === event.absBeat)!;
		expect(trace.notes).toEqual(event.notes);
		const top = trace.decision.topLine!;
		expect(top.eligible).toBe(true);
		expect(top.actualMidi).toBe(Math.max(...event.notes));
		expect(top.distance).toBe(Math.abs(top.actualMidi - top.targetMidi));
		expect([noteName(top.targetMidi), noteName(top.actualMidi)]).toEqual([line.target, line.actual]);
	}
	return lines;
}

/** Observe real Web Audio dispatch without replacing its clock or the renderer. */
export async function observeAudio(page: Page, seed: number = TAKE_SEED): Promise<void> {
	await page.addInitScript((seed) => {
		// The desk's only single-word draw is its energy seed; everything else keeps real entropy.
		const random = crypto.getRandomValues.bind(crypto);
		crypto.getRandomValues = ((array: ArrayBufferView<ArrayBuffer>) => {
			if (array instanceof Uint32Array && array.length === 1) { array[0] = seed; return array; }
			return random(array);
		}) as typeof crypto.getRandomValues;
		const state = { contexts: [] as BaseAudioContext[], starts: 0, lastScheduledTime: 0, microphoneCalls: 0 };
		(window as unknown as { __listeningAudio: typeof state }).__listeningAudio = state;
		// WebKit may recreate navigator.mediaDevices; the prototype survives wrapper GC.
		MediaDevices.prototype.getUserMedia = async function () {
			state.microphoneCalls++;
			throw new Error('Listening must not request the microphone');
		};
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (!state.contexts.includes(this.context)) state.contexts.push(this.context);
			state.starts++;
			state.lastScheduledTime = Math.max(state.lastScheduledTime, args[0] ?? this.context.currentTime);
			return Reflect.apply(start, this, args);
		};
	}, seed);
}

/** Opens /musicality as an onboarded anonymous player with observed audio at 240 BPM. */
export async function setup(page: Page, seed: number = TAKE_SEED): Promise<void> {
	await seedOnboardedAnonymous(page);
	await observeAudio(page, seed);
	await stubCdnInstrumentSamples(page);
	await page.goto('/musicality?view=studio');
	await page.getByTestId('listening-tempo').fill('240');
}

/** Downloads the take's listening export and parses it. */
export async function exportTake(page: Page): Promise<ListeningEvidence> {
	const notes = page.locator('details.take-notes');
	if (!(await notes.evaluate((element) => (element as HTMLDetailsElement).open))) await notes.locator('summary').click();
	const download = page.waitForEvent('download');
	await page.getByTestId('listening-export').click();
	return readTakeDownload(await download);
}

/** Reads the evidence file written by the listening desk. */
export async function readTakeDownload(download: Download): Promise<ListeningEvidence> {
	const path = await download.path();
	expect(path).not.toBeNull();
	return JSON.parse(await readFile(path!, 'utf8')) as ListeningEvidence;
}

/** Asserts the take came from the causal rolling engine and returns its provenance. */
export function causalProvenance(playback: ListeningSnapshot): CausalListeningProvenance {
	expect(playback.provenance?.engine).toBe('causal-rolling');
	if (playback.provenance?.engine !== 'causal-rolling') throw new Error('Expected a causal take');
	return playback.provenance;
}

/** Every export contains only committed bars; an earlier downloaded score stays a prefix. */
export function assertCommittedPrefix(previous: ListeningSnapshot, current: ListeningSnapshot): void {
	expect(current.provenance?.engine).toBe('causal-rolling');
	expect(current.provenance!.committedBars).toBeGreaterThanOrEqual(previous.provenance!.committedBars);
	for (const field of ['bassEvents', 'compEvents', 'drumEvents'] as const) {
		const prefix = previous.generated![field];
		expect(current.generated![field].slice(0, prefix.length)).toEqual(prefix);
	}
	expect(current.generated!.ensemblePlan!.bars.slice(0, previous.provenance!.committedBars))
		.toEqual(previous.generated!.ensemblePlan!.bars);
	expect(current.generated!.ensembleDevelopment!.pianoFeedback!.slice(0, previous.provenance!.committedBars))
		.toEqual(previous.generated!.ensembleDevelopment!.pianoFeedback);
}

/** Asserts each committed bar's piano feedback matches the comp and drum events that sounded. */
export function assertActualFeedback(playback: ListeningSnapshot): void {
	const generated = playback.generated!;
	const feedback = generated.ensembleDevelopment!.pianoFeedback!;
	expect(feedback).toHaveLength(playback.provenance!.committedBars);
	for (const entry of feedback) {
		expect(entry.acceptedAttacks).toEqual(generated.compEvents.filter(event => Math.floor(event.absBeat! / 4) === entry.barIndex)
			.map(({ time, absBeat, notes }) => ({ time, absBeat, notes })));
		if (entry.source) {
			expect(entry.source.barIndex).toBe(entry.barIndex - 1);
			for (const hit of entry.source.hits) {
				expect(hit.role).toBe('commentary');
				// The sounding hit may carry an expression receipt the source copy omits.
				expect(generated.drumEvents).toContainEqual(expect.objectContaining(hit));
			}
		}
		if (entry.action === 'yield') {
			expect(entry.source!.hits.length).toBeGreaterThanOrEqual(2);
			// Since the accompaniment policy (engine 0.3, 2026-11-08) a yield thins
			// the bar's harmony instead of always emptying it.
			expect(entry.originalMaxAttacks).toBeGreaterThan(0);
			expect(entry.effectiveMaxAttacks).toBeLessThan(entry.originalMaxAttacks);
			expect(entry.acceptedAttacks.length).toBeLessThanOrEqual(entry.effectiveMaxAttacks);
		}
	}
}

/** Asserts the listening page never requested the microphone. */
export async function assertNoMicrophone(page: Page): Promise<void> {
	expect(await page.evaluate(() => (window as unknown as { __listeningAudio: { microphoneCalls: number } }).__listeningAudio.microphoneCalls)).toBe(0);
}

/** The bar index the listening position row reports, or -1 before playback. */
export async function soundingBar(page: Page): Promise<number> {
	const value = await page.getByTestId('listening-position').getAttribute('data-bar-index');
	return value === null || value === '' ? -1 : Number(value);
}

/** How many audio buffer sources the page has started. */
export async function sourceStarts(page: Page): Promise<number> {
	return page.evaluate(() => (window as unknown as { __listeningAudio: { starts: number } }).__listeningAudio.starts);
}

/** Starts playback and waits until the given bar is sounding. */
export async function playToBar(page: Page, bar: number = 1): Promise<void> {
	requireRealtimeAudio(page);
	await page.getByTestId('listening-play').click();
	await expect.poll(() => soundingBar(page), { timeout: 20_000 }).toBeGreaterThanOrEqual(bar);
}

/**
 * Starts a log, kept by the page, of what the three musician cards showed while
 * each bar of a take was sounding. Call it before playback starts.
 *
 * A test that waits for bar N and then asks the page what its cards say is told
 * about whichever bar the page has reached when the question arrives. The wait
 * can answer up to a second into the bar, or step over a bar shorter than its
 * interval, and each question after it is another round trip. On a slow CI
 * node a read has come back from a later bar than the step before it (main
 * pipeline 1630, job 6716, 2026-12-22 UTC). The page writes this log itself, in
 * the task that sees the bar, so `barShown` reads bar N whenever the test gets
 * to it and `clickAtBar` acts in bar N.
 */
export async function recordBars(page: Page): Promise<void> {
	await page.evaluate(() => {
		const state = (window as unknown as { __listeningAudio: BarLog }).__listeningAudio;
		if (state.shown) return;
		state.shown = {};
		state.atBar = {};
		setInterval(() => {
			const row = document.querySelector('[data-testid="listening-position"]');
			// After a stop the row shows the bar under review, which is not sounding.
			if (document.querySelector('[data-testid="listening-status"]')?.textContent !== 'Playing') return;
			const value = row?.getAttribute('data-bar-index');
			if (value === null || value === undefined || value === '') return;
			const cards = ['bass', 'piano', 'drums'].map(name => document.querySelector(`[data-testid="musician-${name}"]`));
			// The row and the cards are drawn from one snapshot. A task that finds them apart has no reading.
			if (cards.some(card => card?.getAttribute('data-bar-index') !== value)) return;
			const take = row!.getAttribute('data-start-audio-time');
			if (take !== state.take) {
				state.take = take;
				state.shown = {};
			}
			const bar = Number(value);
			const [bass, piano, drums] = cards.map(card => (card!.textContent ?? '').replace(/\s+/g, ' ').trim());
			const readings = (state.shown![bar] ??= []);
			const last = readings.at(-1);
			if (!last) {
				const act = state.atBar![bar];
				delete state.atBar![bar];
				act?.();
			}
			if (!last || last.bass !== bass || last.piano !== piano || last.drums !== drums) readings.push({ bar, bass, piano, drums });
		}, 20);
	});
}

/**
 * What the cards said while `bar` was sounding, from the log `recordBars` keeps.
 *
 * It is the first reading of that bar in which each card holds every text
 * `wanted` names for it (a card can gain a line part-way through its bar), and
 * those texts are asserted. Once the bar has gone by without them it is the
 * bar's last reading, so the failure shows what the card said. It answers as
 * soon as the log can, and the same whether the test asks in time or late. A
 * take that has ended will never reach the bar, so that fails at once with the
 * status the page shows ("Unable to play" after a missed scheduling deadline).
 */
export async function barShown(page: Page, bar: number, timeout: number,
	wanted: Partial<Record<'bass' | 'piano' | 'drums', string[]>> = {}): Promise<BarShown> {
	const handle = await page.waitForFunction(([bar, wanted]) => {
		const { shown } = (window as unknown as { __listeningAudio: BarLog }).__listeningAudio;
		if (!shown) throw new Error('recordBars(page) must run before playback starts');
		const status = document.querySelector('[data-testid="listening-status"]')?.textContent ?? '';
		const readings = shown[bar] ?? [];
		const found = readings.find(reading => (['bass', 'piano', 'drums'] as const).every(card =>
			(wanted[card] ?? []).every(text => reading[card].includes(text))));
		if (found) return { reading: found, status };
		const gone = Object.keys(shown).some(key => Number(key) > bar);
		const ended = ['Stopped', 'Take complete', 'Unable to play'].includes(status);
		return gone || ended ? { reading: readings.at(-1) ?? null, status } : null;
	}, [bar, wanted] as const, { timeout, polling: 40 });
	const { reading, status } = await handle.jsonValue() as { reading: BarShown | null; status: string };
	expect(reading?.bar, `the page showed bar ${bar} while it sounded (its status now: "${status}")`).toBe(bar);
	for (const card of ['bass', 'piano', 'drums'] as const) {
		for (const text of wanted[card] ?? []) expect(reading![card], `${card} card in bar ${bar}`).toContain(text);
	}
	return reading!;
}

/**
 * Has the page click `button` itself, in the first task in which it shows `bar`
 * sounding. A click sent from the test lands when its round trips are done,
 * which can be in a later bar; this one cannot. The trial click first makes
 * every check a real click makes (visible, enabled, not covered). Needs
 * `recordBars`, and a bar that has not sounded yet.
 */
export async function clickAtBar(button: Locator, bar: number): Promise<void> {
	await button.click({ trial: true });
	await button.evaluate((element, bar) => {
		const state = (window as unknown as { __listeningAudio: BarLog }).__listeningAudio;
		if (!state.shown || !state.atBar) throw new Error('recordBars(page) must run before playback starts');
		if (state.shown[bar]) throw new Error(`Bar ${bar} has already sounded`);
		state.atBar[bar] = () => (element as HTMLElement).click();
	}, bar);
}

/**
 * Runs in the page. Reads the position row, the arc, the three musician cards
 * and the live audio clock in one task, so no clock poll falls between them.
 * With `atExport` it reads nothing now: it arms the next click on "Export
 * take" to take that reading inside the click's own task, ahead of the page's
 * handler, and leaves it in `__listeningAudio.exportPosition`.
 */
const readDecisionPosition = (atExport: boolean): DecisionPosition | null => {
	const audio = (window as unknown as { __listeningAudio: { contexts: BaseAudioContext[]; exportPosition?: DecisionPosition } }).__listeningAudio;
	/** Read the position row, the arc, the three musician cards and the audio clock from the page as it stands now. */
	const read = (): DecisionPosition => {
		const row = document.querySelector('[data-testid="listening-position"]')!;
		const arc = document.querySelector('[data-testid="listening-performance-arc"]');
		return { origin: Number(row.getAttribute('data-start-audio-time')), bar: Number(row.getAttribute('data-bar-index')),
			now: audio.contexts.at(-1)?.currentTime,
			arc: arc ? { bar: Number(arc.getAttribute('data-bar-index')), phase: arc.getAttribute('data-phase') } : null,
			pianoEvidence: document.querySelector('[data-testid="musician-piano"]')?.textContent ?? '',
			cards: ['bass', 'piano', 'drums'].map((instrument) =>
				Number(document.querySelector(`[data-testid="musician-${instrument}"]`)?.getAttribute('data-bar-index'))),
			counts: ['bass', 'piano', 'drums'].map((instrument) => Number.parseInt(
				document.querySelector(`[data-testid="musician-${instrument}"] summary`)?.textContent ?? '', 10)) };
	};
	if (!atExport) return read();
	audio.exportPosition = undefined;
	// On the document and in the capture phase: before the page's own click
	// handler, and still there if the button is drawn again in between.
	/** On the first click inside the "Export take" button, remove this listener and store a reading in `__listeningAudio.exportPosition`. */
	const onClick = (event: Event): void => {
		if (!(event.target as Element | null)?.closest?.('[data-testid="listening-export"]')) return;
		document.removeEventListener('click', onClick, true);
		audio.exportPosition = read();
	};
	document.addEventListener('click', onClick, true);
	return null;
};

/** The cards all show the row's bar, and the audio clock is in that bar. */
function expectOnClock(position: DecisionPosition, tempo: number): void {
	expect(position.origin).toBeGreaterThan(0);
	expect(position.now).toBeDefined();
	expect(position.cards).toEqual([position.bar, position.bar, position.bar]);
	// A 150 ms allowance covers the 40 ms UI poll; it does not allow scheduling
	// lookahead to advance the cards to a future bar.
	const elapsed = position.now! - position.origin;
	const barSeconds = 240 / tempo;
	expect(elapsed).toBeGreaterThanOrEqual(position.bar * barSeconds);
	expect(elapsed).toBeLessThan((position.bar + 1) * barSeconds + 0.15);
}

/** Asserts the musician cards show the bar the audio clock is in. */
export async function assertDecisionClock(page: Page, tempo: number = 240): Promise<void> {
	expectOnClock((await page.evaluate(readDecisionPosition, false))!, tempo);
}

/**
 * Exports the take and asserts, for the instant of that export, what
 * `assertDecisionClock` asserts and that the arc and the cards match the
 * exported score's events for the sounding bar.
 *
 * The page's position is read inside the click that makes the export, never
 * after the download. A rolling take commits a bar at a time while it plays
 * and an export holds only the bars committed so far, often none past the
 * sounding one, so a position read later can be in a bar the export does not
 * hold. Read after the download it came 0.06–0.08 s behind the export in the
 * sandbox and passed. On one slow CI node the page had reached a bar the
 * export had no plan for, and the arc it showed was compared with null on all
 * three attempts (main pipeline 1630, job 6716, 2026-12-22 UTC).
 */
export async function exportTakeOnClock(page: Page, tempo: number = 240): Promise<ListeningEvidence> {
	await page.evaluate(readDecisionPosition, true);
	const evidence = await exportTake(page);
	const position = await page.evaluate(() =>
		(window as unknown as { __listeningAudio: { exportPosition?: DecisionPosition } }).__listeningAudio.exportPosition ?? null);
	expect(position, 'the position read inside the export click').not.toBeNull();
	expectOnClock(position!, tempo);
	const score = evidence.playback;
	// One snapshot made both: the row shows the bar the export calls sounding,
	// and the export holds that bar.
	expect(position!.bar).toBe(score.barIndex);
	expect(position!.bar).toBeLessThan(score.provenance!.committedBars);
	expect(score.generated).not.toBeNull();
	const generated = score.generated!;
	const bar = position!.bar;
	/** Whether a scheduled event falls in the sounding bar. */
	const inBar = (event: { time: string }): boolean => Math.floor(parseInt(event.time, 10) / score.ppq / 4) === bar;
	const plannedArc = generated.ensemblePlan?.bars[bar]?.performanceEnergy;
	expect(position!.arc).toEqual(plannedArc ? { bar, phase: plannedArc.phase } : null);
	const heardThree = generated.ensembleDevelopment?.pianoVoicings?.some(entry => inBar(entry) &&
		entry.decision.rootlessTexture?.applied === 'three' && entry.notes.length === 3) ?? false;
	expect(position!.pianoEvidence.includes('texture: three-note rootless support')).toBe(heardThree);
	if (generated.ensemblePlan?.bars[bar]?.piano.rootlessTexture)
		expect(position!.pianoEvidence).toContain('Planned rootless texture:');
	// A chord can contain separate release groups on the same attack.
	expect(position!.counts).toEqual([generated.bassEvents.filter(inBar).length,
		new Set(generated.compEvents.filter(inBar).map(event => event.time)).size,
		generated.drumEvents.filter(inBar).length]);
	return evidence;
}
