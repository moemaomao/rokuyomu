import { env } from '$env/dynamic/private';
import type { Manga, MangaDetails } from '$lib/server/sources/types';
import type {
	Anime,
	AnimeDetails,
	AnimeStreamSource
} from '$lib/server/sources/types-anime';
import {
	WORKER_ANIME_SOURCE_IDS,
	WORKER_SOURCE_IDS
} from '$lib/server/workerSourceIds';
function baseUrl(): string {
	const u =
		env.SCRAPER_BASE_URL ||
		(typeof process !== 'undefined' ? process.env?.SCRAPER_BASE_URL : '') ||
		'http://localhost:3000';
	return String(u).replace(/\/$/, '');
}

function apiKey(): string {
	return (
		env.SCRAPER_API_KEY ||
		(typeof process !== 'undefined' ? process.env?.SCRAPER_API_KEY : '') ||
		''
	);
}

async function workerSourceFetch<T>(sourceId: string, path: string): Promise<T> {
	const id = sourceId.toLowerCase();
	if (!WORKER_SOURCE_IDS.has(id) && !WORKER_ANIME_SOURCE_IDS.has(id)) {
		return scraperFetch<T>(path);
	}

	const workerUrl =
		env.WORKER_SOURCES_URL ||
		(typeof process !== 'undefined' ? process.env?.WORKER_SOURCES_URL : '') ||
		'';
	if (!workerUrl) {
		throw new Error(
			`WORKER_SOURCES_URL is not configured for worker source "${sourceId}"`
		);
	}

	const url = `${workerUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : '/' + path}`;
	const headers: Record<string, string> = { Accept: 'application/json' };
	const key = apiKey();
	if (key) headers['x-api-key'] = key;
	const res = await fetch(url, { headers });
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`Worker source ${res.status} ${url}: ${text || res.statusText}`);
	}
	return (await res.json()) as T;
}

async function scraperFetch<T>(path: string): Promise<T> {
	const url = `${baseUrl()}${path.startsWith('/') ? path : '/' + path}`;
	const headers: Record<string, string> = { Accept: 'application/json' };
	const key = apiKey();
	if (key) headers['x-api-key'] = key;
	const res = await fetch(url, { headers });
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`Scraper ${res.status} ${url}: ${text || res.statusText}`);
	}
	return (await res.json()) as T;
}

function encodePathId(id: string): string {
	return id
		.split('/')
		.filter(Boolean)
		.map(encodeURIComponent)
		.join('/');
}


// ── Public API ──────────────────────────────────────────────────────────────

export async function remoteSourceList(): Promise<Array<{ id: string; name: string }>> {
	return scraperFetch('/sources');
}

export async function remoteAnimeSourceList(): Promise<Array<{ id: string; name: string }>> {
	return scraperFetch<Array<{ id: string; name: string }>>('/anime/sources');
}

export async function remoteLatestAnime(
	sourceId: string,
	page: number,
	opts: { type?: string } = {}
): Promise<Anime[]> {
	const params = new URLSearchParams({
		page: String(page),
		type: opts.type || 'all'
	});
	return workerSourceFetch(
		sourceId,
		`/anime/${encodeURIComponent(sourceId)}/latest?${params.toString()}`
	);
}

export async function remoteSearchAnime(
	sourceId: string,
	query: string,
	opts: { page?: number; type?: string } = {}
): Promise<Anime[]> {
	const params = new URLSearchParams({
		q: query,
		page: String(opts.page || 1),
		type: opts.type || 'all'
	});
	return workerSourceFetch(
		sourceId,
		`/anime/${encodeURIComponent(sourceId)}/search?${params.toString()}`
	);
}

export async function remoteAnimeDetails(
	sourceId: string,
	animeId: string
): Promise<AnimeDetails> {
	const id = encodePathId(animeId);
	return workerSourceFetch(
		sourceId,
		`/anime/${encodeURIComponent(sourceId)}/series/${id}`
	);
}

export async function remoteEpisodeStreams(
	sourceId: string,
	episodeId: string,
	options: { resolveEmbeds?: boolean } = {}
): Promise<AnimeStreamSource[]> {
	const id = encodePathId(episodeId);
	const resolveParam = options.resolveEmbeds ? '?resolveEmbeds=1' : '';
	return workerSourceFetch(
		sourceId,
		`/anime/${encodeURIComponent(sourceId)}/episode/${id}${resolveParam}`
	);
}

export async function remoteLatest(
	sourceId: string,
	page: number,
	opts: { lang?: string; type?: string; q?: string } = {}
): Promise<Manga[]> {
	const params = new URLSearchParams({
		page: String(page),
		lang: opts.lang || 'all',
		type: opts.type || 'all'
	});
	if (opts.q?.trim()) params.set('q', opts.q.trim());
	return workerSourceFetch(
		sourceId,
		`/${encodeURIComponent(sourceId)}/latest?${params.toString()}`
	);
}

export async function remoteMangaDetails(
	sourceId: string,
	mangaId: string,
	lang = 'all'
): Promise<MangaDetails> {
	const id = mangaId.replace(/^\/+/, '');
	return workerSourceFetch(
		sourceId,
		`/${encodeURIComponent(sourceId)}/series/${id}?lang=${encodeURIComponent(lang)}`
	);
}

export function getSeriesMetadata(
	description?: string,
	authors: string[] = [],
	type = ''
): { author: string; artist: string; type: string } {
	const metadata: Record<string, string> = {};
	for (const line of String(description || '').split(/\n+/)) {
		const match = line.match(/^\s*([^:]+):\s*(.+)\s*$/);
		if (match) metadata[match[1].trim().toLowerCase()] = match[2].trim();
	}

	return {
		author: metadata.author || authors[0] || '',
		artist: metadata.artist || metadata.artists || authors.join(', '),
		type: metadata.type || type
	};
}

export async function remoteChapterPages(sourceId: string, chapterId: string): Promise<string[]> {
	const id = chapterId.replace(/^\/+/, '');
	return workerSourceFetch(
		sourceId,
		`/${encodeURIComponent(sourceId)}/chapter/${id}`
	);
}

export async function remoteMangaFromChapter(
	sourceId: string,
	chapterId: string
): Promise<string | null> {
	const chapter = chapterId.startsWith('/') ? chapterId : `/${chapterId.replace(/^\/+/, '')}`;
	try {
		const data = await workerSourceFetch<{ mangaId: string | null }>(
			sourceId,
			`/${encodeURIComponent(sourceId)}/manga-from-chapter?chapter=${encodeURIComponent(chapter)}`
		);
		return data?.mangaId || null;
	} catch {
		return null;
	}
}

export type NovelChapterPayload = {
	title: string;
	content: string;
	prevChapterId?: string | null;
	nextChapterId?: string | null;
	novelId?: string | null;
	novelInfo?: {
		title?: string;
		id?: string;
		cover?: string;
		author?: string;
		artist?: string;
		type?: string;
		description?: string;
		genres?: string[];
		authors?: string[];
	} | null;
	chapters?: { id: string; title: string; number?: number }[];
	currentChapter?: { id: string; title?: string } | null;
	prevChapter?: { id: string } | null;
	nextChapter?: { id: string } | null;
};

export async function remoteNovelChapter(
	sourceId: string,
	chapterId: string
): Promise<NovelChapterPayload> {
	const id = chapterId.startsWith('/') ? chapterId : `/${chapterId.replace(/^\/+/, '')}`;
	const pathId = id.replace(/^\/+/, '');
	return workerSourceFetch<NovelChapterPayload>(
		sourceId,
		`/${encodeURIComponent(sourceId)}/novel-chapter/${pathId}`
	);
}

