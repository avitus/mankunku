import { CaptureRate } from './capture-rate';

let detector: CaptureRate | undefined;
let lastEnd = 0;
/** Never join discontinuous windows after a dropped message or interruption. */
self.onmessage = ({ data: { output, mic, rate, end } }: MessageEvent<{
	output: Float32Array; mic: Float32Array; rate: number; end: number;
}>) => {
	if (!detector || Math.abs(end - lastEnd - mic.length / rate) > 1 / rate) detector = new CaptureRate(rate);
	lastEnd = end;
	self.postMessage({ ...detector.push(output, mic), end });
};
