import type Anthropic from '@anthropic-ai/sdk';
import { PDF_IMPORT_SYSTEM_MODEL } from '$app/env/private';
import { ANTHROPIC_TUNE_MODEL } from '$lib/server/anthropic';

/** Retain the earlier reader for controlled comparisons on the same printed part. */
export function anthropicSystemModel(): string {
	return PDF_IMPORT_SYSTEM_MODEL === 'claude-fable-5' ? PDF_IMPORT_SYSTEM_MODEL : ANTHROPIC_TUNE_MODEL;
}

/**
 * Thinking controls for a melody transcription. High effort buys the primary
 * reader its accuracy. The baseline model runs at medium: it has to finish a
 * feedback reread inside that pass's two-minute deadline.
 */
export function transcriptionThinking(model: string): {
	thinking: Anthropic.ThinkingConfigParam;
	output_config: Anthropic.OutputConfig;
} {
	return {
		thinking: { type: 'adaptive' },
		output_config: { effort: model === anthropicSystemModel() ? 'high' : 'medium' }
	};
}
