<script lang="ts">
	import type { Snippet } from 'svelte';
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import EditorIcon from '$lib/components/step-entry/EditorIcon.svelte';
	import SourceTranspositionSelect from './SourceTranspositionSelect.svelte';
	import TimeSignatureSelect from './TimeSignatureSelect.svelte';
	import type { SourceTransposition } from '$lib/tunes/source-transposition';
	import './pdf-import-desk.css';

	interface Props {
		file: File | null;
		configured: boolean | null;
		busy: boolean;
		source: SourceTransposition;
		sourceHint?: string;
		meter: [number, number];
		error: string | null;
		omrFileName: string | null;
		omrError: string | null;
		omrLoading: boolean;
		onfile: (file: File | null) => void;
		onprepare: () => void;
		onsource: (source: SourceTransposition) => void;
		onmeter: (meter: [number, number]) => void;
		onomr: (event: Event) => void;
		onclearomr: () => void;
		progress: Snippet;
	}
	let { file, configured, busy, source, sourceHint, meter, error, omrFileName, omrError, omrLoading,
		onfile, onprepare, onsource, onmeter, onomr, onclearomr, progress }: Props = $props();
	let pdfInput: HTMLInputElement;
	let omrInput: HTMLInputElement;
	let dragging = $state(false);
	const unavailable = $derived(configured === null || busy);

	/** Hands the file chosen in the input to `onfile`, then clears the input so choosing the same file again still fires change. */
	function pickFile(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		if (input.files?.[0]) onfile(input.files[0]);
		input.value = '';
	}

	/** Takes the first dropped file: suppresses the browser's default drop, clears the drag highlight, and passes the file to `onfile` unless the desk is unavailable (busy or configuration unknown). */
	function dropFile(event: DragEvent): void {
		event.preventDefault();
		dragging = false;
		if (!unavailable && event.dataTransfer?.files[0]) onfile(event.dataTransfer.files[0]);
	}
</script>

