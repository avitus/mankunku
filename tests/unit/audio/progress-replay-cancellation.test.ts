import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

/** Read the named route handler so tests exercise the code the UI invokes. */
function routeFunction(name: string) {
 const script = readFileSync('src/routes/progress/+page.svelte', 'utf8').split('<script lang="ts">')[1].split('</script>')[0];
 const ast = ts.createSourceFile('progress.ts', script, ts.ScriptTarget.Latest, true);
 const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!;
 return ts.transpileModule(fn.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
}

/** Execute the route's actual handler with controlled asynchronous dependencies. */
function handler() {
 const code = routeFunction('stopRecordingPlayback') + '\n' + routeFunction('toggleAudio');
 let release!: () => void;
 const stopping = new Promise<void>(resolve => { release = resolve; });
 const getRecording = vi.fn(async () => new Blob(['audio']));
 const play = vi.fn(async (_blob: Blob, _signal: AbortSignal) => {});
 const context = {
  playingLickSessionId: 'lick', playingSessionId: null as string | null, replayGeneration: 0,
  AbortController, recordingPlayback: undefined as AbortController | undefined, supabase: undefined, page: { data: {} },
  console: { error: vi.fn() },
  stopLickPlayback: () => stopping,
  require: () => ({ getRecording }),
  playRecordedTake: play
 };
 const { toggleAudio: toggle, stopRecordingPlayback: stop } = runInNewContext(
  `${code}\n({toggleAudio, stopRecordingPlayback})`, context
 ) as {toggleAudio(id: string): Promise<void>; stopRecordingPlayback(): void};
 return { context, toggle, stop, release, getRecording, play };
}

it('cancels a recording request when teardown occurs during lick shutdown', async () => {
 const h = handler();
 const pending = h.toggle('recording');
 h.stop(); // onDestroy cancels the pending request.
 h.release();
 await pending;
 expect(h.getRecording).not.toHaveBeenCalled();
 expect(h.play).not.toHaveBeenCalled();
 expect(h.context.console.error).not.toHaveBeenCalled();
});

it('only starts the newest request after overlapping lick shutdowns', async () => {
 const h = handler();
 const first = h.toggle('first');
 const second = h.toggle('second');
 h.release();
 await Promise.all([first, second]);
 expect(h.getRecording).toHaveBeenCalledTimes(1);
 expect(h.getRecording).toHaveBeenCalledWith('second', undefined, undefined);
 expect(h.play).toHaveBeenCalledOnce();
 expect(h.context.playingSessionId).toBeNull(); // Playback finished.
 expect(h.context.console.error).not.toHaveBeenCalled();
});

it('stops a pending recording load on a second click', async () => {
 const h = handler();
 h.release();
 let finish!: (blob: Blob) => void;
 h.getRecording.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
 const pending = h.toggle('first');
 await vi.waitFor(() => expect(h.getRecording).toHaveBeenCalledOnce());
 await h.toggle('first');
 finish(new Blob(['take']));
 await pending;
 expect(h.play).not.toHaveBeenCalled();
 expect(h.context.playingSessionId).toBeNull();
});

it('a late completion cannot clear the replacement take', async () => {
 const h = handler();
 h.release();
 const ends: (() => void)[] = [];
 h.play.mockImplementation(() => new Promise(resolve => ends.push(resolve)));
 const first = h.toggle('first');
 await vi.waitFor(() => expect(ends).toHaveLength(1));
 const second = h.toggle('second');
 await vi.waitFor(() => expect(ends).toHaveLength(2));
 expect(h.play.mock.calls[0][1].aborted).toBe(true);
 ends[0]();
 await first;
 expect(h.context.playingSessionId).toBe('second');
 h.stop();
 expect(h.play.mock.calls[1][1].aborted).toBe(true);
 ends[1]();
 await second;
 expect(h.context.playingSessionId).toBeNull();
});

it('restores the saved register for export and only uses playable shifts for replay', () => {
 const phrase = { notes: [{ pitch: 60 }, { pitch: 64 }, { pitch: null }] };
 const context = {
  findPhraseForSession: () => phrase,
  extractSoundingNotes: () => phrase.notes.slice(0, 2),
  instrument: { concertRangeLow: 53 }, getEffectiveHighestNote: () => 76
 };
 const resolve = runInNewContext(routeFunction('sessionReferencePhrase') + '\nsessionReferencePhrase', context);
 const take = (pitches: number[]) => ({ noteResults: pitches.map(pitch => ({ expected: { pitch } })) });
 expect(resolve(take([72, 76]), true).notes).toEqual([{ pitch: 72 }, { pitch: 76 }, { pitch: null }]);
 expect(resolve(take([48, 52]), true)).toBe(phrase);
 expect(resolve(take([84, 88]), true)).toBe(phrase);
 expect(resolve(take([48, 52])).notes).toEqual([{ pitch: 48 }, { pitch: 52 }, { pitch: null }]);
});
