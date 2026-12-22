import { createGuideMonitor, type GuideMix } from './guide-monitor';
import { createRng } from '$lib/audio/generation-rng';
import { placeSnareReply, varySnareReplies } from './snare-reply-trial';
import type { DrumSpaceDecision } from './drum-space-trial';
import { releasedBackingOptions } from '$lib/audio/backing-release';
/** A finite, reproducible listening take with a view tied to the sounding audio clock. */
import { normalizeBackingMix, type BackingMixLevels } from '$lib/audio/backing-mix';
import type { BounceParams } from '$lib/audio/backing-bounce';
import { harmonyDurationBeats, resolveListeningTerminalArrangement } from '$lib/audio/backing-bounce';
import type { GeneratedBacking } from '$lib/audio/backing-generation';
import type { RollingBackingDispatch, RollingWindow } from '$lib/audio/backing-rolling-renderer';
import type { RollingSessionSnapshot, RollingSessionOptions } from '$lib/audio/backing-rolling-session';
import { quarterBeatsPerBar } from '$lib/tunes/meter';
import { fractionToFloat } from '$lib/music/intervals';
import { listeningRelease, type MusicalityRelease } from './release';
import { createSignalMonitor, type BackingSignalSnapshot } from '$lib/audio/backing-signal-monitor';

export interface ListeningTakeExtent {
	readonly totalBars: number;
	readonly committedBars: number;
	readonly committedThroughTick: number;
}
export interface CausalListeningProvenance extends ListeningTakeExtent {
	readonly engine: 'causal-rolling';
	readonly meter?: '3/4';
	readonly passedOpenings?: readonly import('./motif-exchange').PassedOpening[];
	readonly motifAnswers?: readonly import('./motif-arrangement').MotifAnswer[];
	readonly drumSpace?: readonly DrumSpaceDecision[];
	/** What the band was given to hear in a soloist-following trial. Empty when it heard nothing. */
	readonly soloFollow?: { readonly condition: import('./solo-follow-trial').SoloFollowCondition; readonly heard: readonly import('./solo-follow-trial').SoloFollowHeard[] };
	readonly sessionId: string;
	readonly fingerprint: string;
	readonly sessionStatus: RollingSessionSnapshot['status'];
 readonly renderTimings?: RollingSessionSnapshot['renderTimings'];
	readonly dispatches: readonly RollingBackingDispatch[];
}
export type ListeningTakeProvenance = CausalListeningProvenance | (ListeningTakeExtent & { readonly engine: 'fixed' });

export interface ListeningMonitor { readonly mix: BackingMixLevels; readonly adjusted: boolean; readonly guideMix?: GuideMix; readonly saxGain?: number }

export type ListeningStatus = 'idle' | 'loading' | 'playing' | 'stopped' | 'completed' | 'error';
export interface ListeningSnapshot {
	status: ListeningStatus;
	/** Monitor only: initial mix stays in params; adjusted takes are exploratory. */
	monitoring?: ListeningMonitor;
	/** Observed post-mix instrument PCM, before the master/device; not a claim of hearing. */
	outputSignal?: BackingSignalSnapshot | null;
	/** Captured engine release; absent on takes made before release versioning. */
	readonly musicalityRelease?: Readonly<MusicalityRelease>;
	generated: GeneratedBacking | null;
	/** Captured settings for the take; changing the controls cannot relabel this score. */
	params: BounceParams | null;
	ppq: number;
	startAudioTime: number | null;
	audioTime: number | null;
	elapsedBeats: number;
	durationBeats: number;
	barIndex: number | null;
	ending: boolean;
	error: string | null;
	/** Actual generation/dispatch evidence; absent on older archived takes. */
	provenance?: ListeningTakeProvenance;
}
export interface PreparedListeningTake {
	recording?: Promise<Blob>;
	generated: GeneratedBacking;
	ppq: number;
	startAudioTime: number;
	audioNow(): number;
	start(): void;
	/** Releases only this take's scheduled parts/voices, never a newer owner's graph. */
	stop(): void;
	/** Returns false when this take no longer owns the output. Never changes generation. */
	setGuideMix?(mix: GuideMix): boolean;
	setSaxGain?(gain: number): boolean;
	setMix?(mix: BackingMixLevels): boolean;
	readOutputSignal?(): BackingSignalSnapshot | null;
	/** Read committed evidence only. Generation is driven by the independent audio scheduler pump. */
	progress?(): { generated: GeneratedBacking; provenance: CausalListeningProvenance; error: string | null };
}
export interface ListeningPlayerRuntime {
	prepare(params: BounceParams, isCurrent: () => boolean, signal?: AbortSignal): Promise<PreparedListeningTake | null>;
	poll(callback: () => void): () => void;
}
const RELEASE_TAIL_SECONDS = 2.5;

