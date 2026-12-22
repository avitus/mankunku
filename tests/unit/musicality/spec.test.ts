import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseMusicalitySpec, validateMusicalityManifest, filterMusicalityRequirements } from '$lib/musicality/spec';
import { MUSICALITY_AUDIT, buildMusicalityRequirements } from '$lib/musicality/manifest';
import type { MusicalityAudit } from '$lib/musicality/spec';

const markdown = readFileSync(new URL('../../../documentation/musicality/spec.md', import.meta.url), 'utf8');

describe('living musicality specification', () => {
	it('preserves the original 2026-10-15 specification byte for byte', () => {
		// Recorded from the user-supplied original before importing it into the repository.
		expect(createHash('sha256').update(markdown).digest('hex')).toBe('454694188b3274d1b486e56ed787e2e05d11cb697691697556a35dbffb13da3e');
	});
	it('accounts for all 50 sections and every original device exactly once', () => {
		const parsed = parseMusicalitySpec(markdown);
		expect(parsed.filter((entry) => entry.kind === 'section')).toHaveLength(50);
		expect(parsed.filter((entry) => entry.instrument === 'piano' && entry.kind === 'device')).toHaveLength(58);
		expect(parsed.filter((entry) => entry.instrument === 'bass' && entry.kind === 'device')).toHaveLength(59);
		expect(parsed.filter((entry) => entry.instrument === 'drums' && entry.kind === 'device')).toHaveLength(85);
		expect(() => validateMusicalityManifest(markdown, MUSICALITY_AUDIT)).not.toThrow();
	});

	it('rejects duplicate, missing and unknown spec or audit IDs', () => {
		expect(() => parseMusicalitySpec(markdown + '\n### P1. Duplicate\n')).toThrow(/duplicate/i);
		expect(() => validateMusicalityManifest(markdown.replace('### P1. Four-to-the-bar', '### No device'), MUSICALITY_AUDIT)).toThrow(/P1/);
		expect(() => validateMusicalityManifest(markdown, MUSICALITY_AUDIT.slice(1))).toThrow(/missing/i);
		expect(() => validateMusicalityManifest(markdown, [...MUSICALITY_AUDIT, MUSICALITY_AUDIT[0]])).toThrow(/duplicate/i);
		expect(() => validateMusicalityManifest(markdown, [...MUSICALITY_AUDIT, { ...MUSICALITY_AUDIT[0], id: 'P99' }])).toThrow(/unknown/i);
		expect(() => validateMusicalityManifest(markdown, [{ ...MUSICALITY_AUDIT[0], status: 'done' } as unknown as MusicalityAudit, ...MUSICALITY_AUDIT.slice(1)])).toThrow(/invalid status/i);
		expect(() => validateMusicalityManifest(markdown, [{ ...MUSICALITY_AUDIT[0], evidence: [] }, ...MUSICALITY_AUDIT.slice(1)])).toThrow(/evidence/i);
	});

	it('keeps source and test references resolvable in the repository', () => {
		for (const entry of MUSICALITY_AUDIT) {
			for (const evidence of entry.evidence) {
				expect(existsSync(new URL(`../../../${evidence.path}`, import.meta.url)), `${entry.id}: ${evidence.path}`).toBe(true);
			}
		}
	});

	it('keeps inspected implementation, test references and listening acceptance distinct', () => {
		const entries = buildMusicalityRequirements(markdown);
		const charleston = entries.find((entry) => entry.id === 'P3')!;
		expect(charleston.status).toBe('implemented');
		expect(charleston.validation.method).toBe('source-audit');
		expect(charleston.validation.listening).toBe('not-assessed');
		expect(charleston.evidence.some((evidence) => evidence.kind === 'test')).toBe(true);
		expect(entries.find((entry) => entry.id === 'S50')?.status).toBe('reference');
		expect(entries.find((entry) => entry.id === 'D15')?.status).toBe('implemented');
		expect(entries.find((entry) => entry.id === 'D15')?.scope).toContain('listening-lab preview');
	});

	it('combines instrument, status and case-insensitive text filters without losing original text', () => {
		const entries = buildMusicalityRequirements(markdown);
		const results = filterMusicalityRequirements(entries, { search: 'p3', instrument: 'piano', status: 'implemented' });
		expect(results.map((entry) => entry.id)).toEqual(['P3']);
		expect(results[0].markdown).toContain('and-of-2');
		expect(filterMusicalityRequirements(entries, { search: 'phrase', instrument: 'drums', status: 'partial' }).every((entry) => entry.instrument === 'drums' && entry.status === 'partial')).toBe(true);
		expect(filterMusicalityRequirements(entries, { search: 'unfindable-musicality-device' })).toEqual([]);
	});
});

it('retains both native keyboard articulation and later phrase expression in the P14 ledger', () => {
 const row = MUSICALITY_AUDIT.find(entry => entry.id === 'P14')!;
 expect(row.assessment).toContain('0.7.0');
 expect(row.assessment).toContain('0.11.0');
 expect(row.evidence.some(e => e.path.endsWith('/backing-keyboard-articulation.ts'))).toBe(true);
 expect(row.evidence.some(e => e.path.endsWith('/backing-phrase-expression.ts'))).toBe(true);
});

