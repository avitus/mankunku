import { describe, expect, it } from 'vitest';
import config from '../../../playwright.config';

/**
 * 2026-12-13: Linux WebKit's memory monitor parked the page of a listening
 * take for good (musicality-extended-fill.spec.ts timed out on three of four
 * full CI runs). The webkit project launches the browser with the monitor off.
 */
describe('the webkit project\'s launch environment', () => {
	const webkit = config.projects?.find((project) => project.name === 'webkit');
	const environment = webkit?.use?.launchOptions?.env;

	it('turns off Linux WebKit\'s memory monitor', () => {
		expect(environment?.WEBKIT_DISABLE_MEMORY_PRESSURE_MONITOR).toBe('1');
	});

	it('keeps the inherited environment, which a launch environment replaces', () => {
		expect(process.env.PATH).toBeTruthy();
		expect(environment?.PATH).toBe(process.env.PATH);
	});

	it('leaves the other engines\' launch environments alone', () => {
		for (const project of config.projects ?? []) {
			if (project.name !== 'webkit') expect(project.use?.launchOptions?.env).toBeUndefined();
		}
	});
});
