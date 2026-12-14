/**
 * Shared helpers for the tune-practice session specs: `tune-practice.spec.ts`,
 * `tune-practice-freestyle.spec.ts` and `tune-practice-autumn-leaves.spec.ts`.
 *
 * These tests were one file, `tune-practice.spec.ts`, until 2026-12-13. It was
 * split because CI hands whole spec files to nodes, and that one kept a node
 * busy for about four and a half minutes. Add a new file rather than growing
 * one.
 */

import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from './test';
import { setTuneTempo } from './tune-setup';

export const autumnLeavesFixture = JSON.parse(
	readFileSync(
		resolve(
			dirname(fileURLToPath(import.meta.url)),
			'../../fixtures/leadsheets/pdf-vs-musescore/autumn-leaves.musescore-import.json'
		),
		'utf8'
	)
) as Record<string, unknown>;

/**
 * Assert the *following* teleprompter viewport still shows part of the chart
 * SVG. Setup charts also render a `chart-scroll-viewport` node — only the
 * session instance has the `.following` class (fixed 60vh clip + translateY).
 */
export async function expectChartVisibleInFollowViewport(page: Page): Promise<void> {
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
export async function systemSignature(page: Page): Promise<number[]> {
	return page.evaluate(() => {
		const vp = document.querySelector('[data-testid="chart-scroll-viewport"].following');
		const wrappers = [...(vp?.querySelectorAll('svg g.abcjs-staff-wrapper') ?? [])];
		return wrappers.map((w) => w.querySelectorAll('g.abcjs-bar').length);
	});
}

/** Commit numeric tempo entry after setup hydration. */
export async function setTempoMax(page: Page): Promise<void> {
	const tempo = page.getByRole('slider', { name: /^tempo$/i });
	await expect(async () => {
		await setTuneTempo(page, 240);

		await expect(tempo).toHaveAttribute('aria-valuenow', '240', { timeout: 1_000 });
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
export async function expectToneClockRunning(page: Page): Promise<void> {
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
export async function startPracticeSession(page: Page): Promise<void> {
	await page.getByRole('button', { name: /^play$/i }).click();
	// "End" only exists once the session leaves setup — stronger than the bare
	// chart viewport testid, which the setup preview also mounts. Session start
	// runs Tone.start() + sample decode + transport spin-up in real time; on a
	// box saturated by the full parallel suite that reliably starved a 20s
	// budget (solo runs finish in ~5s), so the budget covers the loaded case.
	await expect(page.getByRole('button', { name: /^stop$/i })).toBeVisible({ timeout: 45_000 });
	await expect(page.locator('[data-testid="chart-scroll-viewport"].following, [data-testid="tune-chord-chart"]').first()).toBeVisible();
	await expectChartVisibleInFollowViewport(page);
}
