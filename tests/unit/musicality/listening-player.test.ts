import { describe, expect, it, vi } from 'vitest';
import { createListeningPlayer, type ListeningPlayerRuntime, type PreparedListeningTake } from '$lib/musicality/listening-player';
import { DEFAULT_BACKING_MIX } from '$lib/audio/backing-mix';
import type { BounceParams } from '$lib/audio/backing-bounce';

const params = { tempo: 120, phrase: { timeSignature: [4, 4], harmony: [{ startOffset: [0, 1], duration: [2, 1] }] } } as unknown as BounceParams;
const generated = { bassEvents: [], compEvents: [], drumEvents: [] };
function harness() {
	let now = 10; let tick: (() => void) | undefined;
	const take: PreparedListeningTake = { generated, ppq: 192, startAudioTime: 11, audioNow: () => now, start: vi.fn(), stop: vi.fn() };
	const runtime: ListeningPlayerRuntime = { prepare: vi.fn(async () => take), poll: vi.fn((callback) => { tick = callback; return vi.fn(); }) };
	const onChange = vi.fn(); const player = createListeningPlayer({ onChange }, runtime);
	return { player, runtime, take, onChange, advance(time: number) { now = time; tick?.(); }, tick: () => tick };
}
it('switches the guide mix during the same take and keeps independent fader changes', async () => {
	const h = harness();
	const setGuideMix = vi.fn(() => true);
	Object.assign(h.take, { setGuideMix, setMix: () => true });
	const guide = { ...params, soloFollowTrial: 'following' as const, mix: { ...DEFAULT_BACKING_MIX } };
	await h.player.start(guide, 'sax');
	expect(setGuideMix).toHaveBeenCalledWith('sax');
	h.advance(13);
	const { elapsedBeats, generated } = h.player.snapshot();
	expect(h.player.setGuideMix('band')).toBe(true);
	const mix = { ...DEFAULT_BACKING_MIX, bass: .7 };
	h.player.setMix(mix);
	expect(h.player.snapshot().monitoring).toEqual({ guideMix: 'band', mix, adjusted: true });
	expect(h.player.setGuideMix('mix')).toBe(true);
	expect(h.player.snapshot().monitoring).toEqual({ guideMix: 'mix', mix, adjusted: true });
	expect(h.player.snapshot().generated).toBe(generated);
	expect(h.player.snapshot().elapsedBeats).toBe(elapsedBeats);
	expect(h.take.start).toHaveBeenCalledOnce();
	h.player.stop();
	expect(h.player.setGuideMix('band')).toBe(false);
	await h.player.start(params);
	expect(h.player.setGuideMix('sax')).toBe(false);
	expect(h.player.snapshot().monitoring).toBeUndefined();
});

