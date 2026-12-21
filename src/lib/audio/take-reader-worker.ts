import { createTakeCore, type TakeMessage } from './take-reader-core';

// The worker that reads and scores Ear Training takes (take-reader-core.ts).
// Messages are handled one at a time, in the order they came: opening a take
// loads the pitch detector, and a chunk must not overtake it.
const core = createTakeCore();
let queue: Promise<void> = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<TakeMessage>) => {
	queue = queue.then(async () => {
		const reply = await core.handle(data);
		if (reply) self.postMessage(reply);
	});
};
