import { requireAdmin } from '$lib/server/admin-guard';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, setHeaders }) => {
	await requireAdmin(locals);
	setHeaders({ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' });
	const { standards } = await import('$lib/server/standard-prep');
	return { standards };
};