/** Inject the runtime for deterministic audio-clock and async-cancellation tests. */
export function createListeningPlayer(
	options: { onChange: (snapshot: ListeningSnapshot) => void },
	runtime: ListeningPlayerRuntime = browserListeningRuntime
) {
	let request: AbortController | null = null;
	let recording: Promise<Blob> | undefined;
	let disposed = false;
	let take: PreparedListeningTake | null = null;
	let cancelPoll: (() => void) | null = null;
	let state: ListeningSnapshot = { status: 'idle', generated: null, params: null, ppq: 192,
		startAudioTime: null, audioTime: null, elapsedBeats: 0, durationBeats: 0,
		barIndex: null, ending: false, error: null };
	const publish = (patch: Partial<ListeningSnapshot>) => {
		state = { ...state, ...patch }; options.onChange(state);
	};
	/** Cancel pending sample work and release the timers and sound owned by this take. */
	const release = () => {
		request?.abort();
		request = null;
		cancelPoll?.();
		cancelPoll = null;
		take?.stop();
		take = null;
	};
	const stoppedEvidence = (prepared: PreparedListeningTake | null) => {
		try { return prepared?.progress?.(); } catch { return undefined; }
	};
	return {
		snapshot: () => state,
		recording: () => state.status === 'completed' ? recording : undefined,
		setGuideMix(guideMix: GuideMix): boolean {
			if (disposed || state.status !== 'playing' || !state.params?.soloFollowTrial || !take?.setGuideMix?.(guideMix)) return false;
			publish({ monitoring: { mix: state.monitoring?.mix ?? state.params.mix, guideMix, adjusted: true } });
			return true;
		},
		setSaxGain(gain: number): boolean {
			if (disposed || state.status !== 'playing' || !state.params?.syntheticSax || !(gain >= 0 && gain <= 3) ||
				!take?.setSaxGain?.(gain)) return false;
			publish({ monitoring: { mix:state.params.mix, ...state.monitoring, saxGain:gain, adjusted:true } });
			return true;
		},
		setMix(input: BackingMixLevels): boolean {
			if (disposed || state.status !== 'playing' || !state.params || !take?.setMix) return false;
			const mix = normalizeBackingMix(input);
			if (!take.setMix(mix)) return false;
			const changed = Object.keys(mix).some(key => mix[key as keyof BackingMixLevels] !== state.params!.mix[key as keyof BackingMixLevels]);
			publish({ monitoring: { ...state.monitoring, mix, adjusted: state.monitoring?.adjusted === true || changed } });
			return true;
		},
		/** Prepare and start a take, superseding pending work from an earlier request. */
		async start(input: BounceParams, guideMix: GuideMix = 'mix'): Promise<void> {
			if (disposed) return;
			recording = undefined;
			release();
			const controller = new AbortController();
			request = controller;
			/** Guard asynchronous callbacks after a stop, replay or route change. */
			const isCurrent = () => !controller.signal.aborted;
			publish({ status: 'loading', generated: null, params: null, startAudioTime: null,
				audioTime: null, elapsedBeats: 0, durationBeats: 0, barIndex: null, ending: false, error: null, provenance: undefined, musicalityRelease: undefined, monitoring: undefined, outputSignal: undefined });
			try {
				const params = structuredClone(input);
				const durationBeats = harmonyDurationBeats(params.phrase);
				if (!Number.isFinite(params.tempo) || params.tempo <= 0 || !Number.isFinite(durationBeats) || durationBeats <= 0) {
					throw new Error('Choose a tune with harmony and a positive tempo.');
				}
				const barBeats = quarterBeatsPerBar(params.phrase.timeSignature);
				const totalBars = Math.ceil(durationBeats / barBeats);
				const prepared = await runtime.prepare(params, isCurrent, controller.signal);
				if (!isCurrent()) { prepared?.stop(); return; }
				if (!prepared) throw new Error('The backing instruments could not be prepared.');
				take = prepared;
				recording = prepared.recording;
				prepared.start();
				if (params.soloFollowTrial && guideMix !== 'mix' && !prepared.setGuideMix?.(guideMix)) {
					throw new Error('The listening mix could not be selected.');
				}
				publish({ status: 'playing', params,
					...(params.soloFollowTrial && guideMix !== 'mix' ? { monitoring: { mix: params.mix, guideMix, adjusted: true } } : {}),
					generated: prepared.generated, ppq: prepared.ppq,
					musicalityRelease: listeningRelease(params.rollingWaltz),
					startAudioTime: prepared.startAudioTime, durationBeats,
					provenance: prepared.progress ? undefined : { engine: 'fixed', totalBars,
						committedBars: totalBars, committedThroughTick: durationBeats * prepared.ppq } });
				const update = () => {
					if (!isCurrent() || state.status !== 'playing') return;
					try {
					const progress = prepared.progress?.();
					if (progress) {
						publish({ generated: progress.generated, provenance: progress.provenance });
						if (progress.error || ['failed', 'stopped'].includes(progress.provenance.sessionStatus)) {
							throw new Error(progress.error ?? 'Causal playback stopped before completion.');
						}
					}
					const audioTime = prepared.audioNow();
					if (!Number.isFinite(audioTime)) throw new Error('The audio clock is unavailable.');
					const elapsedSeconds = Math.max(0, audioTime - prepared.startAudioTime);
					const durationSeconds = durationBeats * 60 / params.tempo;
					const elapsedBeats = Math.min(durationBeats, elapsedSeconds * params.tempo / 60);
					const barIndex = audioTime < prepared.startAudioTime ? null
						: Math.min(totalBars - 1,
							Math.floor(elapsedBeats / barBeats));
					const tailFinished = elapsedSeconds >= durationSeconds + RELEASE_TAIL_SECONDS;
					const p = progress?.provenance;
					const finished = !p || p.sessionStatus === 'complete';
					if (p?.sessionStatus === 'complete' && (p.committedBars !== p.totalBars ||
						p.totalBars !== totalBars ||
						p.committedThroughTick !== durationBeats * prepared.ppq || p.dispatches.some(entry => entry.status !== 'played'))) {
						throw new Error('Causal playback is incomplete.');
					}
					const complete = tailFinished && finished;
					let outputSignal: BackingSignalSnapshot | null = null;
					try { outputSignal = prepared.readOutputSignal?.() ?? null; } catch { /* Diagnostics never interrupt playback. */ }
					if (complete) release();
					publish({ audioTime, elapsedBeats, barIndex, ending: elapsedSeconds >= durationSeconds,
						status: complete ? 'completed' : 'playing', ...(prepared.readOutputSignal ? { outputSignal } : {}) });
					} catch (error) {
						release();
						const final = stoppedEvidence(prepared);
						publish({ ...(final ? { generated: final.generated, provenance: final.provenance } : {}), status: 'error', ending: false,
							error: error instanceof Error ? error.message : String(error) });
					}
				};
				cancelPoll = runtime.poll(update);
				update();
			} catch (error) {
				if (!isCurrent()) return;
				release();
				publish({ status: 'error', error: error instanceof Error ? error.message : String(error) });
			}
		},
		/** Stop playback and retain the committed evidence for review or export. */
		stop() {
			if (disposed) return;
			const previous = take; release(); const final = stoppedEvidence(previous);
			publish({ ...(final ? { generated: final.generated, provenance: final.provenance } : {}), status: 'stopped', ending: false, error: null });
		},
		/** Release this player permanently when its owner leaves the listening desk. */
		dispose() { if (!disposed) { disposed = true; release(); } }
	};
}

