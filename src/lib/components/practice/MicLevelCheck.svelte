<script lang="ts">
	import { onDestroy } from 'svelte';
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

	function stop(report = true): void {
		run++;
		release?.();
		release = undefined;
		if (!checking) return;
		checking = false;
		const state = micCeilingState();
		message = report && state ? MIC_CHECK_MESSAGES[micCheckVerdict(state)] : '';
	}

	async function start(): Promise<void> {
		if (checking) return;
		const mine = ++run;
		onStart?.();
		checking = true;
		message = 'Allow microphone access, then play a few of your loudest notes.';
		resetMicInput();
		try {
			const [{ openMicrophone }, { watchMicLevel }] = await Promise.all([
				import('$lib/audio/capture'), import('$lib/audio/mic-level-watch')
			]);
			const mic = await openMicrophone();
			const close = () => {
				mic.source.disconnect();
				for (const track of mic.stream.getTracks()) track.stop();
			};
			if (mine !== run) { close(); return; }
			const unwatch = watchMicLevel(mic.analyser, micCeilingMonitor(mic.analyser.context.sampleRate));
			const timer = setTimeout(() => { if (mine === run) stop(); }, AUTO_STOP_MS);
			release = () => { clearTimeout(timer); unwatch(); close(); };
			message = 'Listening. Play a few of your loudest notes.';
		} catch {
			if (mine !== run) return;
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

<div class="mic-check" data-testid="mic-level-check">
	<div class="head">
		<div>
			<div class="control-title"><h3>Microphone level</h3></div>
			<p id="mic-check-description">
				See how loud you reach the microphone. If the top lamp turns red, light tonguing may not register.
			</p>
		</div>
	</div>
	<div class="action">
		<MicMeter size="lg" />
		<button
			type="button"
			class="studio-action"
			aria-describedby="mic-check-description"
			aria-pressed={checking}
			onclick={() => (checking ? stop() : start())}
		>
			{checking ? 'Stop microphone check' : 'Check microphone level'}
		</button>
	</div>
	<p class="status" class:limit={micInput.atLimit} role="status" data-testid="mic-check-status">{message}</p>
</div>

<style>
	/* The same framed card as the speaker check above it on the Settings page. */
	.mic-check {
		margin-top: 16px;
		padding: 16px 18px;
		border: 1px solid color-mix(in srgb, var(--studio-border) 72%, transparent);
		border-radius: 6px;
		background: color-mix(in srgb, var(--color-bg) 42%, transparent);
	}
	/* The Settings page's own control type: its rules are scoped to the page. */
	.control-title h3 {
		margin: 0;
		color: var(--color-text);
		font: 500 20px/1.2 var(--font-display);
	}
	p {
		color: var(--studio-muted);
		font-size: 13px;
		line-height: 1.5;
	}
	.head p {
		margin: 5px 0 0;
		max-width: 62ch;
	}
	.action {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		margin-top: 13px;
		padding-top: 13px;
		border-top: 1px solid color-mix(in srgb, var(--studio-border) 60%, transparent);
	}
	.action button {
		flex: none;
		min-height: 38px;
	}
	.status:empty {
		display: none;
	}
	.status:not(:empty) {
		margin: 12px 0 0;
		color: var(--color-text);
	}
	.status.limit {
		color: color-mix(in srgb, var(--color-onair) 55%, var(--studio-text, var(--color-text)));
	}
	@media (max-width: 620px) {
		.control-title h3 { font-size: 18px; }
		p { font-size: 12px; }
		.action {
			flex-direction: column;
			align-items: flex-start;
			gap: 12px;
		}
	}
</style>
