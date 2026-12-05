import type { Page } from '@playwright/test';
import { renderSyntheticSax, syntheticSoloScore } from '../helpers/synthetic-sax-solo';
import { encodeWavMono16 } from '../../src/lib/audio/wav';
import { threeLaneSheet } from '../helpers/tune-fixtures';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from './fixtures/test';
import { SAINTS_USER_TUNE, seedOnboardedAnonymous, seedStorage, seedTunes, seedUserLicks } from './fixtures/storage';
import { audibleSample, installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

const autumnLeavesFixture = JSON.parse(
	readFileSync(
		resolve(
			dirname(fileURLToPath(import.meta.url)),
			'../fixtures/leadsheets/pdf-vs-musescore/autumn-leaves.musescore-import.json'
		),
		'utf8'
	)
) as Record<string, unknown>;

/**
 * /tunes/[id]/practice — setup screen (no audio) + a session smoke that
 * pins the follow-scroll regression where the chart vanished at the first
 * insertion / head→changes sheet swap.
 */

/**
 * Assert the *following* teleprompter viewport still shows part of the chart
 * SVG. Setup charts also render a `chart-scroll-viewport` node — only the
 * session instance has the `.following` class (fixed 60vh clip + translateY).
 */
async function expectChartVisibleInFollowViewport(page: Page): Promise<void> {
	const result = await page.evaluate(() => {
		const vp = document.querySelector(
			'[data-testid="tune-chord-chart"], [data-testid="chart-scroll-viewport"].following'
		) as HTMLElement | null;
		const svg = vp?.querySelector('.tcc-bar.active, svg');
		if (!vp || !svg) return { ok: false as const, reason: 'missing-following-viewport' };
		const vr = vp.getBoundingClientRect();
		const sr = svg.getBoundingClientRect();
		if (vr.height < 8 || vr.width < 8) {
			return {
				ok: false as const,
				reason: 'viewport-collapsed',
				vr: { h: vr.height, w: vr.width }
			};
		}
		if (sr.height < 8 || sr.width < 8) {
			return {
				ok: false as const,
				reason: 'svg-empty',
				sr: { h: sr.height, w: sr.width }
			};
		}
		const overlaps =
			sr.bottom > vr.top + 4 &&
			sr.top < vr.bottom - 4 &&
			sr.right > vr.left + 4 &&
			sr.left < vr.right - 4;
		return {
			ok: overlaps,
			reason: overlaps ? 'ok' : 'no-overlap',
			offset: vp.getAttribute('data-follow-offset'),
			vr: { top: vr.top, bottom: vr.bottom, h: vr.height },
			sr: { top: sr.top, bottom: sr.bottom, h: sr.height }
		};
	});
	expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
}

/**
 * The engraved layout as bars per system — one entry per abcjs staff
 * wrapper, counting its barline groups (a pickup bar contributes the `|:`
 * that closes it). Two renders of one chart are congruent iff these match.
 */
async function systemSignature(page: Page): Promise<number[]> {
	return page.evaluate(() => {
		const vp = document.querySelector('[data-testid="chart-scroll-viewport"].following');
		const wrappers = [...(vp?.querySelectorAll('svg g.abcjs-staff-wrapper') ?? [])];
		return wrappers.map((w) => w.querySelectorAll('g.abcjs-bar').length);
	});
}

/** Open the secondary controls through the native disclosure. */
async function openSessionOptions(page: Page): Promise<void> {
	const options = page.locator('details.tp-options');
	if (!(await options.evaluate(element => element.hasAttribute('open')))) {
		await options.locator('summary').click();
	}
	await expect(options).toHaveAttribute('open', '');
}

/** Commit numeric tempo entry and wait for the reactive transport readout. */
async function setTempoMax(page: Page): Promise<void> {
	const tempo = page.getByRole('spinbutton', { name: /^tempo$/i });
	await expect(async () => {
		await tempo.fill('240');
		await tempo.press('Tab');
		await expect(page.locator('.tp-start')).toContainText('240 BPM', { timeout: 1_000 });
	}).toPass({ timeout: 15_000 });
}

/**
 * Wait until Tone's clock Worker is running on the current page — call it
 * before navigating AWAY from a page that has only just loaded.
 *
 * Setup's mount imports Tone, and Tone's module evaluation starts its clock
 * Worker from a blob URL. Leaving while that Worker is still starting aborts
 * it: WebKit raises "Cannot load blob:… due to access control checks" as a
 * pageerror, Firefox's harness logs NS_BINDING_ABORTED from juggler's
 * WorkerMain.js, and the console guard fails the test on either. An enabled
 * Start button is NOT enough — it means `import('tone')` resolved, i.e. the
 * Worker was constructed, not that it started: on Firefox the Worker came up
 * after the next `goto` in every failing probe run. The Worker is identified by
 * the global `tick()` its inline script declares (Tone 15's Ticker).
 */
async function expectToneClockRunning(page: Page): Promise<void> {
	await expect
		.poll(
			async () => {
				const isClock = await Promise.all(
					page.workers().map((worker) =>
						worker
							.evaluate(() => typeof (self as { tick?: unknown }).tick === 'function')
							.catch(() => false)
					)
				);
				return isClock.includes(true);
			},
			{ message: "Tone's clock Worker never started" }
		)
		.toBe(true);
}

/** Start a session and wait until the running chrome is up (not the setup chart). */
async function startPracticeSession(page: Page): Promise<void> {
	await page.getByRole('button', { name: /^start$/i }).click();
	// "End" only exists once the session leaves setup — stronger than the bare
	// chart viewport testid, which the setup preview also mounts. Session start
	// runs Tone.start() + sample decode + transport spin-up in real time; on a
	// box saturated by the full parallel suite that reliably starved a 20s
	// budget (solo runs finish in ~5s), so the budget covers the loaded case.
	await expect(page.getByRole('button', { name: /^end$/i })).toBeVisible({ timeout: 45_000 });
	await expect(page.locator('[data-testid="chart-scroll-viewport"].following, [data-testid="tune-chord-chart"]').first()).toBeVisible();
	await expectChartVisibleInFollowViewport(page);
}

test.describe('tune practice setup', () => {
	test.beforeEach(async ({ page }) => {
		await seedOnboardedAnonymous(page);
	});

	test('detail page links into practice setup with detected insertion points', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints');
		await page.getByRole('button', { name: /practice licks/i }).click();
		// Links carry the title slug; the minted id still resolves too.
		await expect(page).toHaveURL(/\/tunes\/when-the-saints-go-marching-in\/practice$/);

		await expect(page.getByRole('heading', { name: /practice licks/i })).toBeVisible();
		// Compatible major vamps now combine into broader major-region windows.
		await expect(page.getByText(/3 insertion points/i)).toBeVisible();
		await expect(page.getByRole('button', { name: /^start$/i })).toBeVisible();

		// The detector's bar ranges render as marker bands inside the chart SVG,
		// each labeled with its progression name.
		await expect(page.locator('svg rect.range-marker').first()).toBeVisible();
		expect(await page.locator('svg rect.range-marker').count()).toBeGreaterThanOrEqual(3);
		await expect(page.locator('svg text.range-marker-label').first()).toBeVisible();
		const labels = await page.locator('svg text.range-marker-label').allTextContents();
		expect(labels.join(' ')).toMatch(/Major|Dominant|Blues/);
	});

	test('choruses range from 1 to 12 and update the planned insertion count', async ({ page }) => {
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints/practice');
		await openSessionOptions(page);
		const choruses = page.getByRole('spinbutton', { name: /^solo choruses$/i });
		await expect(choruses).toHaveValue('1');
		await expect(choruses).toHaveAttribute('min', '1');
		await expect(choruses).toHaveAttribute('max', '12');
		await expect(async () => {
			await choruses.fill('12');
			await choruses.press('Tab');
			await expect(choruses).toHaveValue('12', { timeout: 1000 });
		}).toPass();
		await expect(page.getByText(/36 insertion points/i)).toBeVisible();
		await choruses.fill('1');
		await choruses.press('Tab');
		await expect(page.getByText(/3 insertion points/i)).toBeVisible();
		await choruses.press('ArrowUp');
		await expect(page.getByText(/6 insertion points/i)).toBeVisible();
		await expectToneClockRunning(page);
		await page.reload();
		await openSessionOptions(page);
		await expect(choruses).toHaveValue('2');
		await expect(page.getByText(/6 insertion points/i)).toBeVisible();
		await expectToneClockRunning(page);
		await page.goto('/tunes/ls-mankunku-blues/practice');
		await openSessionOptions(page);
		await expect(choruses).toHaveValue('2');
	});

	test('mankunku blues previews its ii-V, turnarounds, and blues bars', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		await page.goto('/tunes/ls-mankunku-blues/practice');
		await openSessionOptions(page);
		// With the default head-first setting, only the SOLO pass of the
		// whole-form repeat is practiceable (the jazz form rule): 2 blues windows,
		// 1 short ii-V-I, 1 long turnaround and 1 short turnaround. Scope to the summary paragraph — the same
		// progression names also render as on-chart marker labels (short ones like
		// "Turnaround" un-truncated), so a bare getByText would match twice.
		const summary = page.locator('p', { hasText: /insertion point/i });
		await expect(summary).toContainText('5 insertion points');
		await expect(summary).toContainText('Short ii-V-I (Maj)');
		await expect(summary).toContainText('Long Turnaround');
		await expect(summary).toContainText('Blues');
		await page.getByRole('switch', { name: /play head and outro/i }).click();
		await expect(summary).toContainText('5 insertion points');
		await page.getByRole('spinbutton', { name: /^solo choruses$/i }).press('ArrowUp');
		await expect(summary).toContainText('10 insertion points');
	});

	test('mode selector and the head toggle', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints/practice');
		await openSessionOptions(page);
		const head = page.getByRole('switch', { name: /play head and outro/i });
		const modes = page.getByRole('radiogroup', { name: 'Mode', exact: true });
		// The play-the-head option applies to every mode.
		await expect(head).toBeVisible();
		await expect(head).toBeEnabled();
		await modes.getByRole('radio', { name: 'Play freely', exact: true }).click();
		await expect(head).toBeVisible();
		// A pad option's accessible name is its label plus its sublabel line.
		await modes.getByRole('radio', { name: 'Play for points', exact: true }).click();
		await expect(head).toBeVisible();
		// Strictness pad present, and the three levels differ in what the
		// chart tells you, never in how it listens — each option's sublabel
		// (part of its accessible name) says what that level names.
		const strictness = page.getByRole('radiogroup', { name: 'Chart cues', exact: true });
		await expect(strictness.getByRole('radio', { name: 'Lick names', exact: true })).toBeVisible();
		await expect(
			strictness.getByRole('radio', { name: 'Progressions', exact: true })
		).toBeVisible();
		await expect(
			strictness.getByRole('radio', { name: 'No cues', exact: true })
		).toBeVisible();
	});

	test('head switch is disabled on a chords-only chart', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		// A user sheet with harmony but no pitched notes: the head cannot play,
		// so the switch reads OFF and unavailable (config.playHead still defaults
		// true — the plan resolves playHead && hasMelody) and the Start caption
		// says why.
		const chordsOnlyTune = {
			id: 'e2e-chords-only',
			title: 'Chords Only',
			composer: 'E2E',
			key: 'C',
			timeSignature: [4, 4],
			style: 'Medium Swing',
			tags: ['e2e'],
			sections: [
				{
					label: 'A',
					bars: 2,
					notes: [
						{ pitch: null, duration: [1, 1], offset: [0, 1] },
						{ pitch: null, duration: [1, 1], offset: [1, 1] }
					],
					harmony: [
						{ chord: { root: 'D', quality: 'min7' }, scaleId: 'major.dorian', startOffset: [0, 1], duration: [1, 2], symbol: 'Dm7' },
						{ chord: { root: 'G', quality: '7' }, scaleId: 'major.mixolydian', startOffset: [1, 2], duration: [1, 2], symbol: 'G7' },
						{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian', startOffset: [1, 1], duration: [1, 1], symbol: 'Cmaj7' }
					]
				}
			],
			source: 'user'
		};
		await seedTunes(page, [chordsOnlyTune]);
		await page.goto('/tunes/e2e-chords-only/practice');
		await openSessionOptions(page);
		const head = page.getByRole('switch', { name: /play head and outro/i });
		await expect(head).toBeVisible();
		await expect(head).toBeDisabled();
		await expect(head).toHaveAttribute('aria-checked', 'false');
		// Both the Start caption and the disabled form control explain why.
		await expect(page.locator('.tp-start p', { hasText: /no melody/i })).toBeVisible();
		await expect(page.locator('.so-no-melody')).toBeVisible();
	});

	/**
	 * A refused microphone must stop the session at setup with a reason, and
	 * leave Start usable for a second try — not spin on "Setting up…", and not
	 * play the tune into a session that can never score.
	 */
	test('a refused microphone keeps setup on screen with a banner and Start usable', async ({
		page,
		browserName
	}) => {
		// Mic capture initialises the AudioContext before getUserMedia.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		await page.addInitScript(() => {
			MediaDevices.prototype.getUserMedia = () =>
				Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
		});
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints/practice');
		await openSessionOptions(page);
		const start = page.getByRole('button', { name: /^start$/i });
		await expect(start).toBeEnabled();
		await start.click();

		await expect(page.getByText('Microphone unavailable — check permissions and try again.')).toBeVisible({
			timeout: 20_000
		});
		await expect(start).toBeEnabled();
		await expect(page.getByRole('button', { name: /^end$/i })).toHaveCount(0);
		await expect(page.locator('[data-testid="chart-scroll-viewport"].following')).toHaveCount(0);
	});
});

