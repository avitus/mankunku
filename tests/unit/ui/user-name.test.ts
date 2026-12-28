import { describe, expect, it } from 'vitest';
import { accountLabel } from '../../../src/lib/ui/user-name';

describe('accountLabel', () => {
	it('shows the full display name', () => {
		expect(accountLabel('Andy Vitus', 'avitus@gmail.com')).toBe('Andy Vitus');
	});

	it('falls back to the email local part, then "Account"', () => {
		expect(accountLabel('', 'avitus@gmail.com')).toBe('avitus');
		expect(accountLabel(null, '@example.com')).toBe('Account');
		expect(accountLabel(null, null)).toBe('Account');
	});
});