describe('full-tune listening player', () => {
	it('retains observed output evidence for export and clears it for a failed new take', async () => {
		const h = harness();
		const signal = { bass: { peak: .02, peakSoFar: .04 }, comp: { peak: 0, peakSoFar: .03 }, drums: null };
		h.take.readOutputSignal = () => signal;
		await h.player.start(params); h.advance(13);
		expect(h.player.snapshot().outputSignal).toEqual(signal);
		h.player.stop(); expect(h.player.snapshot().outputSignal).toEqual(signal);
		vi.mocked(h.runtime.prepare).mockRejectedValueOnce(new Error('sample failure'));
		await h.player.start(params); expect(h.player.snapshot().outputSignal).toBeUndefined();
	});
	it('does not interrupt music when an optional signal diagnostic is unavailable', async () => {
		const h = harness(); h.take.readOutputSignal = () => { throw new Error('no analyser'); };
		await h.player.start(params); h.advance(13);
		expect(h.player.snapshot()).toMatchObject({ status: 'playing', outputSignal: null, error: null });
	});
	it('captures an immutable musicality release with a started take and retains it on stop', async () => {
		const h = harness();
		expect(h.player.snapshot().musicalityRelease).toBeUndefined();
		await h.player.start(params);
		const release = h.player.snapshot().musicalityRelease;
		expect(release).toEqual({ version: '0.48.0', engineRevision: '475421cef9de3b07a4bfe2c2d5d958b36094e599', status: 'listening-preview' });
		expect(Object.isFrozen(release)).toBe(true);
		h.player.stop();
		expect(h.player.snapshot().musicalityRelease).toBe(release);
		expect(h.player.snapshot().generated).toBe(generated);
	});
	it('clears the previous release when a new take cannot be prepared', async () => {
		const h = harness(); await h.player.start(params);
		expect(h.player.snapshot().musicalityRelease).toBeDefined();
		vi.mocked(h.runtime.prepare).mockRejectedValueOnce(new Error('samples unavailable'));
		await h.player.start(params);
		expect(h.player.snapshot().musicalityRelease).toBeUndefined();
	});
	it('follows the sounding audio clock, waits for the origin, and preserves the exact generated score', async () => {
		const h = harness(); await h.player.start(params);
		expect(h.player.snapshot()).toMatchObject({ status: 'playing', barIndex: null, generated });
		expect(h.player.snapshot().generated).toBe(generated);
		h.advance(12.99); expect(h.player.snapshot().barIndex).toBe(0);
		h.advance(13); expect(h.player.snapshot()).toMatchObject({ barIndex: 1, elapsedBeats: 4 });
		// Wall-clock timer invocations never advance a suspended audio clock.
		h.advance(13); expect(h.player.snapshot().elapsedBeats).toBe(4);
		h.advance(15); expect(h.player.snapshot()).toMatchObject({ status: 'playing', ending: true, elapsedBeats: 8, barIndex: 1 });
		h.advance(17.5); expect(h.player.snapshot().status).toBe('completed');
		expect(h.take.stop).toHaveBeenCalledOnce();
	});
	it('cancels stale loading and never starts its returned take', async () => {
		const h = harness(); let resolve!: (take: PreparedListeningTake) => void;
		vi.mocked(h.runtime.prepare).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
		const pending = h.player.start(params);
		const signal = vi.mocked(h.runtime.prepare).mock.calls[0][2]!;
		expect(signal.aborted).toBe(false);
		h.player.stop();
		expect(signal.aborted).toBe(true);
		resolve(h.take); await pending;
		expect(h.player.snapshot().status).toBe('stopped'); expect(h.take.start).not.toHaveBeenCalled();
		expect(h.take.stop).toHaveBeenCalledOnce();
	});
	it('ignores stale timer callbacks after replay and disposal', async () => {
		const h = harness(); await h.player.start(params); const oldTick = h.tick();
		h.player.stop(); await h.player.start(params); const count = h.onChange.mock.calls.length;
		oldTick?.(); expect(h.onChange).toHaveBeenCalledTimes(count);
		h.player.dispose(); const disposedCount = h.onChange.mock.calls.length;
		h.advance(30); expect(h.onChange).toHaveBeenCalledTimes(disposedCount);
		await h.player.start(params); expect(h.onChange).toHaveBeenCalledTimes(disposedCount);
	});
	it('captures settings and disposes a superseded prepared take without touching the newer one', async () => {
		const h = harness(); let resolveA!: (take: PreparedListeningTake) => void;
		const takeA = { ...h.take, start: vi.fn(), stop: vi.fn() };
		const takeB = { ...h.take, start: vi.fn(), stop: vi.fn() };
		vi.mocked(h.runtime.prepare).mockImplementationOnce(() => new Promise((r) => { resolveA = r; }));
		vi.mocked(h.runtime.prepare).mockResolvedValueOnce(takeB);
		const input = structuredClone(params);
		const pendingA = h.player.start(input);
		await h.player.start(input);
		input.tempo = 240;
		input.phrase.harmony[0].duration = [8, 1];
		resolveA(takeA); await pendingA;
		expect(takeA.start).not.toHaveBeenCalled(); expect(takeA.stop).toHaveBeenCalledOnce();
		expect(takeB.start).toHaveBeenCalledOnce(); expect(takeB.stop).not.toHaveBeenCalled();
		expect(h.player.snapshot().params?.tempo).toBe(120);
		h.advance(13); expect(h.player.snapshot()).toMatchObject({ barIndex: 1, durationBeats: 8 });
		h.player.dispose(); h.player.dispose(); expect(takeB.stop).toHaveBeenCalledOnce();
	});
	it('reports current failures but suppresses failures from cancelled work', async () => {
		const h = harness(); vi.mocked(h.runtime.prepare).mockRejectedValueOnce(new Error('samples unavailable'));
		await h.player.start(params); expect(h.player.snapshot()).toMatchObject({ status: 'error', error: 'samples unavailable' });
		let reject!: (e: Error) => void;
		vi.mocked(h.runtime.prepare).mockImplementationOnce(() => new Promise((_, r) => { reject = r; }));
		const pending = h.player.start(params); h.player.stop(); reject(new Error('obsolete')); await pending;
		expect(h.player.snapshot()).toMatchObject({ status: 'stopped', error: null });
	});
});

