import { filterEnabledSources, getAvailableSourceList } from '$lib/server/sourceCatalog';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';
import {
	parseLastAnimeSourceFromCookie,
	parseLastKindFromCookie,
	parseLastMovieSourceFromCookie,
	parseLastSourceFromCookie
} from '$lib/stores/impl';
import { fetchSourceList } from '$lib/server/browseList';
import { filterMovieBrowseType, toMovieBrowseManga } from '$lib/server/movieBrowse';
import { parseUpdatedAt, syntheticUpdatedAt } from '$lib/server/parseUpdatedAt';
import {
	remoteAnimeSourceList,
	remoteLatestAnime,
	remoteSearchAnime,
	remoteMovieSourceList,
	remoteLatestMovies,
	remoteSearchMovies
} from '$lib/server/scraperClient';
import {
	parsePreferredFromCookie,
	parseHomeLayoutFromCookie,
	type HomeLayout
} from '$lib/stores/preferredSources';
import { getCached } from '$lib/server/cache';
import type { PageServerLoad } from './$types';
import type { Manga } from '$lib/server/sources/types';
import type { SourceMeta } from '$lib/server/sources/types';

const MAX_MANGAS = 24;
const MAX_PREFERRED = 4;
const CONCURRENCY = 2;
const LIST_CACHE_TTL = 60 * 30;

function mergeByTime(lists: Manga[][], preferredOrder: string[]): Manga[] {
	const orderMap = new Map(preferredOrder.map((id, i) => [id, i]));

	const flat = lists.flat();
	flat.sort((a, b) => {
		const ta = a.updatedAt || 0;
		const tb = b.updatedAt || 0;
		if (tb !== ta) return tb - ta;
		const oa = orderMap.get(a.sourceId) ?? 999;
		const ob = orderMap.get(b.sourceId) ?? 999;
		return oa - ob;
	});
	return flat;
}

