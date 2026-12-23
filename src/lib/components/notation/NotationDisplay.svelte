<script lang="ts">
	import '$lib/notation/lead-sheet.css';
	import { melodySpacing, spaceSystems } from '$lib/notation/lead-sheet-dom';
	import { barBeatProgress } from '$lib/notation/bar-progress';
	import { settings } from '$lib/state/settings.svelte';
	import { tick, untrack } from 'svelte';
	import SectionLabelOverlay from './SectionLabelOverlay.svelte';
	import { drawDirectionLines } from '$lib/notation/direction-lines-dom';
	import { orientMelodyTies } from '$lib/notation/melody-ties-dom';
	import { sectionLabels } from '$lib/tunes/section-labels';
	import type { LabelBarTarget } from '$lib/notation/section-label-target';
	import { abcjsLoader, joinAbcjsLoad, type AbcjsModule } from '$lib/notation/abcjs-loader';
	import type { Snippet } from 'svelte';
	import type { Phrase } from '$lib/types/music';
	import type { Tune } from '$lib/types/tune';
	import type { InstrumentConfig } from '$lib/types/instruments';
	import { phraseToAbcWithMap, type NoteAnchor } from '$lib/music/notation';
	import {
		tuneToAbcWithMap,
		CHART_STAFF_WIDTH,
		type BarAnchor,
		type ChordSlotAnchor,
		type TuneAbcOptions
	} from '$lib/music/tune-notation';
	import type { GapAnchor } from '$lib/music/tune-notation';
	import {
		alignStackedEndingsInContainer,
		applyPrintedEndingBrackets,
		clearEndingChords,
		applyPrintedRepeatWings,
		type AppliedEndingAlignment
	} from '$lib/notation/ending-align-dom';
	import {
		barZones,
		chordZones,
		clipBarSpanX,
		type BarZone,
		type ChordZone
	} from '$lib/notation/chart-geometry';
	import { pickupFirstBeat, resolvePickupLength } from '$lib/music/pickup';
	import {
		buildFollowSystems,
		followOffsetPx as computeFollowOffset,
		svgCssScale
	} from '$lib/notation/follow-scroll';
	import {
		systemsFromVisualObj,
		toSystemLayouts,
		alignSystemLayouts,
		findVoiceItem,
		overlayBoxPct,
		formShape,
		resolveChartClick,
		chordKeyAction,
		bandGeometry,
		barHitRect,
		chordHitRect,
		chordSymbolDeltas,
		chordHorizontalNudges,
		partLabelDelta,
		pickupPartLabelDx,
		glissandoWave,
		type AdapterVisualObj,
		type BandGeometry,
		type OverlayBox,
		type RectSpec
	} from '$lib/notation/abcjs-adapter';
	import {
		chordDisplayModelFromText,
		chordTspanSpecs,
		alterationStackX
	} from '$lib/music/chord-layout';

	type BeatPos = { sectionIdx: number; bar: number; beat: number };

	/** Tinted bar-range band on a tune chart, in absolute notation bars. */
	export interface RangeMarker {
		/** Separate display lanes preserve overlapping tonal readings without covering lick labels. */
		keyCenter?: { lane: number; lanes: number; label: string; minor: boolean };
		id: string;
		startBar: number;
		endBarExclusive: number;
		/**
		 * Optional half-open span in whole-note units (form-absolute). When set,
		 * each bar's band is clipped to the portion of the bar the span covers —
		 * so two mid-bar-abutted insertions split the shared bar instead of
		 * stacking two full-bar washes.
		 */
		timeRange?: { start: number; end: number };
		/** 'playhead' is the moving current-bar band (never labeled). */
		status: 'upcoming' | 'active' | 'hit' | 'missed' | 'playhead';
		/** Text drawn inside the band below the staff (e.g. the lick's name). */
		label?: string;
		/** Explicit musical start for a label when coverage wraps to earlier chart bars. */
		labelBar?: number;
  /** Place listening annotations beneath the lowest ink across this system. */
  labelBelowSystem?: boolean;
		/**
		 * Progression identity colour (a CSS colour, e.g. a `var(--prog-*)` ref).
		 * When set it tints the band + label to the matched progression's hue for
		 * `upcoming`/`active` states; `hit`/`missed` keep their semantic outcome
		 * colours (green/red), and the playhead is never coloured this way.
		 */
		color?: string;
	}

	/** Visual treatment for the current-bar playhead marker. */
	export type PlayheadStyle = 'under-bar' | 'box' | 'wash-subtle' | 'beat-line';

	/**
	 * Chart presentation:
	 * - `practice` — dark interactive chart (editor / session teleprompter)
	 * - `print` — light Real Book–style engraving (detail / read-only stand view)
	 */
	export type ChartVariant = 'practice' | 'print';

	interface Props {
		sectionEditor?: { select: (index: number) => void; move: (index: number, bar: number) => void; remove: (index: number) => void };
		phrase?: Phrase | null;
		/**
		 * Full song form rendered with chord symbols, section markers, and
		 * multi-system reflow. Takes precedence over `phrase` when set;
		 * click/highlight indices refer to the flattened note order
		 * (`flattenTune(sheet).notes`).
		 */
		tune?: Tune | null;
		instrument?: InstrumentConfig;
		/**
		 * Visual house style. Print uses a light ink chart with the engraved
		 * masthead; practice keeps the dark interactive chrome.
		 */
		variant?: ChartVariant;
		/** Source-array index of the note to highlight, or `null` for no highlight. */
		selectedIndex?: number | null;
		/** Other end of a range selection (inclusive, either side of `selectedIndex`); every element between is highlighted. */
		selectedEndIndex?: number | null;
		/**
		 * Playback cursor (notation-order note index), styled distinctly from
		 * `selectedIndex`. Unlike `selectedIndex`, changing it never re-renders
		 * the chart — a dedicated effect swaps a CSS class on the stashed
		 * anchors, so it is safe to drive per-note during playback.
		 */
		cursorIndex?: number | null;
		/**
		 * Insertion-point range bands (tune charts only). Status changes swap
		 * a handful of overlay rects without re-rendering the chart.
		 */
		rangeMarkers?: RangeMarker[];
		/** Visual treatment for `status: 'playhead'` markers. Default 'under-bar'. */
		playheadStyle?: PlayheadStyle;
		playheadPosition?: number | null;
		/** Engrave key-center highlights on the chord row or staff. */
		keyCenterRails?: boolean;
		/** Full producer lane count, retained when rails are hidden. */
		keyCenterLaneCount?: number;
		/**
		 * Auto-scroll the chart within a clipped viewport as the playhead
		 * advances. Off by default so multi-chart pages don't fight over the
		 * window scroll. Prefer pairing with `playheadBarFraction` for
		 * continuous (lick-practice-style) drift; without it, falls back to
		 * the integer playhead marker's system top.
		 */
		autoScrollPlayhead?: boolean;
		/**
		 * Fractional absolute notation bar for continuous follow-scroll
		 * (e.g. 3.42 = 42% through bar 3). Updated each animation frame from
		 * transport ticks. When null/undefined, scroll keys off the discrete
		 * playhead range marker instead.
		 */
		playheadBarFraction?: number | null;
		/** Fires when the user clicks a note or an anchored rest. Receives the source-array index and whether Shift was held (range selection). */
		onSelect?: (sourceIndex: number, modifiers?: { shiftKey: boolean }) => void;
		/**
		 * Fires when the user clicks a bar's empty space, an UNANCHORED rest
		 * (slash bar or pure melody gap), or a chord symbol on a tune chart.
		 * Enables the invisible per-bar hit rects.
		 */
		onBarClick?: (pos: { sectionIdx: number; bar: number }) => void;
		/**
		 * Fires when the user clicks a GAP rest — silence the section never
		 * stored (every rest of a PDF import). Receives the section, the
		 * section-local whole-note offset and the length of the engraved
		 * segment, for the editor to materialize and select. Without a
		 * handler such a click falls through to `onBarClick`.
		 */
		onGapClick?: (gap: { sectionIdx: number; offset: number; duration: number }) => void;
		/**
		 * Inline on-chart chord editing. Enables per-beat hit rects above the
		 * staff; clicking one opens a positioned input prefilled via `textAt`.
		 * `commit` returns false for unparseable text (input flashes and stays
		 * open); blank input calls `clear`.
		 */
		chordEditor?: {
			textAt: (pos: BeatPos) => string | null;
			commit: (pos: BeatPos, text: string) => boolean;
			clear: (pos: BeatPos) => void;
		};
		titleArea?: Snippet;
		/**
		 * Engraving options for the `tune` path (mode, bars per system, stretch,
		 * measure numbers). A lead-sheet row passes its phrase's mode and a
		 * single full-width system; every other chart takes the defaults.
		 */
		tuneOptions?: TuneAbcOptions;
		/**
		 * No chrome: drops the "Chart" liner, padding and panel background so
		 * the staff sits inside a host that owns its own frame (the lick-practice
		 * key stack). Ink styling of the variant is unchanged.
		 */
		frameless?: boolean;
		/** Reduce space above the first system when the page supplies the title. */
		compactHeading?: boolean;
		/**
		 * abcjs staff width in SVG units (default `CHART_STAFF_WIDTH`, 750). A
		 * host that sizes the SVG by WIDTH makes this the zoom: the lick-practice
		 * lead-sheet row (`UpcomingKeysDisplay`) passes a narrower 640, so its
		 * one system engraves larger across the full row.
		 */
		staffWidth?: number;
		/** One compact staff: remove outer engraving padding and enlarge its chord symbols. */
		compactStaff?: boolean;
		compactChordAccidentals?: boolean;
		/** One-system bar edges in host-width fractions, for adjacent practice chord rows. */
		onBarLayout?: (edges: number[]) => void;
	}

	let {
		sectionEditor,
		phrase = null,
		tune = null,
		instrument,
		variant = 'practice',
		selectedIndex = null,
		selectedEndIndex = null,
		cursorIndex = null,
		rangeMarkers,
		playheadStyle = 'under-bar',
		playheadPosition = null,
		keyCenterRails = false,
		keyCenterLaneCount = 2,
		autoScrollPlayhead = false,
		playheadBarFraction = null,
		onSelect,
		onBarClick,
		onGapClick,
		chordEditor,
		titleArea,
		tuneOptions,
		frameless = false,
		compactHeading = false,
		staffWidth,
		compactStaff = false,
		compactChordAccidentals = false,
		onBarLayout
	}: Props = $props();

	/** Print charts show abcjs's own title/composer/style masthead. */
	const showEngravedMasthead = $derived(variant === 'print' && !!tune && !titleArea);

	let containerEl = $state<HTMLDivElement | undefined>(undefined);
	/** Clipped viewport that the chart translates within when following playback. */
	let viewportEl = $state<HTMLDivElement | undefined>(undefined);
	/** Playback-follow vertical offset (px) applied to the chart; 0 = top. */
	let followOffsetPx = $state(0);
	// The engine comes from the shared loader: a route that will engrave
	// starts the fetch at mount (lick practice does, during setup), and an
	// instance mounting after it resolved gets the module synchronously —
	// it engraves in its first effect flush rather than one microtask later.
	let abcjs = $state<AbcjsModule | null>(abcjsLoader.loaded());
	/** The engine import failed while this instance was mounted; a quiet line stands in for the staff. */
	let engineFailed = $state(false);

	// ── Inline chord editor state ────────────────────────────────────────────
	let chordEdit: BeatPos | null = $state(null);
	let chordInputValue = $state('');
	let chordInputEl: HTMLInputElement | undefined = $state();
	let errorFlash = $state(false);
	let errorTimer: ReturnType<typeof setTimeout> | null = null;
	let overlayBox: OverlayBox | null = $state(null);
	/** Bumped after every abcjs render so the input re-positions/re-focuses. */
	let renderVersion = $state(0);

	/** Per-system vertical geometry, measured before any hit rects go in. */
	interface SystemBand extends BandGeometry {
		wrapper: SVGGElement;
		bottom: number;
		chordBaseline: number;
		chordLeft: number;
		offsetY: number;
	}

	// Non-reactive per-render caches consumed by the positioning effect.
	let lastChordZones: ChordZone[] = [];
	let systemBands: SystemBand[] = [];
	let lastViewBox: { width: number; height: number } | null = null;
	// Non-reactive per-render caches for the cursor + range-marker effects —
	// they let those effects address the rendered SVG without re-running
	// renderAbc (the render effect must never read cursorIndex/rangeMarkers).
	let lastVisualObj: AdapterVisualObj | null = null;
	let lastNoteAnchors: NoteAnchor[] = [];
	let lastBarZones: ReturnType<typeof barZones> = [];
	let labelBars = $state<LabelBarTarget[]>([]);
	let labelMarks = $state<Array<{ sectionIdx: number; label: string; bar: number; x: number; y: number }>>([]);
	let prevCursorEl: SVGGraphicsElement | null = null;

	/** Absolute-notation-bar start of each section (for marker/scroll mapping). */
	function sectionBarBases(sheet: Tune): number[] {
		const bases: number[] = [];
		let acc = 0;
		for (const sec of sheet.sections) {
			bases.push(acc);
			acc += sec.bars;
		}
		return bases;
	}

	// Load the local chord faces alongside abcjs. A late font swap can
	// invalidate all the measured superscripts and ending clearances.
	let chordFontsSettled = $state(false);
	let allowFallbackFonts = $state(false);
	$effect(() => {
		if (!keyCenterRails || chordFontsSettled) return;
		let current = true;
		// Keep the load alive after the first paint so late fonts trigger a fresh layout.
		const fallback = setTimeout((): void => { allowFallbackFonts = true; }, 500);
		void Promise.allSettled([
			document.fonts.load('500 20px Fraunces', 'A7'),
			document.fonts.load('500 20px Edwin', 'Δ♭♯')
		]).then((): void => {
			clearTimeout(fallback);
			if (current) chordFontsSettled = true;
		});
		return (): void => {
			current = false;
			clearTimeout(fallback);
		};
	});

	// Fetch the engine unless the shared loader already holds it. The chart
	// content is a dependency so a failed import (offline, a stale deploy's
	// missing chunk) is retried by the next phrase/tune this instance is
	// handed, as well as by the next mount — the loader never caches a
	// rejection. The cleanup drops an outcome that lands after this instance
	// is gone (a navigation that cut the fetch off).
	$effect(() => {
		if (abcjs) return;
		void phrase;
		void tune;
		return joinAbcjsLoad(abcjsLoader, {
			loaded: (m) => {
				abcjs = m;
				engineFailed = false;
			},
			failed: (err) => {
				engineFailed = true;
				console.warn('[NotationDisplay] abcjs failed to load; the chart will retry', err);
			}
		});
	});

	$effect(() => () => {
		if (errorTimer) clearTimeout(errorTimer);
	});

	$effect(() => {
		if (!abcjs || !containerEl || (!phrase && !tune)) return;
		if (keyCenterRails && !chordFontsSettled && !allowFallbackFonts) return;

		// Drop any stale follow-scroll translate before replacing the SVG.
		// Head→changes sheet swaps re-render a (often shorter) chart into the
		// same container; keeping the previous translateY would park the new
		// SVG entirely above the clipped viewport ("score disappeared").
		if (autoScrollPlayhead) followOffsetPx = 0;

		const rendered: {
			abc: string;
			noteAnchors: NoteAnchor[];
			barAnchors: BarAnchor[];
			chordSlotAnchors: ChordSlotAnchor[];
			gapAnchors: GapAnchor[];
		} = tune
			? tuneToAbcWithMap(tune, instrument, { ...tuneOptions, ...(keyCenterRails ? { staffSeparation: 56 + Math.max(0, keyCenterLaneCount - 1) * 11 } : {}), preserveRestBoundaries: !!onSelect })
			: {
					...phraseToAbcWithMap(phrase!, instrument, [1, 8], !!onSelect),
					barAnchors: [],
					chordSlotAnchors: [],
					gapAnchors: []
				};
		const { abc, noteAnchors, barAnchors, chordSlotAnchors, gapAnchors } = rendered;
		const barDurationWholeNotes = tune ? tune.timeSignature[0] / tune.timeSignature[1] : 1;
		// Engraving house style: wider staff, the app chord face, Real Book
		// masthead fonts. jazzchords is intentionally OFF — its superscript
		// markers mis-parse ASCII flats ("Bb7" → B + b7); structureChordSymbols
		// does the superscript engraving after render. gchordfont only feeds
		// abcjs's width estimation; the painted face is the --chord-font CSS.
		const mastheadFace = '"Fraunces, Georgia, Times New Roman, serif"';
		const spacing = tune && keyCenterRails ? melodySpacing() : null;
		const render = (defer: boolean) => abcjs!.renderAbc(containerEl!, abc, {
			...(defer && spacing ? { afterParsing: spacing.afterParsing } : {}),
			responsive: 'resize',
			// Keep the score named for assistive technology when the page owns its visual masthead.
			...(tuneOptions?.omitMasthead && tune ? { ariaLabel: `Sheet Music for "${tune.title}"` } : {}),
			staffwidth: staffWidth ?? CHART_STAFF_WIDTH,
			paddingtop: (compactStaff || compactHeading) ? 0 : keyCenterRails ? 18 + keyCenterLaneCount * 11 : showEngravedMasthead ? 8 : 12,
			paddingbottom: compactStaff ? 2 : 16,
			paddingleft: 12,
			paddingright: 12,
			add_classes: true,
			format: {
				...(compactHeading ? { topspace: 0, musicspace: 0 } : {}),
				// abcjs tokenizes font directives as text. Quote each family list as one face.
				gchordfont: compactStaff ? 'Fraunces 17' : '"Fraunces, Edwin, Georgia, serif" 15',
				// Bold boxed rehearsal letters (%%partsbox 1 draws the square).
				partsfont: 'Fraunces 14 bold',
				titlefont: `${mastheadFace} 22`,
				composerfont: `${mastheadFace} 13 italic`,
				infofont: 'MuseJazzText 12',
				// Quiet navigation marks — slightly smaller than body text.
				measurefont: `${mastheadFace} 8 italic`,
				subtitlefont: `${mastheadFace} 14`
			},
			clickListener: function (abcElem, _tuneNumber, _classes, analysis) {
				if (!abcElem) return;
				const startChar = (abcElem as { startChar?: number }).startChar;
				if (typeof startChar !== 'number') return;
				// abcjs hands the originating MouseEvent as a 6th argument (since 6.0)
				// that its typings leave out; Shift there means "extend the range".
				// eslint-disable-next-line prefer-rest-params
				const mouseEvent = arguments[5] as MouseEvent | undefined;
				const target = resolveChartClick(startChar, noteAnchors, chordSlotAnchors, barAnchors, gapAnchors);
				if (target?.kind === 'note') {
					onSelect?.(target.sourceIndex, { shiftKey: !!mouseEvent?.shiftKey });
					return;
				}
				if (target?.kind === 'gap') {
					if (onGapClick) onGapClick(target.gap);
					else onBarClick?.({ sectionIdx: target.gap.sectionIdx, bar: Math.floor(target.gap.offset / barDurationWholeNotes + 1e-9) });
					return;
				}
				if (target?.kind !== 'bar') return;
				// Clicking a rendered chord SYMBOL means "edit this chord"
				// (MuseScore behavior), not "move the cursor". The clicked-glyph
				// name distinguishes the chord text from the other glyphs (rests)
				// sharing the chord voice's charspans.
				if (chordEditor && analysis?.clickedName === 'chord') {
					const slot = chordSlotAnchors.find(
						(a) => startChar >= a.startChar && startChar < a.endChar
					);
					if (slot) {
						openChordEditorAt({ sectionIdx: slot.sectionIdx, bar: slot.bar, beat: slot.beat });
						return;
					}
				}
				onBarClick?.(target.pos);
			}
		})[0];
		let visualObj = render(!!spacing);
		const restored = spacing?.restore() ?? true;
		if (restored) structureChordSymbols(containerEl);
		if (!restored || (spacing && !spacing.fits())) {
			visualObj = render(false);
			structureChordSymbols(containerEl);
		}
		const vo = visualObj as unknown as AdapterVisualObj;

		// H is spacer-only now (no visible rests) — no rest-shift needed.
		// Order: stack chords → drop/nudge → seat rehearsal marks → align
		// stacked [2] under [1] (no pad bars in the ABC).
		if (tune) orientMelodyTies(containerEl);
		dropChordSymbols(containerEl);
		nudgeChordSymbols(containerEl);
		if (tune) positionRowNumbers(containerEl);
		repositionPartLabels(containerEl);
		// Stacked second endings: map [2] onto [1]'s horizontal span (pure-translate
		// glyphs, scale only volta/beam line art) — driven entirely from the rendered
		// DOM geometry, no ABC-side hints. The transforms it applied feed the
		// zone builder: zones come from abcjs's pre-alignment layout and must
		// follow the moved glyphs, or bands and hit rects draw beside the music.
		const leftMargin = tune?.sections.filter(section => section.ending === 2)
			.map(section => section.endingAtLeftMargin === true);
		const endingAlignments = alignStackedEndingsInContainer(containerEl, leftMargin);
		if (tune) {
			if (keyCenterRails) clearEndingChords(containerEl, tune.sections);
			applyPrintedEndingBrackets(containerEl, tune.sections);
			applyPrintedRepeatWings(containerEl, tune.sections);
			drawDirectionLines(containerEl, tune);
		}
		drawGlissandi(vo, noteAnchors);
		if (keyCenterRails && tuneOptions?.omitMasthead && variant !== 'print' && !compactStaff) {
			spaceSystems(containerEl, staffWidth && staffWidth < 400 ? 24 : 20);
		}
		applySelectionHighlight(vo, noteAnchors, selectedIndex, selectedEndIndex);
		if (compactStaff) {
			// Chord positioning can leave blank space in abcjs's original canvas.
			// Fit that canvas to the ink before the host applies its height limit;
			// keep room below the staff for the playback marker as well as stems.
			for (const svg of containerEl.querySelectorAll('svg')) {
				let ink: DOMRect;
				let staff: DOMRect | undefined;
				try {
					ink = svg.getBBox();
					staff = svg.querySelector<SVGGraphicsElement>('.abcjs-staff')?.getBBox();
				} catch {
					// Sizing is optional: retain the original canvas and let the
					// playback geometry initialize even if this measurement fails.
					continue;
				}
				if (!staff || ink.height <= 0) continue;
				const top = ink.y - 2;
				const bottom = Math.max(ink.y + ink.height, staff.y + staff.height * 1.5) + 2;
				const vb = svg.viewBox.baseVal;
				svg.setAttribute('viewBox', `${vb.x} ${top} ${vb.width} ${bottom - top}`);
			}
		}
		buildHitZones(containerEl, vo, rendered, endingAlignments);
		if (onSelect) addElementHitTargets(vo, noteAnchors);
		if (onGapClick) addGapHitTargets(vo, gapAnchors);
		// Stash for the cursor/marker effects. The cursor element belonged to
		// the SVG this render just replaced, so forget it.
		lastVisualObj = vo;
		lastNoteAnchors = noteAnchors;
		prevCursorEl = null;
		untrack(() => (renderVersion += 1));
	});

	// Measure the actual SVG transform, including height-constrained letterboxing.
	// Only layout/render changes publish geometry; transport frames never engrave.
	$effect(() => {
		void renderVersion;
		const host = containerEl;
		const publish = onBarLayout;
		if (!host || !publish) return;
		/** Convert engraved bar ends into host coordinates after responsive sizing. */
		const measure = (): void => {
			const svg = host.querySelector('svg');
			const ctm = svg?.getScreenCTM();
			const box = host.getBoundingClientRect();
			if (!ctm || box.width <= 0 || systemBands.length !== 1 || !lastBarZones.length) return;
			const zones = lastBarZones.filter(zone => zone.systemIdx === 0);
			const edges = [0, ...zones.slice(0, -1).map(zone =>
				Math.max(0, Math.min(1, (zone.x1 * ctm.a + ctm.e - box.left) / box.width))), 1];
			untrack(() => publish(edges));
		};
		const observer = new ResizeObserver(measure);
		observer.observe(host);
		const frame = requestAnimationFrame(measure);
		return () => { observer.disconnect(); cancelAnimationFrame(frame); };
	});

	// Playback cursor — a class swap on the stashed render, never a re-render.
	$effect(() => {
		const idx = cursorIndex;
		void renderVersion;
		prevCursorEl?.classList.remove('cursor-note');
		prevCursorEl = null;
		if (idx === null || idx === undefined || !lastVisualObj) return;
		const anchor = lastNoteAnchors.find((a) => a.sourceIndex === idx);
		if (!anchor) return;
		const el = elementForAnchor(lastVisualObj, anchor);
		if (el) {
			el.classList.add('cursor-note');
			prevCursorEl = el;
		}
	});

	// Playback-follow scroll (teleprompter-style): translate the chart so the
	// music rides a fixed reading line in a clipped viewport. Driven every
	// frame by playheadBarFraction (continuous, like lick-practice
	// UpcomingKeysDisplay) — no CSS transition; motion is the rAF updates.
	// Falls back to the integer playhead marker when no fraction is provided.
	//
	// Geometry is derived from viewBox + layout clientWidth (ignores transforms).
	// Never remeasure via getBoundingClientRect on the live transformed SVG:
	// under overflow clipping that feedback-loops in Firefox and scrolls the
	// chart into empty space within a frame or two.
	$effect(() => {
		if (!autoScrollPlayhead) {
			followOffsetPx = 0;
			return;
		}
		const markers = rangeMarkers;
		const fraction = playheadBarFraction;
		void renderVersion;
		const sheet = tune;
		if (
			!sheet ||
			!lastViewBox ||
			!containerEl ||
			!viewportEl ||
			systemBands.length === 0 ||
			lastBarZones.length === 0
		) {
			followOffsetPx = 0;
			return;
		}

		const bases = sectionBarBases(sheet);
		// Prefer continuous fraction; else snap to the discrete playhead bar.
		let barF: number | null =
			fraction !== null && fraction !== undefined && Number.isFinite(fraction) ? fraction : null;
		if (barF === null) {
			const ph = markers?.find((m) => m.status === 'playhead');
			barF = ph ? ph.startBar : null;
		}
		if (barF === null) {
			followOffsetPx = 0;
			return;
		}

		// clientWidth is transform-independent layout width (width:100% SVG).
		const scale = svgCssScale(containerEl.clientWidth, lastViewBox.width);
		if (scale <= 0) {
			followOffsetPx = 0;
			return;
		}
		const contentPx = lastViewBox.height * scale;
		const systems = buildFollowSystems(
			lastBarZones.map((z) => ({
				absBar: bases[z.sectionIdx] + z.bar,
				systemIdx: z.systemIdx
			})),
			systemBands.map((b) => (b.top + b.offsetY) * scale),
			systemBands.map((b) => (b.bottom + b.offsetY) * scale)
		);
		followOffsetPx = computeFollowOffset({
			systems,
			barFraction: barF,
			viewportPx: viewportEl.clientHeight,
			contentPx
		});
	});

	const pickupBeatsByBar = $derived.by(() => {
		const prefixes = new Map<number, number>();
		if (tune) {
			const bases = sectionBarBases(tune);
			for (const [section, prefix] of pickupPrefixesFor(tune)) {
				prefixes.set(bases[section], prefix * tune.timeSignature[1]);
			}
		}
		return prefixes;
	});
	const beatProgress = $derived(barBeatProgress(playheadPosition, tune?.timeSignature[0] ?? 4,
		pickupBeatsByBar.get(Math.floor(playheadPosition ?? -1))));

	// Insertion-point range bands — a handful of overlay rects per status
	// change, inserted below the glyphs like the bar hit rects.
	$effect(() => {
		const markers = rangeMarkers;
		void renderVersion;
		const container = containerEl;
		if (!container) return;
		for (const stale of container.querySelectorAll('.range-marker')) stale.remove();
		const sheet = tune;
		if (!markers?.length || !sheet || systemBands.length === 0 || lastBarZones.length === 0) return;

		const sectionBases = sectionBarBases(sheet);
		const barWholeNotes = sheet.timeSignature[0] / sheet.timeSignature[1];
		const pickupPrefixes = pickupPrefixesFor(sheet);

		const highlights = new Map<SystemBand, { x0:number; x1:number; lane:number; group:SVGElement }[]>();
		for (const marker of markers) {
			// Merge the marker's bar zones into one x-run per system row.
			// With timeRange, each bar is clipped to the span first so mid-bar
			// abutments split the shared bar rather than double-painting it.
			const runs = new Map<number, { x0: number; x1: number }>();
			let labelAnchor: { systemIdx: number; x: number } | undefined;
			for (const zone of lastBarZones) {
				const absBar = sectionBases[zone.sectionIdx] + zone.bar;
				if (absBar < marker.startBar || absBar >= marker.endBarExclusive) continue;
				let x0 = zone.x0;
				let x1 = zone.x1;
				if (marker.timeRange) {
					const clipped = clipBarSpanX(
						zone.x0,
						zone.x1,
						absBar,
						barWholeNotes,
						marker.timeRange.start,
						marker.timeRange.end,
						// A partial pickup bar's silent prefix has no x-span.
						zone.bar === 0 ? (pickupPrefixes.get(zone.sectionIdx) ?? 0) : 0
					);
					if (!clipped) continue;
					x0 = clipped.x0;
					x1 = clipped.x1;
				}
				if (absBar === marker.labelBar) labelAnchor = { systemIdx: zone.systemIdx, x: x0 };
				const run = runs.get(zone.systemIdx);
				if (run) {
					run.x0 = Math.min(run.x0, x0);
					run.x1 = Math.max(run.x1, x1);
				} else {
					runs.set(zone.systemIdx, { x0, x1 });
				}
			}
			let labelPlaced = false;
			// Progression hue overrides the neutral band/label fill while a lick is
			// anticipated or live; scoring states keep their green/red outcome fill.
			const bandTint =
				marker.color && (marker.status === 'upcoming' || marker.status === 'active')
					? marker.color
					: null;
			for (const systemIdx of [...runs.keys()].sort((a, b) => a - b)) {
				const run = runs.get(systemIdx)!;
				const band = systemBands[systemIdx];
				if (!band) continue;

				// The playhead gets its own geometry per style; insertion bands
				// stay a single translucent full-bar rect.
				if (marker.status === 'playhead') {
					drawPlayhead(band.wrapper, run.x0, run.x1, band, marker.id, playheadStyle);
					continue;
				}

				const spec = barHitRect(run, band);
				if (marker.keyCenter) {
					const { lane, lanes, label, minor } = marker.keyCenter;
					if (keyCenterRails) {
						const group = svgEl('g');
						group.setAttribute('class', 'range-marker key-center-ink');
						group.setAttribute('data-key-center', label);
						group.setAttribute('data-treatment', settings.leadSheetHighlight);
						group.setAttribute('data-key-center-lane', String(lane));
						group.setAttribute('role', 'img');
						group.setAttribute('aria-label', label);
						group.style.color = marker.color ?? 'currentColor';
						const row = highlights.get(band) ?? [];
						row.push({ ...run, lane, group });
						highlights.set(band, row);
						// Color alone names the center; the full name stays on aria-label.
						band.wrapper.prepend(group);
						continue;
					}

					const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
					rect.setAttribute('x', spec.x.toFixed(2));
					rect.setAttribute('y', (spec.y + lane * spec.h / lanes).toFixed(2));
					rect.setAttribute('width', Math.max(0, spec.w).toFixed(2));
					rect.setAttribute('height', (spec.h / lanes - 1).toFixed(2));
					rect.setAttribute('rx', '2');
					rect.setAttribute('class', 'range-marker key-center-band');
					rect.setAttribute('data-key-center', label);
					rect.setAttribute('data-key-center-lane', String(lane));
					rect.setAttribute('role', 'img');
					rect.setAttribute('aria-label', label);
					rect.style.fill = marker.color ?? 'currentColor';
					rect.style.stroke = marker.color ?? 'currentColor';
					if (minor) rect.setAttribute('stroke-dasharray', '4 3');
					band.wrapper.insertBefore(rect, band.wrapper.firstChild);
					continue;
				}
				const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
				rect.setAttribute('x', spec.x.toFixed(2));
				rect.setAttribute('y', spec.y.toFixed(2));
				rect.setAttribute('width', Math.max(0, spec.w).toFixed(2));
				rect.setAttribute('height', Math.max(0, spec.h).toFixed(2));
				rect.setAttribute('rx', '4');
				rect.setAttribute('class', `range-marker marker-${marker.status}`);
				rect.setAttribute('data-marker-id', marker.id);
				// Inline fill beats the (non-important) per-status CSS fill; the
				// per-status fill-opacity stays, so intensity still tracks status.
				if (bandTint) rect.style.fill = bandTint;
				band.wrapper.insertBefore(rect, band.wrapper.firstChild);

				// Lick/progression name inside the band, below the staff — on the
				// explicit musical start, or the first system wide enough when
				// no anchor is supplied. Wrapped coverage must not move the name
				// to the resolution at the top of the chart.
				// Truncated to the run width so long names can't bleed into the
				// next insertion point.
				// (Playhead markers already `continue`d above — never labeled.)
				const labelX = labelAnchor?.x ?? run.x0;
				const labelHere = marker.labelBar === undefined || labelAnchor?.systemIdx === systemIdx;
				const fontSize = marker.labelBelowSystem && marker.label
					? Math.min(band.spacing * 1.8, (run.x1 - labelX - band.spacing) / (marker.label.length * 0.6))
					: band.spacing * 1.8;
				const maxChars = Math.floor((run.x1 - labelX - band.spacing) / (fontSize * 0.58));
				// An anchored label cannot move to a later system: allow even a
				// single ellipsis in a narrow starting segment instead of hiding it.
				const fitsLabel = marker.labelBar === undefined
					? run.x1 - labelX > band.spacing * 4
					: maxChars >= 1;
				if (marker.label && !labelPlaced && labelHere && fitsLabel) {
					labelPlaced = true;
					const text =
						marker.label.length > maxChars
							? marker.label.slice(0, Math.max(0, maxChars - 1)) + '…'
							: marker.label;
					const el = document.createElementNS('http://www.w3.org/2000/svg', 'text');
					el.setAttribute('x', (labelX + band.spacing * 0.6).toFixed(2));
					const labelY = marker.labelBelowSystem
						? band.bottom + band.spacing * 2.9
						: band.staffBottom + band.spacing * 1.9;
					el.setAttribute('y', labelY.toFixed(2));
					el.setAttribute('font-size', fontSize.toFixed(2));
					el.setAttribute('class', `range-marker range-marker-label marker-label-${marker.status}`);
					el.setAttribute('data-marker-id', marker.id);
					// The per-status label CSS fill is `!important`, so the tint must be
					// too in order to win.
					if (bandTint) el.style.setProperty('fill', bandTint, 'important');
					el.textContent = text;
					band.wrapper.appendChild(el);
				}
			}
		}
		// Divide the ink only where centers actually overlap. A single center
		// always receives the full stroke, even if another system has three lanes.
		for (const [band, row] of highlights) {
			const wash = settings.leadSheetHighlight === 'staff-wash';
			const height = wash ? band.staffBottom - band.staffTop + 6 : 24.5;
			const top = wash ? band.staffTop - 3 : band.chordBaseline + 5 - height;
			// Only the first event has no preceding barline. A centered
			// opening chord can project to its left. Leave later starts,
			// right edges, staff washes and all timing geometry alone.
			if (!wash) {
				const first = lastBarZones.find(zone => systemBands[zone.systemIdx] === band);
				for (const span of row) {
					if (first && Math.abs(span.x0 - first.x0) < 0.01) {
						span.x0 = Math.min(span.x0, Math.max(0, band.chordLeft - 3));
					}
				}
			}
			const edges = [...new Set(row.flatMap(span => [span.x0, span.x1]))].sort((a, b) => a - b);
			row.sort((a, b) => a.lane - b.lane);
			for (let i = 1; i < edges.length; i++) {
				const left = edges[i - 1], right = edges[i];
				const active = row.filter(span => span.x0 < right && span.x1 > left);
				active.forEach((span, slot) => {
					const strip = svgEl('rect');
					strip.setAttribute('x', String(left));
					strip.setAttribute('y', String(top + slot * height / active.length));
					strip.setAttribute('width', String(right - left));
					strip.setAttribute('height', String(height / active.length));
					span.group.prepend(strip);
				});
			}
		}
	});

	/**
	 * Position (and re-position after every re-render) the inline chord input
	 * over its beat cell, then focus it. Closes the editor when the rendered
	 * chart no longer has the target slot.
	 */
	$effect(() => {
		const pos = chordEdit;
		void renderVersion;
		if (!pos) {
			overlayBox = null;
			return;
		}
		const zone = lastChordZones.find(
			(z) => z.sectionIdx === pos.sectionIdx && z.bar === pos.bar && z.beat === pos.beat
		);
		const band = zone ? systemBands[zone.systemIdx] : undefined;
		if (!zone || !band || !lastViewBox) {
			chordEdit = null;
			overlayBox = null;
			return;
		}
		overlayBox = overlayBoxPct(zone, lastViewBox, band.top + band.offsetY);
		tick().then(() => {
			if (chordEdit === pos) {
				chordInputEl?.focus();
				chordInputEl?.select();
			}
		});
	});

	/** Open the inline chord editor at a form position (also for `bind:this`). */
	export function openChordEditorAt(pos: BeatPos): void {
		if (!tune || !chordEditor) return;
		chordInputValue = chordEditor.textAt(pos) ?? '';
		errorFlash = false;
		chordEdit = pos;
	}

	function closeChordEditor(): void {
		chordEdit = null;
		chordInputValue = '';
		errorFlash = false;
	}

	function flashError(): void {
		errorFlash = true;
		if (errorTimer) clearTimeout(errorTimer);
		errorTimer = setTimeout(() => (errorFlash = false), 300);
	}

	/** Commit the input at the open position; false = invalid (and flashed). */
	function commitChord(): boolean {
		if (!chordEdit || !chordEditor) return false;
		const text = chordInputValue.trim();
		if (text === '') {
			chordEditor.clear(chordEdit);
			return true;
		}
		if (chordEditor.commit(chordEdit, text)) return true;
		flashError();
		return false;
	}

	function handleChordKeydown(e: KeyboardEvent): void {
		// The editor pages listen for note-entry keys on window — nothing
		// typed here may leak out.
		e.stopPropagation();
		if (!chordEdit || !tune) return;
		const action = chordKeyAction(e.key, e.shiftKey, chordEdit, formShape(tune));
		if (!action) return;
		if (action.preventDefault) e.preventDefault();
		if (action.type === 'close') return closeChordEditor();
		if (!commitChord()) return; // invalid: flashed, stay put
		if (action.type === 'commit-advance' && action.target) openChordEditorAt(action.target);
		else closeChordEditor();
	}

	function handleChordBlur(): void {
		if (!chordEdit) return;
		if (commitChord()) closeChordEditor();
		// Invalid text: flashed by commitChord; stay open for a fix.
	}

	/**
	 * Invisible click targets over the chart: one rect per bar (empty-space
	 * clicks → `onBarClick`) inserted BELOW the glyphs, and one per beat cell
	 * in the chord band above the staff (clicks → inline chord editor)
	 * appended ABOVE them. Rendered in SVG user units inside each system's
	 * `.abcjs-staff-wrapper`, so the responsive viewBox rescales them for free.
	 */
	function buildHitZones(
		container: HTMLDivElement,
		visualObj: AdapterVisualObj,
		anchors: {
			noteAnchors: NoteAnchor[];
			barAnchors: BarAnchor[];
			chordSlotAnchors: ChordSlotAnchor[];
		},
		endingAlignments: readonly AppliedEndingAlignment[] = []
	): void {
		lastChordZones = [];
		systemBands = [];
		lastViewBox = null;
		lastBarZones = [];
		const sheet = tune;
		// Geometry (bands + bar zones) is measured for every tune render — the
		// range-marker effect needs it even when no hit rects are requested.
		if (!sheet) return;
		const svg = container.querySelector('svg');
		if (!svg) return;
		const vb = svg.viewBox.baseVal;
		lastViewBox = { width: vb.width, height: vb.height };

		const rawSystems = toSystemLayouts(systemsFromVisualObj(visualObj));
		// Wrapper n ↔ system n: both follow the visualObj music-line order.
		// Measure every band BEFORE inserting rects (rects would inflate boxes).
		for (const wrapper of svg.querySelectorAll<SVGGElement>('g.abcjs-staff-wrapper')) {
			const staffEl = wrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
			if (!staffEl) break; // keep index alignment: stop at the first oddity
			const staffBox = staffEl.getBBox();
			const wrapBox = wrapper.getBBox();
			const chord = wrapper.querySelector<SVGTextElement>('text.abcjs-chord');
			// A stacked ending moves the chord's parent spacer as well as
			// the text. Measure the final left edge in wrapper coordinates.
			const frame = wrapper.getScreenCTM();
			const chordLeft = chord && frame?.a
				? (chord.getBoundingClientRect().left - frame.e) / frame.a : Infinity;
			const chordBaseline = chord ? Number(chord.getAttribute('y')) + (chord.transform.baseVal.consolidate()?.matrix.f ?? 0)
				: staffBox.y - staffBox.height / 2;
			systemBands.push({ wrapper, chordBaseline, chordLeft,
				offsetY: wrapper.transform.baseVal.consolidate()?.matrix.f ?? 0,
				bottom: Math.max(wrapBox.y + wrapBox.height, staffBox.y + staffBox.height),
				...bandGeometry(wrapBox.y, staffBox.y, staffBox.height) });
		}
		// Wrapper↔system alignment is load-bearing (follow-scroll + range markers
		// index into systemBands by system number). A short count means the break
		// above truncated — later zones would attach to the wrong system. Surface
		// it loudly in dev rather than mis-placing silently if abcjs's SVG shape
		// ever drifts.
		if (import.meta.env.DEV && systemBands.length !== rawSystems.length) {
			console.warn(
				`[NotationDisplay] staff-wrapper/system count mismatch: ${systemBands.length} bands vs ` +
					`${rawSystems.length} systems — follow-scroll and range markers may mis-attach.`
			);
		}

		// A stacked [2] system's glyphs were moved under [1] after abcjs laid
		// them out; its layout items take the same map so every x-span below
		// (bar zones, beat cells, the pickup label seat) lands under the music.
		// The bands need no remap: they carry only y, measured from the SVG
		// after the alignment ran.
		const systems = alignSystemLayouts(
			rawSystems,
			endingAlignments.flatMap((a) => {
				const systemIdx = systemBands.findIndex((b) => b.wrapper === a.wrapper);
				return systemIdx < 0 ? [] : [{ systemIdx, ...a.transform }];
			})
		);

		lastBarZones = barZones(systems, anchors.barAnchors);
		nudgePartLabelsPastPickups(lastBarZones, sheet);
		if (sectionEditor) {
			const bases = sectionBarBases(sheet);
			labelBars = lastBarZones.flatMap(zone => {
				const band = systemBands[zone.systemIdx];
				if (!band) return [];
				return [{ bar: bases[zone.sectionIdx] + zone.bar,
				x: zone.x0 / vb.width * 100, width: (zone.x1 - zone.x0) / vb.width * 100,
				y: (band.staffTop + band.offsetY) / vb.height * 100,
				height: (band.staffBottom - band.staffTop) / vb.height * 100 }];
			});
			const svgBox = svg.getBoundingClientRect();
			const placedParts = new Set<SVGGraphicsElement>();
			labelMarks = sectionLabels(sheet).flatMap(mark => {
				const zone = lastBarZones.find(z => bases[z.sectionIdx] + z.bar === mark.bar);
				if (!zone) return [];
				const band = systemBands[zone.systemIdx];
				if (!band) return [];
				const element = partLabelElements(band.wrapper).find(el => !placedParts.has(el) && el.textContent?.trim() === mark.label);
				if (element) placedParts.add(element);
				const part = element?.getBoundingClientRect();
				return [{ ...mark, x: part ? (part.left - svgBox.left) / svgBox.width * 100 : zone.x0 / vb.width * 100,
					y: part ? (part.top - svgBox.top) / svgBox.height * 100 : Math.max(0, band.top + band.offsetY - 20) / vb.height * 100 }];
			});
		}

		if (onBarClick) {
			for (const zone of lastBarZones) {
				const band = systemBands[zone.systemIdx];
				if (!band) continue;
				const rect = makeHitRect(barHitRect(zone, band), 'bar-hit');
				const pos = { sectionIdx: zone.sectionIdx, bar: zone.bar };
				rect.setAttribute('data-bar-pos', `${pos.sectionIdx}:${pos.bar}`);
				rect.addEventListener('click', (e) => {
					e.stopPropagation();
					onBarClick?.(pos);
				});
				band.wrapper.insertBefore(rect, band.wrapper.firstChild);
			}
		}

		if (chordEditor) {
			lastChordZones = chordZones({
				systems,
				barAnchors: anchors.barAnchors,
				// Beat-edge interpolation samples pitched notes only, keeping the
				// chord hit-rect geometry identical to the pre-rest-anchor layout.
				noteAnchors: anchors.noteAnchors.filter((a) => !a.rest),
				chordSlotAnchors: anchors.chordSlotAnchors,
				beatsPerBar: sheet.timeSignature[0],
				barDurationWholeNotes: sheet.timeSignature[0] / sheet.timeSignature[1],
				partialBars: partialBarsFor(sheet)
			});
			for (const zone of lastChordZones) {
				const band = systemBands[zone.systemIdx];
				if (!band) continue;
				const rect = makeHitRect(chordHitRect(zone, band), 'chord-hit');
				const pos = { sectionIdx: zone.sectionIdx, bar: zone.bar, beat: zone.beat };
				rect.setAttribute('data-chord-pos', `${pos.sectionIdx}:${pos.bar}:${pos.beat}`);
				rect.addEventListener('click', (e) => {
					e.stopPropagation();
					openChordEditorAt(pos);
				});
				// Chord cells sit above empty bar targets but below the music:
				// high notes can extend into this band and must remain clickable.
				const firstGlyph = Array.from(band.wrapper.children).find(child => !child.classList.contains('hit-zone'));
				band.wrapper.insertBefore(rect, firstGlyph ?? null);
			}
		}
	}

	const SVG_NS = 'http://www.w3.org/2000/svg';
	function svgEl(tag: string): SVGElement {
		return document.createElementNS(SVG_NS, tag);
	}

	/**
	 * Draw the current-bar playhead in the requested style. Every element is
	 * classed `range-marker` so the marker effect's cleanup removes it, plus a
	 * `playhead-{style}` class for CSS coloring. Colors and stroke live in the
	 * component style block (theme-token driven, legible in light + dark).
	 */
	function drawPlayhead(
		wrapper: SVGGElement,
		x0: number,
		x1: number,
		band: SystemBand,
		id: string,
		style: PlayheadStyle
	): void {
		const sp = band.spacing;
		const w = Math.max(0, x1 - x0);
		const add = (el: SVGElement) => {
			el.setAttribute('data-marker-id', id);
			el.classList.add('range-marker', `playhead-${style}`);
			wrapper.insertBefore(el, wrapper.firstChild);
		};
		const rect = (x: number, y: number, width: number, height: number, rx = 0) => {
			const r = svgEl('rect');
			r.setAttribute('x', x.toFixed(2));
			r.setAttribute('y', y.toFixed(2));
			r.setAttribute('width', Math.max(0, width).toFixed(2));
			r.setAttribute('height', Math.max(0, height).toFixed(2));
			if (rx) r.setAttribute('rx', rx.toFixed(2));
			return r;
		};

		if (style === 'beat-line') {
			add(rect(x0, band.staffBottom + sp * .5, w, 2));
			return;
		}
		if (style === 'under-bar') {
			const svg = wrapper.ownerSVGElement;
			const bottom = compactStaff && svg ? svg.viewBox.baseVal.y + svg.viewBox.baseVal.height - 2 : band.staffBottom + sp * 0.35;
			add(rect(x0, bottom, w, compactStaff ? 1.2 : sp * 1.3, compactStaff ? 0 : sp * 0.35));
			return;
		}
		const spec = barHitRect({ x0, x1 }, band);
		add(rect(spec.x, spec.y, spec.w, spec.h, 4));
	}

	function makeHitRect(spec: RectSpec, kind: string): SVGRectElement {
		const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
		rect.setAttribute('x', spec.x.toFixed(2));
		rect.setAttribute('y', spec.y.toFixed(2));
		rect.setAttribute('width', Math.max(0, spec.w).toFixed(2));
		rect.setAttribute('height', Math.max(0, spec.h).toFixed(2));
		rect.setAttribute('rx', '3');
		rect.setAttribute('class', `hit-zone ${kind}`);
		// abcjs binds mousedown/mouseup AND touchstart/touchend on the SVG and
		// resolves clicks by PROXIMITY — swallow all four so a rect tap/click
		// can't double-dispatch through the clickListener as a phantom
		// note/bar hit nearby.
		const swallow = (e: Event) => e.stopPropagation();
		rect.addEventListener('mousedown', swallow);
		rect.addEventListener('mouseup', swallow);
		rect.addEventListener('touchstart', swallow);
		rect.addEventListener('touchend', swallow);
		return rect;
	}

	/**
	 * Superscript chord engraving — the app-wide pretty convention:
	 *   G⁷⁽♭⁹⁾   C-⁷   Dø⁷   with two+ alterations as a raised column in
	 *   one tall paren pair.
	 *
	 * Root and the minor "-" flow full-size on the baseline; the sup run
	 * flows right after them, small and raised (absolute y, flowing x). A
	 * multi-alteration stack chains left→right at the measured right edge:
	 * "(", the column, ")".
	 *
	 * Critical: abcjs chords use text-anchor="middle". Absolute tspan `x` is
	 * then the CENTER of that chunk, so a stack placed at mainRight paints
	 * half its width back over the sup run. We switch the element to
	 * text-anchor="start" and re-home `x` to the painted left edge so the
	 * chord stays put and the stack grows right.
	 */
	function structureChordSymbols(container: HTMLDivElement): void {
		for (const svg of container.querySelectorAll('svg')) {
			for (const el of svg.querySelectorAll<SVGTextElement>('text.abcjs-chord')) {
				const raw = (el.textContent ?? '').trim();
				if (!raw) continue;
				const model = chordDisplayModelFromText(raw);
				const bare =
					!model.baselineQuality && !model.sup && !model.supStack && !model.bass;
				// Unparseable text (root === raw) keeps abcjs's own rendering;
				// a parseable bare root may still need its accidental prettified.
				const smallAccidental = compactChordAccidentals && /^[A-G][♯♭]$/.test(model.root);
				if (bare && model.root === raw && !smallAccidental) continue;

				const specs = chordTspanSpecs(model);
				const baseSize = Number.parseFloat(el.getAttribute('font-size') ?? '') || 15;
				const baseY = Number.parseFloat(el.getAttribute('y') ?? '0');

				while (el.firstChild) el.removeChild(el.firstChild);

				// ── Main line: root + minus + sup run (flowing tspans) ─────
				for (const spec of specs.filter((s) => !s.stackRight && s.role !== 'bass')) {
					const tspan = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
					tspan.setAttribute('font-size', (baseSize * spec.size).toFixed(2));
					// The sup run rises via absolute y; x keeps flowing.
					if (spec.dyEm !== 0) {
						tspan.setAttribute('y', (baseY + spec.dyEm * baseSize).toFixed(2));
					}
					tspan.setAttribute('data-chord-part', spec.role);
					if (smallAccidental && spec.role === 'root') {
						tspan.textContent = spec.text[0];
						const accidental = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
						accidental.setAttribute('font-size', '0.66em');
						accidental.textContent = spec.text[1];
						tspan.appendChild(accidental);
					} else {
						tspan.textContent = spec.text;
					}
					el.appendChild(tspan);
				}

				// Measure painted main line, then convert middle→start anchoring
				// so absolute stack `x` means "left edge", not center.
				let mainLeft = Number.parseFloat(el.getAttribute('x') ?? '0');
				let stackX = mainLeft + baseSize * 1.4;
				try {
					const mainBox = el.getBBox();
					if (Number.isFinite(mainBox.width) && mainBox.width > 0) {
						// Painted left/right in user space (correct even when the
						// element was text-anchor="middle" on a center x).
						mainLeft = mainBox.x;
						stackX = alterationStackX(mainBox, baseSize);
						// Re-home: start-anchor at the previous painted left edge
						// so the chord does not jump when we drop "middle".
						el.setAttribute('x', mainLeft.toFixed(2));
						el.setAttribute('text-anchor', 'start');
					} else {
						el.setAttribute('text-anchor', 'start');
					}
				} catch {
					// getBBox can throw if the node is not yet in the layout tree.
					el.setAttribute('text-anchor', 'start');
				}

				// ── Paren-wrapped alteration stack, chained left→right ─────
				// "(" at stackX → column rows share one x after it → ")" at the
				// widest row's right edge. Widths come from the painted glyphs,
				// with per-glyph estimates when measurement is unavailable.
				const stackSpecs = specs.filter((s) => s.stackRight);
				if (stackSpecs.length > 0) {
					const place = (spec: (typeof stackSpecs)[number], x: number): number => {
						const tspan = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
						tspan.setAttribute('x', x.toFixed(2));
						tspan.setAttribute('y', (baseY + spec.dyEm * baseSize).toFixed(2));
						tspan.setAttribute('font-size', (baseSize * spec.size).toFixed(2));
						// Explicit start so inherited middle cannot re-center a chunk.
						tspan.setAttribute('text-anchor', 'start');
						tspan.setAttribute('data-chord-part', spec.role);
						tspan.textContent = spec.text;
						el.appendChild(tspan);
						let width = baseSize * spec.size * (spec.role === 'paren' ? 0.33 : 1.0);
						try {
							const painted = tspan.getComputedTextLength();
							if (Number.isFinite(painted) && painted > 0) width = painted;
						} catch {
							// keep the estimate
						}
						return width;
					};
					const openParen = stackSpecs[0];
					const closeParen = stackSpecs[stackSpecs.length - 1];
					const rows = stackSpecs.slice(1, -1);
					const columnX = stackX + place(openParen, stackX);
					let columnRight = columnX;
					for (const row of rows) {
						columnRight = Math.max(columnRight, columnX + place(row, columnX));
					}
					place(closeParen, columnRight);
				}

				// ── Slash bass below the main symbol ──────────────────────
				const bassSpec = specs.find((s) => s.role === 'bass');
				if (bassSpec) {
					const tspan = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
					tspan.setAttribute('x', mainLeft.toFixed(2));
					tspan.setAttribute('y', (baseY + bassSpec.dyEm * baseSize).toFixed(2));
					tspan.setAttribute('font-size', (baseSize * bassSpec.size).toFixed(2));
					tspan.setAttribute('text-anchor', 'start');
					tspan.setAttribute('data-chord-part', 'bass');
					tspan.textContent = bassSpec.text;
					el.appendChild(tspan);
				}
			}
		}
	}

	/**
	 * Drop chord symbols to MuseScore's default height. abcjs parks every
	 * chord in a system above the tallest element of the WHOLE line (one
	 * high bar lifts them all); `chordSymbolDeltas` computes per-chord
	 * corrections instead — baseline 2.5 spacings above the top line,
	 * pushed up only over x-overlapping ink. Endings/parts/tempo float
	 * above the chord row by abcjs's layout and must not veto the drop.
	 * Must run BEFORE buildHitZones so the band measurements see final
	 * chord positions.
	 */
	function dropChordSymbols(container: HTMLDivElement): void {
		for (const svg of container.querySelectorAll('svg')) {
			for (const wrapper of svg.querySelectorAll<SVGGElement>('g.abcjs-staff-wrapper')) {
				const chordEls = [...wrapper.querySelectorAll<SVGTextElement>('text.abcjs-chord')];
				if (chordEls.length === 0) continue;
				const staffEl = wrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
				if (!staffEl) continue;
				const staffBox = staffEl.getBBox();
				const chords = chordEls.map((el) => ({
					baselineY: Number.parseFloat(el.getAttribute('y') ?? ''),
					box: el.getBBox()
				}));
				const obstacles = [
					...wrapper.querySelectorAll<SVGGraphicsElement>('path, ellipse, rect, circle, polygon, line, text')
				]
					.filter(
						(leaf) =>
							!leaf.closest(
								'.abcjs-chord, .abcjs-ending, .abcjs-part, .abcjs-tempo, .abcjs-rest, .abcjs-bar-number, .hit-zone'
							)
					)
					.map((leaf) => leaf.getBBox());
				const deltas = chordSymbolDeltas(chords, obstacles, staffBox.y, staffBox.height / 4);
				const baseline = Math.min(...chords.map((chord, i) => chord.baselineY + deltas[i]));
				chordEls.forEach((el, i) => {
					const dy = keyCenterRails ? baseline - chords[i].baselineY : deltas[i];
					if (Math.abs(dy) > 0.01) {
						el.setAttribute('transform', `translate(0, ${dy.toFixed(2)})`);
					}
				});
			}
		}
	}

	/**
	 * Seat boxed rehearsal marks at the Real Book / MuseScore spot: above or
	 * just right of the treble clef on system starts, dropped toward the staff
	 * so they sit lower than the chord-symbol lane. Mid-line marks only drop.
	 */
	/**
	 * Sections whose bar 0 is a partial pickup bar → first printed (integer)
	 * beat, keyed like the hit zones. Resolved exactly as the ABC was.
	 */
	function partialBarsFor(sheet: Tune): Map<string, number> {
		const out = new Map<string, number>();
		sheet.sections.forEach((_, i) => {
			const L = resolvePickupLength(sheet, i);
			if (!L) return;
			const beat = Math.floor(pickupFirstBeat(L, sheet.timeSignature));
			if (beat > 0) out.set(`${i}:0`, beat);
		});
		return out;
	}

	/** Whole notes of silent prefix before each pickup section's engraving. */
	function pickupPrefixesFor(sheet: Tune): Map<number, number> {
		const bar = sheet.timeSignature[0] / sheet.timeSignature[1];
		const out = new Map<number, number>();
		sheet.sections.forEach((_, i) => {
			const L = resolvePickupLength(sheet, i);
			if (L) out.set(i, bar - L[0] / L[1]);
		});
		return out;
	}

	/** abcjs may put the part class on a group (letter + box) or a text node. */
	function partLabelElements(wrapper: SVGGElement): SVGGraphicsElement[] {
		return [
			...wrapper.querySelectorAll<SVGGElement>('g.abcjs-part'),
			...[...wrapper.querySelectorAll<SVGTextElement>('text.abcjs-part')].filter(
				(t) => !t.closest('g.abcjs-part')
			)
		];
	}

	/**
	 * Seat the boxed letter of a system that opens with a partial pickup bar
	 * just left of the first FULL bar’s opening barline. The ABC hands the
	 * pickup line the label of the section it leads into, since abcjs draws
	 * part labels only at a line start; this pass seats it before the first full bar.
	 * Runs once the bar zones are known, composing with the translate that
	 * repositionPartLabels already set.
	 */
	function nudgePartLabelsPastPickups(zones: BarZone[], sheet: Tune): void {
		const partial = partialBarsFor(sheet);
		if (partial.size === 0) return;
		for (let sys = 0; sys < systemBands.length; sys++) {
			const inSystem = zones.filter((z) => z.systemIdx === sys).sort((a, b) => a.x0 - b.x0);
			if (inSystem.length < 2) continue;
			const first = inSystem[0];
			if (!partial.has(`${first.sectionIdx}:${first.bar}`)) continue;
			const firstFull = inSystem.find(zone => !partial.has(`${zone.sectionIdx}:${zone.bar}`)) ?? inSystem[1];
			const wrapper = systemBands[sys].wrapper;
			const staffEl = wrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
			if (!staffEl) continue;
			const spacing = staffEl.getBBox().height / 4;
			if (!Number.isFinite(spacing) || spacing <= 0) continue;
			const parts = partLabelElements(wrapper);
			// A shared pickup system can carry several authored rehearsal marks.
			// Leave its opening mark at the clef and seat each inline mark on its bar.
			let zoneIndex = 0;
			for (const part of parts.length > 1 ? parts.slice(1) : parts) {
				let anchor = firstFull;
				if (parts.length > 1) {
					const index = inSystem.findIndex((zone, i) => i > zoneIndex && zone.bar === 0 &&
						sheet.sections[zone.sectionIdx].label.trim() === part.textContent?.trim());
					if (index < 0) continue;
					zoneIndex = index;
					const start = inSystem[index];
					anchor = inSystem.find(zone => zone.sectionIdx === start.sectionIdx &&
						!partial.has(`${zone.sectionIdx}:${zone.bar}`)) ?? start;
				}
				let box: DOMRect;
				try {
					box = part.getBBox();
				} catch {
					continue;
				}
				if (!Number.isFinite(box.width) || box.width <= 0) continue;
				const prev = part.getAttribute('transform') ?? '';
				const m = /translate\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(prev);
				const dx0 = m ? Number.parseFloat(m[1]) : 0;
				const dy0 = m ? Number.parseFloat(m[2]) : 0;
				// getBBox is local: add the prior translate to get the seated x.
				const dx = pickupPartLabelDx(
					{ x: box.x + dx0, y: box.y, width: box.width, height: box.height },
					anchor.x0,
					spacing
				);
				if (Math.abs(dx) < 0.01) continue;
				part.setAttribute('transform', `translate(${(dx0 + dx).toFixed(2)}, ${dy0.toFixed(2)})`);
			}
		}
	}

	/** Place the row number above the staff and clef. The clef group
	 * also contains the number, so measure only the clef's drawn path. */
	function positionRowNumbers(container: HTMLDivElement): void {
		for (const row of container.querySelectorAll<SVGGElement>('g.abcjs-staff-wrapper')) {
			const number = row.querySelector<SVGTextElement>('text.abcjs-bar-number');
			const staff = row.querySelector<SVGGraphicsElement>('.abcjs-staff')?.getBBox();
			const clef = row.querySelector<SVGGraphicsElement>('.abcjs-clef path[data-name^="clefs."]')?.getBBox();
			if (!number || !staff || !clef || !staff.height) continue;
			const gap = staff.height / 8;
			const box = number.getBBox();
			const dy = Math.min(clef.y, staff.y) - gap - (box.y + box.height);
			number.setAttribute('y', String(number.y.baseVal.getItem(0).value + dy));
		}
	}

	function repositionPartLabels(container: HTMLDivElement): void {
		for (const svg of container.querySelectorAll('svg')) {
			for (const wrapper of svg.querySelectorAll<SVGGElement>('g.abcjs-staff-wrapper')) {
				const staffEl = wrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
				if (!staffEl) continue;
				const staffBox = staffEl.getBBox();
				const spacing = staffBox.height / 4;
				if (!Number.isFinite(spacing) || spacing <= 0) continue;

				const clefEl = wrapper.querySelector<SVGGraphicsElement>('.abcjs-clef');
				const clefBox = clefEl ? clefEl.getBBox() : null;
				// Bar numbers share the system-start corner — keep the mark above them.
				const barNumberBoxes: { x: number; y: number; width: number; height: number }[] = [];
				for (const bn of wrapper.querySelectorAll<SVGGraphicsElement>(
					'.abcjs-bar-number, text.abcjs-bar-number'
				)) {
					try {
						const b = bn.getBBox();
						if (Number.isFinite(b.width) && b.width > 0) {
							barNumberBoxes.push({ x: b.x, y: b.y, width: b.width, height: b.height });
						}
					} catch {
						/* skip */
					}
				}

				for (const part of partLabelElements(wrapper)) {
					let box: DOMRect;
					try {
						box = part.getBBox();
					} catch {
						continue;
					}
					if (!Number.isFinite(box.width) || box.width <= 0) continue;
					const { dx, dy } = partLabelDelta(
						{ x: box.x, y: box.y, width: box.width, height: box.height },
						clefBox
							? { x: clefBox.x, y: clefBox.y, width: clefBox.width, height: clefBox.height }
							: null,
						staffBox.y,
						part.classList.contains('abcjs-m0'),
						spacing,
						barNumberBoxes
					);
					if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) continue;
					const prev = part.getAttribute('transform') ?? '';
					const m = /translate\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(prev);
					const dx0 = m ? Number.parseFloat(m[1]) : 0;
					const dy0 = m ? Number.parseFloat(m[2]) : 0;
					part.setAttribute(
						'transform',
						`translate(${(dx0 + dx).toFixed(2)}, ${(dy0 + dy).toFixed(2)})`
					);
				}
			}
		}
	}

	/**
	 * Horizontal micro-layout: nudge overlapping neighbouring chords (and
	 * chords sitting on tall ink) rightward so stacked symbols stay readable.
	 * Composes with any vertical translate already set by dropChordSymbols.
	 */
	function nudgeChordSymbols(container: HTMLDivElement): void {
		for (const svg of container.querySelectorAll('svg')) {
			for (const wrapper of svg.querySelectorAll<SVGGElement>('g.abcjs-staff-wrapper')) {
				const chordEls = [...wrapper.querySelectorAll<SVGTextElement>('text.abcjs-chord')];
				if (chordEls.length < 1) continue;
				const staffEl = wrapper.querySelector<SVGGraphicsElement>('.abcjs-staff');
				if (!staffEl) continue;
				const spacing = staffEl.getBBox().height / 4;
				// getBBox leaves out the element's own transform, which is where
				// dropChordSymbols put each chord: measure the chords as drawn.
				const boxes = chordEls.map((el) => {
					const b = el.getBBox();
					const m = /translate\(\s*[-\d.]+\s*,\s*([-\d.]+)\s*\)/.exec(el.getAttribute('transform') ?? '');
					return { x: b.x, y: b.y + (m ? Number.parseFloat(m[1]) : 0), width: b.width, height: b.height };
				});
				const obstacles = [
					...wrapper.querySelectorAll<SVGGraphicsElement>('path, ellipse, rect, circle, polygon, line')
				]
					.filter(
						(leaf) =>
							!leaf.closest(
								'.abcjs-chord, .abcjs-ending, .abcjs-part, .abcjs-tempo, .abcjs-bar-number, .hit-zone, .range-marker'
							)
					)
					.map((leaf) => leaf.getBBox());
				// The melody may place the center of a wide chord less than
				// half a symbol from a barline. Seat its root inside that bar
				// without moving the attack or crowding the following chord.
				const bars = keyCenterRails
					? [...wrapper.querySelectorAll<SVGGElement>('g.abcjs-bar.abcjs-v0')].map(bar => bar.getBBox())
					: [];
				const seats = boxes.map(box => {
					const bar = bars.find(b => b.x >= box.x - 1 && b.x < box.x + box.width / 2);
					return bar ? { ...box, x: bar.x + bar.width + 1 } : box;
				});
				const dxs = chordHorizontalNudges(seats, obstacles, spacing)
					.map((dx, i) => dx + seats[i].x - boxes[i].x);
				chordEls.forEach((el, i) => {
					if (Math.abs(dxs[i]) < 0.01) return;
					const prev = el.getAttribute('transform') ?? '';
					const m = /translate\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(prev);
					const dy = m ? Number.parseFloat(m[2]) : 0;
					const dx0 = m ? Number.parseFloat(m[1]) : 0;
					el.setAttribute(
						'transform',
						`translate(${(dx0 + dxs[i]).toFixed(2)}, ${dy.toFixed(2)})`
					);
				});
			}
		}
	}

	/** The rendered SVG group for an anchor's note, resolved by charspan. */
	function elementForAnchor(
		visualObj: AdapterVisualObj,
		anchor: NoteAnchor
	): SVGGraphicsElement | null {
		const el = findVoiceItem(visualObj, anchor.startChar)?.abselem?.elemset?.[0];
		return el instanceof SVGGraphicsElement ? el : null;
	}

	/**
	 * MuseScore-style glissando: a wavy line connecting the two noteheads
	 * (abcjs has no native glissando). Anchors flag the SOURCE note; the
	 * target is the next pitched note. Pairs split across rendered lines
	 * are skipped, as are pairs too close to fit a wave.
	 */
	function drawGlissandi(visualObj: AdapterVisualObj, anchors: NoteAnchor[]): void {
		anchors.forEach((anchor, i) => {
			if (!anchor.gliss) return;
			const tgtAnchor = anchors.slice(i + 1).find((a) => !a.rest);
			if (!tgtAnchor) return;
			const src = elementForAnchor(visualObj, anchor);
			const tgt = elementForAnchor(visualObj, tgtAnchor);
			if (!src || !tgt) return;
			const svg = src.ownerSVGElement;
			if (!svg || tgt.ownerSVGElement !== svg) return;
			const system = src.closest('.abcjs-staff-wrapper');
			if (!system || tgt.closest('.abcjs-staff-wrapper') !== system) return;
			const staff = system.querySelector<SVGGraphicsElement>('.abcjs-staff');
			if (!staff) return;
			const spacing = staff.getBBox().height / 4;
			const srcHead = (src.querySelector('.abcjs-notehead') ?? src) as SVGGraphicsElement;
			const tgtHead = (tgt.querySelector('.abcjs-notehead') ?? tgt) as SVGGraphicsElement;
			const wave = glissandoWave(srcHead.getBBox(), tgtHead.getBBox(), spacing);
			if (!wave) return;
			const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			path.setAttribute('d', wave.d);
			path.setAttribute('fill', 'none');
			path.setAttribute('stroke', 'currentColor');
			path.setAttribute('stroke-width', wave.strokeWidth);
			path.setAttribute('stroke-linecap', 'round');
			path.setAttribute('class', 'abcjs-glissando');
			system.appendChild(path);
		});
	}

	/**
	 * The same exact targets for GAP rests (2026-10-16): a click on one goes
	 * straight to `onGapClick` instead of abcjs's proximity resolver.
	 */
	function addGapHitTargets(visualObj: AdapterVisualObj, anchors: GapAnchor[]): void {
		for (const anchor of anchors) {
			const el = findVoiceItem(visualObj, anchor.startChar)?.abselem?.elemset?.[0];
			if (!(el instanceof SVGGraphicsElement)) continue;
			const box = el.getBBox();
			const rect = makeHitRect({ x: box.x - 2, y: box.y - 2, w: box.width + 4, h: box.height + 4 }, 'element-hit');
			rect.setAttribute('data-gap-offset', String(anchor.offset));
			rect.setAttribute('aria-hidden', 'true');
			for (const type of ['mousedown', 'mouseup', 'touchstart', 'touchend']) {
				el.addEventListener(type, (event) => event.stopPropagation());
			}
			const gap = { sectionIdx: anchor.sectionIdx, offset: anchor.offset, duration: anchor.duration };
			el.addEventListener('click', (event) => {
				event.stopPropagation();
				onGapClick?.(gap);
			});
			el.prepend(rect);
		}
	}

	/** Put small, exact selection targets above chord cells and ledger/rehearsal ink. */
	function addElementHitTargets(visualObj: AdapterVisualObj, anchors: NoteAnchor[]): void {
		const seen = new Set<SVGGraphicsElement>();
		for (const anchor of anchors) {
			const element = elementForAnchor(visualObj, anchor);
			if (!element || seen.has(element)) continue;
			seen.add(element);
			const glyph = (element.querySelector('.abcjs-notehead') ?? element) as SVGGraphicsElement;
			const box = glyph.getBBox();
			const rect = makeHitRect({ x: box.x - 2, y: box.y - 2, w: box.width + 4, h: box.height + 4 }, 'element-hit');
			rect.setAttribute('data-note-index', String(anchor.sourceIndex));
			rect.setAttribute('aria-hidden', 'true');
			// Route glyph clicks exactly as well as the padded target. abcjs's
			// proximity resolver can choose a bar/other voice for a tied note.
			for (const type of ['mousedown', 'mouseup', 'touchstart', 'touchend']) {
				element.addEventListener(type, event => event.stopPropagation());
			}
			element.addEventListener('click', (event) => {
				event.stopPropagation();
				onSelect?.(anchor.sourceIndex, { shiftKey: (event as MouseEvent).shiftKey });
			});
			element.prepend(rect);
		}
		// Keep document-order navigation intact, including unanchored gap rests.
		// Raising the groups lets their own notehead/rest targets win overlaps.
		for (const element of containerEl?.querySelectorAll('.abcjs-note, .abcjs-rest') ?? []) {
			element.parentElement?.append(element);
		}
	}

	/** Colour the selected element's group(s), resolved from anchor charspans. */
	function applySelectionHighlight(
		visualObj: AdapterVisualObj,
		anchors: NoteAnchor[],
		index: number | null,
		endIndex: number | null = null
	): void {
		if (index === null) return;
		if (endIndex !== null && endIndex !== index) {
			// A range: every element between the two ends, inclusive.
			for (let i = Math.min(index, endIndex); i <= Math.max(index, endIndex); i++) {
				applySelectionHighlight(visualObj, anchors, i);
			}
			return;
		}
		// A fanned-out source rest owns several display segments — highlight all
		// of them. A source rest swallowed by a merged display rest has no exact
		// anchor; fall back to the rest anchor whose source range contains it.
		let targets = anchors.filter((a) => a.sourceIndex === index);
		if (targets.length === 0) {
			targets = anchors.filter(
				(a) =>
					a.rest &&
					a.sourceIndexEnd !== undefined &&
					index >= a.sourceIndex &&
					index <= a.sourceIndexEnd
			);
		}
		for (const anchor of targets) {
			const element = elementForAnchor(visualObj, anchor);
			if (!element || element.classList.contains('selected-note')) continue;
			element.classList.add('selected-note');
			const box = element.getBBox();
			const outline = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
			outline.setAttribute('class', 'selection-outline');
			outline.setAttribute('x', String(box.x - 4));
			outline.setAttribute('y', String(box.y - 4));
			outline.setAttribute('width', String(box.width + 8));
			outline.setAttribute('height', String(box.height + 8));
			outline.setAttribute('rx', '4');
			outline.setAttribute('aria-hidden', 'true');
			element.prepend(outline);
		}
	}
