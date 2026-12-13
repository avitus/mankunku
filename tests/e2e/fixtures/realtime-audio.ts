import type { Page } from '@playwright/test';
import { test } from './test';

/**
 * Guard only tests about to start real-time audio: a test that plays a take on
 * the audio clock calls this first.
 *
 * Two skips, both decided before any audio starts:
 *
 * - `E2E_REALTIME=skip`. CI's `e2e` job sets it: the real-time tests are the
 *   `e2e realtime tests` suite (.circleci/test-suites.yml), which the
 *   `e2e-realtime` job runs only when a change reaches their code, and always
 *   on main. They were 347 of the e2e job's 470 test-minutes on 2026-12-12,
 *   run on every push. Unset (a local sandbox run), every test runs.
 * - Headless Linux Firefox in CI has no audio device: a user-gesture
 *   AudioContext.resume() remains pending with currentTime at zero. Keep
 *   setup, validation and other non-audio tests running, and keep actual
 *   playback enabled on the other browser/platforms.
 *
 * The suite finds its files by this call (`grep -l 'requireRealtimeAudio('`),
 * so a real-time test that leaves it out runs on every push in the `e2e` job.
 */
export function requireRealtimeAudio(page: Page): void {
	test.skip(process.env.E2E_REALTIME === 'skip', 'Real-time audio tests run in the e2e-realtime CI job');
	test.skip(
		page.context().browser()?.browserType().name() === 'firefox'
			&& process.platform === 'linux' && !!process.env.CI,
		'AudioContext.resume() hangs in headless Linux Firefox without an audio device'
	);
}
