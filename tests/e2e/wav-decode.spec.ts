import { test, expect } from './fixtures/test';

/**
 * What each engine's decoder makes of a 16-bit WAV (2026-12-21).
 *
 * The microphone capture is saved as a 16-bit WAV. /diagnostics and the test
 * corpora read it by dividing every value by 32768 (`decodeWavMono16`). The
 * page used to read it with `decodeAudioData`, and now reads the capture's
 * samples through a table of what `decodeAudioData` would have given
 * (`learnBrowserDecode`, score-timing.ts), so a take's score is what it was.
 *
 * That only holds while a decoder gives a value the same float wherever it
 * stands in the file. This test asks each engine directly, with no app code:
 * it decodes every one of the 65,536 values in two orders and says what came
 * back. A change of engine that changes the answer fails here first.
 *
 * The engines do not agree. Linux WebKit divides every value by 32768, as
 * the app's decoder does. Firefox divides a positive value by 32767.
 * So in Firefox and Chromium the page has always scored samples that differ
 * from /diagnostics' in their last places, and the table keeps it so.
 */
test('each engine decodes a 16-bit value to one float, and which float is known', async ({ page, browserName }) => {
	await page.goto('/docs', { waitUntil: 'domcontentloaded' });
	const result = await page.evaluate(async () => {
		const rate = 44100;
		const count = 65536;
		/** A WAV of every 16-bit value, the `i`th being `valueAt(i)`. */
		const wav = (valueAt: (i: number) => number): ArrayBuffer => {
			const bytes = new ArrayBuffer(44 + count * 2);
			const view = new DataView(bytes);
			/** Write `text` into the header, one byte a character, from byte `at`. */
			const ascii = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
			ascii(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
			view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
			view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
			ascii(36, 'data'); view.setUint32(40, count * 2, true);
			for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, valueAt(i), true);
			return bytes;
		};
		/** The value at place `i` of the second file: every value once, each at a place of the other parity. */
		const scattered = (i: number) => ((i * 40503 + 12345) & 0xffff) - 32768;
		// At the file's own rate, so nothing is resampled.
		const context = new OfflineAudioContext(1, 1, rate);
		const first = await context.decodeAudioData(wav((i) => i - 32768));
		const second = await context.decodeAudioData(wav(scattered));
		const table = first.getChannelData(0);
		const again = second.getChannelData(0);
		let oneFloatPerValue = first.length === count && second.length === count;
		for (let i = 0; oneFloatPerValue && i < count; i++) oneFloatPerValue = again[i] === table[scattered(i) + 32768];
		/** Whether every value decodes to `rule(value)`. */
		const follows = (rule: (value: number) => number): boolean => {
			for (let i = 0; i < count; i++) if (table[i] !== Math.fround(rule(i - 32768))) return false;
			return true;
		};
		const third = Math.fround(1 / 32767);
		return {
			length: first.length,
			oneFloatPerValue,
			// Every value over 32768: the app's own decoder (`decodeWavMono16`).
			over32768: follows((v) => v / 32768),
			// A positive value over 32767, a negative one over 32768.
			split: follows((v) => (v < 0 ? v / 32768 : v / 32767)),
			// The same split, the positive side multiplied by a single-precision 1/32767.
			splitSingle: follows((v) => (v < 0 ? v / 32768 : v * third)),
			sample: [-32768, -1, 1, 16384, 32767].map((v) => table[v + 32768])
		};
	});
	console.log(`[wav decode] ${browserName}: ${JSON.stringify(result)}`);
	expect(result.length).toBe(65536);
	expect(result.oneFloatPerValue).toBe(true);
	// Three engines, and not one rule between them (2026-12-21).
	const rules = { over32768: result.over32768, split: result.split, splitSingle: result.splitSingle };
	const expected = {
		webkit: { over32768: true, split: false, splitSingle: false },
		firefox: { over32768: false, split: true, splitSingle: false },
		chromium: { over32768: false, split: false, splitSingle: true }
	}[browserName];
	expect(rules).toEqual(expected);
});
