<script lang="ts">
	import { onMount } from 'svelte';
	import { openSpectrumMic, type SpectrumInput } from '$lib/audio/spectrum-mic';
	import { litSegments, MIC_SEGMENT_FLOORS } from '$lib/ui/mic-meter';

	let { input = $bindable(), disabled, oncheck }: {
		input: SpectrumInput;
		disabled: boolean;
		oncheck: () => void;
	} = $props();

	const key = 'mankunku.spectrum.input.v1';
	let devices = $state.raw<MediaDeviceInfo[]>([]);
	let channels = $state<number | null>(null);
	let message = $state('');
	let checking = $state(false);
	let opening = $state(false);
	let lamps = $state(0);
	let generation = 0;
	let controller: AbortController | undefined;
	const missing = $derived(input.deviceId && !devices.some(d => d.deviceId === input.deviceId));

	/** Enumerate without permission prompts. Ignore stale answers after a hot plug. */
	async function refresh(): Promise<void> {
		const turn = ++generation;
		try {
			const all = await navigator.mediaDevices?.enumerateDevices();
			if (turn !== generation) return;
			devices = (all ?? []).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.label);
		} catch {
			if (turn === generation) message = 'Could not list microphones. Check browser permissions.';
		}
	}

	/** Keep device IDs on this browser and scoped to Spectrum. */
	function select(deviceId: string, channel: number): void {
		input = { deviceId, channel };
		message = '';
		try { localStorage.setItem(key, JSON.stringify(input)); } catch { /* This tab only. */ }
	}

	/** Recording also unlocks device names and tells us the actual channel count. */
	export function opened(settings: MediaTrackSettings): void {
		channels = Math.min(32, settings.channelCount ?? 1);
		void refresh();
	}

	/** Release the check before a recording, a device switch or leaving the page. */
	export function stop(): void {
		controller?.abort();
		controller = undefined;
		checking = opening = false;
		lamps = 0;
	}

	onMount(() => {
		try {
			const saved = JSON.parse(localStorage.getItem(key) || 'null');
			if (typeof saved?.deviceId === 'string' && Number.isInteger(saved.channel) && saved.channel >= 1 && saved.channel <= 32) {
				input = { deviceId: saved.deviceId, channel: saved.channel };
			}
		} catch { /* Storage is optional. */ }
		void refresh();
		navigator.mediaDevices?.addEventListener('devicechange', refresh);
		return () => {
			stop();
			generation++;
			navigator.mediaDevices?.removeEventListener('devicechange', refresh);
		};
	});

	/** Reveal labels on demand. Keep a permission-only stream open just through enumeration. */
	async function reveal(): Promise<void> {
		const { signal } = controller = new AbortController();
		opening = true;
		message = '';
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			try {
				if (!signal.aborted) await refresh();
			} finally {
				for (const track of stream.getTracks()) track.stop();
			}
		} catch {
			if (!signal.aborted) message = 'Allow microphone access in your browser to see the inputs.';
		} finally {
			if (!signal.aborted) stop();
		}
	}

	/** Listen silently for up to 30 seconds. Switching channels reuses the same stream. */
	async function check(): Promise<void> {
		oncheck();
		const { signal } = controller = new AbortController();
		opening = true;
		message = '';
		try {
			const mic = await openSpectrumMic(input.deviceId, signal);
			if (signal.aborted) { mic.close(); return; }
			let frame = 0;
			const timeout = setTimeout(stop, 30000);
			signal.addEventListener('abort', () => {
				clearTimeout(timeout);
				cancelAnimationFrame(frame);
				mic.source.disconnect();
				mic.close();
			}, { once: true });
			mic.track.addEventListener('ended', stop, { signal });
			opened(mic.settings);
			const count = channels ?? 1;
			if (input.channel > count) {
				message = 'Choose an available channel for this input.';
				stop();
				return;
			}
			const splitter = mic.context.createChannelSplitter(count);
			mic.source.connect(splitter);
			const analyser = mic.context.createAnalyser();
			const samples = new Float32Array(analyser.fftSize);
			let selected = 0;
			/** Meter the same discrete output the recorder will read. */
			function tick(): void {
				if (selected !== input.channel) {
					splitter.disconnect();
					selected = input.channel;
					splitter.connect(analyser, selected - 1);
				}
				analyser.getFloatTimeDomainData(samples);
				const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
				lamps = litSegments(20 * Math.log10(peak));
				frame = requestAnimationFrame(tick);
			}
			opening = false;
			checking = true;
			tick();
		} catch (error) {
			if (signal.aborted) return;
			stop();
			message = error instanceof Error ? error.message : 'Unable to check the microphone.';
		}
	}
