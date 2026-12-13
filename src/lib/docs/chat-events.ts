/**
 * The docs chat's stream events, as `/api/chat` sends them and the chat panel
 * applies them. Pure, so the rule for what stays on screen (and so goes back
 * to the model as history) is testable without the component.
 */

/** One server-sent event of a chat reply. */
export type ChatStreamEvent =
	| { type: 'delta'; text: string }
	| { type: 'done' }
	/**
	 * The reply ended badly. `retract` marks a safety decline: what was
	 * streamed before it is to be discarded, not shown and not sent back.
	 */
	| { type: 'error'; message: string; retract?: true };

/**
 * The assistant message after one stream event. Text accumulates; an error is
 * added under whatever was streamed, unless the event retracts it, in which
 * case only the notice remains. Anything else leaves the message as it was.
 */
export function applyChatEvent(content: string, event: unknown): string {
	if (typeof event !== 'object' || event === null) return content;
	const { type, text, message, retract } = event as Record<string, unknown>;
	if (type === 'delta' && typeof text === 'string') return content + text;
	if (type === 'error') {
		const notice = `_Error: ${message}_`;
		return retract === true || content === '' ? notice : `${content}\n\n${notice}`;
	}
	return content;
}
