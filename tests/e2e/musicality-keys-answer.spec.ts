import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { causalProvenance, exportTake } from './fixtures/musicality-listening';
import { listeningGuides } from '../../src/lib/musicality/listening-cues';
import { answers, chords, openGuide } from './fixtures/musicality-keys-answer';

// The 0.48.0 band's take is in musicality-keys-answer-released-band.spec.ts.
test('the Fly Me to the Moon guide plays a whole tune in which the piano answers the sax where a phrase ends', async ({ page }) => {
	requireRealtimeAudio(page);
	// One take of 128 bars at 120 BPM, a little over four minutes.
	test.setTimeout(480_000);
	await openGuide(page);
	const guide = page.getByRole('region', { name: 'Soloist-following guide' });
	await expect(guide).toContainText('Follow the piano in the bar after each sax phrase ends.');
	await expect(guide).toContainText('bars 40, 54, 62, 82 and 89');
	await expect(page.getByTestId('follow-band')).toHaveText('This piano answers the sax.');
	const score = page.getByTestId('listening-score');
	for (const cue of listeningGuides['keys-answer']) {
		await expect(score.locator(`text[data-marker-id="listening-cue-${cue.first}"]`).first()).toHaveText(cue.note);
	}
	for (const label of ['Head in · A', 'Solo 1 · B', 'Solo 2 · A', 'Head out · B']) await expect(score).toContainText(label);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 330_000 });
	const answering = await exportTake(page);
	expect(answering.completion).toBe('complete');
	expect(answering.session.bars).toHaveLength(128);
	expect(answering.session.bars.map(bar => bar.context.role).join('')).toBe('head'.repeat(32) + 'solo'.repeat(64) + 'head'.repeat(32));
	const heard = causalProvenance(answering.playback).soloFollow!;
	expect(heard.condition).toBe('following');
	expect(heard.heard.every(window => window.barIndex >= 32 && window.barIndex < 96)).toBe(true);
	// The band is told of every phrase end before it commits the next bar.
	expect(heard.heard.filter(window => window.early && window.release).map(window => window.barIndex + 1))
		.toEqual([35, 39, 43, 49, 53, 57, 61, 66, 70, 74, 81, 85, 88, 92]);
	// Five of the fourteen breaths are answered, in the bars the score cues.
	expect(answers(answering)).toEqual([40, 54, 62, 82, 89]);
	expect(listeningGuides['keys-answer'].filter(cue => cue.note === 'Piano answers').map(cue => cue.first)).toEqual(answers(answering));
	for (const bar of answers(answering)) {
		for (const chord of chords(answering, bar).filter(event => event.soloistAnswer)) {
			expect(chord.notes.at(-1)).toBe(chord.soloistAnswer!.topMidi);
			expect(chord.soloistAnswer!.fromBar).toBe(bar - 2);
		}
	}
	expect(chords(answering, 40).find(event => event.soloistAnswer)!.soloistAnswer).toMatchObject({ heardMidi: 68, topMidi: 67, exact: false });
	expect(chords(answering, 82).find(event => event.soloistAnswer)!.soloistAnswer).toMatchObject({ heardMidi: 76, topMidi: 76, exact: true });
	// Under the run the piano keeps one two-note chord a bar.
	for (const bar of [77, 78, 79, 80, 81]) {
		expect(chords(answering, bar), `bar ${bar}`).toHaveLength(1);
		expect(chords(answering, bar)[0].notes).toHaveLength(2);
	}
	await expect(page.getByRole('button', { name: 'Hear the 0.48.0 band' })).toBeEnabled();
});
