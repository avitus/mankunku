import type { DriveStep } from 'driver.js';

/**
 * Licks tour — assumes the user is on /licks. Covers what your book
 * holds (the user's own + adopted licks), adding licks, and how the practice
 * sections relate to Lick Practice.
 */
export const licksTour: DriveStep[] = [
	{
		popover: {
			title: 'My Licks',
			description:
				"This is your personal collection — the licks you've recorded, written in the editor, or stolen from the community. It's where you manage the lines you're learning for Lick Practice. (The app's built-in ear-training licks live inside Ear Training, not here.)",
			align: 'center'
		}
	},
	{
		element: '[data-tour="add-lick"]',
		popover: {
			title: 'Add a lick',
			description:
				'Record a line from your instrument or write it note by note in the editor. New licks land here, ready to tag for practice.',
			side: 'bottom',
			align: 'end'
		}
	},
	{
		popover: {
			title: "Practice set",
			description:
				"On a lick’s card or detail page, choose Add to practice set. To take it out, open More actions and choose Remove from practice set. Each card shows the current practice tempo.",
			align: 'center'
		}
	},
	{
		popover: {
			title: "Needs setup & community",
			description:
				"Open a lick under Needs setup to assign a progression. Open Browse Community, then choose Add to My Licks.",
			align: 'center'
		}
	}
];
