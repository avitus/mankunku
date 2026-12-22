import { createTakeCore, createTakeQueue, type TakeMessage } from './take-reader-core';

// The worker that reads and scores Ear Training takes (take-reader-core.ts).
// Messages are handled one at a time, in the order they came, and one that
// fails does not stop the ones after it (`createTakeQueue`).
const receive = createTakeQueue(createTakeCore(), (reply) => self.postMessage(reply));

self.onmessage = ({ data }: MessageEvent<TakeMessage>) => {
	void receive(data);
};
