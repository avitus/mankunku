import { test, expect, expectCloudWritesSettled } from './fixtures/auth';
import { seedOnboardedAnonymous, seedStorage } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

/**
 * /tricks catalog and /tricks/[id] detail — the variant mastery ladders,
 * signed in.
 *
 * The ladder rules under test (src/lib/tricks/mastery.ts):
 *  - Enclosures are THREE parallel self-contained chains (major / minor /
 *    dominant), each the same eight steps, with NO cross-type gating: every
 *    chain's first rung is unlocked from day one, and passes on one chain
 *    unlock only that chain's next rung.
 *  - Triad pairs are ONE strict linear chain over the eight families.
 *
 * Variant keys are `${trickId}:${sorted params}` (trickVariantKey); the
 * progress and selection blobs below are keyed on them. Selection lives in
 * the trick-practice store's own localStorage key (`trick-selected-variants`),
 * never in a lick blob.
 */

const E2E_UID = '00000000-0000-0000-0000-000000000001';

/** trickVariantKey('enclosures', e1 params + type) — the chain's first rung. */
const ENCLOSURE_E1 = (type: 'major' | 'minor' | 'dominant') =>
	`enclosures:beatPlacement=downbeat,noteCount=1,shape=chromatic-below,targetTone=root,type=${type}`;

