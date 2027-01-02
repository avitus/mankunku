# Mankunku Design System: Studio Desk, Music and Editing

## Goals

Mankunku has two functionally distinct practice modes that diverge in how they work. Users need a clear, persistent visual signal of which mode they're in, without the app feeling like two unrelated products. On top of that, the product wears a Blue Note Records / LP-sleeve visual identity — warm brass accents, a display serif, subtle film grain — so that the chrome feels like jazz reference material, not a generic dashboard.

This spec defines:

1. A **three-domain color identity** (Ear Training / Lick Practice / Neutral)
2. The **specific colors** used in each domain, plus the decorative brass palette
3. The **surfaces** where the domain color appears
4. A **single-variable implementation** that requires minimal changes to existing components
5. The **typography, rules, and grain utilities** that carry the Blue Note mood
6. Shared **notation, step-entry, playback and review contracts**
7. The approved **library, listening desk, editor and import patterns**

The guiding principle is **subtle but unmissable**. The domain color must be obvious at a glance, but never overwhelming. Real estate is reserved for music, not chrome.

## Domains

### 1. Ear Training (peacock teal)

Routes that belong to the ear-training domain:

- `/ear-training` — main ear-training session (`/practice` is a 308 redirect to it)
- `/scales` — scale practice (ear-training subset)
- `/progress` — session history & adaptive difficulty

**Identity color**: peacock teal. This is the default `--color-accent` — ear-training owns the unadorned `:root` palette.

| Mode  | Token                  | Hex       | Notes                                      |
| ----- | ---------------------- | --------- | ------------------------------------------ |
| Dark  | `--color-accent`       | `#2e8b9e` | Blue Note peacock teal                     |
| Dark  | `--color-accent-hover` | `#1f6b7a` | one shade darker                           |
| Light | `--color-accent`       | `#15667a` | deeper teal for contrast on light bg       |
| Light | `--color-accent-hover` | `#0f4e5c` | one shade darker                           |

### 2. Lick Practice (warm terracotta)

Routes that belong to the lick-practice domain:

- `/lick-practice` — setup
- `/lick-practice/session` — running session

**Identity color**: warm terracotta / burnt sienna. This is the LP-sleeve counterpart to the ear-training teal — complementary in hue, same visual weight, reads as jazz-era rather than "success/error" signal.

| Mode  | Token                                | Hex       | Notes                                    |
| ----- | ------------------------------------ | --------- | ---------------------------------------- |
| Dark  | `--color-accent` (overridden)        | `#c96a3e` | Warm terracotta                          |
| Dark  | `--color-accent-hover` (overridden)  | `#a64f27` | one shade darker                         |
| Light | `--color-accent` (overridden)        | `#a84a26` | darkened for readability on light bg     |
| Light | `--color-accent-hover` (overridden)  | `#8a3b1c` | one shade darker                         |

### 3. Neutral

Routes that belong to neither domain (or that serve both):

- `/` — home
- `/licks`, `/licks/[id]` — your lick book (used by both modes)
- `/licks/add`, `/licks/editor`, `/licks/record` — adding new licks (book-building, not practice)
- `/tunes` and its subroutes — the tune songbook, including the scored `/tunes/[id]?licks=1` session (a tune take is not a lick-practice session; it earns no domain accent)
- `/tricks`, `/tricks/[id]` — the melodic-device catalog and its mastery ladders (the *session* they launch runs under `/lick-practice`, which is where the terracotta appears)
- `/settings` — global app settings
- `/docs` and its subroutes — in-app documentation
- `/auth`, `/diagnostics`, `/admin` and their subroutes — utility pages

**Identity color**: slate / desaturated. The neutral domain has no strong accent — interactive elements use `--color-text-secondary` or a slate neutral, and CTAs typically use `--color-bg-tertiary` backgrounds instead of an accent fill.

| Mode  | Token                                | Hex       | Notes                                         |
| ----- | ------------------------------------ | --------- | --------------------------------------------- |
| Dark  | `--color-accent` (overridden)        | `#94a3b8` | Tailwind slate-400, matches secondary text    |
| Dark  | `--color-accent-hover` (overridden)  | `#cbd5e1` | one shade lighter                             |
| Light | `--color-accent` (overridden)        | `#475569` | Tailwind slate-600, matches secondary text    |
| Light | `--color-accent-hover` (overridden)  | `#334155` | one shade darker                              |

The neutral domain inherits the secondary text color as its accent so that nothing on a neutral page reads as "primary action color." Buttons and chips on neutral pages should prefer `var(--color-bg-tertiary)` backgrounds with `var(--color-text)` text.

## Decorative brass palette