let browserLease = 0;
/** Uses the existing sample banks, mix and renderer; no microphone or alternate synthesis path. */
const browserListeningRuntime: ListeningPlayerRuntime = {
	/** Load native banks and build the renderer while this take owns the listening lease. */
	async prepare(params, isCurrent, abortSignal) {
		const basic = params.phrase.timeSignature[0] === 3 && params.phrase.timeSignature[1] === 4;
		if (params.rollingWaltz && !basic) throw new Error('Rolling waltz playback requires 3/4.');
		if (basic && (params.style !== 'swing' || params.ending === 'hold-release' ||
			params.motifInput || params.snareVariation !== undefined || params.snareReplyTrial || params.drumSpaceTrial ||
			params.soloFollowTrial || params.sectionMarks || params.soloistKeys || params.soloFeatures ||
			!params.phrase.performanceForm || params.phrase.performanceForm.totalBars * 3 !== harmonyDurationBeats(params.phrase))) {
			throw new Error('3/4 listening requires a complete Swing chart with the basic trio.');
		}
		const terminalArrangement = resolveListeningTerminalArrangement(params);
		const lease = ++browserLease;
		const current = () => isCurrent() && lease === browserLease;
		const [audio, backing, Tone] = await Promise.all([
			import('$lib/audio/audio-context'), import('$lib/audio/backing-track'), import('tone')
		]);
		if (!current()) return null;
		const context = await audio.initAudio();
		if (!current()) return null;
		// initAudio initializes once; resume again after tab/browser suspension.
		if (context.state === 'suspended') await context.resume();
		if (!current()) return null;
		// The fixed Tune Practice scheduler requires both full banks. Only the
		// rolling renderer can play from the narrower generated registers.
		const fixedWaltz = basic && !params.rollingWaltz;
		const range = fixedWaltz ? 'full' : 'generated';
		await backing.loadBackingInstruments(params.instrument, params.style, { signal: abortSignal, bassRange: range, compRange: range });
		if (!current()) return null;
		const transport = Tone.getTransport();
		const previousMix = backing.getBackingMix();
		const prepareSax = async (swing: number) => {
			if (!params.syntheticSax) return;
			const voice = params.syntheticSax === true ? 'tenor-sax' : params.syntheticSax;
			const sax = await import('$lib/audio/playback');
			if (!current()) return undefined;
			if (!sax.isInstrumentLoaded(voice)) await sax.loadInstrument(voice);
			if (!current()) return undefined;
			if (!sax.isInstrumentLoaded(voice)) throw new Error('The saxophone could not be prepared.');
			return sax.prepareTransportMelody(Tone, params.phrase, params.tempo, swing, current,
				params.motifInput ? createRng(83).float : undefined, params.saxGain);
		};
		function monitorOutput() {
			const band = backing.createBackingSignalMonitor();
			const sax = params.syntheticSax ? createSignalMonitor({sax:audio.getMelodyGain()}, current) : null;
			return {
				read() {
					const output = band?.read() ?? null;
					return sax ? { ...(output ?? {bass:null,comp:null,drums:null}), sax:sax.read()?.sax } : output;
				},
				dispose() { sax?.dispose(); band?.dispose(); }
			};
		}
		if (fixedWaltz) {
			// Keep written eighth notes aligned with the fixed trio's chord grid.
			const melody = params.syntheticSax ? await prepareSax(0.5) : undefined;
			if (!current()) return null;
			// The same finite schedule as Tune Practice. Its identity protects a newer
			// owner when playback is cancelled, replaced or stopped during loading.
			transport.stop();
			transport.position = 0;
			transport.bpm.value = params.tempo;
			const generated = await backing.scheduleBackingTrack(params.phrase, {
				tempo: params.tempo, swing: params.swing, backingStyle: params.style,
				backingInstrument: params.instrument, backingTrackVolume: params.volume,
				countInBeats: 0, metronomeEnabled: false, metronomeVolume: 0
			}, 0, false, current);
			if (!generated) return null;
			const schedule = backing.getActiveSchedule();
			const owns = () => schedule !== null && backing.getActiveSchedule() === schedule;
			const signal = monitorOutput();
			const startAudioTime = Tone.now() + 0.15;
			function checkOutput() {
				if (!current() || !owns()) throw new Error('This listening take no longer owns the audio output.');
				if (context.state !== 'running') throw new Error('Audio context is suspended. Start a new take.');
			}
			return {
				generated, ppq: transport.PPQ, startAudioTime,
				audioNow() { checkOutput(); return context.currentTime; },
				start() {
					checkOutput();
					backing.setBackingMix(params.mix, { persist: false });
					melody?.start();
					transport.start(startAudioTime);
				},
				setSaxGain(gain) { return owns() && !!melody?.setSaxGain(gain); },
				readOutputSignal() { return owns() ? signal?.read() ?? null : null; },
				setMix(mix) {
					if (!current() || !owns()) return false;
					backing.setBackingMix(mix, { persist: false });
					return true;
				},
				stop() {
					melody?.stop();
					signal?.dispose();
					if (!owns()) return;
					transport.stop();
					backing.disposeBackingParts();
					backing.setBackingMix(previousMix, { persist: false });
				}
			};
		}
		{
			const [{ createRollingBacking, advanceRollingBacking }, { createRollingSession }, { aggregateRollingBacking },
				{ BACKING_STYLES, resolveMelodySwing }, { resolveBackingSwing }] = await Promise.all([
				import('$lib/audio/backing-rolling'), import('$lib/audio/backing-rolling-session'), import('$lib/audio/backing-rolling-take'),
				import('$lib/audio/backing-styles'), import('$lib/audio/backing-generation')
			]);
			if (!current()) return null;
			const durationBeats = harmonyDurationBeats(params.phrase);
			if ((!basic && params.phrase.timeSignature[0] !== 4) || params.phrase.timeSignature[1] !== 4 || !params.phrase.performanceForm ||
				params.phrase.notes.some(note => (fractionToFloat(note.offset) + fractionToFloat(note.duration)) * 4 > durationBeats + 1e-8)) {
				throw new Error('Coordinated listening requires a complete 4/4 performed form covering the melody.');
			}
			const style = BACKING_STYLES[params.style];
			const waltz = basic ? await import('$lib/audio/backing-rolling-waltz') : undefined;
			if (!current()) return null;
			const definition = waltz ? waltz.createRollingWaltz(params.phrase, {
				tempo:params.tempo, ppq:transport.PPQ, instrument:params.instrument, seed:0,
				phrasing:params.rollingWaltz==='phrased' ? true
					: typeof params.rollingWaltz==='string' ? params.rollingWaltz : false,
				swing:resolveBackingSwing(params.swing, style, params.tempo), melodySwing:params.swing
			}) : createRollingBacking(params.phrase.harmony, style, { phraseId: params.phrase.id, tempo: params.tempo,
				ppq: transport.PPQ, beatsPerBar: 4, swing: resolveBackingSwing(params.swing, style, params.tempo),
				sectionMap: params.phrase.sectionMap, performanceForm: params.phrase.performanceForm, ensemble: {},
				...(terminalArrangement ? { terminalArrangement } : {}) },
				{ ...releasedBackingOptions(params.instrument, params.performanceEnergySeed), ...(params.sectionMarks ? { sectionMarks: params.sectionMarks } : {}),
					...(params.soloistKeys ? { soloistKeys: true as const } : {}) });
			transport.stop(); transport.position = 0; transport.bpm.value = params.tempo;
			const recordedChart = params.snareVariation !== undefined ? 'fly-snare-variation' : params.snareReplyTrial ? 'rhythm-reply' : undefined;
			const trialModule = params.drumSpaceTrial || recordedChart ? await import('./drum-space-trial') : undefined;
			if (!current()) return null;
			const trial = trialModule && params.drumSpaceTrial && await trialModule.prepareBluesTrial(context, audio.getMelodyGain(), definition.sessionId, definition.totalBars);
			if (!current()) return null;
			const monitor = params.soloFollowTrial ? createGuideMonitor(context) : undefined;
			const soloPasses = params.phrase.performanceForm.choruses.filter(pass => pass.role === 'solo');
			const follow = params.soloFollowTrial && monitor ? await (await import('./solo-follow-trial')).prepareSoloFollowTrial(
				context, monitor.sax, definition.sessionId, definition.totalBars, params.soloFollowTrial,
				soloPasses[0]?.startBar ?? 0, params.soloFollowSolo, params.tempo) : undefined;
			if (!current()) return null;
			let melody: { start(time: number): void; stop(): void; setSaxGain?(gain:number): boolean } | undefined = recordedChart && trialModule
				? await trialModule.prepareRecordedTenor(context, audio.getMelodyGain(), recordedChart) : trial || follow;
			if (!current()) return null;
			const drumSpace: DrumSpaceDecision[] = [];
			let proposed: DrumSpaceDecision | undefined;
			if (!melody && params.syntheticSax) {
				melody = await prepareSax(basic ? .5 : resolveMelodySwing(params.swing, style));
				if (!current()) return null;
			}
			let playbackError: string | null = null;
			const exchange = 'meter' in definition ? undefined : params.motifInput && await (await import('./motif-exchange')).prepareMotifExchange(context, params.motifInput, definition, current, params.exactMotifEcho);
			const playback = await backing.createRollingBackingPlayback<RollingWindow>({
				...('meter' in definition && {meter:definition.meter}), bandMonitor: monitor?.band, sessionId: definition.sessionId, style: definition.style, tempo: params.tempo,
				ppq: definition.ppq, totalBars: definition.totalBars, isCurrent: current,
				onUnderrun: reason => { playbackError = `Audio scheduling stopped: ${reason}`; } }).catch(error => { exchange?.stop(); throw error; });
			if (!current()) { exchange?.stop(); playback.stop(); return null; }
			let generated = aggregateRollingBacking(playback.snapshot());
			let committedBars = 0;
			let timer: ReturnType<typeof setInterval> | null = null;
			const clearPump = () => { if (timer !== null) clearInterval(timer); timer = null; };
			const shared: Omit<RollingSessionOptions<typeof definition, RollingWindow>, 'definition' | 'generate'> = {
				renderer: playback, startAudioTime: playback.startAudioTime,
				listenThroughBar: !!exchange, observationSessionId: definition.sessionId, captureRenderTiming: true, releaseTailSeconds: RELEASE_TAIL_SECONDS,
				beforeCommit: (_bar, seconds) => follow?.early(seconds, window => session.observe(window)),
				onCommit: () => { if (proposed) { drumSpace.push(proposed); proposed = undefined; } },
				measureNow: () => performance.now() / 1000,
				onError: reason => { playbackError = `Audio scheduling stopped: ${reason}`; melody?.stop(); clearPump(); },
				onComplete: clearPump };
			const session = 'meter' in definition
				? createRollingSession<typeof definition, import('$lib/audio/backing-rolling-waltz').WaltzBar>({
					...shared, definition, generate: waltz!.advanceRollingWaltz
				})
				: createRollingSession<typeof definition, import('$lib/audio/backing-rolling').RollingBackingBar>({
				...shared, definition,
				generate: (score, checkpoint, observed) => {
					// A following trial plays from what the session has actually been handed, bar by bar.
					const bar = advanceRollingBacking(score, checkpoint, follow ? observed : params.soloFeatures);
					if (exchange) return exchange.arrange(bar);
					if (params.snareVariation !== undefined) return varySnareReplies(bar, params.snareVariation, definition.ppq);
					if (params.snareReplyTrial) return placeSnareReply(bar, params.snareReplyTrial, definition.ppq);
					if (!trial || params.drumSpaceTrial !== 'listening') return bar;
					const result = trial.respond(bar, context.currentTime - playback.startAudioTime);
					if (!result) return bar;
					proposed = result.decision;
					return result.played;
				},
			});
			const signal = monitorOutput();
			return { generated, recording: exchange?.recording, ppq: definition.ppq, startAudioTime: playback.startAudioTime,
				setSaxGain(gain) { return playback.ownsOutput() && !!melody?.setSaxGain?.(gain); },
				readOutputSignal() { return current() && playback.ownsOutput() ? signal?.read() ?? null : null; },
				audioNow() { if (context.state !== 'running') throw new Error('Audio context is suspended. Start a new take.'); return context.currentTime; },
				start() {
					if (!current() || !playback.ownsOutput()) throw new Error('This listening take no longer owns the audio output.');
					backing.setBackingMix(params.mix, { persist: false }); backing.setBackingTrackVolume(params.volume);
					session.start();
					if (session.snapshot().status !== 'running') throw new Error(playbackError ?? 'The causal take could not start.');
					exchange?.start(playback.startAudioTime);
					monitor?.sax.connect(audio.getMelodyGain());
					melody?.start(playback.startAudioTime);
					transport.start(playback.startAudioTime);
					timer = setInterval(() => {
						if (!current() || !playback.ownsOutput()) { playbackError = 'This listening take no longer owns the audio output.'; melody?.stop(); session.stop(); clearPump(); return; }
						try {
							trial?.advance(context.currentTime - playback.startAudioTime);
							follow?.advance(context.currentTime - playback.startAudioTime, window => session.observe(window));
						} catch { playbackError = 'The sax listener could not finish this pass.'; melody?.stop(); session.stop(); clearPump(); return; }
						exchange?.measure(() => signal?.read() ?? null);
						session.pump();
					}, 25);
				},
				progress() {
					const snapshot = playback.snapshot();
					if (committedBars !== snapshot.nextBar) { generated = aggregateRollingBacking(snapshot); committedBars = snapshot.nextBar; }
					const state = session.snapshot();
					const ownershipError = state.status !== 'stopped' && !playback.ownsOutput()
						? 'This listening take no longer owns the audio output.' : null;
					return { generated, error: playbackError ?? state.error ?? ownershipError,
						provenance: Object.freeze({ engine: 'causal-rolling' as const, sessionId: definition.sessionId,
							...('meter' in definition && {meter:definition.meter}),
							...(exchange && { motifAnswers: [...exchange.answers], passedOpenings: [...exchange.passes] }),
							...(trial && { drumSpace: [...drumSpace] }),
							...(follow && params.soloFollowTrial && { soloFollow: { condition: params.soloFollowTrial, heard: follow.heard() } }),
							fingerprint: definition.fingerprint, totalBars: definition.totalBars, committedBars,
							committedThroughTick: snapshot.committedThroughTick, sessionStatus: state.status, ...(state.renderTimings ? {renderTimings:state.renderTimings} : {}), dispatches: snapshot.dispatches }) };
				},
				setGuideMix(mix) {
					if (!monitor || !current() || !playback.ownsOutput() || !soloPasses.length) return false;
					const barTime = (bar: number) => playback.startAudioTime + bar * 240 / params.tempo;
					monitor.select(mix, barTime(soloPasses[0].startBar), barTime(soloPasses.at(-1)!.endBarExclusive));
					return true;
				},
				setMix(mix) { if (!current() || !playback.ownsOutput()) return false; backing.setBackingMix(mix, { persist: false }); return true; },
				stop() {
					exchange?.stop();
					monitor?.sax.disconnect();
					melody?.stop();
					const owned = playback.ownsOutput(); signal?.dispose(); clearPump(); session.stop(); if (owned) { transport.stop(); backing.setBackingMix(previousMix, { persist: false }); } }
			};
		}
	},
	poll(callback) { const timer = setInterval(callback, 40); return () => clearInterval(timer); }
};
