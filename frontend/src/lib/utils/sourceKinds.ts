import { browser } from '$app/environment';

const STORAGE_KEY = 'rokuyomu_novel_source_ids';

function normalizeIds(ids: string[]): Set<string> {
	return new Set(ids.map((id) => String(id).trim().toLowerCase()).filter(Boolean));
}

function loadStoredNovelIds(): Set<string> {
	if (!browser) return new Set();
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		const parsed: unknown = stored ? JSON.parse(stored) : [];
		return Array.isArray(parsed) ? normalizeIds(parsed) : new Set();
	} catch (error) {
		console.warn('[Source Kinds] failed to load cached novel source IDs:', error);
		return new Set();
	}
}

let novelSourceIds = loadStoredNovelIds();

export function setNovelSourceIds(ids: string[]): void {
	novelSourceIds = normalizeIds(ids);
	if (!browser) return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify([...novelSourceIds]));
	} catch (error) {
		console.warn('[Source Kinds] failed to cache novel source IDs:', error);
	}
}

export function isNovelSource(sourceId: string | null | undefined): boolean {
	return !!sourceId && novelSourceIds.has(sourceId.toLowerCase());
}

export function chapterReadBase(sourceId: string): '/novel-reader' | '/manga-reader' {
	return isNovelSource(sourceId) ? '/novel-reader' : '/manga-reader';
}

export function chapterHref(
	sourceId: string,
	chapterId: string,
	isNovel = isNovelSource(sourceId)
): string {
	const base = isNovel ? '/novel-reader' : '/manga-reader';
	const id = chapterId.startsWith('/') ? chapterId : `/${chapterId}`;
	return `${base}/${sourceId}${id}`;
}

type HistoryLinkEntry = {
	sourceId: string;
	mangaId: string;
	chapterId: string;
	contentType?: 'anime' | 'movie';
};

export function historyTitleHref(
	entry: Pick<HistoryLinkEntry, 'sourceId' | 'mangaId' | 'contentType'>
): string {
	const base =
		entry.contentType === 'anime'
			? '/anime/series'
			: entry.contentType === 'movie'
				? '/movie'
				: '/series';
	const id = entry.mangaId.startsWith('/') ? entry.mangaId : `/${entry.mangaId}`;
	return `${base}/${encodeURIComponent(entry.sourceId)}${id}`;
}

export function historyEntryHref(entry: HistoryLinkEntry): string {
	if (entry.contentType === 'anime' || entry.contentType === 'movie') {
		return `${historyTitleHref(entry)}?episode=${encodeURIComponent(entry.chapterId)}`;
	}
	return chapterHref(entry.sourceId, entry.chapterId);
}
