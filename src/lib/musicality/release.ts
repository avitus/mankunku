/** Musical behavior identity, independent of an application build or archive schema. */
export interface MusicalityRelease {
 readonly version: string;
 /** Verified engine baseline; UI-only changes do not advance this revision. */
 readonly engineRevision: string;
 readonly status: 'listening-preview';
}

/** Shared baseline, including the fixed and unphrased rolling waltz. */
export const CURRENT_MUSICALITY_RELEASE: Readonly<MusicalityRelease> = Object.freeze({
 version: '0.48.0',
 engineRevision: '475421cef9de3b07a4bfe2c2d5d958b36094e599',
 status: 'listening-preview'
});

/** Listening-only S48 candidate. Keep historical takes tied to their actual engine. */
export const WALTZ_PREVIEW: Readonly<MusicalityRelease> = Object.freeze({
 version: '0.49.0',
 engineRevision: 'c492d13583b707494baa59b62df12b60068bc402',
 status: 'listening-preview'
});

/** S48 silence and density. The phrase-only candidate remains selectable. */
export const WALTZ_DIALOGUE: Readonly<MusicalityRelease> = Object.freeze({
 version: '0.50.0',
 engineRevision: '66176da929442ed77fe3b1a240382fad7c6c8b8a',
 status: 'listening-preview'
});

export function listeningRelease(waltz?: true | 'phrased' | 'dialogue') {
 if (waltz === 'dialogue') return WALTZ_DIALOGUE;
 return waltz === 'phrased' ? WALTZ_PREVIEW : CURRENT_MUSICALITY_RELEASE;
}

/** Validate historical identities without substituting the currently installed version. */
export function isMusicalityRelease(value: unknown): value is MusicalityRelease {
 if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
 const release = value as Record<string, unknown>;
 return Object.keys(release).length === 3 && typeof release.version === 'string' &&
  release.version.length <= 50 && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.version) &&
  typeof release.engineRevision === 'string' && /^[0-9a-f]{40}$/.test(release.engineRevision) &&
  release.status === 'listening-preview';
}

/** Missing legacy identities match only other missing identities. */
export function sameMusicalityRelease(a: MusicalityRelease | undefined, b: MusicalityRelease | undefined): boolean {
 return a === undefined || b === undefined ? a === b
  : a.version === b.version && a.engineRevision === b.engineRevision && a.status === b.status;
}
