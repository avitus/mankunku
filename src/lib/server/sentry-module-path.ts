import { isAbsolute, relative, sep } from 'node:path';

/** Identify a denied JavaScript module within the app's generated code or dependencies. */
export function deniedModulePath(error: unknown, cwd: string): string | undefined {
	if (!(error instanceof Error)) return;
	const { code, syscall, path } = error as NodeJS.ErrnoException;
	if (code !== 'EACCES' || syscall !== 'open' || typeof path !== 'string' || !isAbsolute(path)) return;

	const modulePath = relative(cwd, path).split(sep).join('/');
	// Only report module paths from the app's code trees. Keep arbitrary file
	// reads, private directories and host-specific absolute paths out of Sentry.
	const codeRoot = /^(?:build|node_modules|\.svelte-kit\/(?:preview-[\w-]+\/)?output\/server)\//;
	const match = codeRoot.exec(modulePath);
	if (!match || !/\.(?:js|cjs|mjs)$/.test(modulePath)) return;
	const parts = modulePath.slice(match[0].length).split('/');
	if (parts.every(part => /^@?[\w+-][\w.+-]*$/.test(part))) return modulePath;
}
