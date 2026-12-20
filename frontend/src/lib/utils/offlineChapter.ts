import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { normalizeMangaId } from '$lib/stores/bookmark.svelte';
import { chapterHref } from '$lib/utils/sourceKinds';

const DB_NAME = 'rokuyomu-offline-chapters';
const DB_VERSION = 2;

export type OfflineMangaPage = { blob: Blob; ext: string; descrambled?: boolean };

export type OfflineMangaChapter = {
	key: string;
	sourceId: string;
	mangaId: string;
	chapterId: string;
	mangaTitle: string;
	chapterTitle: string;
	pages: OfflineMangaPage[];
	savedAt: number;
};

export type OfflineNovelChapter = {
	key: string;
	sourceId: string;
	mangaId: string;
	chapterId: string;
	novelTitle: string;
	chapterTitle: string;
	content: string;
	pdfBlob?: Blob;
	savedAt: number;
};

export type OfflineAnimeEpisode = {
	key: string;
	sourceId: string;
	animeId: string;
	episodeId: string;
	animeTitle: string;
	contentType?: 'anime' | 'movie';
	cover?: string;
	episodeTitle: string;
	episodeNumber: number;
	date?: string;
	streamLabel: string;
	mimeType: string;
	video?: Blob;
	fileHandle?: FileSystemFileHandle;
	targetDirHandle?: FileSystemDirectoryHandle;
	fileName?: string;
	savedAt: number;
};

interface OfflineDB extends DBSchema {
	mangaChapters: {
		key: string;
		value: OfflineMangaChapter;
		indexes: { 'by-manga': string; 'by-savedAt': number };
	};
	novelChapters: {
		key: string;
		value: OfflineNovelChapter;
		indexes: { 'by-manga': string; 'by-savedAt': number };
	};
	animeEpisodes: {
		key: string;
		value: OfflineAnimeEpisode;
		indexes: { 'by-anime': string; 'by-savedAt': number };
	};
}

function chapterKey(sourceId: string, chapterId: string): string {
	return `${String(sourceId)}::${normalizeMangaId(chapterId)}`;
}

function notifyOfflineAnimeEpisodesChanged(): void {
	if (typeof window !== 'undefined') {
		window.dispatchEvent(new CustomEvent('offline-anime-episodes-changed'));
	}
}

const mangaChapterCache = new Map<string, OfflineMangaChapter | null>();
const novelChapterCache = new Map<string, OfflineNovelChapter | null>();
const CACHE_MAX = 40;

function cachePutManga(key: string, row: OfflineMangaChapter | null) {
	if (mangaChapterCache.size >= CACHE_MAX) {
		const first = mangaChapterCache.keys().next().value;
		if (first !== undefined) mangaChapterCache.delete(first);
	}
	mangaChapterCache.set(key, row);
}

function cachePutNovel(key: string, row: OfflineNovelChapter | null) {
	if (novelChapterCache.size >= CACHE_MAX) {
		const first = novelChapterCache.keys().next().value;
		if (first !== undefined) novelChapterCache.delete(first);
	}
	novelChapterCache.set(key, row);
}

export function clearOfflineChapterMemoryCache() {
	mangaChapterCache.clear();
	novelChapterCache.clear();
}

let dbp: Promise<IDBPDatabase<OfflineDB>> | null = null;

function getDB() {
	if (!dbp) {
		dbp = openDB<OfflineDB>(DB_NAME, DB_VERSION, {
			upgrade(db) {
				if (!db.objectStoreNames.contains('mangaChapters')) {
					const s = db.createObjectStore('mangaChapters', { keyPath: 'key' });
					s.createIndex('by-manga', 'mangaId');
					s.createIndex('by-savedAt', 'savedAt');
				}
				if (!db.objectStoreNames.contains('novelChapters')) {
					const s = db.createObjectStore('novelChapters', { keyPath: 'key' });
					s.createIndex('by-manga', 'mangaId');
					s.createIndex('by-savedAt', 'savedAt');
				}
				if (!db.objectStoreNames.contains('animeEpisodes')) {
					const s = db.createObjectStore('animeEpisodes', { keyPath: 'key' });
					s.createIndex('by-anime', 'animeId');
					s.createIndex('by-savedAt', 'savedAt');
				}
			}
		}).then((db) => {
			db.onversionchange = () => {
				db.close();
				dbp = null;
			};
			return db;
		});
	}
	return dbp;
}

