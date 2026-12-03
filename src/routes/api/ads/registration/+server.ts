import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { SIGN_IN_COOKIE } from '$lib/ads/conversion';
import { verifiedRegistration } from '$lib/server/ad-conversion';

export const GET: RequestHandler = async ({ cookies, locals }) => {
	const { user } = await locals.safeGetSession();
	const id = user ? verifiedRegistration(cookies.get(SIGN_IN_COOKIE), user.id) : null;
	return json(id, { headers: { 'Cache-Control': 'private, no-store' } });
};