test.describe('tricks', () => {
	// Headroom for WebKit, which runs one worker at a time (playwright.config.ts)
	// because two WebKits on two CPUs starve requestAnimationFrame. Even alone,
	// the setup-restore and phrase-canvas tests click enough to take 17–22 s on
	// WebKit in the sandbox against a 30 s budget (2026-10-22). In beforeEach,
	// not a describe-level callback: one that reads only worker fixtures runs
	// as a beforeAll and triples that hook's timeout alone.
	test.beforeEach(async ({ signedInPage, browserName }) => {
		test.slow(browserName === 'webkit', 'WebKit clicks wait two animation frames each');
		await seedOnboardedAnonymous(signedInPage);
	});

	test('catalog lists both devices with their day-one unlock counts and opens a detail page', async ({ signedInPage }) => {
		await signedInPage.goto('/tricks');
		await expect(signedInPage.getByRole('heading', { name: 'Tricks', exact: true })).toBeVisible();

		await expect(signedInPage.getByText('Melodic devices', { exact: true })).toBeVisible();
		await expect(signedInPage.locator('.device-motif svg')).toHaveCount(2);
		await expect(signedInPage.locator('.device-description')).toHaveText([
			'Approach a chord tone from above and below.',
			'Move between two triads to build angular lines, from diatonic neighbours to altered colours.'
		]);
		await expect(signedInPage.locator('.trick-catalog')).not.toContainText(/Aim for a chord tone|Alternate two shapes|One connected mastery path/);
		const actions = signedInPage.locator('.trick-catalog footer a');
		await expect(actions).toHaveCount(2);
		const positions = await actions.evaluateAll(links => links.map(link => link.getBoundingClientRect().top));
		expect(positions[0]).toBe(positions[1]);

		// Three enclosure chains × one open first rung; one triad-pair chain.
		const enclosures = signedInPage.getByRole('region', { name: 'Enclosures', exact: true });
		await expect(enclosures).toContainText('3 of 24 variants unlocked');
		const triadPairs = signedInPage.getByRole('region', { name: 'Triad Pairs', exact: true });
		await expect(triadPairs).toContainText('1 of 8 variants unlocked');

		await enclosures.getByRole('link', { name: /Explore enclosures/ }).click();
		await expect(signedInPage).toHaveURL(/\/tricks\/enclosures$/);
		await expect(signedInPage.getByRole('heading', { name: 'Enclosures', exact: true })).toBeVisible();
	});

	test('enclosures: each chain opens on its first rung; passes unlock only that chain', async ({ signedInPage }) => {
		// Three total passes on the MAJOR chain's first rung — the unlock
		// threshold for its second rung. The minor and dominant chains must not
		// move.
		await seedStorage(signedInPage, {
			'trick-practice-progress': {
				[ENCLOSURE_E1('major')]: {
					C: { currentTempo: 60, lastPracticedAt: 1754000000000, passCount: 2 },
					G: { currentTempo: 60, lastPracticedAt: 1754000001000, passCount: 1 }
				}
			}
		});
		await signedInPage.goto('/tricks/enclosures');

		await expect(signedInPage.getByText('Ready to practice', { exact: true })).toHaveCount(1);
		const target = signedInPage.locator('[data-enclosure-target]');
		await target.click();
		const dialog = signedInPage.getByRole('dialog', { name: 'Target chord tone' });
		await expect(dialog.getByRole('combobox', { name: 'Target chord tone' })).toBeFocused();
		await dialog.getByRole('combobox').selectOption('fifth');
		await expect(signedInPage.getByText('Exploration', { exact: true })).toHaveCount(1);
		await expect(signedInPage.locator('.trick-summary')).toContainText('Choose a mastery step');
		const map = signedInPage.getByTestId('enclosure-mastery-map');
		await expect(map.locator('[data-variant-key]')).toHaveCount(8);
		await expect(map.locator('[data-step-index="1"]')).toContainText('3 passes');
		await expect(map.locator('[data-step-index="2"]')).toHaveAttribute('data-state', 'ready');
		await expect(map.locator('.connectors path')).toHaveCount(8);
		for (const family of ['minor-vamp', 'dominant-vamp']) {
			await signedInPage.getByRole('combobox', { name: 'Chord family', exact: true }).selectOption(family);
			await expect(map.locator('[data-step-index="1"]')).toHaveAttribute('data-state', 'ready');
			await expect(map.locator('[data-step-index="2"]')).toHaveAttribute('data-state', 'locked');
			expect(await map.locator('.contour circle').evaluateAll(circles => circles.every(circle => {
				const y = Number(circle.getAttribute('cy')), r = Number(circle.getAttribute('r'));
				return y - r >= 0 && y + r <= 32;
			}))).toBe(true);
			// Locked steps remain useful previews, but cannot start a drill.
			await map.locator('[data-step-index="2"]').click();
			await expect(signedInPage.getByText('Locked · preview', { exact: true })).toHaveCount(1);
			await expect(signedInPage.locator('.trick-summary')).toContainText('Step 1: 0/3 passes');
			await expect(signedInPage.getByRole('button', { name: 'Set up in Lick Practice' })).toBeDisabled();
			await expect(signedInPage.locator('[data-enclosure-target]')).toBeVisible();
		}
		for (const width of [360, 768, 1100]) {
			await signedInPage.setViewportSize({ width, height: 1400 });
			await expect(map.locator('[data-variant-key]')).toHaveCount(8);
			await expect.poll(async () => signedInPage.evaluate(() =>
				document.documentElement.scrollWidth <= window.innerWidth
			)).toBe(true);
		}

		// The catalog card counts the unlock too.
		await signedInPage.goto('/tricks');
		await expect(signedInPage.getByRole('region', { name: 'Enclosures', exact: true })).toContainText(
			'4 of 24 variants unlocked'
		);
	});

	test('triad pairs: a strict linear chain with exactly one rung up next', async ({ signedInPage }) => {
		await signedInPage.goto('/tricks/triad-pairs');
		await expect(signedInPage.getByRole('heading', { name: 'Triad Pairs', exact: true })).toBeVisible();

		// The same accessible radio bank is used here and in drill setup.
		/** The radio for a pair variant, found by its exact accessible label. */
		const pair = (label: string) => signedInPage.getByRole('radio', { name: label, exact: true });
		await expect(pair('Major pair a whole step apart (C·D)')).toBeChecked();
		await expect(pair('Major + minor a whole step apart (C·D-) Locked')).toBeDisabled();

		await expect(signedInPage.getByRole('heading', { name: 'Pair family' })).toBeVisible();
		await expect(signedInPage.locator('.trick-selection')).toHaveText('C·D');
		await expect(signedInPage.locator('.trick-formula')).toContainText('over a major chord');
		await signedInPage.getByText('Locked pairs', { exact: true }).click();
		await expect(signedInPage.locator('details[open] dd').first()).toHaveText('Complete 3 passes of Major pair a whole step apart (C·D) to unlock this pair.');

		// The second family waits on the first; nothing further down is "next".
		await expect(
			signedInPage.locator('#triad-mastery').getByText('Complete 3 passes of Major pair a whole step apart (C·D) to unlock this pair.')
		).toBeVisible();
		await expect(signedInPage.getByText('next up')).toHaveCount(1);

		// The preview engraves the selected variant's example in written pitch.
		await expect(
			signedInPage.locator('.abcjs-container svg .abcjs-notehead').first()
		).toBeVisible();
	});

	test('triad selection, preview pitch and tune suggestion survive the handoff to setup', async ({ signedInPage }) => {
		await seedStorage(signedInPage, {
			'trick-practice-progress': {
				'triad-pairs:pair=major-whole': { C: { currentTempo: 60, lastPracticedAt: 1754000000000, passCount: 3 } }
			}
		});
		await signedInPage.goto('/tricks/triad-pairs');
		const second = signedInPage.getByRole('radio', { name: 'Major + minor a whole step apart (C·D-)', exact: true });
		await expect(second).toBeEnabled();
		await signedInPage.getByRole('radio', { name: 'Major pair a whole step apart (C·D)', exact: true }).press('ArrowRight');
		await expect(second).toBeChecked();
		await expect(second).toBeFocused();
		await expect(signedInPage.locator('.trick-selection')).toHaveText('C·D-');
		const notes = signedInPage.locator('.abcjs-notehead');
		await expect(notes).toHaveCount(8);
		const original = await notes.first().getAttribute('d');
		await signedInPage.getByRole('combobox', { name: 'Preview key', exact: true }).selectOption('F#');
		await expect.poll(() => notes.first().getAttribute('d')).not.toBe(original);
		await signedInPage.getByRole('button', { name: /suggest in tunes/i }).click();
		await expect.poll(() => signedInPage.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), `mankunku:u:${E2E_UID}:trick-selected-variants`)).toEqual(['triad-pairs:pair=major-minor']);
		await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();
		await expect(signedInPage).toHaveURL(/\/lick-practice$/);
		await expect(signedInPage.getByRole('radio', { name: 'Triad Pairs', exact: true })).toBeChecked();
		await expect(second).toBeChecked();
		await expect(signedInPage.getByRole('button', { name: /start trick drill/i })).toBeEnabled();
	});

	test('triad audition stops when preview pitch changes and progress remains variant-specific', async ({ signedInPage }) => {
		await installAudioMock(signedInPage);
		await stubCdnInstrumentSamples(signedInPage);
		await seedStorage(signedInPage, {
			'trick-progress-history': {
				'triad-pairs:pair=major-whole': [
					{ t: 1754000000000, bpm: 60, keys: 1 },
					{ t: 1754086400000, bpm: 72, keys: 2 }
				]
			}
		});
		await signedInPage.goto('/tricks/triad-pairs');
		await expect(signedInPage.getByRole('img', { name: /Tempo over time.*2 of 12 keys unlocked/ })).toBeVisible();
		await signedInPage.getByRole('button', { name: '▷ Hear', exact: true }).click();
		await expect(signedInPage.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
		await signedInPage.getByRole('combobox', { name: 'Preview key', exact: true }).selectOption('F');
		await expect(signedInPage.getByRole('button', { name: '▷ Hear', exact: true })).toBeVisible();
		await signedInPage.getByRole('link', { name: '← All tricks', exact: true }).click();
		await signedInPage.getByRole('link', { name: /Explore enclosures/ }).click();
		await expect(signedInPage.getByText('Complete a practice session to start a tempo and key history for this variant.')).toBeVisible();
		await expect(signedInPage.getByRole('img', { name: /Tempo over time/ })).toHaveCount(0);
	});

	test('all three Studio Desk pages fit phone, tablet and desktop in both themes', async ({ signedInPage, cloud, testUser }) => {
		for (const theme of ['light', 'dark']) {
			await signedInPage.goto('/settings');
			await signedInPage.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark', exact: true }).click();
			await expect.poll(() => cloud.rows('user_settings').find(row => row.user_id === testUser.id)?.theme).toBe(theme);
			for (const route of ['/tricks', '/tricks/triad-pairs', '/tricks/enclosures']) {
				await signedInPage.goto(route, { waitUntil: 'networkidle' });
				await expect(signedInPage.locator('html')).toHaveClass(theme === 'light' ? /light/ : /^(?!.*light).*$/);
				await expect(signedInPage.locator('h1')).toBeVisible();
				for (const width of [360, 768, 1440]) {
					await signedInPage.setViewportSize({ width, height: 1000 });
					await expect.poll(() => signedInPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
					if (route !== '/tricks' && width < 1100) {
						const summary = await signedInPage.locator('.trick-summary').boundingBox();
						const mastery = await signedInPage.locator('[id$="-mastery"]').boundingBox();
						expect(summary!.y + summary!.height).toBeLessThanOrEqual(mastery!.y);
					}
				}
			}
		}
	});

	test('starring a variant for tune practice persists across a reload', async ({
		signedInPage, cloud, testUser
	}) => {
		await signedInPage.goto('/tricks/enclosures');

		const star = signedInPage.getByRole('button', { name: /suggest in tunes/i });
		await expect(star).toHaveText('☆ Suggest in tunes');
		await star.click();
		await expect(star).toHaveText('★ Suggest in tunes');
		await expect.poll(() => cloud.rows('user_settings').find(row => row.user_id === testUser.id)?.trick_state)
			.toMatchObject({ selectedVariants: [ENCLOSURE_E1('major')] });

		await signedInPage.reload();
		await expect(signedInPage.getByRole('button', { name: /suggest in tunes/i })).toHaveText(
			'★ Suggest in tunes'
		);

		// Saved under the trick store's own namespaced key as the composite
		// variant key of the default (first unlocked) variant.
		const stored = await signedInPage.evaluate(
			(key) => window.localStorage.getItem(key),
			`mankunku:u:${E2E_UID}:trick-selected-variants`
		);
		expect(JSON.parse(stored ?? '[]')).toEqual([ENCLOSURE_E1('major')]);
	});

	test('The enclosure button hands off to setup and starts a trick drill', async ({ signedInPage, browserName }) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		test.setTimeout(90_000);

		await installAudioMock(signedInPage);
		await stubCdnInstrumentSamples(signedInPage);

		await signedInPage.goto('/tricks/enclosures');
		await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();

		// The detail page presets the config and the setup page owns the start.
		await expect(signedInPage).toHaveURL(/\/lick-practice$/);
		const start = signedInPage.getByRole('button', { name: /start trick drill/i });
		await expect(start).toBeEnabled();
		await start.click();

		await expect(signedInPage).toHaveURL(/\/lick-practice\/session$/);
		await expect(signedInPage.getByRole('button', { name: /end session/i })).toBeVisible({
			timeout: 20_000
		});
		// The session names the device and the variant it is drilling.
		await expect(signedInPage.getByText(/Single chromatic approach — major/).first()).toBeVisible({
			timeout: 20_000
		});
		await signedInPage.getByRole('button', { name: 'End Session', exact: true }).click();
		await expect(signedInPage.getByRole('heading', { name: 'Session notes', exact: true })).toBeVisible();
		await expect(signedInPage.getByText('Session notes', { exact: true })).toHaveCount(1);
		await expect(signedInPage.getByText('No attempts recorded this session.')).toBeVisible();
		await expect(signedInPage.getByText(/Start a new session to record|Session Report/)).toHaveCount(0);
		await expect(signedInPage.getByRole('button', { name: 'New Session' })).toBeEnabled();
	});

	for (const [bed, label] of [
		['ii-V-I-major-long', 'Long ii-V-I (Maj)'],
		['ii-V-I-minor-long', 'Long ii-V-I (Min)']
	] as const) {
		test(`${bed} starts a drill with the configured enclosure`, async ({ signedInPage, browserName }) => {
			test.skip(
				browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
				'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
			);
			test.setTimeout(90_000);
			await installAudioMock(signedInPage);
			await stubCdnInstrumentSamples(signedInPage);
			await signedInPage.goto('/tricks/enclosures');
			await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();
			await signedInPage.getByRole('combobox', { name: 'Practice over', exact: true }).selectOption(bed);
			// This combination is outside the mastery catalog: progressions must
			// retain the gesture and use a readable session name without gating it.
			await signedInPage.locator('[data-enclosure-target]').click();
			await signedInPage.getByRole('combobox', { name: 'Target chord tone', exact: true }).selectOption('third');
			await signedInPage.getByRole('button', { name: 'Land on the and of beat 1', exact: true }).click();
			await signedInPage.getByRole('button', { name: /start trick drill/i }).click();
			await expect(signedInPage).toHaveURL(/\/lick-practice\/session$/);
			await expect(signedInPage.getByRole('button', { name: /end session/i })).toBeVisible();
			await expect(signedInPage.getByRole('heading', { name: /Enclosures · .*Target 3rd · Off the beat/ })).toBeVisible();
			await expect(signedInPage.getByText(label, { exact: true })).toBeVisible();
			// A single offbeat approach begins on beat one: ii / V / I / I,
			// with no empty pickup bar added to the chart.
			await expect(signedInPage.locator('.chart-wrap').first().locator('.chord-symbol')).toHaveCount(4);
		});
	}

	test('enclosure setup restores the last choices after reload and reopening', async ({ signedInPage }) => {
		await signedInPage.goto('/tricks/enclosures');
		await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();
		const progression = signedInPage.getByRole('combobox', { name: 'Practice over', exact: true });
		await progression.selectOption('ii-V-I-minor-long');
		await signedInPage.getByRole('button', { name: '2 approach notes', exact: true }).click();
		await signedInPage.locator('[data-enclosure-note="0"]').click();
		await signedInPage.getByRole('combobox', { name: 'Approach pattern', exact: true }).selectOption('above-below');
		await signedInPage.locator('[data-enclosure-target]').click();
		await signedInPage.getByRole('combobox', { name: 'Target chord tone', exact: true }).selectOption('third');
		await signedInPage.getByRole('button', { name: 'Land on the and of beat 1', exact: true }).click();
		await signedInPage.getByRole('radio', { name: 'Call & Response', exact: true }).click();
		await signedInPage.getByRole('radio', { name: 'Bossa Nova', exact: true }).click();

		async function expectRestored() {
			await expect(progression).toHaveValue('ii-V-I-minor-long');
			await expect(signedInPage.getByRole('button', { name: '2 approach notes', exact: true })).toHaveAttribute('aria-pressed', 'true');
			await expect(signedInPage.getByRole('button', { name: 'Land on the and of beat 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
			await expect(signedInPage.getByRole('radio', { name: 'Call & Response', exact: true })).toHaveAttribute('aria-checked', 'true');
			await expect(signedInPage.getByRole('radio', { name: 'Bossa Nova', exact: true })).toHaveAttribute('aria-checked', 'true');
			await signedInPage.locator('[data-enclosure-target]').click();
			await expect(signedInPage.getByRole('combobox', { name: 'Target chord tone', exact: true })).toHaveValue('third');
			await signedInPage.locator('[data-enclosure-note="0"]').click();
			await expect(signedInPage.getByRole('combobox', { name: 'Approach pattern', exact: true })).toHaveValue('above-below');
		}
		await signedInPage.reload();
		await expectRestored();
		await signedInPage.getByRole('link', { name: 'Mastery path →' }).click();
		await expect(signedInPage).toHaveURL(/\/tricks\/enclosures$/);
		await signedInPage.goBack();
		await expect(signedInPage).toHaveURL(/\/lick-practice$/);
		await expectRestored();
		await signedInPage.getByRole('radio', { name: 'Triad Pairs', exact: true }).click();
		await signedInPage.getByRole('radio', { name: 'Enclosures', exact: true }).click();
		await expectRestored();
	});

	test('an explicit enclosure selection takes priority over saved setup parameters', async ({ signedInPage, testUser }) => {
		await signedInPage.goto('/tricks/enclosures');
		await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();
		await signedInPage.getByRole('button', { name: '2 approach notes', exact: true }).click();
		await signedInPage.getByRole('radio', { name: 'Bossa Nova', exact: true }).click();
		await signedInPage.getByRole('link', { name: 'Mastery path →' }).click();
		// The detail page opens on its first unlocked variant: one approach note.
		await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();
		await expect(signedInPage.getByRole('button', { name: '1 approach note', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(signedInPage.getByRole('radio', { name: 'Bossa Nova', exact: true })).toHaveAttribute('aria-checked', 'true');
		await expectCloudWritesSettled(signedInPage, testUser);
		await signedInPage.reload();
		await expect(signedInPage.getByRole('button', { name: '1 approach note', exact: true })).toHaveAttribute('aria-pressed', 'true');
	});

	test('phrase canvas preserves the gesture across major and minor ii-V-I arrivals', async ({ signedInPage }) => {
		await signedInPage.goto('/tricks/enclosures');
		await signedInPage.getByRole('button', { name: 'Set up in Lick Practice' }).click();
		const progression = signedInPage.getByRole('combobox', { name: 'Practice over', exact: true });
		await expect(progression.locator('option')).toHaveCount(5);
		await progression.selectOption('ii-V-I-major-long');
		await signedInPage.getByRole('button', { name: '2 approach notes', exact: true }).click();
		await signedInPage.locator('[data-enclosure-note="0"]').click();
		await signedInPage.getByRole('combobox', { name: 'Approach pattern', exact: true }).selectOption('above-below');
		const target = signedInPage.locator('[data-enclosure-target]');
		await target.click();
		await signedInPage.getByRole('combobox', { name: 'Target chord tone', exact: true }).selectOption('third');
		await expect(target).toBeFocused();
		const arrivals = signedInPage.locator('[aria-label="Preview an arrival chord"] button');
		for (const [bed, pitches] of [
			['ii-V-I-major-long', ['F', 'B', 'E']],
			['ii-V-I-minor-long', ['F', 'B', 'Eb']]
		] as const) {
			await progression.selectOption(bed);
			for (let i = 0; i < pitches.length; i++) {
				await arrivals.nth(i).click();
				await expect(target).toHaveAttribute('aria-label', new RegExp(`^Target ${pitches[i]}\\d,`));
				await expect(signedInPage.getByRole('button', { name: '2 approach notes', exact: true })).toHaveAttribute('aria-pressed', 'true');
			}
		}
		await arrivals.nth(0).click();
		await target.click();
		await signedInPage.getByRole('combobox', { name: 'Target chord tone', exact: true }).selectOption('fifth');
		await expect(target).toHaveAttribute('aria-label', /^Target Ab\d, diminished 5th/);
		await expect(target).toContainText('♭5');
		await arrivals.nth(1).click();
		await expect(target).toHaveAttribute('aria-label', /^Target D\d, 5th/);
		await expect(signedInPage.getByRole('button', { name: /start trick drill/i })).toBeEnabled();

		for (const width of [360, 768, 1100]) {
			await signedInPage.setViewportSize({ width, height: 1400 });
			for (const beat of ['Land on beat 1', 'Land on the and of beat 1']) {
				await signedInPage.getByRole('button', { name: beat, exact: true }).click();
				await expect.poll(async () => signedInPage.evaluate(() => {
					const line = document.querySelector('[data-beat-one-marker]')!.getBoundingClientRect();
					const beat = document.querySelector('[aria-label="Land on beat 1"]')!.getBoundingClientRect();
					return Math.abs(line.left - (beat.left + beat.width / 2));
				})).toBeLessThan(1);
			}
			const widths = await arrivals.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
			expect(widths[2] / widths[0]).toBeCloseTo(2, 1);
			expect(await signedInPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		}
	});
});
