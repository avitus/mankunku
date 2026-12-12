import { expect, it } from 'vitest';
import { advanceRollingBacking, createRollingBacking } from '$lib/audio/backing-rolling';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { bluesCallNotes, EXCHANGE_SWING, EXCHANGE_TEMPO, FOUR_NOTE_EXCHANGE } from '$lib/musicality/blues-call';
import { arrangeExchangeBar } from '$lib/musicality/motif-arrangement';

it('varies the fourth reply attack by instrument and harmony, preserving the input and the walk', () => {
	expect(bluesCallNotes('echo')).toEqual(bluesCallNotes('opening'));
	const score = createRollingBacking(FOUR_NOTE_EXCHANGE.sections[0].harmony, BACKING_STYLES.swing, {
		phraseId: FOUR_NOTE_EXCHANGE.id, tempo: EXCHANGE_TEMPO, beatsPerBar: 4, ppq: 192, swing: EXCHANGE_SWING, ensemble: {}
	});
	let bar = advanceRollingBacking(score);
	const wide = arrangeExchangeBar(score, bar, { player: 'bass',
		motif: { pitches: [63, 68, 80, 74], offsets: [0, .62, 1, 2], sourceBar: 0 } }, true);
	expect(wide.answer?.pitches.every(pitch => pitch >= 28 && pitch <= 55)).toBe(true);
	const motif = { pitches: [72, 70, 68, 74], offsets: [0, .62, 1, 2], sourceBar: 1 };
	for (const [index, player, expected] of [[2, 'piano', [72, 70, 68, 69]], [4, 'bass', [48, 46, 44, 41]],
		[5, 'piano', [72, 70, 68, 65]]] as const) {
		while (bar.fromBar < index) bar = advanceRollingBacking(score, bar.checkpoint);
		const call = { motif, player };
		const varied = arrangeExchangeBar(score, bar, call);
		const echo = arrangeExchangeBar(score, bar, call, true);
		expect(varied.answer?.pitches).toEqual(expected);
		expect(echo.answer?.pitches).toEqual(player === 'piano' ? motif.pitches : [48, 46, 44, 50]);
		expect(varied.bar.drumEvents).toBe(bar.drumEvents);
		expect(varied.bar.bassEvents.at(-1)).toEqual(echo.bar.bassEvents.at(-1));
		expect(varied.bar.compEvents.map(e => e.time)).toEqual(echo.bar.compEvents.map(e => e.time));
		expect(varied.bar.bassEvents.map(e => e.time)).toEqual(echo.bar.bassEvents.map(e => e.time));
	}
});