/**
 * Live session: the chart must remain visible through the head→changes swap
 * and the first insertion window. Regression for the Firefox report where
 * Autumn Leaves' score vanished as soon as the first lick point arrived
 * (stale translateY after re-render + unstable follow viewport height).
 *
 * Serial: both tests own Tone/AudioContext; parallel starts flake.
 */
test.describe.serial('tune practice session follow-scroll', () => {
	test('finishes three practice choruses with the head played once', async ({ page, browserName }) => {
		test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() hangs in headless Linux Firefox without an audio device');
		test.setTimeout(90_000);
		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);
		const practiced = {
			id: 'e2e-three-choruses', title: 'Three Choruses', composer: 'E2E', key: 'C',
			timeSignature: [4, 4], style: 'Medium Swing', tags: ['e2e'], source: 'user',
			sections: [{ label: 'A', bars: 2,
				notes: [{ pitch: 60, duration: [1, 4], offset: [0, 1] }],
				harmony: [{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian',
					startOffset: [0, 1], duration: [2, 1], symbol: 'Cmaj7' }]
			}]
		};
		await seedTunes(page, [{ ...practiced, id: 'a-three-choruses' }, practiced]);
		await page.goto('/tunes/e2e-three-choruses/practice');
		await openSessionOptions(page);
		await setTempoMax(page);
		await page.getByLabel('Key', { exact: true }).selectOption('E');
		const choruses = page.getByRole('spinbutton', { name: /^solo choruses$/i });
		await choruses.press('ArrowUp');
		await choruses.press('ArrowUp');
		await expect(choruses).toHaveValue('3');
		await expect(page.getByText(/3 insertion points/i)).toBeVisible();
		await startPracticeSession(page);
		// After count-in (1s), head (2s), and the first chorus (2s), the
		// chart must still follow the second practice chorus, not finish early.
		await expect(page.getByText('0:05', { exact: true })).toBeVisible({ timeout: 20_000 });
		await expectChartVisibleInFollowViewport(page);
		await expect(page.locator('.tcc-bar.active').first()).toBeVisible();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({ timeout: 20_000 });
		await expect(page.getByText('No matching licks in this take.', { exact: true })).toBeVisible();
		const report = page.getByTestId('tune-practice-report');
		await expect(report.getByRole('link', { name: 'Back to tune' })).toHaveAttribute('href', '/tunes/three-choruses-2');
		await expect(report.locator('[data-report-chorus]')).toHaveCount(3);
		await expect(report.locator('[data-report-status="unavailable"]')).toHaveCount(3);
		await expect(report.locator('[data-report-status="open"]')).toHaveCount(0);
		await page.screenshot({ path: test.info().outputPath('chorus-report-desktop.png'), fullPage: true });
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(report).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath('chorus-report-mobile.png'), fullPage: true });
	});

	test('chart stays visible through first insertion (Mankunku Blues, head on)', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		// Same Tone.start() hang as ear-training on headless Linux Firefox CI.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);

		// Outer clock > sum of inner budgets (45s start + 75s window + 10s end).
		test.setTimeout(150_000);

		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/ls-mankunku-blues/practice');
		await openSessionOptions(page);
		await expect(page.getByRole('button', { name: /^start$/i })).toBeVisible();

		// Keep head-first ON (default) — the chart swap is the regression trigger.
		await setTempoMax(page);
		await startPracticeSession(page);

		// Wait until practice chorus / first window: either "Your turn" (window
		// open) or "Comping — insertion" (running, window not yet open). Both
		// sit after the head→changes re-render that used to blank the chart.
		await expect(
			page.getByText(/your turn — play the lick!|comping — insertion/i)
		).toBeVisible({ timeout: 75_000 });

		// Poll a few frames: a one-frame flash is acceptable; sustained hide is not.
		for (let i = 0; i < 5; i++) {
			await expectChartVisibleInFollowViewport(page);
			await page.waitForTimeout(200);
		}

		await page.getByRole('button', { name: /^end$/i }).click();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({
			timeout: 10_000
		});
	});

	test('a session runs with the backing switched off', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		// The override exists so a tune can be taken unaccompanied, and no other
		// test ever starts a session in that state: with no band there is no
		// backing schedule for the window's bleed evidence to read, and the
		// automatic console guard fails the test if that path throws.
		test.setTimeout(150_000);

		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/ls-mankunku-blues/practice');
		await openSessionOptions(page);
		await expect(page.getByRole('button', { name: /^start$/i })).toBeVisible();

		const backing = page.getByRole('switch', { name: /backing track/i });
		// Exercise both backing states, then take the tune with only the metronome.
		await expect(backing).toHaveAttribute('aria-checked', 'false');
		await backing.click();
		await expect(backing).toHaveAttribute('aria-checked', 'true');
		await backing.click();
		await expect(backing).toHaveAttribute('aria-checked', 'false');
		await page.getByRole('switch', { name: 'Melody', exact: true }).click();
		await page.getByRole('switch', { name: 'Metronome', exact: true }).click();
		await expect(page.getByRole('switch', { name: 'Melody', exact: true })).toHaveAttribute('aria-checked', 'false');
		await expect(page.getByRole('switch', { name: 'Metronome', exact: true })).toHaveAttribute('aria-checked', 'true');

		await setTempoMax(page);
		await startPracticeSession(page);

		// Reaching a scored window is the point: it is where the missing
		// schedule would be read.
		await expect(
			page.getByText(/your turn — play the lick!|comping — insertion/i)
		).toBeVisible({ timeout: 75_000 });

		await page.getByRole('button', { name: /^end$/i }).click();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({
			timeout: 10_000
		});
	});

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
		await page.goto('/tunes/e2e-when-the-saints/practice');
		await openSessionOptions(page);
		await page.getByRole('radio', { name: 'Play freely', exact: true }).click();
		const band = page.getByRole('switch', { name: /backing track/i });
		if (await band.getAttribute('aria-checked') === 'false') await band.click();
		await setTempoMax(page);
		await page.getByLabel('Record this take on this device').check();
		await startPracticeSession(page);
		await expect(page.getByText('Recording take', { exact: true })).toBeVisible();
		await expect(page.getByText(/Solo 1 of/).first()).toBeVisible({ timeout: 60_000 });
		await page.getByRole('button', { name: /^end$/i }).click();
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
		await page.reload();
		await page.getByText('Saved Freestyle takes (1)').click();
		await expect(page.getByRole('link', { name: 'Download WAV' })).toBeVisible();
		await page.getByRole('button', { name: 'Delete take' }).click();
		await expect(page.getByText('Saved Freestyle takes (1)')).toHaveCount(0);
	});

	test('freestyle with the backing off does not claim the band was listening', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		test.setTimeout(150_000);

		await seedOnboardedAnonymous(page);
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/e2e-when-the-saints/practice');
		await openSessionOptions(page);
		await expect(page.getByRole('button', { name: /^start$/i })).toBeVisible();

		await page
			.getByRole('radiogroup', { name: 'Mode', exact: true })
			.getByRole('radio', { name: 'Play freely', exact: true })
			.click();
		await expect(page.getByRole('switch', { name: /backing track/i }))
			.toHaveAttribute('aria-checked', 'false');
		await setTempoMax(page);
		await startPracticeSession(page);

		// End with nothing played: the no-match branch of the freestyle summary,
		// which must not credit a band that never played.
		await page.getByRole('button', { name: /^end$/i }).click();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({
			timeout: 10_000
		});
		const summary = page.locator('p', { hasText: /no known licks recognized/i });
		await expect(summary).toBeVisible();
		await expect(summary).not.toContainText(/band/i);
	});

	test('no lick prompts through the head; a minor lick gets its own band on the i chord (Autumn Leaves)', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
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

		await page.goto('/tunes/e2e-autumn-leaves/practice');
		await openSessionOptions(page);
		await expect(page.getByRole('button', { name: /^start$/i })).toBeVisible();
		// Points: no readiness filter, and the pick card is the one prompt a
		// head could show.
		await page
			.getByRole('radiogroup', { name: 'Mode', exact: true })
			.getByRole('radio', { name: 'Play for points', exact: true })
			.click();
		// Guided: the bands name the lick (Standard, the default, names the
		// progression alone).
		await page
			.getByRole('radiogroup', { name: 'Chart cues', exact: true })
			.getByRole('radio', { name: 'Lick names', exact: true })
			.click();
		await setTempoMax(page);
		await startPracticeSession(page);

		// The head has harmonic context and a playhead, but no lick prompts.
		// A regex in getByText is not whitespace-normalised, and the template breaks
		// this line between "once" and "through".
		await expect(page.getByText(/melody once\s+through/i)).toBeVisible({ timeout: 20_000 });
		const annotationsDuringHead = await page.evaluate(() => {
			const vp = document.querySelector('[data-testid="chart-scroll-viewport"].following');
			const markers = [...(vp?.querySelectorAll('svg .range-marker:not(.key-center-rail)') ?? [])];
			return {
				labels: markers.filter((m) => m.classList.contains('range-marker-label')).length,
				bands: markers.filter((m) => m.getAttribute('data-marker-id') !== '__playhead').length,
				pickCard: !!document.querySelector('[data-testid="suggestion-pick-card"]')
			};
		});
		expect(annotationsDuringHead).toEqual({ labels: 0, bands: 0, pickCard: false });

		// The solo chorus: the minor lick is named on its own Minor bands, in
		// the written key of the chord it sits on (concert E- is F#- on tenor).
		await expect(
			page.getByText(/your turn — play the lick!|comping — insertion/i)
		).toBeVisible({ timeout: 75_000 });
		const labels = page.locator('[data-testid="tune-chord-chart"] [data-marker-id]');
		await expect(labels.first()).toBeVisible();
		const texts = await labels.allTextContents();
		expect(texts.filter((t) => t === 'E2E Minor Lick · F#-').length).toBeGreaterThanOrEqual(3);
		// The pick card, held back through the head, is up for the next window.
		await expect(page.getByTestId('suggestion-pick-card')).toBeVisible();

		await page.getByRole('button', { name: /^end$/i }).click();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({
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
		await report.getByRole('button', { name: 'Practice 1 selected spot', exact: true }).click();
		await expect(page.getByText('1 selected spot · full tune backing', { exact: true })).toBeVisible();
		// A same-route client navigation reuses the page component: retry IDs
		// from Autumn Leaves must not filter a different tune's setup.
		await page.evaluate(() => {
			const link = document.createElement('a');
			link.href = '/tunes/e2e-when-the-saints/practice';
			link.textContent = 'Switch practice tune';
			document.querySelector('main')!.append(link);
		});
		await page.getByRole('link', { name: 'Switch practice tune' }).click();
		await expect(page).toHaveURL(/e2e-when-the-saints\/practice$/);
		await expect(page.getByText('1 selected spot · full tune backing', { exact: true })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Practice all spots', exact: true })).toHaveCount(0);
	});

	test('chart stays visible through first insertion (Autumn Leaves)', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);

		// Outer clock > sum of inner budgets (45s start + 75s window + 10s end).
		test.setTimeout(150_000);

		const autumnLeaves = {
			...autumnLeavesFixture,
			id: 'e2e-autumn-leaves',
			source: 'user' as const
		};

		await seedOnboardedAnonymous(page);
		await seedTunes(page, [autumnLeaves]);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/e2e-autumn-leaves/practice');
		await openSessionOptions(page);
		await expect(page.getByRole('button', { name: /^start$/i })).toBeVisible();

		await setTempoMax(page);
		await startPracticeSession(page);

		// The head chart is the lead sheet as the detail page engraves it:
		// pickup + 4 bars, then the [1] line, the [2] line (opening on its own
		// barline since 2026-10-25), and B in fours.
		const headSignature = await systemSignature(page);
		expect(headSignature).toEqual([5, 4, 4, 4, 4, 4, 4]);

		await expect(
			page.getByText(/your turn — play the lick!|comping — insertion/i)
		).toBeVisible({ timeout: 75_000 });

		for (let i = 0; i < 5; i++) {
			await expectChartVisibleInFollowViewport(page);
			await page.waitForTimeout(200);
		}

		// 2026-09-16: the head→changes swap re-engraved a different layout —
		// the melody-free sheet lost its pickup (inferred from the notes just
		// removed) and widened to 6 bars a line, so the second A landed on a
		// lone pickup bar with the [2] bars compressed under a split [1]. The
		// changes sheet must break its systems exactly like the head sheet.
		await expect(page.getByTestId('tune-chord-chart')).toBeVisible();
		await expect(page.locator('.abcjs-container svg')).toHaveCount(0);
		await expect(page.locator('.tcc-bar.active')).toHaveCount(1);

		await page.getByRole('button', { name: /^end$/i }).click();
		await expect(page.getByRole('heading', { name: /take complete/i })).toBeVisible({
			timeout: 10_000
		});
	});
});

