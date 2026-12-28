/**
 * How the signed-in user is named in the app chrome. The display name the
 * user set in Settings (`user_profiles.display_name`) wins; the email's local
 * part is only the fallback for an account that never set one.
 */

/** The display name, trimmed, or null when unset or blank. */
function cleanDisplayName(displayName: string | null | undefined): string | null {
	const trimmed = displayName?.trim();
	return trimmed ? trimmed : null;
}

/**
 * Label for the nav's account menu: the full display name, else the email's
 * local part, else "Account" so the label never renders blank.
 */
export function accountLabel(
	displayName: string | null | undefined,
	email: string | null | undefined
): string {
	return cleanDisplayName(displayName) ?? (email?.split('@')[0].trim() || 'Account');
}
