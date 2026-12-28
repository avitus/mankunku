<script lang="ts">
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import TuneSourceIcon from '$lib/components/tunes/TuneSourceIcon.svelte';
	import '$lib/components/tunes/tune-add-desk.css';
	const primary = [
		{ id: 'editor', name: 'Editor', detail: 'Enter the melody, chords and form by hand.', cta: 'Open the editor', href: '/tunes/editor' },
		{ id: 'musescore', name: 'MuseScore', detail: 'Import a score with its melody, changes, and form. Check the matched part and written pitch.', cta: 'Import from MuseScore', href: '/tunes/import/musescore' }
	] as const;
	const secondary = [
		{ id: 'pdf', name: 'PDF Upload', formats: 'PDF · Up to 10 MB', detail: 'Turn a lead sheet into a draft, then review it.', cta: 'Import a PDF', href: '/tunes/import/pdf' },
		{ id: 'ireal', name: 'iReal Pro', formats: 'irealb:// share link', detail: 'A song or playlist link. Chords and form.', cta: 'Import from iReal Pro', href: '/tunes/import/ireal' },
		{ id: 'biab', name: 'Band-in-a-Box', formats: 'SGU / MGU · MusicXML', detail: 'Your song’s changes and form. Check import notes.', cta: 'Import from Band-in-a-Box', href: '/tunes/import/biab' }
	] as const;
</script>

<svelte:head><title>Add Tunes — Mankunku</title></svelte:head>

<div class="tune-add-desk">
	<a class="ta-back" href="/tunes"><TuneSourceIcon name="back" size={14} />Your tunes</a>
	<StudioPage title="Add tunes">
		<section class="ta-panel ta-primary" aria-label="Create in Editor or import from MuseScore">
			{#each primary as method (method.id)}
				<article class="ta-bay">
					<div class="ta-bay-heading">
						<h2>{method.name}<span aria-hidden="true">.</span></h2>
						{#if method.id === 'musescore'}
							<span class="ta-format">MSCZ · MSCX</span>
							<span class="ta-recommended">Most reliable import</span>
						{/if}
					</div>
					<p>{method.detail}</p>
					<a class="ta-action" href={method.href}>{method.cta}<TuneSourceIcon name="arrow" size={16} /></a>
				</article>
			{/each}
		</section>
		<section class="ta-more" aria-label="More ways to add a tune">
			<header class="studio-label">More ways to add a tune</header>
			<div class="ta-panel ta-secondary">
				{#each secondary as method (method.id)}
					<article><span class="ta-method-icon"><TuneSourceIcon name={method.id} size={23} /></span><div><h3>{method.name}</h3><span class="ta-format">{method.formats}</span></div><p>{method.detail}</p><a class="ta-action ta-quiet" href={method.href}>{method.cta}<TuneSourceIcon name="arrow" size={16} /></a></article>
				{/each}
			</div>
		</section>
	</StudioPage>
</div>