for (const showCenters of [true, false]) test(`active key-center rails retain setup visibility: ${showCenters}`, async ({ page, browserName }) => {
	test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI, 'Headless Linux Firefox has no audio device');
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [threeLaneSheet()]);
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/tunes/three-lane-centers/practice');
	const toggle = page.getByRole('button', { name: 'Show Key Centers', exact: true });
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	if (!showCenters) await toggle.click();
	await openSessionOptions(page);
	await setTempoMax(page);
	await startPracticeSession(page);
	await expect(page.getByText(/melody once\s+through/i)).toBeVisible();
	const legend = page.getByRole('list', { name: 'Key center legend', exact: true });
	const staffRails = page.locator('[data-testid="chart-scroll-viewport"].following [data-key-center-lane="2"]');
	if (showCenters) {
		await expect(legend).toBeVisible();
		await expect(staffRails.first()).toBeAttached();
	} else {
		await expect(legend).toHaveCount(0);
		await expect(staffRails).toHaveCount(0);
	}
	const chart = page.getByTestId('tune-chord-chart');
	await expect(chart).toBeVisible({ timeout: 20_000 });
	await expect(chart.locator('.tcc-key-centers').first()).toHaveCSS('height', '54px');
	if (showCenters) {
		await expect(legend).toBeVisible();
		await expect(chart.locator('[data-key-center-lane="2"]').first()).toBeAttached();
	} else {
		await expect(legend).toHaveCount(0);
		await expect(chart.locator('[data-key-center]')).toHaveCount(0);
	}
	await page.getByRole('button', { name: /^end$/i }).click();
});
