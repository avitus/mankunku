import { version } from '$app/env';
import specification from '/documentation/musicality/spec.md?raw';
import { buildMusicalityRequirements } from '$lib/musicality/manifest';

/** Bundle the spec with this release; production does not ship the documentation directory. */
export function load({ url }: { url: URL }) {
	return { detailedStudio: url.searchParams.get('view') === 'studio', specification, requirements: buildMusicalityRequirements(specification), buildVersion: version };
}
