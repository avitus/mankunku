import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, seedUserLicks, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { SEEDED_PROGRESS, FAST_TEMPO } from './fixtures/lick-practice-seeds';
import { OUTPUT_CEILING } from '../../src/lib/audio/mixer-policy';

const beatSeconds = 60 / FAST_TEMPO;
type CountProbe = Window & { countAttacks: number[] };

/**
 * Read the actual Master samples. A late source.start can look like a hit
 * while its envelope has already decayed to silence. The analyser retains
 * more than the whole stall, so the page can read beat three afterwards.
 */
async function observeCount(page: Page, action: 'stall' | 'pause'): Promise<void> {
	await page.addInitScript(({ ceiling, beat, action }) => {
		const attacks: number[] = [];
		Object.assign(window, { countAttacks: attacks });
		const connect = WaveShaperNode.prototype.connect;
		WaveShaperNode.prototype.connect = function (this: WaveShaperNode, target: AudioNode, ...ports: number[]) {
			const result = Reflect.apply(connect, this, [target, ...ports]);
			if (target instanceof GainNode && this.context instanceof AudioContext &&
				this.curve && Math.abs(this.curve[this.curve.length - 1] - ceiling) < 1e-6) {
				const context = this.context;
				const meter = context.createAnalyser();
				meter.fftSize = 32768;
				target.connect(meter);
				const samples = new Float32Array(meter.fftSize);
				const timer = setInterval(() => {
					const time = context.currentTime;
					meter.getFloatTimeDomainData(samples);
					for (let i = 0; i < samples.length; i++) {
						if (Math.abs(samples[i]) <= 0.01) continue;
						const t = time + (i - samples.length) / context.sampleRate;
						// Ignore the click's tail and overlapping analyser reads.
						if (t - (attacks.at(-1) ?? -1) < beat * 0.6) continue;
						attacks.push(t);
						if (attacks.length !== 1) continue;
						if (action === 'pause') {
							// Act on the first audible beat in-page. A round trip to
							// the runner can take the whole bar on a busy WebKit.
							document.querySelector<HTMLButtonElement>('.pause-control')!.click();
						} else {
							// Hold the page from 160 ms before beat three until
							// 100 ms after it, spanning Tone's entire lookahead.
							setTimeout(() => {
								const until = performance.now() + 260;
								while (performance.now() < until) { /* busy page */ }
							}, (t + beat * 2 - time) * 1000 - 160);
						}
					}
					if (attacks.length >= 5) clearInterval(timer);
				}, 30);
			}
			return result;
		} as typeof WaveShaperNode.prototype.connect;
	}, { ceiling: OUTPUT_CEILING, beat: beatSeconds, action });
}

/** Exercise both handoffs, to the band in Daily and to the continuing click in Ear Training. */
async function start(page: Page, daily: boolean, action: 'stall' | 'pause'): Promise<void> {
	await seedStorage(page, {
		settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: daily, defaultTempo: FAST_TEMPO },
		'tour-state': TOUR_DISMISSED,
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...SEEDED_PROGRESS
	});
	await seedUserLicks(page);
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await observeCount(page, action);
	if (daily) {
		await page.goto('/lick-practice');
		await page.getByRole('button', { name: /start daily practice/i }).click();
	} else {
		await page.goto('/ear-training');
		await page.locator('[data-tour="play-button"]').click();
	}
}

for (const daily of [true, false]) {
	test(`${daily ? 'Daily Practice' : 'Ear Training'} keeps four steady count-in beats through a busy page`, async ({ page }) => {
		requireRealtimeAudio(page);
		test.setTimeout(60_000);
		await start(page, daily, 'stall');
		await page.waitForFunction(() => (window as unknown as CountProbe).countAttacks.length >= 5, undefined, { timeout: 45_000 });
		const attacks = await page.evaluate(() => (window as unknown as CountProbe).countAttacks);
		const offsets = attacks.slice(0, 5).map(time => time - attacks[0]);
		console.log('Count and entrance (ms)', offsets.map(t => Math.round(t * 1000)));
		for (let i = 1; i < 4; i++) {
			expect(Math.abs(offsets[i] - i * beatSeconds)).toBeLessThan(0.02);
		}
		// A sampled band attack can trail the metronome slightly.
		expect(Math.abs(offsets[4] - 4 * beatSeconds)).toBeLessThan(0.05);
	});
}

test('pausing during the opening count silences the remaining beats', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(60_000);
	await start(page, true, 'pause');
	await expect(page.getByText('Paused', { exact: true })).toBeVisible({ timeout: 45_000 });
	await page.waitForTimeout(4 * beatSeconds * 1000);
	expect(await page.evaluate(() => (window as unknown as CountProbe).countAttacks)).toHaveLength(1);
});
