import { env } from '$env/dynamic/private';
import type { Manga, MangaDetails } from '$lib/server/sources/types';
import type {
	Anime,
	AnimeDetails,
	AnimeStreamSource
} from '$lib/server/sources/types-anime';
import type { MovieStream, MovieTitle } from '$lib/server/sources/types-movie';
import type { SourceMeta } from '$lib/server/sources/types';
import {
	isWorkerAnimeSource,
	isWorkerSource,
	WORKER_ANIME_SOURCE_IDS,
	WORKER_NOVEL_SOURCE_IDS,
	WORKER_MOVIE_SOURCE_IDS,
	isWorkerMovieSource
} from '$lib/server/workerSourceIds';

const MOVIE_SOURCE_LIST_CACHE_MS = 60_000;
let cachedMovieSourceList: {
	sources: Array<{ id: string; name: string; meta?: SourceMeta }>;
	expiresAt: number;
} | null = null;
let pendingMovieSourceList: Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> | null = null;

function baseUrl(sourceId?: string, forceScraper = false): string {
	const workerSet = sourceId
		? isWorkerSource(sourceId) ||
			isWorkerAnimeSource(sourceId) ||
			isWorkerMovieSource(sourceId)
		: false;
	const u = workerSet && !forceScraper
		? env.WORKER_SCRAPER_URL ||
			(typeof process !== 'undefined' ? process.env?.WORKER_SCRAPER_URL : '') ||
			'http://127.0.0.1:8787'
		: env.SCRAPER_BASE_URL ||
			(typeof process !== 'undefined' ? process.env?.SCRAPER_BASE_URL : '') ||
			'http://localhost:3000';
	return String(u).replace(/\/$/, '');
}

function workerBaseUrl(): string {
	const u =
		env.WORKER_SCRAPER_URL ||
		(typeof process !== 'undefined' ? process.env?.WORKER_SCRAPER_URL : '') ||
		'http://127.0.0.1:8787';
	return String(u).replace(/\/$/, '');
}

async function fetchJsonArray<T>(url: string): Promise<T[]> {
	if (!url) throw new Error('WORKER_SCRAPER_URL is not configured');
	const headers: Record<string, string> = { Accept: 'application/json' };
	const key = apiKey();
	if (key) headers['x-api-key'] = key;
	const res = await fetch(url, { headers });
	if (!res.ok) throw new Error(`Worker ${res.status} ${url}`);
	return (await res.json()) as T[];
}

function apiKey(): string {
	return (
		env.SCRAPER_API_KEY ||
		(typeof process !== 'undefined' ? process.env?.SCRAPER_API_KEY : '') ||
		''
	);
}

async function scraperFetch<T>(
	path: string,
	sourceId?: string,
	forceScraper = false
): Promise<T> {
	const url = `${baseUrl(sourceId, forceScraper)}${path.startsWith('/') ? path : '/' + path}`;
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

function isCloudflareChallenge(error: unknown): boolean {
	return (
		error instanceof Error &&
		/Cloudflare(?:\/StackProtect)? challenge|challenge detected|Still blocked after Byparr|fetchWithCf failed (?:403|503)/i.test(
			error.message
		)
	);
}

async function withWorkerAnimeFallback<T>(
	sourceId: string,
	workerRequest: () => Promise<T>,
	scraperRequest: () => Promise<T>
): Promise<T> {
	if (!isWorkerAnimeSource(sourceId)) return scraperRequest();

	try {
		return await workerRequest();
	} catch (error) {
		if (!isCloudflareChallenge(error)) throw error;
		console.warn(
			`[Anime Source] ${sourceId} blocked in Worker; retrying through scraper:`,
			error
		);
		return scraperRequest();
	}
}

async function withWorkerMovieFallback<T>(
	sourceId: string,
	workerRequest: () => Promise<T>,
	scraperRequest: () => Promise<T>
): Promise<T> {
	if (!isWorkerMovieSource(sourceId)) return scraperRequest();

	try {
		return await workerRequest();
	} catch (error) {
		if (!isCloudflareChallenge(error)) throw error;
		console.warn(
			`[Movie Source] ${sourceId} blocked in Worker; retrying through scraper:`,
			error
		);
		return scraperRequest();
	}
}

// ── Public API ──────────────────────────────────────────────────────────────

export async function remoteSourceList(): Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> {
	let sources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		sources = await scraperFetch<Array<{ id: string; name: string; meta?: SourceMeta }>>('/sources');
	} catch (error) {
		console.warn('[Source Catalog] scraper list unavailable:', error);
	}
	let workerSources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		workerSources = await fetchJsonArray(`${workerBaseUrl()}/sources`);
	} catch (error) {
		console.warn('[Source Catalog] worker list unavailable:', error);
	}
	const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
	const combined = [
		...sources,
		...workerSources.filter((source) => !knownIds.has(source.id.toLowerCase()))
	];
	if (combined.length === 0) {
		throw new Error('No manga sources could be loaded from the scraper or worker.');
	}
	return combined;
}

