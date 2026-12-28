import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedUserLicks, seedStorage } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { FAST_TEMPO, SILENT_PRACTICE_MIC, SUB_FLOOR_PROGRESS } from './fixtures/lick-practice-seeds';

/**
 * The Daily report's focus drill for a learning key, and the isolated lapse
 * that earns none.
 *
 * One of the lick-practice session specs, cut by subject so CircleCI's
 * file-level test splitting can spread them across nodes; the flow they
 * share and the seeds are described in fixtures/lick-practice-seeds.ts.
 */
test.describe('lick-practice session flow', () => {
	for (const isolatedLapse of [false, true]) {
	test(`daily session reports ${isolatedLapse ? 'no extra drill for an isolated lapse' : 'a learning-key focus drill'}`, async ({ page, browserName }) => {
		// Same Tone.start() hang as ear-training on headless Linux Firefox CI.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);

		// The outer clock must exceed the sum of the phase waits below (90s
		// listen + 30s record + 90s report), or it kills a run the inner
		// budgets still allow.
		test.setTimeout(240_000);

		await seedOnboardedAnonymous(page);
		await seedUserLicks(page);
		await seedStorage(page, {
			'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
			...SUB_FLOOR_PROGRESS
		});
		if (isolatedLapse) {
			// Three healthy sittings, followed by today's silent-mic miss. The
			// live wrapper must read this history and count today's upsert once.
			await seedStorage(page, {
				'lick-practice-sessions': [0.96, 0.98, 0.95].map((score, i) => ({
					id: `prior-${i}-ii-V-I-major`, timestamp: 1754000000000 + i,
					progressionType: 'ii-V-I-major', practiceMode: 'continuous',
					report: {
						licks: [{
							lickId: 'e2e-user-lick-bebop', lickName: 'Test Bebop Line',
							tempo: FAST_TEMPO, newTempo: null, averageScore: score, passedCount: 1,
							keys: [{ key: 'C', score, pitchAccuracy: score, rhythmAccuracy: score, passed: true }]
						}],
						overallAverage: score, totalAttempts: 1, totalPassed: 1, elapsedMinutes: 1
					}
				}))
			});
		}
		await installAudioMock(page, { microphoneWav: SILENT_PRACTICE_MIC });
		await stubCdnInstrumentSamples(page);

		await page.goto('/lick-practice');

		// The tagged lick makes Daily Practice (the default session type) startable.
		await expect(page.getByText(/1 lick in this session/i)).toBeVisible();
		const startBtn = page.getByRole('button', { name: /start daily practice/i });
		await expect(startBtn).toBeEnabled();
		await startBtn.click();

		// Session route with the running chrome up.
		await expect(page).toHaveURL(/\/lick-practice\/session$/);
		await expect(page.getByRole('button', { name: /end session/i })).toBeVisible({
			timeout: 20_000
		});

		// The seeded key is under the floor, so its row in the stack is a
		// lead-sheet system — chords engraved above the staff — from the first
		// paint, through the demo and the user window alike.
		const reveal = page.getByTestId('lead-sheet-row');
		await expect(reveal).toBeVisible({ timeout: 20_000 });
		await expect(reveal.locator('.abcjs-container svg .abcjs-notehead').first()).toBeVisible({
			timeout: 10_000
		});
		await expect(reveal.locator('.abcjs-container svg text.abcjs-chord').first()).toBeVisible();

		// Tempo UI: the progress ring centers on the current tempo, resolved
		// from the seeded key-C progress (the slowest stored key tempo).
		const ring = page.locator('svg').filter({ hasText: 'BPM' });
		await expect(ring.locator('text', { hasText: /^180$/ })).toBeVisible();

		// Round phase 1 — the demo cycle: the phase tab on the active row reads
		// LISTEN (or LISTEN IN through the count-in — the prefix match covers
		// both, because with a short seeded lick the plain-listen window is a
		// single bar and polling could miss it). The instrument samples are
		// served by the CDN stub, so the old 45s WebKit cold-load (PR #205) is
		// gone; the generous timeout stays as headroom for shared-runner
		// contention.
		await expect(page.locator('.phase-tab[data-kind^="listen"]')).toBeVisible({
			timeout: 90_000
		});

		// Round phase 2 — the user window: the active chart flags recording
		// while the mocked mic captures the response. The revealed key plays
		// three passes; the PLAY tab numbers them.
		await expect(page.locator('.chart-wrap.recording')).toBeVisible({ timeout: 30_000 });
		await expect(page.locator('.phase-tab[data-kind="play"]')).toHaveAttribute(
			'data-pass',
			/^[123]$/
		);

		// Round completes: the last pass closes, the attempt is scored, and the
		// single-key plan exhausts into the report — no clicks in between.
		await expect(page.getByRole('heading', { name: /session notes/i })).toBeVisible({
			timeout: 90_000
		});

		const explanation = page.getByText(/Each clear raises the tempo by the Tempo Bump percentage/);
		await expect(explanation).toBeHidden();
		await page.getByText('How one-key practice works').click();
		await expect(explanation).toContainText('A score below 75% lowers it by three times that percentage.');
		await expect(explanation).toBeVisible();

		// The report replaces aggregate counters with this key's session and rolling scores.
		await expect(page.getByText(/^Overall$/)).toHaveCount(0);
		await expect(page.getByText(/^Keys Passed$/)).toHaveCount(0);
		await expect(page.getByText('Test Bebop Line').first()).toBeVisible();
		// The breakdown name links through to the lick's detail page. Assert the
		// href rather than clicking — navigating away would tear down the report
		// this test's remaining assertions (ramp CTA) still need.
		await expect(page.getByRole('link', { name: 'Test Bebop Line' })).toHaveAttribute(
			'href',
			'/licks/e2e-user-lick-bebop'
		);
		const result = page.getByRole('region', { name: 'Scores by lick and key' }).getByRole('button', { name: /this session.*rolling score/ });
		await expect(result).toHaveCount(1);
		await expect(result).toHaveAccessibleName(/: 0% this session,/);

		// Tempo UI on the report: the per-lick row shows the lick's BPM (with
		// the session's auto-adjustment delta when one applied).
		await expect(page.getByText(/\d+ BPM/).first()).toBeVisible();

		// The report offers the restart path.
		await expect(page.getByRole('button', { name: /new session/i })).toBeVisible();

		if (isolatedLapse) {
			await expect(page.getByRole('heading', { name: 'Suggested drills' })).toHaveCount(0);
			await expect(page.locator('.closing')).toHaveCount(0);
			await expect(page.getByRole('button', { name: /start deep practice/i })).toHaveCount(0);
			return;
		}

		// The one attempt scored silence (0%), so the report's Next card names
		// the key and offers Deep Practice on it. The recommendation is an entry
		// to the focus ramp: the drill must open on that key ALONE, which the
		// lick header announces in place of its "Key n/N" slot. This pins the
		// handleStartNextStep → focusKey → startSingleLickSession wiring that
		// no unit test can reach.
		await expect(page.getByRole('heading', { name: 'Suggested drills' })).toBeVisible();
		// Make C a previously learned key before opening the focused drill.
		// Its low score still earns the drill. The first deep attempt starts
		// from memory, then a poor attempt must reveal this older key too.
		await page.evaluate(() => {
			localStorage.setItem('mankunku:lick-unlock-count', JSON.stringify({ 'e2e-user-lick-bebop': 2 }));
		});
		await page.setViewportSize({ width: 390, height: 900 });
		await page.getByRole('button', { name: /start deep practice/i }).click();
		await expect(page.getByTestId('focus-ramp')).toContainText(/^Focus · /, { timeout: 30_000 });
		await expect(page.getByTestId('focus-ramp')).toContainText(/→ \d+ BPM$/);
		await expect(page.getByRole('button', { name: /end session/i })).toBeVisible();
		await expect(page.locator('.phase-tab[data-kind="play"]')).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId('lead-sheet-row')).toHaveCount(0);

		// The mock microphone scores poorly. Show music on the next cycle,
		// allowing the preparation cue but never restarting a Listen phase.
		const flow = await page.evaluate(() => new Promise<{
			openingTempos: string; rows: { key: string | null; current: boolean; tempo: number }[];
			cues: string[]; measuredSheet: boolean; preparedForMs: number;
			entranceText: string; recordedDuringPreparation: boolean;
			cueOverlapsSheet: boolean; cueOutsideRow: boolean; counts: string[]; fadedCounts: string[];
		}>((resolve, reject) => {
			// Snapshot the opening ramp before the first memory take ends.
			const openingTempos = document.querySelector('[data-testid="focus-ramp"]')!.textContent!;
			const rows = [...document.querySelectorAll('.stack .row')].flatMap(row => {
				const tempo = row.querySelector('[data-testid="row-tempo"]')?.textContent?.match(/\d+/);
				if (!tempo) return [];
				return [{
					key: row.getAttribute('data-key'),
					current: row.classList.contains('current'),
					tempo: Number(tempo[0])
				}];
			});
			const cues = new Set<string>();
			let preparationAt: number | null = null;
			let entranceText = '';
			let recordedDuringPreparation = false;
			let cueOverlapsSheet = false;
			let cueOutsideRow = false;
			const counts: string[] = [];
			const fadedCounts: string[] = [];
			let measuredCount: string | undefined;
			// Capture the cue's DOM changes, including counts between painted
			// frames. Only measure SVG geometry when the rendered state changes,
			// avoiding an expensive layout scan on every animation frame.
			/** Record the cue, timing and geometry when its rendered state changes. */
			function sample(): void {
				const tab = document.querySelector('.phase-tab');
				const kind = tab?.getAttribute('data-kind') ?? 'missing';
				cues.add(kind);
				if (kind === 'read' || kind === 'play-in') {
					preparationAt ??= performance.now();
					entranceText = tab?.textContent ?? '';
					const numeral = tab?.querySelector('.tab-count');
					const count = numeral?.textContent?.trim();
					if (numeral && count && count !== counts.at(-1)) {
						counts.push(count);
						if (getComputedStyle(numeral).opacity !== '1') fadedCounts.push(count);
					}
					recordedDuringPreparation ||= !!document.querySelector('.chart-wrap.recording');
					const sheet = document.querySelector('.row.current .lead-sheet');
					if (sheet && tab && sheet.querySelector('.abcjs-notehead') && measuredCount !== count) {
						measuredCount = count;
						const cueBox = tab.getBoundingClientRect();
						const rowBox = sheet.closest('.row')!.getBoundingClientRect();
						cueOutsideRow ||= cueBox.right > rowBox.right || cueBox.bottom > rowBox.bottom;
						cueOverlapsSheet ||= [...sheet.querySelectorAll('svg path, svg text.abcjs-chord')].some((ink) => {
							const r = ink.getBoundingClientRect();
							return r.left < cueBox.right && r.right > cueBox.left && r.top < cueBox.bottom && r.bottom > cueBox.top;
						});
					}
				} else if (kind === 'play' && preparationAt !== null) {
					observer.disconnect();
					clearInterval(opacityTimer);
					clearTimeout(deadline);
					resolve({ openingTempos, rows, cues: [...cues], measuredSheet: measuredCount !== undefined, preparedForMs: performance.now() - preparationAt,
						entranceText, recordedDuringPreparation, cueOverlapsSheet, cueOutsideRow, counts, fadedCounts });
				}
			}
			const opacityTimer = setInterval(() => {
				const numeral = document.querySelector('.phase-tab:is([data-kind="read"], [data-kind="play-in"]) .tab-count');
				if (numeral && getComputedStyle(numeral).opacity !== '1') fadedCounts.push(numeral.textContent ?? '');
			}, 40);
			const observer = new MutationObserver(sample);
			observer.observe(document.querySelector('.stack')!.closest('.viewport')!, {
				subtree: true, childList: true, characterData: true,
				attributes: true, attributeFilter: ['data-kind']
			});
			const deadline = setTimeout(() => {
				observer.disconnect();
				clearInterval(opacityTimer);
				reject(new Error(`The sheet did not enter play. Observed cues: ${[...cues]}`));
			}, 15_000);
			sample();
		}));
		const [, opening, target] = flow.openingTempos.match(/(\d+) → (\d+) BPM/)!.map(Number);
		expect(flow.rows[0]).toMatchObject({ current: true, tempo: opening });
		expect(flow.rows.length).toBeGreaterThan(3);
		expect(flow.rows.at(-1)!.tempo).toBe(target);
		expect(new Set(flow.rows.map(row => row.key)).size).toBe(1);
		expect(flow.rows.slice(1).every((row, i) => !row.current && row.tempo > flow.rows[i].tempo)).toBe(true);
		expect(flow.measuredSheet).toBe(true);
		expect(flow.cues).not.toContain('listen');
		expect(flow.entranceText.trim()).toMatch(/^Play\s*[1-4]$/);
		expect(flow.entranceText).not.toMatch(/\bRead\b|\bnext\b/i);
		expect(flow.counts).toEqual(['4', '3', '2', '1']);
		expect(flow.fadedCounts).toEqual([]);
		expect(flow.preparedForMs).toBeGreaterThan(4 * 60_000 / FAST_TEMPO);
		expect(flow.preparedForMs).toBeLessThan(2 * 4 * 60_000 / FAST_TEMPO);
		expect(flow.recordedDuringPreparation).toBe(false);
		expect(flow.cueOverlapsSheet).toBe(false);
		expect(flow.cueOutsideRow).toBe(false);
		await page.setViewportSize({ width: 1440, height: 1000 });
		// The chord-only memory turn is already below the current sheet.
		// Measure the sheet being played, not the future memory rows.
		const currentSheet = page.locator('.row.current [data-testid="lead-sheet-row"]');
		await expect(currentSheet).toBeVisible();
		await expect(page.locator('.row.current + .row [data-testid="lead-sheet-row"]')).toHaveCount(0);
		const deepSheet = await currentSheet.evaluate((sheet) => ({
			height: sheet.closest('.row')!.getBoundingClientRect().height,
			noteWidth: sheet.querySelector('.abcjs-notehead')!.getBoundingClientRect().width
		}));
		expect(deepSheet.height).toBeCloseTo(204.8, 1);
		expect(deepSheet.noteWidth).toBeGreaterThan(11);
		// The cue stays a single line at the top-left of the sheet on desktop,
		// preserving the enlarged engraving and the existing row height. The
		// sheet stays up throughout all three passes, so no further count-in
		// comes: measure the Play cue of the take on it.
		const entrance = page.locator('.row.current .phase-tab[data-kind="play"]');
		await expect(entrance).toBeVisible({ timeout: 15_000 });
		const cueGeometry = await entrance.evaluate(tab => {
			const cue = tab.getBoundingClientRect();
			const chart = tab.closest('.chart-wrap')!.getBoundingClientRect();
			return { height: cue.height, top: cue.top - chart.top, left: cue.left - chart.left,
				overlap: [...tab.closest('.chart-wrap')!.querySelectorAll('.lead-sheet svg path, .lead-sheet svg text.abcjs-chord')].some(ink => {
					const r = ink.getBoundingClientRect();
					return r.left < cue.right && r.right > cue.left && r.top < cue.bottom && r.bottom > cue.top;
				}) };
		});
		expect(cueGeometry).toMatchObject({ top: 0, left: 0, overlap: false });
		expect(cueGeometry.height).toBeLessThan(28);
		await expect(page.locator('.chart-wrap.recording')).toBeVisible({ timeout: 15_000 });

		// The next take honors the chord-only memory preview even after a miss.
		// It scrolls into the current slot with its preparation countdown.
		const joined = await page.evaluate(() => new Promise<{
			sameKey: boolean; retainedScore: boolean; tagged: boolean; sheet: boolean; kinds: string[]; counts: string[];
		}>((resolve, reject) => {
			const first = document.querySelector('.row.current')!;
			const score = first.querySelector('.abcjs-container svg');
			// Hold animation callbacks from four through the entrance. Tone and normal DOM
			// updates keep running, as they do between delayed WebKit frames.
			const nativeFrame = window.requestAnimationFrame.bind(window);
			const nativeCancel = window.cancelAnimationFrame.bind(window);
			const heldFrames = new Map<number, FrameRequestCallback>();
			let frameId = 0;
			/** Release outstanding callbacks together on the next real frame. */
			function releaseFrames(): void {
				window.requestAnimationFrame = nativeFrame;
				nativeFrame(time => {
					for (const callback of heldFrames.values()) callback(time);
					heldFrames.clear();
					window.cancelAnimationFrame = nativeCancel;
				});
			}
			const viewport = first.closest('.viewport')!;
			const kinds = new Set<string>();
			const counts: string[] = [];
			const observer = new MutationObserver(() => {
				const row = viewport.querySelector('.row.current');
				if (!row || row === first) return;
				const tab = row.querySelector('.phase-tab');
				const kind = tab?.getAttribute('data-kind');
				if (!kind) return;
				kinds.add(kind);
				const count = tab?.querySelector('.tab-count')?.textContent?.trim();
				if (count && count !== counts.at(-1)) {
					counts.push(count);
					if (count === '4') {
						window.requestAnimationFrame = callback => {
							heldFrames.set(--frameId, callback);
							return frameId;
						};
						window.cancelAnimationFrame = id => {
							if (!heldFrames.delete(id)) nativeCancel(id);
						};
					}
				}
				if (kind !== 'play') return;
				releaseFrames();
				observer.disconnect();
				clearTimeout(deadline);
				resolve({
					sameKey: row.getAttribute('data-key') === first.getAttribute('data-key'),
					retainedScore: !!score && row.previousElementSibling?.contains(score) === true,
					tagged: !!row.querySelector('[data-testid="row-tempo"]'),
					sheet: !!row.querySelector('[data-testid="lead-sheet-row"]'),
					kinds: [...kinds], counts
				});
			});
			observer.observe(viewport, { subtree: true, childList: true, characterData: true,
				attributes: true, attributeFilter: ['data-kind', 'class'] });
			const deadline = setTimeout(() => {
				observer.disconnect();
				releaseFrames();
				reject(new Error(`The memory row did not enter play. Observed cues: ${[...kinds]}`));
			}, 45_000);
		}));
		expect(joined).toMatchObject({ sameKey: true, retainedScore: true, tagged: true, sheet: false });
		expect(joined.counts).toEqual(['4', '3', '2', '1']);
		expect(joined.kinds).toContain('play-in');
		expect(joined.kinds).not.toContain('read');
		await page.getByRole('button', { name: /end session/i }).click();
		await expect(page.getByText('Session notes', { exact: true })).toBeVisible();
	});

	}
});
