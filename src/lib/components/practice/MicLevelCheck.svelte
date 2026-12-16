<script lang="ts">
	import { onDestroy } from 'svelte';
	import SoundCheckRow from '$lib/components/console/SoundCheckRow.svelte';
	import MicMeter from './MicMeter.svelte';
	import { micCeilingMonitor, micCeilingState, micInput, resetMicInput } from '$lib/audio/mic-input-state.svelte';
	import { micCheckVerdict, MIC_CHECK_MESSAGES } from '$lib/ui/mic-meter';

	// The Settings microphone check: open the microphone, show its level on
	// the large meter, and say what was found when it stops. The practice
	// pages show the same meter while they listen; this is where to set the
	// input level before a session, with nothing else going on.
	interface Props {
		/** Something else on the page holds the microphone (the speaker sound check): stop. */
		busy?: boolean;
		/** Called when this check takes the microphone, so the page can stop the other. */
		onStart?: () => void;
	}
	let { busy = false, onStart }: Props = $props();

	/** The microphone is released after this long, in case the check is left running. */
	const AUTO_STOP_MS = 60_000;

	let checking = $state(false);
	let message = $state('');
	let run = 0;
	let release: (() => void) | undefined;

	/** End the check and release the microphone; `report` false leaves no verdict on the row. */
	function stop(report = true): void {
		run++;
		release?.();
		release = undefined;
		if (!checking) return;
		checking = false;
		const state = micCeilingState();
		message = report && state ? MIC_CHECK_MESSAGES[micCheckVerdict(state)] : '';
	}

	/** Open the microphone and feed the shared meter; a stop while it opens closes it again. */
	async function start(): Promise<void> {
		if (checking) return;
		const mine = ++run;
		onStart?.();
		checking = true;
		message = 'Allow microphone access.';
		resetMicInput();
		// Until the microphone is open, letting go means no longer asking for it.
		const asking = new AbortController();
		release = () => asking.abort();
		try {
			const [{ openMicrophone }, { watchMicLevel }] = await Promise.all([
				import('$lib/audio/capture'), import('$lib/audio/mic-level-watch')
			]);
			asking.signal.throwIfAborted();
			const mic = await openMicrophone(asking.signal);
			/** Disconnect and release the microphone this run opened. */
			const close = () => {
				mic.source.disconnect();
				for (const track of mic.stream.getTracks()) track.stop();
			};
			if (mine !== run) { close(); return; }
			release = close;
			const unwatch = watchMicLevel(mic.analyser, micCeilingMonitor(mic.analyser.context.sampleRate));
			const timer = setTimeout(() => { if (mine === run) stop(); }, AUTO_STOP_MS);
			release = () => { clearTimeout(timer); unwatch(); close(); };
			message = 'Listening. Play your loudest notes.';
		} catch {
			if (mine !== run) return;
			release?.();
			release = undefined;
			checking = false;
			message = 'Microphone unavailable. Allow access and try again.';
		}
	}

	$effect(() => {
		if (busy && checking) stop(false);
	});

	onDestroy(() => {
		stop(false);
		// The practice pages share the monitor: leave nothing of this check in it.
		resetMicInput();
	});
</script>

<SoundCheckRow
	kind="mic"
	title="Microphone level"
	hint="If the red lamp stays on, the mic may miss soft attacks. Step back or lower your input level, then check again."
	message={checking && micInput.atLimit ? 'Too loud. Step back.' : message || 'Play your loudest notes.'}
	active={checking}
	limit={micInput.atLimit}
	onAction={() => (checking ? stop() : start())}
>
	<MicMeter size="lg" label={false} />
</SoundCheckRow>
