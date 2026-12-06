import { getSourceList } from '$lib/server/sources';
import { isNovelSource } from '$lib/utils/novelSources';
import { remoteAnimeSourceList } from '$lib/server/scraperClient';

export type AdminSourceKind = 'comic' | 'novel' | 'anime';

export type AdminSource = {
	id: string;
	name: string;
	kind: AdminSourceKind;
};

type AdminSourceCatalog = {
	sources: AdminSource[];
	animeSourcesError: string | null;
};

const CATALOG_CACHE_MS = 60_000;
let cachedCatalog: { expiresAt: number; value: AdminSourceCatalog } | null = null;
let pendingCatalog: Promise<AdminSourceCatalog> | null = null;

async function loadAdminSourceCatalog(): Promise<AdminSourceCatalog> {
	const sources: AdminSource[] = getSourceList().map((source) => ({
		...source,
		kind: isNovelSource(source.id) ? 'novel' : 'comic'
	}));
	let animeSourcesError: string | null = null;

	try {
		const animeSources = await remoteAnimeSourceList();
		sources.push(...animeSources.map((source) => ({ ...source, kind: 'anime' as const })));
	} catch (error) {
		console.error('[Admin] anime sources failed:', error);
		animeSourcesError = 'Anime sources could not be loaded. Please try again later.';
	}

	return { sources, animeSourcesError };
}

export async function getAdminSourceCatalog(force = false): Promise<AdminSourceCatalog> {
	if (!force && cachedCatalog && cachedCatalog.expiresAt > Date.now()) {
		return cachedCatalog.value;
	}
	if (force) cachedCatalog = null;
	if (!pendingCatalog) pendingCatalog = loadAdminSourceCatalog();

	try {
		const value = await pendingCatalog;
		cachedCatalog = { expiresAt: Date.now() + CATALOG_CACHE_MS, value };
		return value;
	} finally {
		pendingCatalog = null;
	}
}
