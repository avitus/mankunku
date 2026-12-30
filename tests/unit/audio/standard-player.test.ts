import { expect, it, vi } from 'vitest';
import { createStandardPlayer } from '$lib/admin/standard-player.svelte';
import type { Clip } from '$lib/admin/standard-prep';

const { gain, playPhrase } = vi.hoisted(() => ({
	gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
	playPhrase: vi.fn(async (_phrase: unknown, _options: unknown, _keep: boolean,
		callbacks: { onDemonstration: (start: number) => void }): Promise<void> => {
		callbacks.onDemonstration(3);
	})
}));

vi.mock('$lib/audio/audio-context', () => ({
	initAudio: async () => ({
		createBufferSource: () => ({ connect: (node: GainNode): GainNode => node, start: vi.fn(), stop: vi.fn() }),
		createGain: () => ({ gain, connect: vi.fn() })
	}),
	getClickGain: vi.fn(),
	setMasterVolume: vi.fn()
}));
vi.mock('$lib/state/settings.svelte', () => ({ settings: { metronomeVolume: 0.37, masterVolume: 0.8 } }));
vi.mock('$lib/audio/sample-loader', () => ({
	loadSampleLayer: () => async (_ctx: unknown, buffers: Record<string, unknown>): Promise<void> => {
		buffers.ride = {};
	}
}));
vi.mock('$lib/audio/playback', () => ({ playPhrase, isInstrumentLoaded: () => true, stopPlayback: vi.fn() }));

it('starts Ride at its written gain and keeps Click audible without scheduling a metronome', async (): Promise<void> => {
	const clip: Clip = {
		id: 'pulse', label: 'Pulse', root: 'C', type: 'Major', offset: 0, notes: [[60, 24, 'C']],
		ratio: 0.62, level: 1, form: 'Complete', family: 0, fuller: [], cut: 'Complete',
		source: '', score: '', style: '', styleNote: '', styleSource: '', boundary: '',
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 1 }
	};
	const player = createStandardPlayer();
	await player.play([clip], { tempo: 120, straight: false, ride: true });
	expect(player.state.error).toBe('');
	expect(playPhrase.mock.calls[0][1]).toMatchObject({ metronomeVolume: 0.37, metronomeEnabled: false });
	expect(gain.setValueAtTime.mock.calls).toEqual([[0.22, 3], [0.22, 3.42]]);
	expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 3.5);
});
