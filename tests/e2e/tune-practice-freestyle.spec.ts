/**
 * /tunes/[id]?licks=1 — the Freestyle sessions and the lick prompts of a
 * Points session. The setup screen is in `tune-practice.spec.ts`; the helpers
 * are in `fixtures/tune-practice-session.ts`.
 *
 * These tests were one file, `tune-practice.spec.ts`, until 2026-12-13. It was
 * split because CI hands whole spec files to nodes, and that one kept a node
 * busy for about four and a half minutes. Add a new file rather than growing
 * one.
 */

import { renderSyntheticSax, syntheticSoloScore } from '../../src/lib/musicality/synthetic-sax';
import { encodeWavMono16 } from '../../src/lib/audio/wav';
import { test, expect } from './fixtures/test';
import { SAINTS_USER_TUNE, seedOnboardedAnonymous, seedStorage, seedTunes, seedUserLicks } from './fixtures/storage';
import { audibleSample, installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { autumnLeavesFixture, setTempoMax, startPracticeSession } from './fixtures/tune-practice-session';

/**
 * Live session: the chart must remain visible through the head→changes swap
 * and the first insertion window. Regression for the Firefox report where
 * Autumn Leaves' score vanished as soon as the first lick point arrived
 * (stale translateY after re-render + unstable follow viewport height).
 *
 * Serial: both tests own Tone/AudioContext; parallel starts flake.
 */
test.describe.serial('tune practice session follow-scroll', () => {
	test('Freestyle records both stems, reopens a take and seeks to its bar', async ({ page, browserName }) => {
		test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Headless Linux Firefox lacks a full-duplex audio device.');
		test.setTimeout(150_000);
		await seedOnboardedAnonymous(page);
		await seedTunes(page, [SAINTS_USER_TUNE]);
		const micRate = 24000;
		const mic = renderSyntheticSax(syntheticSoloScore, micRate);
		await installAudioMock(page, { countGetUserMediaCalls: true, microphoneWav: encodeWavMono16(mic, micRate) });
		await stubCdnInstrumentSamples(page, audibleSample());
		await page.goto('/tunes/e2e-when-the-saints?licks=1');
		await page.getByRole('combobox', { name: 'Practice mode' }).selectOption('freestyle');
		const band = page.getByRole('switch', { name: /backing track/i });
		if (await band.getAttribute('aria-checked') === 'false') await band.click();
		await setTempoMax(page);
		await expect(page.getByText(/Signing in removes guest takes/)).toBeVisible();
		await page.getByLabel('Record this take on this device').check();
		await startPracticeSession(page);
		await expect(page.getByText('Recording take', { exact: true })).toBeVisible();
		await expect(page.getByTestId('tune-chord-chart')).toBeVisible({ timeout: 60_000 });
		await page.getByRole('button', { name: /^stop$/i }).click();
		await expect(page.getByText('No known licks recognized this take.', { exact: true })).toBeVisible();
		await page.getByText('Saved Freestyle takes (1)').click();
		const player = page.locator('audio[controls]');
		await expect(player).toHaveAttribute('src', /^blob:/);
		await expect(page.getByRole('combobox', { name: 'Take', exact: true })).toContainText('Ended early');
		for (const stem of ['Sax', 'Band']) {
			const previous = await player.getAttribute('src');
			await page.getByRole('combobox', { name: 'Listen to' }).selectOption(stem);
			await expect(player).toHaveAttribute('src', /^blob:/);
			await expect(player).not.toHaveAttribute('src', previous!);
			const signal = await player.evaluate(async (el: HTMLAudioElement) => {
				const response = await fetch(el.src);
				const bytes = await response.arrayBuffer();
				const pcm = new Int16Array(bytes, 44);
				const sampleRate = new DataView(bytes).getUint32(24, true);
				let maximum = 0;
				for (const sample of pcm) maximum = Math.max(maximum, Math.abs(sample));
				// Inspect the left channel of stable 100 ms windows. The mic stem
				// must contain the changing solo even when the input starts before the count-in.
				const pitches: number[] = [];
				const block = 2 * Math.floor(sampleRate / 10);
				for (let start = 0; start + block <= pcm.length; start += block) {
					let crossings = 0;
					for (let i = start + 2; i < start + block; i += 2) {
						if (pcm[i - 2] <= 0 && pcm[i] > 0) crossings++;
					}
					if (crossings) pitches.push(Math.round(69 + 12 * Math.log2(crossings * 10 / 440)));
				}
				return { maximum, pitches };
			});
			expect(signal.maximum, stem + ' WAV has audible samples').toBeGreaterThan(32);
			if (stem === 'Sax') {
				const present = new Set(signal.pitches);
				const expected = new Set(syntheticSoloScore.map(note => note.midi));
				expect([...expected].filter(midi => present.has(midi)).length).toBeGreaterThanOrEqual(4);
			}
		}
		await player.evaluate((el: HTMLAudioElement) => el.play());
		await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
		await player.evaluate((el: HTMLAudioElement) => el.pause());
		await page.getByRole('combobox', { name: 'Start at' }).selectOption({ index: 1 });
		await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(1);
		expect(await page.evaluate(() => (window as Window & { __gumCount?: number }).__gumCount)).toBe(1);
		expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.includes('__guest-takes')))).toEqual([]);
		await page.reload();
		expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.includes('__guest-takes')))).toEqual([]);
		await page.getByText('Saved Freestyle takes (1)').click();
		await expect(page.getByRole('link', { name: 'Download WAV' })).toBeVisible();
		await page.getByRole('button', { name: 'Delete take' }).click();
		await expect(page.getByText('Saved Freestyle takes (1)')).toHaveCount(0);
	});

	test('freestyle with the backing off does not claim the band was listening', async ({ page, browserName }) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		test.setTimeout(150_000);

		await seedOnboardedAnonymous(page);
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/e2e-when-the-saints?licks=1');

		await expect(page.getByRole('button', { name: /^play$/i })).toBeVisible();

		await page.getByRole('combobox', { name: 'Practice mode' }).selectOption({ label: 'Freestyle' });
		await expect(page.getByRole('switch', { name: /backing track/i }))
			.toHaveAttribute('aria-checked', 'false');
		await setTempoMax(page);
		await startPracticeSession(page);

		// End with nothing played: the no-match branch of the freestyle summary,
		// which must not credit a band that never played.
		await page.getByRole('button', { name: /^stop$/i }).click();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({
			timeout: 10_000
		});
		const summary = page.locator('p', { hasText: /no known licks recognized/i });
		await expect(summary).toBeVisible();
		await expect(summary).toHaveText('No known licks recognized this take.');
	});

	test('no lick prompts through the head; a minor lick gets its own band on the i chord (Autumn Leaves)', async ({ page, browserName }) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		test.setTimeout(150_000);

		// 2026-09-17: with no long ii-V-I lick ready, a single-chord minor lick
		// was named across every long ii-V-I from the first head bar. Andy's
		// rules: nothing prompts for a lick while the melody plays, and a
		// single-chord lick is offered as its own band on the chord it fits —
		// the i of the minor ii-V-i — labelled with its name and key.
		const autumnLeaves = {
			...autumnLeavesFixture,
			id: 'e2e-autumn-leaves',
			source: 'user' as const
		};
		const minorLick = {
			id: 'e2e-minor-lick',
			name: 'E2E Minor Lick',
			timeSignature: [4, 4],
			key: 'C',
			notes: [
				{ pitch: 63, duration: [1, 2], offset: [0, 1] },
				{ pitch: 62, duration: [1, 2], offset: [1, 2] },
				{ pitch: 60, duration: [1, 1], offset: [1, 1] }
			],
			harmony: [
				{ chord: { root: 'C', quality: 'min7' }, scaleId: 'major.dorian', startOffset: [0, 1], duration: [2, 1], symbol: 'C-7' }
			],
			difficulty: { level: 20, pitchComplexity: 20, rhythmComplexity: 20, lengthBars: 2 },
			category: 'minor-chord',
			tags: ['practice'],
			source: 'user-entered'
		};

		await seedOnboardedAnonymous(page);
		await seedUserLicks(page, [minorLick]);
		// Known in concert E (the tune's minor chord): the lick the player HAS
		// in the key gets its windows. Points offers only the player's own book,
		// so the cadences around them carry no curated lick (2026-10-07).
		await seedStorage(page, {
			'lick-practice-progress': {
				'e2e-minor-lick': { E: { passCount: 1, currentTempo: 240, lastPracticedAt: 1 } }
			}
		});
		await seedTunes(page, [autumnLeaves, SAINTS_USER_TUNE]);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/e2e-autumn-leaves?licks=1');

		await expect(page.getByRole('button', { name: /^play$/i })).toBeVisible();
		// Points: no readiness filter, and the pick card is the one prompt a
		// head could show.
		await page.getByRole('combobox', { name: 'Practice mode' }).selectOption({ label: 'Play for points' });
		// Guided: the bands name the lick (Standard, the default, names the
		// progression alone).
		await page.getByRole('combobox', { name: 'Chart cues' }).selectOption({ label: 'Lick names' });
		await setTempoMax(page);
		await startPracticeSession(page);

		// The head shows the melody and playhead. Solo annotations arrive with the changes.
		// A regex in getByText is not whitespace-normalised, and the template breaks
		// this line between "once" and "through".
		await expect(page.getByText(/Head · (Bar|Pickup)/)).toBeVisible({ timeout: 20_000 });
		const annotationsDuringHead = await page.evaluate(() => {
			const vp = document.querySelector('[data-testid="chart-scroll-viewport"].following');
			const markers = [...(vp?.querySelectorAll('svg .range-marker') ?? [])];
			return {
				labels: markers.filter((m) => m.classList.contains('range-marker-label')).length,
				bands: markers.filter((m) => !m.hasAttribute('data-key-center') && m.getAttribute('data-marker-id') !== '__playhead').length,
				pickCard: !!document.querySelector('[data-testid="suggestion-pick-card"]')
			};
		});
		expect(annotationsDuringHead).toEqual({ labels: 0, bands: 0, pickCard: false });

		// The solo chorus: the minor lick is named on its own Minor bands, in
		// the written key of the chord it sits on (concert E- is F#- on tenor).
		await expect(
			page.getByRole('region', { name: /Solo chord chart, solo/i })
		).toBeVisible({ timeout: 75_000 });
		const labels = page.locator('[data-testid="tune-chord-chart"] [data-marker-id]');
		await expect(labels.first()).toBeVisible();
		const texts = await labels.allTextContents();
		expect(texts.filter((t) => t === 'E2E Minor Lick · F#-').length).toBeGreaterThanOrEqual(3);
		// The pick card, held back through the head, is up for the next window.
		await expect(page.getByTestId('suggestion-pick-card')).toBeVisible();

		await page.getByRole('button', { name: /^stop$/i }).click();
		// Which heading the report carries depends on whether an opening had closed before Stop
		// ("Take complete") or none had ("Session review"); either way the report is up.
		await expect(page.getByRole('heading', { name: /take complete|session review/i })).toBeVisible({
			timeout: 10_000
		});
		const report = page.getByTestId('tune-practice-report');
		await expect(report).toBeVisible();
		const unplayed = report.locator('[data-report-status="unplayed"]').filter({ hasText: 'E2E Minor Lick' }).first();
		await expect(unplayed).toBeVisible();
		await page.screenshot({ path: test.info().outputPath('chorus-report-autumn-leaves.png'), fullPage: true });
		await unplayed.click();
		await expect(report.locator('.tr-selection-title')).toContainText('F#');
		await expect(report.locator('.tr-selection-title')).toContainText('Minor');
		await report.getByRole('button', { name: '+ Practice this spot', exact: true }).click();
		await report.getByRole('button', { name: 'Print lead sheet' }).click();
		await expect(report).toBeHidden();
		await page.getByRole('button', { name: 'Back to tune', exact: true }).click();
		await expect(report).toBeVisible();
		await report.getByRole('button', { name: 'Practice 1 selected spot', exact: true }).click();
		await expect(page.getByText('1 selected spot · full tune backing', { exact: true })).toBeVisible();
		// A same-route client navigation reuses the page component: retry IDs
		// from Autumn Leaves must not filter a different tune's setup.
		await page.evaluate(() => {
			const link = document.createElement('a');
			link.href = '/tunes/e2e-when-the-saints?licks=1';
			link.textContent = 'Switch practice tune';
			document.querySelector('main')!.append(link);
		});
		await page.getByRole('link', { name: 'Switch practice tune' }).click();
		await expect(page).toHaveURL(/e2e-when-the-saints\?licks=1$/);
		await expect(page.getByText('1 selected spot · full tune backing', { exact: true })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Practice all spots', exact: true })).toHaveCount(0);
	});
});
