# Soloist responsiveness

A reviewer should be able to mark a bar and answer three questions by ear. What did the saxophonist play? What did a particular band member do in response? Did that choice help the phrase? Choosing to keep time or leave a good opening empty can earn the strongest judgment.

All work on how drums, bass and piano respond to the soloist belongs to Musicality. Track each response in the Musicality development log and review it on `/musicality`, whether the solo comes from the synthetic guide, a saved take or a live microphone.

This companion specification extends the original Musicality requirements for [ensemble interaction](/musicality#S26), [soloist listening](/musicality#S27), [response logic](/musicality#S28) and [human evaluation](/musicality#S47). The first live target is a finite 4/4 Swing tune in Freestyle with headphones. Musicality owns the listening criteria, response vocabulary and review workflow. Tune Practice owns the player's recording controls and transport.

## Test repertoire and listening prompts

The existing listening desk is the primary desktop review surface. Highlight the bars to follow on the lead sheet and give each cue enough space to name the player and the musical action in full.

Rotate new Musicality listening trials through **Mankunku Blues**, **Rhythm Changes** and **Fly Me to the Moon** as the musical question permits. Keep both passes of a comparison on the same tune. Start each guide with a short listening instruction that names the solo cue, the responding player, the bar and the sound to follow. Keep pass identity hidden until the listener has heard both versions and chosen a preference.

## 0.45.1 · Does the drummer give the sax room?

Open the [Blues drum trial](/musicality#guide-blues-drum-space). Each pass is one 12-bar solo chorus of Mankunku Blues in F at 120 BPM. Both use the same recorded performance from the app’s tenor sax sampler, including its 62% swing and articulation. The written line and the moving bar highlight follow that performance.

**Listen for the snare in bar 5.** Follow the two bars of eighth notes in bars 2–3, then tap with the cymbal. In bar 5 the piano lays out. The sax holds a note for two beats. Listen in the gap for a snare on three and a stronger stroke on the swung “and” of four, or for the cymbal carrying through both places. Does leaving those snare accents out give the sax more room? Does the groove still carry? Listen to A and B in either order. Mark any moment, add a note, and choose A, B, Tie or Unsure. **Save verdict and reveal** identifies the responsive pass and shows the measured attack counts and the bar that changed. The verdict and labelled marks go into the existing local listening feedback archive in the detailed studio.

For this fixed recording, the player measures pitch and level during setup. As the audio clock advances, the solo observer receives only frames that have already sounded. A delayed browser callback can catch up from the recording. The decision still expires at the original bar deadline. Two adjacent active bars with at least six measured attacks each and confidence of at least 0.7 allow the drummer to omit optional snare or kick commentary at the first available bar. Bar 4 is already committed when bar 3 closes. The original arrangement supplies both passes’ bass, piano, cymbal time and arranged accents. The control withholds the cue. A late or ambiguous observation produces no change. Both passes use the same dry sax recording. Adjust the mixer before or during either pass to focus on a player. The next pass starts at the current balance. The saved verdict records when levels differed between or during the two listens. Live microphone and spill trials follow separately.

**Listening result.** The listener preferred the two snare taps in bar 5 and pointed out how long the run had been over. The sax switches to a half note followed by a half rest in bar 4 and repeats that rhythm in bar 5. The first snare tap on beat three of bar 5 comes six beats (three seconds) into sparse playing. This verdict tells us about the taps in that later space. Whether the drummer should thin its part during the run is still open.

## 0.46.0 · When does the snare answer the sax?

Open the [Rhythm Changes timing trial](/musicality#guide-rhythm-reply). Both 12-second passes play the opening six bars of the app’s Rhythm Changes in B-flat at 120 BPM, using the same recorded tenor solo and backing. The tenor was captured from the practice sax sampler with the written score, 62% swing and the usual articulation. The [tenor sample attribution](/samples/tenor-sax/ATTRIBUTION.md) applies to both recordings.

**Listen for the end of the run.** Follow the eighth notes in bar 2 into bar 3. The written phrase releases on beat two. A pair of snare taps falls on the swung “and” of two and beat four in either bar 3 or bar 4. The first tap is 0.62 or 4.62 beats after the written release. Which placement sounds like an answer to the last few sax notes? Both passes keep their sax, bass, piano, cymbals and other kit events matched. The mixer and bar marks work in both passes. Choose A, B, Tie or Unsure and save the verdict to reveal the timing.

The two placements are arranged for a controlled listening test. A live response would need to confirm a breath in time to play the intended strokes. The listener reported a slight preference for A and asked for more variability. A and B were randomized, and the pass identity was not reported in chat.

## 0.47.0 · Varied snare replies on Fly Me to the Moon

Open the [varied snare guide](/musicality#guide-fly-snare-variation). This guided take plays a written, sampled tenor solo over the first eight bars of Fly Me to the Moon at 120 BPM. Each of the four lines releases on beat two of an even-numbered bar.

**Follow the sax into the four breaths.** On the opening take, the drummer plays one tap in bar 2, a delayed double on four and the swung “and” of four in bar 4, leaves the snare silent in bar 6 and plays two spaced taps in bar 8. The single tap and spaced pair enter on the swung “and” of two. The delayed double waits two beats after the written release, finishing before the next sax entry. The ride carries the time through the gaps. The sax, bass and piano repeat the same parts while you compare orders.

**Replay** repeats the order you heard. **Play new variation** plays a different one of the 24 orders of these four gestures. The snare placements are arranged around the recorded phrase endings. Listening notes and take exports retain the variation number.

**Listening result.** The listener liked the varied snare replies in this guide. The next tune in the rotation is Mankunku Blues.

## Four-note exchange on Mankunku Blues

Open the [marked score](/musicality#guide-four-note-exchange) and press **Listen**. The score highlights bar 2 for the call, bar 3 for the piano, bar 4 for the repeat and bar 5 for the bass. Follow the fourth sax note into the piano’s answer, then listen for the bass to catch it when the sax repeats.

The trio opens with a bar of time at 104 BPM. The tenor calls in bars 2 and 4. Listen for four piano attacks in bar 3, with the line on top of a quieter chord, then four bass plucks in bar 5. The bassist uses beat four to approach the next downbeat. Both sax calls end on concert D. The piano keeps the first three attacks and lifts A-flat to A-natural, the third of F7. The bass takes A-flat down to F, the fifth of B-flat 7, before its beat-four approach to the next chord. **Compare exact echo** plays the same sax performance with both replies ending on D. **Hear varied endings** returns to the opening take. **Change the rhythm** moves the third attack from beat two to its swung offbeat. Each take has its own replay, download and reveal.

Under **Listening notes & take export**, use headphones and select **Record with microphone**. Play a short four-note phrase, breathe, then repeat it. The listener follows the pitches and attack spacing from the input signal. The rolling scheduler checks for a breath when it prepares the next bar. The handoff remembers a reply after measuring signal from the responding instrument on all four attacks. A continued line leaves the band keeping time. The microphone enters the take recorder alongside the band. The replay stays in this view until the next take or navigation. Download it to keep it.

The [19-second opening recording](/musicality/four-note-exchange/opening.mp3) comes from the desk’s stereo recorder. The tenor uses [MTG Solo Sax samples](/samples/tenor-sax/ATTRIBUTION.md).

## 0.48.0 · The drummer marks every section end, and sets it up as hard as the sax plays into it

On [/musicality](/musicality), choose **Rhythm Changes · The drummer sets up the sax** from the tune list and press **Listen**, or open the [marked score](/musicality#guide-soloist-setups) directly. The take is Rhythm Changes in B♭ at 168 BPM: the head, two choruses of recorded tenor solo and the head again, 128 bars in about three minutes. The chorus is shown as four eight-bar sections, A, A, B, A. The trio plays the heads alone.

**Follow the drummer into each new section.** The drummer marks the last bar of every eight, so each of the fifteen transitions in the form can be heard coming: bars 8, 16, 24 and so on to 120. The smallest mark is two soft snare taps on beat four and its "and". The score has a cue on every one of those bars.

| Bars | What is happening | The drummer |
| --- | --- | --- |
| 8, 16, 32 | head in | two soft taps |
| 24–25 | head in, into the last A | a three-stroke fill, a crash on bar 25 |
| 40–41 | first eight bars of the solo, still read from the form | a three-stroke fill, a crash on bar 41 |
| 47–49 | the sax drives hard into the bridge | a half-bar snare fill in the second half of bar 48, a crash on one of bar 49 |
| 55–57 | the sax fades through the bridge to a held low note | two soft taps at the end of bar 56, snare then bass drum, and no crash |
| 61–65 | the sax stops in the middle of bar 61 | two soft taps in bar 64 and no crash on bar 65 |
| 72 | the sax comes back at an even level | two soft taps |
| 79–81 | the sax drives into the bridge again | a half-bar fill in bar 80, a crash on bar 81 |
| 87–89 | the sax plays harder still into the last A | a half-bar fill in bar 88, a crash on bar 89 |
| 95–97 | the sax winds down to a held note | two soft taps in bar 96 and no crash on the head at bar 97 |
| 104, 120 | head out | two soft taps |
| 112 | head out, into the bridge | a ride stroke and a bass drum |

**Hear the released band** plays the same recording over the band as it is released, which hears nothing and reads only the form. Since 0.48.0 it marks every section end too, so the two bands play the heads alike. In the solo its mark does not change with the sax. Where the sax drives into bars 49 and 81 it plays the two soft taps and no crash, and it plays the same two taps into bars 57, 65 and 97 at their written strength, where the band that follows plays them softer. It plays a two-stroke snare figure in bar 60, under the sax's last quiet notes, where the band that follows stays out. Both bands set up bars 25, 41 and 113 the same way, and both set up bar 89 and crash on it: the released band with a three-stroke figure, the band that follows with the five-stroke fill. Before 0.48.0 the released band played nothing into bars 9, 17, 33, 49, 57, 65, 73, 81, 97, 105 and 121. **Hear the band that follows** returns to the first take.

**Listening result.** The listener heard the first version of this guide on 7 December 2026 and said it sounds good. In that version the drummer played nothing into bars 65 and 97 and marked the heads only where the form chose to. He asked for every transition in the form to be marked with some level of drum fill, so that it is easier to keep one's place. The marks described here were added in answer. He heard them on 10 December 2026 and, asked whether the marks at every section end sound right, said they do.

The drummer decides a set-up as the last bar of a section is committed, about 0.45 seconds before it sounds. By then it knows how hard the sax played the bar before, from the early reading, or the bar before that when the sax was resting. That reading is the same rank-relative intensity that moves the band's energy. In the middle of the player's range the drummer sets up a section as often as the form alone would. Towards the top the chance rises and the set-up is the half-bar fill, followed every time by a crash with the bass on the next downbeat. Towards the bottom the chance falls, the set-up is two soft strokes in the last beat, and there is no crash. After three beats or more of silence from a microphone the soloist earns no set-up. The first eight bars of a solo are played by the form, because the listener has not yet learned the player's range.

Whatever those rules decide, the last bar of every section that leads into another now ends with at least the two soft taps. They are added after everything else the drummer has decided for the bar, outside the budget for commentary, and only where the bar does not already hold a set-up. A seam into a section shorter than four bars is not marked, because that is how a chart writes a first or second ending. The tune's last bar is not marked. This is a Swing rule in 4/4 for now. The listener approved it on 10 December 2026 and it was released as 0.48.0, so every Swing take that has sections plays it: the listening desk, tune playback and tune practice. A lick or ear-training phrase has no sections and is unchanged. Straight, Bossa and Ballad are unchanged. The sizing by the soloist is in the same engine but acts only where the band hears a solo, which today is these two guides and the microphone lab.

The listening guide for the Blues below uses the same engine, so its chorus ends changed with this work. Bar 12 is the form's own fill in both bands, and bar 24 is the two soft taps in both. The released band plays a set-up in bar 36 and a shared accent on bar 37. The band that follows plays only the two soft taps in bar 36 under the whisper. At the top of the climb it plays the half-bar fill in bar 48 and crashes on the head at bar 49, where the released band plays the two soft taps and no crash. The listener has not said whether he heard the Blues guide with these changes.

To render the tenor recording again after a change to the written solo, run `npm run test:sandbox -- diagnostics musicality-blues-stem --project=chromium --grep "rhythm-solo-setups"` and copy the recovered WAV to `static/musicality/rhythm-solo-setups/tenor.wav`. The recording holds the two solo choruses. The player places it after the head.

## Unreleased · The piano answers the sax at the end of a phrase

On [/musicality](/musicality), select **Load latest guide** and press **Listen**, or open the [marked score](/musicality#guide-keys-answer) directly. The take is Fly Me to the Moon in C at 120 BPM: the head, two choruses of recorded tenor solo and the head again, 128 bars in a little over four minutes, written out four bars to a line. The trio plays the heads alone. Note names here are concert pitch.

**Follow the piano in the bar after each sax phrase ends.** The sax solos from bar 33 to bar 96 and leaves a breath after every phrase: its last note stops by beat three, and it stays out until beat four of the next bar. Five times the piano answers in that breath, with one or two short chords at the top of the bar and the sax's last note on top.

| Sax ends | Piano answers | What to hear |
| --- | --- | --- |
| bar 39, on A♭ (the G♯ of E7) | bar 40, beats one and two | A minor does not hold that note, so the piano puts the G below it on top |
| bar 53, on A | bar 54, beats one and two | A on top of both chords |
| bar 61, on D | bar 62, beat one and the "and" of two | D on top of both chords |
| bar 81, on a high E | bar 82, beat one | E on top, after the run |
| bar 88, on C | bar 89, beat one | C on top |

The other nine breaths (bars 35, 43, 49, 57, 66, 70, 74, 85 and 92) are left alone. The piano never answers two breaths in a row, and it does not answer in the last bar of a section, where the drummer has the fill.

**Then follow the piano under the run.** From bar 76 to bar 80 the sax plays eighth notes without a rest. From bar 77 the piano drops to one soft two-note chord on beat one of each bar. It stays that light in bar 81, where the run lands, and answers the high E in bar 82.

**Hear the 0.48.0 band** plays the same recording to the band of 0.48.0. That band hears the sax too and follows its level, but its piano does not answer: it carries on comping through bars 40, 54, 62, 82 and 89, and it stops playing from bar 77 to bar 81. The two takes are the same notes up to bar 39. After the first answer the piano's voice leading has its own history, so its chords differ in other bars as well. **Hear the piano answer** returns to the first take.

Questions for the listener: does the answer sound like a reply to the sax, or like an interruption? Is one answer in three the right amount? Is the answer too loud or too quiet beside the comping? Does the single soft chord hold the harmony under the run, or does the piano now sound too thin there?

Andy's verdict on 12 December: the answer sounds like a reply and not an interruption, and the number of answers seems correct. The levels are open until he has tested them while playing.

**Playing against it yourself.** The piano on this guide answers the recorded sax only. To have it answer your own horn, open the [advanced listening lab](/diagnostics/backing-mixer) with headphones on. Choose a progression (the 12-bar blues in F, or the 96-bar AABA), Swing or Straight and a tempo, leave **Piano answers the end of my phrases** ticked, and press **Adapt during one pass** or **Adapt across loops**. The piano does not answer in **Listen to one pass**, where the band plays a fixed plan.

- **When it can answer.** The band decides each bar a little under half a second before it sounds, and the listener waits for a quarter of a second of silence. The lab prints the latest beat a phrase can stop on at the chosen tempo: about beat three at 120 BPM, the "and" of three at 100, the "and" of two at 160. A phrase that ends later is heard too late for the next bar and gets no answer.
- **What the lab shows.** While a take runs, one line reads the microphone as quiet, sounding, or faint sound that is neither. A phrase end counts only once the line reads quiet, so if it never does between your phrases, lower the input level. The same line counts the phrase ends heard in time and how many the piano answered, and names the last one: its bar, its beat, the note it heard in your written pitch, and whether it was answered or left alone. About one in three is answered.
- **Answer level.** The answer is struck harder than the piano's other chords by this much, in MIDI velocity. **+8** is the level on the guide; **+0** strikes it like any other chord and **+16** is the firmest. It applies to the next take. The piano's level as a whole is the **Piano / Organ** fader further down the page.

The lab's microphone has not been tried with a real horn. The checks used a generated tone that stops early in every bar. There is no level control yet for the single soft chord under a busy line.

Known limits of this take. The band hears bar 68 as busier than it is (seven attacks for four written notes), so bar 69 gets the one soft chord as well. The sampled sax rings for about a third of a second after a held note, so the written phrases end on a one-beat note; a phrase that ends on a long note, or after beat three, is heard too late to answer at this tempo.

To render the tenor recording again after a change to the written solo, run `npm run test:sandbox -- diagnostics musicality-blues-stem --project=chromium --grep "fly-keys-answer"` and copy the recovered WAV to `static/musicality/fly-keys-answer/tenor.wav`.

## Unreleased · The section fill grows with the change it leads into

Open the [marked score](/musicality#guide-marks-swing) and press **Listen**, or select **Load section fills guide** under **Detailed listening tools**. There is no soloist on these takes. Each is a whole tune played by the trio, written out four bars to a line, and the only thing to follow is the drummer's short fill in the last bar of each section.

**Swing: Rhythm Changes, 160 BPM.** Listen to the snare at the end of bars 8 and 40: two soft taps on beat four, into a repeat of the A section. At the end of bars 48, 56 and 80 there are three taps, starting on the "and" of three, into and out of the bridge. At the end of bars 32 and 64 there are four taps across beats three and four, into the next chorus. Bars 16, 24, 72 and 88 already hold a bigger fill, so nothing is added there. **Hear the released band** plays the same take with the two-tap fill at every one of those bars.

The panel has a button for each of the other styles. The released band plays no fill at these bars in any of them.

- **Bossa: All the Things You Are, 160 BPM.** The rim clicks stop and the snare plays the fill: three taps at the end of bars 8, 16, 24, 44, 52, 60, 80, 88 and 96, four at the end of bars 36 and 72.
- **Ballad: Mankunku Blues, 92 BPM.** The fill is a soft snare triplet on beat four: three taps at the end of bar 4, out of the introduction, and four at the end of bars 16, 28 and 40, into each new chorus.
- **Straight: Fly Me to the Moon, 144 BPM.** Two even taps at the end of bars 16, 48 and 80, from the first half of the tune into the second. Bars 32 and 64 already hold a bigger fill.

Questions for the listener: can you tell a repeat from a change of section from a new chorus without counting? Is any fill too loud for the style, or too busy? Does the Bossa fill break the groove when the rim clicks stop?

## Unreleased · The band follows the sax through a whole tune

On [/musicality](/musicality), choose **Mankunku Blues · The band follows the sax** from the tune list and press **Listen**, or open the [marked score](/musicality#guide-soloist-follow) directly. The take is Mankunku Blues in F at 132 BPM: the head, three choruses of recorded tenor solo and the head again, 60 bars in about 110 seconds. The trio plays the heads alone.

**Follow the piano and bass under the solo.** The sax opens with a firm chorus from bar 13. At bar 25 it drops to a whisper, and in bar 26 the piano and bass come down with it. They stay down through bar 36. At bar 37 the sax starts to climb to the top of the horn. The band rises a step a bar, and by bar 39 the piano and bass have lifted again. They stay up into the head at bar 49. The score highlights bar 25 and bars 37–38 for the sax and bars 26–36 and 39–48 for the band.

**Hear the released band** plays the same recording over the band as it is released, which hears nothing. That band reads only the form. It stays at its loudest through bars 27–38 and winds down from bar 40, so it does the opposite of the sax in both places. **Hear the band that follows** returns to the first take. Use **Listening notes & take export** under the score to mark bars and save a verdict.

The band's listener reads the recording as the audio clock passes it, and is handed only the bars of the solo. It spends the first eight bars of the solo learning the player's range, then ranks each bar's level, register and note density against the player's own recent bars. The band commits each bar about 0.45 seconds before it sounds. At that moment the listener hands it an early reading of the bar still sounding, about three quarters of it at this tempo, and the band answers in the very next bar. That is why it is down in bar 26. An early reading is given only for a soloist heard playing, once half the bar and half a beat of pitched sound have been heard. For a rest, or a bar whose only note comes at its end (bar 27 here), the band waits for the reading taken at the bar line, which reaches it one bar later. Over this solo the early reading of a bar differs from its finished reading by about 0.04 on average and 0.12 at most. The climb is no sooner than before, because the band may rise only 0.08 a bar: it plays 0.62 in bar 37, 0.70 in bar 38 and 0.78 in bar 39. The reading moves the bar's energy and how hard all three players strike, between 0.72 and 1.25 times their written strength. No bar of the solo has more than four attacks, which keeps the dense-line rule out of the take. At the head the band returns to the form's own level in one bar.

The solo is written against the form on purpose. An earlier draft that began softly, climbed in the middle chorus and whispered in the last followed the shape the form already gives the band, and the two bands differed by 0.03 of energy under the climb.

The recording is analysed at four times its level. At its recorded level the listener hears the whisper as an uncertain signal, because its frames fall below the 0.01 activity floor. A live microphone will need its own level calibration before quiet playing can lead the band.

**Listening result.** The listener heard the guide on 6 December 2026, compared it with the released band and called the contrast very stark and this version dramatically better. The two-bar delay sounded like a sluggish reaction, particularly at bar 27 where the band comes down. It was less noticeable under the climb at bar 39. He heard the rhythm section calm down at about bar 47 and found it appropriate. By the measured energy the band eases from 0.72 to 0.68 at bar 47 and drops to the form's 0.52 at bar 49. The reaction has since been shortened from two bars to one, so the band now comes down in bar 26 and not bar 27. Asked the same day whether the fall at bar 26 sounds right, the listener said it does.

To render the tenor recording again after a change to the written solo, run `npm run test:sandbox -- diagnostics musicality-blues-stem --project=chromium --grep "blues-solo-arc"` and copy the recovered WAV to `static/musicality/blues-solo-arc/tenor.wav`. The recording holds the three solo choruses. The player places it after the head.

## Play the written solo on Musicality

On the normal [Musicality desk](/musicality#soloist-example), choose **Synthetic sax solo** from the tune list. The direct link loads the guide. The score shows a 12-bar opening, a 12-bar sax solo and a 12-bar return. Press **Listen**. The sax enters in performed bar 13 and finishes before bar 25. Follow the concert A from solo bar 5 into bar 6 as the chord changes beneath it. Bars 7–8 of the solo are rests. The moving highlight, band cards, faders and detailed bar review use the normal performance clock. The guide uses the practice melody player and the selected tenor, alto or soprano sax samples. Other instrument settings use tenor for this sax part. In Swing, the melody follows the player’s swing setting. Straight and bossa use even eighths. Key and tempo changes in the detailed studio apply to the line and its notation.

This guide plays the current rhythm section alongside the written sax line. To assess a causal change from the solo, use the matched recordings below.

## Hear the first exchange

Open the [synthetic solo example on Musicality](/musicality#soloist-comparison). The same 12-bar sax performance plays over three passes of Dm7–G7–Cmaj7–A7♭9 at 120 BPM. Switch **Band input** to audition the same position in each recorded mix, use **Review bar** to seek, and mark a moment with a listening note. In the isolated version, select **Go to sax cue** or **Go to band decision** to move between linked bars. Export the notes and the example evidence before leaving. This is a labelled exploratory listen. Matched blind soloist review is planned.

| Listen here | What to compare |
| --- | --- |
| Bars 2–5, from 0:02 | The sax plays eight attacks in each of bars 2 and 3. With isolated sax cues, bars 4 and 5 contain zero drum commentary strokes. With cues withheld they contain three and one. Both versions retain seven and thirteen timekeeping strokes. Piano plays one attack then lays out in the isolated-cue version. Does the run sound clearer while the pulse carries on? |
| Bars 5–6, from 0:08 | A concert A is held across Dm7 and G7. The isolated listener counts one attack and then zero. Its harmonic function changes from fifth to ninth. That interpretation comes from the fixture score and chart. A piano response to the ninth is still a target. |
| Bars 7–10, from 0:12 | Hear two bars of air, then a pair of offbeats in each of the next two bars. With the backing filter enabled, bar 7 is ambiguous and bar 8 is a confirmed rest. Listen for whether the band leaves an opening for the sax to return. |

The third mix supplies the actual committed accompaniment schedule to the listener with the same dry sax signal. The filter marks both busy bars as unknown because their sound overlaps scheduled backing. This illustrates why an impressive result on isolated input still needs a trial with acoustic spill. The deterministic score is the answer key. The band derives its solo cues from the observed audio.

## Nine starting responses

Each row defines a musical opportunity, an audible result and a reason to pass. A single foreground reply gets priority over competing piano, drum or bass commentary. The rhythm section can also decline all three.

| Player | Solo cue | Audible response | When to pass |
| --- | --- | --- | --- |
| Drums · Make room | A busy line persists | Thin optional snare and kick commentary while the ride and pedal hi-hat carry time. | A brief flurry, ambiguous input or a written ensemble figure. |
| Drums · Catch an accent | The same distinctive offbeat occurs twice | Catch one later recurrence with a light snare or kick. | Uncertain subdivision, another player's reply or a beat already committed. |
| Drums · Punctuate an ending | A line resolves into a confirmed breath | Play a one- or two-stroke pickup, then return to time. | A sustained note, a sax re-entry or an arranged fill. |
| Bass · Simplify the walk | A dense line continues | Keep the quarter-note pulse and harmonic arrivals. Replace an optional skip or chromatic turn with a simpler path. | The existing line is already simple. |
| Bass · Move in contrary motion | Several clear sax notes establish a rising or falling contour | Take one short path in the opposite direction and land on the charted bass target. | The path crosses the horn, forces a leap or obscures the change. |
| Bass · Set up a change | A stable sax pitch holds into a charted change | Place an approach into the next root or written slash bass while the sax sustains. | The held pitch is doubtful or the form reserves the approach. |
| Piano · Clear the register | The solo occupies the current comping range | Move or thin the next voicing, or lay out for one attack. | A move would crowd the bass or break the guide-tone line. |
| Piano · Answer a rhythmic cell | A short, identifiable figure is followed by space | Answer its rhythm once on a chord that fits the chart. | The sax re-enters, the motif is uncertain or another player owns the reply. |
| Piano · Voice around a held color | A stable pitch becomes a third, seventh or extension against the current change | Choose a compatible voicing that lets the horn carry the color. | Pitch, harmony or spelling is ambiguous, or the voicing introduces a clash. |

## Evidence for a reviewable exchange

1. **Locate the sound.** Record tune and take identity, source (synthetic, recorded sax or live mic), concert key, tempo, style, form pass, bar, beat and audio-clock offset. Anchor mic and band tracks to a common clock. Keep written sax transposition for display.
2. **Describe what was heard.** Preserve the source interval, when its evidence became available, observed pitches and contour, attacks relative to the beat, density, register and rests. For a held note, show its concert pitch against each chart chord with the confidence of the pitch estimate. A new harmony can change the note's function without a new attack. Surface gaps, bleed and low confidence as unknown. A confirmed rest requires adequate coverage.
3. **Trace the decision.** Record the cue, when the band received it, the first mutable beat or bar, the intended response, its owner and any reason for withholding it. Respect the scheduling horizon, a returning sax, protected pulse and charted arrivals. Late evidence can affect only a later, still-relevant opportunity.
4. **Show the result.** Link the source bar to the destination bar and the actual bass notes, piano voicings or drum strokes. Preserve planned, committed, dispatched and captured-audio evidence separately where available. For a reduction, compare against a matched cues-withheld take. An ordinary comp or an empty beat alone cannot establish that the solo caused it.
5. **Keep the listener’s judgment.** Attach marks and notes to the take, instrument, source and response positions, input provenance and Musicality revision. Preserve partial takes and monitor adjustments. An absent historical trace must remain unavailable on replay.

## The Musicality desk

The full review belongs on the same chart, transport and musician cards used for band-to-band listening. During playback, follow the sounding bar and offer **Mark moment**. During review, select a reached bar or saved mark and show the sax cue beside Bass, Piano and Drums. Jump in either direction between cue and response. Replay a little lead-in and the release in context. Offer sax alone, band alone and the mix. For diagnostic renders with instrument stems, allow the reviewer to isolate the responding player. A recorded stereo band track can only be auditioned as a band.

In a blind soloist comparison, both takes use the identical sax audio at the same offset, with the same chart, seed, generator version, tempo, swing, instrument sounds and gains. Supply solo observations to one take and withhold them from the other. Hide cue labels, receipts and version identity until both complete listens and ratings are locked. Ask whether the response was timely, made room, kept the groove and served the change. Allow either version, a tie or uncertainty. After reveal, show the source and response bars next to the marks so a listener can explain a preference.

Recording is opt-in. Keep personal takes, stems, marks and their evidence in the active local account scope. Let the player replay, export or delete a take. Capture and diagnostic export must make audio inclusion explicit. Published examples use synthetic material. A reviewer can use the desk with the mic off.

## Delivery and acceptance

| Milestone | Available evidence on this branch | Acceptance for the next increment |
| --- | --- | --- |
| Capture and replay | 4/4 Freestyle can record and replay aligned solo and stereo band tracks locally. The synthetic example supports bar review and exportable marks. | Open a saved Freestyle take from Musicality, preserve account and clock alignment, and revisit the same cue after reopening the take. |
| Detect the solo | The lab distinguishes active, resting and unknown windows. The fixture exercises fast attacks, a held pitch, a rest and repeated offbeats. | Run the same solo with varying backing spill, backing alone and silence. Measure missed cues, false admissions and timing. Compare a real sax take at the same musical landmarks. |
| Respond during the tune | The lab can restrain later accompaniment with admitted density and open selective replies after rest. The released tune arrangement is prepared ahead of playback. | Connect causal input to the Freestyle scheduler. Exercise the nine responses individually against matched controls, including abstention, late cues and an already-committed beat. Confirm pulse, chord arrivals and endings by listening. |
| Review and decide | The ordinary studio already has musician cards, bar marks and a local verdict archive. The synthetic example has labelled mixes and session-only marks. | Add the solo lane, source-to-result links, saved feedback and matched same-solo blind comparison to the studio. Retain the fixture, engine revision, exports and an actual human verdict for each accepted response. |

Track subsequent dated results and remaining gaps in the [Musicality development log](/docs/contributing/musicality-progress). To reproduce the listener evidence, run `npm run test:sandbox -- unit tests/unit/audio/solo-listener.test.ts` at the example revision, then use the [advanced listening lab](/diagnostics/backing-mixer) to render its event files.

### Isolate the two sides of a response · S47

On the listening desk, choose **Full mix**, **Band only** or **Sax only** before or during any of the three full-tune soloist-following guides. The position and the band's input stay the same. Both heads feature the trio. During the solos, Sax only makes breaths silent. Band only lets you judge whether the accompaniment makes sense on its own.

- [Mankunku Blues](/musicality#guide-soloist-follow) · Hear the sax fall in bar 25. Switch to Band only for the piano and bass settling in bar 26, their lift from bar 39 and the drums in bar 48.
- [Rhythm Changes](/musicality#guide-soloist-setups) · Compare the drum setup in bars 48–49 with the quieter end of bar 56.
- [Fly Me to the Moon](/musicality#guide-keys-answer) · Switch to Band only in bar 75. Follow the piano under the busy line in bars 77–81. Restore Full mix for the handoff in bars 81–82.
