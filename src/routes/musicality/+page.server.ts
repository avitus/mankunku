import { version } from '$app/env';
import specification from '/documentation/musicality/spec.md?raw';
import { buildMusicalityRequirements } from '$lib/musicality/manifest';
import { validateAdoptedTune } from '$lib/tunes/adopted-tune-validator';
import type { Tune } from '$lib/types/tune';
import type { PageServerLoad } from './$types';

// A loopback preview can supply one score at runtime without shipping it in
// the catalog, accepting uploads, or writing to the signed-in user's book.
/**
 * The tune held as JSON in the `MUSICALITY_PREVIEW_TUNE` environment variable,
 * returned only when the request's host is a loopback name and the tune passes
 * `validateAdoptedTune`. Undefined otherwise, malformed JSON included.
 * The host name is the request's `Host` header unless `ORIGIN` is set, so
 * this is no access control: set the variable only on a server that this
 * machine alone can reach. Production's `ecosystem.config.cjs` pins `ORIGIN`.
 */
function localPreview(url: URL): Tune | undefined {
	const raw = process.env.MUSICALITY_PREVIEW_TUNE;
	if (!raw || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return;
	try {
		const tune = JSON.parse(raw) as Tune;
		if (validateAdoptedTune(tune).valid) return tune;
	} catch {
		// A malformed local override must leave the ordinary desk usable.
	}
}

/** Bundle the spec with this release; production does not ship the documentation directory. */
export const load = (({ url, setHeaders }) => {
	const preview = localPreview(url);
	if (preview) setHeaders({ 'cache-control': 'private, no-store' });
	return {
		previewOption: preview && { id: preview.id, title: preview.title },
		previewTune: preview?.id === url.searchParams.get('tune') ? preview : undefined,
		detailedStudio: url.searchParams.get('view') === 'studio',
		specification, requirements: buildMusicalityRequirements(specification), buildVersion: version
	};
}) satisfies PageServerLoad;
