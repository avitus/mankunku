import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	browserSources,
	chunkImports,
	gotoTargets,
	importClosure,
	importSpecifiers,
	routeDirFor,
	routeFilesFor
} from '../../../scripts/e2e-realtime-impact.mjs';

/**
 * scripts/e2e-realtime-impact.mjs is the `analysis` command of the
 * "e2e realtime tests" suite: it decides which real-time specs a change
 * selects on a branch. A rule here that reads too little makes a push skip a
 * take it should have played.
 */
describe('reading a built chunk', () => {
	it('finds static, dynamic and worker imports, in any quote', () => {
		const code = 'import{a}from"../chunks/a.js";import"./b.js";const c=()=>import(`../chunks/c.js`);' +
			"const d=()=>import('./d.js');new Worker(new URL(\"../workers/w.js\",import.meta.url))";
		expect(chunkImports(code).sort()).toEqual(['../chunks/a.js', '../chunks/c.js', '../workers/w.js', './b.js', './d.js']);
	});

	it('does not follow the preload list, which names every lazy route\'s chunks', () => {
		const code = 'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["../nodes/9.js","../chunks/only-nine.js"])))=>i.map(i=>d[i]);';
		expect(chunkImports(code)).toEqual([]);
	});
});

describe('reading a test source', () => {
	it('finds imports, re-exports, side-effect and dynamic imports', () => {
		const source = "import { a } from './a';\nimport type { B } from '../b';\nexport { c } from \"$lib/c\";\nimport './d';\nconst e = await import('./e');";
		expect(importSpecifiers(source).sort()).toEqual(['$lib/c', '../b', './a', './d', './e']);
	});

	it('reads the route a goto opens, without its query or fragment', () => {
		const source = "await page.goto('/musicality?view=studio');\nawait page.goto('/musicality#guide', { waitUntil: 'commit' });\nawait page.goto(\"/\");";
		expect(gotoTargets(source)).toEqual({ paths: ['/musicality', '/'], computed: false });
	});

	it('ignores a goto that only a comment mentions (fixtures say "Call BEFORE page.goto()")', () => {
		expect(gotoTargets("/** Call BEFORE page.goto() */\n// then page.goto(url)\nawait page.goto('/settings');"))
			.toEqual({ paths: ['/settings'], computed: false });
	});

	it('reports a goto whose target is worked out at run time', () => {
		expect(gotoTargets('await page.goto(`/tunes/${id}`);').computed).toBe(true);
		expect(gotoTargets('await page.goto(url);').computed).toBe(true);
	});

	it('keeps a goto() that sits between a route glob and a later comment', () => {
		const source = "await page.route('**/samples/tenor-sax/*.ogg', stub);\nawait page.goto('/musicality');\n/** After. */\nawait page.goto('/settings');";
		expect(gotoTargets(source)).toEqual({ paths: ['/musicality', '/settings'], computed: false });
	});

	it('follows a real spec into its fixtures and the app modules it imports', () => {
		const closure = importClosure('tests/e2e/musicality-keys-answer.spec.ts');
		expect(closure.has('tests/e2e/fixtures/realtime-audio.ts')).toBe(true);
		expect(closure.has('tests/e2e/fixtures/musicality-listening.ts')).toBe(true);
		expect(closure.has('src/lib/musicality/listening-cues.ts')).toBe(true);
	});
});

describe('matching a path to its route', () => {
	const dirs = ['', 'musicality', 'tunes', 'tunes/[id]', 'tunes/[id]/practice', 'tunes/editor', 'docs/[...slug]'];

	it('finds the root, a plain route and a parameter route', () => {
		expect(routeDirFor('/', dirs)).toBe('');
		expect(routeDirFor('/musicality', dirs)).toBe('musicality');
		expect(routeDirFor('/tunes/e2e-meter', dirs)).toBe('tunes/[id]');
		expect(routeDirFor('/tunes/e2e-meter/practice', dirs)).toBe('tunes/[id]/practice');
	});

	it('prefers a literal segment to a parameter', () => {
		expect(routeDirFor('/tunes/editor', dirs)).toBe('tunes/editor');
	});

	it('finds nothing for a path no page serves', () => {
		expect(routeDirFor('/__native-clock-probe', dirs)).toBeNull();
	});

	it('lists every layout down to the page, and only the shell when there is no page', () => {
		expect(routeFilesFor('tunes/[id]')).toEqual(expect.arrayContaining([
			'src/routes/+error.svelte', 'src/routes/+layout.svelte', 'src/routes/+layout.ts',
			'src/routes/tunes/+layout.svelte', 'src/routes/tunes/[id]/+layout.ts', 'src/routes/tunes/[id]/+page.svelte'
		]));
		expect(routeFilesFor(null).some((file) => file.includes('+page'))).toBe(false);
		expect(routeFilesFor(null)).toContain('src/routes/+layout.svelte');
	});
});