describe('progressive causal listening takes', () => {
	function rollingHarness() {
		const h = harness();
		let progress = {
			generated: { bassEvents: [], compEvents: [{ time: '0i', absBeat: 0, notes: [60, 64, 67], duration: .5, velocity: 60 }], drumEvents: [] },
			provenance: { engine: 'causal-rolling', sessionId: 'take-1', fingerprint: 'policy-1', totalBars: 2, committedBars: 1,
				committedThroughTick: 768, sessionStatus: 'running', dispatches: [{ tick: 0, audioTime: 11, status: 'scheduled' }] }, error: null as string | null
		};
		Object.assign(h.take, { progress: () => progress });
		return { ...h, get progress() { return progress; }, update(next: typeof progress) { progress = next; } };
	}
	it('publishes new committed prefixes without rewriting a prior snapshot or showing the lookahead bar', async () => {
		const h = rollingHarness(); await h.player.start(params);
		const first = h.player.snapshot();
		expect(first.generated).toBe(h.progress.generated);
		expect(first.barIndex).toBeNull();
		const next = structuredClone(h.progress);
		next.generated.compEvents.push({ time: '768i', absBeat: 4, notes: [62, 65, 69], duration: .5, velocity: 60 });
		Object.assign(next.provenance, { committedBars: 2, committedThroughTick: 1536 });
		next.provenance.dispatches.push({ tick: 768, audioTime: 13, status: 'scheduled' });
		h.update(next); h.advance(12);
		expect(h.player.snapshot().generated).toBe(next.generated);
		expect(h.player.snapshot().barIndex).toBe(0);
		expect(first.generated!.compEvents).toHaveLength(1);
		expect(first.provenance?.committedBars).toBe(1);
	});
	it('requires committed extent and successful dispatches as well as the tail before completion', async () => {
		const h = rollingHarness(); await h.player.start(params);
		h.advance(17.5);
		expect(h.player.snapshot().status).toBe('playing');
		h.progress.provenance.sessionStatus = 'complete';
		h.advance(18);
		expect(h.player.snapshot().status).toBe('error');
		expect(h.player.snapshot().error).toMatch(/incomplete/i);
	});
	it('completes only a fully played committed take after the release tail', async () => {
		const h = rollingHarness();
		Object.assign(h.progress.provenance, { committedBars: 2, committedThroughTick: 1536, sessionStatus: 'complete' });
		h.progress.provenance.dispatches[0].status = 'played';
		await h.player.start(params);
		h.advance(15); expect(h.player.snapshot()).toMatchObject({ status: 'playing', ending: true });
		h.advance(17.49); expect(h.player.snapshot().status).toBe('playing');
		h.advance(17.5); expect(h.player.snapshot().status).toBe('completed');
		expect(h.take.stop).toHaveBeenCalledOnce();
	});
	it.each(['failed', 'stopped'] as const)('surfaces %s scheduling without presenting a partial take as complete', async sessionStatus => {
		const h = rollingHarness(); await h.player.start(params);
		Object.assign(h.progress.provenance, { sessionStatus }); h.progress.error = 'Audio scheduling fell behind';
		h.advance(18);
		expect(h.player.snapshot()).toMatchObject({ status: 'error', error: 'Audio scheduling fell behind' });
		expect(h.player.snapshot().generated).toBe(h.progress.generated);
		expect(h.take.stop).toHaveBeenCalledOnce();
	});
	it('catches an unavailable clock after startup and retains the committed score', async () => {
		const h = rollingHarness(); await h.player.start(params);
		h.take.audioNow = () => { throw new Error('Audio context is suspended'); };
		expect(() => h.advance(18)).not.toThrow();
		expect(h.player.snapshot()).toMatchObject({ status: 'error', error: 'Audio context is suspended' });
		expect(h.player.snapshot().generated).toBe(h.progress.generated);
	});
	it('captures final cancelled dispatch evidence on stop without resuming generation', async () => {
		const h = rollingHarness(); await h.player.start(params);
		vi.mocked(h.take.stop).mockImplementation(() => {
			h.update({ ...h.progress, provenance: { ...h.progress.provenance, sessionStatus: 'stopped',
				dispatches: [{ tick: 0, audioTime: 11, status: 'cancelled' }] } });
		});
		h.player.stop();
		expect(h.player.snapshot()).toMatchObject({ status: 'stopped', provenance: { sessionStatus: 'stopped', dispatches: [{ status: 'cancelled' }] } });
	});
});