export async function remoteAnimeSourceList(): Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> {
	let sources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		sources = await scraperFetch<Array<{ id: string; name: string; meta?: SourceMeta }>>('/anime/sources');
	} catch (error) {
		console.warn('[Anime Sources] scraper list unavailable:', error);
	}
	let workerSources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		workerSources = await fetchJsonArray(`${workerBaseUrl()}/anime/sources`);
	} catch (error) {
		console.warn('[Anime Sources] worker list unavailable:', error);
	}
	const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
	const combined = [
		...sources,
		...workerSources.filter((source) => !knownIds.has(source.id.toLowerCase()))
	];
	if (combined.length === 0) {
		throw new Error('No anime sources could be loaded from the scraper or worker.');
	}
	return combined;
}

export async function remoteNovelSourceList(): Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> {
	let sources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		sources = await scraperFetch<Array<{ id: string; name: string; meta?: SourceMeta }>>('/novel/sources');
	} catch (error) {
		console.warn('[Novel Sources] scraper list unavailable:', error);
	}
	let workerSources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		workerSources = await fetchJsonArray(`${workerBaseUrl()}/novel/sources`);
	} catch (error) {
		console.warn('[Novel Sources] worker list unavailable:', error);
	}
	const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
	const combined = [
		...sources,
		...workerSources.filter((source) => !knownIds.has(source.id.toLowerCase()))
	];
	if (combined.length === 0) {
		throw new Error('No novel sources could be loaded from the scraper or worker.');
	}
	return combined;
}

export async function remoteMovieSourceList(): Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> {
	if (cachedMovieSourceList && cachedMovieSourceList.expiresAt > Date.now()) {
		return cachedMovieSourceList.sources;
	}
	if (pendingMovieSourceList) return pendingMovieSourceList;

	pendingMovieSourceList = (async () => {
		let sources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
		let scraperAvailable = false;
		try {
			sources = await scraperFetch<Array<{ id: string; name: string; meta?: SourceMeta }>>('/movie/sources');
			if (sources.length === 0) throw new Error('Scraper returned an empty movie source list.');
			scraperAvailable = true;
		} catch (error) {
			console.warn('[Movie Sources] scraper list unavailable:', error);
		}
		let workerSources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
		try {
			workerSources = await fetchJsonArray(`${workerBaseUrl()}/movie/sources`);
		} catch (error) {
			console.warn('[Movie Sources] worker list unavailable:', error);
		}
		const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
		const combined = [
			...sources,
			...workerSources.filter((source) => !knownIds.has(source.id.toLowerCase()))
		];
		if (combined.length === 0) {
			throw new Error('No movie sources could be loaded from the scraper or worker.');
		}

		if (scraperAvailable) {
			cachedMovieSourceList = {
				sources: combined,
				expiresAt: Date.now() + MOVIE_SOURCE_LIST_CACHE_MS
			};
		}
		return combined;
	})();

	try {
		return await pendingMovieSourceList;
	} finally {
		pendingMovieSourceList = null;
	}
}

export async function remoteLatestMovies(
	sourceId: string,
	page = 1
): Promise<MovieTitle[]> {
	return scraperFetch(
		`/movie/${encodeURIComponent(sourceId)}/latest?${new URLSearchParams({ page: String(page) })}`,
		sourceId
	);
}

