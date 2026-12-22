/** Append-only audio scheduling for the finite coordinated listening lab. */
import type { BackingStyle } from '$lib/types/instruments';
import { rideTimeFor } from './ride-time-mix';
import type { BassEvent, CompEvent, DrumEvent } from './backing-generation';
import type { RollingBackingBar } from './backing-rolling';
import type { WaltzBar } from './backing-rolling-waltz';

import { buildSchedule, type BackingTrackSchedule } from './backing-track-schedule';
import type { BackingHit } from './turnaround-bar';
import { DRUM_FAMILY_BY_VOICE } from './sample-maps';
import { MAX_ADAPTIVE_BARS } from './backing-performance-limits';

export type RollingWindow = RollingBackingBar | WaltzBar;

export interface RollingBackingRendererOptions {
	/** Omitted on legacy 4/4 sessions. */
	meter?: '3/4';
	style?: BackingStyle;
	sessionId: string;
	tempo: number;
	ppq: number;
	totalBars: number;
	startAudioTime: number;
	/**
	 * The generation time the coordinator plans for when it decides a bar can still
	 * be started (`renderSafeFrom`). It is a planning allowance, not a limit: a bar
	 * that took longer is accepted or refused by the lead it left (see `commit`).
	 */
	maxComputeSeconds?: number;
	safetySeconds?: number;
	onUnderrun?(reason: string): void;
}

export interface RollingBackingRuntime {
	audioNow(): number;
	lookAhead(): number;
	updateInterval(): number;
	isCurrent(): boolean;
	scheduleOnce(callback: (audioTime: number) => void, tickTime: string): number;
	clear(id: number): void;
	play(hits: readonly BackingHit[], audioTime: number, eventKey: string): () => void;
	/** Materialize committed hits; stop must cancel future sources. Notify onEnded only after all release tails finish. */
	arm?(hits: readonly BackingHit[], audioTime: number, eventKey: string, onEnded?: () => void): () => void;
	publishSchedule(schedule: BackingTrackSchedule | null): void;
}

export interface RollingBackingHorizon {
	audioNow: number;
	dispatchThrough: number;
	renderSafeFrom: number;
}

export interface RollingBackingDispatchDiagnostic {
	readonly reason: 'late_callback' | 'nonfinite_clock' | 'nonfinite_callback_time' |
		'callback_time_mismatch' | 'audio_clock_unavailable' | 'play_failure';
	/** Invalid/unavailable clocks are omitted rather than serialized as NaN/null. */
	readonly observedAudioTime?: number;
	readonly targetAudioTime?: number;
	readonly callbackAudioTime?: number;
	readonly latenessSeconds?: number;
}

export interface RollingBackingDispatch {
	readonly tick: number;
	readonly audioTime: number;
	/** played means submitted at its exact time to Web Audio, not proof of audibility or listener acceptance. */
	readonly status: 'scheduled' | 'played' | 'cancelled' | 'late' | 'failed';
	/** Failure evidence only; successful historical exports keep their exact shape. */
	readonly diagnostic?: RollingBackingDispatchDiagnostic;
}

export interface RollingBackingSnapshot<B extends RollingWindow = RollingBackingBar> {
	readonly meter?: '3/4';
	readonly ppq?: number;
	readonly sessionId: string;
	readonly status: 'active' | 'stopped' | 'underrun';
	readonly nextBar: number;
	readonly checkpointId: string | null;
	readonly committedThroughTick: number;
	readonly windows: readonly B[];
	readonly generated: {
		readonly bassEvents: readonly BassEvent[];
		readonly compEvents: readonly CompEvent[];
		readonly drumEvents: readonly DrumEvent[];
	};
	readonly schedule: BackingTrackSchedule | null;
	readonly dispatches: readonly RollingBackingDispatch[];
}

// Ownership is an exact object identity, never an externally reproducible flag
// or a shallow Object.isFrozen check. Only snapshots assembled from the
// renderer's detached, deeply frozen evidence can share that evidence safely.
const ownedSnapshots = new WeakSet<RollingBackingSnapshot<RollingWindow>>();

/** True only for the exact snapshot objects a rolling renderer assembled and returned from `snapshot()`. */
export function isOwnedRollingBackingSnapshot(snapshot: RollingBackingSnapshot<RollingWindow>): boolean {
	return ownedSnapshots.has(snapshot);
}

