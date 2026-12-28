<script lang="ts">
	import { onMount } from 'svelte';
	import type { ListeningSnapshot } from '$lib/musicality/listening-player';
	import type { DrumSpaceCondition, DrumSpaceDecision } from '$lib/musicality/drum-space-trial';
	import type { ListeningMark, ListeningVerdict } from '$lib/musicality/listening-feedback';

	import type { ReplyTiming } from '$lib/musicality/snare-reply-trial';

	type Pass = 'A' | 'B';
	const mixNote = 'The mixer levels differed during these listens.';
	const passes = ['A', 'B'] as const;
	let { timing = false, snapshot, play, stop, save }: {
		timing?: boolean;
		snapshot: ListeningSnapshot;
		play: (condition: DrumSpaceCondition | ReplyTiming) => Promise<void>;
		stop: () => void;
		save: (take: ListeningSnapshot, note: string, marks: ListeningMark[], rating: ListeningVerdict) => boolean;
	} = $props();
	let responsive = $state<Pass>('A');
	let active = $state<Pass | null>(null);
	let heard = $state.raw<Partial<Record<Pass, ListeningSnapshot>>>({});
	let marks = $state<{ pass: Pass; barIndex: number; elapsedBeats: number; note: string }[]>([]);
	let vote = $state('');
	let revealed = $state(false);
	let stored = $state(false);
	const busy = $derived(snapshot.status === 'playing' || snapshot.status === 'loading');
	onMount(() => { responsive = crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? 'A' : 'B'; });
	$effect(() => {
		if (active && snapshot.status === 'completed') {
			if (!revealed) heard = { ...heard, [active]: snapshot };
			active = null;
		}
	});
	const differentMix = $derived.by(() => {
		const a = heard.A, b = heard.B;
		if (!a?.params || !b?.params) return false;
		const first = a.params.mix, second = b.params.mix;
		return a.monitoring?.adjusted || b.monitoring?.adjusted || a.params.volume !== b.params.volume ||
			Object.keys(first).some(key => first[key as keyof typeof first] !== second[key as keyof typeof second]);
	});
	const decisions = $derived.by((): readonly DrumSpaceDecision[] => {
		const p = heard[responsive]?.provenance;
		return p?.engine === 'causal-rolling' ? p.drumSpace ?? [] : [];
	});
	function snareCount(pass: Pass, bar: number) {
		return heard[pass]?.generated?.drumEvents.filter(e => e.drum === 'snare' && e.role === 'commentary' && Math.floor(e.absBeat / 4) === bar).length ?? 0;
	}
	async function listen(pass: Pass) {
		active = pass;
		const primary = pass === responsive;
		await play(timing ? (primary ? 'first-breath' : 'one-bar-later') : (primary ? 'listening' : 'withheld'));
	}
	function mark() {
		if (active && snapshot.barIndex !== null && marks.length < 50) marks.push({
			pass: active, barIndex: snapshot.barIndex, elapsedBeats: snapshot.elapsedBeats, note: ''
		});
	}
	function reveal() {
		const take = heard[responsive];
		if (!take || !heard.A || !heard.B || !vote || busy) return;
		const evidence = decisions.map(d => 'Bars ' + d.sourceBars.map(n => n + 1).join('–') + ' had ' +
			d.attacks.join(' and ') + ' attacks. Bar ' + (d.responseBar + 1) + ' omitted ' +
			d.strokes.map(s => s.drum + ' on beat ' + (s.absBeat % 4 + 1)).join(', ') + '.').join(' ');
		const replySummary = 'Rhythm Changes snare timing. First breath (0.62 beats after the written release): ' + responsive + '. One bar later (4.62 beats): ' +
			(responsive === 'A' ? 'B' : 'A') + '. Preference: ' + vote + '.';
		const summary = (timing ? replySummary : 'Blind Blues drum trial. Preference: ' + vote + '. Responsive pass: ' + responsive + '. ' +
			(evidence || 'No optional strokes were omitted.')) + (differentMix ? ' ' + mixNote : '');
		stored = save(take, summary, marks.map(m => ({ barIndex: m.barIndex, elapsedBeats: m.elapsedBeats, note: 'Pass ' + m.pass + '. ' + m.note })),
			vote === responsive ? 'promising' : vote === 'A' || vote === 'B' ? 'needs-work' : 'unsure');
		revealed = true;
	}