describe('listening monitor controls', () => {
 it('changes the owned output without regenerating, relabelling or stopping the take', async () => {
  const h = harness();
  const setMix = vi.fn(() => true);
  Object.assign(h.take, { setMix });
  await h.player.start({ ...params, mix: { ...DEFAULT_BACKING_MIX } });
  h.advance(13);
  const score = h.player.snapshot().generated;
  const changed = { ...DEFAULT_BACKING_MIX, comp: 0 };
  expect(h.player.setMix(changed)).toBe(true);
  changed.comp = 2;
  expect(setMix).toHaveBeenCalledWith({ ...DEFAULT_BACKING_MIX, comp: 0 });
  expect(h.player.snapshot().monitoring).toEqual({ mix: { ...DEFAULT_BACKING_MIX, comp: 0 }, adjusted: true });
  expect(h.player.snapshot().params!.mix.comp).toBe(1);
  expect(h.player.snapshot().generated).toBe(score);
  expect(h.player.snapshot().status).toBe('playing');
  expect(h.runtime.prepare).toHaveBeenCalledOnce();
  expect(h.take.stop).not.toHaveBeenCalled();
  h.player.setMix(DEFAULT_BACKING_MIX);
  expect(h.player.snapshot().monitoring!.adjusted).toBe(true);
  h.player.stop();
  expect(h.player.setMix(changed)).toBe(false);
  await h.player.start({ ...params, mix: { ...DEFAULT_BACKING_MIX } });
  expect(h.player.snapshot().monitoring).toBeUndefined();
 });
 it('refuses output mutations after ownership is lost', async () => {
  const h = harness(); Object.assign(h.take, { setMix: () => false });
  await h.player.start({ ...params, mix: { ...DEFAULT_BACKING_MIX } });
  expect(h.player.setMix({ ...DEFAULT_BACKING_MIX, bass: 0 })).toBe(false);
  expect(h.player.snapshot().monitoring).toBeUndefined();
 });
});

it('captures a distinct preview only for the S48 phrased waltz', async () => {
 const h=harness();
 const waltz: BounceParams={...params,phrase:{...params.phrase,timeSignature:[3,4],harmony:[{...params.phrase.harmony[0],duration:[3,4]}]}};
 await h.player.start({...waltz,rollingWaltz:'connected'});
 expect(h.player.snapshot().musicalityRelease?.version).toBe('0.53.0');
 h.player.stop();
 await h.player.start({...waltz,rollingWaltz:'comping'});
 expect(h.player.snapshot().musicalityRelease?.version).toBe('0.52.0');
 h.player.stop();
 await h.player.start({...waltz,rollingWaltz:'walking'});
 expect(h.player.snapshot().musicalityRelease?.version).toBe('0.51.1');
 h.player.stop();
 await h.player.start({...waltz,rollingWaltz:'dialogue'});
 expect(h.player.snapshot().musicalityRelease?.version).toBe('0.50.0');
 h.player.stop();
 await h.player.start({...waltz,rollingWaltz:'phrased'});
 expect(h.player.snapshot().musicalityRelease?.version).toBe('0.49.0');
 h.player.stop();
 await h.player.start({...waltz,rollingWaltz:true});
 expect(h.player.snapshot().musicalityRelease?.version).toBe('0.48.0');
});
