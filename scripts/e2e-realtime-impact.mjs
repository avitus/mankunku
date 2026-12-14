#!/usr/bin/env node
/**
 * Impact data for the "e2e realtime tests" suite (.circleci/test-suites.yml),
 * computed from the build instead of by running the tests.
 *
 * The suite's tests play whole tunes on the real audio clock: 173 minutes of
 * Chromium time on 2026-12-12. The ordinary e2e analysis runs each test once
 * more to see which app chunks its browser requested. Doing that here would
 * double the suite's cost every time it is selected, and the answer hardly
 * depends on the take: a test loads the chunks of the routes it opens.
 *
 * So each spec file (one test atom) is mapped to:
 *
 * - what the TEST PROCESS reads: the spec and everything it imports, followed
 *   through relative and `$lib` imports (fixtures, and the `src/` modules a
 *   spec imports to work out what a take should contain);
 * - what the BROWSER can load on the routes the spec opens: the entry chunks,
 *   the root layout, the route's own layout and page nodes, and every chunk
 *   those reach through static or dynamic imports. Other routes' nodes are left
 *   out: the entry imports all of them, lazily, and a test that never opens a
 *   route never loads its node. Each chunk stands for every source file its
 *   sourcemap lists, as in tests/e2e/fixtures/circleci-coverage.ts.
 *
 * That is at least what a recording of the requests would hold (it also counts
 * a lazy chunk the take never asked for), so it only ever selects more.
 * A spec that opens a route this file cannot read from its source (a computed
 * `goto`) is mapped to every node. Server-only code, static audio and the
 * toolchain never reach a chunk: the suite's full-test-run-paths name them.
 *
 * Usage, after an `E2E_SOURCEMAPS=1` build:
 *   node scripts/e2e-realtime-impact.mjs <coverage.json> <atom>...
 * An atom is a spec path relative to tests/e2e.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT_OUTPUT = '.svelte-kit/output/client';
const IMMUTABLE = '_app/immutable';
const ROUTES = 'src/routes';
const SPEC_DIR = 'tests/e2e';

/**
 * The relative `.js` files a built chunk imports: statically, dynamically, or
 * as a worker (`new URL('./x.js', import.meta.url)`).
 * @param {string} code
 * @returns {string[]}
 */
export function chunkImports(code) {
	const found = new Set();
	const quoted = '["\'`](\\.{1,2}/[^"\'`]+\\.js)["\'`]';
	for (const pattern of [
		new RegExp(`(?:\\bfrom|\\bimport)\\s*${quoted}`, 'g'),
		new RegExp(`\\bimport\\(\\s*${quoted}`, 'g'),
		new RegExp(`\\bnew URL\\(\\s*${quoted}`, 'g')
	]) {
		for (const match of code.matchAll(pattern)) found.add(match[1]);
	}
	return [...found];
}

/**
 * The module specifiers a TypeScript source imports or re-exports.
 * @param {string} source
 * @returns {string[]}
 */
export function importSpecifiers(source) {
	const found = new Set();
	for (const pattern of [
		/\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
		/\bimport\s*['"]([^'"]+)['"]/g,
		/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
	]) {
		for (const match of source.matchAll(pattern)) found.add(match[1]);
	}
	return [...found];
}

/**
 * The paths a source opens with `goto(...)`. `computed` is true when any
 * target is not a plain string literal, so its route cannot be read here.
 * @param {string} source
 * @returns {{ paths: string[]; computed: boolean }}
 */
