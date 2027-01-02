# How to Practice

Mankunku is a call-and-response app. The app plays you a phrase; you play it back; it scores your accuracy and either moves you on or hands you a retry. Around that loop are two main practice modes (Side A and Side B), a **Tricks** room for practicing melodic devices rather than fixed lines, a surface where you apply all of it over a real tune, your books of licks and tunes, and a progress dashboard.

## The dashboard

When you sign in, Home shows Ear Training, Lick Practice and a progress summary. Signed-out visitors see the public introduction.

If Home can’t load the app, it may retry once. If you see **Mankunku hasn’t finished loading**, check your connection and choose **Reload page**. If the message returns, open Mankunku in a new tab. Keep your site data so you don’t lose unsynced practice or recordings.

- Jump straight into **Side A** (Ear Training) or **Side B** (Lick Practice).
- See your **streak** — consecutive days you've practiced. Skip a day and it resets to 1; the longest streak you've ever held is preserved separately.
- See **today's key** — the key + scale rotating today. You can override this on the Settings page.
- See your **Tonal Mastery** (0–100, with its band name from Beginner to Virtuoso) and the key and score of your last take on the Side A card; the Side B card counts the licks you've **tagged** ("3 licks ready") with your best tempo and when you last drilled, or tells you to go tag one.

On your first visit, choose **Start tour** for a one-minute introduction to Ear Training and Lick Practice, or **Skip** to practice immediately.

Under the two cards is a library row — **Licks**, **Tricks**, **Tunes**, **Scales** — with links to **Settings** and **Docs** below. **Progress** is in the summary rail. Everything is also in the top nav: **Home**, **Ear Training**, **Lick Practice**, **Licks**, **Tricks**, **Tunes**, **Progress**, **Docs**, **Settings**, with **Sign In** (or your account menu, with Sign Out) at the end.

## Side A — Ear Training

This is the call-and-response loop.

### The flow, beat by beat

1. **Pick up your horn.** The page is deliberately bare — today's key and scale, one big button, and a score. Nothing to configure at the last second.
2. **Press Start practice.** The button becomes available when the phrase and audio engine are ready. After a bar of click, the app plays a phrase, listens for your answer, scores it and moves to the next phrase. Press **Pause practice** to stop the loop, including while the instrument or microphone is starting.
3. **Listen all the way through.** Don't start playing along. The phrase usually sits inside one or two bars; let the whole thing land in your ear before you reach for it. There is **no sheet music on this page** — that's the point. It's ear training, not reading.
4. **Play it back.** When the phrase finishes, the metronome keeps going so you have a beat to lean on — there's no count-off; the click you were listening to is the one you come in on. Come in when you're ready: the mic is already open when your turn starts, so your first note's attack is always captured cleanly, and the take is trimmed back to just before your entrance, so your reaction time is discarded rather than scored. (The trim looks for your *playing* — the click's faint ring in an otherwise quiet room is ignored, so it can't be mistaken for your first note.) Answer on the next downbeat or leave a bar first: the phrase's own last note ringing from your speakers is not taken for your entrance. Two things to know. The app needs one clear note from you after the phrase has ended, so if you start and stop within a beat it goes on waiting: play the line again. And the silence that ends a take is two seconds or one bar, whichever is longer, so after a phrase that runs to its bar line a bar's rest before you answer does not end it, at any tempo. After a phrase that ends a beat or more before its bar line, come in on the next downbeat: there a faint sound of the band can start that count early enough for a full bar's rest to run out about a tenth of a second before you play.
5. **Stop playing.** After about two seconds of silence, the app decides you're done. At tempos under 120 BPM it waits a full bar instead, because a bar is longer than two seconds there and you may be resting one.
6. **Read the score.** A thin teal outline briefly appears around the score when a new result arrives, even if all three percentages are identical to your last take. **Overall**, **Pitch** and **Rhythm** each use the colour of their grade. The previous score stays visible while the app checks your recording. If it can’t replay the recording, it uses the live score. When you pause, a jazz quote and its author appear below the controls.
7. **Move on, or retry.** Above 70% counts as a pass and the loop rolls on to a new phrase. Below that, the *same* phrase comes round once more so you can take another swing — you don't have to do anything. Miss it a second time and the loop moves on anyway, so you're never stuck on one line.

In **Progress → Sessions**, a generated lick’s title describes the call you heard. For example, an ascending major seventh arpeggio becomes a dominant seventh in Mixolydian because its last note drops a semitone. Numbers like **1-3-5-b7** are scale degrees relative to the key. An arrow separates two different figures. **x2** repeats the same notes. **Sequence x2** moves the figure up or down a scale step. The rhythm after the slash gives the written note values, even when the eighths swing. Older takes keep their original titles.

When your level moves, a small cue flashes under the status line: *↑ Blues · Lv 23*. That's the adaptive system telling you it's noticed.

If you drift sharp or flat, a thin scale appears on the right. The marker rises toward ♯ or drops toward ♭. It follows a short average of your playing against the nearest note at A = 440 Hz. It appears after a sustained drift of 10 cents or more, holds through rests and the next call, and fades once you settle within 5 cents. A brief wobble won’t switch it on and off. You can be in tune even if you chose a different note from the call.

If your playing stays consistently sharp or flat across several phrases and different notes, a quiet **“Consistently sharp · check your tuning”** (or flat) reminder appears beneath the score. It waits for at least three takes and three different notes, and speaks when your typical offset across those notes is 12 cents or more; one take closer to the mark doesn't silence it as long as the recent picture still leans that way. Uncertain detections and wrong notes don't count toward the reminder. Once it's on it stays on while your typical offset is still 8 cents or more, so a run that hovers around 12 doesn't make it blink, and a take with fewer than two clean notes leaves it as it was. It clears when a take no longer leans that way, or your typical offset falls under 8 cents, and starts fresh when you stop and restart practice. The reminder doesn't change your score.

When you pause, a **Your tuning** panel opens below the score with one fader for every note you played in that run, low to high and in written pitch. A low D and an upper D get separate faders, because on most horns they behave differently. Notes you never played don't appear. The fader sits at the note's typical offset in cents: up is sharp, down is flat, and the shaded strip around 0 is in tune (within 5 cents). The colour shows how close you were in either direction. Gold is within 5 cents, silver is 6–10 cents, bronze is 11–19 cents, and blue-green is 20 cents or more. The faint band on the slot is where most of your takes of that note landed, and the number underneath counts them. A note with fewer than three takes gets an outlined cap: one reading isn't a habit yet.

**A = 440 Hz** measures each note against standard pitch. Your tuning centre needs three different notes with at least three clean readings each. The summary describes your overall tuning. A reading of 6–10 cents in either direction is slightly sharp or slightly flat.

Choose **Your centre** to see how each note compares with your own tuning. The panel shows your centre’s offset from standard pitch. Only clean, correctly pitched notes count. The panel starts fresh when you restart practice.

### What you can change, and where

Ear Training has no in-page settings panel — everything it uses comes from the global **Settings** page, so you set it once and then just play. Under **Settings → Ear Training**:

| Setting | What it does |
|---|---|
| **Key Center** and **Scale Type** | Override today's automatic pick with any *unlocked* key + scale combination. Focus or tap a locked choice to see its requirements. A **Reset to daily** link appears once you've overridden, and a counter underneath shows how many keys and scales you've unlocked so far. |
| **Default tempo** | 60–200 BPM, in steps of 5 (100 out of the box). The tempo Ear Training plays at, and where a tune starts until you pick a tempo for it (each tune then remembers its own). Lick Practice doesn't use it — every lick carries its own tempo. Most players start in the 80–110 range. |
| **Swing** | 50% (straight eighths) to 80% (heavy), in 1% steps. 67% is the usual triplet swing; the app ships at 62%, a moderate jazz swing. At exactly 50% the band stops following the knob and swings by tempo instead — slower tunes lope harder, fast ones straighten out. |
| **Metronome** | On/off, plus a level knob when it's on. The knob sets where the click sits in the mix — halfway by default — and the whole range is trimmed so the click sits under the music rather than beside it. |
| **Backing** | On/off, the comping voice (Piano or Organ), and a level knob. These control the rhythm section in Ear Training as well as Lick Practice and Tune Practice. Ear Training keeps the band continuous between successive phrases when backing is enabled. |

