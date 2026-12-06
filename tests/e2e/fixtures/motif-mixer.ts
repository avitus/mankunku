import type { Page } from '@playwright/test';

/** Tap the same post-fader nodes as the desk meters. Keep the native frame address of each block. */
export async function monitorExchange(page: Page) {
	return page.evaluateHandle(() => {
		let context: AudioContext;
		let loaded: Promise<void>;
		const stems: { frame: number; pcm: Float32Array }[][] = [];
		const seen = new Set<GainNode>();
		const connect = GainNode.prototype.connect;
		GainNode.prototype.connect = function (this: GainNode, ...args: unknown[]) {
			if (args[0] instanceof AnalyserNode && !seen.has(this)) {
				seen.add(this);
				context = this.context as AudioContext;
				if (!loaded) {
					const code = `registerProcessor('motif-tap',class extends AudioWorkletProcessor {
						constructor(){ super(); this.n=0; this.pcm=new Float32Array(2048); }
						process(inputs) {
							const a=inputs[0]?.[0];
							if(!a){ this.n=0; return true; }
							this.pcm.set(a,this.n); this.n+=a.length;
							if(this.n===2048){ this.port.postMessage({frame:currentFrame+a.length-this.n,pcm:this.pcm}); this.n=0; }
							return true;
						}
					})`;
					const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
					loaded = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
				}
				const chunks: typeof stems[number] = [];
				stems.push(chunks);
				void loaded.then(() => {
					const tap = new AudioWorkletNode(context, 'motif-tap');
					tap.port.onmessage = e => chunks.push(e.data);
					this.connect(tap);
					tap.connect(context.destination);
				});
			}
			return Reflect.apply(connect, this, args);
		} as typeof connect;

		function samples(stem: number, time: number, length: number) {
			const origin = Math.round(time * context.sampleRate);
			const pcm = new Float32Array(Math.ceil(length * context.sampleRate));
			for (const chunk of stems[stem]) {
				const offset = chunk.frame - origin;
				const from = Math.max(0, -offset), to = Math.min(chunk.pcm.length, pcm.length - offset);
				if (to > from) pcm.set(chunk.pcm.subarray(from, to), offset + from);
			}
			return pcm;
		}
		function level(stem: number, time: number, length: number) {
			const pcm = samples(stem, time, length);
			return Math.sqrt(pcm.reduce((s, v) => s + v * v, 0) / pcm.length);
		}
		function tone(stem: number, time: number, pitch: number, duration = .12) {
			const pcm = samples(stem, time, duration);
			const step = 2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12) / context.sampleRate;
			let x = 0, y = 0;
			for (let i = 0; i < pcm.length; i++) {
				const a = pcm[i] * (1 - Math.cos(2 * Math.PI * i / pcm.length));
				x += a * Math.cos(i * step); y += a * Math.sin(i * step);
			}
			return Math.hypot(x, y) / pcm.length;
		}
		let call: AudioBuffer;
		let mic: MediaStreamAudioDestinationNode;
		const beat = 60 / 104;
		return {
			saxAttacks({ start, bar }: { start: number; bar: number }) {
				const pitches: number[] = [];
				let candidate = -1, frames = 0, previous = -1;
				const at = start + bar * 4 * beat;
				for (let time = 0; time < 4 * beat; time += .025) {
					const powers = [65, 68, 70, 72, 74].map(p => ({ p, power: tone(0, at + time, p, .048) }));
					const best = powers.reduce((a, b) => a.power > b.power ? a : b);
					const pitch = best.power > .001 ? best.p : -1;
					if (candidate !== pitch) { candidate = pitch; frames = 0; }
					if (++frames >= 3 && pitch !== previous) {
						if (pitch !== -1) pitches.push(pitch);
						previous = pitch;
					}
				}
				return pitches;
			},
			muteFirstAnswer(start: number) {
				const piano = [...seen][2].gain;
				const level = piano.value;
				piano.setValueAtTime(0, start + 8 * beat - .02);
				piano.setValueAtTime(level, start + 12 * beat);
			},
			captureCall(start: number) {
				const pcm = samples(0, start + 4 * beat - .05, 3.4 * beat);
				call = context.createBuffer(1, pcm.length, context.sampleRate);
				call.copyToChannel(pcm, 0);
				MediaDevices.prototype.getUserMedia = async () => {
					mic = context.createMediaStreamDestination();
					return mic.stream;
				};
			},
			playCalls({ start, bars, sustain }: { start: number; bars: number[]; sustain?: boolean }) {
				for (const [i, bar] of bars.entries()) {
					const horn = context.createBufferSource();
					horn.buffer = call;
					horn.playbackRate.value = i ? .986 : 1;
					horn.connect(mic);
					horn.start(start + bar * 4 * beat - .05 + (i ? .035 : 0));
				}
				if (sustain) {
					const held = context.createOscillator();
					const gain = context.createGain(); gain.gain.value = .11;
					held.frequency.value = 587.33; held.connect(gain); gain.connect(mic);
					held.start(start + 6.4 * beat); held.stop(start + 8.6 * beat);
				}
			},
			probe({ start, bar, last, displaced, player }: { start: number; bar: number; last: number; displaced: boolean; player: 'piano'|'bass' }) {
				const at = start + bar * 4 * beat;
				const stem = player === 'bass' ? 1 : 2;
				const pitches = [72, 70, 68, last].map(p => p - (player === 'bass' ? 24 : 0));
				const offsets = [0, .62, displaced ? 1.62 : 1, 2];
				return {
					tones: pitches.map((p, i) => tone(stem, at + offsets[i] * beat + .034, p)),
					thirdBefore: tone(stem, at + beat + .04, pitches[2]),
					thirdAfter: tone(stem, at + 1.62 * beat + .04, pitches[2]),
					fourthUp: tone(stem, at + 2 * beat + .04, 74 - (player === 'bass' ? 24 : 0)),
					fourthDown: tone(stem, at + 2 * beat + .04, 65 - (player === 'bass' ? 24 : 0)),
					comp: level(2, at + .25, 1.45),
					bass: [0,1,2,3].map(b => level(1, at + b * beat + .05, .15)),
					drums: level(3, at, 4 * beat)
				};
			},
			reset() { for (const chunks of stems) chunks.length = 0; }
		};
	});
}
