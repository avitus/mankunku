// Both the layout and the error hook can replace the document before the
// router calls onNavigate. Keep this module independent of the router.
type PendingScore = () => Promise<void> | null | undefined;
let active: PendingScore | undefined;
const saves = new Set<Promise<void>>();

/** Only a mounted practice page can produce another closed score. */
export function registerPracticePage(pending: PendingScore): () => void {
	active = pending;
	return (): void => {
		if (active === pending) active = undefined;
	};
}

/** A save can outlive its page after an ordinary client navigation. */
export function trackPracticeSave(save: Promise<void>): void {
	saves.add(save);
	const remove = (): void => { saves.delete(save); };
	void save.then(remove, remove);
}

/** Let Pause and navigation continue even if scoring the closed take failed. */
export function settlePracticeScore(score: Promise<void>): Promise<void> {
	return score.catch((error: unknown): void => {
		console.warn('Could not finish the closed practice score', error);
	});
}

/** Wait for local progress, including a successor that closed during the wait. */
export function pendingScoreHandoff(): Promise<void> | undefined {
	const owner = active;
	const score = owner?.();
	if (!score || !owner) return;
	return settlePracticeScore(score).then(() => {
		if (active === owner && owner() !== score) return pendingScoreHandoff();
	});
}

/** Before replacing the document, also let the local recording commit.
 * Give slow storage a bounded grace period so a stuck recorder or database
 * cannot strand the player. Cloud uploads run independently. */
export async function beforePracticeReload(): Promise<void> {
	await pendingScoreHandoff();
	if (!saves.size) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<boolean>(resolve => {
		timer = setTimeout(() => resolve(true), 4000);
	});
	try {
		while (saves.size) {
			const timedOut = await Promise.race([expired, Promise.allSettled(saves).then(() => false)]);
			// A new pass may have closed while the previous recording saved.
			await pendingScoreHandoff();
			if (timedOut) break;
		}
	} finally {
		clearTimeout(timer);
	}
}
