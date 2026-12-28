<script lang="ts">
	import { DOC_TREE } from '$lib/docs/structure';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
</script>

<SeoHead title="Documentation — Mankunku" description="How Mankunku works: practice guides, the scoring algorithm, the audio pipeline, the daily key system, and a glossary of jazz terms." />

<header class="docs-home-head"><h1>Documentation</h1></header>
<section id="first-steps" class="docs-start" aria-label="Start here">
	<div class="docs-section-top"><span class="docs-kicker">Start here</span></div>
	<div class="docs-start-grid">
		{#each DOC_TREE[0].pages as doc, i (doc.slug)}
			<a class="docs-feature" href={`/docs/${doc.slug}`} aria-labelledby={`guide-title-${i}`}>
				<h2 id={`guide-title-${i}`}>{doc.title}</h2><p>{doc.blurb}</p>
			</a>
		{/each}
	</div>
</section>
<div class="docs-directory">
	<div class="docs-section-top"><span class="docs-kicker">Browse by topic</span></div>
	{#each DOC_TREE.slice(1) as section (section.title)}
		<section class="docs-directory-group" id={section.title.toLowerCase().replace(/\s+/g, '-')}>
			<div><h2>{section.title}</h2></div>
			<div>{#each section.pages as doc (doc.slug)}
				<a class="docs-directory-row" href={doc.href ?? `/docs/${doc.slug}`}><span><strong>{doc.title}</strong><small>{doc.blurb}</small></span><b aria-hidden="true">↗</b></a>
			{/each}</div>
		</section>
	{/each}
</div>
