import type { ChordProperties, TuneObject } from 'abcjs';
import type { AdapterVoiceItem } from './abcjs-adapter';

// abcjs adds these fields to the parsed note during parsing and drawing,
// respectively. Neither is present in its VoiceItemNote declaration.
type HarmonyItem = AdapterVoiceItem & { chord?: ChordProperties[] };

/**
 * A centered chord reserves half its width before the attack in BOTH voices.
 * On subdivided lines this puts a conspicuous hole after each barline. Keep
 * the chord's timing slot but defer its width until we have the actual
 * superscripts. Only touch our H voice, never melody annotations or ABC text
 * offsets. Each render owns its own substitutions.
 */
export function melodySpacing(): {
	afterParsing(score: TuneObject): TuneObject;
	restore(): boolean;
	fits(): boolean;
} {
	const deferred: { item: HarmonyItem; chord: ChordProperties; name: string }[] = [];
	const rows = new Set<Element>();
	return {
		afterParsing(score: TuneObject): TuneObject {
			for (const line of score.lines) {
				const voices = line.staff?.[0]?.voices;
				if (!voices?.[1] || !voices[0].some(item =>
					item.el_type === 'note' && item.pitches?.length && item.duration <= 1 / 8
				)) continue;
				for (const item of voices[1] as HarmonyItem[]) {
					const chord = item.chord?.find(c => c.position === 'default');
					if (!chord || typeof chord.name !== 'string' || chord.name.includes('\n')) continue;
					deferred.push({ item, chord, name: chord.name });
					// abcjs treats plain whitespace as zero width. With a
					// zero-width glyph WebKit can instead trigger its half-em
					// fallback estimate for an unmeasurable bounding box.
					chord.name = ' ';
				}
			}
			return score;
		},
		restore(): boolean {
			for (const { item, chord, name } of deferred) {
				chord.name = name;
				const group = item.abselem?.elemset?.[0];
				const text = group instanceof Element && group.querySelector('text.abcjs-chord');
				const row = text && text.closest('.abcjs-staff-wrapper');
				if (!text || !row) return false;
				text.textContent = name;
				rows.add(row);
			}
			return true;
		},
		// If long alterations compete for space, let abcjs reserve the
		// full widths. Never lose a symbol if its DOM carrier changes.
		fits(): boolean {
			for (const row of rows) {
				let right = -Infinity;
				for (const text of row.querySelectorAll<SVGTextElement>('text.abcjs-chord')) {
					const box = text.getBBox();
					if (box.x < right + 3 || box.x + box.width > text.ownerSVGElement!.viewBox.baseVal.width - 2) {
						return false;
					}
					right = box.x + box.width;
				}
			}
			return true;
		}
	};
}

/** abcjs uses a percentage padding box around the absolute SVG. Resize both
 * together. Keep each wrapper's local coordinates intact for overlay glyphs. */
export function spaceSystems(container: HTMLDivElement, gap: number): void {
	const svg = container.querySelector('svg');
	if (!svg) return;
	const rows = [...svg.querySelectorAll<SVGGElement>('g.abcjs-staff-wrapper')];
	const boxes = rows.map(row => row.getBBox());
	if (!boxes.length || boxes.some(box => !box.height)) return;
	let y = 17;
	for (const [i, row] of rows.entries()) {
		row.setAttribute('transform', `translate(0,${y - boxes[i].y})`);
		y += boxes[i].height + gap;
	}
	const width = svg.viewBox.baseVal.width;
	svg.setAttribute('viewBox', `0 0 ${width} ${y}`);
	container.style.paddingBottom = `${100 * y / width}%`;
}
