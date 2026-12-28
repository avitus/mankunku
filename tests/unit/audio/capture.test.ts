import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ────────────────────────────────────────────────────

/** Start with browser defaults so the capture's analyser configuration is observable. */
function createMockAnalyser() {
	return { fftSize: 2048, smoothingTimeConstant: 0.8 };
}

function createMockAudioContext(analyserFactory: () => ReturnType<typeof createMockAnalyser>) {
	return {
		createMediaStreamSource: vi.fn(() => ({
			connect: vi.fn(),
			disconnect: vi.fn()
		})),
		createAnalyser: vi.fn(() => analyserFactory()),
		sampleRate: 48000,
		currentTime: 0
	};
}

function createMockStream() {
	const track = { stop: vi.fn(), kind: 'audio' };
	return {
		getTracks: vi.fn(() => [track]),
		_track: track
	};
}

// We need to re-import after mocks are set up, and reset module state between tests
let captureModule: typeof import('$lib/audio/capture');
let mockAnalyserInstance: ReturnType<typeof createMockAnalyser>;
let mockAudioCtx: ReturnType<typeof createMockAudioContext>;

// Mock initAudio before importing capture
vi.mock('$lib/audio/audio-context', () => ({
	initAudio: vi.fn(async () => mockAudioCtx)
}));

beforeEach(async () => {
	vi.resetModules();

	// Re-create mock analyser each test
	mockAnalyserInstance = createMockAnalyser();
	mockAudioCtx = createMockAudioContext(() => mockAnalyserInstance);

	const mockStream = createMockStream();
	vi.stubGlobal('navigator', {
		mediaDevices: {
			getUserMedia: vi.fn(async () => mockStream)
		},
		permissions: {
			query: vi.fn()
		}
	});

	captureModule = await import('$lib/audio/capture');
});

// ─── Tests ────────────────────────────────────────────────────

it('asks for microphone permission and releases the stream without starting playback', async () => {
	const { initAudio } = await import('$lib/audio/audio-context');
	const stream = createMockStream();
	vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce(stream as unknown as MediaStream);
	vi.mocked(initAudio).mockClear();
	await captureModule.requestMicPermission();
	expect(initAudio).not.toHaveBeenCalled();
	expect(stream._track.stop).toHaveBeenCalledOnce();
});

describe('checkMicPermission', () => {
	it('returns "unavailable" when getUserMedia is missing', async () => {
		vi.stubGlobal('navigator', { mediaDevices: undefined });
		vi.resetModules();
		const mod = await import('$lib/audio/capture');
		expect(await mod.checkMicPermission()).toBe('unavailable');
	});

	it('returns "granted" when permissions query says granted', async () => {
		navigator.permissions.query = vi.fn(async () => ({ state: 'granted' }) as PermissionStatus);
		expect(await captureModule.checkMicPermission()).toBe('granted');
	});

	it('returns "prompt" when permissions query says denied (conservative)', async () => {
		navigator.permissions.query = vi.fn(async () => ({ state: 'denied' }) as PermissionStatus);
		expect(await captureModule.checkMicPermission()).toBe('prompt');
	});

	it('returns "prompt" when permissions query says prompt', async () => {
		navigator.permissions.query = vi.fn(async () => ({ state: 'prompt' }) as PermissionStatus);
		expect(await captureModule.checkMicPermission()).toBe('prompt');
	});

	it('returns "prompt" when permissions.query throws', async () => {
		navigator.permissions.query = vi.fn(async () => { throw new Error('Not supported'); });
		expect(await captureModule.checkMicPermission()).toBe('prompt');
	});
});

