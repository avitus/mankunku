import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicClock, MicStartupError, needsMicStabilization, stabilizeMicrophone } from '$lib/audio/mic-stabilization';

const mac = {
	platform: 'MacIntel', maxTouchPoints: 0,
	userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15'
};

describe('Mac Safari microphone startup', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('excludes iPad desktop mode, Firefox and Chrome', () => {
		expect(needsMicStabilization(mac)).toBe(true);
		expect(needsMicStabilization({ ...mac, maxTouchPoints: 5 })).toBe(false);
		for (const agent of ['Gecko/20100101 Firefox/146', 'AppleWebKit/537.36 Chrome/143 Safari/537.36']) {
			expect(needsMicStabilization({ ...mac, userAgent: 'Mozilla/5.0 (Macintosh) ' + agent })).toBe(false);
		}
	});

	it('replays both stalls in D, ignoring the steady period between them', () => {
		// Relative wall and context milliseconds from the Mac, through recovery.
		const trace = [
			[100,102], [201,200], [301,302], [402,348], [503,348], [603,348], [703,348], [807,348],
			[912,348], [1016,348], [1120,348], [1223,348], [1328,348], [1432,348], [1535,398],
			[1640,502], [1744,604], [1848,708], [1952,813], [2056,917], [2160,1022], [2264,1126],
			[2368,1228], [2472,1332], [2576,1437], [2680,1541], [2783,1646], [2888,1750], [2992,1852],
			[3096,1956], [3200,2061], [3303,2165], [3408,2252], [3512,2252], [3616,2252], [3720,2252],
			[3824,2252], [3928,2252], [4032,2252], [4136,2252], [4240,2252], [4343,2252], [4448,2252],
			[4552,2325], [4656,2426], [4759,2531], [4864,2635], [4968,2740], [5072,2844], [5175,2946],
			[5280,3051], [5384,3155], [5488,3260], [5592,3364]
		];
		const clock = new MicClock();
		expect(trace.find(([wall, audio]) => clock.ready(wall, audio, true))?.[0]).toBe(5488);
	});

	it('requires fresh observations after a hidden tab, suspension or drift', () => {
		const clock = new MicClock();
		expect(clock.ready(5000, 5000, true)).toBe(false);
		for (let ms = 5100; ms <= 5900; ms += 100) {
			expect(clock.ready(ms, ms, ms !== 5500)).toBe(false);
		}
		for (let ms = 6000; ms <= 8000; ms += 100) {
			expect(clock.ready(ms, ms * 0.95, true)).toBe(false);
		}
	});

	const track = { readyState: 'live' } as MediaStreamTrack;
	const context = {
		state: 'running' as const,
		/** Tick with the simulated wall clock but report seconds like Web Audio. */
		get currentTime(): number { return performance.now() / 1000; }
	};

	it('waits only on a new Mac Safari input', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('navigator', { ...mac, platform: 'Linux' });
		await expect(stabilizeMicrophone(context, track)).resolves.toBe(0);
		vi.stubGlobal('navigator', mac);
		const ready = stabilizeMicrophone(context, track);
		await vi.advanceTimersByTimeAsync(4200);
		await expect(ready).resolves.toBe(4200);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('clears its poll on Stop, disconnect or a frozen clock', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('navigator', mac);
		const controller = new AbortController();
		const pending = stabilizeMicrophone(context, track, controller.signal);
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
		const ended = stabilizeMicrophone(context, { readyState: 'ended' } as MediaStreamTrack);
		vi.advanceTimersByTime(100);
		await expect(ended).rejects.toThrow(MicStartupError);
		const frozen = stabilizeMicrophone({ ...context, currentTime: 1 }, track);
		vi.advanceTimersByTime(10000);
		await expect(frozen).rejects.toThrow(MicStartupError);
		expect(vi.getTimerCount()).toBe(0);
	});
});
