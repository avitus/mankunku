import { describe, it, expect } from 'vitest';
import { backingWindowSeconds, resolveBleedEvidence } from '$lib/audio/bleed-evidence';
import { filterBleed } from '$lib/audio/bleed-filter';
import { buildSchedule } from '$lib/audio/backing-track-schedule';
import { getMetronomeBleedOnsets } from '$lib/audio/note-segmenter';

const PPQ = 480;
const TEMPO = 120;

it('keeps backing transients and pitches aligned through the end of a tempo ramp window', () => {
	// A 16-beat window at 53 BPM. Previous, slower rounds took longer than
	// their ticks would at 53. The raw transport stamp loses the last 10s.
	const tempo = 53;
	const open = 236 * PPQ;
	const late = 9 * 60 / tempo;
	const backing = buildSchedule([{ time: `${9 * PPQ}i`, midi: 45, duration: .6 }],
		[], [{ time: `${15 * PPQ}i` }], open, PPQ, tempo);
	const stamp = 277.959;
	const start = backingWindowSeconds(open, PPQ, tempo, stamp, 277.949);
	expect(backing.bleedEventsIn(stamp, 18).at(-1)).toBeCloseTo(6.19, 2);
	expect(backing.bleedEventsIn(start, 18).at(-1)).toBeCloseTo(15 * 60 / tempo - .01);
	const quiet = { midi: 57, onsetTime: late, duration: .4, clarity: .90, cents: 0 };
	const clear = { ...quiet, clarity: .98 };
	expect(filterBleed([quiet, clear], backing, start)).toEqual({ filtered: [quiet], kept: [clear] });
	expect(backingWindowSeconds(4 * PPQ, PPQ, 120, 2.01, 2)).toBeCloseTo(2.01);
});

// Bass on the count-in-adjacent beat: tick 0 + offset 480 → 0.5s transport.
const schedule = buildSchedule(
	[{ time: '0i', midi: 40, duration: 0.5 }],
	[],
	[{ time: '960i' }],
	480,
	PPQ,
	TEMPO
);

const base = {
	schedule,
	recordingTransportSeconds: 0.4,
	tempo: TEMPO,
	recordingDuration: 2.0
};

describe('resolveBleedEvidence', () => {
	it('backing on + schedule → backing transient onsets (drums included)', () => {
		const onsets = resolveBleedEvidence({
			...base,
			backingTrackEnabled: true,
			metronomeEnabled: true // irrelevant: clicks are count-in only under backing
		});
		expect(onsets?.map((t) => Number(t.toFixed(4)))).toEqual([0.1, 1.1]);
	});

	it('backing on but no schedule → falls back to the metronome grid', () => {
		const onsets = resolveBleedEvidence({
			...base,
			schedule: null,
			backingTrackEnabled: true,
			metronomeEnabled: true
		});
		expect(onsets).toEqual(getMetronomeBleedOnsets(0.4, TEMPO, 2.0));
	});

	it('backing off + metronome on → metronome grid (unchanged behavior)', () => {
		const onsets = resolveBleedEvidence({
			...base,
			backingTrackEnabled: false,
			metronomeEnabled: true
		});
		expect(onsets).toEqual(getMetronomeBleedOnsets(0.4, TEMPO, 2.0));
	});

	it('backing on + metronome OFF → backing onsets (closes the old gating hole)', () => {
		const onsets = resolveBleedEvidence({
			...base,
			backingTrackEnabled: true,
			metronomeEnabled: false
		});
		expect(onsets?.length).toBe(2);
	});

	it('nothing audible → undefined', () => {
		const onsets = resolveBleedEvidence({
			...base,
			schedule: null,
			backingTrackEnabled: false,
			metronomeEnabled: false
		});
		expect(onsets).toBeUndefined();
	});
});

it('uses the written click unit in compound meter without changing quarter-note BPM',()=>{
 const eighths=resolveBleedEvidence({schedule:null,recordingTransportSeconds:0,tempo:120,recordingDuration:1.5,backingTrackEnabled:false,metronomeEnabled:true,metronomeDenominator:8});
 expect(eighths).toEqual([-.25,0,.25,.5,.75,1,1.25,1.5]);
 expect(resolveBleedEvidence({...base,backingTrackEnabled:true,metronomeEnabled:true,metronomeDenominator:8})).toEqual(resolveBleedEvidence({...base,backingTrackEnabled:true,metronomeEnabled:true}));
});

it('anchors the click grid to the scheduled downbeat after a mixed-meter handoff', () => {
 const onsets = resolveBleedEvidence({ ...base, schedule: null, backingTrackEnabled: false, metronomeEnabled: true,
  tempo: 120, metronomeDenominator: 4, metronomeGridOriginSeconds: 3.25, recordingTransportSeconds: 3.375, recordingDuration: 1 });
 expect(onsets).toEqual([-.125, .375, .875]);
});
