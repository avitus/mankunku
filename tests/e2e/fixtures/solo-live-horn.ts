import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect } from './test';
import { seedOnboardedAnonymous } from './storage';
import { stubCdnInstrumentSamples } from './audio';

/**
 * What solo-listening-live-horn.spec.ts and
 * solo-listening-live-horn-released-band.spec.ts share: the horn, the lab as
 * both open it, and the take each plays and exports.
 *
 * The two bands were one test in solo-listening.spec.ts until 2026-12-14: a
 * 24-bar take and then a 12-bar one, 72 seconds of playback that CI could only
 * schedule as one unit. Each take is its own test in its own file now, so a
 * full run plays them side by side. Each still plays whole and is judged as
 * before; the released band's take opens a fresh page instead of following
 * the answering one, so it checks for itself that the horn was heard (the
 * answering take used to show that before it began). What the split no longer
 * plays is the second take on a page that has already answered one.
 */

/** The C sharp above the treble staff's middle line. */
export const HORN = 73;

/** A phrase end the listener reported while its bar sounded. */
export interface Receipt {
	windowBar: number;
	provisional?: true;
	feature: { barIndex: number; source: string; noteDensity: number; release?: { beat: number; midi: number } };
}

/** One piano chord of the exported take. */
export interface Chord {
	absBeat: number;
	velocity: number;
	soloistAnswer?: { fromBar: number; heardMidi: number; topMidi: number; exact: boolean };
}

/**
 * What a take leaves to judge: its definition, the bars in which the listener
 * heard the horn play, the phrase ends heard and the piano's chords.
 */
export interface LiveHornTake {
	definition: { soloistKeysVersion?: 1; soloistAnswerLift?: number; totalBars: number };
	/** Zero-based bars with a microphone reading that holds notes, each once. */
	heardBars: number[];
	ends: Receipt[];
	chords: Chord[];
}

/**
 * A horn that plays the first beat and a bit of every bar on one note and then stops: a phrase end in every
 * bar, early enough to be answered. The lab's status line starts the horn, so its bars line up with the band's.
 */
export async function phrasingHorn(page: Page, midi: number): Promise<void> {
	await page.addInitScript(({ frequency }) => {
		const state = { calls: 0, stopped: 0, start: (_barSeconds: number, _bars: number, _leadSeconds: number) => {} };
		Object.assign(window, { __soloMic: state });
		MediaDevices.prototype.getUserMedia = async () => {
			state.calls++;
			const context = new AudioContext();
			await context.resume();
			const source = context.createOscillator();
			const gain = context.createGain();
			gain.gain.value = 0;
			source.frequency.value = frequency;
			const destination = context.createMediaStreamDestination();
			source.connect(gain).connect(destination);
			source.start();
			state.start = (barSeconds, bars, leadSeconds) => {
				const first = context.currentTime + leadSeconds;
				for (let bar = 0; bar < bars; bar++) {
					gain.gain.setValueAtTime(0.2, first + bar * barSeconds + 0.05);
					gain.gain.setValueAtTime(0, first + bar * barSeconds + 0.6);
				}
			};
			for (const track of destination.stream.getTracks()) {
				const stop = track.stop.bind(track);
				track.stop = () => { state.stopped++; stop(); source.stop(); void context.close(); };
			}
			return destination.stream;
		};
	}, { frequency: 440 * 2 ** ((midi - 69) / 12) });
}

/** Open the microphone lab on the F blues at 120 BPM with the horn standing by; the piano answers by default. */
export async function openLiveHornLab(page: Page): Promise<void> {
	await seedOnboardedAnonymous(page);
	await phrasingHorn(page, HORN);
	await stubCdnInstrumentSamples(page);
	await page.goto('/diagnostics/backing-mixer');
	await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption('swing');
	await page.getByRole('slider').first().fill('120');
	await page.getByTestId('lab-preset').selectOption('lab-blues-f');
	await expect(page.getByTestId('lab-answering')).toBeChecked();
	await expect(page.getByTestId('lab-answering-scope')).toContainText('by about beat 3 at this tempo');
}

/** Start the horn the moment the band starts, play a take through and export it. */
export async function playLiveHornTake(page: Page, button: 'lab-adapt' | 'lab-adapt-loops', bars: number): Promise<LiveHornTake> {
	await page.evaluate((bars) => {
		const status = document.querySelector('[data-testid="lab-observation-status"]')!;
		const observer = new MutationObserver(() => {
			if (!status.textContent?.includes('Listening and adapting')) return;
			observer.disconnect();
			// The status changes about three tenths of a second before the first bar sounds.
			(window as unknown as { __soloMic: { start(barSeconds: number, bars: number, leadSeconds: number): void } }).__soloMic.start(2, bars, 0.3);
		});
		observer.observe(status, { childList: true, characterData: true, subtree: true });
	}, bars);
	await page.getByTestId(button).click({ timeout: 5000 });
	await expect(page.getByTestId('lab-observation-status')).toContainText(/Adaptive (pass|loops) complete/, { timeout: 90_000 });
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export events JSON' }).click();
	const data = JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
	expect(data.rollingTake.session.status).toBe('complete');
	const receipts = data.rollingTake.session.receipts as Receipt[];
	return { definition: data.rollingTake.definition as LiveHornTake['definition'],
		heardBars: [...new Set(receipts.filter(receipt => receipt.feature.source === 'microphone' && receipt.feature.noteDensity > 0)
			.map(receipt => receipt.windowBar))],
		ends: receipts.filter(receipt => receipt.feature.release),
		chords: data.compEvents as Chord[] };
}
