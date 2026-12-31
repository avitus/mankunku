<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import { midiToNoteName } from '$lib/music/intervals';
	import { page } from '$app/state';
	import { GUIDE, FREE, SLOTS as ids, READY_MS, emptyComparison, capturePlan, guideSummary, writtenNote } from '$lib/audio/spectrum-guide';
	import { getActiveUid, mayAccessTakes } from '$lib/persistence/namespace';
	import { load } from '$lib/persistence/storage';
	import { scopeLifetime } from '$lib/persistence/user-scope';
	import { nameKey, resultKey, saveName, saveResult, restoreResult, openSpectrumAudio, readClips, writeClip } from '$lib/persistence/spectrum';
	import { comparisonWarning, type SpectrumHorn, type SpectrumTake } from '$lib/audio/spectrum';
	import { audition, importSpectrum, recordSpectrum } from '$lib/audio/spectrum-input';
	import { playRecordedTake } from '$lib/audio/media-playback';
	import { litSegments, MIC_SEGMENT_FLOORS } from '$lib/ui/mic-meter';
	import MicSelector from './MicSelector.svelte';
	import type { SpectrumInput } from '$lib/audio/spectrum-mic';
	import { monitorSpectrum, WarmthTracker, type WarmthReading } from '$lib/audio/spectrum-live';
	import WarmthGauge from './WarmthGauge.svelte';
	import SpectrumPlot from './SpectrumPlot.svelte';

	const fileInputs: HTMLInputElement[] = [];
	const hornKey = 'mankunku.spectrum.horn.v1';
	let horn = $state<SpectrumHorn>('soprano-sax');
	const sets = $state({ 'soprano-sax': emptyComparison(), 'tenor-sax': emptyComparison() });
	let note = $state<number>(GUIDE[0]);
	const names = $derived(sets[horn].names);
	const notes = $derived(sets[horn].notes);
	const takes = $derived(notes[note]);
	const summary = $derived(guideSummary(notes));
	const guided = $derived(note !== FREE);
	const target = $derived(guided ? midiToNoteName(note) : '');
	const hasResults = $derived((guided ? GUIDE : [FREE]).some(midi => notes[midi].some(Boolean)));
	const scope = scopeLifetime();
	const canReplay = $derived(typeof window !== 'undefined' && mayAccessTakes(page.data.degraded, page.data.user?.id ?? null));
	let owner = '';
	let audioDb: Promise<IDBDatabase> | undefined;
	let storageError = $state('');
	let replayError = $state(false);
	let pending = $state(0);

	/** Discard in-memory data if sign-out or account deletion precedes a cancelled navigation. */
	function retire(): void {
		stop();
		selector.stop();
		sets['soprano-sax'] = emptyComparison();
		sets['tenor-sax'] = emptyComparison();
		storageError = 'Account changed. Reload before saving new results.';
	}

	onMount(() => {
		if (scope.aborted) return retire();
		scope.addEventListener('abort', retire, { once: true });
		owner = getActiveUid();
		try { if (localStorage.getItem(hornKey) === 'tenor-sax') horn = 'tenor-sax'; } catch { /* Storage is optional. */ }
		for (const instrument of ['soprano-sax', 'tenor-sax'] as const) {
			ids.forEach((_, i) => {
				const name = load<string>(nameKey(instrument, i));
				if (typeof name === 'string') sets[instrument].names[i] = name.slice(0, 40);
				for (const midi of [...GUIDE, FREE]) {
					sets[instrument].notes[midi][i] = restoreResult(resultKey(instrument, i, midi));
				}
			});
		}
		if (!canReplay) return () => scope.removeEventListener('abort', retire);
		let closed = false;
		audioDb = openSpectrumAudio(owner);
		void audioDb.then(async db => {
			if (closed) return db.close();
			const clips = await readClips(db);
			if (closed || !canReplay || scope.aborted || owner !== getActiveUid()) return;
			for (const instrument of ['soprano-sax', 'tenor-sax'] as const) {
				for (const midi of [...GUIDE, FREE]) {
					const group = sets[instrument].notes[midi];
					group.forEach((take, i) => {
						if (!take || take.samples.length) return;
						const key = resultKey(instrument, i, midi);
						const restored = restoreResult(key, clips.get(key));
						if (restored?.samples.length) group[i] = restored;
					});
				}
			}
		}).catch(() => { replayError = true; });
		return () => {
			scope.removeEventListener('abort', retire);
			closed = true;
			void audioDb?.then(db => db.close()).catch(() => {});
		};
	});

	/** Save names independently, including edits made after playing. */
	function rename(i: number, name: string): void {
		names[i] = name;
		if (scope.aborted || owner !== getActiveUid() || !saveName(nameKey(horn, i), name)) storageError = 'Name could not be saved. Export your results before leaving.';
	}

	/** Browse a completed note or start a set from a particular register. */
	function selectNote(midi: number): void {
		if (active !== -1) return;
		stop();
		note = midi;
	}

	/** Each horn has its own takes and labels. Practice settings stay independent. */
	function switchHorn(next: SpectrumHorn): void {
		if (horn === next) return;
		stop();
		horn = next;
		try { localStorage.setItem(hornKey, next); } catch { /* This tab only. */ }
	}
	let practice = $state(false);
	let listening = $state(false);
	let tracker = new WarmthTracker();
	let reading = $state.raw<WarmthReading | null>(null);
	let reference = $state.raw<WarmthReading | null>(null);
	let active = $state(-1);
	let playing = $state(-1);
	let message = $state('');
	let error = $state('');
	let progress = $state(0);
	let lamps = $state(0);
	let live = $state.raw<{ db: number[]; binHz: number } | null>(null);
	let controller: AbortController | undefined;
	let input = $state<SpectrumInput>({ deviceId: '', channel: 1 });
	let selector: MicSelector;
	let guide = $state<HTMLDivElement>();

	const slots = $derived(ids.map((id, i) => ({ id, take: takes[i] })));
	const results = $derived(takes.flatMap((take, i) => take ? [{ take, i }] : []));
	const warning = $derived(comparisonWarning(results.map(r => r.take)));
	const ordered = $derived([...results].sort((a, b) => b.take.warmth - a.take.warmth));
	const order = $derived(ordered.map((r, j) => {
		const tie = j && Math.round(r.take.warmth) === Math.round(ordered[j - 1].take.warmth);
		return (j ? (tie ? ' = ' : ' → ') : '') + ids[r.i];
	}).join(''));
	const traces = $derived(ids.flatMap((id, i) => {
		const trace = active === i && live?.db.length ? live : takes[i];
		return trace ? [{ id, db: trace.db, binHz: trace.binHz }] : [];
	}));

	/** Show the selected horn’s written octave. */
	function written(hz: number): string {
		return writtenNote(hz, horn);
	}

	/** Export one row per measured note without embedding replay audio. */
	function measurements(): string {
		const rows = ['Slot,Mouthpiece,Written note,Pitch (Hz),Input (dBFS),Centroid (Hz),Energy above 2.5 kHz (%),First three harmonics (%),Warmth (0-100)'];
		for (const midi of guided ? GUIDE : [FREE]) {
			const entries = guided ? notes[midi].flatMap((take, i) => take ? [{ take, i }] : []) : ordered;
			for (const { i, take } of entries) {
				const name = names[i].trim().replace(/^[=+@-]/, "'$&").replaceAll('"', '""');
				rows.push([ids[i], '"' + name + '"', written(take.hz), take.hz.toFixed(1), take.levelDb.toFixed(1),
					Math.round(take.centroid), take.highPercent.toFixed(2), take.lowPercent.toFixed(2), Math.round(take.warmth)].join(','));
			}
		}
		return 'data:text/csv;charset=utf-8,' + encodeURIComponent(rows.join('\r\n'));
	}

	/** Invalidate pending results and release active audio resources. */
	function stop(): void {
		controller?.abort();
		controller = undefined;
		playing = active = -1;
		progress = lamps = 0;
		listening = false;
		reading = reference = null;
		live = null;
		message = error = '';
	}

	onDestroy(stop);

	/** Leave the three comparison slots intact while practising. */
	function changeMode(next: boolean): void {
		if (practice === next) return;
		selector.stop();
		stop();
		practice = next;
	}

	/** The player can anchor the comparison at any steady point in a long tone. */
	function setReference(): void {
		if (!reading) return;
		tracker.reference = reference = reading;
		message = tracker.compare(reading);
	}

	/** Update the gauge until the player stops, changes mode or leaves the page. */
	async function listen(): Promise<void> {
		selector.stop();
		stop();
		const { signal } = controller = new AbortController();
		tracker = new WarmthTracker();
		listening = true;
		message = 'Opening microphone…';
		try {
			let started: number | undefined;
			await monitorSpectrum(input, horn, signal, settings => selector.opened(settings), (reader, tone, now) => {
				lamps = litSegments(20 * Math.log10(reader.peak));
				live = { db: reader.db, binHz: reader.binHz };
				reading = tracker.update(tone, now);
				reference = tracker.reference;
				started ??= now;
				message = reader.quiet && now - started < READY_MS ? 'Play when ready'
					: reading ? tracker.compare(reading) : reader.feedback || 'Keep holding…';
			});
		} catch (reason) {
			if (signal.aborted) return;
			stop();
			error = reason instanceof Error ? reason.message : 'Could not start live tone.';
		}
	}

	/** Commit only a completed take or an explicit clear. */
	function replace(i: number, midi: number, next: SpectrumTake | null): void {
		notes[midi][i] = next;
		const key = resultKey(horn, i, midi);
		try {
			if (scope.aborted || owner !== getActiveUid()) throw new Error('Account changed');
			const clip = saveResult(key, next);
			if (canReplay && audioDb) {
				pending++;
				void audioDb.then(db => writeClip(db, owner, key, clip))
					.catch(() => { replayError = true; })
					.finally(() => { pending--; });
			}
		} catch {
			storageError = 'Changes could not be saved. Export your results before leaving.';
		}
	}

	/** Continue a partial set without replacing the note currently on display. */
	function resume(i: number): void {
		const missing = GUIDE.find(midi => !notes[midi][i]);
		if (!missing) return;
		note = missing;
		void capture(i);
	}

	/** A new slot advances hands-free. Import and retake affect only the selected note. */
	async function capture(i: number, file?: File): Promise<void> {
		selector.stop();
		stop();
		const { signal } = controller = new AbortController();
		active = i;
		message = file ? 'Reading clip…' : 'Opening microphone…';
		try {
			if (file) {
				const take = await importSpectrum(file, horn, signal, note);
				if (!signal.aborted) replace(i, note, take);
			} else {
				if (guided && guide && guide.getBoundingClientRect().top < 0) guide.scrollIntoView({ block: 'start' });
				const plan = capturePlan(notes, i, note);
				let step = 0;
				await recordSpectrum(input, horn, signal, settings => selector.opened(settings), (reader, elapsed) => {
					lamps = litSegments(20 * Math.log10(reader.peak));
					progress = reader.progress;
					live = { db: reader.db, binHz: reader.binHz };
					const cue = guided ? 'Play ' + target : 'Play one steady note';
					const previous = step > 0 && reader.hz && written(reader.hz) === midiToNoteName(plan[step - 1]);
					message = reader.overload ? reader.feedback
						: previous && elapsed < 1200 ? cue + ' when ready'
						: reader.offTarget ? 'Heard ' + written(reader.hz) + ' · ' + cue
						: reader.hz ? written(reader.hz) + ' · Keep holding…'
						: elapsed < READY_MS && (reader.quiet || !reader.feedback) ? cue + ' when ready'
						: reader.feedback || cue;
				}, {
					notes: plan,
					/** Commit each pitch before advancing so Cancel loses only the current note. */
					completed(midi, take) {
						if (signal.aborted) return;
						replace(i, midi, take);
						if (++step < plan.length) note = plan[step];
					}
				});
				if (signal.aborted) return;
				if (plan.length > 1) {
					stop();
					note = GUIDE[0];
					message = ids[i] + ' · All five notes captured';
					return;
				}
			}
			if (signal.aborted) return;
			stop();
			message = ids[i] + ' captured · ' + written(notes[note][i]!.hz);
		} catch (reason) {
			if (signal.aborted) return;
			stop();
			error = reason instanceof Error && !(reason instanceof DOMException) ? reason.message : 'Audio unavailable. Try another browser or clip.';
		}
	}

	/** Play one matched excerpt at a time through the shared Master. */
	async function replay(i: number, take: SpectrumTake): Promise<void> {
		selector.stop();
		const previous = playing;
		stop();
		if (previous === i) return;
		const { signal } = controller = new AbortController();
		playing = i;
		try {
			await playRecordedTake(audition(take), signal);
		} catch {
			if (!signal.aborted) error = 'Playback unavailable. Check your audio output.';
		} finally {
			if (!signal.aborted) playing = -1;
		}
	}
