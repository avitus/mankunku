import Anthropic from '@anthropic-ai/sdk';
import * as env from '$app/env/private';

/**
 * Server-only singleton for the Anthropic SDK.
 *
 * `ANTHROPIC_API_KEY` is read from the runtime environment so the value isn't
 * baked into the build. The lazy getter lets the build succeed even when no
 * key is configured — the chat endpoint surfaces the missing-key state to
 * the client with a friendly message.
 */

let client: Anthropic | null = null;
let attempted = false;

export function getAnthropicClient(): Anthropic | null {
	if (!attempted) {
		attempted = true;
		const key = env.ANTHROPIC_API_KEY;
		if (key && key.trim() && !key.startsWith('sk-ant-your')) {
			client = new Anthropic({ apiKey: key });
		} else {
			console.warn('[anthropic] ANTHROPIC_API_KEY not set — /api/chat will return 503');
		}
	}
	return client;
}

export function isAnthropicConfigured(): boolean {
	return getAnthropicClient() !== null;
}

/**
 * Model for the docs chat and the PDF reader's baseline passes. It always
 * thinks, and thinking counts toward `max_tokens` although its text is never
 * returned: size every cap for both, and set `effort` explicitly.
 */
export const ANTHROPIC_MODEL = 'claude-opus-5-5';

/**
 * Model for tune PDF extraction. Music transcription is the hardest
 * vision task in the app — staff-position reading drove the melody error
 * rate on Opus 4.8 — so this rides the most capable tier independently of
 * the (cost-sensitive, high-volume) docs chat above.
 */
export const ANTHROPIC_TUNE_MODEL = 'claude-fable-5-2';

/** Cap on thinking plus reply tokens per chat response — keeps costs predictable. */
export const ANTHROPIC_MAX_TOKENS = 4096;

/**
 * Cap on output tokens for the tune PDF extraction. Bar-wise transcription
 * is verbose — ~40 bars × chords + melody tuples can exceed 8k output
 * tokens, and a truncated response means a JSON parse failure — so the
 * ceiling is high; it only bounds a runaway response.
 */
export const ANTHROPIC_TUNE_MAX_TOKENS = 32768;
