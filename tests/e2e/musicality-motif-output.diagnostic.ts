import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { monitorExchange } from './fixtures/motif-mixer';

test('measure both replies and microphone handoffs at the mixer', async ({ page }, info) => {
	test.setTimeout(360_000);
	await seedOnboardedAnonymous(page);
	await page.goto('/musicality#four-note-exchange');
	const mixer = await monitorExchange(page);
	const desk = page.locator('#listen');
	await desk.getByText('Listening notes & take export').click();
	const clock = desk.locator('[data-playback-status]');
	const replay = desk.getByText('Download recording');
	const reveal = desk.getByText('Reveal what the band heard');
	const details = reveal.locator('..');
	const beat = 60 / 104;
	const evidence = [];
	const originalD = { piano: 0, bass: 0 };
	for (const [index, label] of ['Listen', 'Compare exact echo', 'Change the rhythm'].entries()) {
		await mixer.evaluate(m => m.reset());
		await (index === 0 ? desk.getByTestId('listening-play') : desk.getByRole('button', { name: label, exact: true })).click();
		await expect(reveal).toHaveCount(0);
		await expect(replay).toBeVisible({ timeout: 105_000 });
		const download = page.waitForEvent('download');
		await replay.click();
		await (await download).saveAs(info.outputPath('exchange-' + index + '.webm'));
		await reveal.click();
		console.log(await details.innerText());
		const start = Number(await clock.getAttribute('data-start-audio-time'));
		for (const bar of [1, 3]) {
			const attacks = await mixer.evaluate((m, opts) => m.saxAttacks(opts), { start, bar });
			expect.soft(attacks).toEqual([72, 70, 68, 74]);
		}
		if (index === 0) await mixer.evaluate((m, t) => m.captureCall(t), start);
		for (const [bar, player] of [[2, 'piano'], [4, 'bass']] as const) {
			const result = await mixer.evaluate((m, opts) => m.probe(opts), { start, bar, player,
				last: index === 1 ? 74 : player === 'piano' ? 69 : 65, displaced: index === 2 });
			evidence.push({ label, player, ...result });
			console.log(label, player, result);
			expect.soft(Math.min(...result.tones)).toBeGreaterThan(.00006);
			expect.soft(result.drums).toBeGreaterThan(.001);
			if (player === 'piano') expect.soft(Math.min(...result.bass)).toBeGreaterThan(.001);
			else expect.soft(result.comp).toBeLessThan(.0001);
			// A is also inside the piano's D-topped F7 voicing. Compare the D
			// at the same frequency across the two otherwise matched takes.
			if (index === 0) originalD[player] = result.exactEnding;
			if (index === 1) {
				expect.soft(result.exactEnding).toBeGreaterThan(3 * originalD[player]);
				if (player === 'bass') expect.soft(result.exactEnding).toBeGreaterThan(result.variedEnding);
			} else {
				expect.soft(result.variedEnding).toBeGreaterThan(3 * result.exactEnding);
			}
			expect.soft(index === 2 ? result.thirdAfter : result.thirdBefore).toBeGreaterThan(index === 2 ? result.thirdBefore : result.thirdAfter);
		}
		if (index === 1) await expect(desk.getByRole('button', { name: 'Hear varied endings' })).toBeEnabled();
		await expect.soft(details).toContainText('Bar 3 · Piano');
		await expect.soft(details).toContainText('Bar 5 · Bass');
	}
	await desk.locator('audio').evaluate(async element => { await (element as HTMLAudioElement).play(); });
	await expect.poll(() => desk.locator('audio').evaluate(element => (element as HTMLAudioElement).currentTime)).toBeGreaterThan(.15);
	await desk.locator('audio').evaluate(element => (element as HTMLAudioElement).pause());
	let recordedHorn = 0;
	for (const { bars, sustain, mute, expected } of [
		{ bars: [1, 4], sustain: false, expected: ['Bar 3 · Piano', 'Bar 6 · Bass'] },
		{ bars: [1], sustain: false, expected: ['Bar 3 · Piano'] },
		{ bars: [1, 4], sustain: true, expected: ['Bar 6 · Piano'] },
		{ bars: [1, 4], sustain: false, mute: true, expected: ['Bar 6 · Piano'] },
		{ bars: [], sustain: false, expected: [] }
	]) {
		await mixer.evaluate(m => m.reset());
		await desk.getByRole('button', { name: 'Record with microphone' }).click();
		await expect(clock).toHaveAttribute('data-playback-status', 'playing');
		const start = Number(await clock.getAttribute('data-start-audio-time'));
		if (mute) await mixer.evaluate((m, t) => m.muteFirstAnswer(t), start);
		await mixer.evaluate((m, args) => m.playCalls(args), { start, bars, sustain });
		await expect(replay).toBeVisible({ timeout: 40_000 });
		const recordedC = await desk.locator('audio').evaluate(async element => {
			const bytes = await (await fetch((element as HTMLAudioElement).currentSrc)).arrayBuffer();
			const decoded = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(bytes);
			const samples = decoded.getChannelData(0);
			const rate = decoded.sampleRate;
			// The recorder arms just before the downbeat. Search bar two's first beat
			// for the concert C in the recorded mix, independent of codec priming.
			let peak = 0;
			for (let t = 4 * 60 / 104; t < 5.25 * 60 / 104; t += .025) {
				let x = 0, y = 0;
				const length = Math.round(.08 * rate);
				for (let i = 0; i < length; i++) {
					const value = samples[Math.round(t * rate) + i] * (1 - Math.cos(2 * Math.PI * i / length));
					const phase = 2 * Math.PI * 523.25 * i / rate;
					x += value * Math.cos(phase); y += value * Math.sin(phase);
				}
				peak = Math.max(peak, Math.hypot(x, y) / length);
			}
			return peak;
		});
		if (bars.length) recordedHorn = Math.max(recordedHorn, recordedC);
		else expect(recordedHorn).toBeGreaterThan(3 * recordedC);
		await reveal.click();
		const text = await details.innerText();
		console.log('Microphone', bars, sustain, text);
		expect.soft(text.match(/Bar \d+ · (?:Piano|Bass)/g) ?? []).toEqual(expected);
		for (const bar of [2, 4, 5]) {
			const player = expected.includes('Bar ' + (bar + 1) + ' · Bass') ? 'bass' : 'piano';
			const result = await mixer.evaluate((m, opts) => m.probe(opts), { start, bar, player, last: player === 'bass' || bar === 5 ? 65 : 69, displaced: false } as const);
			const responds = expected.some(e => e.startsWith('Bar ' + (bar + 1) + ' ·'));
			if (responds) expect.soft(Math.min(...result.tones)).toBeGreaterThan(.00006);
			else expect.soft(result.tones[0]).toBeLessThan(.00006);
			evidence.push({ bars, sustain, bar, player, ...result });
		}
	}
	await info.attach('Post-fader audio measurements', { body: JSON.stringify({ beat, evidence }, null, 2), contentType: 'application/json' });
});