What you **can't** set: the phrase pool. The app draws from the curated catalog plus your own and adopted licks, caps it at your proficiency level in the active scale, filters it for scale compatibility (see below), and shuffles. There's no category, difficulty, or bar-count dial — difficulty is the adaptive system's job. The tonality controls on the main Settings page are the ones that shape what you hear.

### What's on screen while you're playing

The screen is intentionally almost empty:

- **Today's key**, the scale name, and how many notes that scale has ("5 notes", "7 notes") — the palette you're drawing from.
- The **big button**: play when idle, stop when running, a spinner while the instrument samples load ("Tuning up…").
- The **score** from your last take, held until the next one lands.
- The **status text**, which is your metronome for the loop: *Listen…* in red while the phrase plays, *Your turn — play!* in brass once it ends, *Listening…* once your first note hits. (Red means listen, brass means play — the same two colours mark listen and play everywhere in the app.) Until the app has permission to use your microphone, it reads *Tap to start — mic access required*. Before your first take the score slot says *Score appears after your first take*.
- A discreet **practice timer** in the top-left corner (it appears once you've started), counting the time you've actually spent in the loop.

The small light in the Ear Training console or below End Session in Lick Practice shows whether backing cancellation is active. Green means scoring uses the microphone with verified speaker bleed removed. A dim light means scoring uses the original microphone. During speaker checks, the app sends numeric measurements and the check outcome to the private application log. The optional Listen audio capture in Diagnostics stays on your device until you download and share it.

In Safari on a Mac, if you’ve already allowed microphone access, the mic indicator may come on while you choose settings in Ear Training or Lick Practice. This gives the audio clock time to settle. Recording and scoring stay off during setup. Leaving setup without starting, hiding the tab or spending 90 seconds on setup releases the mic.

If you start right away or Safari needs permission, you may see **Preparing microphone…** for a few seconds. Keep the tab active until the count-in. If preparation times out, retry when the microphone and speakers are ready.

If you see **Microphone speed changed**, the app detected a change in recording speed against its own playback. The interrupted take earns no score and does not count as a miss. Choose **Start practice** in Ear Training or **Resume** in Lick Practice to try again. You can leave your instrument tuning alone. If you see **Microphone speed check interrupted**, the check could not finish in time. Retry the same way.

The **Mic** meter in Ear Training, Daily Practice, Deep Practice and Settings shows input level. Teal bars follow your playing. A red bar at the end marks a peak close to the microphone’s limit. If the small red lamp beside the meter stays on, lower your input level or step back. You can check again in **Settings → Rhythm & band → Microphone level**.

To inspect the notes, clarity and onsets the detector heard, replay a saved recording in `/diagnostics`. Its keys, notes and backing chords are in your instrument's written pitch, the instrument the take was played on. A take saved before 16 December 2026 does not name its instrument and is shown in the one selected now, so pick the horn you played it on before reading it. The files you download from there stay in concert pitch.

Session details under **Progress → Sessions** include separate musical timing feedback when there is enough evidence: **Rushing** when you gain time through the phrase, **Dragging** when you lose time, **Uneven time** when note placement varies, or **Steady pulse** when the spacing stays consistent. This feedback does not change your score. A steady pulse can still sit ahead of or behind the beat; the saved timing cannot distinguish that placement from device delay, so **Laying back** and **Pushing the beat** are not yet assigned. Timing measurements (per-note offsets, bias, spread, and latency correction) remain available with saved recordings on `/diagnostics` and in its JSON download. These describe the original score; the detector replay is separate. Admins also see a **Flag Scoring Error** button beside Play Recording on a session's row: it downloads the same JSON and WAV pair the diagnostics page produces, with the phrase the session played and a note on what you heard go wrong, ready for the audio regression corpus.

### Scale-aware filtering

Not every lick fits every scale. A 7-note major lick squashed into a 5-note pentatonic session would lose two of its notes and stop sounding like itself, so the app filters: in a pentatonic session you only hear pentatonic licks; in a Lydian session, Lydian-compatible ones; and so on (the full table is in [The Daily Key](./architecture/tonality-system.md#scale-aware-lick-filtering)). The note count for the active scale shows up in the header (e.g. "5 notes" for pentatonic, "7 notes" for major) so you know what palette you're drawing from.

If filtering would leave you with fewer than three licks at your difficulty, the app widens to all licks at that difficulty — better to practice something than nothing.

## Side B — Lick Practice

This is the 12-key drill. It picks a lick from your **tagged** collection and runs it through every key it has earned so far over a backing track, scoring each pass — and adds keys, one at a time, until it has all twelve.

### Setting it up

Before your first session, go to **Licks** and tap **Add to practice set** on a few licks you want to drill or on a lick’s detail page. Tagged licks become your Side B practice book. Each tagged lick also needs at least one **progression tag** — the *Practice over* pills on its detail page, which say which backing tracks it plays cleanly over. A tag gets seeded for you the first time you set a lick's category, when that category maps cleanly onto a progression (a ii-V-I lick gets ii-V-I major). That is a one-time write, not an ongoing guess: the app never infers a missing tag later, so a lick with no tag stays out of Side B, and a tag you delete stays deleted.

When you open Side B, the setup console has two panels — **Choose your session** on top, **Set the band** below — and a Start button. The Session Type picker has four choices, and the controls under it change with the type:

- **Daily Practice** (the default — the button reads *Start Daily Practice*) ignores the picked progression and rotates across every progression you've tagged licks for, fitting the session into the time budget. Each lick gets paired with whichever of its eligible progressions you've practiced least recently. Use it as your default daily warm-up so every line gets time on the clock.
- **Focused Session** (*Start Session*) runs licks tagged for one progression you pick. It's the right choice when you want focused work on one harmonic context.
- **Deep Practice** (*Start Drill*) drills a single lick you pick here through its currently-unlocked keys. See [Single-Lick Deep Practice](#single-lick-deep-practice) below — it's also launchable from the Practice button on a lick's detail page.
- **Tricks** (*Start Trick Drill*) — *drill a melodic device*. Not a lick at all: a formula (enclosures, triad pairs) practiced for fluency rather than exact reproduction. It shares the same session engine, so it feels like Deep Practice with a regenerated phrase each round. See [Practicing Tricks](./tricks.md).

The knobs and switches:

- **Duration** sets a budget of 3 to 20 minutes for Daily Practice and Focused Session. The count below the dial shows how many licks fit. A small set can finish early. Deep Practice and Tricks run until you press End.
- **Progression** (Focused only) — what the backing track plays underneath. Twelve of them: minor, major, and dominant vamps (two bars of one chord); short ii-V-I in major and minor (ii and V sharing a bar, then the I); long ii-V-I in major and minor (a bar each, the I held for two); short and long turnaround (I-VI-ii-V at two chords a bar, or a bar each); short and long iii-VI-ii-V-I (the same two speeds, the I held for two); and blues (two bars of the I7 — blues vocabulary, not the whole 12-bar form). A lick is only ever served over a progression its own changes fit (see [Lick detail](#lick-detail)).
- **Subs** (Focused only, and only on progressions with a dominant chord to substitute on) — lets minor-chord licks join the session over the dominant bars, played a half step up: a minor line over the V's ♭9, the altered colour. Same session, harder harmony.
- In **Deep Practice**, search your practice set for a lick. If the set is empty, use **Choose a lick** to open the library. The rotation lists the unlocked keys.
- **Tempo Bump** sets the increase after each cleared rotation in Deep Practice and Tricks. Choose 0.5–5% (default 1%). Increases round up to a whole BPM. Tricks saves them for the selected variant or progression. For the one-key drill rules, open **How one-key practice works** in **Session notes**.
- **Trick** and its parameters (Tricks only) — Enclosures use an interactive Phrase canvas: choose the target chord tone, approach pattern, note count, and landing beat directly on the graphic. **Practice over** offers major/minor/dominant single chords and long ii–V–I in major or minor; tap a chord cell to preview its arrival. Single-chord practice requires an unlocked mastery variant; long progressions accept any valid combination and save their progress separately. Open **Locked pairs** to see the preceding family and required passes. On either device page, choose **Set up in Lick Practice** to carry the selection into setup. See [Practicing Tricks](./tricks.md).
- **Backing style** — Swing, Bossa Nova, Ballad, or Straight. See [The band](#the-band) below for what each one actually plays.
- **Mode** — *Continuous* plays the lick once as a demo in the first key, then you play it through the lick's unlocked keys back-to-back over a non-stop backing track. *Call & Response* skips the upfront demo and instead, in every key, the app plays the lick first and you echo it on the next cycle. Both modes score every key you play.

While **Loading progress…** appears in setup, Start stays disabled until your saved tempos and unlocked keys are available.

There is **no tempo knob** on this screen. Every lick carries its own tempo: a brand-new one opens at 60 BPM, and from there the sessions move it for you. After each lick in a Daily or Focused session, the tempo adjusts on your average score across that lick's keys: +2 BPM at 95%+, +1 BPM at 90%+, -1 BPM in the 75–89% band, and -3 BPM below 75%. A single key scored below 75% blocks *any* upward adjustment, even if the average looks good. The same rules apply when you unlock a key. Deep Practice and Tricks run their own tempo rules, described below. If you want a lick's tempo back where it started, that's [Reset Progress](#when-a-lick-keeps-beating-you) on its detail page.

Above the console, a ⚠ line warns you when licks you've tagged for practice have no progression yet — they won't appear in any session until you open them and pick one.

### The band

The rhythm section is generated, not looped: bass, comping (piano or organ, your pick in Settings), and drums, played fresh each time from a seeded engine. It doesn't repeat a two-bar sample at you.

**Musicality 0.16.1** is the default accompaniment and coordinates the bass,
keyboard and drums across the form. No arrangement selection is needed. It supports
complete 4/4 forms up to 128 bars; other passages automatically use Original.
Normal practice prepares the arrangement before playback. Live microphone-driven
band responses are a listening-lab experiment, not part of ordinary practice.


| Style | Bass | Comping | Drums |
|---|---|---|---|
| **Swing** | Walking quarters with a shape — the line arcs up and down over four-bar groups and approaches each new chord by a chromatic, scalar, enclosure, or dominant lead-in. | Real figures rather than random stabs: Charleston, and-of-2, off-beat pairs, whole-bar pads, Red Garland two-bar shapes, and rests. Off-beat hits voice the *next* chord — the comping instrument anticipates the change. | Spang-a-lang ride, hi-hat foot on 2 and 4, feathered kick. The ride flavour changes bar to bar: plain quarters one bar, an extra skip the next, a broken pattern after that. |
| **Bossa Nova** | Not walking. Root on 1, fifth (or the new chord's root) on 3, with soft eighth pickups. It sits still. | Short syncopated chords tracking the same clave side as the rim-click. | Cross-stick clave, steady hi-hat eighths, a surdo-style kick on 1, the and-of-2, 3, and the and-of-4. The clave side is picked once and held for the whole phrase. |
| **Ballad** | Two-feel, permanently — half notes all night, no walking escape hatch. | Pads and space, and genuinely silent bars. Wider, more open voicings. | The whisper kit: soft ride quarters, hi-hat foot on 2 and 4, barely-there kick, and one piece of colour per bar at most. |
| **Straight** | Same walking planner as swing. | Same figures as swing, but resting more often — even eighths clutter faster than swung ones. | The swing vocabulary at even eighths, plus a cross-stick on beat 4 in about a third of bars. |

Two things about **swing feel** are worth knowing:

- The **Swing** knob in Settings applies to the **Swing** style only. Bossa Nova, Ballad and Straight each declare their own eighth-note feel — a bossa is straight whatever the knob says — and both you and the band are held to it, because a rhythm section can't be on a different grid from the soloist. So on those three styles the knob does nothing, and Ballad will lean very slightly (53%) even with the knob at 50%.
- With the knob at 50%, Swing chooses its own ratio *from the tempo*, the way players actually do: deep and loping at slow tempos (about 3.5:1 up to 132 BPM), relaxing toward an even triplet feel by 200, and nearly straight above 240. This applies to the band only — what the scorer expects from you never changes with tempo.

**What the drummer does and doesn't do here.** In Lick Practice you'll hear the ride and snare conversation, the odd Philly Joe bomb (a lone accented kick off the grid) or a side-stick lean at four-bar boundaries, and the kick catching the piano's pushes. What you *won't* hear is the big stuff — crashes on section arrivals, setup fills, the long fill over a chorus turn. Those hang off a tune's form, so they only show up in [Tune Practice](./tune-practice.md), where the band also builds chorus over chorus.

### What happens during a session

The first lick's chord stack is on screen the moment the session page opens — before the instrument samples have loaded and before the mic is open — so you can read ahead while the app tunes up. If the microphone is refused, the stack is replaced by a *Microphone unavailable — check permissions and try again* banner rather than standing there silent. Then the session opens with a **one-bar count-in** — a metronome bar with a thump on 1 and a hi-hat chick on 2 and 4 — and the click stops and the band takes over. (Layering a synthetic click on top of a sampled kit was the loudest fake thing in the mix, so it goes away once there's a real drummer. With Backing switched off in Settings, the click carries on instead.) You see:

- A header with the current **lick name**, its progression in that progression's colour, where you are in the rotation ("Key 3/7"), and — big, on the right — the **key** you're playing it in. When Subs has put a lick over a dominant chord, a *Minor over Dominant* tag says so.
- A **stack of charts** — one row per upcoming key, with the active row held still while you play. In Daily Practice, sheet-music rows are visible from the start and have the same height as chord-only rows. The active row carries the beat, a recording ring, and a simple action cue: red *Listen* while the app demonstrates, then brass *Play 4 · 3 · 2 · 1* over the demonstration's final bar, and *Play* during your turn. The cue does not name the next key. The space above the chords remains, without a “Changes” label.
- A **key progress ring** with your current tempo in the middle, colouring each key as you score it.
- A **session timer** with a progress bar (Daily and Focused sessions only — Deep Practice and Tricks have no time budget, so there's no countdown).
- **Pause** stops the band, microphone and session clock. Keep the page open. **Resume** counts you in for one bar and restarts the interrupted take in the same key, at the same tempo and on the same pass. In call-and-response you hear the call again. The unfinished take gets no score.
- **End Session** opens the report with your completed attempts, even while paused.

In Daily Practice, the newest unlocked key shows **sheet music when its rolling score is below 75%**. The line is engraved in your instrument's written pitch, with larger chord symbols above the staff and the current bar marked as you play. Its upcoming row shows the sheet immediately, so you can read ahead. You roll directly into that key, with **no reading pause or extra countdown**. In continuous mode you play it **three times consecutively**, with the sheet visible throughout; the tab shows *Play · 1/3* through *3/3*. Only the third pass counts toward progress and recording history; the first two are rehearsals with score feedback. Call-and-response keeps one answer per key and the Play countdown at the end of each call. The initial count-in and two-bar gap between licks remain.

At 75% or higher the newest key returns to a chord-only row and one pass on its next planned appearance. Never-attempted keys start by ear; earlier learned keys and fully unlocked licks do not reveal notation in Daily. The full sheet remains available on the lick's page.

Deep Practice also shows music for **any key**, including older keys and licks with all twelve keys unlocked, if your first scored attempt in that key is **below 50%**, or your **latest two scored attempts in that key average below 70%**. The next rotation shows eligible sheets immediately, including upcoming keys, with the same readable notation and 128 px row height as Daily. There is no extra reading pause: three sheet passes join continuously. Rehearsal passes do not count toward these thresholds. A final score of at least 95% returns that key to chords and one pass on its next appearance, even if older low scores are still pulling down its average. Only fresh difficulty after that success can bring the sheet back. Without such a success, the existing rolling-score and recent-attempt rules still apply. A change to memory playing gets a preparation bar before recording opens.

You play the lick once per key, with no retries — the one exception being the key you're learning, which gets its three passes in continuous mode. After all of that lick's keys play through, two things happen:

1. **Tempo adjusts** based on your average score for the lick: +2 BPM at 95%+, +1 BPM at 90%+, -1 BPM in the 75–89% band, -3 BPM below 75%. Any single key under 75% blocks tempo *increases* but doesn't block decreases — you lose ground on a lick you can't hold together. The gain steps deliberately match the -1 loss step closely, so a lick hovering right at 90% holds its tempo instead of drifting upward on variance alone.
2. **The next key may unlock.** New keys earn their way into the rotation only when both your average score is at least 90% *and* the most-recently-added key has earned three passes **from memory** (≥ 90% per scored attempt), with its latest attempt in this session also scoring ≥ 90% without the sheet. That current attempt can be the third credited pass and satisfy both requirements. Each qualifying memory turn earns credit, so one Deep Practice session can earn multiple credits toward an unlock in a later Daily or Focused session. Sheet-assisted passes do not earn memory credit. A floor failure (any key below 75%) blocks the unlock outright. Tempo can keep climbing without the rotation growing — so you'll often speed up on the keys you have before the next one appears.

When you unlock a key, **you keep the tempo increase you earned**. For example, if you unlock your twelfth key at 100 BPM with a 96% average, you'll play all twelve keys at 102 BPM next time. If you then score 90% on each of the first eleven keys and 50% on the new one, your average is 86.7%, so the tempo comes down to 101 BPM.

**Session notes** shows the tempo and scores for each lick. Each key shows this session’s score and, when available, a rolling score that includes this session. Select a score to practise that key. For a lick averaging under 55%, you can [reset progress](#when-a-lick-keeps-beating-you).

**Suggested drills** offers up to three licks, one key per lick. The first is marked **Recommended**. The app checks up to five recent sessions per key. It prioritizes licks with fewer than 12 unlocked keys, then fully unlocked licks. A key must score below 90% in a majority of those sessions. Fully unlocked licks also need at least three such sessions. Within each group, lower median scores come first. Select **Practice** on a card to start a [one-key drill](#single-lick-deep-practice). When no drill qualifies, the section disappears. If you average under 75% over eight or more attempts, the app suggests stopping for the day.

**New Session** returns to setup. **Done for today** returns to the dashboard.

### The three bands

What moves Side B forward is where each key's score lands against two lines:

- **90% and up.** A clean pass. These keys count toward unlocking the next key and toward tempo bumps. The "all clear" brass halo on the ring only fires when every key in the rotation is at 90% or better.
- **75–89%.** Passable but not consolidated. These keys don't block anything from happening — they just don't earn it. You're still in the rotation; nothing decays.
- **Under 75%.** Below the floor. A single key down here holds the brake on tempo increases and unlocks until you bring it back up. This is the app's way of saying *don't move on until you've actually got it.*

The colours you see are a finer scale laid over those lines — the same one on the ring, the report chips and the progress page: gold at 95% and up, silver 85–94%, bronze 70–84%, teal 55–69%, and a deep shade under 55%. The two lines don't fall on colour boundaries, so read the percentage when a key sits near 90% or 75%.

In a Daily or Focused session, once you've cycled through every currently-unlocked key for the current lick, the session holds for one more bar before moving on — long enough for that last key's score dot to land on the ring, and, when every key cleared 90%, for the all-clear brass halo to sit there a beat. For that bar the chord stack gives way to a card with the finished lick's average and rating and *Next up:* the next lick's name (*That's the set — nice work!* after the last one); then the chart flips to the next lick. In that gap, with the backing track on, a quick two-chord **ii-V** comps you into the next lick's first key so your ear is set before its downbeat; the cue is mode-matched — a half-diminished ii into minor tonics, a plain ii-V otherwise. The next lick still starts on the same beat it always did. The session ends when the time budget runs out or every lick has had its turn.

### Single-Lick Deep Practice

Sometimes you don't want the rotation across your tagged book — you just want to *own* one specific line. Open a lick from your book and choose **Practice this lick** on its detail page (or pick it under **Deep Practice** on the setup screen), and Side B drills that one lick.

**It does not stop.** This is the big difference from a standard session. There are no rest bars, no round-complete card, nothing to dismiss. The keys run back to back, and between one cycle and the next the band plays a **one-bar ii-V turnaround** into the key you're about to play. The music never breaks; you just keep going until you hit End.

How a cycle works:

- The rotation is the lick's own currently-unlocked keys — a brand-new lick starts at its entry key and grows as you earn it, exactly as in a standard session.
- **The worst key comes first.** Each cycle is re-sorted so the key you've been scoring lowest on over your whole history with this lick plays first. Keys you've never played sit ahead of everything.
- **The demo is conditional.** The first cycle of a session always opens with the app playing the lick to you. After that, while the head key is still below 90%, the cycle opens with the demo in that key — call and response on precisely the key that needs ear work. Once you're consistently at 90% or better in it, the demo is dropped and cycles run straight into each other. (In Call & Response mode every key has its own call anyway, so there's no separate demo.) And it never plays after a clear: when you've cleared the whole rotation and the tempo steps up, the next cycle opens straight on your worst key, whatever its history says — you just played it. So the app stops talking as soon as you stop needing it to.
- **The sheet music is conditional too.** Until a successful final turn earns chord-only playing, the newest unlocked key shows notation while its rolling score is below 75%; any key can also receive the recent-attempt help described above. Eligible sheets are visible from the start of the rotation, including upcoming keys, so you can read ahead. Each has three continuous passes (one response in call-and-response), with *Play · 1/3* through *3/3*. There is no reading pause or countdown between sheet passes or ordinary keys. When the sheet withdraws, the chord chart appears with a brief *Play* countdown before your next attempt.
- **The cues match Daily Practice.** Plain *Listen* has no countdown; *Play 4 · 3 · 2 · 1* cues the final bar of the demo or call, then *Play* stays steady through your turn. The tab does not add another key name. Sheet and chord-only rows have the same height, with the space above the chords preserved and the “Changes” label removed. Deep adds a brief entrance cue when a result changes the tempo, repeats the same key, or removes the sheet.
- Keys you score ≥ 95% on are **mastered** for the round and drop out of the rotation, so each cycle gets shorter and concentrates on what's left.
- When the last key clears, the round completes: tempo bumps by the Tempo Bump percentage of where it currently sits (1% unless you've changed the knob on the setup screen), rounded up to a whole BPM, and the rotation refills with the full unlocked set.
- **The session starts 2% below the lick's saved tempo, and never changes it.** You usually arrive here from the report, on the lick that just graded worst — dropping straight back in at the tempo it failed at just repeats the failure, so the drill eases in and you earn the difference back over the first couple of clears. And however far you ramp during the drill, the lick's saved tempo is exactly where you left it when you next meet it in Daily Practice. That's deliberate: one lick with a demo and your worst key first is a different exercise from a dozen licks cold, and a tempo you can hold in the first shouldn't decide the second.
- The backing progression is **derived from the lick itself** — whichever of its own progression tags you've drilled least recently — so a major lick won't get stuck over a minor vamp because the setup screen happened to be set that way.

**The focus drill.** The report's **Start deep practice** recommendation opens on **the recommended key alone**, 10% below the lick's saved tempo, with the same charts and cues as standalone Deep. Clear it at 95% and the tempo steps up by the bump percent; come in under 75% and it steps down by three times that; anything in between holds. Only the opening round has a demo. **The climb plays straight through:** under the take you're playing, the stack lists the takes still to come — one row per tempo step up to the saved tempo, each tagged with its BPM (starting at 51 for a saved 56: 51, 52, 53, 54, 55, 56) — and each take starts on the next downbeat with no bar in between. Clear a take and the next row moves up; land between 75% and 95% and another row at the same tempo is added; drop under 75% and rows are added for the slower climb back. At the saved tempo itself there is still one row underneath — you play that tempo again either way, once more after a clear or again after a miss — so the next take is always on screen before it starts. The one exception is the sheet music: when it appears (you're struggling) or goes away (a 95% take), you get **one unscored bar** with a plain *Play* countdown to switch between reading and playing from memory.

After you actually clear the saved tempo, the cue announces **once more** and you repeat that key once while the promised next chart is visible underneath, including its sheet if needed. That promised row becomes active directly even if the extra repeat scores poorly. The finished key and its score scroll out as the previewed chart moves to the top. Regular Deep uses the same movement at key changes and cycle rebuilds; same-key retries stay still. No completed row remains parked above the active chart. The other keys return **one per cleared rotation, weakest first, with the tempo held**, until the full unlocked set is back. The header shows *Focus* and then *Rebuilding*; the report records the tempo and round milestones. Starting Deep from the lick's page or setup still opens on the full unlocked rotation. Neither entry path changes the lick's saved Daily tempo.

The end-of-session report is where the rounds show up: how many you completed, the tempo you reached (and where the session started), a reminder of the tempo the lick stays saved at for Daily Practice, and a line per round listing which keys you mastered at which BPM.

### When a lick keeps beating you

The session already does the gentle thing on its own: the key you're learning shows its sheet music, three passes at a time in continuous mode, while you're holding it under 75% (see [What happens during a session](#what-happens-during-a-session)). Reset is for when reading the line isn't the problem.

Side B is happy to grow with you. It's less helpful when a single lick has slipped so far that its current state — the keys it's unlocked, the tempo it's anchored to — doesn't match where you are anymore.

For that, the lick's detail page in your book shows **↺ Reset Progress** once the lick has practice history, and the post-session report offers *Reset lick* beside any lick that averaged in the Try Again band (under 55%). Either asks you to confirm. Reset wipes that lick's per-key scores, its unlock count (back to one key — its home key), and resets the tempo to 60 BPM. Your tags stay; the lick stays in your practice book; only the progress against it clears. Use it when you've been stuck for weeks on a line you should be able to drill at a kinder pace.

Use Deep Practice when there's a single line you want to drill into your fingers in one sitting. Use Daily Practice (or a Focused session) when you want to spread time across everything you've tagged.

### Phases of expertise

Every lick you drill sits in one of four phases. The progress chart on its detail page names the phase you're in and draws the phases as bands, so you can see what the next one costs:

| Phase | You're there when |
| --- | --- |
| **new** | Fewer than 12 keys unlocked — however fast you're playing it |
| **learning** | All 12 keys, under 120 BPM |
| **proficient** | All 12 keys, 120–149 BPM |
| **expert** | All 12 keys, 150 BPM and up |

Coverage comes first: a lick you can rip at 160 in three keys is still **new**, because the point of the 12-key cycle is that you've actually heard the line everywhere. Once the twelfth key lands, the phase is purely a question of tempo, and reaching a threshold promotes you — a bump that lands exactly on 120 is the promotion it looks like.

Phases are a mirror, not a gate. Nothing about them changes what Side B schedules, how keys unlock, or how tempo moves.

### Why gradual unlocks

The 12-key cycle is the goal, not the start. A brand-new lick starts with just **one** key — its home key — and then earns the remaining keys easiest-to-hardest by key signature: the next key is always the one with the fewest sharps or flats as you read it, and when a sharp key and a flat key tie, the sharp key comes first. From C major, that's: C, G (1♯), F (1♭), D (2♯), Bb (2♭), A (3♯), Eb (3♭), E (4♯), Ab (4♭), B (5♯), Db (5♭), F♯/G♭ (6). The home key only decides the first slot — a G major lick continues with C, then F. A minor lick counts its relative major's signature, so a G minor lick runs G, A, E, D, B, F♯, C, Db, F, Ab, Bb, Eb minor. On a transposing instrument the count is taken in your written key, the one on the page.

This means new vocabulary stays musical from day one: you're consolidating the shapes that matter most before the rotation grows, and by the time you reach the trickiest keys you've already heard the line in every easier one.

### Why all 12 keys

The shortest answer: every jazz player you admire could play their vocabulary in any key. Coltrane drilled patterns through every key before recording *Giant Steps*. Practicing only in the comfortable keys means your fingers have memorized one shape; practicing in all 12 means you've actually heard the line.

The longer answer is in [The Daily Key](./architecture/tonality-system.md).

## Your licks

Open **Licks** to see **My Licks**. You can record a lick, write one in the editor or save one from the community or the Lick Browser. An empty library has one **Add your first lick** button.

Choose **Compact** or **Cards**. The library starts in Compact with 20 licks per page. When more than 20 licks match, choose **20**, **40** or **All**. In either view, saved Weimar excerpts show the WJD reference beside the source credit. Open **Phrase details** for the full credit.

### Find a line from a recorded solo

Open the [Lick Browser](/lickbrowser) and choose the progression you want to practice. The browser searches the Weimar Jazz Database across keys. Changing **Artist** or **Progression** updates the results immediately. On first opening, **Loading collection…** stays visible while the browser prepares the excerpts and their notation. Each result names the performer, tune, source bar, beat, tempo and WJD reference. The chart follows your instrument and range settings.

Listen at the original speed, 75% or 50%. Playback keeps the soloist’s measured timing, so you can hear how a phrase sits against the beat while reading the fitted notation. Select **Add to My Licks** to save an attributed copy. If your account’s licks could not load, select **Try again** before saving. Saved excerpts show **In My Licks**. Choose **View lick** to open your copy.

### Three sections

The page is organised into three groups, in this order:

- **Needs setup** — licks you've tagged for practice that don't yet carry a progression tag. Side B can't schedule them yet. Open the lick and pick which progressions it should drill over (you can pick more than one).
- **Practice set** shows configured licks, most recently practiced first. Open **More actions** and choose **Remove from practice set** to take a lick out.
- **Other licks** — everything else of yours that you haven't tagged for practice. Choose **Add to practice set** on the card to include it.

### Reading a lick card

- The lick's **name**, and *by whom* if you adopted it from the community.
- A **category pill tinted in its progression's colour**. Every progression has an identity hue, and it follows the lick everywhere: the pill here, the dots beside it, the session header while you're drilling it, and the bands on a tune chart when it turns up as a suggestion. A ii-V looks like a ii-V wherever you meet it.
- **Colour dots** for any additional progressions the lick is tagged for.
- The lick's **current practice tempo** in BPM — where Side B has got you to on this line.
- Its free-text tags.
- A play button that changes to a square **Stop** button during playback.

### Search and filter

Once you have six licks, use **Search by name or tag** to search across all pages. Choose a progression to narrow the results. **Filters** shows how many licks are in each group. If nothing matches, **Clear filters** clears the search and progression and returns to **All licks**.

Choose **+ Add a lick** to [record a line or enter it note by note](#adding-your-own-licks).

### Learn a community lick

1. Open [Community Licks](/licks/community). If you see **Sign in**, sign in and open **Browse Community** from [Licks](/licks).
2. Search for a phrase or choose a progression or style. Sort by **Popular** or **Newest**. Open **Filters** to narrow the list by author or maximum difficulty. **Reset filters** clears the search and restrictions.
3. Select a line to read its score. Choose **Listen** to hear it in your instrument’s range. The heart marks a favorite. **Add to My Licks** puts the line in your book with the player’s name.
4. In **My Licks**, find the line under **Other licks** and choose **Add to practice set**. Check **Needs setup** if it has no progression yet.

Select **Remove from My Licks** on the community page, on the saved lick’s detail page or in its library menu. The author’s original stays available. To keep the line in your library and take it out of rotation, choose **Remove from practice set**.

### Lick detail

Tap a lick to see:

- Sheet music in your instrument's key, engraved over the lick's **primary progression** — the first *Practice over* pill it's tagged with (or, untagged, the progression its category lives on): that progression's chords sit above the staff exactly as Side B will play them under the line. A one-bar major line tagged *Short ii-V-I* shows on the I bar with E-7 A7 | DΔ7 above it; a line that runs past the progression keeps the last chord through its tail. A small label beside the key selector names the progression (*· over Short ii-V-I (Maj)*), and tapping a different pill re-engraves the chart over it. A lick with no progression at all shows the chords it stores. The key (*Key: D minor*) and the chord changes are also written out underneath.
- A **key selector** so you can preview the lick in any of the 12 keys before tagging it. Choosing a key moves the whole cadence — written F on tenor reads G-7 C7 | FΔ7. The pills are tonics in the lick's own mode — a minor lick reads *D- · G- · C- …* and its chart carries the minor key signature (D minor shows one flat), so you never have to think in the relative major; a lick you never marked Major or Minor borrows the reading of the progression it's shown over.
- **Category** (on licks you own, tap it to change it — the progression tags re-seed to match), the difficulty band and level (*Moderate (34)*), bar count, and tags.
- A **progress chart** once you've drilled it — your tempo on this line over time, banded by [phase of expertise](#phases-of-expertise), with a small key marking every session that unlocked a new key. The x-axis is scaled by real elapsed time, so a three-month gap reads as a gap rather than as one step.
- A **Listen** button so you can hear it without dropping into a session. It plays the line from its first bar — no silent lead-in through the ii and V when the lick sits late in its progression.
- **Add to practice set** puts the lick in rotation. Choose **Remove from practice set** to take it out.
- **Practice this lick** starts single-lick Deep Practice.
- **Practice over** shows the progressions that fit this lick. Tap one to add or remove it from the backing tracks Side B can use. Expand **Doesn’t fit** to see why the others are unavailable or remove a selection that no longer fits. The minor ii-V-I templates play **iiø7 → V7(♭9) → i-7** (Eø7 | A7♭9 | D-7 in D minor).
- An **Edit** button (step-entered, owned licks only) to reopen the lick in the staff editor.
- A **↺ Reset Progress** action once you've actually drilled the lick — wipes scores and unlock count back to a fresh start, after a *Confirm Reset*. See [Side B above](#when-a-lick-keeps-beating-you).
- A **Delete** button for licks you authored. If the delete is blocked (a community copy of someone else's, for example), the page now tells you *why* inline instead of just hiding the button.

## Your tunes

A tune can include melody, chords and repeats. **Your book** contains the tunes you write, import or add from the community. **Curated** contains the tunes supplied with the app. A community tune keeps the contributor’s name. **Return to community** removes your copy.

**Recent** shows the last two tunes you opened or played in the selected collection. **More tunes** appears only when there are other tunes to list. On a phone or tablet, open **Browse** to change collections or start **How your songbook works**.

The same **Compact/Cards** and **20/40/All** controls keep larger tune books manageable. Search the whole collection by title, composer, style or tag, or filter to your book or curated tunes. Keys remain in your instrument’s written pitch.

Open a tune to see its chart in your written key or hear the melody. Turn on **Lick Practice** to find places to play licks from your book.

Two pages cover this properly:

- **[Your Tunes](./tunes.md)** — the book, the five ways to add a tune, the editor, and sharing.
- **[Playing Over Tunes](./tune-practice.md)** — the scored session: modes, strictness, the head rule, and what the report tells you.

Tune practice does not affect your streak, level or Lick Practice key unlocks.

## Progress

Use **Overview** to track trends and **Sessions** to review individual takes.

Both tabs show **Day Streak**, **Practice Time**, **Tonal Mastery** and **Recent Sessions** above the Beginner–Virtuoso meter.

- **Tonal Mastery** charts your average proficiency across all 12 scales and 12 keys. Unattempted scales and keys count as zero.
- **This Period** compares this week or month with the previous one. It shows sessions, practice days, practice time, average score, pitch and rhythm.
- **Practice Calendar** shows one square per day. The top half shows Lick Practice and the bottom half shows Ear Training. Stronger colour means more sessions.
- **Scale Proficiency** — a level bar per scale type you've practiced, with its attempt count; tap a scale and its level-over-time chart expands in place beneath it.
- **Keys & Scales** — how many of the 12 keys and 12 scale types you've unlocked, and exactly what the next unlock requires (*Next: G — C ≥ 10 (now 4)*).
- **By Key** — your average ear-training score and attempt count in each key, so you can see which keys still need work.
- A small **Reset Progress** link at the foot — the same full reset as in Settings, with a confirmation.

**Sessions** has two sub-tabs. *Ear Training* lists your recent takes with grade, phrase, key, score and date; expand one for the pitch and rhythm split, notes hit, tempo, and the note-by-note comparison — what was written, what you played, each note's pitch and rhythm score, spelled the way the chart spelled it (a written-C blues lists Eb, Gb and Bb, not D#, F# and A#) — and play the saved recording back, or the lick itself. *Lick Practice* lists your Side B and trick sessions with their average, progression, mode, keys passed and length; expand one for every lick's key chips, and tap a chip to see that key's note-by-note detail when its recording was kept.

If a history is empty, choose **Open Ear Training** or **Set up Lick Practice** to start. When you reopen a saved key, you see the recorded grade, percentage and note breakdown. Numeric timing offsets are available on the [Diagnostics page](/diagnostics).

Tricks and Side B sessions count toward your streak and the calendar, but the Progress page has no per-trick view — that lives on each trick's own page.

## Settings

Open **Settings** to see **The control room**. Changing **Highest** updates the written range beside your instrument.

If you sing, choose **Concert Pitch → Voice** and pick the range that feels most comfortable.
The starting ranges are **Soprano** (C4–C6), **Alto** (G3–E5), **Tenor** (C3–A4) and **Bass** (E2–E4).
Adjust **Highest** by semitone to suit your voice. Each range remembers its own adjustment.
Ear Training places calls near the middle of your chosen range and scores the octave you hear.
If you already use Voice, your current range stays in place until you choose a preset.

| Setting | What it does |
|---|---|
| **Instrument** | Soprano sax, tenor sax, alto sax, trumpet, or Concert Pitch — choosing Concert Pitch asks which C instrument you play (piano, guitar, bass, trombone, flute, vibes, violin, voice, or other). Affects transposition (sheet music in your key), playback timbre, the range phrases are pitched in, and the tuning advice. |
| **Highest** | Caps how high licks can transpose. Set this to your real high note so the app doesn't push phrases above your range. |
| **Master** | Listening level for music, clicks, count-ins and recorded playback. It does not change the balance saved in a recording. |
| **Melody** | The played example or tune head relative to the band. Saved on this device; changing it does not alter an existing recording. |
| **Theme** | Dark (default) or light. |
| **Key Center** / **Scale Type** | Override the daily tonality, or leave it alone. Focus or tap a locked key or scale to see what unlocks it. A **Reset to daily** link appears once you've overridden. |
| **Default tempo** | 60–200 BPM. Ear Training's tempo. Tune practice's Tempo knob and the tune desk start here only for a tune you haven't set a tempo for — each tune remembers its own. It's also the tempo the play buttons on your lick pages use. |
| **Swing** | 50% (straight) to 80% (heavy), in 1% steps; 62% out of the box. 67% is the usual triplet swing. Applies to the **Swing** backing style — you and the band both play it. Bossa Nova, Ballad and Straight set their own feel and ignore this. |
| **Metronome** + **Click** | The metronome switch controls the ongoing click. Click sets the level of both clicks and count-ins, including the drummer’s count-off, and remains available with the metronome off. |
| **Backing** + **Instrument** + **Backing Vol** | The rhythm section on or off, piano or organ for the comping voice, and how loud it sits under you. These live in **Rhythm & band** and apply to Ear Training, Lick Practice and Tune Practice. Switching backing off disables its voice and volume controls without moving them or discarding their settings. |
| **Speaker bleed reduction** | In **Rhythm & band**, turn on speaker bleed reduction, set Master to a comfortable level and select **Calibrate**. Allow microphone access and stay quiet during the six-second hiss. **Stop** ends the check early. Ear Training and Lick Practice use the original microphone until Listen verifies the saved calibration. Recalibrate if you move the microphone or speakers. |
| **Microphone level** | Select **Check level**, play a few of your loudest notes, then select **Stop**. If the red lamp stays on, step back or lower your input level and check again. Starting either sound check ends the other. |
| **Key center highlighting in tunes** | Choose **Chord stroke** or **Staff wash** for the lead sheet and **Top strip** or **Full bar** for live solos. Each choice is saved independently. |
| **Account** | Shown when you're signed in: who you're signed in as, a **Display Name** (shown on the licks and tunes you share; leave it blank to stay anonymous), a **Password** change (*Change* emails you a reset link), and **Delete Account**, which removes your cloud account and its data after a confirmation. |
| **Help & data** | Open the **User guide**, start or replay **Guided tours**, or reset your tour history. |
| **Practice history** | Under **Help & data**, select **Reset practice history** to see what will be removed before confirming. Saved Freestyle takes stay on the device. |

Session settings that belong to a *session* aren't here: session type, progression, backing style and practice mode are set on the Lick Practice page, and mode / strictness / head / key / tempo / backing style on the tune-practice setup screen.

Settings puts **Your instrument**, **Rhythm & band**, **Key center highlighting**, **Ear Training** and **Help & data** in one column. **Account** appears when you sign in.

Drag a dial up or down, or use arrow keys, Home/End, and PageUp/PageDown. Arrow keys select the next available selector pad; Home/End select the first/last. Locked options are skipped. Switching backing off disables its volume without forgetting your level. Click stays available because count-ins use it even when the ongoing metronome is off.

### Setting a comfortable listening balance

Use **Master** for overall listening comfort, then **Melody**, **Click** and **Backing Vol** to balance the parts. These levels apply across practice, tune playback and the listening lab. Muting Backing or the kit does not mute the drummer’s count-off; use Click for that.

All volume dials use the same logarithmic travel and show decibels. **0.0 dB** means unity gain; **−6.0 dB** is approximately half the signal amplitude, not a promise of half the perceived loudness. The bottom position is **Muted**. Defaults are Master **−1.9 dB**, Melody **0.0 dB**, Click **−6.0 dB** and Backing **−4.4 dB**. The middle of a dial is not half volume.

Master affects what you hear, including saved takes, but does not turn down the accompaniment recorded alongside your microphone. Melody, Click and Backing changes do affect the accompaniment captured in a new take. A saved take already contains its balance: on replay, use Master or the recording’s own volume control. Turning Melody or Backing now cannot separate those parts out of an existing recording.

The band now uses one reference level everywhere. Ear Training, Lick Practice and the lab may sound louder than before at the same stored setting; adjust Master for comfort. Instrument timbres and musical dynamics still differ, so equal dB settings do not make every source sound equally loud. See [Audio routing and reference levels](./architecture/audio-pipeline.md#audio-routing-and-reference-levels) for the signal paths.

## Comparing soprano and tenor mouthpieces

Open the experimental [Mouthpiece spectrum](/spectrum) page. Choose **Soprano** or **Tenor**. Type each mouthpiece name in its A, B or C slot. Each horn has its own set. Keep the reed, microphone, gain and distance the same. The prompts show written notes. The frequency shows concert pitch, about 392 Hz on soprano and 196 Hz on tenor for written A4. If the meter moves but the note is below the soprano range, check which horn is selected.

Under **Mic input**, choose the microphone or audio interface. If names are hidden, click **Show inputs** and allow microphone access. For a Shure plugged into an Apollo, look for **Universal Audio Thunderbolt**. Click **Check input** and play while you choose the **Channel** that moves the meter. The browser may expose fewer channels than the interface. A check ends after 30 seconds or when recording starts.

Spectrum remembers your horn, input and channel in this browser only. It leaves the system input and other practice pages alone. If the microphone disconnects while recording starts, reconnect it, check the input and try again. Use the same input and channel for all three takes. If you switch, the old takes stay available for playback and the ranking waits until the recorded inputs match.

Press **Record** once. Bring the horn to your mouth and follow the prompts for written **D4, A4, D5, G5 and C6**. These cover the low, middle and high registers without going to either extreme. Hold each note at a comfortable, steady volume for about two seconds, until the next prompt appears. You can play immediately. The quiet-input warning waits five seconds on each note. If you play a different note or octave, the prompt shows what it heard and waits for the target.

Each note has three marks for A, B and C. **Cancel** keeps completed notes. To continue, select a missing note and press **Record**, or choose **Resume** while looking at a completed note. **Retake** and **Clear** affect just the selected note. Select **Any note** for a separate single-note comparison.

**Import** takes the first steady note from the left channel of a short audio file (up to 30 seconds and 10 MB). In the guided set it must match the selected note and octave. If the signal reaches the red lamp, step back or reduce input gain and repeat with the same setup across all three.

The graph puts each spectrum’s highest peak at 0 dB. Tap a letter to highlight its line. The **centroid** is the amplitude-weighted centre of the spectrum from 100 Hz on soprano or 60 Hz on tenor up to 10 kHz, excluding bins 60 dB or more below the peak. A higher centre often sounds brighter. **Above 2.5 kHz** shows the percentage of energy in the upper part of that band. If pitches differ by more than half a semitone or levels by more than 6 dB, retake the outlier before comparing.

The **warmth score** runs from 0 to 100. A higher score suggests a warmer sound. The table puts the highest score first, with an equals sign for ties. The score is a listening aid. A pure sine wave can score 100, so aim for a sound you like.

- Up to 45 points come from the centroid relative to the played frequency. Each octave above the fundamental costs 15 points, down to zero.
- Up to 30 points come from keeping upper frequencies soft. The calculation uses 30 times one minus the square root of the energy fraction above 2.5 kHz.
- Up to 25 points come from the share of energy around the first three harmonics, measured between 0.5 and 3.5 times the fundamental.

The **five-note average** gives each note equal weight and includes only complete sets. Select a note to see its spectrum and compare the mouthpieces in that register. Use **Play** to listen at matched levels. Small differences can come from the player.

Names, measurements and spectrum curves save automatically in this browser for the current account or guest. Replay clips stay local too. Guest replay is limited to the recording tab. Clearing site data removes local results. Use **Save CSV** to keep a separate copy of the measurements for all captured guided notes, even in an unfinished set. In **Any note**, the CSV includes just that comparison.

### Practising long tones

Select your horn and mic channel, then choose **Live tone → Start listening**. Hold one comfortable note at a steady volume. The first steady tone sets a reference after about a second. The line marks the reference. The dot moves left toward 100 as the score gets warmer and right toward 0 as it gets brighter. The graph and score use a rolling half-second average. The mic peak meter still reacts immediately. Try changing your voicing gradually and watch for “warmer” or “brighter”. Listen for the sound you want, then choose **Set reference** to practise returning to it.

Take a breath and play the same note again to keep your reference. A different sustained note sets a new reference. If the input level changes by more than 6 dB, match your starting volume before judging the change. Keep the mic distance and gain fixed. **Stop listening** releases the mic. Live tone saves no audio, and switching back to **Compare** keeps your previous takes.

## Scales

The **Scales** page (from the dashboard's link row, or `/scales`) is a reading reference, not a practice room: twenty core scales grouped by family — major modes, pentatonic, blues, bebop, melodic minor, harmonic minor, symmetric — each with its degree formula (*1 2 b3 4 5 6 b7* for Dorian). There are no keys on it; the formula is the same in all twelve. The full catalog of 33, with the chords each one works over, is in [Scales & Lick Categories](./reference/scale-and-lick-catalog.md).

## Docs

**Docs** in the nav opens these pages inside the app, with a sidebar index you can search (*Search docs…*). An **Ask AI** button — in the sidebar, and floating in the corner — opens the **Mankunku Assistant**, a chat that answers questions about the app from this documentation, with the page you're reading in view. It starts you off with a few questions ("How does the scoring system work?", "What does 'tagged' mean?"); type your own in *Ask the assistant…*. It needs the server to have an AI key configured; without one the box reads *Assistant unavailable* and the pages still work as plain reading. Many pages also carry a small docs link in their corner that opens the matching page here.

## Adding your own licks

Two ways in.

- **The editor** (`/licks/editor`) — note by note, like writing on staff paper. Pick a duration, pick a pitch (sharp, flat, or natural), and the cursor moves on. It all works from the keyboard too: `1`–`5` whole to sixteenth, `T` triplet, `.` dotted, `A`–`G` a note, `0` a rest, `[` / `]` flat / sharp, `=` / `-` octave up / down, `+` a tied note. Fumbled a note four beats back? Click its notehead — or step to it with ←/→ — to select it, then fix it in place: nudge the pitch with ↑/↓ (Shift for an octave), flip its spelling with `\`, or press Backspace/Delete, all without retyping the rest. Delete follows MuseScore: a **note becomes a rest** of the same length, so everything after it stays on its beat; deleting a **rest** removes its time and pulls the later notes earlier; the last note you typed simply goes, so Backspace while entering still undoes your last keystroke. **Ctrl/⌘ ⌫** removes any note or rest *with* its time (the panel's *Remove time* button does the same). Rests are selectable the same way; pitch operations on a rest simply do nothing. A lick you re-open loads without its trailing silence, so you can keep typing where it ends. **Editing in place:** once you've clicked or arrowed onto a note, the keys act on *it* — `A`–`G` re-pitches it (the new note takes its length and lands in the nearest octave; the selection then moves to the next note, so a run of letters re-pitches a line and keeps its rhythm), `1`–`5`, `T` and `.` resize it (shorter leaves a rest; longer swallows what follows, as in MuseScore), `0` turns it into a rest, `+` ties it to the next note. Selecting a note also sets the duration picker to its length. `Esc` goes back to writing at the end. Getting around: `Alt`+↑/↓ moves a note by a step of the key (A to B♭ in F major), `Ctrl/⌘`+←/→ jumps to the previous or next bar's first note, `Home`/`End` to the first or last note. **Insert mode** (`I`, shown as an *Insert* badge): with a note selected, `A`–`G` and `0` go *in front* of it and push the rest of the phrase later instead of replacing — the duration keys then choose the new note's length. Press `I` again to leave it. **Ranges:** `Shift`+←/→ or `Shift`+click extends the selection to a passage; Delete turns the whole passage into rests, `Ctrl/⌘ ⌫` removes it with its time, ↑/↓ transpose it, `Ctrl/⌘ C` / `V` copy and paste it (pasting overwrites from the selected note, or appends with nothing selected; what won't fit is left out), and `R` repeats it straight after itself. The clipboard survives opening another lick, so a passage can be pasted from one lick into another. The line under the staff shows the selected note or range and its starting bar and beat. In **Setup**, choose the **Written key**, major or minor mode, and a length of one to four bars. If all four bars are full, select a note or rest and choose **Remove time** to make space.

  Type a **Lick name** above the score. After six pitched notes, **Suggested names** may offer a song title. Check the attribution before using it. You can always enter your own name. In **Details**, choose a category and use **Add to practice set** if you want to practise the lick. Choose **Save lick** to keep it in **My Licks**. If the phrase matches an existing lick, choose **Open existing lick** or **Add to practice set**. Both actions use the existing copy.
- **Record** (`/licks/record`) — Set the tempo from 40 to 240 BPM and choose **Start count-in**. After two bars of woodblock clicks, play on beat 1 when **Play now** appears. Headphones keep the click out of the recording. Watch the beat, bar and pitch while playing. Choose **Stop recording** when you finish. Recording also stops after eight bars or two seconds of silence.
  Under **Review your take**, compare the score with your recording when available. Swung eighths appear as straight eighths and triplets remain triplets. Use **Play back** to check the transcription. Enter a **Lick name** and choose **Save to Book**, or choose **Record again**. Takes of up to four bars also offer **Review in editor**.

Licks saved to your account appear in [Community Licks](/licks/community). Other players can find them and add them to their own libraries.

Either way, your lick joins your book alongside your other licks — ones you recorded, wrote, or adopted from the community — and behaves the same way: it can be tagged for Side B, transposed to any key, played back, and scored.

Selected notes and rests have a colored outline as well as a colored glyph. In either score editor, select a half rest and choose **Quarter Note** to leave two separately selectable quarter rests; select the second one to enter the next rhythm. To tie an existing half note into a quarter-note triplet, select the half note and click **Tie** (or press `+`). When the following note has the same pitch, this toggles the tie without changing either duration. The Tie button indicates whether the selected note is tied. High notes remain selectable even when they extend into the chord-entry area.

Select a half rest and click **Triplet** (or press `T`) to divide its two beats into three quarter-note triplet rests. The first stays selected, ready for note entry, and all three remain individually editable under a triplet bracket. A whole rest similarly becomes three half-note triplets; a quarter rest becomes three eighth-note triplets. In entry or Insert mode, Triplet still sets the next note's duration modifier.

### Minor licks in the editor

The Setup row has a **Major | Minor** toggle beside the key. Pick *D* and *Minor* and the staff draws one flat, typing **B** gives B♭ and typing **C** stays natural — no more entering a D-minor line "in F". The mode follows the category you choose (a ii-V-I minor lick turns minor on its own) until you set it yourself, and it's saved with the lick, so the detail page, the practice session and the progress page all read it as *D minor*. A lick you entered in the relative major before this existed: open it and tap **Read as D minor** — the key relabels and the notes stay exactly where they are (changing the key with *Move notes* on would transpose them a third).

### Editing a step-entered lick

Editor-written licks are editable after the fact. Open the lick from your book and an **Edit** button shows up (only for licks you authored in the editor — recorded-from-mic licks aren't editable in the staff editor). Editing reopens the lick in the same editor flow with all your notes pre-loaded. Change anything you want — durations, pitches, name, category, bar count — and hit Update. The same lick id is preserved (so your practice history sticks with it), and changing the category re-seeds the progression tags so the lick lines up with the new harmonic context.

## Tips that keep showing up

- **Start slow.** A clean Good at 80 BPM teaches your ear more than a stumbled Try Again at 140.
- **Listen, don't shadow.** Wait for the phrase to land before reaching for your horn — half of ear training is *receiving* the phrase, not playing it.
- **Use the metronome.** Rhythm is 40% of your score. The click is your friend.
- **Repeat the hard ones.** Try Again is a feature, not a punishment. A missed phrase comes round once more before the loop moves on — and a lick that keeps beating you on Side B is what Deep Practice is for.
- **All 12 keys.** Your book lets you transpose any lick to any key — work through the cycle of fifths, even on Side A.
- **Watch your tuning.** The score carries a small in-tune bonus, and a note more than a quarter-tone off is scored as the wrong note. Fix the room temperature, fix the embouchure, fix your reed; the score will rise on its own.
- **Put the vocabulary in a tune.** A lick you can play in 12 keys and can't find on a real form isn't finished. Chart or import a standard and run [Tune Practice](./tune-practice.md) over it — the app will show you exactly where your lines fit.
- To practice varying a pattern, choose Enclosures or Triad Pairs in [Tricks](./tricks.md).
- **Guided tours.** Choose **Practice tour** on Ear Training or Lick Practice. Open **Settings → Help & data → Guided tours** to start a tour you skipped or replay one you finished.
