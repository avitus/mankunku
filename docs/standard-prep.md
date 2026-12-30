# Jazz standards in preparation

Open **Admin → Jazz standards** at `/admin/standards`. This is a listening and comparison page for administrators. Playback uses the tenor preview, and stars live in the active account’s browser storage. The page creates no practice sessions, microphone recordings, catalog entries, progress, or cloud bookmarks.

The site loads [standard-prep.json](../src/lib/server/standard-prep.json) on the server after `requireAdmin`. The GitHub repository is public. Anyone can read the source data there, so keep private material out of this file. Keep the data under `src/lib/server` and out of static assets, the public docs tree and client imports. The original local listening report is a snapshot. The JSON is the source for subsequent edits.

## Adding another list

1. Check title, alternate name and composer against existing entries. Merge a matching tune by its stable `id`. Preserve its existing variants, sources, rank, and IDs. The optional rank follows [JazzStandards.com](https://www.jazzstandards.com/compositions/index.htm).
2. For a new title, add a unique stable slug, title and `clips` array. An empty array displays **Needs score**. Optional `year`, `composer`, `info`, `guide` and `ref` describe credits and a reference interpretation.
3. Append each distinct excerpt to `clips` with its own globally unique ID. Use a short label such as “Short call” or “Full phrase”. Keep the pickup, rests and sustained landing. Check both ends against the source, including any previous or following system. Record the judgement in `cut` and `boundary`. A catalog comparison belongs in `catalog` only when it matches an existing exercise.
4. Follow [DraftClip](../src/lib/admin/standard-prep.ts). Each note holds concert MIDI pitch (null for a rest), duration in ticks and display spelling. A quarter note is 24 ticks. The offset includes the printed lead-in. Store the written rhythm once. Use 0.5 for straight playback and the appropriate offbeat ratio for a swing reading. Include the score page, source link, style note and supporting reference. Local score paths are provenance only.
5. Choose a training tonic and scale that contain the excerpt. The server calculates the earliest eligible level from the difficulty score and Ear Training note limits. The page orders versions by level. A longer phrase can extend above level 30. **Multiple versions** compares the available readings without assuming they are contiguous.

## Verification

Run `npm run test:sandbox -- unit tests/unit/server/standard-prep.test.ts tests/unit/server/admin-guard.test.ts` and `npm run test:e2e -- tests/e2e/admin-standards.spec.ts`. Verify every changed recording against its source before considering it for a separate repertoire change.