describe('the sources a route can load', () => {
	const immutable = '.svelte-kit/output/client/_app/immutable';
	// The entry lazily imports every route's node, as SvelteKit's does.
	const chunks = new Map([
		[`${immutable}/entry/app.js`, { imports: [`${immutable}/chunks/kit.js`, `${immutable}/nodes/0.js`, `${immutable}/nodes/5.js`, `${immutable}/nodes/9.js`], sources: ['src/hooks.client.ts'] }],
		[`${immutable}/chunks/kit.js`, { imports: [], sources: [] }],
		[`${immutable}/nodes/0.js`, { imports: [`${immutable}/chunks/shell.js`], sources: ['src/routes/+layout.svelte'] }],
		[`${immutable}/chunks/shell.js`, { imports: [], sources: ['src/lib/state/settings.svelte.ts'] }],
		[`${immutable}/nodes/5.js`, { imports: [`${immutable}/chunks/band.js`], sources: ['src/routes/musicality/+page.svelte'] }],
		[`${immutable}/chunks/band.js`, { imports: [`${immutable}/chunks/lazy-sax.js`], sources: ['src/lib/audio/backing-generation.ts'] }],
		[`${immutable}/chunks/lazy-sax.js`, { imports: [], sources: ['src/lib/audio/sax-voice.ts'] }],
		[`${immutable}/nodes/9.js`, { imports: [`${immutable}/chunks/scoring.js`], sources: ['src/routes/ear-training/+page.svelte'] }],
		[`${immutable}/chunks/scoring.js`, { imports: [], sources: ['src/lib/audio/note-segmenter.ts'] }]
	]);

	it('holds the shell, the route\'s page and everything the page reaches', () => {
		expect([...browserSources(chunks, routeFilesFor('musicality'))].sort()).toEqual([
			'src/hooks.client.ts',
			'src/lib/audio/backing-generation.ts',
			'src/lib/audio/sax-voice.ts',
			'src/lib/state/settings.svelte.ts',
			'src/routes/+layout.svelte',
			'src/routes/musicality/+page.svelte'
		]);
	});

	it('leaves out what only another route loads: a segmenter fix must not select the Musicality takes', () => {
		const sources = browserSources(chunks, routeFilesFor('musicality'));
		expect(sources.has('src/lib/audio/note-segmenter.ts')).toBe(false);
		expect(sources.has('src/routes/ear-training/+page.svelte')).toBe(false);
	});

	it('counts every route when the spec\'s route cannot be read', () => {
		expect(browserSources(chunks, null).has('src/lib/audio/note-segmenter.ts')).toBe(true);
	});
});

describe('the "e2e realtime tests" suite', () => {
	const suites = readFileSync('.circleci/test-suites.yml', 'utf8').split(/^---$/m);
	/** The suite document with this name, or '' when there is none. */
	const named = (name: string): string => suites.find((suite) => new RegExp(`^name: ${name}$`, 'm').test(suite)) ?? '';
	const realtime = named('e2e realtime tests');
	const e2e = named('e2e tests');
	/** A top-level field of a suite document, or '' when it is absent. */
	const field = (suite: string, key: string): string => suite.match(new RegExp(`^${key}: (.*)$`, 'm'))?.[1] ?? '';
	const atoms = execSync(field(realtime, 'discover'), { encoding: 'utf8' }).trim().split('\n');

	it('discovers the spec files that call requireRealtimeAudio, and no other', () => {
		expect(atoms.length).toBeGreaterThan(50);
		for (const atom of atoms) {
			expect(readFileSync(`tests/e2e/${atom}`, 'utf8'), atom).toContain('requireRealtimeAudio(');
		}
		expect(atoms).toContain('musicality-keys-answer.spec.ts');
		expect(atoms).not.toContain('smoke.spec.ts');
	});

	it('misses no spec that reaches the guard through a fixture, since discovery reads spec files alone', () => {
		// 2026-12-14: musicality-listening-native-rhythm.spec.ts called only
		// playToBar, which calls the guard. "e2e tests" skipped its three takes
		// and this suite never listed the file, so they ran in no CI job.
		const fixtures = readdirSync('tests/e2e/fixtures').filter((file) => file.endsWith('.ts'));
		const guarded = fixtures.flatMap((file) =>
			[...readFileSync(`tests/e2e/fixtures/${file}`, 'utf8').matchAll(/^export (?:async )?function (\w+)\([\s\S]*?^}/gm)]
				.filter((match) => match[1] !== 'requireRealtimeAudio' && match[0].includes('requireRealtimeAudio('))
				.map((match) => match[1]));
		expect(guarded).toContain('playToBar');
		const specs = readdirSync('tests/e2e', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.spec.ts'));
		expect(specs.length).toBeGreaterThan(atoms.length);
		const missed = specs.filter((spec) => !atoms.includes(spec) &&
			guarded.some((name) => new RegExp(`\\b${name}\\(`).test(readFileSync(`tests/e2e/${spec}`, 'utf8'))));
		expect(missed).toEqual([]);
	});

	it('is the only place those tests run in CI: "e2e tests" skips them when it runs and when it analyses', () => {
		expect(field(e2e, 'run')).toMatch(/^E2E_REALTIME=skip /);
		expect(field(e2e, 'analysis')).toMatch(/^E2E_REALTIME=skip /);
		expect(field(realtime, 'run')).not.toContain('E2E_REALTIME=skip');
		expect(readFileSync('tests/e2e/fixtures/realtime-audio.ts', 'utf8'))
			.toContain("test.skip(process.env.E2E_REALTIME === 'skip'");
	});

	it('keeps its own impact data, so neither suite overwrites the other\'s', () => {
		expect(field(realtime, '  impact-key')).toBe('e2e-realtime-tests');
		expect(field(e2e, '  impact-key')).toBe('e2e-tests');
	});

	it('names full-run paths that exist, since a misspelt one never matches', () => {
		const paths = [...realtime.matchAll(/^    - (\S+)$/gm)].map((match) => match[1]);
		expect(paths).toEqual(expect.arrayContaining(['package-lock.json', 'static/samples/**', 'static/musicality/**']));
		expect(paths.filter((entry) => !existsSync(entry.replace(/\/\*\*$/, '')))).toEqual([]);
	});

	it('opens only routes this file can read, so no spec falls back to every route', () => {
		const computed = atoms.filter((atom) =>
			[...importClosure(`tests/e2e/${atom}`)]
				.filter((file) => file.startsWith('tests/'))
				.some((file) => gotoTargets(readFileSync(file, 'utf8')).computed));
		expect(computed).toEqual([]);
	});
});
