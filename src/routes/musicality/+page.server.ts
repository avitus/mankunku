import { version } from '$app/env';
import specification from '/documentation/musicality/spec.md?raw';
import { buildMusicalityRequirements } from '$lib/musicality/manifest';
import { validateAdoptedTune } from '$lib/tunes/adopted-tune-validator';
import type { Tune } from '$lib/types/tune';
import type { PageServerLoad } from './$types';

// A loopback preview can supply one score at runtime without shipping it in
// the catalog, accepting uploads, or writing to the signed-in user's book.
function localPreview(url: URL): Tune | undefined {
	const raw = process.env.MUSICALITY_PREVIEW_TUNE;
	if (!raw || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.searchParams.has('tune')) return;
	try {
		const tune = JSON.parse(raw) as Tune;
		if (tune?.id === url.searchParams.get('tune') && validateAdoptedTune(tune).valid) return tune;
	} catch {
		// A malformed local override must leave the ordinary desk usable.
	}
}

/** Bundle the spec with this release; production does not ship the documentation directory. */
export const load = (({ url, setHeaders }) => {
	const previewTune = localPreview(url);
	if (previewTune) setHeaders({ 'cache-control': 'private, no-store' });
	return { previewTune, detailedStudio: url.searchParams.get('view') === 'studio', specification, requirements: buildMusicalityRequirements(specification), buildVersion: version };
}) satisfies PageServerLoad;