describe('openMicrophone', () => {
	it.each([
		['iPhone Safari', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)', 'iPhone', 5, true],
		['iPhone Firefox', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) FxiOS/161.0', '', 0, true],
		['iPad', 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X)', 'iPad', 5, true],
		['iPad desktop mode', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 5, true],
		['desktop Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 0, false],
		['Windows touchscreen', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32', 10, false],
		['Android', 'Mozilla/5.0 (Linux; Android 15)', 'Linux armv8l', 5, false],
		['unknown device', '', '', 0, false]
	] as const)('requests the microphone defaults for %s', async (_, userAgent, platform, maxTouchPoints, echoCancellation) => {
		Object.assign(navigator, { userAgent, platform, maxTouchPoints });
		await captureModule.openMicrophone();

		expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
			audio: {
				echoCancellation,
				noiseSuppression: false,
				autoGainControl: false
			}
		});
	});

	it('creates AnalyserNode with fftSize 4096', async () => {
		const capture = await captureModule.openMicrophone();

		expect(mockAudioCtx.createAnalyser).toHaveBeenCalled();
		expect(capture.analyser.fftSize).toBe(4096);
		expect(capture.analyser.smoothingTimeConstant).toBe(0);
	});

	it('connects source to analyser', async () => {
		const result = await captureModule.openMicrophone();
		expect(result.source.connect).toHaveBeenCalled();
	});

	it('caches nothing when getUserMedia rejects, so a retry prompts again', async () => {
		const gum = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
		gum.mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'));
		await expect(captureModule.openMicrophone()).rejects.toThrow(/Permission denied/);

		const capture = await captureModule.openMicrophone();
		expect(capture).not.toBeNull();
		expect(gum).toHaveBeenCalledTimes(2);
	});

	it('re-acquires the microphone after closeMicrophone', async () => {
		const first = await captureModule.openMicrophone();
		captureModule.closeMicrophone(first);
		const second = await captureModule.openMicrophone();
		expect(second).not.toBe(first);
		expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
	});
});

describe('caller-owned microphones', () => {
	it('stops a timed-out Safari track before attachment even if the speed monitor is unavailable', async () => {
		Object.assign(navigator, {
			platform: 'MacIntel', maxTouchPoints: 0,
			userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15'
		});
		const stream = createMockStream();
		Object.assign(stream._track, { readyState: 'live' });
		Object.assign(stream, { getAudioTracks: stream.getTracks });
		vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce(stream as unknown as MediaStream);
		Object.assign(mockAudioCtx, { state: 'running' }); // currentTime remains frozen.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.useFakeTimers();
		try {
			const opening = captureModule.openMicrophone(undefined, true);
			const failed = expect(opening).rejects.toThrow(/timing didn’t settle/);
			await vi.advanceTimersByTimeAsync(10000);
			await failed;
			expect(warn).toHaveBeenCalledWith('Microphone speed check unavailable', expect.anything());
			expect(stream._track.stop).toHaveBeenCalledOnce();
			expect(mockAudioCtx.createMediaStreamSource).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
			warn.mockRestore();
		}
	});

	it('stops the late permission grant after its owner cancels', async () => {
		const controller = new AbortController();
		const pending = Promise.withResolvers<MediaStream>();
		const gum = vi.mocked(navigator.mediaDevices.getUserMedia);
		gum.mockReturnValueOnce(pending.promise);
		const opening = captureModule.openMicrophone(controller.signal);
		await vi.waitFor(() => expect(gum).toHaveBeenCalledOnce());
		controller.abort();
		const stream = createMockStream();
		pending.resolve(stream as unknown as MediaStream);
		await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
		expect(stream._track.stop).toHaveBeenCalledOnce();
		expect(mockAudioCtx.createMediaStreamSource).not.toHaveBeenCalled();
	});

	it.each([true, false])('releases each independent graph when the newer request resolves first: %s', async newerFirst => {
		const room = await import('$lib/audio/room-scoring-state.svelte');
		const pending = [Promise.withResolvers<MediaStream>(), Promise.withResolvers<MediaStream>()];
		const gum = vi.mocked(navigator.mediaDevices.getUserMedia);
		for (const request of pending) gum.mockReturnValueOnce(request.promise);
		const opening = [captureModule.openMicrophone(), captureModule.openMicrophone()];
		const streams = [createMockStream(), createMockStream()];
		for (const index of newerFirst ? [1, 0] : [0, 1]) {
			pending[index].resolve(streams[index] as unknown as MediaStream);
			const current = await opening[index];
			expect(current.stream).toBe(streams[index]);
			if (index === 1) {
				room.beginPracticeRoom(current.source);
				room.setRoomActive(current.source, true);
				room.roomInputs.set(current.source, current.analyser);
			} else {
				captureModule.closeMicrophone(current);
			}
		}
		expect(streams[0]._track.stop).toHaveBeenCalledOnce();
		expect(streams[1]._track.stop).not.toHaveBeenCalled();
		expect(room.roomStatus.active).toBe(true);
		const active = await opening[1];
		room.setRoomActive((await opening[0]).source, false);
		expect(room.roomStatus.active).toBe(true);
		expect(room.roomInputs.get(active.source)).toBe(active.analyser);
		captureModule.closeMicrophone(active);
		expect(active.source.disconnect).toHaveBeenCalledOnce();
		expect(streams[1]._track.stop).toHaveBeenCalledOnce();
		expect(room.roomStatus.active).toBe(false);
	});
});
