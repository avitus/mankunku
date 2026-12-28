import type { DriveStep } from 'driver.js';
import { navTourElement } from '$lib/tour/nav-target';

/**
 * First-run welcome tour — assumes the user is on the home page.
 * Covers the Side A / Side B split, the daily key concept, the books
 * (licks and tunes), and progress, then ends with a CTA to start practicing.
 *
 * Nav steps resolve through `navTourElement` rather than a raw
 * `[data-tour="nav-*"]` selector: the layout renders that attribute in both
 * the desktop bar and the mobile menu, and driver.js's `querySelector` would
 * always take the desktop one — invisible below the `sm` breakpoint. See
 * `nav-target.ts`.
 */
export const welcomeTour: DriveStep[] = [
	{
		popover: {
			title: "Welcome to Mankunku",
			description:
				"Mankunku plays a phrase, listens as you play it back and scores pitch and rhythm.",
			align: 'center'
		}
	},
	{
		element: '[data-tour="side-a"]',
		popover: {
			title: "Side A — Ear Training",
			description:
				"Practice in one key and scale at a time. The difficulty adapts to your recent scores.",
			side: 'right',
			align: 'start'
		}
	},
	{
		element: '[data-tour="todays-key"]',
		popover: {
			title: "Today's key",
			description:
				"Your key and scale stay the same for a few days at first. Once you unlock more, they change daily.",
			side: 'bottom',
			align: 'start'
		}
	},
	{
		element: '[data-tour="side-b"]',
		popover: {
			title: 'Side B — Lick Practice',
			description:
				"This side rotates a tagged lick through the keys it has earned over a chord progression (ii–V–I, turnaround, blues…), adding keys until it has all 12. A generated rhythm section keeps time. Tag licks from your book to fill your set.",
			side: 'left',
			align: 'start'
		}
	},
	{
		element: navTourElement('licks'),
		popover: {
			title: "My Licks",
			description:
				"Your book includes licks you’ve recorded, written in the editor or added from Community Licks. Choose Add to practice set to practice a lick.",
			side: 'bottom',
			align: 'center'
		}
	},
	{
		element: navTourElement('tunes'),
		popover: {
			title: "Your Tunes",
			description:
				"Open a chart and turn on Lick Practice. Mankunku finds places in the changes where you can play a lick from your book.",
			side: 'bottom',
			align: 'center'
		}
	},
	{
		element: navTourElement('progress'),
		popover: {
			title: 'Progress',
			description:
				"Your practice calendar, streak, scale proficiency, key unlocks, and recent sessions live here. The calendar keeps every day you've practiced, even after older session details roll off.",
			side: 'bottom',
			align: 'center'
		}
	},
	{
		element: navTourElement('ear-training'),
		popover: {
			title: "Start Ear Training",
			description:
				"Choose Ear Training to hear your first phrase. Replay tours in Settings → Help & data → Guided tours.",
			side: 'bottom',
			align: 'center'
		}
	}
];
