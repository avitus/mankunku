import { afterEach, expect, it, vi } from 'vitest';
import { decodeRecordingBlob } from '$lib/audio/replay';

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('closes the temporary decoder even on codec failure (success %s)', async success => {
	const close = vi.fn();
	vi.stubGlobal('AudioContext', class {
		close = close;
		async decodeAudioData() {
			if (!success) throw new Error('Invalid audio');
			return {};
		}
	});
	const decoded = decodeRecordingBlob(new Blob());
	if (success) await expect(decoded).resolves.toEqual({});
	else await expect(decoded).rejects.toThrow('Invalid audio');
	expect(close).toHaveBeenCalledOnce();
});

it('leaves a borrowed audio context running', async () => {
	const context = { close: vi.fn(), decodeAudioData: vi.fn().mockResolvedValue({}) };
	await decodeRecordingBlob(new Blob(), context as unknown as AudioContext);
	expect(context.close).not.toHaveBeenCalled();
});
