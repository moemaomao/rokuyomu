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
	getWorkerAnimeSource,
	getWorkerSource,
	isWorkerAnimeSource,
	isWorkerSource,
	WORKER_ANIME_SOURCE_IDS,
	WORKER_NOVEL_SOURCE_IDS
} from '$lib/server/workerSources';
import {
	getWorkerMovieSource,
	getWorkerMovieSourceList,
	isWorkerMovieSource
} from '$lib/server/workerSources/movie';

const MOVIE_SOURCE_LIST_CACHE_MS = 60_000;
let cachedMovieSourceList: {
	sources: Array<{ id: string; name: string; meta?: SourceMeta }>;
	expiresAt: number;
} | null = null;
let pendingMovieSourceList: Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> | null = null;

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

function isCloudflareChallenge(error: unknown): boolean {
	return (
		error instanceof Error &&
		/Cloudflare(?:\/StackProtect)? challenge|challenge detected|Still blocked after Byparr/i.test(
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
	return scraperFetch('/sources');
}

export async function remoteAnimeSourceList(): Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> {
	let sources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		sources = await scraperFetch<Array<{ id: string; name: string; meta?: SourceMeta }>>('/anime/sources');
	} catch (error) {
		console.warn('[Anime Sources] scraper list unavailable; using worker sources:', error);
	}
	const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
	const workerSourceIds = [...WORKER_ANIME_SOURCE_IDS].filter(
		(id) => !knownIds.has(id.toLowerCase())
	);
	const workerOnlySources = (
		await Promise.all(
			workerSourceIds.map(async (id) => {
				try {
					const source = await getWorkerAnimeSource(id);
					return { id, name: source.name, meta: source.meta };
				} catch (error) {
					console.error(`[Anime Sources] worker source ${id} failed to load:`, error);
					return null;
				}
			})
		)
	).filter((source): source is { id: string; name: string; meta?: SourceMeta } => source !== null);
	if (sources.length === 0 && workerOnlySources.length === 0) {
		throw new Error('No anime sources could be loaded from the scraper or worker.');
	}
	return [...sources, ...workerOnlySources];
}

export async function remoteNovelSourceList(): Promise<Array<{ id: string; name: string; meta?: SourceMeta }>> {
	let sources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	try {
		sources = await scraperFetch<Array<{ id: string; name: string; meta?: SourceMeta }>>('/novel/sources');
	} catch (error) {
		console.warn('[Novel Sources] scraper list unavailable; using worker sources:', error);
	}

	const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
	const workerOnlySources = (
		await Promise.all(
			[...WORKER_NOVEL_SOURCE_IDS]
				.filter((id) => !knownIds.has(id.toLowerCase()))
				.map(async (id) => {
					try {
						const source = await getWorkerSource(id);
						return { id, name: source.name, meta: source.meta };
					} catch (error) {
						console.error(`[Novel Sources] worker source ${id} failed to load:`, error);
						return null;
					}
				})
		)
	).filter((source): source is { id: string; name: string; meta?: SourceMeta } => source !== null);

	if (sources.length === 0 && workerOnlySources.length === 0) {
		throw new Error('No novel sources could be loaded from the scraper or worker.');
	}
	return [...sources, ...workerOnlySources];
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
			if (cachedMovieSourceList) {
				console.warn('[Movie Sources] scraper list unavailable; using cached sources:', error);
				return cachedMovieSourceList.sources;
			}
			console.warn('[Movie Sources] scraper list unavailable; using worker sources:', error);
		}

		const knownIds = new Set(sources.map((source) => source.id.toLowerCase()));
		const workerSources = (await getWorkerMovieSourceList()).filter(
			(source) => !knownIds.has(source.id.toLowerCase())
		);
		const combined = [...sources, ...workerSources];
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
	return withWorkerMovieFallback(
		sourceId,
		async () => (await getWorkerMovieSource(sourceId)).latest(page),
		() =>
			scraperFetch(
				`/movie/${encodeURIComponent(sourceId)}/latest?${new URLSearchParams({ page: String(page) })}`
			)
	);
}