Alongside the functional domain accent, a second palette drawing from Blue Note Records cover art provides chrome and warmth. Brass tokens are decorative — they never replace the functional domain accent or signal interactivity — with one semantic borrowing: the practice-phase alias `--color-phase-play` resolves to brass (see [Practice-phase colours](#practice-phase-colours)).

| Token                 | Dark hex  | Light hex | Usage                                                                      |
| --------------------- | --------- | --------- | -------------------------------------------------------------------------- |
| `--color-brass`       | `#c8923d` | `#8b6a2f` | Wordmark, jazz rules, active underlines, streak number, calendar heatmap   |
| `--color-brass-soft`  | `#e2b875` | `#a8853e` | Secondary brass (hover glows, softer chrome)                               |
| `--color-paper`       | `#1a1410` | `#f5efe3` | Warm paper-like backgrounds for LP-sleeve panels                           |

### Audio level meters

Ear Training, Daily and Deep Practice, Settings and both Musicality mixers
use a fixed signal palette. The activity accent and theme never recolor a lamp.

| Token | Value | Purpose |
|---|---|---|
| `--color-meter-signal` | `#4DDBC3` | Teal for signal up to the peak segment |
| `--color-meter-limit` | `#FF625C` | Coral red for the top segment and the mic saturation lamp |
| `--color-meter-well` | `#101B2A` | Dark recess in both themes |
| `--color-meter-off` | `#304154` | Unlit lamps |
| `--color-meter-limit-text` | `#FF9C96` dark, `#AD252E` light | Warning labels on the surrounding panel |

A peak at or above −1 dBFS lights the red segment. A brief peak alone
does not establish clipping. The separate red side lamp and text appear
when the input monitor detects sustained saturation. Peak hold dims the
same segment color. The green backing-cancellation lamp is independent.

Use `MicMeter` for the small and large microphone displays and
`ListeningMixer` for the vertical channel meters. Both use `METER_LIMIT_DB`.
MagicPath reference designs are **Mic Level · Studio Meter** and
**Mankunku · Design System** (1.11).

### On-air red

A vintage recording-booth red used for the active / stop state of the practice and record buttons, and the console rocker LED. The approved Listen design now uses orange instead; see the migration status below.

| Token                 | Dark hex  | Light hex | Usage                                                          |
| --------------------- | --------- | --------- | -------------------------------------------------------------- |
| `--color-onair`       | `#a8463a` | `#8a3328` | "Recording" / "stop" state on practice and record buttons      |
| `--color-onair-hover` | `#8a3428` | `#6a2418` | Hover                                                          |

### Practice-phase colours

Every listen/play indicator — the phase tab and its lamp on the lick-practice stack, the recording ring, the cue pill on record-a-lick, the ear-training status line, tune practice's head / your-turn captions and the open insertion window — reads two semantic aliases, never the palette tokens directly:

The approved design-system contract (2026-10-14) is **Listen = warm orange,
Play = brass**. This replaces the older red Listen direction: the user found
red too close to an error signal. Use separate phase aliases, even when their
palette hue is borrowed from an activity color.

| Meaning | Prototype token | Dark value / text | Native status |
| --- | --- | --- | --- |
| App demonstrates / Listen | `--mk-phase-listen`, `--mk-phase-listen-text` | `#c96a3e` / `#e09972` | Daily desk uses the approved orange; other native phase surfaces await migration |
| User's turn / Play | `--mk-phase-play` | brass / brass soft | Existing `--color-phase-play` |
| Stop / recording button | `--mk-onair` | `#a8463a` | Existing `--color-onair` |

**Native scope:** Daily sets the phase alias on its session panel and uses the theme’s text-safe Studio Desk orange for the cue label. Elsewhere, `src/app.css` still maps
`--color-phase-listen` to `--color-onair`, and the existing token contract test
pins that legacy mapping. Migrate the native phase alias and its
tests together, verifying text contrast and all phase surfaces in both themes;
use a
text-safe orange for small labels, not the lower-contrast fill hue. Keep stop /
record buttons and rocker LEDs on their separate on-air token. Phase text and
icons must remain understandable without color, with stable Listen/Play geometry.

### Feedback tokens

`--color-success`, `--color-warning`, `--color-error` are reserved for grade readouts, toasts, and validation. They are **never** used as domain accents.

`--color-error` is a **muted jazz-toned red** (`#c45b5b` dark / `#a12f35` light), desaturated from a bright alert red so it sits inside the Blue Note palette — used for negative feedback (a "Try Again" grade, a low score) as well as genuine errors. It stays distinct in hue from the warmer `--color-onair` brick.

`--color-error` and `--color-warning` are **fill** tokens (tuned for button/tint backgrounds, which carry white text). For feedback **text** — an error message, a warning label — use the text-safe variants `--color-error-text` / `--color-warning-text`, which lighten (error) or darken (warning) per theme so small text keeps ≥4.5:1 contrast on the page and card surfaces.

### Intonation faders

The ear-training **Your tuning** panel grades the absolute distance from the selected reference in whole cents. The fader caps use the MagicPath medal metals for gold (0–5¢), silver (6–10¢) and bronze (11–19¢), and the blue-green needs-work accent (`--accuracy-teal`) for 20¢ or more. Readouts use the theme-aware accuracy colours. The signed number and fader position show direction.

### Difficulty & Mastery ramps

Two 10-step ramps, both theme-aware (base in `:root`, re-stepped in `:root.light`), for the two things the app grades on a scale. **Never** hand-roll a green→red heatmap or hardcode these hues inline.

| Ramp | Tokens | Direction | Meaning | Where |
| --- | --- | --- | --- | --- |
| **Mastery** | `--mastery-1..10` | teal → brass | *Accomplishment* — high = brass you've earned | Tonal Mastery meter, scale-proficiency bars, lick phase bands (`difficulty/lick-phase.ts`) |
| **Difficulty** | `--difficulty-1..10` | muted green → amber → muted brick-red | *How hard the material is* — high = jazz-hot, not alarm | Lick/level difficulty badges, adaptive Level readout |

Access them via `masteryDisplay()` / `difficultyDisplay()` (`src/lib/difficulty/display.ts`), which return the band's `var(--…-N)` token — safe to drop into an inline `style`. **Proficiency always uses the mastery ramp, not the feedback tokens** (a low-proficiency key reads as low-teal, never danger-red).

### Accuracy medal scale

The counterpart to the Mastery ramp, for **performance scores** (poor → perfect) rather than long-term proficiency. Mastery is a smooth climb where high = accomplishment; accuracy must instead make it obvious **which keys/notes need work**, so it's **discrete** with breakpoints that match the `Grade` thresholds:

| Tier | Token | Band | Meaning |
| --- | --- | --- | --- |
| **Gold** | `--accuracy-gold` | ≥ 95% | Excellence |
| **Silver** | `--accuracy-silver` | 85–94% | Very good |
| **Bronze** | `--accuracy-bronze` | 70–84% | Decent |
| **Teal** | `--accuracy-teal` | 55–69% | Needs work |
| **Deep teal** | `--accuracy-deep` | < 55% | Rough |

Podium medals reward good takes; the two teal shades below "decent" keep the low end calm and encouraging (a rough key reads teal, never alarm-red). It stays in the app's teal↔gold family so it never fights the Mastery ramp, but where mastery is a 10-step gradient, accuracy is 5 crisp tiers. Access via `accuracyTier(score01)` (`src/lib/ui/score-colors.ts`), which returns the tier's `var(--accuracy-*)` token (`accuracyTierInfo` gives the whole tier). Used by: the lick-practice **key ring** + **per-key report chips**, the **progress per-key detail**, **grade readouts** (`GRADE_COLORS`), and **per-note pitch/rhythm** (`NoteComparison`). The exact % is always shown alongside, so precision within a tier isn't lost.

The three medal tiers are backed by theme-invariant **metal** tokens — `--metal-gold` / `--metal-silver` / `--metal-bronze`, literals, the single source of truth for each coin — which the dark `--accuracy-{gold,silver,bronze}` reference directly; `:root.light` re-points those `--accuracy-*` to darker, paper-legible text accents but leaves `--metal-*` untouched, so a light-theme coin stays metal. The lustre tokens (`--medal-<metal>-hi/mid/lo/label/rim`, `color-mix` over the tier colour) draw the key-ring dots' radial gradient and the report chips (`.lp-medal-chip`): a soft sheen in dark, an opaque struck coin in light.

### Session key map and circle consistency

`SessionKeyMap.svelte` uses `accuracyTierInfo()` and the same `--accuracy-*`
and `--medal-*` tokens as `KeyProgressRing.svelte`. The key map must not use
key-unlock/proficiency thresholds to color performance: 72% is bronze, 88% is
silver, and scores below 70% use teal/deep teal, never error red.

Medal squares reuse `.lp-medal-chip` and `.lp-chip-{gold,silver,bronze}` for
radial sheen, label and inset rim in both themes. Non-medal squares use the
circle's flat 20% tier-color mix over `--color-bg`. Current-key outlines,
unpracticed states and rolling-history markers remain separate from score
colors. The report's bar follows this session's tier; its history marker is
neutral. Exact percentages remain visible and grade labels are available.

The approved MagicPath Key Map is component `471114028945670144`, revision
`488172450480267264`. Studio Standard 1.12 is component `460231915702722560`,
revision `485881477247152128`. Keep all 12 keys readable with horizontal
scrolling on small screens and a sticky lick-name column. Canvas sample
scores are examples only; the application retains real session results,
written-key transposition, historical scores and Deep Practice actions.

Use **Session notes** for lick and trick sessions. Show the mode once. Group
eligible targets under **Suggested drills**, label the first **Recommended**
and keep the score history with each action. Omit that section when there are
no targets. The low-score rest advice remains separate. In both the session
and Progress views, group extra detections by scoring status with one count per
group. Keep ignored pitches and timestamps available on expansion.

### Tune chorus report

`TunePracticeReport.svelte` applies the Studio Desk palette to the existing
chorus-comparison layout. Its source design is MagicPath component
`472917335972401152`, revision `488369961295814656`.

Group two bars per system below 550 px of report width and four otherwise.
Only completed openings contribute to the denominator. Show No take when
none completed, distinguish unavailable suggestions from an unplayed spot,
and disable Needs work when there are no eligible spots. Needs work only
filters the report. Selecting a spot opens its comparison. Show the footer
retry button only while the player has at least one spot in the practice
queue. **Practice this spot** adds it and **Added to practice** removes it.

Each scored insertion uses `accuracyTierInfo()` on the original 0–1 result,
before rounding its displayed percentage. Gold, silver and bronze reuse
`.lp-medal-chip` and `.lp-chip-*`; teal and deep teal use the shared flat 20%
tier-color mix. The selected-spot readout uses the same tier and exposes its
short grade label. Both themes inherit the application's existing tokens.

Outcome symbols (✓ / × / ○), landed counts, filters and retry actions retain
their existing meaning. They do not determine the score color. Unscored
openings, unreached windows and unavailable licks stay neutral; selection and
keyboard focus use brass independently of performance. The report retains real
session data and does not persist practice progress or import prototype scores.

### Progression identity palette

One muted hue per chord progression — `--prog-<ChordProgressionType>` (`--prog-minor-vamp` … `--prog-ii-V-I-major-long`), consumed only through `progressionColor(type)` in `src/lib/music/progression-display.ts` (an exhaustive `Record`, so a new progression won't type-check without a hue). It tints the library card's category pill and dots and carries into the lick-practice session header, so a lick reads as one thing across both. The hue encodes tonality as a cool→warm spectrum: minor progressions teal→indigo, the cyclic/bluesy turnarounds violet→rose, dominant and major terracotta→gold; `:root.light` re-steps them darker.

## Typography

### Display serif — Fraunces

Self-hosted variable font (weight 300–800, Latin subset, `.woff2`, license SIL OFL 1.1). Used for:

- App wordmark (`MANKUNKU`)
- Page titles
- Key/grade readouts
- Lick names
- Primary nav labels for "Side A / Side B" practice modes

The face is a token, `--font-display`, and the `.font-display` utility reads it:

```css
:root {
  --font-display: Fraunces, ui-serif, Georgia, 'Times New Roman', serif;
}

.font-display {
  font-family: var(--font-display);
  font-optical-sizing: auto;
  font-variation-settings: 'SOFT' 50, 'WONK' 0;
  letter-spacing: -0.01em;
}
```

Component-scoped CSS that cannot take a utility class reads the token directly — the `Knob` readout's `font-family: var(--font-display), Georgia, serif`. The token was once referenced without being defined, so every knob readout silently fell back to Georgia; the design-token test now sweeps `var(--font-*)` as well as `var(--color-*)`.

### Chord symbols — `--chord-font`

```css
:root {
  --chord-font: Fraunces, Edwin, ui-serif, Georgia, serif;
  --chord-font-weight: 500;
}
```

The ONE chord-symbol face, everywhere a chord is drawn: the lead-sheet SVG (`NotationDisplay`'s chord tspans), the practice `ChordChart`, and the HTML `ChordSymbolText`. Fraunces carries the letters; **Edwin** (MuseScore's engraved text face, self-hosted Roman + Bold, SIL OFL) fills the Δ ♭ ♯ glyphs Fraunces lacks. What is drawn in it is the app-wide pretty convention from `music/chord-layout.ts` (`chordDisplayModel`: root and the minor "-" on the baseline, everything after in superscript with real glyphs — ø7 / °7 / +7 — a single alteration parenthesized in the superscript run, two or more stacked in one tall paren pair). That model is **display-only**: `formatChordSymbol` and the ABC text stay canonical ASCII-plus-Δ. **MuseJazzText** (also from MuseScore) is abcjs's `infofont` for the boxed section marks.

### Body — system UI sans

Everything else uses the Tailwind default sans stack. No custom webfont for body text — keep the page light and legible.

### Tracked small caps

`.smallcaps` — liner-note credits, section labels, meta rows on cards.

```css
.smallcaps {
  text-transform: uppercase;
  letter-spacing: 0.14em;
  font-size: 0.7rem;
  font-weight: 600;
}
```

## Surface utilities

### Brass hairlines

`.jazz-rule` — decorative 1px line under titles and between sections. Gradient fades to transparent to feel engraved rather than ruled. `.jazz-rule-full` is the symmetric version for full-width section breaks.

### Film grain

`.grain-overlay` — subtle fractal-noise grain applied to the layout root. Inline SVG, no HTTP request. Low opacity (0.045 dark, 0.06 light, 0.03 under `prefers-reduced-motion`) and `mix-blend-mode: overlay` / `multiply` so it does not compete with scoring colors or notation.

### Peripheral accent stripe

A thin stripe (`h-0.5`, 2px = 0.125rem) at the top of non-neutral pages, rendered in `bg-[var(--color-accent)]`. It's a peripheral cue — the eye registers it without dwelling on it. On neutral pages there is no stripe.

### Console controls

Setup screens speak a mixing-console idiom instead of form controls. `app.css` carries the shared surfaces — `.console-panel` (brushed-slate faceplate, thin brass inner rim), `.console-engrave` (engraved `--color-brass-soft` label), and the LED dot `.led` with two lit states: `.led-on` in `--color-onair` and `.led-accent-on` in the domain accent. Three components in `src/lib/components/console/` use them:

| Component | Control | Colour |
|---|---|---|
| `Knob` | rotary value (drag, arrow keys), Fraunces readout via `--font-display` | value arc in `--color-accent`; brass body |
| `SelectorPad` | radio group of pads (`columns` for a grid; per-option `disabled` dims to a locked pad) | active pad and its LED in `--color-accent` |
| `RockerSwitch` | ON/OFF switch | brass cap; ON legend and LED in `--color-onair`, whatever the domain |

`Knob` and `RockerSwitch` take an optional `helpText`, rendered as a `TooltipHint` beside the engraved label; `RockerSwitch` also takes `disabled` (native disabled, housing dimmed to 0.45 like a locked `SelectorPad` option) for a setting the context cannot honour — tune practice's Head switch on a chords-only chart, where the plan's effective `playHead` is false anyway. Their copy lives in `src/lib/content/tooltips.ts`, one group per screen (`tooltips.lickPractice`, `tooltips.tunePractice`, `tooltips.settings`, …). The idiom covers the settings page, the lick-practice setup (`PracticeSetup`) and the tune-practice setup, all three with the songbook header (brass kicker, display title, jazz rule). The housing is pinned in px, not rem, because the sliding cap's geometry is px: a housing that scaled with the root font size would leave the cap short of the ON position.

## Single-variable implementation

Components use `var(--color-accent)` for almost every interactive surface. Flipping a page's identity means overriding `--color-accent` (and `--color-accent-hover`) inside a scoped CSS rule keyed off the route. **No component code changes** — only the layout wrapper.

### Mechanism

In `src/routes/+layout.svelte`, derive a `dataDomain` value from the current pathname:

```ts
const dataDomain = $derived.by(() => {
	const path = page.url?.pathname ?? '/';
	if (path.startsWith('/lick-practice')) return 'lick-practice';
	if (
		path.startsWith('/ear-training') ||
		path.startsWith('/scales') ||
		path.startsWith('/progress')
	) {
		return 'ear-training';
	}
	return 'neutral';
});
```

It's applied as `data-domain={dataDomain}` on the layout's outermost element. The grain overlay and peripheral stripe both live on that same wrapper. (`/practice` is not referenced in this client domain logic — it exists only as a server-side 308 redirect to `/ear-training`.)

### CSS (actual, as in `src/app.css`)

```css
/* Default (:root) is ear-training: peacock teal. */
:root {
    --color-accent: #2e8b9e;
    --color-accent-hover: #1f6b7a;
    --color-brass: #c8923d;
    --color-brass-soft: #e2b875;
    --color-paper: #1a1410;
    --color-onair: #a8463a;
    --color-onair-hover: #8a3428;
    /* ... backgrounds, text, feedback tokens ... */
}

[data-domain='lick-practice'] {
    --color-accent: #c96a3e;
    --color-accent-hover: #a64f27;
}

[data-domain='neutral'] {
    --color-accent: #94a3b8;
    --color-accent-hover: #cbd5e1;
}

:root.light { /* light-mode equivalents */ }
:root.light [data-domain='lick-practice'] { ... }
:root.light [data-domain='neutral']       { ... }
```

### What automatically picks this up

Every component that uses `var(--color-accent)` flips for free when the domain changes. A non-exhaustive sample:

- **Sign In link** in nav (desktop and mobile)
- **Primary CTA buttons** on `/ear-training`, `/lick-practice`, session reports
- **`LickHeader`** key readout in the lick-practice session
- **`ChordChart`** (active cell highlight, beat dots, progress bar)
- **`SessionTimer`** progress bar fill
- **`LickCard`** play button (progression-tag chips take their hue from the progression palette above, not the domain accent)
- **`PracticeSetup`** selected state, and the console controls' accent parts — the `Knob` value arc and the active `SelectorPad` pad + LED
- All `border-l-[var(--color-accent)]` / `text-[var(--color-accent)]` / `bg-[var(--color-accent)]` usages

The user opens `/lick-practice` and the entire interactive vocabulary turns terracotta, but the page layout is unchanged. What does *not* follow the domain, by design: the active-nav marker (a brass hairline under the desktop item, a brass left border in the mobile menu), the practice-phase indicators on `UpcomingKeysDisplay` (the phase aliases), the `KeyProgressRing` (medal tokens for scored keys, a pulsing `--color-brass-soft` outline on the current key), and the `RockerSwitch`'s on-air legend and LED.

## What we deliberately don't change

To keep the design subtle, **none** of the following change between domains:

- **Backgrounds** — `--color-bg`, `--color-bg-secondary`, `--color-bg-tertiary` stay constant.
- **Text colors** — body text, headings, secondary text.
- **Layout** — nav bar, max-width (`max-w-5xl`), spacing scale, border-radius scale.
- **Typography** — same fonts, same scale, same weight.
- **Component shapes** — buttons, cards, inputs retain their geometry.
- **Brass chrome** — wordmark color, jazz rules, on-air red are domain-invariant.

The only thing that changes per domain is the **accent color**, applied via the existing single CSS variable.

## Edge cases

- **`/progress`** — classified as ear-training because it shows the global ear-training session history. If lick-practice gets its own long-term progress page, that route can opt in separately.
- **`/licks`, `/licks/add`, and `/licks/editor`** — neutral (no domain accent), even though `LickCard` renders per-lick metadata such as category, difficulty, and progression-tinted chips (`--prog-*`, not the domain accent). Those chips identify a lick's musical attributes, not the page chrome.
- **`/licks/record`** — neutral. Recording a phrase from the mic builds your book; it is not an ear-training session, so this route moved out of the blue ear-training domain when it became a licks subroute.
- **`/diagnostics`** — neutral.
- **Light mode** — every override has a `:root.light [data-domain='…']` equivalent so themes stay coherent.

## Files affected

The base behavior lives in just two files:

| File                         | Role                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------- |
| `src/app.css`                | Defines the tokens, domain overrides, typography, and utility classes above.  |
| `src/routes/+layout.svelte`  | Derives `dataDomain`, applies `data-domain`, renders the peripheral stripe.   |

No component-level files need to change. Every existing `var(--color-accent)` usage automatically picks up the new color.

`tests/unit/ui/design-token-consistency.test.ts` pins the contract: every `var(--color-*)` and every `var(--font-*)` referenced under `src/` is defined in `app.css` (an undefined custom property fails silently — the property computes to nothing, or to the next font in the stack); solid coloured fills on text-bearing elements set explicit white text; the two phase aliases resolve to brass and on-air; `UpcomingKeysDisplay` never reaches past the aliases to a raw `--color-brass` / `--color-onair` token (the other listen/play surfaces use the aliases by convention, unswept); and feedback *text* uses the `-text` variants, never the fill tokens.

## Verification

After changes, walk through these surfaces and confirm the accent is correct:

| Surface                          | Domain        | Expected accent                     |
| -------------------------------- | ------------- | ----------------------------------- |
| `/` home                         | neutral       | slate                               |
| `/ear-training` (mid-session)    | ear-training  | peacock teal                        |
| `/scales`                        | ear-training  | peacock teal                        |
| `/progress`                      | ear-training  | peacock teal                        |
| `/lick-practice` setup           | lick-practice | terracotta                          |
| `/lick-practice/session`         | lick-practice | terracotta                          |
| `/licks`, `/licks/[id]`          | neutral       | slate                               |
| `/licks/add`, `/licks/editor`    | neutral       | slate                               |
| `/licks/record`, `/tunes`        | neutral       | slate                               |
| `/tunes/[id]?licks=1`, `/tricks` | neutral      | slate                               |
| `/settings`, `/docs`, `/auth`, `/diag…` | neutral | slate                              |

For each page confirm:

1. Primary CTA button color
2. Current-state highlights (selected pill or pad, active chord cell and beat)
3. The peripheral accent stripe is present on ear-training and lick-practice pages, hidden on neutral
4. Brass chrome (wordmark, jazz rules, the active-nav marker) is unchanged across domains
5. Target: Listen uses orange phase tokens; Play uses brass. On-air red remains on stop/record buttons and rocker LEDs. Track the native Listen migration gap above explicitly.

Check both light and dark modes.


## Studio Desk migration

The approved MagicPath pages are implemented natively in Svelte 5 (migration started 2026-10-11).

| Page | Component | Approved revision |
|---|---|---|
| Mankunku · Design System | `460231915702722560` | `489874829017751552` |
| First use · Instrument and microphone | `488162240462196736` | `488162240462196737` |
| Admin · Recent session review | `477252100817035264` | `488378977170370560` |
| Home · Studio Desk | `460227723458142208` | `489874793919823872` |
| Settings · Studio Desk | `459540987434397696` | `488378717706522624` |
| Daily Practice · Session | `460526012434894848` | `488172053208371200` |
| Licks · Studio Library | `460234239577821184` | `488379260722089984` |
| Tunes · Compact Desk | `460237458806812672` | `488366883783979008` |
| Ear Training · Studio Console | `459411700509200384` | `489893448770527232` |
| Lick Practice · Session setup | `488168009563774976` | `488379134465155072` |
| Scale reference · Studio Desk | `459518760068452352` | `488191471770550272` |
| Progress · Studio Desk | `460507092273475584` | `488189309824937984` |
| Sign in · Studio Desk | `459519014817902592` | `488378724790710272` |
| Add Licks · Studio Desk | `459517917629935616` | `488191449507176448` |
| Record a lick | `459518013591404544` | `488358993568337920` |
| Lick detail | `461192586053427200` | `488847393450770432` |
| Community Licks | `461167035594973184` | `488352344510177280` |
| Lick browser | `488352382242131968` | `488353048155013120` |
| Lick Editor · Studio Desk | `459517965835059200` | `488358985112625152` |
| Landing · Studio Desk | `460241787924140032` | `488379369929187328` |
| MuseScore Import · Studio Desk | `461303177715806208` | `488379363348328448` |
| Mankunku · Password Reset | `468793220650897408` | `488378732038459392` |
| Mankunku · Docs | `459518917551996928` | `488383638623371264` |
| Mankunku · Getting Started | `459518965987827712` | `488383645250359296` |
| Musicality · Listening desk | `466643117894959104` | `488378959218741248` |
| Diagnostics | `488379901217476608` | `488379901217476609` |
| Backing lab | `488379894032646144` | `488379894032646145` |
| Admin · Operations Desk | `461211093453402112` | `488378968995663872` |
| Page error | `488379911833264128` | `488379911833264129` |
| Musicality · Soloist guides | `488382620212797440` | `488382620212797441` |

Studio Standard 1.15 defines Fraunces 500 title sizes for pages (36–48 px),
editors (24–28 px), reports (30–40 px) and focused playback (22–28 px).
Use system sans for controls and `--chord-ink` for unhighlighted Fraunces
and Edwin chord symbols. The dark navigation uses warm ivory for the two
primary practice links and #A3AEBC for secondary links. Keep Docs as text.
In the desktop menu, use a 20px outlined gear in a 32px target for Settings.
Give it a Settings tooltip and accessible name, and keep the brass active
underline. Spell out Settings in the mobile menu and Home footer. Mobile links
retain the desktop destinations and Escape returns focus to the menu button.

`StudioPage` requires only a title for the header. Its decorative period has
a tilted notehead and a fine stem, scaled to the type and hidden from assistive
technology. Use `context` for information such as the selected player on Recent
sessions. Leave the action area empty when there are no links or controls.
`StudioPanel` reserves numbers for ordered steps. The two practice choices
keep A and B. Independent panels such as Settings and Admin have no badges.

The first-use preview simulates saved progress and the browser’s permission
response. The app uses the real settings store and microphone permission.

Adoption is opt-in with `.studio-desk`. The `--studio-*` palette in `app.css`
provides slate panels, an inset well, restrained borders, readable text and
neutral controls, with explicit light-theme counterparts. Fraunces uses the
existing font asset. `.studio-action`, `.studio-label`, `.studio-caption`, and
`.studio-well` are shared building blocks. These tokens supplement the domain,
phase, mastery and accuracy tokens above; they do not replace their meanings.
`--studio-accent-text` is for text and `--studio-button` is for white-on-colour
controls. Activity overrides are scoped to the owning panel. Settings is neutral;
its tonality section uses the ear-training accent.

Home/landing, Sign in, Settings, Ear Training, Progress, Scales, Lick Practice setup,
the running Lick Practice session (`/lick-practice/session`), Licks, Add Licks (`/licks/add`), the Lick Editor
(`/licks/editor`), Community Licks (`/licks/community`), Lick browser (`/lickbrowser`) and Tunes opt into
the layout's 1440px Studio Desk container. Tune Detail (`/tunes/[id]`) and Tune Editor (`/tunes/editor`) also use the
shared editor shell. PDF Import (`/tunes/import/pdf`) uses the 1440px Studio Desk
container and `PdfImportDesk`. Add Tunes and the iReal Pro, Band-in-a-Box and
MuseScore import routes also use the shared 1440px container. Other session routes
retain their existing width and presentation. Settings centers its panels in a 1024px column. Instrument and scale banks reflow
using `--selector-columns`. Do not apply new chrome across all routes as a side
effect of migrating a single page.

Compact dial faces use 20px system-sans numerals in the SVG view box (16.8px
at the 84px dial size), with tabular figures and restrained tracking. Keep
Fraunces for headings and larger readouts. The dial marker sits near the rim
so it stays clear of four-character values such as `100%`. Swing is displayed
as 50–80% in 1% increments while its stored ratio and audio behaviour remain unchanged.

The shared tempo dial has a number-only face and a BPM caption. On tune pages,
multiples of five occupy three times as much drag distance as other tempos.
Every whole BPM from 40 to 240 is reachable. Hold Shift while dragging for
evenly spaced fine adjustments, or use the arrow keys for one BPM at a time.
Settings keeps its 60–200 BPM range in five-BPM steps.

The Settings link opens **The control room**. Use a single title and keep
instructions beside the controls they explain. Show the written range with
the same pitch spelling and upper limit as the Highest dial. In Ear Training,
focus or tap a locked key or scale to inspect the requirements. Keep the current
selection until the player chooses an available option.

In **Concert Pitch → Voice**, place a **Vocal range** selector below the C instruments.
Show Soprano, Alto, Tenor and Bass in that order with the starting notes under each name.
Use four columns, switching to two at 540 px and below. The caption and Highest dial
show the adjusted range. The pitch labels on the pads stay fixed for comparison.

Use **Practice tour** for Ear Training and Lick Practice. Keep Docs separate.
In **Settings → Help & data → Guided tours**, offer **Replay** after completion
and **Start tour** for an unseen or dismissed tour.

Settings groups the tempo and swing controls above the Metronome and Backing band rows. Level
and power controls align across both rows. Speaker bleed reduction and its explicit
sound check share a separate panel. Highest, Master and Melody stay together as
Appearance moves to its own row on phones.

Master, Melody, Click and Backing use the same volume dial. Fully left is mute.
The first step is −60 dB, one-quarter turn is −24 dB, halfway is −12 dB,
three-quarters is −6 dB and fully right is 0 dB. Interpolate in decibels between
audible marks and store linear amplitude. Center the number on the dial and put
the unit in its label or the Level (dB) heading. Announce the complete value.

Backing controls stay mounted and retain their settings when disabled. Click
level stays available for count-in when the metronome is off. Key center highlighting has independent lead-sheet and solo defaults with theme-aware previews. Help & data follows Ear Training, with Account last for signed-in players. Account, tour, password
recovery, and destructive-action confirmation flows retain their existing logic.

Before adopting these components on another route, check both themes, desktop,
tablet and phone widths, keyboard navigation, persisted values and the route's
real workflows. The Settings E2E tests exercise that baseline, including the
backing-off layout, section order and persisted instrument and tempo choices.
The dial contract tests cover every volume, tempo and swing step, range limits,
displayed values, and persistence. Highest-note tests cover written-pitch labels
and saved concert pitches for all five instruments, including transposing horns.

The libraries default to compact rows with 20 entries per page; 40 and All, plus
an optional card view, support larger collections. Search, progression and
collection filters run before paging. Lick groups retain their existing order,
practice actions, audition and attribution; tunes retain written-key conversion
and detail navigation. The sidebar uses actual collection counts.

Signed-in Home uses **Practice** as its only page heading. Keep the two practice
actions aligned. Show the short instructions until the first session in each
activity. The Ear Training card shows the most recent ear-training result in
written pitch, even when the newest session was Lick Practice. An empty practice
set links to **Choose a lick**. Keep Tonal Mastery in **Progress** and give the
four library links the full row. Name the region **Library** for screen readers
without a visible heading. Only Tricks has a description.

The shared `StudioMeter` uses a fixed **0–366** scale for the home summary,
with **183** at SVG y=18, clear of the division lines (top tick y=23).
Group the meter and figures directly below the Progress heading.
The displayed label remains **Practice Sessions**, but its value counts **distinct
days with any recorded practice**, not attempts or session-log rows. Use the same
reactive `dailySummaries` as the Progress calendar, including its legacy activity
fallback; include today and the preceding 364 local dates, exclude future dates,
and count a mixed ear/lick day once. Calendar arithmetic preserves the window over
DST and leap days. Refresh the date while the page stays open and when it resumes.
Do not derive this count from the bounded recent-session cache. This intentionally
follows the calendar's recorded activity; it does not invent history for unlogged practice.

Give the meter a 260px desktop summary rail (240px below 1200px), a readable exact
count in tabular figures, and **Practice Sessions. Past Year** on two lines. Explain the
one-day-one-count rule in the accessible meter description and the label tooltip.
The needle clamps to the scale while the adjacent figure remains exact. Tablet
places the summary below the practice cards; mobile centers the meter above the text.
The MagicPath Design System reference `460231915702722560`, revision
`471098811054444544` (v1.5), includes reusable `PracticeMeter.tsx` / `.css` and
empty, midpoint and full-year specimens. Home revision `488151521301762048`
applies this pattern; its displayed data is illustrative.

Signed-out Home shows a single practice preview with **Ear Training** and
**Licks and Tricks** tabs. Both use the same three bars of Fats Navarro’s
*Wail* in D♭ major. The static engraving in `src/lib/components/home/wail.svg`
comes from the owner’s transcription in `tests/fixtures/recorder-baseline/takes.json`,
checked against the production entry and engraved with `phraseToAbc` and abcjs
in concert pitch, including the final half rest. The page needs no database or
audio access to show it. The tune example explains automatic lick suggestions
only. The full mode selector belongs on the tune practice screen.

On Lick Practice, show the planned count under Duration for timed sessions.
Open-ended drills keep their selected details. Keep Start labelled during loading
and announce progress once. Show a missing requirement where it can be resolved.
Deep Practice and Tricks share the Tempo Bump control. The Key Map report
explains how it applies to one-key practice.

### Focus on sound

Pages visible while playing prioritize listening over reading. Keep the musical
context, a single Listen/Play cue, transport and exact scores. Move explanatory
copy, tuning interpretation and attributed jazz quotes to paused moments or help.
During practice, `LiveTuning` sits in the right margin beside the score, or beside
Pause on phones. Align the centre line and score with the button above its label.
On wider screens, align the status strip and microphone caption with the score’s
right edge. Leave room for the tuning scale outside this edge.
Keep the 18 × 112 px scale outside the layout so it never moves the controls.
The marker uses the paused faders’ accuracy colours and follows the smoothed
offset toward ♯ or ♭. Omit note names, numbers and live announcements.
Fade the scale in over 180 ms after sustained drift and out over 450 ms after
recovery. Hold it through rests and calls. Reduced motion keeps the same
thresholds and removes the transitions.

The separate one-line sharp/flat reminder (`TuningNotice`) tracks several takes.
`EarTrainingConsole` renders it through Listen and Play as well as on pause,
with its line reserved when clear. Only the
fader bank waits for a pause (2026-10-15: the console had carried the reminder
into the paused-only region, and a 52-take run centred 14 ¢ sharp earned it on 18
takes nobody saw).
Avoid repeated instructions, decorative motion and layout changes between Listen
and Play. Ear Training has no visible medal badge: its existing five accuracy
colours are applied to the actual overall, pitch and rhythm percentages; the grade
remains available to screen readers. The quote region is fixed in height, scrolls
for long existing captions, and is empty during a live run.

Each published Ear Training score triggers one 460 ms teal pulse inside the
score frame, even when all three percentages repeat. Key the frame to the
score object so the numbers stay still and phase changes never replay the cue.
With reduced motion, hold a thin outline for 620 ms without fading.

Ear Training uses two shared grid rows for **Today's key**, **Scale** and
**Session time**. The labels align on one baseline and the values share a
second baseline and type size. A wrapping scale keeps its first line aligned
with the key. On phones the timer moves below both. Call & response reserves
space between the status strip and transport, including while the instrument
loads. Only the strip says **Loading**. Keep the level-up fireworks and honour
reduced motion. The paused tuning message describes the measured centre using
the same rounded bands as the faders. Only the personal reference needs an
offset caption.

`EarTrainingConsole` is a presentation component: the route retains the audio,
recording, rescore, automatic progression and persistence lifecycle. `TuningFaders`
opts into console styling without changing transposition, medians, spread bands,
steadiness or A = 440 / personal-centre calculations. Prototype sample scores,
quotes and state controls are never shipped. Dark mode remains the default, with
existing semantic light-theme tokens respected.

Tour anchors stay on the actual controls inside `EarTrainingConsole`. The tour
registry test follows mounted, statically imported Svelte components, so extracting
presentation does not break validation or require duplicate route-level anchors.


### Progress overview

Progress keeps “Liner notes” above the title and shares the Studio Desk title
colour and musical full stop (`StudioPeriod`) in both themes. Overview shows
Tonal Mastery beside This Period, then a full-width calendar above Scale
Proficiency, Keys & Scales and By Key. The top panels stack below 1100px and
the lower panels below 850px. On narrow screens the calendar scrolls
horizontally to keep daily cells legible. Both tabs retain the all-time
readouts and the Beginner–Virtuoso meter.

The route retains live history, mastery and unlock calculations, written-pitch
labels, expandable scale trends, session recordings and per-key note details.
Practice time excludes unknown historical durations. The Overview and Sessions
tabs and the session subtabs support keyboard navigation. The Recent Sessions region
keeps its accessible name without repeating the heading. Reopening a saved key
shows the recorded grade, percentage and note breakdown without a random caption.
Reset requires confirmation. `TrendChart` and `PeriodCompare` opt into console styling
through their `studio` prop without changing their calculations or other callers.


### Scale reference

Scale reference shows the number of scales returned by `getMvpScales()`. Each
family link shows its own count and jumps to the corresponding rows in
**Scale formulas**. The links wrap above the table on small screens. Family
names and formulas follow the order of the displayed scales. Flats and sharps
use musical glyphs visually while each formula retains its original accessible
label. It shares the ear-training domain and the existing dark/light tokens.


### Supporting views

On MuseScore import, place the drop instruction, file picker and supported
extensions together. Keep the transposition result with the imported tunes
and the staff and source pitch reminder beside the score preview.

On Musicality, keep a single listening cue above the score. Put comparisons
and bar lists under **Guide details**. Group each example by tune and listening
task. Show the phrase aim and eight-bar position once above the parts. Use
captions for audible events and show scheduled notes in each disclosure.
Version and revision belong in the detailed studio. The compact canvas uses
the ride example in its embedded release. The soloist frame covers the newer
guide, drum trial and comparison states.

Diagnostics states the retention limit and the capture duration beside the
speaker controls. In Backing lab, use instrument names on the faders and
confirm a clipboard write only after it succeeds. Keep the error page at the
requested URL. Show a specific reason when available, followed by recovery
actions. A missing page has its own message.

### Sign in

`/auth` uses one compact neutral Studio Desk panel, inset credential fields and a
password visibility toggle. Use one heading per state and persistent field labels. Announce “Password updated” once after a successful reset. Sign-in and registration share the same form, with
inline confirmation and error states and the existing resend action. The route
keeps SvelteKit form actions, progressive enhancement, autocomplete, registration
validation and non-enumerating confirmation copy. Both themes use shared tokens;
prototype state controls and sample responses are not shipped.
Sign-in and registration keep their progress label and an inline spinner visible,
with the form disabled, until the result is applied or the destination replaces it.
Account-switch reloads retain that feedback; failures restore the form for retry.
The spinner respects reduced-motion preferences.

### Daily and Deep practice desk

The approved taller Studio Desk session uses the existing Svelte session engine,
with a recessed music area and a 220px key-progress rail on wide screens. The
current key is identified in the progress ring; omit the duplicate large
accent-coloured key readout from the upper-right header in every session mode.
Below 1050px the ring and End Session move below the music. Chord rows remain 128px;
notation rows are 204.8px (60% taller), with 10px inner vertical padding and a
separate 28px cue lane. The viewport reserves 460.8px so notation appearing or
disappearing between cycles does not move the controls. Daily and Deep Practice,
including Deep sessions opened from a Daily report recommendation, share the
same frame geometry in `UpcomingKeysDisplay` and `ChordChart`. The current phase
frame, chord cells or taller lead sheet, and bar wash end flush at the progression
boundary (0px gap). The coloured frame replaces the separator during Listen,
Play and the dashed entrance; never draw a second line beneath it. Keep the cue
in its separate lane above the frame. `--practice-cell-height` lets the shared
chart fill that frame without a Daily-only sizing rule. Verify both entry paths,
chord and notation rows, and desktop/tablet/phone widths.

Daily Practice (`/lick-practice/session`) uses MagicPath component `460526012434894848`,
revision `488172053208371200`. Studio Standard `460231915702722560`, revision
`485881477247152128`. The canvas sample data and preview controls are not shipped.

Daily pairs terracotta Listen with brass Play;
the entrance frame stays dashed until recording is audible. Chord charts and
lead sheets use the shared chord voice, with Daily root accidentals at 0.66em
and superscript qualities and extensions at 0.58em.

Production notation stays in abcjs, preserving real notes, accidentals, written
pitch and ledger lines. Chord-only rows use beat-proportional widths independently
of the staff's engraving density. The notation wash follows the staff's measured
bar boundaries, and a windowed excerpt retains its own geometry. Resize measurements include the
SVG's actual scale; playback updates move only the highlight, never re-engrave.
The current bar has a restrained wash and thin underline. Ring keys retain tier
colours and current/pending outlines; percentages are available in accessible
key descriptions and session reports rather than tiny visible ring labels.

Daily/Deep/Focused transitions, reveal policy, three-pass scoring, recordings,
report actions and persistence remain owned by their existing state and audio
modules. In particular, the original rule hides notation at twelve unlocked keys.
Browser regression coverage includes the 11-key notation layout and 12-key ring,
mobile/desktop geometry, ledger-note clearance and the existing session flows.

Practice chart structure uses `--color-practice-divider`: slate `#627287` in
dark mode and `#8391a3` in light mode. Use 1px horizontal progression separators
and vertical chord-cell boundaries, with no extra trailing cell rule. These
lines retain their contrast from initial load through Listen, Play and key
changes. Dim inactive/past chord text and beat dots instead of the whole row
or cell. `UpcomingKeysDisplay` and `ChordChart` share this rule across Daily,
Deep and Focused Practice; preserve row heights, phase frames and the existing
musical engraving. Chord-only sections use beat-proportional widths, including
half-bar chords; their boundaries are independent of sheet engraving density. The MagicPath kit mirrors the dark token as
`--mk-practice-divider`; independent future Deep Practice prototypes must reuse
this rule rather than fading their structural frames.


### Lick Editor

The editor uses the approved score-first Studio Desk layout: title and real abcjs
notation above transport, the shared duration/pitch controls beneath, and a
compact Setup/Details inspector. The inspector stacks below the workspace at
900px; a narrow screen scrolls the score within its inset well. All surfaces
use the shared dark/light tokens. The global navigation remains the app's own.

The existing step-entry store owns pitches, rests, ties, duration choices,
key/mode conversion, the 1–4 bar range and written/concert transposition. Entry
still appends A–G/0; selection targets pitch/spelling changes and deletion.
Saving, opening an existing match, attribution suggestions, community privacy,
practice membership and edit identity retain the existing persistence paths.
Prototype example data, draft storage and unsupported tags/progression fields
are not shipped.

Keep the Draft or Editing badge with the lick name. Show the selected note or
range once with its starting bar and beat. The full-phrase message can suggest
adding a bar only below the four-bar limit. Put the keyboard commands in
**Keyboard shortcuts** and keep the A–G and rest hint beside the pads.

The editor and recorder share **Lick name**, the optional **Suggested names**
list and the Community Licks disclosure. Before six pitched notes the lookup
is idle. Report an empty result only after the current search completes.
Keep failures distinct and allow a custom name in every state. For a new
lick, announce the save in a visually hidden status and show **Saved** on the
button. For a duplicate, open the existing lick or add it to the practice set.

Undo/redo snapshots phrase content and setup, excluding selection, playback and
the saved lick's identity. History is bounded to 50 edits and resets on saves
and target changes. Clear removes only notes after confirmation and is undoable.
The preview tempo is local to this editor; it does not overwrite Settings. Loop
uses the real phrase playback engine, with one cancellation generation covering
sample loading and subsequent repeats. Per-note cursor events use that engine's
audio clock. Dialogs use native modal focus handling and suppress editor shortcuts.


### My Licks

“The Language” sits above **My Licks**. The sidebar shows **Filters** and
the count on **All licks**. A search or progression selection adds a matching
count. **Clear filters** resets both inputs and returns to All licks. Empty
sections identify the selected group. An empty library has one add action,
which doubles as the tour target.

Compact and Cards show the WJD reference with the Weimar credit. The source
window stays in storage for duplicate detection. The header and notation on
the detail page use the same title as the card, including for older copies
whose stored names end in the reference.

### Add Licks

“The Studio” sits above **Add licks**. The entry uses a shared Studio Desk panel with Editor first and Record marked
Experimental. The two linked bays retain `/licks/editor` and `/licks/record`,
with the existing descriptions and decorative keyboard/microphone illustrations.
They stack below 600px and use the shared dark/light surfaces, focus treatment
and page shell. The global navigation and the editor/recorder behavior are unchanged.


### Community Licks listening desk

Community Licks opens with filters or sign-in. Show one loading status and
distinguish an empty library from a search with no matches. Keep Short and
Long on progression badges in the list, preview and detail. The selected
lick pairs its name and author with the favorite control. Use “Add to My
Licks” and “Remove from My Licks” for community membership.

`/licks/community` uses `StudioPage` with a labelled `.studio-panel` section.
Its compact index selects one phrase for a stable, dark reading desk rather than
expanding cards. Each 76px row shows a title, author and subtly tinted harmonic
category. `CommunityProgression` uses the shared progression palette; community
phrases use their declared category because they do not yet have the reader's
personal practice tags. Generic styles retain the neutral brass treatment.

The full score uses the existing `NotationDisplay` and lead-sheet adapter, with
four measures per staff and no phrase truncation. The desk reserves score space so
switching between two- and four-measure phrases does not move the action row.
On phones the index scrolls horizontally and dense notation scrolls within its
own region. Key and length metadata and length filters are omitted. Search,
style, author, difficulty, sorting, favorites and book membership use the existing
community services. Selecting another phrase or changing filters cancels the
current audition; the details link preserves access to the existing lick route.


### Community Tunes

`/tunes/community` extends the My Tunes Studio Library shell with a compact,
paginated index and one stable changes preview. Use `StudioPage`, a labelled section,
the shared surface tokens and the native `ChordSymbolText` formatter. Complex
alterations use its stacked chart variant. The preview shows at most eight bars
in notation order, respects the declared meter and split-bar changes, and uses
written pitch. Full melody engraving remains in the existing tune detail page.

Open the collection with search and filters or the sign-in action. Keep the
result count on mobile. On failure, show one alert with Try again. Place
the favorite control beside the selected title. The book action reflects
membership. Keep the return link in the footer.

Harmony role tints follow the same restrained tonic, subdominant and dominant
colors as Tune Detail. Selection uses a brass edge; favorites and book membership
are separate actions. Filters apply before pagination, requests have loading and
retry states, and mobile stacks the bounded list above the preview. Light mode
uses the shared Studio surface tokens.

### Tune Detail and Tune Editor

Tune Detail (`/tunes/[id]`) and Tune Editor (`/tunes/editor`) share the Lick
Editor Studio Desk shell, inset score and grouped transport/accompaniment.
Tune setup sits above the score (MagicPath component `475448551728615424`,
revision `488371002645024768`). Tune Editor uses component
`459518430719139840`, revision `488375378348490752`.

Tune editor shows a single entry instruction above the score. For unsupported
meters, replace it with the 4/4 requirement and the available chord and section
actions. Show section, bar and beat once below the score. Reserve Note entry
for the controls, active Insert badge, selection help and errors. Use the
visible title to name each dialog.

Show the title and a known composer on the tune desk. Keep contributor
credit in the library. In Tune settings, keep the written key and instrument.
The harmony guide opens directly on the key center explanation. The backing
style reports Saved for an explicit choice, From chart marking for a recognized
marking and Default otherwise. Only shared charts need a note about ownership.

In practice setup, use the effective Head setting for the solo entry cue.
Place the match count or a single explanation below the chart. Offer a slower
tempo only for licks ready in the current key. Show the rotation note once
with multi-chorus lick names. Show the inventory only when it contains licks.
In Freestyle, replace the inventory with one instruction and reserve a single
line during play for the name and match percentage. Recognition must leave
the chart in place (MagicPath component `475134443154182144`, revision
`488369953867698176`).

Ordinary playback and Lick Practice share `TunePlaybackCue`. The sounding
bar determines the cue. Keep Count-in through a pickup's silent prefix,
then show Pickup before Bar 1. Use the Listen text color for Head and Outro.
Keep the title and Stop in reach. The practice solo gives the space to
the chord chart. Keep elapsed time in the report.

Both editors and Record a lick use `TempoDial`. Tap or press Enter to type
a tempo, Enter or blur to apply and Escape to cancel. Retain vertical drag,
fine adjustment with Shift, arrow keys and the existing per-page limits.
The editor previews keep tempo local. Binary options use rockers.

The editor puts note entry in a sticky right-hand rail that stays within the
viewport as the full score scrolls. Section buttons navigate the score above
the transport; Tune settings and Edit form open dialogs. At 800px and below,
note entry becomes a collapsible fixed bottom drawer. Use the shared duration
and pitch controls, with no duplicate state or separate mobile control tree.
Page headings own metadata; `omitMasthead` avoids duplicate engraving space.
The editor requests four full bars per system through `tuneOptions.barsPerLine`;
existing pickup, section and volta rules still determine necessary breaks.
Keep native engraving and scroll dense scores inside their well on phones.

`TuneTransport` uses production phrase playback with expanded repeats, local
tempo and loop, instrument samples, swing, metronome and backing controls.
Music edits, settings changes and navigation cancel pending or active preview.
Harmony overlays use conservative chord-role matching relative to the tune key;
only fifth-degree dominant-quality chords receive the V tint. Unclassified
harmony remains neutral, and the user can hide all colors.

The editor retains click-to-enter notes, inline chord editing, sections, pickup
bars, source-pitch conversion and imported-PDF review. Non-4/4 charts retain
chord and section editing without enabling unsupported melody entry. Bounded
undo/redo stores tune content and setup while preserving edit identity and
source-review data. Curated tunes open as unsaved personal copies; community
adoption, attribution and existing library actions keep their original paths.


## Shared musical interface contracts · Design System 1.3

The MagicPath reference is component `460231915702722560`, revision
`461202969724080128`. Its reusable `MusicKit.tsx` / `MusicKit.css` extends
`ConsoleKit` with `PhaseCue`, `ScoreWell`, `DurationGlyph`, `DurationBank`,
and a control-state transport example. The score is explicitly illustrative;
production continues to use the actual notation and audio engines. Prototype
files are independent copies, not live dependencies. Updating this reference
or its MagicPath skill does not update every existing page.

### Notation and score surfaces

- Reuse `NotationDisplay`, `ChordSymbolText`, `notation.ts` and
  `tune-notation.ts`; preserve the shared chord, enharmonic, written-pitch,
  pickup and repeat rules. Do not invent a second engraver in page components.
- Use the inset Studio Desk well with theme-aware ink. Render metadata once
  in the page header; retain an accessible score name when omitting a masthead.
- Render the complete phrase. Four-bar licks always occupy one system; reserve score height to align short
  and long phrases. Longer phrases may continue on subsequent four-bar systems. At phone
  widths, scroll inside the score region; do not shrink dense notation into
  illegibility or let it create page-wide overflow.
- Preserve the established engraving work: `c04600ea` groups straight eighths
  4 + 4 in 4/4 (four in 2/4), with sixteenth-note spans grouped per beat;
  `015b33eb` retains automatic pitch-based stem direction, including beam-group
  direction, by declaring the invisible chord voice `V:H stem=down`. Keep
  rhythmic spacing, shared chord typography and enharmonic spelling intact.
  Prototype scores must use output from the real renderer, never hand-drawn
  substitute noteheads, stems or beams.
- Preserve ledger lines, accidentals, rests, ties, beams and meter. Validate a
  four-measure phrase with 32 eighth notes, pickups and long chord labels.
- Keep selection, insertion position, playback cursor and review warnings
  distinct. Playback moves the highlight using the audio clock without
  re-engraving the score. Color is supplementary to labels and geometry.

### Tune key-center rails

The tune detail reference is MagicPath component `459518519676121088`, revision
`488369885978701824`. Use the shared harmonic analysis and native Svelte notation;
the prototype's illustrative score and playback data are not production inputs.

- Show key centers as 2.5px muted rails below the staff. Color alone names a
  center: no key letters are drawn on any sheet (tune desk, practice, import
  preview, print) or chord-only row, and the full name stays on each highlight's
  accessible label and in the legend. Minor rails are dashed. Retain
  partial-bar boundaries and separate lanes for overlapping centers; the normal
  layout reserves at least two lanes and grows by 18 units per additional lane,
  including inter-system separation and final SVG padding. The producer supplies
  its full lane count independently of marker visibility, so hiding three or
  more readings preserves both staff and chord-chart geometry.
- Keep the wrapping legend suitable for seven or more distinct centers. Use
  stable tonic hues at 25% saturation and the theme's `--key-center-lightness`
  so labels remain legible on dark and light score wells.
- The tune desk uses only a neutral current-bar wash (4.5% ink), without a
  moving pointer or highlighted individual note/chord. Keep practice feedback
  and exercise cues independent of harmonic identity.
- Retain native Fraunces/Edwin chord symbols, baseline minor signs and raised
  extensions. Number only the first bar of each system; do not add repeated-chord
  dots. Do not restore the removed key-center readings disclosure.
- Reuse these rails and the same legend in practice setup, active practice and
  import preview. Reserve their vertical space even when hidden so toggling
  centers does not reflow the score or interrupt playback. Active tune practice
  carries the setup visibility choice through the head and solo chart, recomputing
  harmonic context for the displayed returning/closing sheet. Key-center rails
  remain independent of lick prompts, which stay hidden during the head.

### Tune solos in Lick Practice

The [tune canvas](https://designs.magicpath.ai/v1/serene-brook-7998) revision
`476506587566063616` and design system revision `476499055078424576` show
the active bar and lick cues during solos. Keep the chorus number in the
chart’s accessible name. Omit the visible solo commentary and insertion
countdown, and show elapsed time in the take report.

Place each lick name directly beneath its target bars in its cue colour.
Use 14 px type at viewport widths of 1024 px and above, and 11 px below.
Leave an extra 8 px below the cue lane before the next row of bars.

### Shared editing controls

Lick Editor and Tune Editor use the same `DurationSelector`,
`PitchEntryPanel`, `EditorIcon` and step-entry store. Duration glyphs are SVG,
not platform-dependent emoji. Base durations are whole, half, quarter,
eighth and sixteenth. Dotted applies only to half/quarter/eighth; triplets
apply to whole/half/quarter/eighth. Disable unsupported modifiers. Preserve
existing shortcuts (1–5, A–G, 0 for rest), accidental, octave, tie and delete
behavior; suspend shortcuts in text inputs and dialogs. Keep selected,
focused and disabled states visibly distinct, with accessible control names.

Lick Editor keeps score, transport and note entry together, with setup/details
in an inspector that stacks below 900px. Tune Editor keeps its note-entry rail
on the right of the scrolling score and uses a bottom drawer at 800px; settings
and form move into dialogs. Tune-specific sections, inline harmony, pickups
and PDF review extend the shared controls. Do not expose melody entry for
unsupported meters. Undo/redo
tracks musical content and setup, not selection/playback or saved identity;
retain the bounded history and confirmation/undo behavior of Clear.

### Playback and accompaniment

Group tempo, swing, metronome and backing together with spacing between
transport and accompaniment. Use one editable control per setting. Preview
tempo is local to the editor. Keep dependent backing/metronome controls mounted
and disabled when off, preserving both dimensions and chosen values. Reuse
`TuneTransport` and the existing phrase audio lifecycle: pending sample loads,
loops and active sound cancel on edits, settings changes and navigation.
Visual Play/Stop and cursor state must reflect the real audio lifecycle.

### Two distinct harmonic color systems

| Signal | Source | Meaning |
| --- | --- | --- |
| Lick category identity | `progressionColor()` / `--prog-*` | Same progression hue in My Licks, Community and practice |
| Tune chord role | `tuneHarmonyMarkers()` / `--tune-*` | Optional subtle tonic, subdominant or dominant tint |

The complete progression palette remains in `app.css`, with dark/light pairs.
Community uses the declared category, not the reader's personal tags. Generic
or unknown categories retain a neutral treatment. Tune role colors are
`#9ab1ce` / `#8ab7aa` / `#d8b67b` in dark mode and `#42658b` / `#3b7c6b` /
`#966323` in light mode. Preserve conservative role matching; unclassified
harmony stays neutral. Never substitute either system for phase, error,
selection, difficulty or accuracy colors.

### Recent page patterns and status

| Pattern | Reference | Status |
| --- | --- | --- |
| Community Tunes | `459518619592830976` / `488375385088737280` | Native Svelte; compact library, eight-bar changes preview, written-key control, shared chord engraving, favorites and book actions |
| Community Listening Desk | Component `461167035594973184` | Native Svelte; compact index, stable full score, no white cards, expansion, key or length labels/filters |
| Lick Editor | `459517965835059200` / `488358985112625152` | Native Svelte; shared score/input/inspector hierarchy |
| Tune Editor | `459518430719139840` / `488375378348490752` | Score with a single position readout and responsive note entry controls |
| Tune Detail | `459518519676121088` / `488369885978701824` | Native Svelte; extends Lick Editor with tune operations |
| Add Licks | `459517917629935616` / `460936884772802560` | Native Svelte; Editor first, Record Experimental |
| Add Tunes | `461306005251313664` / `488369879456563200` | Editor and MuseScore with aligned actions and visible file types, then three compact alternatives. End after the fifth choice. |
| iReal Pro | `461303166743515136` / `488375473798254592` | Label the link field and show Share → Copy once. |
| Band-in-a-Box | `461303172141572096` / `488375481528360960` | Show the drop target, supported files and format help. |
| MuseScore | `461303177715806208` / `488375488759345152` | Keep the score guide and part details with the shared import controls. |
| PDF Import | `459518569684811776` / `488375397092823040` | Native Svelte; explicit preparation, chart inspector, real cancellable recognition and editor review |

Keep the progress steps at the top. Put source pitch directly under Setup.
Show the filename and replacement control for a staged file. Use one live
reading status and keep Cancel available. Lead results with the tune count
and filename when available, or one file or link error with import notes
and Start over. Keep actions alongside each tune.

The PDF drop target uses a document icon with a PDF mark and a 10 MB limit.
Keep the save safeguard and uncertain-bar guidance beside Prepare draft.
Show the comparison reminder once when the original is available for review.

PDF Import uses a file picker and drop target,
source-pitch and meter setup, optional OMR disclosure, cancellable recognition,
then source-aware review in the editor. Distinguish empty, selected, loading,
cancelled, error and review states. Uncertain notes remain visibly uncertain;
marking a passage reviewed does not silently correct it. Demo recognition and
sample music must remain labelled as examples until connected to real services.

`PdfImportDesk.svelte` owns the PDF presentation and uses the shared Studio
Desk tokens in both themes. File selection and drag/drop stage a validated
file; **Prepare draft** explicitly starts the existing recognition pipeline.
The source-pitch and meter controls are locked during recognition. Optional
OMR validation finishes before preparation is enabled. Cancellation retains
the selected file for retry, and leaving the route aborts outstanding work.
Successful recognition opens the existing Tune Editor with source crops,
uncertainty notes and PDF linkage intact; only the editor saves the tune.
The design-only example and simulated recognition are not shipped.

`TuneImportDesk.svelte` shares one native workspace across iReal Pro, Band-in-a-Box
and MuseScore. File selection stages a file; Read starts the real parser. Cancel,
replacement and navigation invalidate pending reads. The source selector stays
locked during reading. iReal and BIAB default to Concert; MuseScore preserves its
file-aware default and any manual override. Parser warnings remain visible.
Playlist search retains each tune's original identity and added state. Review
opens the existing Tune Editor; Add to book retains difficulty calculation and
saved-slug navigation. MuseScore preview reuses `NotationDisplay` and shared
harmony-role colors, with dense scores scrolling inside their well. Prototype
sample actions, fake recognition and example tune data are not shipped.

The existing Home, Settings, Practice, Progress, Scales and Sign in patterns
above remain canonical. Retain real data, empty states, account actions and
musical behavior when adopting the visual system.

### Consistency review for every adoption

Check desktop, tablet and phone widths; both native themes; keyboard focus
and control semantics; empty/loading/error/review/disabled states; dense
notation and ledger-line clearance; stable geometry across phrase and phase
changes; persisted settings and playback cancellation. Keep the source,
reference component, MagicPath skill and native component map aligned. Record
prototype-only changes and native migration gaps instead of treating a visual
reference as proof of implementation or deployment.


### Lick browser

The Lick browser filters automatically by progression and artist. Show the
instrument once beside the filters. Place each WJD reference beside its bar,
beat and tempo. For a saved excerpt show “In My Licks” and a direct link to
the copy. Preserve the account sync check before adding another copy.

### Individual lick detail · Studio Desk

`/licks/[id]` uses MagicPath component `461192586053427200`, revision
`488847393450770432`. The native Svelte page shares `StudioPage`, `StudioPanel`,
`CommunityProgression` and the existing notation renderer. Its score is primary,
with a written-key selector and Listen transport directly beside it. Practice
membership and fit-gated progression tags occupy the right inspector; details,
category editing and descriptive tags live in a disclosure. Personal progress
and reset sit below the score. Ownership restrictions and delete/reset
confirmation remain explicit, with cancellation. Only saved community copies
have a removal action. Under **Practice over**, show fitting progressions in template order.
Put the rest under **Doesn’t fit** with a count, collapsed by default.
Keep each reason visible and accessible when expanded, and let the player
remove a saved tag that no longer fits. Omit the disclosure when all fit.
If none fit, say so above the disclosure.

The complete phrase uses four measures per system with reserved score space;
dense music scrolls within the well on phones. The inspector stacks below
900px. No length badge is shown. Key selection is a functional transposition
control, not redundant catalog metadata. Changing key, instrument or lick
cancels the previous audition. Existing async loading/not-found fencing, real
saved progress and Deep Practice handoff are retained. The prototype uses static SVG specimens exported from the native renderer in all
twelve written keys; its controls remain illustrative. The Svelte page uses actual
data and audio. The reference kit and prototype must preserve engraving geometry
when adapting color or surrounding controls.


Lick-detail progress markers name the unlocked key in written pitch using the
saved lick's entry key and the existing unlock order. The score's temporary
"Play in" selection does not change historical key labels. Small brass note-name
labels replace key-shaped icons; crowded events combine as `G+2`, with every
name retained in the tooltip and chart's accessible description. Progress
samples and expertise thresholds are unchanged. Shared trick charts without a
known lick entry key retain their existing count-based markers.

Show the first result with the two-result chart threshold. State the twelve-key
requirement once above the tempo stages. Keep the tempo plot separate from the guide.
Do not float stage names inside plot regions: New measures key coverage, while
Learning, Proficient and Expert require all twelve keys and follow tempo. Show
explicit requirements in a fixed ordered guide beneath the chart, mark the
current stage with text as well as color, and use numbered tempo gridlines.
Keep the guide readable in two columns on phones.

### Admin operations desk

`/admin` uses the neutral Studio Desk shell with a compact totals strip, a
searchable user list and a service/activity rail. Align account facts for
comparison; keep browser details and activity definitions in disclosures.
Content inspection stays with its user row in an inset well. Use the shared
notation renderer with four-bar systems and horizontal scrolling inside the
score well on phones. Keep admin-only access, adoption protection, typed
confirmations, pending actions, unavailable/partial data notices and current
server actions intact. Never substitute sample values for live account data.
The MagicPath reference uses explicitly fictional accounts and system data:
Admin · Operations Desk, component `461211093453402112`, revision
`488378968995663872`. The rail stacks below the user list at 900px.
User rows use compact vertical spacing and inline label/value pairs, wrapping
on narrow screens while retaining every account fact and inspection control.
The Show dropdown includes **Active Users (past two weeks)**, using the newest
practice, visit, sign-in, or signup date on or after the UTC cutoff day 14 days
ago. Local practice dates may be one day ahead of UTC. The filter combines
with search and the joined-date filter.
The progress strip shows the overall ear-training score, **Major Pentatonic**,
tonal mastery and practice days. The ear-training score averages up to five
recent takes. Major Pentatonic shows the latest synced level (for example,
**Level 10**) or **—** if no level is available.
At 600px and below, arrange the four measures in two rows.

Each row displays the last synced instrument selection by its shared catalog
name, preserving unknown saved IDs and showing **Not selected** when absent. The content-inspection button shows an in-progress state while its request runs. A temporary gateway failure leaves the roster and filters available for another inspection.

### Record a lick

`/licks/record` follows the Studio Desk editor and import family (approved
MagicPath revision `488358993568337920`). Use “Studio Session” above the title.
Show the entrance and stopping conditions before the count-in. The four-beat
panel shows the count-in bar and cues the next downbeat in bar two. Orange
marks the count-in and brass “Play now” marks the entrance. Text and active
beat borders carry the meaning independently of color. The cue reads the
current audio time, without the scheduler's look-ahead, and shares the existing
eight-beat count-in constant with transcription. Never replace the native
clicks, pitch detector, transcription, or engraving with prototype simulations.

The setup rail holds tempo, count-in and instrument context. Lock setup while
recording; on phones bring the beat panel into view and hide the rail during
the take. Cancellation is available throughout preparation and count-in.
Review keeps live notation, playback and direct saving; “Review in editor”
hands an unsaved take of up to four bars to the existing editor, preserving
concert pitch and recording provenance. Longer takes retain direct saving.

### Documentation

`/docs` and every published guide use the shared Studio Desk slate surfaces,
Fraunces headings, brass accents and compact divided rows. The index has one
paired “Start here” panel and a topic directory. A searchable list of guide titles and descriptions stays
visible on desktop; on phones “Browse guides” reveals it and closes after
navigation. The same shell covers every guide in `DOC_TREE`.

Article pages pair a bounded reading panel with a quiet “On this page” rail.
At narrower widths the contents become an inline disclosure. Retain heading
anchors, breadcrumbs, previous/next guide links, readable tables and contained
horizontal scrolling. All content still comes from the bundled documentation
and existing sanitized Markdown renderer; unlisted slugs remain 404s.

“Ask AI” opens a native modal drawer with contained keyboard focus, Escape
dismissal and focus returned to the trigger. Keep conversations mounted across
docs navigation and send the current guide slug to the existing streaming API.
Label the field “Your question”. When the assistant is unavailable, show the service status and a link to **All guides** in place of examples. Both native
themes share the same hierarchy and controls.

The two Docs previews demonstrate the index and article layouts. The app
uses `DOC_TREE` for the complete guide list. Each article ends with guide
navigation. The last guide links to **All guides**.


### Tricks and device detail · Studio Desk

`/tricks`, `/tricks/triad-pairs` and `/tricks/enclosures` share the
`StudioPanel` shell, inset music well, brass section labels and orange Lick
Practice controls. The catalog uses two parallel device panels with abstract
pitch contours, a concise musical purpose and actual unlocked-variant counts.
Keep **Melodic devices** above the catalog title only. Align both sketches,
captions and actions even when the definitions wrap to different line counts.

Detail pages place the musical workspace first and a compact **Your practice**
summary alongside it. Below 1100px, the summary moves between the workspace and
mastery path so the practice action stays close to the selected phrase. The
enclosure canvas shows the current status once. The sidebar names the step and
any prerequisites, or asks the player to choose a step for an exploratory phrase.
Both detail pages use **Set up in Lick Practice**. Only unlocked variants can
start a drill from here.

- `TrickPairSelector` is shared with Lick Practice setup: four columns on desktop,
  two on narrow screens, full family labels, disabled locked choices and the
  existing accessible radio-keyboard behavior. **Locked pairs** lists the required
  family and pass count without requiring a pointer. Use the pair symbols in the
  sidebar. The preview describes how to play the pair over the chord.
- `EnclosurePhraseCanvas` remains the same live editor in detail and setup. Its
  Studio Desk well and approach-count controls share tokens; note targets, beat
  alignment, progression choices and popup focus behavior retain their existing
  implementation. One visible label names both the popover and its selector.
  State the three-pass rule above the map and keep the two-branch requirement
  at the merge.
- Triad examples use `NotationDisplay` with `frameless` chrome inside the inset
  well. Keep ABC engraving, beaming and written-pitch conversion. The compact
  preview-key select affects only the example. `createTrickAudition` handles Hear,
  stop, stale-load cancellation and disposal on navigation.
- Progress uses the existing `LickProgressChart` and real per-variant history.
  An empty history has a short explanation, never synthetic points or passes.

| MagicPath design | Component | Revision |
| --- | --- | --- |
| Tricks | `459518182248550400` | `488366914465304576` |
| Triad Pairs | `459518232861229056` | `488366891304357888` |
| Enclosures | `461351673714057216` | `488366920622555136` |

The native Svelte components own unlocks, persistence, audio and drill handoff.


### Tunes · Compact Desk

`/tunes` uses the refined Compact Desk layout approved on 2026-11-17, translated
into native Svelte 5 runes and the existing neutral Studio Desk tokens. A single
48px Fraunces title shares its row with search. The 240px right rail owns collection,
view, page-size, add/community/import and help controls. At 900px or less, the Browse
toggle replaces the rail heading and reveals the controls above the list. The
panel keeps its accessible name. Keep the collection one grid gap beneath the
search row even when the rail is taller. Bottom pagination appears only when needed, and
changing pages returns scroll and keyboard focus to the result heading before the
list changes height.

`TuneCard` is a real navigation link with compact divided rows or optional cards.
Composer, contributor attribution and origin badges remain; catalog key, meter,
length and instrument readouts are removed. Chart and playback settings are unchanged.
The two latest available tunes in the selected collection occupy Recent, with no
repetition in the alphabetical paginated remainder. Label Recent **Last opened or played**.
Omit **More tunes** when Recent covers the collection. Search includes Recent
and shows all matches together. History uses canonical tune IDs in the existing per-user local
storage namespace (`recent-tunes`, bounded to 50 IDs); detail/practice visits and new
playback starts record activity. Unknown/deleted IDs are skipped. History is local to
this browser, starts with actual activity, and is not synthesized from creation dates.