export async function closeOfflineChapterDB(): Promise<void> {
	const current = dbp;
	dbp = null;
	clearOfflineChapterMemoryCache();
	if (current) (await current).close();
}

function sameManga(a: string, b: string): boolean {
	return normalizeMangaId(a) === normalizeMangaId(b);
}

function chapterSortKey(title: string, chapterId: string): number {
	const m =
		String(title || '').match(/(\d+(?:\.\d+)?)/) ||
		String(chapterId || '').match(/(\d+(?:\.\d+)?)/);
	return m ? parseFloat(m[1]) : 0;
}

export async function saveOfflineMangaChapter(opts: {
	sourceId: string;
	mangaId: string;
	chapterId: string;
	mangaTitle: string;
	chapterTitle: string;
	pages: OfflineMangaPage[];
}): Promise<string> {
	const key = chapterKey(opts.sourceId, opts.chapterId);
	const pages = opts.pages
		.filter((p) => p?.blob && p.blob.size > 0)
		.map((p) => ({
			blob: p.blob,
			ext: p.ext || 'jpg',
			descrambled: p.descrambled
		}));
	if (!pages.length) throw new Error('No pages to save offline');

	const db = await getDB();
	const entry: OfflineMangaChapter = {
		key,
		sourceId: opts.sourceId,
		mangaId: normalizeMangaId(opts.mangaId || opts.chapterId),
		chapterId: normalizeMangaId(opts.chapterId),
		mangaTitle: opts.mangaTitle || 'Manga',
		chapterTitle: opts.chapterTitle || 'Chapter',
		pages,
		savedAt: Date.now()
	};
	await db.put('mangaChapters', entry);
	cachePutManga(key, entry);
	return key;
}

export async function getOfflineMangaChapter(
	sourceId: string,
	chapterId: string,
	opts?: { mangaTitle?: string; mangaId?: string; chapterTitle?: string; allowDisk?: boolean }
): Promise<OfflineMangaChapter | null> {
	const raw = String(chapterId || '').trim();
	if (!raw) return null;

	const primaryKey = chapterKey(sourceId, raw);
	if (mangaChapterCache.has(primaryKey)) {
		const hit = mangaChapterCache.get(primaryKey);
		if (hit?.pages?.length) return hit;
		if (!opts?.allowDisk) return null;
	}

	if (opts?.allowDisk) {
		try {
			const { readMangaChapterFromDisk } = await import('$lib/utils/localFs');
			const disk = await readMangaChapterFromDisk({
				sourceId,
				chapterId: raw,
				mangaTitle: opts.mangaTitle,
				mangaId: opts.mangaId,
				chapterTitle: opts.chapterTitle
			});
			if (disk?.pages.length) {
				const entry: OfflineMangaChapter = {
					key: primaryKey,
					sourceId: disk.sourceId,
					mangaId: disk.mangaId,
					chapterId: disk.chapterId,
					mangaTitle: disk.mangaTitle,
					chapterTitle: disk.chapterTitle,
					pages: disk.pages,
					savedAt: Date.now()
				};
				cachePutManga(primaryKey, entry);
				return entry;
			}
		} catch (e) {
			console.warn('[offline] read manga chapter from disk', e);
		}
	}

	const db = await getDB();

	const candidates: string[] = [];
	const seen = new Set<string>();
	const add = (s: string) => {
		const t = String(s || '').trim();
		if (!t || seen.has(t)) return;
		seen.add(t);
		candidates.push(t);
		const n = normalizeMangaId(t);
		if (n && !seen.has(n)) {
			seen.add(n);
			candidates.push(n);
		}
	};
	add(raw);
	const seg = raw.split('/').filter(Boolean).pop();
	if (seg) add(seg);
	const noSlash = raw.replace(/^\/+/, '').replace(/\/+$/, '');
	if (noSlash) {
		add(noSlash);
		add('/' + noSlash);
	}

	for (const c of candidates) {
		const k = chapterKey(sourceId, c);
		try {
			const row = await db.get('mangaChapters', k);
			if (row?.pages?.length) {
				cachePutManga(k, row);
				cachePutManga(primaryKey, row);
				return row;
			}
		} catch {
		}
	}

	cachePutManga(primaryKey, null);
	return null;
}