{#snippet fileIcon(size = 24)}
	<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
		<path d="M14 3H5v18h14V8zM14 3v5h5M8 12h8M8 16h6" />
	</svg>
{/snippet}
{#snippet uploadIcon()}
	<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
		<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5" />
	</svg>
{/snippet}

<div class="pdf-import-desk">
	<a class="pi-back" href="/tunes/add"><EditorIcon name="back" size={14} /> Add tunes</a>
	<StudioPage title="Import a PDF">
		{#snippet actions()}
			<ol class="pi-stepper" aria-label="Import steps">
				{#each ['Choose a chart', 'Prepare a draft', 'Review & save'] as label, i}
					<li class:current={i === (busy ? 1 : 0)} class:done={busy && i === 0} aria-current={i === (busy ? 1 : 0) ? 'step' : undefined}>
						<span>{#if busy && i === 0}<EditorIcon name="check" size={12} />{:else}{i + 1}{/if}</span>{label}
					</li>
				{/each}
			</ol>
		{/snippet}
		<div class="pi-layout">
			<div class="pi-workspace">
				<section class="pi-panel pi-upload" aria-label="PDF upload">
					{#if !file}
						<!-- File dropping supplements the native keyboard-accessible picker. -->
						<div class="pi-dropzone" class:dragging role="region" aria-label="Drop a PDF chart"
							ondragover={(event) => { event.preventDefault(); if (!unavailable) dragging = true; }}
							ondragleave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) dragging = false; }}
							ondrop={dropFile}>
							<svg class="pi-pdf-icon" width="64" height="76" viewBox="0 0 64 76" fill="none" aria-hidden="true">
								<path d="M12 2h26l16 16v50a5 5 0 0 1-5 5H12a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5Z" fill="#fff" fill-opacity=".06" stroke="currentColor" stroke-width="2"/>
								<path d="M38 2v12a4 4 0 0 0 4 4h12M17 25h15M17 33h24M17 41h12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
								<rect x="16" y="47" width="47" height="21" rx="4" fill="#b83237"/>
								<path fill="#fff" fill-rule="evenodd" d="M24 52h5a4 4 0 1 1 0 8h-2v3h-3zm3 2.5v3h2a1.5 1.5 0 1 0 0-3zm9-2.5h4a5.5 5.5 0 0 1 0 11h-4zm3 2.5v6h1a3 3 0 0 0 0-6zm9-2.5h8v2.5h-5v2h4.5V59H51v4h-3z"/>
							</svg>
							<h2>Drop your lead sheet here.</h2>
							<button class="pi-button pi-brass" disabled={unavailable} onclick={() => pdfInput.click()}>{@render uploadIcon()} Choose a PDF</button>
							<small>PDF · Up to 10 MB</small>
						</div>
					{:else}
						<div class="pi-file-row"><span class="pi-file-icon">{@render fileIcon()}</span><div><strong>{file.name}</strong><span>{Math.max(1, Math.round(file.size / 1024))} KB · PDF selected</span></div>
							<button class="pi-icon-button" aria-label="Remove PDF" disabled={busy} onclick={() => onfile(null)}><EditorIcon name="close" size={17} /></button>
						</div>
						{#if busy}
							<div class="pi-progress">{@render progress()}</div>
						{/if}
					{/if}
					<input bind:this={pdfInput} class="pi-file-input" tabindex="-1" type="file" accept=".pdf,application/pdf" aria-label="Tune PDF" disabled={unavailable} onchange={pickFile} />
					{#if configured === null}<p class="pi-notice" role="status">Checking the PDF reader…</p>{/if}
					{#if error}<p class="pi-error" role="alert">{error}</p>{/if}
					<footer class="pi-upload-footer"><span><i></i>Nothing is added to your book until you review it.<br />The editor flags uncertain bars for review.</span><button class="pi-button pi-brass" disabled={!file || unavailable || omrLoading} onclick={onprepare}>{busy ? 'Preparing…' : 'Prepare draft'}<span aria-hidden="true">→</span></button></footer>
				</section>
			</div>
			<aside class="pi-inspector" aria-label="Chart settings">
				<section class="pi-panel pi-setup">
					<p class="studio-label">Setup</p>
					<fieldset disabled={busy}>
						<legend class="sr-only">Printed chart settings</legend>
						<SourceTranspositionSelect value={source} onchange={onsource} hint={sourceHint} />
						<TimeSignatureSelect value={meter} onchange={onmeter} />
					</fieldset>
					<p class="pi-setup-hint">Match the pitch and time signature printed on the chart. You can change the playing key later.</p>
					<details class="pi-advanced">
						<summary>Have a transcription?<span aria-hidden="true">⌄</span></summary>
						<p>Optionally attach an existing OMR transcription before preparing the draft.</p>
						<button class="pi-button pi-quiet" disabled={unavailable || omrLoading} onclick={() => omrInput.click()}>{@render fileIcon(15)}{omrLoading ? 'Checking transcription…' : omrFileName ? 'Replace transcription' : 'Attach .omr.json'}</button>
						<input bind:this={omrInput} class="pi-file-input" tabindex="-1" type="file" accept=".json,application/json" aria-label="OMR transcription (optional)" disabled={unavailable || omrLoading} onchange={onomr} />
						{#if omrFileName}<div class="pi-attachment"><span>Attached OMR transcription: {omrFileName}.</span><button class="pi-icon-button" aria-label="Remove transcription" disabled={busy || omrLoading} onclick={() => { onclearomr(); omrInput.value = ''; }}><EditorIcon name="close" size={14} /></button></div>{/if}
						{#if omrError}<p class="pi-error" role="alert">{omrError}</p>{/if}
						<small>Used only where it aligns with the chart. Chords and unclear notes still need review.</small>
					</details>
				</section>
			</aside>
			{#if configured === false}<p class="pi-notice pi-offline">The scan reader is unavailable. Exported PDFs with embedded notation can still be read directly. You can also attach a transcription or <a href="/tunes/editor">enter the chart manually</a>. Any unread lines are left for review.</p>{/if}
		</div>
	</StudioPage>
</div>