</script>

<div
	style:--notation-beat-progress={playheadStyle === 'beat-line' ? beatProgress : undefined}
	class={['notation-container', frameless ? 'frameless' : 'rounded-lg p-4', { 'lead-sheet': keyCenterRails }]}
	class:chart-practice={variant === 'practice'}
	class:editable={!!onSelect}
	class:editing-labels={!!sectionEditor}
	class:chart-print={variant === 'print'}
	class:has-custom-title={!!titleArea || variant === 'practice'}
	class:has-engraved-masthead={showEngravedMasthead}
	data-chart-variant={variant}
>
	<!-- "Chart" liner — practice chrome only; print mode lets the engraved
	     masthead own the top of the page. -->
	{#if variant === 'practice' && !frameless}
		<div class="mb-4 flex items-center gap-2">
			<span class="smallcaps text-[var(--color-brass)]">Chart</span>
			<div class="jazz-rule flex-1"></div>
		</div>
	{/if}
	{#if titleArea}
		{@render titleArea()}
	{/if}
	{#if phrase || tune}
		<div class="relative">
			<!-- Fixed-height teleprompter viewport while following; transform lives on
			     an inner layer so abcjs's render root is never the transformed node. -->
			<div
				bind:this={viewportEl}
				class="chart-scroll-viewport"
				class:following={autoScrollPlayhead}
				data-testid="chart-scroll-viewport"
				data-follow-offset={autoScrollPlayhead ? String(followOffsetPx) : undefined}
			>
				<div
					class="chart-follow-layer"
					style={autoScrollPlayhead ? `transform: translateY(${followOffsetPx}px)` : undefined}
				>
					<div bind:this={containerEl} class="abcjs-container"></div>
					{#if engineFailed}
						<p
							class="py-3 text-center text-sm italic text-[var(--color-text-secondary)]"
							role="status"
							data-testid="chart-load-error"
						>
							Couldn't load the notation — reload to try again.
						</p>
					{/if}
				</div>
			</div>
			{#if chordEdit && overlayBox}
				<input
					bind:this={chordInputEl}
					bind:value={chordInputValue}
					onkeydown={handleChordKeydown}
					onblur={handleChordBlur}
					autocomplete="off"
					spellcheck="false"
					data-testid="chord-input"
					aria-label="Chord at section {chordEdit.sectionIdx + 1}, bar {chordEdit.bar + 1}, beat {chordEdit.beat + 1}"
					style="left: {overlayBox.leftPct}%; top: {overlayBox.topPct}%; width: {overlayBox.widthPct}%"
					class="absolute z-10 rounded px-1 py-0.5 text-center text-xs outline-none ring-2 {errorFlash
						? 'bg-[var(--color-error)]/15 ring-[var(--color-error)]'
						: 'bg-[var(--color-bg-secondary)] ring-[var(--color-accent)]'}"
				/>
			{/if}
			{#if sectionEditor}
				<SectionLabelOverlay marks={labelMarks} bars={labelBars} {...sectionEditor} />
			{/if}
		</div>
	{:else}
		<div class="flex h-24 items-center justify-center italic text-[var(--color-text-secondary)]">
			No phrase loaded
		</div>
	{/if}
</div>

<style>
	.editing-labels :global(.abcjs-part) { visibility: hidden; }
	.notation-container :global(svg) {
		width: 100%;
		max-width: 100%;
	}
	/* Playback-follow viewport: fixed height teleprompter window (like lick
	   practice's fixed row stack) — not max-height, so clientHeight cannot
	   collapse when transformed content is measured. Idle, it is inert so the
	   chart lays out and the inline chord editor overlays as before. */
	.chart-scroll-viewport.following {
		height: 60vh;
		overflow: hidden;
	}
	/* Continuous follow-scroll: motion is rAF-driven translateY (no CSS
	   transition — same model as lick-practice UpcomingKeysDisplay). */
	.chart-scroll-viewport.following .chart-follow-layer {
		will-change: transform;
	}

	/* ── Practice (dark): hierarchical ink, not flat recolor ─────────────── */
	.chart-practice {
		background: var(--color-bg-secondary);
	}
	/* A frameless chart lives inside its host's frame — no panel of its own. */
	.notation-container.frameless {
		background: transparent;
	}
	/* Staff lines: lighter than noteheads so the music reads first. */
	.chart-practice:not(.lead-sheet) :global(svg .abcjs-staff path),
	.chart-practice:not(.lead-sheet) :global(svg .abcjs-staff line) {
		stroke: color-mix(in srgb, var(--color-text) 42%, transparent) !important;
		fill: none !important;
	}
	/* Barlines slightly stronger than staff. */
	.chart-practice :global(svg .abcjs-bar path),
	.chart-practice :global(svg .abcjs-bar line),
	.chart-practice :global(svg .abcjs-bar rect) {
		stroke: color-mix(in srgb, var(--color-text) 78%, transparent) !important;
	}
	/* Noteheads / stems / beams / rests — full ink. */
	.chart-practice :global(svg .abcjs-note path),
	.chart-practice :global(svg .abcjs-note ellipse),
	.chart-practice :global(svg .abcjs-note circle),
	.chart-practice :global(svg .abcjs-note line),
	.chart-practice :global(svg .abcjs-rest path),
	.chart-practice :global(svg .abcjs-rest line),
	.chart-practice :global(svg .abcjs-beam path),
	.chart-practice :global(svg .abcjs-beam line),
	.chart-practice :global(svg .abcjs-ledger path),
	.chart-practice :global(svg .abcjs-ledger line),
	.chart-practice :global(svg .abcjs-stem path),
	.chart-practice :global(svg .abcjs-stem line),
	.chart-practice :global(svg .abcjs-slur path),
	.chart-practice :global(svg .abcjs-tie path),
	.chart-practice :global(svg .abcjs-glissando) {
		stroke: var(--color-text) !important;
	}
	.chart-practice :global(svg .abcjs-note path),
	.chart-practice :global(svg .abcjs-note ellipse),
	.chart-practice :global(svg .abcjs-note circle),
	.chart-practice :global(svg .abcjs-rest path) {
		fill: var(--color-text) !important;
	}
	/* Clefs / time / key — mid weight. */
	.chart-practice :global(svg .abcjs-clef path),
	.chart-practice :global(svg .abcjs-time-signature path),
	.chart-practice :global(svg .abcjs-key-signature path),
	.chart-practice :global(svg .abcjs-accidental path) {
		stroke: color-mix(in srgb, var(--color-text) 88%, transparent) !important;
		fill: color-mix(in srgb, var(--color-text) 88%, transparent) !important;
	}
	/* Chord symbols: the app-wide chord face (Fraunces + Edwin glyphs). */
	.chart-practice :global(svg text.abcjs-chord),
	.chart-practice :global(svg .abcjs-chord) {
		fill: var(--chord-ink) !important;
		font-family: var(--chord-font) !important;
		font-weight: var(--chord-font-weight);
	}
	/* Rehearsal marks — bold letter + hollow square (abcjs path box). */
	.chart-practice :global(svg text.abcjs-part),
	.chart-practice :global(svg .abcjs-part) {
		fill: var(--color-text) !important;
		font-family: Fraunces, Georgia, 'Times New Roman', serif !important;
		font-weight: 700;
	}
	/* abcjs draws the box as a filled path frame (stroke:none); paint with ink. */
	.chart-practice :global(svg .abcjs-part path[data-name='box']),
	.chart-practice :global(svg g.abcjs-part path[data-name='box']) {
		fill: var(--color-text) !important;
		stroke: none !important;
	}
	.chart-practice :global(svg text) {
		fill: var(--color-text) !important;
	}

	/* ── Print / stand chart: masthead on, theme-aware paper ───────────────
	   Dark app theme keeps the dark secondary surface (no forced cream paper).
	   Light theme gets Real Book off-white. Ink follows --color-text. */
	.chart-print {
		background: var(--color-bg-secondary);
		color: var(--color-text);
		border: 1px solid color-mix(in srgb, var(--color-text) 12%, transparent);
		box-shadow: 0 1px 2px color-mix(in srgb, var(--color-text) 6%, transparent);
	}
	:global(:root.light) .chart-print {
		background: #f7f4ec;
		color: #1a1a1a;
		border-color: color-mix(in srgb, #1a1a1a 12%, transparent);
	}
	.chart-print:not(.lead-sheet) :global(svg .abcjs-staff path),
	.chart-print:not(.lead-sheet) :global(svg .abcjs-staff line) {
		stroke: color-mix(in srgb, var(--color-text) 45%, transparent) !important;
		fill: none !important;
	}
	:global(:root.light) .chart-print:not(.lead-sheet) :global(svg .abcjs-staff path),
	:global(:root.light) .chart-print:not(.lead-sheet) :global(svg .abcjs-staff line) {
		stroke: color-mix(in srgb, #1a1a1a 45%, transparent) !important;
	}
	.chart-print :global(svg .abcjs-bar path),
	.chart-print :global(svg .abcjs-bar line),
	.chart-print :global(svg .abcjs-bar rect) {
		stroke: var(--color-text) !important;
	}
	.chart-print :global(svg path),
	.chart-print :global(svg line) {
		stroke: var(--color-text) !important;
	}
	.chart-print :global(svg .abcjs-note path),
	.chart-print :global(svg .abcjs-note ellipse),
	.chart-print :global(svg .abcjs-note circle),
	.chart-print :global(svg .abcjs-rest path) {
		fill: var(--color-text) !important;
		stroke: var(--color-text) !important;
	}
	.chart-print :global(svg text) {
		fill: var(--color-text) !important;
	}
	:global(:root.light) .chart-print :global(svg .abcjs-bar path),
	:global(:root.light) .chart-print :global(svg .abcjs-bar line),
	:global(:root.light) .chart-print :global(svg .abcjs-bar rect),
	:global(:root.light) .chart-print :global(svg path),
	:global(:root.light) .chart-print :global(svg line) {
		stroke: #1a1a1a !important;
	}
	:global(:root.light) .chart-print :global(svg .abcjs-note path),
	:global(:root.light) .chart-print :global(svg .abcjs-note ellipse),
	:global(:root.light) .chart-print :global(svg .abcjs-note circle),
	:global(:root.light) .chart-print :global(svg .abcjs-rest path) {
		fill: #1a1a1a !important;
		stroke: #1a1a1a !important;
	}
	:global(:root.light) .chart-print :global(svg text) {
		fill: #1a1a1a !important;
	}
	.chart-print :global(svg text.abcjs-chord),
	.chart-print :global(svg .abcjs-chord) {
		font-family: var(--chord-font) !important;
		font-weight: var(--chord-font-weight);
	}
	.chart-print :global(svg text.abcjs-title) {
		font-family: Fraunces, Georgia, 'Times New Roman', serif !important;
		font-weight: 600;
	}
	.chart-print :global(svg text.abcjs-composer),
	.chart-print :global(svg text.abcjs-rhythm) {
		font-family: Fraunces, Georgia, 'Times New Roman', serif !important;
	}
	.chart-print :global(svg text.abcjs-part),
	.chart-print :global(svg .abcjs-part) {
		font-family: Fraunces, Georgia, 'Times New Roman', serif !important;
		font-weight: 700;
	}
	.chart-print :global(svg .abcjs-part path[data-name='box']),
	.chart-print :global(svg g.abcjs-part path[data-name='box']) {
		fill: var(--color-text) !important;
		stroke: none !important;
	}
	:global(:root.light) .chart-print :global(svg .abcjs-part path[data-name='box']),
	:global(:root.light) .chart-print :global(svg g.abcjs-part path[data-name='box']) {
		fill: #1a1a1a !important;
	}
	/* Measure numbers — quiet navigation marks at system starts. */
	/* Measure numbers — quiet, small navigation marks at system starts. */
	.chart-practice :global(svg .abcjs-bar-number),
	.chart-practice :global(svg text.abcjs-bar-number),
	.chart-print :global(svg .abcjs-bar-number),
	.chart-print :global(svg text.abcjs-bar-number) {
		font-family: Fraunces, Georgia, 'Times New Roman', serif !important;
		font-style: italic;
		opacity: 0.5;
		font-size: 0.72em;
	}
	/* Stacked [2] volta/beam line art may be matrix-scaled; keep strokes crisp.
	   Notes/chords/bars use pure translate only (see ending-align-dom). */
	.notation-container :global(svg g.abcjs-ending-align g.abcjs-ending path),
	.notation-container :global(svg g.abcjs-ending-align g.abcjs-ending line) {
		vector-effect: non-scaling-stroke;
	}
	/* Structured chord parts — root/minus on the baseline, the rest raised. */
	.notation-container :global(svg text.abcjs-chord tspan[data-chord-part='paren']) {
		opacity: 0.85;
	}
	.notation-container :global(svg text.abcjs-chord tspan[data-chord-part='bass']) {
		opacity: 0.9;
	}

	/* Invisible click targets over the chart; hover hints at the live zone */
	.notation-container :global(svg .hit-zone) {
		fill: transparent;
		stroke: none;
	}
	.notation-container :global(svg .bar-hit) {
		cursor: pointer;
	}
	.notation-container :global(svg .bar-hit:hover) {
		fill: var(--color-accent);
		fill-opacity: 0.05;
	}
	.notation-container :global(svg .chord-hit) {
		cursor: text;
	}
	.notation-container :global(svg .chord-hit:hover) {
		fill: var(--color-accent);
		fill-opacity: 0.08;
	}
	/* Practice mode: page UI owns the title; suppress abcjs masthead. */
	.notation-container.has-custom-title :global(.abcjs-title),
	.chart-practice :global(.abcjs-title),
	.chart-practice :global(.abcjs-composer),
	.chart-practice :global(.abcjs-rhythm) {
		display: none;
	}
	/* Cursor affordance: notes and rests are clickable */
	.notation-container :global(.abcjs-note),
	.notation-container :global(.abcjs-rest) {
		cursor: pointer;
	}
	.editable :global(.abcjs-ledger),
	.editable :global(.abcjs-staff) {
		pointer-events: none;
	}
	.editable :global(.element-hit) {
		fill: transparent !important;
		stroke: none !important;
		pointer-events: all;
	}
	.notation-container {
		--notation-selection-color: #4bbbd5;
	}
	:global(:root.light) .notation-container {
		--notation-selection-color: #006b85;
	}
	/* User-selected element — colored notehead + stem (or rest glyph) so it
	   stands out on the staff. Includes the group itself in case abcjs renders
	   the glyph directly on that element rather than on a child path/ellipse/
	   circle. abcjs classes rests .abcjs-rest, not .abcjs-note. */
	.notation-container :global(.abcjs-note.selected-note),
	.notation-container :global(.abcjs-note.selected-note path),
	.notation-container :global(.abcjs-note.selected-note ellipse),
	.notation-container :global(.abcjs-note.selected-note circle),
	.notation-container :global(.abcjs-rest.selected-note),
	.notation-container :global(.abcjs-rest.selected-note path) {
		fill: var(--notation-selection-color) !important;
		stroke: var(--notation-selection-color) !important;
	}
	.notation-container :global(.abcjs-note.selected-note line) {
		stroke: var(--notation-selection-color) !important;
	}
	.notation-container :global(.selection-outline) {
		fill: color-mix(in srgb, var(--notation-selection-color) 15%, transparent);
		stroke: var(--notation-selection-color);
		stroke-width: 1.5px;
		vector-effect: non-scaling-stroke;
		pointer-events: none;
	}
	/* Light print styling must not mask the editor's selected glyph. */
	:global(:root.light) .notation-container :global(svg .selected-note path),
	:global(:root.light) .notation-container :global(svg .selected-note ellipse),
	:global(:root.light) .notation-container :global(svg .selected-note circle) {
		fill: var(--notation-selection-color) !important;
		stroke: var(--notation-selection-color) !important;
	}
	:global(:root.light) .notation-container :global(svg .selected-note line) {
		stroke: var(--notation-selection-color) !important;
	}
	/* Playback cursor — brass to contrast the accent-colored selection.
	   Declared after selected-note so the cursor wins if both land on one note. */
	.notation-container :global(.abcjs-note.cursor-note),
	.notation-container :global(.abcjs-note.cursor-note path),
	.notation-container :global(.abcjs-note.cursor-note ellipse),
	.notation-container :global(.abcjs-note.cursor-note circle) {
		fill: var(--color-brass) !important;
		stroke: var(--color-brass) !important;
	}
	.notation-container :global(.abcjs-note.cursor-note line) {
		stroke: var(--color-brass) !important;
	}
	/* Insertion-point range bands — translucent status tints under the glyphs. */
	.notation-container :global(svg .range-marker) {
		stroke: none;
		pointer-events: none;
	}
	.notation-container :global(svg .key-center-ink rect) { fill:currentColor; fill-opacity:.22; stroke:none; }
	.notation-container :global(svg [data-treatment="staff-wash"] rect) { fill-opacity:.15; }
	.notation-container :global(svg .playhead-wash-subtle) {
		fill: var(--color-text);
		fill-opacity: 0.045;
		stroke: none !important;
	}
	.notation-container :global(svg .key-center-band) {
		fill-opacity: 0.09;
		stroke-opacity: 0.65;
		stroke-width: 0.8;
	}
	.notation-container :global(svg .range-marker.marker-upcoming) {
		fill: var(--color-accent);
		fill-opacity: 0.08;
	}
	.notation-container :global(svg .range-marker.marker-active) {
		fill: var(--color-phase-play);
		fill-opacity: 0.18;
	}
	.notation-container :global(svg .range-marker.marker-hit) {
		fill: var(--color-success);
		fill-opacity: 0.12;
	}
	.notation-container :global(svg .range-marker.marker-missed) {
		fill: var(--color-error);
		fill-opacity: 0.1;
	}
	/* Current-bar playhead colors. drawPlayhead sets the geometry. */
	.notation-container :global(svg .playhead-beat-line) {
		transform-box: fill-box;
		transform-origin: left center;
		transform: scaleX(var(--notation-beat-progress, 1));
	}
	.notation-container :global(svg .playhead-under-bar) {
		fill: var(--color-brass);
		fill-opacity: 0.9;
		stroke: none !important;
	}
	.notation-container :global(svg .playhead-box) {
		fill: none;
		stroke: var(--color-brass) !important;
		stroke-width: 2;
	}
	/* Band labels (lick / progression names) — colored to match their band.
	   The dark-mode text rule targets svg text broadly, so these need !important
	   to keep their band color. */
	.notation-container :global(svg text.range-marker-label) {
		stroke: none !important;
		font-weight: 600;
		pointer-events: none;
	}
	.notation-container :global(svg text.range-marker-label.marker-label-upcoming) {
		fill: var(--color-accent) !important;
	}
	.notation-container :global(svg text.range-marker-label.marker-label-active) {
		fill: var(--color-phase-play) !important;
	}
	.notation-container :global(svg text.range-marker-label.marker-label-hit) {
		fill: var(--color-success) !important;
	}
	.notation-container :global(svg text.range-marker-label.marker-label-missed) {
		fill: var(--color-error) !important;
	}
</style>