export async function hasOfflineMangaChapter(
	sourceId: string,
	chapterId: string
): Promise<boolean> {
	const row = await getOfflineMangaChapter(sourceId, chapterId);
	return Boolean(row?.pages?.length);
}

export async function listOfflineMangaChapters(
	sourceId: string,
	mangaId: string
): Promise<OfflineMangaChapter[]> {
	const db = await getDB();
	const all = await db.getAll('mangaChapters');
	const mid = normalizeMangaId(mangaId);
	return all
		.filter((c) => c.sourceId === sourceId && sameManga(c.mangaId, mid))
		.sort(
			(a, b) =>
				chapterSortKey(a.chapterTitle, a.chapterId) -
				chapterSortKey(b.chapterTitle, b.chapterId)
		);
}

export async function listAllOfflineMangaChapters(): Promise<OfflineMangaChapter[]> {
	const db = await getDB();
	const all = await db.getAll('mangaChapters');
	return all.sort(
		(a, b) =>
			a.mangaTitle.localeCompare(b.mangaTitle) ||
			chapterSortKey(a.chapterTitle, a.chapterId) - chapterSortKey(b.chapterTitle, b.chapterId)
	);
}

export async function countOfflineMangaChapters(): Promise<number> {
	const db = await getDB();
	return db.count('mangaChapters');
}

export async function saveOfflineNovelChapter(opts: {
	sourceId: string;
	mangaId: string;
	chapterId: string;
	novelTitle: string;
	chapterTitle: string;
	content: string;
	pdfBlob?: Blob;
}): Promise<string> {
	const key = chapterKey(opts.sourceId, opts.chapterId);
	const content = String(opts.content || '').trim();
	if (!content) throw new Error('No novel content to save offline');

	const db = await getDB();
	const entry: OfflineNovelChapter = {
		key,
		sourceId: opts.sourceId,
		mangaId: normalizeMangaId(opts.mangaId || opts.chapterId),
		chapterId: normalizeMangaId(opts.chapterId),
		novelTitle: opts.novelTitle || 'Novel',
		chapterTitle: opts.chapterTitle || 'Chapter',
		content,
		pdfBlob: opts.pdfBlob,
		savedAt: Date.now()
	};
	await db.put('novelChapters', entry);
	cachePutNovel(key, entry);
	return key;
}

export async function getOfflineNovelChapter(
	sourceId: string,
	chapterId: string,
	opts?: { novelTitle?: string; chapterTitle?: string; allowDisk?: boolean }
): Promise<OfflineNovelChapter | null> {
	const raw = String(chapterId || '').trim();
	if (!raw) return null;

	const primaryKey = chapterKey(sourceId, raw);
	if (novelChapterCache.has(primaryKey)) {
		const hit = novelChapterCache.get(primaryKey);
		if (hit && String(hit.content || '').trim()) return hit;
		if (!opts?.allowDisk) return null;
	}

	if (opts?.allowDisk && opts.novelTitle) {
		try {
			const { readNovelChapterFromDisk } = await import('$lib/utils/localFs');
			const disk = await readNovelChapterFromDisk({
				sourceId,
				chapterId: raw,
				novelTitle: opts.novelTitle,
				chapterTitle: opts.chapterTitle
			});
			if (disk?.content.trim()) {
				const entry: OfflineNovelChapter = {
					key: primaryKey,
					sourceId: disk.sourceId,
					mangaId: disk.mangaId,
					chapterId: disk.chapterId,
					novelTitle: disk.novelTitle,
					chapterTitle: disk.chapterTitle,
					content: disk.content,
					savedAt: Date.now()
				};
				cachePutNovel(primaryKey, entry);
				return entry;
			}
		} catch (e) {
			console.warn('[offline] read novel chapter from disk', e);
		}
	}

	const db = await getDB();

	const candidates = new Set<string>();
	const add = (s: string) => {
		const t = String(s || '').trim();
		if (!t) return;
		candidates.add(t);
		candidates.add(normalizeMangaId(t));
		const noSlash = t.replace(/^\/+/, '').replace(/\/+$/, '');
		if (noSlash) {
			candidates.add(noSlash);
			candidates.add('/' + noSlash);
		}
	};
	add(raw);
	const seg = raw.split('/').filter(Boolean).pop();
	if (seg) add(seg);

	for (const c of candidates) {
		const k = chapterKey(sourceId, c);
		const row = await db.get('novelChapters', k);
		if (row && String(row.content || '').trim()) {
			cachePutNovel(k, row);
			cachePutNovel(primaryKey, row);
			return row;
		}
	}

	try {
		const all = await db.getAll('novelChapters');
		const src = String(sourceId);
		const needle = normalizeMangaId(raw).toLowerCase();
		const needleSeg = (seg || '').toLowerCase();
		for (const row of all) {
			if (row.sourceId !== src || !String(row.content || '').trim()) continue;
			const id = normalizeMangaId(row.chapterId).toLowerCase();
			if (id === needle || (needleSeg && (id.endsWith('/' + needleSeg) || id.endsWith(needleSeg))) || (needle && (id.endsWith(needle) || needle.endsWith(id)))) {
				cachePutNovel(primaryKey, row);
				return row;
			}
		}
	} catch {
		/* ignore */
	}
	cachePutNovel(primaryKey, null);
	return null;
}


