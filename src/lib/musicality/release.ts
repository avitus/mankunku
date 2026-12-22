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

/** S48 walking quality. The other musicians retain their 0.50.0 parts. */
export const WALTZ_WALKING: Readonly<MusicalityRelease> = Object.freeze({
 version: '0.51.1',
 engineRevision: '1c0ffc15f47059861b7540952000438c0a24186b',
 status: 'listening-preview'
});

/** S48, S6 P5 and P12–14. Same calibrated playback as the walking comparison. */
export const WALTZ_COMPING: Readonly<MusicalityRelease> = Object.freeze({
 version: '0.52.0',
 engineRevision: '26d4fc601eae946350e0a5374d852a588925bbc4',
 status: 'listening-preview'
});

/** S48 Phase 5. The 0.52.0 rhythm with connected upper voices. */
export const WALTZ_CONNECTED: Readonly<MusicalityRelease> = Object.freeze({
 version: '0.53.0',
 engineRevision: 'd08e643336c587aeef97ddf82e7ed8afcc3da528',
 status: 'listening-preview'
});

export type RollingWaltzMode = true | 'phrased' | 'dialogue' | 'walking' | 'comping' | 'connected';

/**
 * The engine release a listening take is labelled with. The rolling-waltz
 * modes 'phrased', 'dialogue', 'walking', 'comping' and 'connected' each map
 * to their own preview release; every other take gets the current release.
 */
export function listeningRelease(waltz?: RollingWaltzMode): Readonly<MusicalityRelease> {
 if (waltz === 'connected') return WALTZ_CONNECTED;
 if (waltz === 'comping') return WALTZ_COMPING;
 if (waltz === 'walking') return WALTZ_WALKING;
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