</script>

<svelte:window onpagehide={stop} />
<div class="inputs">
	<label>Mic input
		<select value={input.deviceId} disabled={disabled || opening} onchange={event => {
			stop();
			channels = null;
			select(event.currentTarget.value, 1);
		}}>
			<option value="">System default</option>
			{#if missing}<option value={input.deviceId} disabled>Saved input unavailable</option>{/if}
			{#each devices as device (device.deviceId)}
				<option value={device.deviceId}>{device.label}</option>
			{/each}
		</select>
	</label>
	{#if channels || input.channel > 1}
		<label>Channel
			<select value={input.channel} disabled={disabled || opening || channels === 1 && input.channel === 1}
				onchange={event => select(input.deviceId, Number(event.currentTarget.value))}>
				{#if channels && input.channel > channels}<option value={input.channel} disabled>{input.channel} unavailable</option>{/if}
				{#each Array(channels ?? input.channel) as _, i}
					<option value={i + 1}>{i + 1}{channels === 1 ? ' (mono)' : ''}</option>
				{/each}
			</select>
		</label>
	{/if}
	{#if checking}
		<div class="meter" role="meter" aria-label="Input level" aria-valuenow={lamps} aria-valuemin="0" aria-valuemax="12">
			{#each MIC_SEGMENT_FLOORS as floor, i (floor)}<i class={{ on: i < lamps }}></i>{/each}
		</div>
	{/if}
	<button {disabled} onclick={opening || checking ? stop : devices.length ? check : reveal}>
		{opening ? 'Cancel' : checking ? 'Stop check' : devices.length ? 'Check input' : 'Show inputs'}
	</button>
</div>
{#if message}
	<p role="alert">{message}</p>
{:else if missing && devices.length}
	<p role="status">Reconnect your saved microphone or select another input.</p>
{:else if input.deviceId && !channels}
	<p role="status">Check input to see the channels available in this browser.</p>
{:else if checking}
	<p role="status">Play into the mic and choose the channel that lights the meter.</p>
{/if}

<style>
	.inputs {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 10px 18px;
	}
	label {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		color: var(--studio-muted);
		font-size: 13px;
		white-space: nowrap;
	}
	label:first-child { flex: 1 1 280px; max-width: 500px; }
	select, button {
		min-height: 40px;
		padding: 6px 12px;
		border: 1px solid var(--studio-border);
		border-radius: 5px;
		background: var(--studio-well);
		color: var(--studio-text);
		cursor: pointer;
		font-size: 14px;
	}
	select { flex: 1; min-width: 0; text-overflow: ellipsis; }
	button { font-weight: 600; font-size: 13px; }
	button:hover:enabled, select:hover:enabled { border-color: var(--studio-accent-text); }
	:disabled { opacity: 0.65; cursor: default; }
	.meter { display: flex; background: var(--color-meter-well); padding: 5px; border-radius: 3px; gap: 3px; }
	i { width: 5px; height: 12px; border-radius: 1px; background: var(--color-meter-off); }
	i.on { background: var(--color-meter-signal); }
	i.on:last-child { background: var(--color-meter-limit); }
	p { margin-top: 8px; font-size: 13px; color: var(--studio-muted); }
	[role=alert] { color: var(--color-meter-limit-text); }
	@media (max-width: 640px) {
		label:first-child { max-width: none; flex-basis: 100%; }
		label { flex: 1 1 128px; }
		.inputs { column-gap: 10px; }
		.meter { order: 1; flex: 1 0 105px; }
		i { flex: 1; }
	}
	@media (max-width: 420px) {
		label:first-child { align-items: stretch; flex-direction: column; gap: 5px; }
		.meter { flex-basis: 100%; }
	}
</style>
