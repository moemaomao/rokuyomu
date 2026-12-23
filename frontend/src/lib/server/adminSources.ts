import { getAvailableSourceList } from '$lib/server/sourceCatalog';
import { remoteAnimeSourceList, remoteMovieSourceList } from '$lib/server/scraperClient';

export type AdminSourceKind = 'comic' | 'novel' | 'anime' | 'movie';

export type AdminSource = {
	id: string;
	name: string;
	kind: AdminSourceKind;
};

type AdminSourceCatalog = {
	sources: AdminSource[];
	animeSourcesError: string | null;
	movieSourcesError: string | null;
};

const CATALOG_CACHE_MS = 60_000;
let cachedCatalog: { expiresAt: number; value: AdminSourceCatalog } | null = null;
let pendingCatalog: Promise<AdminSourceCatalog> | null = null;

async function loadAdminSourceCatalog(): Promise<AdminSourceCatalog> {
	const sources: AdminSource[] = (await getAvailableSourceList()).map((source) => ({
		...source,
		kind: source.kind
	}));
	let animeSourcesError: string | null = null;
	let movieSourcesError: string | null = null;

	try {
		const animeSources = await remoteAnimeSourceList();
		sources.push(...animeSources.map((source) => ({ ...source, kind: 'anime' as const })));
	} catch (error) {
		console.error('[Admin] anime sources failed:', error);
		animeSourcesError = 'Anime sources could not be loaded. Please try again later.';
	}

	try {
		const movieSources = await remoteMovieSourceList();
		sources.push(...movieSources.map((source) => ({ ...source, kind: 'movie' as const })));
	} catch (error) {
		console.error('[Admin] movie sources failed:', error);
		movieSourcesError = 'Movie sources could not be loaded. Please try again later.';
	}

	return { sources, animeSourcesError, movieSourcesError };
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