</script>

<svelte:window onpagehide={stop} />
<SeoHead title="Mouthpiece spectrum — Mankunku" description="Compare the warmth of three soprano or tenor sax mouthpieces and practise long tones with live spectrum feedback." />

<div class="spectrum">
	<StudioPage title="Mouthpiece spectrum"
		context={practice ? 'Hold one note at a steady volume. Watch how the warmth changes as you adjust your tone.'
			: guided ? 'Name a mouthpiece, press Record once and follow the five written notes. Hold each for two seconds.'
			: 'Hold the same note for two seconds on each mouthpiece. Keep the reed, volume and mic distance the same.'}>
		{#snippet actions()}
			<div class="horn" role="group" aria-label="Saxophone">
				<button aria-pressed={horn === 'soprano-sax'} onclick={() => switchHorn('soprano-sax')}>Soprano</button>
				<button aria-pressed={horn === 'tenor-sax'} onclick={() => switchHorn('tenor-sax')}>Tenor</button>
			</div>
		{/snippet}
		<div class="studio-panel desk">
			<div class="input-strip">
				<div class="modes" role="group" aria-label="Spectrum mode">
					<button aria-pressed={!practice} onclick={() => changeMode(false)}>Compare</button>
					<button aria-pressed={practice} onclick={() => changeMode(true)}>Live tone</button>
				</div>
				<div class="devices"><MicSelector bind:this={selector} bind:input disabled={active !== -1 || listening} oncheck={stop} /></div>
			</div>
			{#if practice}
				<section class="practice" aria-label="Long tone practice">
					<div class="controls">
						<button class="record" onclick={listening ? stop : listen}>
							<span class={["dot", { running: listening }]}></span>{listening ? 'Stop listening' : 'Start listening'}
						</button>
						<button disabled={!reading} onclick={setReference}>Set reference</button>
					</div>
					<WarmthGauge {reading} {reference} {message} note={reading ? written(reading.hz) : ''} />
					{#if listening}
						<div class="meter" role="meter" aria-label="Mic level" aria-valuenow={lamps} aria-valuemin="0" aria-valuemax="12">
							{#each MIC_SEGMENT_FLOORS as floor, j (floor)}<i class={{ on: j < lamps }}></i>{/each}
						</div>
					{/if}
				</section>
				<SpectrumPlot practice traces={live?.db.length ? [{ id: 'A', ...live }] : []} />
			{:else}
				<div class="guide" bind:this={guide}>
					<div class="cue" aria-live="polite">
						{#if guided}
							<span class="studio-label">{active >= 0 ? (names[active] || 'Mouthpiece ' + ids[active]) : 'Written note'}</span>
							<strong>{active >= 0 ? 'Play ' : ''}{target}</strong>
						{:else}
							<strong>Any note</strong>
						{/if}
					</div>
					<div class="steps" role="group" aria-label="Written notes">
						{#each GUIDE as midi (midi)}
							<button aria-pressed={note === midi} disabled={active !== -1} onclick={() => selectNote(midi)}
								aria-label={midiToNoteName(midi)}>
								{midiToNoteName(midi)}
								<span class="marks" aria-hidden="true">
									{#each ids as id, i (id)}
										<span style:background={notes[midi][i] ? 'var(--ink-' + id + ')' : 'var(--studio-border)'}></span>
									{/each}
								</span>
							</button>
						{/each}
						<button class="free" aria-pressed={!guided} disabled={active !== -1} onclick={() => selectNote(FREE)}>Any note</button>
					</div>
					{#if hasResults && active === -1}
						<a download={guided ? 'mouthpieces-' + horn + '.csv' : 'mouthpieces-' + written(ordered[0].take.hz) + '.csv'} href={measurements()}>Save CSV ↓</a>
					{/if}
				</div>
				<section class="sources" aria-label="Mouthpieces">
					{#each slots as { id, take }, i (id)}
						<div class="slot" style:--ink="var(--ink-{id})">
							<div class="name">
								<span class="letter">{id}</span>
								<input aria-label="Mouthpiece {id} name" maxlength="40" placeholder="Mouthpiece {id}" value={names[i]} oninput={event => rename(i, event.currentTarget.value)} />
								{#if guided && take && summary.counts[i] < GUIDE.length && active === -1}
									<button class="resume" aria-label="Resume {id}" onclick={() => resume(i)}>Resume {summary.counts[i]}/5</button>
								{:else if guided}
									<span class="count">{summary.counts[i]}/5</span>
								{/if}
								{#if take}
									<button class="clear" aria-label="Clear {id}" title="Clear take" disabled={active !== -1}
										onclick={() => { stop(); replace(i, note, null); }}>×</button>
								{/if}
							</div>
							{#if active === i}
								<div class="controls">
									<button class="record" onclick={stop}>Cancel</button>
									{#if live}
										<div class="meter" role="meter" aria-label="Mic level" aria-valuenow={lamps} aria-valuemin="0" aria-valuemax="12">
											{#each MIC_SEGMENT_FLOORS as floor, j (floor)}
												<i class={{ on: j < lamps }}></i>
											{/each}
										</div>
									{/if}
								</div>
								<div class="progress"><span style:width="{progress * 100}%"></span></div>
								<span class="status" role="status">{message}</span>
							{:else}
								<div class="controls">
									<button class="record" aria-label="{take ? 'Retake' : 'Record'} {id}" disabled={active !== -1} onclick={() => capture(i)}>
										<span class="dot"></span>{take ? 'Retake' : 'Record'}
									</button>
									<input bind:this={fileInputs[i]} type="file" accept="audio/*" aria-label="Audio file {id}" hidden disabled={active !== -1}
										onchange={event => {
											const file = event.currentTarget.files?.[0];
											event.currentTarget.value = '';
											if (file) void capture(i, file);
										}} />
									<button aria-label="Import {id}" disabled={active !== -1} onclick={() => fileInputs[i].click()}>
										<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
											<path d="M10 13V2m-5 5 5-5 5 5M3 12v5h14v-5" />
										</svg>Import
									</button>
									{#if take?.samples.length}
										<button class="play" aria-label="{playing === i ? 'Stop' : 'Play'} {id}" disabled={active !== -1} onclick={() => replay(i, take)}>
											<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
												<path d={playing === i ? 'M1 1h10v10H1Z' : 'M2 0L12 6L2 12Z'} />
											</svg>{playing === i ? 'Stop' : 'Play'}
										</button>
									{/if}
								</div>
								{#if take}
									<span class="reading">{written(take.hz)} · {Math.round(take.hz)} Hz · {Math.round(take.levelDb)} dBFS{#if take.label}<br />{take.label}{/if}</span>
								{/if}
							{/if}
						</div>
					{/each}
				</section>

				<div class="analysis">
					<SpectrumPlot {traces} />
					<section class="comparison" aria-label="Brightness comparison">
						{#if guided && (summary.averages.length || summary.warning)}
							<div class="overall">
								<strong>Five-note average</strong>
								{#each summary.averages as row (row.i)}
									<span style:--ink="var(--ink-{ids[row.i]})"><b>{ids[row.i]}</b>{names[row.i]} {row.warmth}</span>
								{/each}
								{#if summary.warning}<p class="warning">{summary.warning}</p>{/if}
							</div>
						{/if}
						<h2>Warmer <span aria-hidden="true"></span> Brighter</h2>
						{#if warning}
							<p class="warning" role="status">{warning}</p>
						{:else if results.length < 2}
							<p>Capture {results.length ? 'one more mouthpiece' : 'at least two mouthpieces'} to compare brightness.</p>
						{:else}
							<div class="summary">
								<p role="status"><strong>{order}</strong> by warmth score</p>
							</div>
						{/if}
						{#if results.length}
							<div class="result labels"><span>Mouthpiece</span><span>Warmth / 100</span><span>Centroid</span><span>Above 2.5 kHz</span></div>
							{#each warning ? results : ordered as { i, take } (i)}
								<div class="result" style:--ink="var(--ink-{ids[i]})">
									<div><b>{ids[i]}</b> {names[i]}</div>
									<div class="value">
										{#if !warning}<div class="track"><span style:width="{take.warmth}%"></span></div>{/if}
										<strong>{Math.round(take.warmth)}</strong>
									</div>
									<span>{Math.round(take.centroid)} Hz</span>
									<span>{take.highPercent > 0 && take.highPercent < 0.05 ? '<0.1' : take.highPercent.toFixed(1)}%</span>
								</div>
							{/each}
						{/if}
					</section>
				</div>
			{/if}
			{#if error}<p role="alert">{error}</p>{/if}
			{#if storageError}<p role="alert">{storageError}</p>{/if}
			{#if active < 0 && !practice}<span class="sr-only" role="status">{message}</span>{/if}
		</div>
		<footer>
			<details>
				<summary>How warmth works</summary>
				<p>Higher scores mean a warmer spectral balance. Up to 45 points come from a lower centroid relative to the note, 30 from less energy above 2.5 kHz and 25 from energy around the first three harmonics. Compare the same note at the same volume.</p>
				{#if practice}
					<p>Hold a note until the reference appears. The dot moves left as the score rises toward 100 (warmer) and right as it falls toward 0 (brighter). The line marks your reference. The graph and score both average the last half second. Use Set reference to start from your current tone. A new note sets a new reference. Live tone uses your chosen input without saving audio.</p>
				{:else}
					<p>Each note button shows one mark per mouthpiece. Record fills missing notes automatically. Select a note to retake or clear just that pitch. Any note keeps a separate comparison. The overall score weights each of the five notes equally. Import reads the first steady note in the left channel of a short clip (30 seconds or less). Use the same mic and recording settings each time.</p>
					<p>Each line peaks at 0 dB. Tap its letter above the graph to highlight it. The centroid is the average frequency weighted by amplitude from {horn === 'tenor-sax' ? 60 : 100} Hz to 10 kHz. More energy in upper harmonics often sounds brighter. The percentage shows how much energy falls above 2.5 kHz.</p>
					<p>Listen to the level-matched clips as well. Warmth is subjective, and small differences can come from how you play. Repeat on low and high notes before deciding.</p>
				{/if}
			</details>
			<p class="studio-caption">
				{#if practice}Live tone saves no audio.
				{:else if pending}Saving locally…
				{:else if !storageError}Names and results saved in this browser.
					{#if replayError || !canReplay}Replay available only until you leave.
					{:else if page.data.user}Clips saved locally for this account.
					{:else}Guest replay stays in this tab.{/if}
				{/if}
			</p>
		</footer>
	</StudioPage>
</div>

<style>
	.spectrum {
		--trace-A: var(--color-meter-signal);
		--trace-B: #f4bc64;
		--trace-C: #b9a6ff;
		--ink-A: var(--trace-A);
		--ink-B: var(--trace-B);
		--ink-C: var(--trace-C);
		max-width: 1150px;
		margin: auto;
	}
	:global(:root.light) .spectrum {
		--ink-A: #066e64;
		--ink-B: #86500b;
		--ink-C: #6744a4;
	}
	.desk {
		--rule: color-mix(in srgb, var(--studio-border) 65%, transparent);
		display: grid;
		grid-template-columns: minmax(292px, 31%) minmax(0, 1fr);
		gap: 12px 30px;
	}
	.horn { display: flex; gap: 4px; padding: 4px; border-radius: 7px; background: var(--studio-well); }
	.horn button { padding-inline: 16px; border-color: transparent; color: var(--studio-muted); }
	.horn button[aria-pressed=true] { background: var(--studio-panel-highlight); color: var(--studio-text); border-color: var(--studio-border); }
	.horn button:hover { color: var(--studio-text); }
	.practice { --ink: var(--ink-A); min-width: 0; padding: 10px 0; }
	.practice .controls { flex-wrap: wrap; justify-content: center; margin-bottom: 18px; }
	.practice .meter { margin: 6px auto 0; width: min(160px, 100%); }
	.practice .meter i { flex: 1; height: 8px; }
	.dot.running { border-radius: 1px; }
	.modes { display: flex; gap: 4px; }
	.modes button { border: none; background: transparent; color: var(--studio-muted); border-radius: 0; border-bottom: 2px solid transparent; font-size: 15px; }
	.modes button[aria-pressed=true] { border-color: var(--ink-A); color: var(--studio-text); }
	.devices { flex: 1 1 470px; min-width: 0; }
	.input-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 14px 32px; grid-column: 1/-1; padding-bottom: 16px; border-bottom: 1px solid var(--rule); }
	.reading { overflow-wrap: anywhere; }
	.guide { scroll-margin-top: 64px; grid-column: 1/-1; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; padding-bottom: 12px; border-bottom: 1px solid var(--rule); }
	.cue { display: flex; flex: 0 1 29%; align-items: center; gap: 14px; justify-content: space-between; min-width: 240px; }
	.cue span { overflow-wrap: anywhere; }
	.cue strong { font: 500 clamp(30px, 3vw, 44px)/1 var(--font-display); white-space: nowrap; }
	.steps { display: flex; gap: 6px; flex: 1 1 385px; }
	.steps button { flex: 1; flex-direction: column; font-size: 19px; min-height: 52px; padding: 6px; }
	.steps button[aria-pressed=true] { color: var(--ink-A); background: color-mix(in srgb, var(--ink-A) 10%, var(--studio-well)); border-color: var(--ink-A); opacity: 1; }
	.steps .free { font-size: 13px; min-width: 80px; }
	.marks { display: flex; gap: 4px; }
	.marks span { height: 5px; width: 5px; border-radius: 50%; }
	.name .resume { color: var(--ink); padding: 3px 6px; font-size: 13px; white-space: nowrap; }
	.count { color: var(--studio-muted); font-size: 13px; white-space: nowrap; }
	.overall { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: baseline; font-size: 15px; border-bottom: 1px solid var(--rule); padding-bottom: 12px; margin-bottom: 12px; overflow-wrap: anywhere; }
	.sources { display: flex; flex-direction: column; }
	.slot {
		display: flex;
		flex: 1;
		flex-direction: column;
		justify-content: center;
		padding: 18px 0;
		gap: 12px;
	}
	.slot + .slot { border-top: 1px solid var(--rule); }
	.name, .controls, button, .meter, h2, footer { display: flex; align-items: center; }
	.name { gap: 12px; }
	.letter {
		font: 500 28px/1 var(--font-display);
		color: var(--ink);
		width: 26px;
		text-align: center;
	}
	input:not([type=file]) {
		min-width: 0;
		flex: 1;
		padding: 5px 0;
		color: var(--studio-text);
		font-size: 16px;
		border-bottom: 1px solid var(--rule);
	}
	input::placeholder { color: var(--studio-muted); }
	input:hover, input:focus { border-color: var(--ink); }
	.controls { gap: 6px; }
	button {
		gap: 7px;
		justify-content: center;
		min-height: 40px;
		padding: 6px 11px;
		background: var(--studio-well);
		color: var(--studio-text);
		border: 1px solid var(--rule);
		border-radius: 5px;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	button:hover:enabled { border-color: var(--ink); }
	button:disabled { opacity: 0.55; cursor: default; }
	.record { background: color-mix(in srgb, var(--ink) 10%, var(--studio-well)); padding-inline: 16px; }
	.dot { width: 9px; height: 9px; background: var(--ink); border-radius: 100%; }
	.play { color: var(--ink); }
	.clear { font: 20px/1 sans-serif; border: none; background: transparent; color: var(--studio-muted); }
	.clear:hover { color: var(--color-meter-limit-text); }
	.reading, .status { color: var(--studio-muted); font-size: 13px; font-variant-numeric: tabular-nums; }
	.status { color: var(--ink); }
	.meter { background: var(--color-meter-well); padding: 5px; border-radius: 3px; gap: 3px; margin-left: 8px; }
	i { width: 5px; height: 12px; border-radius: 1px; background: var(--color-meter-off); }
	i.on { background: var(--color-meter-signal); }
	i.on:last-child { background: var(--color-meter-limit); }
	.track, .progress { height: 5px; border-radius: 1px; background: var(--studio-well); }
	.track span, .progress span { display: block; height: 100%; border-radius: inherit; background: var(--ink); }
	.analysis { display: grid; grid-template-rows: 1fr auto; gap: 18px; min-width: 0; }
	h2 { gap: 14px; font: 500 20px var(--font-display); }
	h2 span {
		flex: 1;
		height: 6px;
		background: linear-gradient(to right, #b97d4b, #f6d997, #a8dbef);
		mask-image: repeating-linear-gradient(to right, black 0 3px, transparent 3px 6px);
	}
	.comparison p { margin-top: 8px; color: var(--studio-muted); font-size: 13px; }
	.summary { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px; }
	.summary strong { color: var(--studio-text); margin-right: 3px; }
	.guide a { color: var(--studio-accent-text); font-size: 13px; text-decoration: underline; text-underline-offset: 3px; }
	.comparison p.warning, [role=alert] { color: var(--color-meter-limit-text); }
	[role=alert] { grid-column: 1/-1; }
	.result {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(85px, 1.4fr) 83px 95px;
		align-items: center;
		gap: 16px;
		padding: 7px 0;
		border-top: 1px solid var(--rule);
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.labels { font-size: 12px; color: var(--studio-muted); margin-top: 6px; border: none; }
	.result > :first-child { text-align: left; overflow-wrap: anywhere; }
	b { color: var(--ink); margin-right: 5px; }
	.value { align-items: center; gap: 12px; white-space: nowrap; }
	.value strong { color: var(--ink); font-size: 18px; }
	.value { display: grid; grid-template-columns: minmax(0, 1fr) 32px; }
	footer { margin-top: 18px; gap: 12px 24px; align-items: baseline; flex-wrap: wrap; justify-content: space-between; }
	details { max-width: 650px; flex: 1 1 300px; }
	summary { cursor: pointer; font-weight: 600; }
	details p { margin: 10px 0; color: var(--studio-muted); }
	@media (max-width: 920px) {
		.desk { grid-template-columns: minmax(0, 1fr); }
		.slot { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; padding: 12px 0; }
		.controls { justify-content: end; }
	}
	@media (max-width: 630px) {
		.cue { flex: 1 1 auto; min-width: 0; }
		.guide { gap: 10px; }
		.steps { order: 1; flex: 1 0 100%; gap: 3px; }
		.steps button { font-size: 16px; padding: 3px; min-width: 0; }
		.steps .free { min-width: 42px; font-size: 12px; }
		.marks { gap: 2px; }
		.slot { display: flex; align-items: stretch; gap: 8px; }
		.controls { justify-content: start; }
		.controls button { flex: 1; padding-inline: 5px; }
		.letter { font-size: 23px; }
		.result { grid-template-columns: minmax(0, 1fr) 48px 55px 62px; gap: 4px; font-size: 13px; }
		.labels { font-size: 11px; }
		.track { display: none; }
		.value { display: block; }
	}
</style>