it('pins current evidence to the release engine while retaining the original audit and historical revisions', async () => {
 const { musicalityEvidenceUrl, MUSICALITY_AUDIT_REVISION } = await import('$lib/musicality/manifest');
 const { CURRENT_MUSICALITY_RELEASE } = await import('$lib/musicality/release');
 const evidence = { kind: 'source' as const, path: 'src/lib/audio/backing-arrangement.ts', revision: 'musicality' };
 expect(musicalityEvidenceUrl(evidence)).toContain(`/blob/${CURRENT_MUSICALITY_RELEASE.engineRevision}/`);
 expect(musicalityEvidenceUrl({ ...evidence, revision: '1234' })).toContain('/blob/1234/');
 expect(musicalityEvidenceUrl({ ...evidence, revision: undefined })).toContain(`/blob/${MUSICALITY_AUDIT_REVISION}/`);
 const row = MUSICALITY_AUDIT.find(entry => entry.id === 'P32')!;
 expect(row.evidence.filter(e => e.path.endsWith('/backing-inner-motion.ts')).every(e => e.revision === 'musicality')).toBe(true);
 expect(row.evidence[0].revision).toBe(MUSICALITY_AUDIT_REVISION);
});

it('identifies the S48 waltz preview separately from the shared engine',async()=>{
 const {WALTZ_CONNECTED,WALTZ_COMPING,WALTZ_WALKING,WALTZ_DIALOGUE,WALTZ_PREVIEW,CURRENT_MUSICALITY_RELEASE}=await import('$lib/musicality/release');
 const row=MUSICALITY_AUDIT.find(entry=>entry.id==='S48')!;
 expect(row.assessment).toContain(WALTZ_CONNECTED.version);
 expect(row.evidence.some(e=>e.path.endsWith('/backing-waltz-voicing.ts') && e.revision===WALTZ_CONNECTED.engineRevision)).toBe(true);
 expect(row.assessment).toContain(WALTZ_COMPING.version);
 expect(row.evidence.some(e=>e.path.endsWith('/backing-waltz-comping.ts') && e.revision===WALTZ_COMPING.engineRevision)).toBe(true);
 expect(row.assessment).toContain(WALTZ_WALKING.version);
 expect(row.evidence.some(e=>e.path.endsWith('/backing-waltz-bass.ts') && e.revision===WALTZ_WALKING.engineRevision)).toBe(true);
 expect(row.assessment).toContain(WALTZ_PREVIEW.version);
 expect(row.assessment).toContain(WALTZ_DIALOGUE.version);
 expect(row.evidence.some(e=>e.path.endsWith("/backing-waltz-space.ts") && e.revision===WALTZ_DIALOGUE.engineRevision)).toBe(true);
 expect(row.evidence.some(e=>e.path.endsWith('/backing-waltz-phrasing.ts') && e.revision===WALTZ_PREVIEW.engineRevision)).toBe(true);
 expect(WALTZ_PREVIEW.version).not.toEqual(CURRENT_MUSICALITY_RELEASE.version);
});

it('links the S47 files added after the 0.48.0 baseline at a revision that holds them',async()=>{
 const {musicalityEvidenceUrl}=await import('$lib/musicality/manifest');
 const {WALTZ_CONNECTED,CURRENT_MUSICALITY_RELEASE}=await import('$lib/musicality/release');
 const row=MUSICALITY_AUDIT.find(entry=>entry.id==='S47')!;
 // 'musicality' resolves to the shared baseline, which has none of these five
 // files: pinned there, each ledger link opened a missing path (PR #335).
 const added=['tests/e2e/musicality-waltz.spec.ts','src/lib/audio/backing-rolling-waltz.ts','tests/unit/audio/backing-rolling-waltz.test.ts',
  'src/lib/musicality/guide-monitor.ts','tests/unit/musicality/guide-monitor.test.ts'];
 for (const path of added) {
  const entries=row.evidence.filter(e=>e.path===path);
  expect(entries.length,path).toBeGreaterThan(0);
  for (const entry of entries) {
   expect(musicalityEvidenceUrl(entry),path).toContain(`/blob/${WALTZ_CONNECTED.engineRevision}/`);
   expect(musicalityEvidenceUrl(entry),path).not.toContain(CURRENT_MUSICALITY_RELEASE.engineRevision);
  }
 }
});

it('links the two listening specs the one-take split created at the commit that created them',async()=>{
 const {musicalityEvidenceUrl}=await import('$lib/musicality/manifest');
 const {CURRENT_MUSICALITY_RELEASE}=await import('$lib/musicality/release');
 // Both files date from 5f67a85f (2026-12-13), after the baseline: checked against git
 // with the other 292 ledger links on 2026-12-22, these two opened a missing path.
 const split=['tests/e2e/musicality-listening-drum-returns.spec.ts','tests/e2e/musicality-listening-bossa-terminal-f-sharp.spec.ts'];
 for (const path of split) {
  const entries=MUSICALITY_AUDIT.flatMap(row=>row.evidence).filter(e=>e.path===path);
  expect(entries.length,path).toBeGreaterThan(0);
  for (const entry of entries) {
   expect(musicalityEvidenceUrl(entry),path).toContain('/blob/5f67a85ffb33a0202ac3970d663ddefa6f55ba46/');
   expect(musicalityEvidenceUrl(entry),path).not.toContain(CURRENT_MUSICALITY_RELEASE.engineRevision);
  }
 }
});
