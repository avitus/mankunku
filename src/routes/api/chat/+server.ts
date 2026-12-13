import { error, isHttpError, json, type RequestHandler } from '@sveltejs/kit';
import {
	getAnthropicClient,
	isAnthropicConfigured,
	ANTHROPIC_MODEL,
	ANTHROPIC_MAX_TOKENS
} from '$lib/server/anthropic';
import { getDocContext, getPageContext } from '$lib/docs/context';

interface ChatMessage {
	role: 'user' | 'assistant';
	content: string;
}

interface ChatRequestBody {
	message: string;
	history?: ChatMessage[];
	/** Slug of the doc the user is viewing — used to focus answers. */
	pageSlug?: string;
}

const SYSTEM_PROMPT = `You are the Mankunku docs assistant — a friendly, concise guide for users learning the Mankunku jazz ear-training app.

Mankunku is a SvelteKit PWA that plays a jazz phrase, listens via the user's mic as they play it back on their instrument, and scores pitch and rhythm accuracy in real time. It supports adaptive difficulty across 12 keys and a "Side B" lick-practice mode that rotates user-tagged licks through chord progressions.

Tone:
- Direct and practical. Short answers preferred over essays.
- Speak like a knowledgeable jazz musician (Coltrane references welcome) — not a corporate help bot.
- Cite docs by URL when answering, e.g. "/docs/user-guide#side-a-ear-training" or "/docs/architecture/scoring-algorithm".
- If the user asks something the docs don't cover, say so — don't fabricate.
- For bug reports or troubleshooting, point users to the docs' troubleshooting section if relevant; otherwise suggest they reach out to the maintainers.

Format:
- Use markdown lightly (bold, lists, code spans for identifiers).
- Avoid headings inside replies — single-paragraph answers are great.
- When pointing to a doc, format links as [page title](/docs/...).

Refuse:
- Topics unrelated to Mankunku, jazz practice, ear training, or the app's features.
- Generating long-form code or writing major features (the app already exists — users can read it).
- Anything that would require the user's API keys, credentials, or personal data.`;

// In-memory rate limit. Resets on server restart. Production-grade would use
// Redis/Upstash; this keeps deployment simple and is enough for the docs
// assistant's volume. Maps `keyForRequest` → array of request timestamps.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 10;
const rateLimitBuckets = new Map<string, number[]>();

// Cap carried-over chat history before passing it to Anthropic. Without this,
// every turn balloons the prompt size — eventually hitting context limits and
// turning a cheap interaction into an expensive one.
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_CHARS = 12_000;

// Hard cap on the request body to avoid paying parse/allocation cost for
// pathological clients sending multi-MB `history` arrays. The endpoint trims
// history later, but only after request.json() has materialized it.
const MAX_REQUEST_BYTES = 32_000;

/**
 * Stream the body with a running byte count (the lick-match / tune-parse
 * pattern). The declared content-length check below is only a fast path — a
 * chunked upload carries no header, and `request.json()` would materialize
 * all of it before any cap applied. Throws SvelteKit errors.
 */
async function readBodyBounded(request: Request): Promise<string> {
	const body = request.body;
	if (!body) return '';
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > MAX_REQUEST_BYTES) {
				await reader.cancel();
				throw error(413, 'Request body too large.');
			}
			chunks.push(value);
		}
	} catch (err) {
		if (isHttpError(err)) throw err;
		// adapter-node errors the stream with a SvelteKitError(413) when the
		// declared length exceeds BODY_SIZE_LIMIT — surface that as 413.
		if ((err as { status?: unknown })?.status === 413) throw error(413, 'Request body too large.');
		throw error(400, 'Malformed request body.');
	}
	const buffer = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		buffer.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(buffer);
}

function rateLimitKey(userId: string | null, getClientAddress: () => string): string {
	// Prefer a server-validated user id so the limit can't be bypassed by
	// rotating client-controlled cookie bytes (and so we don't keep token
	// material in the bucket map). Fall back to client IP for anonymous
	// traffic.
	if (userId) return `u:${userId}`;
	try {
		return `ip:${getClientAddress()}`;
	} catch {
		return 'ip:unknown';
	}
}

function isRateLimited(key: string): boolean {
	const now = Date.now();
	const bucket = rateLimitBuckets.get(key) ?? [];
	const recent = bucket.filter((ts) => ts > now - RATE_LIMIT_WINDOW_MS);
	if (recent.length >= RATE_LIMIT_MAX) {
		rateLimitBuckets.set(key, recent);
		return true;
	}
	recent.push(now);
	rateLimitBuckets.set(key, recent);
	return false;
}

/**
 * The docs assistant's chat endpoint. Rate-limited per verified user (else
 * per IP), body capped by `readBodyBounded`, history trimmed to the last
 * `MAX_HISTORY_MESSAGES` / `MAX_HISTORY_CHARS`; answers as an SSE stream of
 * Anthropic text deltas with the doc context cached upstream, and aborts the
 * upstream stream when the client disconnects.
 */
