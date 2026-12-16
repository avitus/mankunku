import { replaySamples } from './replay';
import type { ReplayRequest, ReplayResponse } from './replay-take';

self.onmessage = async ({ data }: MessageEvent<ReplayRequest>) => {
	try {
		const result = await replaySamples(data.samples, data.sampleRate, data.opts);
		self.postMessage({ result } satisfies ReplayResponse);
	} catch (error) {
		self.postMessage({ error: String(error) } satisfies ReplayResponse);
	}
};