function normalizeTitle(title: string): string {
	return String(title || '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function parseSectionPages(raw: string | null): Record<string, number> {
	const out: Record<string, number> = {};
	if (!raw) return out;
	for (const part of raw.split(',')) {
		const idx = part.lastIndexOf(':');
		if (idx <= 0) continue;
		const id = part.slice(0, idx).trim();
		const p = parseInt(part.slice(idx + 1), 10);
		if (id && !isNaN(p) && p >= 1) out[id] = p;
	}
	return out;
}

function getSourceKind(
	sourceId: string,
	animeSourceIds: Set<string>,
	movieSourceIds: Set<string>,
	novelSourceIds: Set<string>
): 'anime' | 'novel' | 'comic' | 'movie' {
	if (animeSourceIds.has(sourceId.toLowerCase())) return 'anime';
	if (movieSourceIds.has(sourceId.toLowerCase())) return 'movie';
	return novelSourceIds.has(sourceId.toLowerCase()) ? 'novel' : 'comic';
}

function getAnimeBrowseError(error: unknown): string {
	const message = error instanceof Error ? error.message : '';
	if (
		/Cloudflare(?:\/StackProtect)? challenge|challenge detected|Still blocked after Byparr/i.test(
			message
		)
	) {
		return 'Cloudflare is blocking this source. Configure a reachable BYPARR_URL on the scraper service, then retry.';
	}
	return 'Unable to load anime list. Please try again later.';
}

async function fetchAnimeSourceList(
	id: string,
	page: number,
	query: string,
	type: string,
	limit: number,
	kv?: KVNamespace | null
): Promise<Manga[]> {
	const q = query.trim();
	const cacheKey = `browse:anime:${id}:p${page}:q${q}:t${type}:lim${limit}`;
	try {
		return await getCached(
			cacheKey,
			async () => {
				const anime = q
					? await remoteSearchAnime(id, q, { page, type })
					: await remoteLatestAnime(id, page, { type });
				return anime.slice(0, limit).map((item, index) => {
					const updatedAt = parseUpdatedAt(item.updatedAt);
					return {
						id: item.id,
						title: item.title,
						cover: item.cover,
						sourceId: item.sourceId || id,
						type: item.type,
						status: item.status,
						latestChapter: item.latestEpisode,
						updatedAt: updatedAt || syntheticUpdatedAt(page, index)
					};
				});
			},
			LIST_CACHE_TTL,
			kv
		);
	} catch (error) {
		console.error(`[Browse] anime source ${id} failed:`, error);
		return [];
	}
}

async function fetchMovieSourceList(
	id: string,
	page: number,
	query: string,
	type: string,
	limit: number,
	kv?: KVNamespace | null
): Promise<Manga[]> {
	const q = query.trim();
	const cacheVersion = id.toLowerCase() === 'tokusatsuindo' ? 'movie-category-v3:' : '';
	const cacheKey = `browse:movie:${id}:${cacheVersion}p${page}:q${q}:t${type}:lim${limit}`;
	try {
		return await getCached(
			cacheKey,
			async () => {
				const movies = q
					? await remoteSearchMovies(id, q, page)
					: await remoteLatestMovies(id, page);
				return filterMovieBrowseType(
					movies.map((item) => toMovieBrowseManga(item, id)),
					type
				).slice(0, limit);
			},
			LIST_CACHE_TTL,
			kv
		);
	} catch (error) {
		console.error(`[Browse] movie source ${id} failed:`, error);
		return [];
	}
}

export const load: PageServerLoad = async ({ url, request, setHeaders, depends, locals }) => {
	const cookieHeader = request.headers.get('cookie');
	const requestedKind = (url.searchParams.get('kind') || '').toLowerCase();
	const lastKind = parseLastKindFromCookie(cookieHeader);
	const lastAnimeSource = parseLastAnimeSourceFromCookie(cookieHeader);
	const lastMovieSource = parseLastMovieSourceFromCookie(cookieHeader);
	const explicitSource = url.searchParams.get('source');
	let sourceParam = explicitSource;
	if (!sourceParam && requestedKind === 'movie' && lastMovieSource) {
		sourceParam = lastMovieSource;
	}
	if (
		!sourceParam &&
		!url.searchParams.get('q')?.trim() &&
		(!requestedKind || requestedKind === lastKind)
	) {
		const last = parseLastSourceFromCookie(cookieHeader);
		if (last) sourceParam = last;
	}
	const restoredFromCookie = !explicitSource && !!sourceParam;
	const availableSources = await getAvailableSourceList();
	const novelSourceIds = new Set(
		availableSources
			.filter((source) => source.kind === 'novel')
			.map((source) => source.id.toLowerCase())
	);
	const isNovelSourceId = (sourceId: string) => novelSourceIds.has(sourceId.toLowerCase());
	const activeKind =
		requestedKind === 'anime' || requestedKind === 'novel' || requestedKind === 'comic' || requestedKind === 'movie'
			? requestedKind
			: sourceParam && isNovelSourceId(sourceParam)
				? 'novel'
				: sourceParam &&
					  lastAnimeSource &&
					  sourceParam.toLowerCase() === lastAnimeSource.toLowerCase()
					? 'anime'
					: lastKind || 'comic';
	const isAnime =
		requestedKind === 'anime' ||
		(!requestedKind &&
			((!!sourceParam &&
				!!lastAnimeSource &&
				sourceParam.toLowerCase() === lastAnimeSource.toLowerCase()) ||
				(!explicitSource && lastKind === 'anime')));
	const isMovie = requestedKind === 'movie';
	const pageNum = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
	const query = (url.searchParams.get('q') || '').trim();
	const lang = (url.searchParams.get('lang') || 'all').toLowerCase();
	const type = (url.searchParams.get('type') || 'all').toLowerCase();
	let animeSources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	let animeSourcesError: string | null = null;
	let animeBrowseError: string | null = null;
	let movieSources: Array<{ id: string; name: string; meta?: SourceMeta }> = [];
	let movieSourcesError: string | null = null;
	let movieBrowseError: string | null = null;
	let novelSources = availableSources
		.filter((source) => source.kind === 'novel')
		.map(({ id, name, meta }) => ({ id, name, meta }));
	let novelSourcesError: string | null = null;
	let novelBrowseError: string | null = null;
	if (isAnime || !sourceParam) {
		try {
			animeSources = await remoteAnimeSourceList();
		} catch (error) {
			console.error('[Browse] anime sources failed:', error);
			animeSourcesError = 'Anime sources could not be loaded. Please try again later.';
		}
	}
	if (isMovie || !sourceParam) {
		try {
			movieSources = await remoteMovieSourceList();
		} catch (error) {
			console.error('[Browse] movie sources failed:', error);
			movieSourcesError = 'Movie sources could not be loaded. Please try again later.';
		}
	}
	const sectionPages = parseSectionPages(url.searchParams.get('sp'));

	const disabledIds = await getDisabledSourceIds(locals.kv);
	const disabledSet = new Set(disabledIds.map((id) => id.toLowerCase()));
	animeSources = animeSources.filter((source) => !disabledSet.has(source.id.toLowerCase()));
	movieSources = movieSources.filter((source) => !disabledSet.has(source.id.toLowerCase()));
	novelSources = novelSources.filter((source) => !disabledSet.has(source.id.toLowerCase()));
	const sources = filterEnabledSources(availableSources, disabledIds);
	let mangas: Manga[] = [];
	let currentSource: string | null = sourceParam;
	let isMulti = false;
	let isMixedFeed = false;
	let preferredSources: string[] = [];
	let homeLayout: HomeLayout = 'merged';
	let sections: Array<{
		sourceId: string;
		name: string;
		mangas: Manga[];
		page: number;
		hasMore: boolean;
	}> = [];

	// ── Multi mode ───────────────────────────────────────────────────────────
	if (!sourceParam) {
		const cookie = request.headers.get('cookie');
		const savedPreferredSources = parsePreferredFromCookie(cookie);
		homeLayout = parseHomeLayoutFromCookie(cookie);
		const sourceCatalog = [...sources, ...animeSources, ...movieSources, ...novelSources];
		const validIds = new Set(sourceCatalog.map((source) => source.id.toLowerCase()));
		const animeSourceIds = new Set(animeSources.map((source) => source.id.toLowerCase()));
		const movieSourceIds = new Set(movieSources.map((source) => source.id.toLowerCase()));
		const novelSourceIds = new Set(novelSources.map((source) => source.id.toLowerCase()));
		const availablePreferredSources = savedPreferredSources
			.filter((id) => validIds.has(id.toLowerCase()))
			.slice(0, MAX_PREFERRED);
		const preferredKinds = new Set(
			availablePreferredSources.map((id) =>
				getSourceKind(id, animeSourceIds, movieSourceIds, novelSourceIds)
			)
		);
		isMixedFeed = preferredKinds.size > 1;
		preferredSources = isMixedFeed
			? availablePreferredSources
			: availablePreferredSources.filter(
					(id) =>
						getSourceKind(id, animeSourceIds, movieSourceIds, novelSourceIds) === activeKind
				);

		const fetchPreferredSourceList = (
			id: string,
			page: number,
			limit: number
		): Promise<Manga[]> => {
			const kind = getSourceKind(id, animeSourceIds, movieSourceIds, novelSourceIds);
			const sourceType = isMixedFeed && kind !== activeKind ? 'all' : type;
			const sourceLang = isMixedFeed && kind !== activeKind ? 'all' : lang;
			return kind === 'anime'
				? fetchAnimeSourceList(id, page, query, sourceType, limit, locals.kv)
				: kind === 'movie'
					? fetchMovieSourceList(id, page, query, sourceType, limit, locals.kv)
					: fetchSourceList(id, page, query, sourceLang, sourceType, locals.kv, limit);
		};

		isMulti = true;
		depends('browse:multi');

		if (preferredSources.length === 0) {
			mangas = [];
			sections = [];
		} else if (homeLayout === 'sectioned') {
			const pageKey = preferredSources
				.map((id) => `${id}:${sectionPages[id] || 1}`)
				.join(',');
			const cacheKey = `browse:${isMixedFeed ? `mixed-sectioned-${activeKind}` : isMovie ? 'movie-sectioned' : isAnime ? 'anime-sectioned' : 'sectioned'}:${pageKey}:q${query}:l${lang}:t${type}:lim${MAX_MANGAS}`;

			const sectionLists = await getCached(
				cacheKey,
				async () => {
					const lists: Manga[][] = [];
					const conc = CONCURRENCY;

					for (let i = 0; i < preferredSources.length; i += conc) {
						const batch = preferredSources.slice(i, i + conc);
						const batchResults = await Promise.all(
							batch.map((id) => {
								const p = sectionPages[id] || 1;
								return fetchPreferredSourceList(id, p, MAX_MANGAS);
							})
						);
						lists.push(...batchResults);
					}
					return lists;
				},
				LIST_CACHE_TTL,
				locals.kv
			);

			const nameById = new Map(sourceCatalog.map((s) => [s.id, s.name]));
			sections = preferredSources.map((id, idx) => {
				const list = sectionLists[idx] || [];
				const seen = new Set<string>();
				const seenTitle = new Set<string>();
				const deduped = list.filter((m) => {
					const key = `${m.sourceId ?? ''}:${m.id}`;
					if (seen.has(key)) return false;
					seen.add(key);
					const titleKey = `${(m.sourceId ?? '').toLowerCase()}:${normalizeTitle(m.title)}`;
					if (seenTitle.has(titleKey)) return false;
					seenTitle.add(titleKey);
					return true;
				});
				const sliced = deduped.slice(0, MAX_MANGAS);
				const p = sectionPages[id] || 1;
				return {
					sourceId: id,
					name: nameById.get(id) || id,
					mangas: sliced,
					page: p,
					hasMore: sliced.length >= MAX_MANGAS
				};
			});
			mangas = [];
		} else {
			// Merged (default)
			const perSourceLimit = Math.ceil(MAX_MANGAS / preferredSources.length);

			const sortedSources = [...preferredSources].sort().join(',');
			const cacheKey = `browse:${isMixedFeed ? `mixed-multi-${activeKind}` : isMovie ? 'movie-multi' : isAnime ? 'anime-multi' : 'multi'}:${sortedSources}:p${pageNum}:q${query}:l${lang}:t${type}:ps${perSourceLimit}`;

			mangas = await getCached(
				cacheKey,
				async () => {
					const lists: Manga[][] = [];
					const conc = pageNum <= 1 ? CONCURRENCY : 1;

					for (let i = 0; i < preferredSources.length; i += conc) {
						const batch = preferredSources.slice(i, i + conc);
						const batchResults = await Promise.all(
							batch.map((id) => fetchPreferredSourceList(id, pageNum, perSourceLimit))
						);
						lists.push(...batchResults);
					}

					return mergeByTime(lists, preferredSources).slice(0, MAX_MANGAS);
				},
				LIST_CACHE_TTL,
				locals.kv
			);
		}
	}
	// ── Single source mode ───────────────────────────────────────────────────
	else if (sourceParam) {
		depends(`browse:${sourceParam}`);
		if (isMovie) {
			if (disabledSet.has(sourceParam.toLowerCase())) {
				movieBrowseError = 'This movie source is currently hidden by the administrator.';
			} else {
				try {
					const movies = query
						? await remoteSearchMovies(sourceParam, query, pageNum)
						: await remoteLatestMovies(sourceParam, pageNum);
					mangas = filterMovieBrowseType(
						movies.map((item) => toMovieBrowseManga(item, sourceParam)),
						type
					).slice(0, MAX_MANGAS);
				} catch (error) {
					console.error(`[Browse] movie ${sourceParam} failed:`, error);
					movieBrowseError = 'Unable to load movies from this source.';
				}
			}
		} else if (isAnime) {
			if (disabledSet.has(sourceParam.toLowerCase())) {
				animeBrowseError = 'This anime source is currently hidden by the administrator.';
			} else {
				try {
					const anime = query
						? await remoteSearchAnime(sourceParam, query, { page: pageNum, type })
						: await remoteLatestAnime(sourceParam, pageNum, { type });
					mangas = anime.slice(0, MAX_MANGAS).map((item) => ({
						...item,
						latestChapter: item.latestEpisode
					}));
				} catch (error) {
					console.error(`[Browse] anime ${sourceParam} failed:`, error);
					animeBrowseError = getAnimeBrowseError(error);
				}
			}
		} else {
			mangas = await fetchSourceList(
				sourceParam,
				pageNum,
				query,
				lang,
				type,
				locals.kv,
				MAX_MANGAS
			);
		}
	}
	else {
		mangas = [];
	}

	if (isMulti || restoredFromCookie) {
		setHeaders({
			'Cache-Control': 'private, max-age=60, stale-while-revalidate=300'
		});
	} else {
		setHeaders({
			'Cache-Control': 'public, s-maxage=180, stale-while-revalidate=900'
		});
	}

	const seen = new Set<string>();
	mangas = mangas.filter((m) => {
		const key = `${m.sourceId ?? ''}:${m.id}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});

	const seenTitle = new Set<string>();
	mangas = mangas.filter((m) => {
		const titleKey = `${(m.sourceId ?? '').toLowerCase()}:${normalizeTitle(m.title)}`;
		if (seenTitle.has(titleKey)) return false;
		seenTitle.add(titleKey);
		return true;
	});

	return {
		mangas,
		sources,
		animeSources,
		animeSourcesError,
		animeBrowseError,
		movieSources,
		movieSourcesError,
		movieBrowseError,
		novelSources,
		novelSourcesError,
		novelBrowseError,
		mixedFeed: isMixedFeed,
		browseKind: isMovie
			? 'movie'
			: isAnime
				? 'anime'
			: requestedKind === 'novel'
				? 'novel'
				: requestedKind === 'comic'
					? 'comic'
					: sourceParam &&
							novelSources.some(
								(source) => source.id.toLowerCase() === sourceParam?.toLowerCase()
							)
						? 'novel'
						: explicitSource
							? 'comic'
						: lastKind || 'comic',
		currentSource,
		currentPage: pageNum,
		searchQuery: query,
		selectedLang: lang,
		selectedType: type,
		needsSource: false,
		isMulti,
		preferredSources,
		homeLayout,
		sections
	};
};