export async function remoteSearchMovies(
	sourceId: string,
	query: string,
	page = 1
): Promise<MovieTitle[]> {
	const params = new URLSearchParams({ q: query, page: String(page) });
	return scraperFetch(
		`/movie/${encodeURIComponent(sourceId)}/search?${params.toString()}`,
		sourceId
	);
}

export async function remoteMovieDetails(
	sourceId: string,
	movieId: string
): Promise<MovieTitle> {
	return scraperFetch(
		`/movie/${encodeURIComponent(sourceId)}/detail/${encodePathId(movieId)}`,
		sourceId
	);
}

export async function remoteMovieStreams(
	sourceId: string,
	movieId: string
): Promise<MovieStream[]> {
	return scraperFetch(
		`/movie/${encodeURIComponent(sourceId)}/streams/${encodePathId(movieId)}`,
		sourceId
	);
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
	const path = `/anime/${encodeURIComponent(sourceId)}/latest?${params.toString()}`;
	const data = await withWorkerAnimeFallback(
		sourceId,
		() => scraperFetch<Anime[]>(path, sourceId),
		() => scraperFetch<Anime[]>(path, sourceId, true)
	);
	return data.map((item) => ({ ...item, sourceId: item.sourceId || sourceId }));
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
	const path = `/anime/${encodeURIComponent(sourceId)}/search?${params.toString()}`;
	const data = await withWorkerAnimeFallback(
		sourceId,
		() => scraperFetch<Anime[]>(path, sourceId),
		() => scraperFetch<Anime[]>(path, sourceId, true)
	);
	return data.map((item) => ({ ...item, sourceId: item.sourceId || sourceId }));
}

export async function remoteAnimeDetails(
	sourceId: string,
	animeId: string
): Promise<AnimeDetails> {
	const id = encodePathId(animeId);
	const path = `/anime/${encodeURIComponent(sourceId)}/series/${id}`;
	const details = await withWorkerAnimeFallback(
		sourceId,
		() => scraperFetch<AnimeDetails>(path, sourceId),
		() => scraperFetch<AnimeDetails>(path, sourceId, true)
	);
	return { ...details, sourceId: details.sourceId || sourceId };
}

export async function remoteEpisodeStreams(
	sourceId: string,
	episodeId: string,
	options: { resolveEmbeds?: boolean } = {}
): Promise<AnimeStreamSource[]> {
	const id = encodePathId(episodeId);
	const resolveParam = options.resolveEmbeds ? '?resolveEmbeds=1' : '';

	return scraperFetch<AnimeStreamSource[]>(
		`/anime/${encodeURIComponent(sourceId)}/episode/${id}${resolveParam}`,
		sourceId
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
	const data = await scraperFetch<Manga[]>(
		`/${encodeURIComponent(sourceId)}/latest?${params}`,
		sourceId
	);
	return data.map((item) => ({ ...item, sourceId: item.sourceId || sourceId }));
}

export async function remoteMangaDetails(
	sourceId: string,
	mangaId: string,
	lang = 'all'
): Promise<MangaDetails> {
	const id = mangaId.replace(/^\/+/, '');
	return scraperFetch(
		`/${encodeURIComponent(sourceId)}/series/${id}?lang=${encodeURIComponent(lang)}`,
		sourceId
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
	return scraperFetch(`/${encodeURIComponent(sourceId)}/chapter/${id}`, sourceId);
}

export async function remoteMangaFromChapter(
	sourceId: string,
	chapterId: string
): Promise<string | null> {
	const chapter = chapterId.startsWith('/') ? chapterId : `/${chapterId.replace(/^\/+/, '')}`;
	try {
		const data = await scraperFetch<{ mangaId: string | null }>(
			`/${encodeURIComponent(sourceId)}/manga-from-chapter?chapter=${encodeURIComponent(chapter)}`,
			sourceId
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
	return scraperFetch<NovelChapterPayload>(
		`/${encodeURIComponent(sourceId)}/novel-chapter/${pathId}`,
		sourceId
	);
}

export {
	isWorkerAnimeSource,
	isWorkerSource,
	WORKER_ANIME_SOURCE_IDS,
	WORKER_NOVEL_SOURCE_IDS,
	WORKER_SOURCE_IDS,
	isWorkerMovieSource,
	WORKER_MOVIE_SOURCE_IDS
} from '$lib/server/workerSourceIds';
