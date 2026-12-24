import { remoteNovelSourceList, remoteSourceList } from '$lib/server/scraperClient';
import type { SourceMeta as SourceMetadata } from '$lib/server/sources/types';

const SOURCE_CATALOG_CACHE_MS = 30_000;

export interface SourceMeta {
	id: string;
	name: string;
	kind: 'comic' | 'novel';
	meta?: SourceMetadata;
}

let cachedCatalog: { expiresAt: number; sources: SourceMeta[] } | null = null;
let pendingCatalog: Promise<SourceMeta[]> | null = null;

async function loadSourceCatalog(): Promise<SourceMeta[]> {
	const [scraperSources, scraperNovelSources] = await Promise.all([
		remoteSourceList(),
		remoteNovelSourceList()
	]);
	const novelIds = new Set(scraperNovelSources.map((source) => source.id.toLowerCase()));
	const sources = new Map<string, SourceMeta>();

	for (const source of scraperSources) {
		const id = String(source.id || '').trim().toLowerCase();
		const name = String(source.name || '').trim();
		if (id && name) {
			sources.set(id, { id, name, kind: novelIds.has(id) ? 'novel' : 'comic', meta: source.meta });
		}
	}

	for (const source of scraperNovelSources) {
		const id = source.id.toLowerCase();
		if (!sources.has(id)) {
			sources.set(id, { id, name: source.name, kind: 'novel', meta: source.meta });
		}
	}

	if (sources.size === 0) {
		throw new Error('Scraper returned an empty source catalog.');
	}

	return [...sources.values()];
}

export async function getAvailableNovelSourceList(): Promise<SourceMeta[]> {
	return (await getAvailableSourceList()).filter((source) => source.kind === 'novel');
}

export async function getAvailableSourceList(): Promise<SourceMeta[]> {
	if (cachedCatalog && cachedCatalog.expiresAt > Date.now()) {
		return cachedCatalog.sources;
	}
	if (!pendingCatalog) pendingCatalog = loadSourceCatalog();

	try {
		const sources = await pendingCatalog;
		cachedCatalog = { expiresAt: Date.now() + SOURCE_CATALOG_CACHE_MS, sources };
		return sources;
	} catch (error) {
		if (!cachedCatalog) throw error;
		console.warn('[Source Catalog] scraper unavailable; using cached source catalog:', error);
		return cachedCatalog.sources;
	} finally {
		pendingCatalog = null;
	}
}

export function filterEnabledSources<T extends { id: string }>(
	sources: T[],
	disabledIds: string[]
): T[] {
	if (!disabledIds.length) return sources;
	const disabled = new Set(disabledIds.map((id) => id.toLowerCase()));
	return sources.filter((source) => !disabled.has(source.id.toLowerCase()));
}
