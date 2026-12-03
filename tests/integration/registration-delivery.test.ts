import { afterEach, expect, it, vi } from 'vitest';
import { deliverRegistrations } from '../../src/lib/server/registration-delivery';

const state = vi.hoisted(() => ({
	read: vi.fn(), remove: vi.fn(), postpone: vi.fn(), key: 'test-key'
}));
vi.mock('$app/env/private', () => ({ get OPENAI_ADS_CONVERSIONS_API_KEY() { return state.key; } }));
vi.mock('$lib/supabase/admin', () => ({
	createAdminClient: () => ({ from: () => ({
		select: () => ({ lte: () => ({ order: () => ({ limit: () => ({ abortSignal: state.read }) }) }) }),
		delete: () => ({ eq: (_: string, id: string) => ({ abortSignal: () => state.remove(id) }) }),
		update: (update: unknown) => ({ eq: (_: string, id: string) => ({ abortSignal: () => state.postpone(id, update) }) })
	}) })
}));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); state.key = 'test-key'; });

it('retains a failed registration and retries its original ID, timestamp and attribution on the next drain', async () => {
	const event = { id: 'event-id', source_url: 'https://example.com/', oppref: 'click', occurred_at: new Date().toISOString() };
	state.read.mockResolvedValue({ data: [event] });
	state.remove.mockResolvedValue({});
	state.postpone.mockResolvedValue({});
	const post = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response());
	vi.stubGlobal('fetch', post);
	await Promise.all([deliverRegistrations(), deliverRegistrations()]);
	expect(state.remove).not.toHaveBeenCalled();
	expect(state.postpone).toHaveBeenCalledWith(event.id, { next_attempt_at: expect.any(String) });
	await deliverRegistrations();
	expect(post).toHaveBeenCalledTimes(2);
	expect(post.mock.calls[1][1].body).toBe(post.mock.calls[0][1].body);
	expect(JSON.parse(post.mock.calls[1][1].body).events[0]).toMatchObject({
		id: event.id, type: 'registration_completed', timestamp_ms: Date.parse(event.occurred_at),
		source_url: event.source_url, oppref: event.oppref
	});
	expect(state.remove).toHaveBeenCalledWith(event.id);
});

it('leaves queued work in storage while measurement is paused', async () => {
	state.key = '';
	await deliverRegistrations();
	expect(state.read).not.toHaveBeenCalled();
});
