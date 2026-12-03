import { OPENAI_ADS_CONVERSIONS_API_KEY } from '$app/env/private';
import { OPENAI_PIXEL_ID, SIGN_IN_EVENT } from '$lib/ads/conversion';
import { createAdminClient } from '$lib/supabase/admin';
import type { Database } from '$lib/supabase/types';

type Conversion = Database['public']['Tables']['registration_conversion_outbox']['Row'];
const week = 7 * 24 * 60 * 60 * 1000;
let draining: Promise<void> | undefined;

async function submit(event: Conversion, key: string): Promise<boolean> {
	const response = await fetch('https://bzr.openai.com/v1/events?pid=' + OPENAI_PIXEL_ID, {
		method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
		headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
		body: JSON.stringify({ validate_only: false, events: [{
			id: event.id, type: SIGN_IN_EVENT, timestamp_ms: Date.parse(event.occurred_at),
			source_url: event.source_url, action_source: 'web', oppref: event.oppref ?? undefined,
			data: { type: 'customer_action' }
		}] })
	});
	if (!response.ok) console.warn('[ads] Registration delivery rejected', response.status);
	return response.ok;
}

async function deliverDue(key: string): Promise<void> {
	const table = createAdminClient().from('registration_conversion_outbox');
	const { data, error } = await table.select('*').lte('next_attempt_at', new Date().toISOString())
		.order('next_attempt_at').limit(25).abortSignal(AbortSignal.timeout(5000));
	if (error) throw error;
	for (const event of data) {
		const age = Date.now() - Date.parse(event.occurred_at);
		let remove = age >= week;
		if (remove) {
			console.warn('[ads] Registration expired outside the API delivery window');
		} else {
			try { remove = await submit(event, key); }
			catch { console.warn('[ads] Registration delivery unavailable'); }
		}
		// Preserve the original ID and event time until accepted. A crash between
		// acceptance and deletion replays the same deduplicated event.
		const delay = Math.max(60_000, Math.min(age / 2, 3_600_000));
		const change = remove ? table.delete() : table.update({ next_attempt_at: new Date(Date.now() + delay).toISOString() });
		const result = await change.eq('id', event.id).abortSignal(AbortSignal.timeout(5000));
		if (result.error) console.warn('[ads] Registration delivery state unavailable', result.error.code);
	}
}

export function deliverRegistrations(): Promise<void> {
	if (!OPENAI_ADS_CONVERSIONS_API_KEY) return Promise.resolve();
	return draining ??= deliverDue(OPENAI_ADS_CONVERSIONS_API_KEY)
		.catch(() => { console.warn('[ads] Registration queue unavailable'); })
		.finally(() => { draining = undefined; });
}
