import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The "unit tests" suite in .circleci/test-suites.yml leaves the slowest
 * audio files out of impact collection (`--exclude` on its `analysis`
 * command) and selects each of them on every change instead (`include: true`
 * under `test-selection-rules`). The two lists are written by hand.
 */
const unitSuite = readFileSync('.circleci/test-suites.yml', 'utf8').split(/^---$/m)[0];
const analysis = unitSuite.match(/^analysis: (.*)$/m)?.[1] ?? '';
const excluded = [...analysis.matchAll(/--exclude (\S+)/g)].map((match) => match[1]);
const alwaysSelected = [...unitSuite.matchAll(/- test-atom: (\S+)\n\s+include: true/g)].map((match) => match[1]);

describe('files left out of unit impact collection', () => {
	it('include the recorded-solo files that timed out under coverage (2026-12-12: main\'s unit-analysis failed twice)', () => {
		expect(excluded).toEqual(expect.arrayContaining([
			'tests/integration/pitch-replay.test.ts',
			'tests/integration/pitch-replay-frame-phase.test.ts',
			'tests/integration/recorder-baseline.test.ts',
			'tests/unit/audio/solo-listener.test.ts',
			'tests/unit/musicality/keys-answer-guide.test.ts',
			'tests/unit/musicality/solo-follow-trial.test.ts',
			'tests/unit/musicality/solo-setups-trial.test.ts'
		]));
	});

	it('are real files, since Vitest ignores an --exclude that matches nothing', () => {
		expect(excluded.filter((file) => !existsSync(file))).toEqual([]);
	});

	it('are each selected on every change, because no impact data will ever name them', () => {
		expect(excluded.filter((file) => !alwaysSelected.includes(file))).toEqual([]);
	});
});