export async function remoteSearchMovies(
	sourceId: string,
	query: string,
	page = 1
): Promise<MovieTitle[]> {
	const params = new URLSearchParams({ q: query, page: String(page) });
	return withWorkerMovieFallback(
		sourceId,
		async () => (await getWorkerMovieSource(sourceId)).search(query, page),
		() =>
			scraperFetch(
				`/movie/${encodeURIComponent(sourceId)}/search?${params.toString()}`
			)
	);
}

export async function remoteMovieDetails(
	sourceId: string,
	movieId: string
): Promise<MovieTitle> {
	return withWorkerMovieFallback(
		sourceId,
		async () => (await getWorkerMovieSource(sourceId)).detail(movieId),
		() =>
			scraperFetch(
				`/movie/${encodeURIComponent(sourceId)}/detail/${encodePathId(movieId)}`
			)
	);
}

export async function remoteMovieStreams(
	sourceId: string,
	movieId: string
): Promise<MovieStream[]> {
	return withWorkerMovieFallback(
		sourceId,
		async () => (await getWorkerMovieSource(sourceId)).streams?.(movieId) || [],
		() =>
			scraperFetch(
				`/movie/${encodeURIComponent(sourceId)}/streams/${encodePathId(movieId)}`
			)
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
	return withWorkerAnimeFallback(
		sourceId,
		async () => {
			const source = await getWorkerAnimeSource(sourceId);
			const anime = await source.getLatestAnime(page, opts);
			return anime.map((item) => ({
				...item,
				sourceId: item.sourceId || sourceId
			}));
		},
		() =>
			scraperFetch(
				`/anime/${encodeURIComponent(sourceId)}/latest?${params.toString()}`
			)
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
	return withWorkerAnimeFallback(
		sourceId,
		async () => {
			const source = await getWorkerAnimeSource(sourceId);
			const anime = await source.searchAnime(query, opts);
			return anime.map((item) => ({
				...item,
				sourceId: item.sourceId || sourceId
			}));
		},
		() =>
			scraperFetch(
				`/anime/${encodeURIComponent(sourceId)}/search?${params.toString()}`
			)
	);
}

export async function remoteAnimeDetails(
	sourceId: string,
	animeId: string
): Promise<AnimeDetails> {
	const id = encodePathId(animeId);
	return withWorkerAnimeFallback(
		sourceId,
		async () => {
			const source = await getWorkerAnimeSource(sourceId);
			const details = await source.getAnimeDetails(animeId);
			return { ...details, sourceId: details.sourceId || sourceId };
		},
		() => scraperFetch(`/anime/${encodeURIComponent(sourceId)}/series/${id}`)
	);
}

export async function remoteEpisodeStreams(
	sourceId: string,
	episodeId: string,
	options: { resolveEmbeds?: boolean } = {}
): Promise<AnimeStreamSource[]> {
	const id = encodePathId(episodeId);
	const resolveParam = options.resolveEmbeds ? '?resolveEmbeds=1' : '';

	return withWorkerAnimeFallback(
		sourceId,
		async () => {
			const source = await getWorkerAnimeSource(sourceId);
			return source.getEpisodeStreams(episodeId, options);
		},
		() => scraperFetch(`/anime/${encodeURIComponent(sourceId)}/episode/${id}${resolveParam}`)
	);
}

export async function remoteLatest(
	sourceId: string,
	page: number,
	opts: { lang?: string; type?: string; q?: string } = {}
): Promise<Manga[]> {
	if (isWorkerSource(sourceId)) {
		const adapter = await getWorkerSource(sourceId);
		const q = opts.q?.trim();
		const data = q
			? await adapter.searchManga(q, {
					page,
					lang: opts.lang,
					type: opts.type
				})
			: await adapter.getLatestManga(page, {
					lang: opts.lang,
					type: opts.type
				});
		const mapped = (Array.isArray(data) ? data : []).map((m) => ({
			...m,
			sourceId: m.sourceId || sourceId
		}));
		if (mapped.length > 0 || sourceId !== 'mangadex') return mapped;

		const params = new URLSearchParams({
			page: String(page),
			lang: opts.lang || 'all',
			type: opts.type || 'all'
		});
		if (q) params.set('q', q);
		try {
			return await scraperFetch(`/${encodeURIComponent(sourceId)}/latest?${params}`);
		} catch (error) {
			console.warn('[mangadex] semua upstream tidak tersedia');
			return [];
		}
	}

	const params = new URLSearchParams({
		page: String(page),
		lang: opts.lang || 'all',
		type: opts.type || 'all'
	});
	if (opts.q?.trim()) params.set('q', opts.q.trim());
	return scraperFetch(`/${encodeURIComponent(sourceId)}/latest?${params}`);
}

export async function remoteMangaDetails(
	sourceId: string,
	mangaId: string,
	lang = 'all'
): Promise<MangaDetails> {
	if (isWorkerSource(sourceId)) {
		const adapter = await getWorkerSource(sourceId);
		const id = mangaId.startsWith('/') ? mangaId : `/${mangaId.replace(/^\/+/, '')}`;
		return adapter.getMangaDetails(id, { lang });
	}

	const id = mangaId.replace(/^\/+/, '');
	return scraperFetch(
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
	if (isWorkerSource(sourceId)) {
		const adapter = await getWorkerSource(sourceId);
		const id = chapterId.startsWith('/') ? chapterId : `/${chapterId.replace(/^\/+/, '')}`;
		const pages = await adapter.getChapterPages(id);
		return Array.isArray(pages) ? pages : [];
	}

	const id = chapterId.replace(/^\/+/, '');
	return scraperFetch(`/${encodeURIComponent(sourceId)}/chapter/${id}`);
}

export async function remoteMangaFromChapter(
	sourceId: string,
	chapterId: string
): Promise<string | null> {
	const chapter = chapterId.startsWith('/') ? chapterId : `/${chapterId.replace(/^\/+/, '')}`;
	if (isWorkerSource(sourceId)) {
		const adapter = (await getWorkerSource(sourceId)) as {
			resolveMangaIdFromChapter?: (id: string) => Promise<string | null>;
		};
		if (typeof adapter.resolveMangaIdFromChapter === 'function') {
			return adapter.resolveMangaIdFromChapter(chapter);
		}
		return null;
	}
	try {
		const data = await scraperFetch<{ mangaId: string | null }>(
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

	if (isWorkerSource(sourceId)) {
		const adapter = (await getWorkerSource(sourceId)) as {
			getChapterContent?: (chapterId: string) => Promise<{
				title: string;
				content: string;
				prevChapterId?: string | null;
				nextChapterId?: string | null;
				novelId?: string | null;
			}>;
		};
		if (typeof adapter.getChapterContent === 'function') {
			const data = await adapter.getChapterContent(id);
			const novelId = data.novelId ?? null;
			return {
				title: data.title || 'Chapter',
				content: data.content || '',
				prevChapterId: data.prevChapterId ?? null,
				nextChapterId: data.nextChapterId ?? null,
				novelId,
				novelInfo: novelId ? { id: novelId } : null,
				prevChapter: data.prevChapterId ? { id: data.prevChapterId } : null,
				nextChapter: data.nextChapterId ? { id: data.nextChapterId } : null
			};
		}
		throw new Error(`Source "${sourceId}" has no getChapterContent()`);
	}

	const pathId = id.replace(/^\/+/, '');
	return scraperFetch<NovelChapterPayload>(
		`/${encodeURIComponent(sourceId)}/novel-chapter/${pathId}`
	);
}

export {
	isWorkerAnimeSource,
	isWorkerSource,
	WORKER_ANIME_SOURCE_IDS,
	WORKER_NOVEL_SOURCE_IDS,
	WORKER_SOURCE_IDS
} from '$lib/server/workerSources';
