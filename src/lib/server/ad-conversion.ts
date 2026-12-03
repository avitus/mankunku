import { redirect, type Cookies } from '@sveltejs/kit';
import { OPENAI_ADS_CONVERSIONS_API_KEY } from '$app/env/private';
import { OPENAI_PIXEL_ID, SIGN_IN_EVENT, SIGN_IN_COOKIE } from '$lib/ads/conversion';

const CLICK_COOKIE = 'mankunku-ad-click';

/** Preserve the landing-page click through password entry or email confirmation. */
export function rememberAdClick(cookies: Cookies, url: URL): void {
	const click = url.searchParams.get('oppref');
	if (click && encodeURIComponent(click).length <= 2048) {
		cookies.set(CLICK_COOKIE, click, {
			path: '/auth', httpOnly: true, sameSite: 'lax', secure: url.protocol === 'https:'
		});
	}
}

async function sendConversion(id: string, origin: string, oppref?: string): Promise<void> {
	if (!OPENAI_ADS_CONVERSIONS_API_KEY) return;

	const body = JSON.stringify({
		validate_only: false,
		events: [{
			id, type: SIGN_IN_EVENT, timestamp_ms: Date.now(), source_url: origin + '/',
			action_source: 'web', oppref, data: { type: 'customer_action' }
		}]
	});
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const response = await fetch('https://bzr.openai.com/v1/events?pid=' + OPENAI_PIXEL_ID, {
				method: 'POST',
				headers: { Authorization: 'Bearer ' + OPENAI_ADS_CONVERSIONS_API_KEY, 'Content-Type': 'application/json' },
				body, signal: AbortSignal.timeout(3000), redirect: 'error'
			});
			if (response.ok) return;
			if (response.status < 500 || attempt === 1) {
				console.warn('[ads] Sign-in conversion rejected', response.status);
				return;
			}
		} catch {
			if (attempt === 1) console.warn('[ads] Sign-in conversion endpoint unavailable');
		}
	}
}

export async function redirectAfterSignIn(supabase: App.Locals['supabase'], cookies: Cookies, url: URL): Promise<never> {
	let claimed = false;
	try {
		const { data, error } = await supabase.rpc('claim_registration_conversion').abortSignal(AbortSignal.timeout(1500));
		claimed = data === true && !error;
		if (error) console.warn('[ads] Registration claim unavailable', error.code);
	} catch {
		console.warn('[ads] Registration claim unavailable');
	}
	const click = cookies.get(CLICK_COOKIE);
	if (click) cookies.delete(CLICK_COOKIE, { path: '/auth' });
	if (!claimed) {
		if (cookies.get(SIGN_IN_COOKIE)) cookies.delete(SIGN_IN_COOKIE, { path: '/' });
		redirect(303, '/');
	}

	const id = crypto.randomUUID();
	cookies.set(SIGN_IN_COOKIE, id, {
		path: '/', httpOnly: false, secure: url.protocol === 'https:', sameSite: 'lax', maxAge: 300
	});
	// The Node server continues this bounded request after redirecting the musician.
	void sendConversion(id, url.origin, click ?? cookies.get('__oppref'));
	if (click) {
		redirect(303, '/?' + new URLSearchParams({ oppref: click }));
	}
	redirect(303, '/');
}
