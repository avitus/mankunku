import { constants, cpSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Serve a single completed Kit build for this preview's lifetime (MANKUNKU-24). */
export function snapshotPreviewOutput(outDir: string): string {
	const output = join(outDir, 'output');
	// Kit writes the server manifest at the end of a build. Its file identity
	// changes on a rebuild even when CIRCLE_SHA1 pins the same version string.
	const manifest = join(output, 'server', 'manifest.js');
	const before = statSync(manifest, { bigint: true, throwIfNoEntry: false });
	if (!before) throw new Error('Preview needs a completed build. Run npm run build first.');
	const snapshot = mkdtempSync(join(outDir, 'preview-'));
	const cleanup = () => rmSync(snapshot, { recursive: true, force: true });
	try {
		cpSync(output, join(snapshot, 'output'), { recursive: true, mode: constants.COPYFILE_FICLONE });
		const after = statSync(manifest, { bigint: true });
		if (before.ino !== after.ino || before.ctimeNs !== after.ctimeNs) {
			throw new Error('The build changed while starting preview. Start preview again after the build finishes.');
		}
	} catch (error) {
		cleanup();
		throw error;
	}
	process.once('exit', cleanup);
	// The Vite CLI handles SIGTERM itself. Node's default Ctrl-C bypasses
	// exit listeners, so let an interrupted CLI preview clean up as well.
	if (process.argv[2] === 'preview' && process.listenerCount('SIGINT') === 0) {
		process.once('SIGINT', () => process.exit(130));
	}
	return snapshot;
}
