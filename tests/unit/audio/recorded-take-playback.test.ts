import { afterEach, expect, it, vi } from 'vitest';
import { playRecordedTake } from '$lib/audio/media-playback';

const replay = vi.hoisted(() => ({ init: vi.fn(), bus: {} }));
vi.mock('$lib/audio/audio-context', () => ({
	initAudio: replay.init,
	getReplayGain: () => replay.bus
}));

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/**
 * Stub the replay context, the Audio element and object URLs, and return
 * them with a `play` that plays a blob of a given size.
 */
function setup() {
	const controller = new AbortController();
	const decoded = { duration: 4 };
	const bufferSource = {
		buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
		onended: null as (() => void) | null
	};
	const mediaSource = { connect: vi.fn(), disconnect: vi.fn() };
	const ctx = {
		resume: vi.fn(async () => {}),
		decodeAudioData: vi.fn().mockResolvedValue(decoded),
		createBufferSource: vi.fn(() => bufferSource),
		createMediaElementSource: vi.fn(() => mediaSource)
	};
	replay.init.mockResolvedValue(ctx);
	const element = {
		src: '', play: vi.fn(async () => {}), pause: vi.fn(), onerror: null, onended: null as (() => void) | null
	};
	const audio = vi.fn(function () { return element; });
	vi.stubGlobal('Audio', audio);
	const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recording');
	const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
	/** Play a recording of `size` bytes under the test's abort signal. */
	const play = (size = 4000) => playRecordedTake(new Blob([new Uint8Array(size)]), controller.signal);
	return { play, controller, ctx, decoded, bufferSource, mediaSource, element, audio, url, revoke };
}

it.each(['ended', 'stop'])('decodes a short take through the replay bus and disconnects on %s', async end => {
	const h = setup();
	const playing = h.play();
	await vi.waitFor(() => expect(h.bufferSource.start).toHaveBeenCalledOnce());
	expect(h.bufferSource.buffer).toBe(h.decoded);
	expect(h.bufferSource.connect).toHaveBeenCalledWith(replay.bus);
	expect(h.url).not.toHaveBeenCalled();
	expect(h.audio).not.toHaveBeenCalled();
	if (end === 'stop') h.controller.abort();
	else h.bufferSource.onended!();
	await playing;
	expect(h.bufferSource.stop).toHaveBeenCalledTimes(end === 'stop' ? 1 : 0);
	expect(h.bufferSource.disconnect).toHaveBeenCalledOnce();
	expect(h.bufferSource.onended).toBeNull();
});

it.each([true, false])('does not start either player after aborting a decode (success %s)', async success => {
	const h = setup();
	let finish!: () => void;
	h.ctx.decodeAudioData.mockImplementation(() => new Promise((resolve, reject) => {
		finish = () => success ? resolve(h.decoded) : reject(new Error('Unsupported'));
	}));
	const pending = h.play();
	await vi.waitFor(() => expect(h.ctx.decodeAudioData).toHaveBeenCalledOnce());
	h.controller.abort();
	finish();
	await pending;
	expect(h.ctx.createBufferSource).not.toHaveBeenCalled();
	expect(h.audio).not.toHaveBeenCalled();
});

it.each(['oversize', 'unsupported', 'failed'])('releases the routed media fallback for %s playback', async mode => {
	const h = setup();
	h.ctx.decodeAudioData.mockRejectedValue(new Error('Unsupported'));
	if (mode === 'failed') h.element.play.mockRejectedValue(new Error('Playback failed'));
	const pending = h.play(mode === 'oversize' ? 2 ** 21 : 1000);
	if (mode === 'failed') await expect(pending).rejects.toThrow('Playback failed');
	else {
		await vi.waitFor(() => expect(h.element.play).toHaveBeenCalledOnce());
		if (mode === 'oversize') h.controller.abort();
		else h.element.onended!();
		await pending;
	}
	expect(h.ctx.decodeAudioData).toHaveBeenCalledTimes(mode === 'oversize' ? 0 : 1);
	expect(h.mediaSource.connect).toHaveBeenCalledWith(replay.bus);
	expect(h.element.pause).toHaveBeenCalledOnce();
	expect(h.mediaSource.disconnect).toHaveBeenCalledOnce();
	expect(h.revoke).toHaveBeenCalledWith('blob:recording');
});