export async function hasOfflineNovelChapter(
	sourceId: string,
	chapterId: string
): Promise<boolean> {
	const row = await getOfflineNovelChapter(sourceId, chapterId);
	return Boolean(row?.content);
}

export async function listOfflineNovelChapters(
	sourceId: string,
	mangaId: string
): Promise<OfflineNovelChapter[]> {
	const db = await getDB();
	const all = await db.getAll('novelChapters');
	const mid = normalizeMangaId(mangaId);
	return all
		.filter((c) => c.sourceId === sourceId && sameManga(c.mangaId, mid))
		.sort(
			(a, b) =>
				chapterSortKey(a.chapterTitle, a.chapterId) -
				chapterSortKey(b.chapterTitle, b.chapterId)
		);
}

export async function saveOfflineAnimeEpisode(
	episode: Omit<OfflineAnimeEpisode, 'key' | 'savedAt'>
): Promise<void> {
	const hasVideoBlob = Boolean(episode.video?.size);
	const hasDiskFile = Boolean(episode.fileHandle && episode.targetDirHandle && episode.fileName);
	if (!hasVideoBlob && !hasDiskFile) {
		throw new Error('No video file or disk handle to save offline');
	}
	const db = await getDB();
	const entry: OfflineAnimeEpisode = {
		...episode,
		key: chapterKey(episode.sourceId, episode.episodeId),
		animeId: normalizeMangaId(episode.animeId),
		episodeId: normalizeMangaId(episode.episodeId),
		savedAt: Date.now()
	};
	await db.put('animeEpisodes', entry);
	notifyOfflineAnimeEpisodesChanged();
}

export async function getOfflineAnimeEpisode(
	sourceId: string,
	episodeId: string
): Promise<OfflineAnimeEpisode | null> {
	const db = await getDB();
	const raw = String(episodeId || '').trim();
	if (!raw) return null;
	const candidates = new Set([
		raw,
		normalizeMangaId(raw),
		raw.replace(/^\/+/, '').replace(/\/+$/, '')
	]);
	const segment = raw.split('/').filter(Boolean).pop();
	if (segment) candidates.add(segment);
	for (const candidate of candidates) {
		const item = await db.get('animeEpisodes', chapterKey(sourceId, candidate));
		if (item) return item;
	}
	return null;
}

export async function listOfflineAnimeEpisodes(
	sourceId: string,
	animeId: string
): Promise<OfflineAnimeEpisode[]> {
	const db = await getDB();
	const normalizedId = normalizeMangaId(animeId);
	const items = await db.getAllFromIndex(
		'animeEpisodes',
		'by-anime',
		IDBKeyRange.only(normalizedId)
	);
	return items
		.filter(
			(episode) => episode.sourceId === sourceId && sameManga(episode.animeId, normalizedId)
		)
		.sort((left, right) => left.episodeNumber - right.episodeNumber);
}

export async function listAllOfflineAnimeEpisodes(): Promise<OfflineAnimeEpisode[]> {
	const db = await getDB();
	return (await db.getAll('animeEpisodes')).sort((left, right) => right.savedAt - left.savedAt);
}

