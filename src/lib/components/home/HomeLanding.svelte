<script lang="ts">
	import StudioPanel from '$lib/components/console/StudioPanel.svelte';
	import SelectorPad from '$lib/components/console/SelectorPad.svelte';
	import { getPage } from '$lib/docs/structure';
	let previewSide = $state('ear');
	const docTeasers = [
		'getting-started',
		'architecture/scoring-algorithm',
		'architecture/audio-pipeline',
		'architecture/tonality-system'
	]
		.map((slug) => {
			const doc = getPage(slug);
			return doc ? { slug, title: doc.title, blurb: doc.blurb ?? '' } : null;
		})
		.filter((doc) => doc !== null);
</script>

<div class="studio-desk landing-desk">
	<section class="landing-hero">
		<div>
			<h1>Develop your ear.<br />Build your<br /><em>vocabulary.</em></h1>
			<p class="landing-hero-copy">
				Play back a phrase on your instrument. Mankunku uses your microphone to score pitch and rhythm.
			</p>
			<div class="landing-actions" data-domain="ear-training">
				<a href="/ear-training" class="studio-action">Start practicing ↗︎</a><a
					href="#two-sides"
					class="studio-text-action">See how it works ↗︎</a
				>
			</div>
			<p class="landing-meta">Runs in your browser. No account needed to begin.</p>
		</div>
		<div class="studio-panel landing-preview">
			<SelectorPad
				ariaLabel="Practice preview"
				columns={2}
				value={previewSide}
				options={[
					{ value: 'ear', label: 'Ear Training' },
					{ value: 'vocabulary', label: 'Licks and Tricks' }
				]}
				onChange={(value) => (previewSide = value)}
			/>
			<div
				class="studio-well landing-screen"
				data-domain={previewSide === 'ear' ? 'ear-training' : 'neutral'}
				aria-live="polite"
			>
				<p class="studio-label">
					{previewSide === 'ear' ? 'Example phrase in D♭ major' : 'Example lick in D♭ major'}
				</p>
				<strong class="example-name">Fats Navarro · Wail</strong>
				<div class="landing-staff" role="img" aria-label="Three bars from Fats Navarro’s Wail in D-flat major"></div>
				{#if previewSide === 'vocabulary'}
					<p class="preview-explanation">
						A lick is a phrase you can repeat. A trick is a pattern you can vary.
					</p>
				{/if}
			</div>
		</div>
	</section>
	<section id="two-sides" class="landing-section">
		<div class="landing-pillars">
			<div id="ear-training" data-tour="side-a">
				<StudioPanel
					id="landing-ear"
					number="A"
					title="Ear Training"
					domain="ear-training"
				>
					<p>
						Listen to a phrase, then answer on your instrument. Mankunku listens through your
						microphone and gives you feedback on pitch and rhythm.
					</p>
					<p>
						Explore keys and scales with difficulty that adapts as you improve. In Progress,
						compare your pitch and rhythm scores and replay saved takes.
					</p>
					<a href="/ear-training" class="studio-action">Train your ear ↗︎</a>
				</StudioPanel>
			</div>
			<div id="vocabulary" data-tour="side-b">
				<StudioPanel id="landing-vocabulary" number="B" title="Licks and Tricks">
					<div class="landing-vocabulary-type">
						<h3 class="studio-label">Licks</h3>
						<p>Write or record a phrase, then practice it in different keys and at different tempos.</p>
						<a href="/licks" class="studio-text-action">Explore licks ↗︎</a>
					</div>
					<div class="landing-vocabulary-type">
						<h3 class="studio-label">Tricks</h3>
						<p>Practice enclosures and triad pairs. Vary the pattern over different chords.</p>
						<a href="/tricks" class="studio-text-action">Explore tricks ↗︎</a>
					</div>
				</StudioPanel>
			</div>
		</div>
	</section>
	<section id="tunes" class="landing-section landing-tunes">
		<div>
			<h2>Play over tunes</h2>
			<p>
				Follow the melody and chord changes through the whole tune. Transpose the chart for your
				instrument and play with a rhythm section that follows the changes.
			</p>
			<a href="/tunes" class="studio-text-action">Explore tunes ↗︎</a>
		</div>
		<div class="studio-panel landing-tune-demo">
			<p class="studio-label">Example · Major ii–V–I</p>
			<div class="studio-well landing-chords">
				{#each ['Dm7', 'G7', 'Cmaj7', 'Cmaj7'] as chord, i}<div>
						<small>0{i + 1}</small><strong>{chord}</strong><span aria-hidden="true"
							>／ ／ ／ ／</span
						>
					</div>{/each}
			</div>
			<div class="landing-cue">Mankunku suggests licks from your library that fit the chord changes.</div>
		</div>
	</section>
	<section class="landing-section landing-support">
		<div>
			<h2>Add your own music</h2>
			<p>
				Write a phrase or record one note at a time, then edit the transcription.
				Create a tune chart or import one from a file.
			</p>
			<div class="landing-chips">
				<span>iReal Pro</span><span>Band-in-a-Box</span><span>MuseScore</span><span>PDF</span>
			</div>
			<p class="landing-meta">
				Review the notes and chords after importing a PDF. The transcription may need corrections.
			</p>
			<p>Other musicians share licks you can save to your library.</p>
			<a href="/licks/community" class="studio-text-action">Browse community licks</a>
		</div>
		<div>
			<h2>Backing styles</h2>
			<p>Play with bass, comping and drums in swing, bossa nova, ballad or straight time.</p>
			<h2>Review your takes</h2>
			<p>
				Replay a take and compare pitch and rhythm scores. Repeat a difficult phrase or practice a weaker key.
			</p>
		</div>
	</section>
	<section id="getting-started" class="landing-section landing-support">
		<div>
			<h2>Getting started</h2>
			<div class="landing-actions" data-domain="ear-training">
				<a href="/ear-training" class="studio-action">Start practicing ↗︎</a><a
					href="/docs/getting-started"
					class="studio-text-action">Read the guide ↗︎</a
				>
			</div>
		</div>
		<div class="landing-faq">
			<details open>
				<summary>What do I need?</summary>
				<p>
					A browser, your instrument, and a microphone for listening exercises and scored practice.
					Headphones help keep playback out of the microphone. Pitch tracking is designed for one
					note at a time.
				</p>
			</details>
			<details>
				<summary>Do I need an account?</summary>
				<p>
					You can begin practicing without one. <a href="/auth">Sign in</a> to sync supported practice
					progress across devices and participate in the community.
				</p>
			</details>
			<details>
				<summary>How does community sharing work?</summary>
				<p>
					Licks and tunes you save while signed in are shared with the community by default.
				</p>
			</details>
		</div>
	</section>
	<section class="landing-section" aria-label="Documentation">
		<h2>Guides</h2>
		<div class="landing-docs">
			{#each docTeasers as doc}<a href="/docs/{doc.slug}" class="studio-well"
					><strong>{doc.title}</strong>
					<p>{doc.blurb}</p></a
				>{/each}
		</div>
	</section>
	<footer class="landing-footer">
		<div>
			<strong>MANKUNKU.</strong>
			<p class="studio-label">Yakhal’ Inkomo · Cry of the Bull</p>
			<p>Named in tribute to South African saxophonist Winston “Mankunku” Ngozi.</p>
		</div>
		<div>
			<a href="/docs/getting-started" class="studio-text-action">Getting-started guide ↗︎</a>
			<p>Free and open source.</p>
		</div>
	</footer>
</div>

<style>
	.landing-desk h1,
	.landing-desk h2,
	.landing-desk h3 {
		font-family: var(--font-display);
		font-weight: 500;
	}
	.landing-hero {
		display: grid;
		grid-template-columns: 1.05fr 1fr;
		gap: 64px;
		align-items: center;
		padding: 32px 0 52px;
	}
	h1 {
		font-size: clamp(42px, 5vw, 66px);
		line-height: 1.06;
		letter-spacing: -0.045em;
		margin: 0 0 22px;
	}
	h1 em {
		font-style: normal;
		color: var(--color-brass-soft);
	}
	:global(:root.light) h1 em {
		color: var(--color-brass);
	}
	.landing-hero-copy {
		color: var(--studio-muted);
		font-size: 15px;
		line-height: 1.8;
		max-width: 450px;
	}
	.landing-actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 20px;
		margin: 26px 0 18px;
	}
	.landing-meta {
		color: var(--studio-muted);
		font-size: 11px;
		line-height: 1.8;
		margin-top: 18px;
	}
	.landing-preview :global(.pad-btn) {
		min-height: 44px;
	}
	.landing-screen {
		margin-top: 18px;
		color: var(--studio-accent-text);
	}
	.example-name {
		display: block;
		font: 500 25px/1.25 var(--font-display);
		margin-top: 8px;
	}
	/* Static engraving keeps abcjs out of the landing page bundle. */
	.landing-staff {
		margin: 14px 0 4px;
		aspect-ratio: 605 / 99;
		background: currentColor;
		mask: url('./wail.svg') center / contain no-repeat;
	}
	.preview-explanation {
		margin-top: 16px;
		color: var(--studio-muted);
		font-size: 14px;
		line-height: 1.6;
	}
	.landing-chips {
		display: flex;
		gap: 7px;
		flex-wrap: wrap;
		margin-top: 16px;
	}
	.landing-chips span {
		padding: 6px 9px;
		border: 1px solid var(--studio-border);
		border-radius: 3px;
		background: var(--studio-panel);
		font-size: 11px;
	}
	.landing-section {
		padding: 44px 0;
		border-top: 1px solid var(--studio-border);
		scroll-margin-top: 78px;
	}
	.landing-section h2 {
		font-size: 42px;
		line-height: 1.15;
		letter-spacing: -0.025em;
		margin-bottom: 24px;
	}
	.landing-section p:not(.studio-label):not(.landing-meta) {
		color: var(--studio-muted);
		line-height: 1.8;
		margin-bottom: 16px;
	}
	.landing-pillars {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 24px;
	}
	.landing-pillars > div {
		min-width: 0;
		display: flex;
		scroll-margin-top: 24px;
	}
	.landing-pillars :global(.studio-panel) {
		width: 100%;
		display: flex;
		flex-direction: column;
	}
	.landing-pillars :global(.studio-panel-heading h2) {
		font-size: 28px;
	}
	.landing-pillars :global(.studio-panel-number) {
		font: 25px/44px var(--font-display);
		min-width: 40px;
	}
	.landing-pillars .studio-action {
		margin-top: auto;
		align-self: flex-start;
	}
	.landing-vocabulary-type + .landing-vocabulary-type {
		border-top: 1px solid var(--studio-border);
		padding-top: 18px;
		margin-top: 20px;
	}
	.landing-vocabulary-type h3.studio-label {
		font: 600 11px/1.5 system-ui;
		margin-bottom: 6px;
	}
	.landing-vocabulary-type p:not(.studio-label) {
		font-size: 14px;
		margin-bottom: 6px;
	}
	.landing-tunes {
		display: grid;
		grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
		gap: 60px;
		align-items: center;
	}
	.landing-chords {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		margin: 16px 0 20px;
		padding: 0;
	}
	.landing-chords > div {
		padding: 16px 10px;
		border-right: 1px solid var(--studio-border);
	}
	.landing-chords > div:last-child {
		border: 0;
	}
	.landing-chords small {
		color: var(--studio-muted);
		font-size: 10px;
	}
	.landing-chords strong {
		display: block;
		font: 23px var(--font-display);
		color: var(--color-brass-soft);
		margin: 16px 0;
	}
	:global(:root.light) .landing-chords strong {
		color: var(--color-brass);
	}
	.landing-chords span {
		font-size: 10px;
		color: var(--studio-muted);
		white-space: nowrap;
	}
	.landing-cue {
		border-left: 2px solid var(--color-brass);
		padding-left: 16px;
		font-size: 14px;
		line-height: 1.65;
		color: var(--studio-muted);
	}
	.landing-support {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 70px;
	}
	.landing-support h2 {
		font-size: 36px;
		margin-bottom: 16px;
	}
	.landing-support p + h2 {
		margin-top: 28px;
	}
	.landing-support .landing-meta {
		font-size: 13px;
		margin-bottom: 20px;
	}
	.landing-faq details {
		border-bottom: 1px solid var(--studio-border);
		padding: 0 0 18px;
		margin-bottom: 20px;
	}
	.landing-faq summary {
		min-height: 40px;
		cursor: pointer;
	}
	.landing-faq p {
		font-size: 13px;
	}
	.landing-faq a {
		text-decoration: underline;
	}
	.landing-docs {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 16px;
		margin-top: 20px;
	}
	.landing-docs strong {
		font: 19px var(--font-display);
	}
	.landing-docs p {
		font-size: 12px;
		margin-top: 12px;
	}
	.landing-footer {
		display: flex;
		justify-content: space-between;
		gap: 32px;
		padding: 40px 0 10px;
		border-top: 1px solid var(--studio-border);
	}
	.landing-footer strong {
		font: 28px var(--font-display);
	}
	.landing-footer p {
		font-size: 11px;
		color: var(--studio-muted);
		margin-top: 14px;
		max-width: 330px;
	}
	@media (max-width: 1100px) {
		.landing-hero {
			gap: 32px;
		}
		.landing-tunes,
		.landing-support {
			gap: 32px;
		}
		.landing-docs {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (max-width: 800px) {
		.landing-hero,
		.landing-tunes,
		.landing-support,
		.landing-pillars {
			grid-template-columns: 1fr;
		}
		.landing-hero {
			padding: 16px 0 36px;
		}
		.landing-hero-copy {
			max-width: 600px;
		}
		.landing-screen {
			padding: 14px;
		}
		.landing-section {
			padding: 32px 0;
		}
	}
	@media (max-width: 500px) {
		h1 {
			font-size: clamp(34px, 10vw, 44px);
		}
		.landing-section h2 {
			font-size: 34px;
		}
		.landing-chords strong {
			font-size: clamp(14px, 4.2vw, 18px);
		}
		.landing-chords > div {
			padding: 14px 4px;
		}
		.landing-chords span {
			font-size: clamp(7px, 1.8vw, 9px);
		}
		.landing-docs {
			grid-template-columns: 1fr;
		}
		.landing-footer {
			flex-direction: column;
		}
	}
</style>
