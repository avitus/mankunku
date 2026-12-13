/**
 * What one docs-chat stream event does to the assistant message on screen,
 * which is also what the next request sends back as history.
 */
import { describe, it, expect } from 'vitest';
import { applyChatEvent } from '$lib/docs/chat-events';

describe('applyChatEvent', () => {
	it('appends streamed text', () => {
		expect(applyChatEvent('Start with', { type: 'delta', text: ' the ii-V' })).toBe('Start with the ii-V');
	});

	it('adds an error under the text already streamed', () => {
		expect(applyChatEvent('Start with', { type: 'error', message: 'The answer was cut off.' })).toBe(
			'Start with\n\n_Error: The answer was cut off._'
		);
		expect(applyChatEvent('', { type: 'error', message: 'Overloaded.' })).toBe('_Error: Overloaded._');
	});

	// CodeRabbit on PR #325: text streamed before a safety decline stayed on
	// screen and went back to the model as the assistant's own words.
	it('drops the text streamed before a decline, leaving only the notice', () => {
		expect(applyChatEvent('Here is how', { type: 'error', message: 'Declined.', retract: true })).toBe(
			'_Error: Declined._'
		);
	});

	it.each([{ type: 'done' }, { type: 'delta' }, { type: 'delta', text: 7 }, null, 'delta'])(
		'leaves the message alone for %j',
		(event) => {
			expect(applyChatEvent('kept', event)).toBe('kept');
		}
	);
});
