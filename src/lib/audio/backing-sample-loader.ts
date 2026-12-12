import type { SampleLoader, SampleLoaderLoadOptions, SmplrPreset, Storage } from 'smplr';
import { prepareBackingPianoSample } from './backing-piano-samples';
import { normalizeBackingBassPreset } from './backing-bass-samples';

// Keep samples out of the browser’s connection queue until they have a transfer slot.
const MAX_ACTIVE_SAMPLES = 6;

/**
 * smplr 1.0's default loader selects codecs from media/UA hints and silently
 * omits decode failures. Pitched readiness needs actual decoded samples:
 * WebKit can decode these libraries' OGG files while its selected M4A fails.
 * Use the public SampleLoader contract so live and offline rendering share
 * the same capability check without changing browser globals or instruments.
 */
export function createBackingSampleLoader(context: BaseAudioContext, storage?: Storage, signal?: AbortSignal): SampleLoader {
	const decoded = new Map<string, Promise<AudioBuffer>>();
	const waiting: Array<() => void> = [];
	let active = 0;
	let stalled = 0;
	signal?.addEventListener('abort', () => {
		for (const wake of waiting.splice(0)) wake();
	}, { once: true });

	/** Admit one transfer, then bound its network read and decoding with the same deadline. */
	async function fetchSample(url: string): Promise<AudioBuffer> {
		// Start the per-file deadline only after admission. Different presets
		// using this loader share capacity, including codec fallbacks and retries.
		signal?.throwIfAborted();
		if (stalled === MAX_ACTIVE_SAMPLES) throw new Error('Backing transfers stalled');
		if (active < MAX_ACTIVE_SAMPLES) active++;
		else {
			await new Promise<void>(resolve => waiting.push(resolve));
			if (stalled === MAX_ACTIVE_SAMPLES) throw new Error('Backing transfers stalled');
			signal?.throwIfAborted();
		}
		const controller = new AbortController();
		let timedOut = false;
		let deadline: ReturnType<typeof setTimeout> | undefined;
		let cancel: (() => void) | undefined;
		const timeout = new Promise<never>((_, reject) => {
			if (signal) {
				cancel = () => { controller.abort(); reject(signal.reason); };
				signal.addEventListener('abort', cancel, { once: true });
			}
			deadline = setTimeout(() => {
				timedOut = true;
				stalled++;
				if (stalled === MAX_ACTIVE_SAMPLES) {
					for (const wake of waiting.splice(0)) wake();
				}
				reject(new Error('Backing sample timed out'));
				controller.abort();
			}, 15_000);
		});
		const transfer = (async () => {
			const response = await (storage ? storage.fetch(url) : fetch(url, { signal: controller.signal }));
			controller.signal.throwIfAborted(); // Storage.fetch cannot itself take an abort signal.
			if (response.status < 200 || response.status >= 300) throw new Error(`Sample HTTP ${response.status}`);
			const bytes = await response.arrayBuffer();
			controller.signal.throwIfAborted();
			const buffer = await context.decodeAudioData(bytes);
			if (!buffer.length || !buffer.numberOfChannels) throw new Error('Empty decoded sample');
			return buffer;
		})().finally(() => {
			// An uncancellable storage read still owns its slot after the caller times out.
			if (timedOut) stalled--;
			const next = waiting.shift();
			if (next) next();
			else active--;
		});
		return Promise.race([timeout, transfer]).finally(() => {
			clearTimeout(deadline);
			if (cancel) signal?.removeEventListener('abort', cancel);
		});
	}

	/** Share pending and successful decodes by URL, removing failed entries so callers can retry. */
	async function decode(rawUrl: string): Promise<AudioBuffer> {
		// smplr sample names contain literal sharps/spaces (e.g. "PP D#0").
		// Match its load-audio path normalization before cache lookup/fetch;
		// encodeURI would leave # as a fragment and double-encode existing %.
		const url = rawUrl.replace(/#/g, '%23').replace(/ /g, '%20').replace(/([^:]\/)\/+/g, '$1');
		const existing = decoded.get(url);
		if (existing) return existing;
		const pending = fetchSample(url);
		decoded.set(url, pending);
		try { return await pending; }
		catch (error) {
			// A transient fetch/decode failure must not poison the next attempt.
			if (decoded.get(url) === pending) decoded.delete(url);
			throw error;
		}
	}

	return {
		/** Resolve readiness only after every region has a playable buffer. */
		async load(preset: SmplrPreset, options?: SampleLoaderLoadOptions | ((loaded: number, total: number) => void)) {
			signal?.throwIfAborted();
			// Smolken builds its region matcher after this loader resolves. Repair
			// only the audited Pizzicato bank before any velocity/RR selection.
			normalizeBackingBassPreset(preset);
			const { buffers, onProgress } = typeof options === 'function' ? { onProgress: options, buffers: undefined } : options ?? {};
			const names = [...new Set(preset.groups.flatMap((group) => group.regions.map((region) => region.sample)))];
			if (!names.length) throw new Error('No playable samples declared for backing instrument');
			const result = new Map<string, AudioBuffer>();
			for (const name of names) {
				const buffer = buffers?.get(name);
				if (buffer?.length && buffer.numberOfChannels) result.set(name, prepareBackingPianoSample(context, preset, name, buffer));
			}
			const missing = names.filter((name) => !result.has(name));
			const base = preset.samples.baseUrl.replace(/\/$/, '');
			const formats = [...new Set(preset.samples.formats)];
			/** Try compatible encodings of this recording without changing the instrument selection. */
			const loadSample = async (name: string, candidates: readonly string[]) => {
				const path = preset.samples.map?.[name] ?? name;
				for (const format of candidates) {
					try { return { format, buffer: prepareBackingPianoSample(context, preset, name, await decode(`${base}/${path}.${format}`)) }; }
					catch { signal?.throwIfAborted(); /* Try the next encoding of this same sample. */ }
				}
				throw new Error(`No playable sample for ${preset.meta?.name ?? 'backing instrument'}: ${name} (${candidates.join(', ') || 'no encodings'})`);
			};
			if (missing.length) {
				// Probe one real library sample before fetching the full bank. A
				// failed codec therefore costs one request, not every region.
				const first = await loadSample(missing[0], formats);
				result.set(missing[0], first.buffer);
				const preferred = [first.format, ...formats.filter((format) => format !== first.format)];
				onProgress?.(result.size, names.length);
				await Promise.all(missing.slice(1).map(async (name) => {
					const sample = await loadSample(name, preferred);
					result.set(name, sample.buffer);
					onProgress?.(result.size, names.length);
				}));
			} else onProgress?.(result.size, names.length);
			// Every referenced sample is required. A partial/empty map must not
			// resolve instrument readiness and leave silent notes or layers.
			return result;
		}
	};
}

export function createSampleStorage(CacheStorage: typeof import('smplr').CacheStorage): Storage | undefined {
	// Cache the CDN sample libraries in CacheStorage so revisits (and full
	// offline use after a first load) skip the network. Versioned name: bump
	// it if a library swap ever needs to invalidate the cache. The Cache API
	// needs a secure context; elsewhere smplr's default HttpStorage applies.
	//
	// Wrapped: smplr's CacheStorage caches whatever the network returns —
	// the Cache API happily stores a 404/500 — so a single transient CDN
	// error would otherwise serve that error forever. On a not-ok response
	// (StorageResponse exposes status, not ok), retry the network and
	// self-heal the cache: a good retry replaces the poisoned entry, a bad
	// one deletes it so the next load takes a clean path.
	if (typeof caches === 'undefined') return undefined;
	const CACHE_NAME = 'mankunku-samples-v1';
	const cache = new CacheStorage(CACHE_NAME);
	return {
		fetch: async (url: string) => {
			const response = await cache.fetch(url);
			if (response.status >= 200 && response.status < 300) return response;
			const retried = await fetch(url);
			try {
				const store = await caches.open(CACHE_NAME);
				if (retried.ok) await store.put(url, retried.clone());
				else await store.delete(url);
			} catch {
				// Cache maintenance is best-effort (quota, private mode).
			}
			return retried;
		}
	};
}
