import type { DriveStep } from 'driver.js';

/**
 * Lick-practice tour — assumes the user is on /lick-practice. Explains
 * what "tagged" means, the 12-key rotation, progressions, and backing
 * styles.
 */
export const lickPracticeTour: DriveStep[] = [
	{
		popover: {
			title: "Lick Practice — Side B",
			description:
				"A lick needs a progression to enter the rotation. You start in its home key.",
			align: 'center'
		}
	},
	{
		popover: {
			title: "Add a lick",
			description:
				"On a lick’s card or detail page, choose Add to practice set. Open the lick and choose a progression under Practice over.",
			align: 'center'
		}
	},
	{
		popover: {
			title: "Gradual 12-key unlock",
			description:
				"Earn the next key with three passes averaging at least 90% each. No key can fall below 75% in the session that earns it. If the newest key drops below 75%, its sheet music appears and continuous mode repeats it three times until you reach 75% again.",
			align: 'center'
		}
	},
	{
		popover: {
			title: "Progression types",
			description:
				"Choose a progression in Focused Session. Short and long versions have separate choices. Only licks that fit the selected changes appear.",
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Enclosures across the changes',
			description:
				'In Tricks → Enclosures, tap the large note to choose its chord tone, a small note to choose the approach pattern, and the beat ruler to move the landing. Practice over a single chord or a long major or minor ii–V–I. Select a chord cell to inspect its arrival; the same enclosure follows each change. Long progressions save their own tempo and key progress, separately from the single-chord mastery paths.',
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Backing styles',
			description:
				"Swing for straight-ahead jazz, bossa nova for Latin feel, ballad for slow tempos with sustained comping, straight for jazz on even eighths. The bass + drums + comping are generated to match.",
			align: 'center'
		}
	},
	{
		popover: {
			title: "Choose a session",
			description:
				"Daily Practice rotates through your progressions. Choose Focused Session for one progression, Deep Practice for one lick or Tricks for a melodic device.",
			align: 'center'
		}
	},
	{
		popover: {
			title: 'How tempo changes',
			description:
				'In Daily and Focused sessions, your average across keys changes the tempo after each lick. At 95% or higher, add 2 BPM. At 90–94%, add 1 BPM. At 75–89%, subtract 1 BPM. Below 75%, subtract 3 BPM. Any key below 75% blocks an increase.',
			align: 'center'
		}
	}
];
