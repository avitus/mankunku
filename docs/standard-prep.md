# Jazz standards in preparation

Open **Admin → Jazz standards** at `/admin/standards`. This is a listening and comparison page for administrators. Playback uses the tenor preview, and stars live in the active account’s browser storage. The page creates no practice sessions, microphone recordings, catalog entries, progress, or cloud bookmarks.

The site loads [standard-prep.json](../src/lib/server/standard-prep.json) on the server after `requireAdmin`. The GitHub repository is public. Anyone can read the source data there, so keep private material out of this file. Keep the data under `src/lib/server` and out of static assets, the public docs tree and client imports. The original local listening report is a snapshot. The JSON is the source for subsequent edits.

## Reviewing whole phrases

The two lists share 63 titles. The combined index retains 269 standards, including the ranked 100. It currently offers 207 versions across 189 titles. **Restored phrases** brings up the 71 titles with a new or repaired full version from project charts and early print editions. **Multiple versions** compares independent readings, with the longest complete statement first. The title and phrase each carry their own collection attribution. When both sources agree, `also` keeps the second credit.

- **Needs music** covers all 80 titles without a playable draft. Of those, 28 still need a score. **Needs complete phrase** narrows this to 52 titles where the supplied excerpts have cuts or uncertain boundaries. **Source notes** explains what to check. For example, both St. Thomas excerpts stop early and one also omits the beginning.
- The `pending` entries have source metadata only. The table and CSV keep these titles visible. They have no notes, scale, level, progression or play button. The Truncation filter includes each reported boundary issue. Blind listening skips these rows.
- A complete version can be a self-contained call, reply or longer statement. Check its lead-in, held notes, ties, rests and the start of the next statement. A system break, barline or target difficulty alone cannot establish a musical ending. Imported boundary descriptions are provisional until checked by ear.
- Choose the musical boundaries first. The server rates each version on a C tonic, then finds the first level that accommodates both difficulty and note count. **Over limit** keeps the entire phrase playable and its difficulty available in the CSV when no level can hold it. Tea for Two has 25 attacks against the current maximum of 24. It is excluded from numeric level filters.
- **Chromatic** means no supported scale on the given tonic contains every pitch. The page and export show the nearest scale and outside degrees. The difficulty estimate does not imply scale eligibility.

## Listening to progressions

**Progressions** opens on the complete version. **Play progression** plays the shorter call, an optional intermediate statement and the full line in order. **Play list** uses the selected stage per visible title. **Export progressions** includes every stage. Stars and feel decisions refer to the source version.

Each of the 25 sequences uses one source. The [stage boundaries](../src/lib/server/standard-progressions.ts) record an attack count and a musical reason for every shorter ending. Keep the original pickup, rests, note lengths, tonic, metre and feel. Recheck these decisions whenever the source changes. Each stage receives its own scale and level after selection. There is no level-30 requirement or forced increase between stages.

For example, **Embraceable You** offers the title call between rests and the full answer. **Memories of You** also allows an intermediate stop after two matching figures. **Call and longer phrase** compares separately stored versions that share intervals and attack timing. **Longer version available** also includes rhythmic variants.

## Reviewing feel

**Check feel** starts with 50 assignments based on general knowledge. Open the Feel cell to inspect the source note. Compare auto swing and straight playback against a reference you trust. Mark **Keep feel** or **Revisit** for that source. **Collection → Revisit feel** brings back deferred decisions. Selecting **Unchecked** clears a decision. Decisions are private to the account in the current browser and appear in CSV exports. They never change the transcription, switch the default feel or approve a phrase for practice.

The melody follows the written metre. The optional ride uses the pickup offset, groups 6/4 as 3 + 3 and 5/4 as 3 + 2, and stays silent for straight playback. The Click fader controls the ride independently of Melody. The metronome stays off. These are audition settings. Check the pulse and placement by ear before accepting any interpretation.

## Adding another list

1. Check title, alternate name and composer against existing entries. Merge a matching tune by its stable `id`. Preserve its existing variants, sources, rank, and IDs. The optional rank follows [JazzStandards.com](https://www.jazzstandards.com/compositions/index.htm).
2. For a new title, add a unique stable slug, title and `clips` array. An empty array displays **Needs score** unless you supply incomplete source references in `pending`. Optional `year`, `composer`, `info`, `guide` and `ref` describe credits and a reference interpretation.
3. Append each distinct complete statement to `clips` with its own globally unique ID. Compare it with the standard’s existing excerpts across transposition first: store an identical one once and record the second source in `also`. Use a short label such as “Short call” or “Full phrase”. Keep the pickup, rests and sustained landing. Check both ends against the source, including any previous or following system. Record the judgement in `cut` and `boundary`. A catalog comparison belongs in `catalog` only when it matches an existing exercise.
4. Follow [DraftClip](../src/lib/admin/standard-prep.ts). Each note holds concert MIDI pitch (null for a rest), duration in ticks and display spelling. A quarter note is 24 ticks. The offset includes the printed lead-in. Store the written rhythm once and set `meter` when it differs from 4/4. Use 0.5 for straight playback and the appropriate offbeat ratio for a swing reading. Include the score page, source link, style note and supporting reference. Set `unverifiedFeel` for a provisional assignment. Local score paths are provenance only.
5. Choose a training tonic and scale that contain the excerpt. The server calculates the earliest eligible level from the difficulty score and Ear Training note limits. The page displays the longest complete version first. Clear the pending references once the full statement is available. **Multiple versions** compares the available readings without assuming they are contiguous.

## Verification

Run `npm run test:sandbox -- unit tests/unit/server/standard-prep.test.ts tests/unit/server/admin-guard.test.ts` and `npm run test:e2e -- tests/e2e/admin-standards.spec.ts`. The unit test pins the counts above, so a new list changes them on purpose. Verify every changed phrase against its source before considering it for a separate repertoire change.
