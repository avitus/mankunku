/**
 * Route stubs shared by the PDF-import specs, `tune-pdf-import.spec.ts` and
 * `tune-pdf-import-sources.spec.ts`.
 *
 * These tests were one file, `tune-pdf-import.spec.ts`, until 2026-12-13. It
 * was split because CI hands whole spec files to nodes and this one kept a
 * node busy almost three minutes. Add a new file rather than growing one.
 */
import { readFileSync } from 'node:fs';

export const ROUTE_RESPONSE = readFileSync(
	'tests/fixtures/leadsheets/fly-me-to-the-moon.parsed-sheet.json',
	'utf8'
);

interface SystemRequest {
	system?: { barCount?: number; first?: boolean; timeSignature?: [number, number] };
	pdf?: string;
}

/** The route's NDJSON shape: heartbeats, then exactly one terminal line. */
export function ndjson(...lines: unknown[]): string {
	return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/** The route's NDJSON reply for one system: a heartbeat, then a result of `barCount` bars in the printed meter. */
export function transcribedSystem(barCount: number, printedMeter: [number, number] = [4, 4]): string {
	return ndjson(
		{ type: 'progress', elapsedMs: 3_000, attempt: 1 },
		{
			type: 'result',
			keySignature: { fifths: 2 },
			timeSignature: printedMeter,
			warnings: [],
			bars: Array.from({ length: barCount }, () => ({
				startRepeat: false,
				endRepeat: false,
				ending: null,
				pickup: false,
				melody: [[0, 4, 'B4']]
			}))
		}
	);
}

/**
 * @param failFirstSystem fail every attempt at the chart's opening line, to
 *   exercise the partial-result path (it is identifiable in the request body
 *   by `system.first`, and it is also the line that carries the meter).
 */
export async function stubParseRoute(
	page: import('@playwright/test').Page,
	{
		failFirstSystem = false,
		printedMeter = [4, 4] as [number, number],
		seenMeters,
		posts
	}: {
		failFirstSystem?: boolean;
		/** Meter the stub claims is PRINTED, for the declaration cross-check. */
		printedMeter?: [number, number];
		/** Collects the meter each per-line request was prompted with. */
		seenMeters?: Array<[number, number]>;
		/** Records the shape of EVERY non-GET request ('system' | 'pdf' | 'other'). */
		posts?: string[];
	} = {}
): Promise<void> {
	await page.route('**/api/tune-parse', async (route) => {
		const request = route.request();
		if (request.method() === 'GET') {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({ configured: true, model: 'stub' })
			});
			return;
		}
		const body = (request.postDataJSON() ?? {}) as SystemRequest;
		posts?.push(body.system ? 'system' : (body as { pdf?: unknown }).pdf ? 'pdf' : 'other');
		if (body.system) {
			if (seenMeters && body.system.timeSignature) seenMeters.push(body.system.timeSignature);
			const failing = failFirstSystem && body.system.first === true;
			await route.fulfill({
				status: 200,
				contentType: 'application/x-ndjson',
				body: failing
					? ndjson({
							type: 'error',
							status: 502,
							message: 'The system image could not be transcribed (api: overloaded).'
						})
					: transcribedSystem(body.system.barCount ?? 4, printedMeter)
			});
			return;
		}
		// The page asks for NDJSON on the whole-PDF fallback too, and the route
		// answers with a heartbeat stream there — it is the longest single call
		// in the system. NOTE: nothing in this file currently reaches this
		// branch (partial results mean a failed line no longer triggers the
		// fallback), so it is stubbed for fidelity, not coverage — a plain-JSON
		// body here would throw in `readNdjsonResult`, which only accepts a
		// typed `result` line, and no test would have told us.
		await route.fulfill({
			status: 200,
			contentType: 'application/x-ndjson',
			body: ndjson(
				{ type: 'progress', elapsedMs: 3_000, attempt: 1 },
				{ type: 'result', ...(JSON.parse(ROUTE_RESPONSE) as Record<string, unknown>) }
			)
		});
	});
}