export async function deleteOfflineAnimeEpisode(
	sourceId: string,
	episodeId: string
): Promise<void> {
	const db = await getDB();
	const candidates = new Set([chapterKey(sourceId, episodeId)]);
	const segment = String(episodeId).split('/').filter(Boolean).pop();
	if (segment) candidates.add(chapterKey(sourceId, segment));
	const entries = await Promise.all(
		Array.from(candidates, (key) => db.get('animeEpisodes', key))
	);
	for (const entry of entries) {
		if (!entry?.targetDirHandle || !entry.fileName) continue;
		try {
			await entry.targetDirHandle.removeEntry(entry.fileName);
		} catch (error) {
			if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
		}
	}
	await Promise.all(Array.from(candidates, (key) => db.delete('animeEpisodes', key)));
	notifyOfflineAnimeEpisodesChanged();
}


export async function deleteOfflineChapter(
	sourceId: string,
	chapterId: string,
	isNovel?: boolean
): Promise<void> {
	const db = await getDB();
	const key = chapterKey(sourceId, chapterId);
	if (isNovel) {
		await db.delete('novelChapters', key);
		novelChapterCache.delete(key);
	} else {
		await db.delete('mangaChapters', key);
		mangaChapterCache.delete(key);
	}
}

export async function deleteOfflineChaptersForManga(
	sourceId: string,
	mangaId: string
): Promise<void> {
	const normalizedMangaId = normalizeMangaId(mangaId);
	if (!normalizedMangaId) return;

	const db = await getDB();
	const tx = db.transaction(['mangaChapters', 'novelChapters'], 'readwrite');
	const mangaStore = tx.objectStore('mangaChapters');
	const novelStore = tx.objectStore('novelChapters');
	const rawMangaId = String(mangaId || '').trim();
	const unprefixedMangaId = normalizedMangaId.replace(/^\/+/, '');
	const mangaIds = new Set([
		rawMangaId,
		normalizedMangaId,
		rawMangaId.replace(/^\/+/, '').replace(/\/+$/, ''),
		unprefixedMangaId,
		`${unprefixedMangaId}/`,
		`/${unprefixedMangaId}/`
	]);
	mangaIds.delete('');
	const keyPrefix = `${sourceId}::`;
	const collectKeys = async (store: typeof mangaStore | typeof novelStore) => {
		const index = store.index('by-manga');
		const keys = await Promise.all(
			Array.from(mangaIds, (id) => index.getAllKeys(IDBKeyRange.only(id)))
		);
		return [...new Set(keys.flat().filter((key) => String(key).startsWith(keyPrefix)))];
	};
	const [mangaKeys, novelKeys] = await Promise.all([
		collectKeys(mangaStore),
		collectKeys(novelStore)
	]);
	await Promise.all([
		...mangaKeys.map((key) => mangaStore.delete(key)),
		...novelKeys.map((key) => novelStore.delete(key))
	]);
	await tx.done;
	clearOfflineChapterMemoryCache();
	notifyOfflineAnimeEpisodesChanged();
}

export async function clearOfflineChapters(): Promise<void> {
	const db = await getDB();
	const tx = db.transaction(['mangaChapters', 'novelChapters', 'animeEpisodes'], 'readwrite');
	await Promise.all([
		tx.objectStore('mangaChapters').clear(),
		tx.objectStore('novelChapters').clear(),
		tx.objectStore('animeEpisodes').clear()
	]);
	await tx.done;
	clearOfflineChapterMemoryCache();
}

export function mangaPagesToObjectUrls(chapter: OfflineMangaChapter): string[] {
	return chapter.pages.map((p) => URL.createObjectURL(p.blob));
}

export async function getFirstOfflineChapterHref(
	sourceId: string,
	mangaId: string,
	isNovel: boolean
): Promise<string | null> {
	if (isNovel) {
		const list = await listOfflineNovelChapters(sourceId, mangaId);
		if (!list.length) return null;
		return chapterHref(sourceId, list[0].chapterId, true);
	}
	const list = await listOfflineMangaChapters(sourceId, mangaId);
	if (!list.length) return null;
	return chapterHref(sourceId, list[0].chapterId, false);
}

export async function countOfflineChapters(
	sourceId: string,
	mangaId: string,
	isNovel: boolean
): Promise<number> {
	if (isNovel) return (await listOfflineNovelChapters(sourceId, mangaId)).length;
	return (await listOfflineMangaChapters(sourceId, mangaId)).length;
}