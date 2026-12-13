import { anthropicSystemModel } from './anthropic-score-model';
import { withRecognitionDeadline } from './request-budget';
import { parseRecognitionJson } from './recognition-json';
/** Small header-only pass lets expensive melody reads run concurrently with inherited context. */
import type Anthropic from '@anthropic-ai/sdk';
import { ANTHROPIC_MODEL } from '$lib/server/anthropic';
import { sanitizeRecognitionContext, screenPrintedHeading } from '$lib/tunes/import/pdf-recognition-screen';
import type { SystemRecognitionResult } from '$lib/tunes/import/pdf-recognition';

/**
 * Reads one staff header crop: key signature, clef and meter, plus the printed
 * heading (title, composer, style) when `first` marks the top system. Bounded
 * to one minute; the first crop falls back to the baseline model once.
 */
export async function readPrintedContext(
	client: Anthropic,
	data: string,
	signal: AbortSignal,
	onAttempt?: () => void,
	first = false
): Promise<SystemRecognitionResult> {
	const response = await withRecognitionDeadline(signal, 60_000, async (budgetSignal) => {
		/** One streamed header read on `model`, counted through `onAttempt`. */
		const read = (model: string) => {
			onAttempt?.();
			return client.messages
				.stream(
					{
						model,
						max_tokens: 4096,
						// Reading one header needs little thought, and Opus always thinks.
						...(model === ANTHROPIC_MODEL ? { output_config: { effort: 'low' as const } } : {}),
						system: `Read only the staff HEADER in this crop. Return JSON {"fifths": integer|null, "clef":"treble"|"bass"|"alto"|"tenor"|null, "timeSignature":[numerator,denominator]|null}. Count only key-signature sharps/flats immediately following the clef, never accidentals before melody notes. Omitted key signature is null, NOT zero. Explicit cancellation naturals mean zero. No printed clef/meter means null. Do not transcribe notes or chords.${first ? ' The area above the first staff may contain a printed heading. Also return "heading":{"title":string|null,"composer":string|null,"style":string|null}. Copy only the printed tune title, composer credit and performance indication, including its metronome glyph and exact number if printed. Exclude instrument labels, page numbers, advertising and decorative lettering on the clef. Use null for absent fields.' : ''}`,
						messages: [
							{
								role: 'user',
								content: [
									{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }
								]
							}
						]
					},
					{ signal: budgetSignal, timeout: 60_000, maxRetries: 0 }
				)
				.finalMessage();
		};
		const model = first ? anthropicSystemModel() : ANTHROPIC_MODEL;
		try {
			return await read(model);
		} catch (error) {
			if (model === ANTHROPIC_MODEL || budgetSignal.aborted) throw error;
			return read(ANTHROPIC_MODEL);
		}
	});
	if (response.stop_reason === 'max_tokens') throw new Error('Header reading was truncated');
	const text = response.content
		.filter((b) => b.type === 'text')
		.map((b) => b.text)
		.join('')
		.trim();
	const raw = parseRecognitionJson(text);
	const context = sanitizeRecognitionContext(raw);
	const heading = first && raw && typeof raw === 'object' && 'heading' in raw ? screenPrintedHeading(raw.heading) : undefined;
	return {
		...(heading ? { heading } : {}),
		keySignature: context.fifths === null ? null : { fifths: context.fifths },
		clef: context.clef,
		timeSignature: context.timeSignature,
		bars: [],
		warnings: []
	};
}