export function gotoTargets(source) {
	const paths = new Set();
	let computed = false;
	// Comments mention goto() too ("Call BEFORE page.goto()"); they open nothing.
	// A block comment opens at a line start or after white space: the `/*` in
	// a route glob ('**/samples/*.ogg') sits inside a string, and read as a
	// comment it would swallow every goto() down to the next `*/`.
	const code = source.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
	for (const match of code.matchAll(/\.goto\(\s*([^)]*)/g)) {
		const literal = match[1].match(/^(['"])(\/[^'"]*)\1\s*(?:,|$)/);
		if (literal) paths.add(literal[2].replace(/[?#].*$/, '') || '/');
		else computed = true;
	}
	return { paths: [...paths], computed };
}

/**
 * The route directory (under src/routes, '' for the root) that serves a path,
 * or null when no page does. `routeDirs` are the directories holding a page.
 * A `[param]` segment matches any one segment; a literal segment wins.
 * @param {string} urlPath
 * @param {string[]} routeDirs
 * @returns {string | null}
 */
export function routeDirFor(urlPath, routeDirs) {
	const wanted = urlPath.split('/').filter(Boolean);
	let best = null;
	let bestLiterals = -1;
	for (const dir of routeDirs) {
		// Route groups such as (app) take no part in the URL.
		const segments = dir.split('/').filter((segment) => segment && !/^\(.*\)$/.test(segment));
		if (segments.length !== wanted.length) continue;
		let literals = 0;
		const matches = segments.every((segment, index) => {
			if (/^\[[^\].]+\]$/.test(segment)) return true;
			if (segment !== wanted[index]) return false;
			literals++;
			return true;
		});
		if (matches && literals > bestLiterals) {
			best = dir;
			bestLiterals = literals;
		}
	}
	return best;
}

/**
 * The route files whose nodes a page under `routeDir` loads: every layout from
 * the root down, the root error page, and the page itself.
 * @param {string | null} routeDir null: no page serves the path, so only the root shell loads.
 * @returns {string[]}
 */
export function routeFilesFor(routeDir) {
	const files = [`${ROUTES}/+error.svelte`];
	const layouts = ['+layout.svelte', '+layout.ts', '+layout.js'];
	const dirs = [''];
	if (routeDir) {
		const segments = routeDir.split('/');
		for (let depth = 1; depth <= segments.length; depth++) dirs.push(segments.slice(0, depth).join('/'));
	}
	for (const dir of dirs) {
		for (const name of layouts) files.push(path.posix.join(ROUTES, dir, name));
	}
	if (routeDir !== null) {
		for (const name of ['+page.svelte', '+page.ts', '+page.js']) files.push(path.posix.join(ROUTES, routeDir, name));
	}
	return files;
}

/**
 * Every directory under src/routes that holds a page, relative to it.
 * @param {string} [root]
 * @param {string} [relativeDir]
 * @returns {string[]}
 */
function pageDirs(root = ROUTES, relativeDir = '') {
	/** @type {string[]} */
	const found = [];
	for (const entry of readdirSync(path.join(root, relativeDir), { withFileTypes: true })) {
		if (entry.isDirectory()) found.push(...pageDirs(root, path.posix.join(relativeDir, entry.name)));
		else if (entry.name === '+page.svelte') found.push(relativeDir);
	}
	return found;
}

/**
 * A repository file an import names, or null (a package, a builtin, a missing file).
 * @param {string} fromFile
 * @param {string} specifier
 * @returns {string | null}
 */
function resolveImport(fromFile, specifier) {
	let base;
	if (specifier.startsWith('.')) base = path.posix.join(path.posix.dirname(fromFile), specifier);
	else if (specifier.startsWith('$lib/')) base = path.posix.join('src/lib', specifier.slice('$lib/'.length));
	else return null;
	base = base.replace(/\?.*$/, '');
	for (const candidate of [base, `${base}.ts`, `${base}.js`, `${base}.svelte.ts`, `${base}/index.ts`]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

/**
 * A file and everything it imports from the repository, transitively.
 * @param {string} entry
 * @returns {Set<string>}
 */
export function importClosure(entry) {
	const seen = new Set();
	const queue = [entry];
	while (queue.length) {
		const file = /** @type {string} */ (queue.pop());
		if (seen.has(file)) continue;
		seen.add(file);
		if (!/\.(ts|js|mjs|svelte)$/.test(file)) continue;
		for (const specifier of importSpecifiers(readFileSync(file, 'utf8'))) {
			const resolved = resolveImport(file, specifier);
			if (resolved && !seen.has(resolved)) queue.push(resolved);
		}
	}
	return seen;
}

/** The built client: each chunk's imports and repository sources, read once. */
function readBuild() {
	const immutable = path.join(CLIENT_OUTPUT, IMMUTABLE);
	if (!existsSync(immutable)) {
		throw new Error(`No client build at ${immutable}; run the build with E2E_SOURCEMAPS=1 first.`);
	}
	/** @type {Map<string, { imports: string[]; sources: string[] }>} */
	const chunks = new Map();
	let mapped = 0;
	/** @param {string} dir */
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const file = path.posix.join(dir, entry.name);
			if (entry.isDirectory()) walk(file);
			else if (entry.name.endsWith('.js')) {
				const imports = chunkImports(readFileSync(file, 'utf8'))
					.map((specifier) => path.posix.join(path.posix.dirname(file), specifier));
				/** @type {string[]} */
				let sources = [];
				if (existsSync(`${file}.map`)) {
					mapped++;
					const map = JSON.parse(readFileSync(`${file}.map`, 'utf8'));
					sources = /** @type {string[]} */ (map.sources)
						.map((source) => path.posix.normalize(path.posix.join(path.posix.dirname(file), source)))
						// The maps' relative sources resolve from Vite's output directory.
						.filter((source) => !source.startsWith('..') && !source.startsWith('.svelte-kit') &&
							!source.includes('node_modules') && existsSync(source));
				}
				chunks.set(file, { imports, sources });
			}
		}
	};
	walk(immutable);
	// Without maps every spec would map to its own imports alone and the
	// suite would never be selected by an app change again.
	if (mapped === 0) throw new Error('The client build has no sourcemaps; build with E2E_SOURCEMAPS=1.');
	return chunks;
}

/**
 * The repository sources behind every chunk a page built from `routeFiles` can
 * load. `routeFiles` null means any route: every node counts.
 * @param {Map<string, { imports: string[]; sources: string[] }>} chunks
 * @param {string[] | null} routeFiles
 * @returns {Set<string>}
 */
export function browserSources(chunks, routeFiles) {
	/** True for a route node chunk: SvelteKit emits one per layout and page. */
	const isNode = (/** @type {string} */ file) => file.includes(`${IMMUTABLE}/nodes/`);
	const queue = [];
	for (const [file, chunk] of chunks) {
		if (file.includes(`${IMMUTABLE}/entry/`)) queue.push(file);
		else if (isNode(file) && (routeFiles === null || chunk.sources.some((source) => routeFiles.includes(source)))) {
			queue.push(file);
		}
	}
	const roots = new Set(queue);
	const seen = new Set();
	const sources = new Set();
	while (queue.length) {
		const file = /** @type {string} */ (queue.pop());
		if (seen.has(file)) continue;
		seen.add(file);
		const chunk = chunks.get(file);
		if (!chunk) continue;
		for (const source of chunk.sources) sources.add(source);
		for (const imported of chunk.imports) {
			// Another route's node is reached only by opening that route.
			if (isNode(imported) && !roots.has(imported)) continue;
			queue.push(imported);
		}
	}
	return sources;
}

/**
 * Every repository file one spec depends on.
 * @param {string} atom spec path relative to tests/e2e
 * @param {Map<string, { imports: string[]; sources: string[] }>} chunks
 * @param {string[]} routeDirs
 * @returns {string[]}
 */
export function specImpact(atom, chunks, routeDirs) {
	const spec = path.posix.join(SPEC_DIR, atom);
	if (!existsSync(spec)) throw new Error(`No such spec: ${spec}`);
	const files = importClosure(spec);
	/** @type {string[] | null} */
	let routeFiles = [];
	for (const file of files) {
		if (!file.startsWith('tests/')) continue;
		const { paths, computed } = gotoTargets(readFileSync(file, 'utf8'));
		if (computed) {
			routeFiles = null;
			break;
		}
		for (const urlPath of paths) routeFiles.push(...routeFilesFor(routeDirFor(urlPath, routeDirs)));
	}
	// A spec that opens nothing still boots the shell wherever it lands.
	if (routeFiles && routeFiles.length === 0) routeFiles = routeFilesFor(null);
	for (const source of browserSources(chunks, routeFiles)) files.add(source);
	return [...files].sort();
}

/**
 * CircleCI's coverage JSON: source file → { "<atom>!!<test>|run": true }.
 * @param {string[]} atoms
 * @returns {Record<string, Record<string, true>>}
 */
export function coverageFor(atoms) {
	const chunks = readBuild();
	const routeDirs = pageDirs();
	/** @type {Record<string, Record<string, true>>} */
	const output = {};
	for (const atom of atoms) {
		for (const file of specImpact(atom, chunks, routeDirs)) {
			(output[file] ??= {})[`${atom}!!route chunks|run`] = true;
		}
	}
	return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [outputFile, ...atoms] = process.argv.slice(2);
	if (!outputFile) {
		console.error('Usage: node scripts/e2e-realtime-impact.mjs <coverage.json> <atom>...');
		process.exit(1);
	}
	const output = coverageFor(atoms);
	mkdirSync(path.dirname(path.resolve(outputFile)), { recursive: true });
	writeFileSync(outputFile, JSON.stringify(output));
	console.log(`Mapped ${atoms.length} real-time spec(s) to ${Object.keys(output).length} source files.`);
}