export type RollingBackingCommitResult =
	| { accepted: true; nextBar: number; committedThroughTick: number }
	| { accepted: false; reason: 'stopped' | 'stale_session' | 'out_of_order' | 'invalid_window' | 'compute_budget' | 'deadline' | 'schedule_failure' };

export interface RollingBackingRenderer<B extends RollingWindow = RollingBackingBar> {
	readonly startAudioTime: number;
	horizon(): RollingBackingHorizon;
	commit(window: B, timing?: { renderStartedAt: number; renderElapsedSeconds: number }): RollingBackingCommitResult;
	snapshot(): RollingBackingSnapshot<B>;
	stop(): void;
}

/**
 * Build the append-only renderer for one finite take. Bars are committed one
 * at a time; every note of an accepted bar is scheduled at the absolute audio
 * time its tick names, and a bar that can no longer be scheduled with the full
 * dispatch lead is refused whole, so a take is on the beat or it stops.
 */
export function createRollingBackingRenderer<B extends RollingWindow = RollingBackingBar>(
	options: RollingBackingRendererOptions,
	runtime: RollingBackingRuntime
): RollingBackingRenderer<B> {
	const maxCompute = options.maxComputeSeconds ?? 0.025;
	const safety = options.safetySeconds ?? 0.01;
	if (!options.sessionId || !Number.isFinite(options.tempo) || options.tempo < 30 || options.tempo > 320 ||
		!Number.isSafeInteger(options.ppq) || options.ppq <= 0 ||
		!Number.isInteger(options.totalBars) || options.totalBars < 1 || options.totalBars > MAX_ADAPTIVE_BARS ||
		!Number.isFinite(options.startAudioTime) || options.startAudioTime < 0 ||
		!Number.isFinite(maxCompute) || maxCompute <= 0 || maxCompute > 0.1 ||
		!Number.isFinite(safety) || safety < 0 || safety > 0.1) throw new RangeError('Invalid rolling renderer configuration');
	const secondsPerTick = 60 / options.tempo / options.ppq;
	if (options.meter !== undefined && options.meter !== '3/4') throw new RangeError('Invalid rolling meter');
	const quarters = options.meter === '3/4' ? 3 : 4;
	const barTicks = quarters * options.ppq;
	let status: RollingBackingSnapshot['status'] = 'active';
	let nextBar = 0;
	let checkpointId: string | null = null;
	let fingerprint: string | null = null;
	let windows: readonly B[] = Object.freeze([]);
	let generated: RollingBackingSnapshot['generated'] = Object.freeze({
		bassEvents: Object.freeze([]), compEvents: Object.freeze([]), drumEvents: Object.freeze([])
	});
	let schedule: BackingTrackSchedule | null = null;
	type DispatchEntry = { -readonly [K in keyof RollingBackingDispatch]: RollingBackingDispatch[K] };
	const dispatches: DispatchEntry[] = [];
	let cachedSnapshot: RollingBackingSnapshot<B> | null = null;
	const cachedDispatches = new WeakMap<DispatchEntry, RollingBackingDispatch>();
	const pending = new Map<number, typeof dispatches[number]>();
	const voiceStops = new Set<() => void>();
	const armed = new Set<DispatchEntry>();

	function horizon(): RollingBackingHorizon {
		const audioNow = runtime.audioNow();
		const lookAhead = runtime.lookAhead();
		const interval = runtime.updateInterval();
		if (![audioNow, lookAhead, interval].every((n) => Number.isFinite(n) && n >= 0)) {
			throw new RangeError('Invalid rolling audio clock');
		}
		const dispatchThrough = audioNow + lookAhead + interval + safety;
		return { audioNow, dispatchThrough, renderSafeFrom: dispatchThrough + maxCompute };
	}

	/**
	 * The frozen record of the take so far: status, next bar, committed windows,
	 * generated events, schedule and one row per dispatch. The same object is
	 * returned until a commit, a change of dispatch status or a stop replaces it.
	 */
	function snapshot(): RollingBackingSnapshot<B> {
		// Clock polls do not change evidence. Keep the immutable projection until
		// a transaction or callback changes it, and share rows unchanged by that
		// transition instead of cloning the entire played history on every poll.
		if (cachedSnapshot) return cachedSnapshot;
		cachedSnapshot = Object.freeze({ sessionId: options.sessionId, status, nextBar, checkpointId,
			...(options.meter && {meter:options.meter, ppq:options.ppq}),
			committedThroughTick: nextBar * barTicks, windows, generated, schedule,
			dispatches: Object.freeze(dispatches.map(entry => {
				let copied = cachedDispatches.get(entry);
				if (!copied) { copied = Object.freeze({ ...entry }); cachedDispatches.set(entry, copied); }
				return copied;
			})) });
		ownedSnapshots.add(cachedSnapshot);
		return cachedSnapshot;
	}

	function updateDispatch(entry: DispatchEntry, next: RollingBackingDispatch['status'], diagnostic?: RollingBackingDispatchDiagnostic): void {
		entry.status = next;
		if (diagnostic) entry.diagnostic = diagnostic;
		cachedDispatches.delete(entry);
		cachedSnapshot = null;
	}

	function failureDiagnostic(reason: RollingBackingDispatchDiagnostic['reason'], target: number,
		callback: number | undefined, observed?: number): RollingBackingDispatchDiagnostic {
		const finite = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value);
		const lateness = finite(observed) && finite(target) ? Math.max(0, observed - target) : undefined;
		return Object.freeze({ reason,
			...(finite(observed) ? { observedAudioTime: observed } : {}),
			...(finite(target) ? { targetAudioTime: target } : {}),
			...(finite(callback) ? { callbackAudioTime: callback } : {}),
			...(finite(lateness) ? { latenessSeconds: lateness } : {}) });
	}

	function stop(): void {
		if (status === 'active') { status = 'stopped'; cachedSnapshot = null; }
		for (const [id, entry] of pending) {
			if (entry.status === 'scheduled') updateDispatch(entry, 'cancelled');
			try { runtime.clear(id); } catch { /* Continue releasing other owned events. */ }
		}
		pending.clear();
		let now = Infinity;
		try { now = runtime.audioNow(); } catch { /* Preserve known dispatch evidence if the clock is unavailable. */ }
		for (const release of voiceStops) {
			try { release(); } catch { /* Continue releasing other owned voices. */ }
		}
		voiceStops.clear();
		for (const entry of armed) if (entry.audioTime > now) updateDispatch(entry, 'cancelled');
		armed.clear();
		// A legacy scheduler can dispatch ahead too; stopping its future voice
		// must not leave a receipt claiming it sounded. Past receipts stay intact.
		for (const entry of dispatches) if (entry.status === 'played' && entry.audioTime > now) updateDispatch(entry, 'cancelled');
		if (runtime.arm) for (const entry of dispatches) if (entry.status === 'scheduled') updateDispatch(entry, 'cancelled');
		if (schedule !== null) {
			schedule = null;
			cachedSnapshot = null;
			try { if (runtime.isCurrent()) runtime.publishSchedule(null); }
			catch { /* Publication must not prevent voice cleanup or terminal notification. */ }
		}
	}

	function underrun(reason: string): void {
		if (status !== 'active') return;
		status = 'underrun'; cachedSnapshot = null;
		stop();
		options.onUnderrun?.(reason);
	}

	/**
	 * Whether `window` is a well-formed next bar for this take: its ticks,
	 * bar numbers, checkpoint, session and meter continue from the last commit,
	 * and every event lies inside the bar with a finite velocity, valid MIDI
	 * numbers and a duration that ends by the bar line. A comp event may ring
	 * past the bar line only with a `barLineSustain` record the checkpoint confirms.
	 */
	function validWindow(window: B): boolean {
		const start = nextBar * barTicks;
		const end = start + barTicks;
		if (window.version !== 1 || window.startTick !== start || window.committedThroughTick !== end ||
			window.toBarExclusive !== nextBar + 1 || window.toBarExclusive > options.totalBars ||
			window.checkpoint?.version !== 1 || window.checkpoint.nextBar !== nextBar + 1 ||
			window.checkpoint.sessionId !== options.sessionId ||
			typeof window.checkpoint.fingerprint !== 'string' || !window.checkpoint.fingerprint ||
			(fingerprint !== null && window.checkpoint.fingerprint !== fingerprint) ||
			typeof window.checkpoint.checkpointId !== 'string' || !window.checkpoint.checkpointId ||
			window.checkpoint.checkpointId === checkpointId ||
			![window.bassEvents, window.compEvents, window.drumEvents].every(Array.isArray)) return false;
		if ('meter' in window.checkpoint ? window.checkpoint.meter !== options.meter ||
			window.checkpoint.committedThroughTick !== end : options.meter !== undefined) return false;
		const all = [...window.bassEvents, ...window.compEvents, ...window.drumEvents];
		if (all.length > 256) return false;
		let earliest = end;
		for (const event of all) {
			if (!/^\d+i$/.test(event.time)) return false;
			const tick = Number.parseInt(event.time, 10);
			if (!Number.isSafeInteger(tick) || tick < start || tick >= end ||
				!Number.isFinite(event.velocity) || event.velocity < 0) return false;
			earliest = Math.min(earliest, tick);
			const carry = 'barLineSustain' in event ? event.barLineSustain : undefined;
			if (options.meter && (carry || !Number.isFinite(event.absBeat) ||
				event.absBeat < nextBar * quarters || event.absBeat >= (nextBar+1) * quarters)) return false;
			const permittedEnd = carry ? carry.releaseTick : end;
			if (carry && (!window.compEvents.includes(event as import('./backing-generation').CompEvent) || !('duration' in event) || Math.abs(tick + event.duration / secondsPerTick - carry.releaseTick) > 1e-6 || carry.originalDuration >= event.duration || ![1,2].includes(carry.version) || !['piano','organ'].includes(carry.instrument) || !Number.isFinite(carry.originalDuration) || carry.originalDuration <= 0 || !Number.isSafeInteger(carry.releaseTick) || carry.releaseTick <= end || carry.releaseTick > end + options.ppq || nextBar + 1 >= options.totalBars || !('piano' in window.checkpoint) || window.checkpoint.piano.crossBarReleaseTick !== carry.releaseTick)) return false;
			if (carry?.version === 2) {
				const held=event as CompEvent;
				if (!Array.isArray(held.notes) || held.notes.length > 2 || new Set(held.notes).size !== held.notes.length ||
					!('piano' in window.checkpoint) || JSON.stringify(window.checkpoint.piano.commonToneNotes) !== JSON.stringify(held.notes) ||
					!window.compEvents.some(other=>other !== held && other.time === held.time && !other.barLineSustain && other.duration === carry.originalDuration && Array.isArray(other.notes) && other.notes.length > 0 && other.notes.every(n=>!held.notes.includes(n)))) return false;
			}
			if ('duration' in event && (!Number.isFinite(event.duration) || event.duration <= 0 ||
				tick * secondsPerTick + event.duration > permittedEnd * secondsPerTick + 1e-8)) return false;
		}
		if (window.earliestTick !== (all.length ? earliest : start)) return false;
		const validMidi = (midi: number) => Number.isInteger(midi) && midi >= 0 && midi <= 127;
		return window.bassEvents.every((event) => validMidi(event.midi) && event.velocity <= 127) &&
			window.compEvents.every((event) => event.velocity <= 127 && Array.isArray(event.notes) &&
				event.notes.length > 0 && event.notes.length <= 12 && event.notes.every(validMidi)) &&
			window.drumEvents.every((event) => event.velocity <= 1 && Object.hasOwn(DRUM_FAMILY_BY_VOICE, event.drum));
	}

	/**
	 * Admit the next bar and schedule its notes, or refuse it without changing
	 * anything. `timing` is the coordinator's measurement of the bar's generation:
	 * the audio-clock reading when it began and the wall-clock time it took.
	 */
	function commit(window: B, timing?: { renderStartedAt: number; renderElapsedSeconds: number }): RollingBackingCommitResult {
		if (status !== 'active') return { accepted: false, reason: 'stopped' };
		if (!runtime.isCurrent() || window.sessionId !== options.sessionId) return { accepted: false, reason: 'stale_session' };
		if (window.fromBar !== nextBar || window.previousCheckpointId !== checkpointId) return { accepted: false, reason: 'out_of_order' };
		try { if (!validWindow(window)) return { accepted: false, reason: 'invalid_window' }; }
		catch { return { accepted: false, reason: 'invalid_window' }; }
		const before = horizon();
		if (timing && (!Number.isFinite(timing.renderStartedAt) || timing.renderStartedAt > before.audioNow ||
			!Number.isFinite(timing.renderElapsedSeconds) || timing.renderElapsedSeconds < 0)) {
			return { accepted: false, reason: 'compute_budget' };
		}
		// How long generation took does not decide whether the bar can still be
		// scheduled on time; how much lead is left does. A browser may hold
		// AudioContext.currentTime still for the whole script task that generated
		// the bar, so time the wall clock measured but the audio clock has not
		// shown yet is charged against the lead. A slow bar (a 15–30 ms collector
		// pause on Linux WebKit, 2026-11-12) with lead to spare is accepted; one
		// that used up its lead is refused whichever clock saw it.
		const earliestAudioTime = options.startAudioTime + window.earliestTick * secondsPerTick;
		/**
		 * Whether the bar's first note is too close to `current` to schedule.
		 * Reconciles each fresh clock reading: once the audio clock catches up,
		 * its advance already includes the previously unseen generation time.
		 */
		const missesDeadline = (current: RollingBackingHorizon): boolean => {
			const unseen = timing ? Math.max(0, timing.renderStartedAt + timing.renderElapsedSeconds - current.audioNow) : 0;
			return earliestAudioTime <= current.dispatchThrough + unseen;
		};
		if (missesDeadline(before)) return { accepted: false, reason: 'deadline' };
		let copied: B;
		try { copied = deepFreeze(structuredClone(window)); }
		catch { return { accepted: false, reason: 'invalid_window' }; }
		const nextGenerated = Object.freeze({
			bassEvents: Object.freeze([...generated.bassEvents, ...copied.bassEvents]),
			compEvents: Object.freeze([...generated.compEvents, ...copied.compEvents]),
			drumEvents: Object.freeze([...generated.drumEvents, ...copied.drumEvents])
		});
		// Building a query index over committed event history does not rerun
		// musical generation. These exact arrays are the only evidence published.
		const nextSchedule = deepFreeze(buildSchedule([...nextGenerated.bassEvents], [...nextGenerated.compEvents],
			[...nextGenerated.drumEvents], 0, options.ppq, options.tempo));
		const groups = new Map<number, BackingHit[]>();
		const add = (time: string, hit: BackingHit) => {
			const tick = Number.parseInt(time, 10);
			if (!groups.has(tick)) groups.set(tick, []);
			groups.get(tick)!.push(hit);
		};
		for (const event of copied.bassEvents) add(event.time, { kind: 'bass', midi: event.midi, velocity: event.velocity, duration: event.duration });
		for (const event of copied.compEvents) add(event.time, { kind: 'comp', notes: event.notes, velocity: event.velocity, duration: event.duration });
		const usesRideTime = rideTimeFor(copied.drumEvents, options.style ?? 'swing', quarters);
		for (const event of copied.drumEvents) add(event.time, { kind: 'drum', drum: event.drum, velocity: event.velocity, ...(event.drum === 'kick' && options.meter === '3/4' ? {waltzKick:true} : {}), ...(usesRideTime(event) ? { rideTime: true } : {}) });
		const prepared: { id?: number; hits?: readonly BackingHit[]; entry: typeof dispatches[number] }[] = [];
		let activated = false;
		const rollback = () => {
			for (const { id } of prepared) {
				try { if (id !== undefined) runtime.clear(id); } catch { /* Inactive callbacks cannot play. */ }
			}
		};
		try {
			for (const [tick, hits] of [...groups.entries()].sort(([a], [b]) => a - b)) {
				const entry: typeof dispatches[number] = { tick, audioTime: options.startAudioTime + tick * secondsPerTick, status: 'scheduled' };
				if (runtime.arm) {
					prepared.push({ hits, entry });
					continue;
				}
				const id = runtime.scheduleOnce((audioTime) => {
					if (!activated || status !== 'active' || entry.status !== 'scheduled') return;
					if (!runtime.isCurrent()) { stop(); return; }
					pending.delete(id);
					let now: number;
					try { now = runtime.audioNow(); }
					catch { updateDispatch(entry, 'failed', failureDiagnostic('audio_clock_unavailable', entry.audioTime, audioTime)); underrun('Audio context is unavailable'); return; }
					if (!Number.isFinite(now) || !Number.isFinite(audioTime) || audioTime < now || Math.abs(audioTime - entry.audioTime) > 1e-6) {
						const reason = !Number.isFinite(now) ? 'nonfinite_clock' : !Number.isFinite(audioTime) ? 'nonfinite_callback_time'
							: Math.abs(audioTime - entry.audioTime) > 1e-6 ? 'callback_time_mismatch' : 'late_callback';
						updateDispatch(entry, 'late', failureDiagnostic(reason, entry.audioTime, audioTime, now));
						underrun('Audio callback missed its committed time'); return;
					}
					try {
						const release = runtime.play(hits, audioTime, `${copied.fromBar}:${tick}`);
						if (status !== 'active' || !runtime.isCurrent()) {
							updateDispatch(entry, 'cancelled'); release(); stop(); return;
						}
						voiceStops.add(release);
						updateDispatch(entry, 'played');
					} catch {
						updateDispatch(entry, 'failed', failureDiagnostic('play_failure', entry.audioTime, audioTime, now)); underrun('Backing instrument could not play a committed batch');
					}
				}, `${tick}i`);
				prepared.push({ id, entry });
			}
			if (!runtime.isCurrent() || status !== 'active') {
				rollback(); return { accepted: false, reason: 'stale_session' };
			}
			if (missesDeadline(horizon())) {
				rollback(); return { accepted: false, reason: 'deadline' };
			}
			runtime.publishSchedule(nextSchedule);
			if (!runtime.isCurrent() || status !== 'active') {
				rollback(); return { accepted: false, reason: 'stale_session' };
			}
			if (missesDeadline(horizon())) {
				rollback(); runtime.publishSchedule(schedule); return { accepted: false, reason: 'deadline' };
			}
		} catch {
			try { rollback(); } catch { /* Inactive callbacks cannot play even if clear fails. */ }
			// A publisher that threw after assigning must restore the old index.
			if (runtime.isCurrent()) { try { runtime.publishSchedule(schedule); } catch { /* Caller reports scheduling failure. */ } }
			return { accepted: false, reason: 'schedule_failure' };
		}
		generated = nextGenerated;
		schedule = nextSchedule;
		windows = Object.freeze([...windows, copied]);
		nextBar = copied.toBarExclusive;
		checkpointId = copied.checkpoint.checkpointId;
		fingerprint = copied.checkpoint.fingerprint;
		for (const { id, entry } of prepared) {
			if (id !== undefined) pending.set(id, entry);
			dispatches.push(entry);
		}
		activated = true;
		cachedSnapshot = null;
		// The publication transaction is now accepted. No provisional source
		// can sound during validation or rollback. Only these committed events
		// are handed to the native clock; future musical decisions stay causal.
		// An arming failure is a failed committed playback, just like a failed
		// legacy callback: retain its evidence and stop, never retry the bar.
		if (runtime.arm) for (const { entry, hits } of prepared) {
			if (!runtime.isCurrent() || status !== 'active') { stop(); break; }
			let now: number | undefined;
			try {
				now = runtime.audioNow();
				if (!Number.isFinite(now) || entry.audioTime <= now) throw new Error('Native arming deadline');
				let ended = false;
				let release: (() => void) | undefined;
				const onEnded = () => {
					ended = true;
					if (release) voiceStops.delete(release);
					armed.delete(entry);
				};
				release = runtime.arm(hits!, entry.audioTime, `${copied.fromBar}:${entry.tick}`, onEnded);
				// Synchronously completed batches need no cancellation handle.
				if (!ended) { voiceStops.add(release); armed.add(entry); }
				if (!runtime.isCurrent() || status !== 'active') { updateDispatch(entry, 'cancelled'); stop(); break; }
				updateDispatch(entry, 'played');
			} catch {
				try { now = runtime.audioNow(); } catch { /* Keep the last available native clock reading. */ }
				updateDispatch(entry, 'failed', failureDiagnostic('play_failure', entry.audioTime, undefined, now));
				underrun('Backing instrument could not arm a committed batch'); break;
			}
		}

		return { accepted: true, nextBar, committedThroughTick: nextBar * barTicks };
	}

	return { startAudioTime: options.startAudioTime, horizon, commit, snapshot, stop };
}

function deepFreeze<T>(value: T): T {
	if (value && typeof value === 'object') {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value;
}
