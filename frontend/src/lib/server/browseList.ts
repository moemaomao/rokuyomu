import { getCached } from '$lib/server/cache';
import {
	fallbackBrowseList,
	listToBackupItems,
	saveSourceBackup
} from '$lib/server/backupMeta';
import { parseUpdatedAt, syntheticUpdatedAt } from '$lib/server/parseUpdatedAt';
import { remoteLatest } from '$lib/server/scraperClient';
import type { Manga } from '$lib/server/sources/types';

const LOAD_TIMEOUT_MS = 12_000;
const LIST_CACHE_TTL = 60 * 30;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error('load_timeout')), ms);
		promise
			.then((value) => {
				clearTimeout(timeout);
				resolve(value);
			})
			.catch((error) => {
				clearTimeout(timeout);
				reject(error);
			});
	});
}

function ensureUpdatedAt(manga: Manga, page: number, index: number): Manga {
	const fromField = parseUpdatedAt(manga.updatedAt);
	if (fromField > 0) return { ...manga, updatedAt: fromField };

	const alternate = manga as Manga & {
		date?: string;
		updated?: string;
		upload_date?: number;
	};
	const fromAlternate =
		parseUpdatedAt(alternate.date) ||
		parseUpdatedAt(alternate.updated) ||
		parseUpdatedAt(alternate.upload_date);

	if (fromAlternate > 0) return { ...manga, updatedAt: fromAlternate };
	return { ...manga, updatedAt: syntheticUpdatedAt(page, index) };
}

function normalizeTitle(title: string): string {
	return String(title || '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, '')
		.replace(/\s+/g, ' ')
		.trim();
}

export function dedupeSourceList(mangas: Manga[]): Manga[] {
	const seenIds = new Set<string>();
	const seenTitles = new Set<string>();

	return mangas.filter((manga) => {
		const idKey = `${manga.sourceId ?? ''}:${manga.id}`;
		if (seenIds.has(idKey)) return false;
		seenIds.add(idKey);

		const titleKey = `${(manga.sourceId ?? '').toLowerCase()}:${normalizeTitle(manga.title)}`;
		if (seenTitles.has(titleKey)) return false;
		seenTitles.add(titleKey);
		return true;
	});
}

export async function fetchSourceList(
	id: string,
	page: number,
	query: string,
	lang: string,
	type: string,
	kv?: KVNamespace | null,
	limit = 6,
	throwOnError = false
): Promise<Manga[]> {
	const q = query.trim();
	const normalizedLang = (lang || 'all').toLowerCase();
	const normalizedType = (type || 'all').toLowerCase();
	const cacheKey = `browse:${id}:p${page}:q${q}:l${normalizedLang}:t${normalizedType}:lim${limit}`;

	try {
		return await getCached(
			cacheKey,
			async () => {
				const result = await withTimeout(
					remoteLatest(id, page, { lang: normalizedLang, type: normalizedType, q }),
					LOAD_TIMEOUT_MS
				);
				const list = Array.isArray(result) ? result : [];
				const mapped = list.slice(0, limit).map((manga, index) =>
					ensureUpdatedAt({ ...manga, sourceId: manga.sourceId || id }, page, index)
				);

				if (page === 1 && !q && kv && mapped.length > 0) {
					saveSourceBackup(id, listToBackupItems(mapped, id), kv).catch(() => {});
				}

				return mapped;
			},
			LIST_CACHE_TTL,
			kv
		);
	} catch (error) {
		console.error(`[Browse] ${id} failed:`, error);
		const fallback = await fallbackBrowseList(id, kv, limit);
		if (fallback.length) {
			console.warn(`[Browse] ${id} using backup (${fallback.length} items)`);
			return fallback;
		}
		if (id === 'mangadex') return [];
		if (throwOnError) throw error;
		return [];
	}
}