</script>

<section aria-label="Blind drum listening trial">
	{#if timing}
		<h2>When does the snare answer the sax?</h2>
		<p>Follow the run in <strong>bar 2</strong>. The sax stops on beat two of <strong>bar 3</strong>. Listen for two snare taps in that first breath or one bar later. Which sounds like a reply?</p>
	{:else}
	<h2>Listen for the snare in bar 5</h2>
	<p>Follow the sax run in <strong>bars 2–3</strong>. In <strong>bar 5</strong>, the sax holds a note and the piano leaves space. Count “one, two, <strong>three</strong>, four-<strong>and</strong>.” Do you hear two snare taps in the gap, or does the cymbal carry you into the next bar?</p>
	{/if}
	<div class="controls">
		{#each passes as pass}
			<button class="listen" disabled={busy} onclick={() => listen(pass)}>{heard[pass] ? 'Replay' : 'Listen to'} {pass}</button>
		{/each}
		{#if busy}<button onclick={stop}>Stop</button>{/if}
		{#if !revealed}<button disabled={!active || snapshot.status !== 'playing' || snapshot.barIndex === null || marks.length >= 50} onclick={mark}>Mark moment</button>{/if}
		<small role="status">{busy && active ? (snapshot.status === 'loading' ? 'Loading pass ' + active : 'Pass ' + active + ' · Bar ' + ((snapshot.barIndex ?? 0) + 1)) : heard.A && heard.B ? 'Both passes heard' : heard.A ? 'Pass A heard' : heard.B ? 'Pass B heard' : timing ? 'Two 12-second passes' : 'Two 24-second passes'}</small>
	</div>
	{#each marks as mark}
		<label class="mark">Pass {mark.pass} · Bar {mark.barIndex + 1}<input aria-label={'Note for pass ' + mark.pass + ', bar ' + (mark.barIndex + 1)} bind:value={mark.note} disabled={revealed} maxlength="200" placeholder="What did you hear?" /></label>
	{/each}
	{#if differentMix}<p>{mixNote}{#if !revealed} You can replay both passes at your current levels.{/if}</p>{/if}
	{#if heard.A && heard.B && !revealed}
		<div class="controls">
			<label>My preference <select bind:value={vote} disabled={busy}><option value="">Choose…</option><option>A</option><option>B</option><option>Tie</option><option>Unsure</option></select></label>
			<button disabled={!vote || busy} onclick={reveal}>Save verdict and reveal</button>
		</div>
	{:else if revealed}
		<p data-testid="drum-space-reveal">{#if timing}<strong>Pass {responsive} answered in the first breath.</strong> The other pass played the same snare figure four beats later.
			{:else}<strong>Pass {responsive} used sax cues.</strong>
			{#each decisions as d}The listener heard {d.attacks[0]} and {d.attacks[1]} attacks in bars {d.sourceBars[0]+1} and {d.sourceBars[1]+1}. The drummer left out {d.strokes.length} {d.strokes.length === 1 ? 'stroke' : 'strokes'} in bar {d.responseBar+1}. Optional snare strokes in that bar: A {snareCount('A', d.responseBar)}, B {snareCount('B', d.responseBar)}. {/each}
			{#if !decisions.length}The drummer kept the original part on this take. {/if}{/if}
			Your choice was {vote}. {stored ? 'Saved in listening feedback.' : 'Browser storage was unavailable. Your verdict is visible for this visit.'}</p>
	{/if}
</section>

<style>
	section{margin:0 0 16px;border-left:3px solid var(--color-brass);padding:8px 14px;background:var(--color-bg-secondary);border-radius:3px}
	h2{margin:0;font:600 1.05rem/1.4 var(--font-display);color:var(--color-text)}
	p{margin:5px 0 9px;max-width:84ch;font-size:.9rem;line-height:1.45}
	.controls,.mark{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0}
	button,select,input{min-height:36px;padding:6px 10px;color:var(--color-text);background:var(--color-bg);border:1px solid var(--color-bg-tertiary);border-radius:4px}
	button{cursor:pointer}.listen{color:var(--color-brass);font-weight:600}button:disabled{opacity:.55;cursor:default}small,.mark{color:var(--color-text-secondary)}
</style>
