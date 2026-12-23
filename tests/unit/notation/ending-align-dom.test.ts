import { expect, it, vi } from 'vitest';
import { clearEndingChords } from '$lib/notation/ending-align-dom';

it('skips the printed second bracket even when the first ending continues on another system', (): void => {
	// Layout should only be consulted for the automatic first bracket.
	type Group = {
		querySelector(selector: string): { textContent: string } | null;
		closest: () => null;
		getScreenCTM(): null;
	};
	const group = (textContent?: string): Group => ({
		querySelector: (selector: string): { textContent: string } | null => selector === 'text' && textContent ? { textContent } : null,
		closest: vi.fn((): null => null),
		getScreenCTM: (): null => null
	});
	const first = group('1');
	const continuation = group();
	const second = group('2');
	const container = { querySelectorAll: (): Group[] => [first, continuation, second] } as unknown as ParentNode;
	const section = { label: '', bars: 1, notes: [], harmony: [] };
	clearEndingChords(container, [
		{ ...section, ending: 1 },
		{ ...section, ending: 2, printedEndingBracket: { width: 8, height: 5 } }
	]);
	expect(first.closest).toHaveBeenCalled();
	expect(continuation.closest).not.toHaveBeenCalled();
	expect(second.closest).not.toHaveBeenCalled();
});
