import type { DriveStep } from 'driver.js';

/**
 * Tune-practice tour — a walkthrough of the scored session reached from
 * "Lick Practice" on any tune.
 *
 * Deliberately ELEMENT-FREE. The session lives at /tunes/<id>?licks=1, which
 * has no static path Settings' replay could navigate to, and its setup
 * controls only exist once a tune is open. Elementless steps read identically
 * from the Tunes page (where the tour is registered) and from the setup screen
 * itself (via the in-context TourTrigger) — same pattern as lickPracticeTour.
 */
export const tunePracticeTour: DriveStep[] = [
	{
		popover: {
			title: 'Playing over tunes',
			description:
				'Practice licks over a tune’s chord changes.',
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Insertion points',
			description:
				"Before you start, Mankunku reads the tune's changes and finds the progressions it knows — short and long ii-V-Is, turnarounds and iii-VI-ii-V-Is, vamps, blues. Each match becomes a scored window in a specific local key, and the setup screen tells you what it found: “6 insertion points: 3× Short ii-V-I (Maj)…”",
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Automatic licks',
			description:
				'The app suggests licks you’ve practiced in this key at the selected tempo or faster.',
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Head, solos, head out',
			description:
				"Switch Head on to hear the melody before your solos. Switch Outro on to hear it again after the last chorus. The chart follows the melody during either head and shows chord changes during solos. A chords-only tune starts directly on the changes.",
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Three modes',
			description:
				'Automatic licks suggests a lick at each spot. Play for points lets you choose a lick and scores each spot out of 100. Consecutive scores of 90% or higher double the points for the later spot. In Freestyle, Mankunku recognizes licks from your book without scoring your solo.',
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Chart cues',
			description:
				'Lick names shows the suggested lick. Progressions shows the progression and accepts any fitting lick. No cues hides the labels. The app listens in any octave and uses the same scoring scale for all three options.',
			align: 'center'
		}
	},
	{
		popover: {
			title: 'Your practice report',
			description:
				'Tune practice leaves your streak, level and unlocked keys unchanged. Use the report to choose spots to retry.',
			align: 'center'
		}
	}
];
