import type { Session } from '@supabase/supabase-js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { redirect, type Cookies } from '@sveltejs/kit';
import { OPENAI_ADS_CONVERSIONS_API_KEY } from '$app/env/private';
import { SIGN_IN_COOKIE } from '$lib/ads/conversion';
import type { Database } from '$lib/supabase/types';
import { createAdminClient } from '$lib/supabase/admin';
import { deliverRegistrations } from './registration-delivery';

const CLICK_COOKIE = 'mankunku-ad-click';
const markerLifetime = 300;

/** Preserve the landing-page click through password entry or email confirmation. */
export function rememberAdClick(cookies: Cookies, url: URL): void {
	const click = url.searchParams.get('oppref');
	if (OPENAI_ADS_CONVERSIONS_API_KEY && click && encodeURIComponent(click).length <= 2048) {
		cookies.set(CLICK_COOKIE, click, {
			path: '/auth', httpOnly: true, sameSite: 'lax', secure: url.protocol === 'https:'
		});
	}
}

function signature(key: string, userId: string, marker: string): string {
	return createHmac('sha256', key).update('registration-pixel:' + userId + ':' + marker).digest('base64url');
}

/** Only a fresh marker issued for this authenticated account may load the SDK. */
export function verifiedRegistration(marker: string | undefined, userId: string): string | null {
	const key = OPENAI_ADS_CONVERSIONS_API_KEY;
	if (!key || !marker) return null;
	const match = /^([a-f0-9-]{36})\.(\d{13})\.([\w-]{43})$/.exec(marker);
	if (!match || Number(match[2]) <= Date.now()) return null;
	const expected = signature(key, userId, match[1] + '.' + match[2]);
	return timingSafeEqual(Buffer.from(expected), Buffer.from(match[3])) ? match[1] : null;
}

type Claim = Database['public']['Functions']['record_registration_conversion']['Args'];

async function recordRegistration(claim: Claim, timeout: number): Promise<string | null> {
	const { data, error } = await createAdminClient().rpc('record_registration_conversion', claim)
		.abortSignal(AbortSignal.timeout(timeout));
	if (error) throw error;
	return data;
}

async function retryFirstSession(claim: Claim): Promise<void> {
	// Retry after the redirect using the original session and click. If the
	// first call committed, SQL returns null and its existing event stays queued.
	try {
		if (await recordRegistration(claim, 5000)) await deliverRegistrations();
	} catch { console.warn('[ads] Registration claim retry unavailable'); }
}

export async function redirectAfterSignIn(session: Session | null | undefined, cookies: Cookies, url: URL): Promise<never> {
	const key = OPENAI_ADS_CONVERSIONS_API_KEY;
	const userId = session?.user.id;
	const click = cookies.get(CLICK_COOKIE);
	if (click) cookies.delete(CLICK_COOKIE, { path: '/auth' });
	let id: string | null = null;
	if (key && userId && session) {
		try {
			// This token comes directly from the successful server-side GoTrue exchange.
			const claims = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
			if (typeof claims.session_id !== 'string') throw new Error('Missing auth session ID');
			const claim = {
				p_user_id: userId, p_session_id: claims.session_id, p_source_url: url.origin + '/', p_oppref: click ?? cookies.get('__oppref')
			};
			try {
				id = await recordRegistration(claim, 1500);
			} catch {
				void retryFirstSession(claim);
			}
		} catch { console.warn('[ads] Registration claim unavailable'); }
	}
	if (id && key && userId) {
		const marker = id + '.' + (Date.now() + markerLifetime * 1000);
		cookies.set(SIGN_IN_COOKIE, marker + '.' + signature(key, userId, marker), {
			path: '/', httpOnly: false, secure: url.protocol === 'https:', sameSite: 'lax', maxAge: markerLifetime
		});
		void deliverRegistrations();
		if (click) redirect(303, '/?' + new URLSearchParams({ oppref: click }));
	} else if (cookies.get(SIGN_IN_COOKIE)) {
		cookies.delete(SIGN_IN_COOKIE, { path: '/' });
	}
	redirect(303, '/');
}
