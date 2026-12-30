# Jazz standards in preparation

Open **Admin → Jazz standards** at `/admin/standards`. This is a listening and comparison page for administrators. Playback uses the tenor preview, and stars live in the active account’s browser storage. The page creates no practice sessions, microphone recordings, catalog entries, progress, or cloud bookmarks.

The site loads [standard-prep.json](../src/lib/server/standard-prep.json) on the server after `requireAdmin`. The GitHub repository is public. Anyone can read the source data there, so keep private material out of this file. Keep the data under `src/lib/server` and out of static assets, the public docs tree and client imports. The original local listening report is a snapshot. The JSON is the source for subsequent edits.

## What the collection holds

Two lists are merged here, one entry per standard. The original collection named 174 standards with 113 phrases. Claude’s collection (2026-12-30) named 158 standards with 169 phrases read from the [Openbook](https://github.com/veltzer/openbook) lead sheets. 63 standards are on both lists, so the file names 269.

- `collection` on a standard or a phrase says which list supplied it: absent for the original, `claude`, or `both`.
- Eight phrases were the same in both lists (same intervals and rhythm, compared across transposition). Each is stored once under its original ID with `collection: "both"`, and `also` keeps the other list’s ID, source and any difference in the last note.
- Every other phrase is kept. `relate` in [standard-prep.ts](../src/lib/admin/standard-prep.ts) compares the versions of one standard: a version is **longer** or **shorter** when one contains the other, has the **same notes** with another rhythm, or is another excerpt. The page lists the versions by level and names the relation to the one on show.
- **Phrase form** is derived: Fragment (any `cut` other than Complete), Complete, or Extended (a complete phrase that contains a shorter version). `fuller` lists longer versions at the same level or above.
- Claude’s phrases are stored on a C tonic, with the held notes and rests of the source. `review` holds what needs an editor’s judgement: a tonic chosen by reading, a rewritten rhythm, a phrase entered from memory. `outside` lists scale degrees that no Ear Training scale on that tonic holds; `type` is then the nearest scale.
- None of Claude’s phrases has been checked by ear, and each feel was assigned from the reference already on file for the standard or, for a standard new to the file, from general knowledge of the tune.

The level is the first one that meets the difficulty score and the Ear Training note limit, with the phrase moved from its training tonic to C first. The lick catalog rates licks in C and the calculation counts notes outside C major as chromatic, so a phrase rated in the key of its score moved by up to 14 levels (57 of the 94 original phrases stored in another key).

## Listening to progressions

Choose **Progressions** to hear 55 proposed sequences. Select an individual stage or use **Play progression** to listen to Introduction, Development and Complete phrase in order. The ordinary play button auditions the selected stage. **Play list** uses one matching stage per visible title. **Export progressions** includes all three stages per title, while **Export all** in the standards view still contains only the original source versions. Stars and listening decisions refer to the source clip.

Each sequence uses a single version already marked complete. The [stage boundaries](../src/lib/server/standard-progressions.ts) count pitched attacks from the start of that version. The server preserves the written lead-in, internal rests, note lengths, tonic and feel. It marks both shorter drafts as end cuts. Their stopping points are proposals for listening, even where the cut falls on a rest or a held note. The last stage plays the entire stored phrase. No missing ending is inferred. The first stage must rate at level 30 or below and both steps must increase in level. If editing the source invalidates a sequence, the original is still available and the sequence is withheld for review.

For example, in **Embraceable You**, listen at levels 6, 22 and 53. Check whether the first call is recognisable in isolation and whether the middle stage ends naturally. For **Take the “A” Train**, use **Collection → Fragment to complete** to compare two separate source versions. That filter requires a higher-level complete destination with matching intervals and attack timing. It preserves the key of each version. **Longer version available** also includes incomplete and rhythmically different versions.

The server checks each shorter stage against the scales in unlock order on its source tonic. **Chromatic** means no supported scale contains the excerpt on that tonic. Its number estimates difficulty, without implying eligibility in the nearest scale. The scale column and export retain the nearest scale and outside degrees for review.

## Reviewing feel

**Check feel** starts with 99 assignments across 94 standards based on general knowledge. Open the Feel cell to inspect the source note. Compare auto swing and straight playback against a reference you trust. Mark **Keep feel** or **Revisit** for that source. **Collection → Revisit feel** brings back deferred decisions. Selecting **Unchecked** clears a decision. Decisions are private to the account in the current browser and appear in CSV exports. They never change the transcription, switch the default feel or approve a phrase for practice.

The melody follows the written metre. The optional ride uses the pickup offset, groups 6/4 as 3 + 3 and 5/4 as 3 + 2, and stays silent for straight playback. The Click fader controls the ride independently of Melody. The metronome stays off. These are audition settings. Check the pulse and placement by ear before accepting any interpretation.

## Adding another list

1. Check title, alternate name and composer against existing entries. Merge a matching tune by its stable `id`. Preserve its existing variants, sources, rank, and IDs. The optional rank follows [JazzStandards.com](https://www.jazzstandards.com/compositions/index.htm).
2. For a new title, add a unique stable slug, title and `clips` array. An empty array displays **Needs score**. Optional `year`, `composer`, `info`, `guide` and `ref` describe credits and a reference interpretation.
3. Append each distinct excerpt to `clips` with its own globally unique ID. Compare it with the standard’s existing excerpts across transposition first: store an identical one once and record the second source in `also`. Use a short label such as “Short call” or “Full phrase”. Keep the pickup, rests and sustained landing. Check both ends against the source, including any previous or following system. Record the judgement in `cut` and `boundary`. A catalog comparison belongs in `catalog` only when it matches an existing exercise.
4. Follow [DraftClip](../src/lib/admin/standard-prep.ts). Each note holds concert MIDI pitch (null for a rest), duration in ticks and display spelling. A quarter note is 24 ticks. The offset includes the printed lead-in. Store the written rhythm once and set `meter` when it differs from 4/4. Use 0.5 for straight playback and the appropriate offbeat ratio for a swing reading. Include the score page, source link, style note and supporting reference. Set `unverifiedFeel` for a provisional assignment. Local score paths are provenance only.
5. Choose a training tonic and scale that contain the excerpt. The server calculates the earliest eligible level from the difficulty score and Ear Training note limits. The page orders versions by level. A longer phrase can extend above level 30. **Multiple versions** compares the available readings without assuming they are contiguous.

## Verification

Run `npm run test:sandbox -- unit tests/unit/server/standard-prep.test.ts tests/unit/server/admin-guard.test.ts` and `npm run test:e2e -- tests/e2e/admin-standards.spec.ts`. The unit test pins the counts above, so a new list changes them on purpose. Verify every changed recording against its source before considering it for a separate repertoire change.