export const POST: RequestHandler = async ({ request, getClientAddress, locals }) => {
	if (!isAnthropicConfigured()) {
		throw error(503, 'AI assistant is not configured. Set ANTHROPIC_API_KEY in the environment.');
	}

	const { user } = await locals.safeGetSession();
	const limitKey = rateLimitKey(user?.id ?? null, getClientAddress);
	if (isRateLimited(limitKey)) {
		throw error(429, 'Too many requests. Take a breath, then try again in a minute.');
	}

	const declaredLength = Number(request.headers.get('content-length') ?? '');
	if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
		throw error(413, 'Request body too large.');
	}

	let body: ChatRequestBody;
	try {
		body = JSON.parse(await readBodyBounded(request)) as ChatRequestBody;
	} catch (err) {
		if (isHttpError(err)) throw err;
		throw error(400, 'Invalid JSON body.');
	}

	if (!body.message || typeof body.message !== 'string') {
		throw error(400, '`message` is required.');
	}
	if (body.message.length > 4000) {
		throw error(400, 'Message too long — keep it under 4000 characters.');
	}

	const history = (body.history ?? [])
		.filter(
			(m): m is ChatMessage =>
				m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
		)
		.slice(-MAX_HISTORY_MESSAGES);

	let totalHistoryChars = 0;
	const trimmedHistory: ChatMessage[] = [];
	for (const msg of [...history].reverse()) {
		totalHistoryChars += msg.content.length;
		if (totalHistoryChars > MAX_HISTORY_CHARS) break;
		trimmedHistory.push(msg);
	}
	trimmedHistory.reverse();

	const [docContext, pageContext] = await Promise.all([
		getDocContext(),
		getPageContext(body.pageSlug)
	]);

	const systemBlocks = [
		{ type: 'text' as const, text: SYSTEM_PROMPT },
		{
			type: 'text' as const,
			text: `<documentation>\n${docContext}\n</documentation>`,
			cache_control: { type: 'ephemeral' as const }
		}
	];

	const messages = [
		...trimmedHistory.map((m) => ({ role: m.role, content: m.content })),
		{
			role: 'user' as const,
			content: pageContext
				? `<page-context>\n${pageContext}\n</page-context>\n\n${body.message}`
				: body.message
		}
	];

	const client = getAnthropicClient();
	if (!client) {
		throw error(503, 'AI assistant is not configured.');
	}

	const encoder = new TextEncoder();
	// Hold the upstream Anthropic stream out here so the ReadableStream's
	// cancel callback can abort it when the client disconnects (closed tab,
	// navigation). Without this we keep consuming tokens long after the user
	// has gone.
	let upstream: ReturnType<typeof client.messages.stream> | null = null;
	let sentText = false;
	let retract = false;
	const stream = new ReadableStream({
		/** Relays the model's text deltas to the client and closes the stream when the reply ends. */
		async start(controller) {
			try {
				upstream = client.messages.stream({
					model: ANTHROPIC_MODEL,
					max_tokens: ANTHROPIC_MAX_TOKENS,
					// The model always thinks; low effort keeps the first words prompt.
					output_config: { effort: 'low' },
					system: systemBlocks,
					messages
				});

				for await (const event of upstream) {
					if (
						event.type === 'content_block_delta' &&
						event.delta.type === 'text_delta'
					) {
						const payload = JSON.stringify({ type: 'delta', text: event.delta.text });
						controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
						sentText = true;
					} else if (event.type === 'message_delta' && event.delta.stop_reason === 'refusal') {
						// A safety decline is an ordinary 200 that can carry no text at
						// all. Text streamed before it is to be discarded, so the reader
						// is told to drop it rather than show it and send it back.
						retract = true;
						throw new Error('The assistant declined to answer that. Try rephrasing your question.');
					} else if (event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens') {
						// Thinking counts toward the cap, so the reply can end before
						// its first word, or part-way through. Neither is a finished
						// answer.
						throw new Error(
							sentText
								? 'The answer was cut off at the length limit. Ask for the rest, or a narrower question.'
								: 'The assistant ran out of room before it could answer. Try a shorter or more specific question.'
						);
					}
				}
				controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
			} catch (err) {
				console.error('[chat] stream error:', err);
				const message =
					err instanceof Error ? err.message : 'Unknown error generating response.';
				const payload = JSON.stringify({ type: 'error', message, ...(retract ? { retract: true } : {}) });
				controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
			} finally {
				controller.close();
			}
		},
		cancel() {
			upstream?.abort();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			'connection': 'keep-alive'
		}
	});
};

export const GET: RequestHandler = async () => {
	return json({
		configured: isAnthropicConfigured(),
		model: isAnthropicConfigured() ? ANTHROPIC_MODEL : null
	});
};
