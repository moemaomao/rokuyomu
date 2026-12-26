import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { cacheKey, getCached, setCached, type ScrapeCache } from './cache';
import { configureWorkerFetchEnv } from './fetchWithCf';
import {
	getAnimeSource,
	getAnimeSourceList,
	getNovelSourceList,
	getSource,
	getSourceList,
	hasAnimeSource,
	isWorkerSource,
	WORKER_SOURCE_IDS
} from './sources';
import {
	getWorkerMovieSource,
	getWorkerMovieSourceList,
	hasMovieSource
} from './sources/movie';

type Env = {
	SCRAPE_CACHE?: ScrapeCache;
	SCRAPER_API_KEY?: string;
	[key: string]: unknown;
};

const app = new Hono<{ Bindings: Env }>();

app.use('*', cors({ origin: '*', allowHeaders: ['Content-Type', 'x-api-key'], allowMethods: ['GET', 'OPTIONS'] }));

app.use('*', async (c, next) => {
	configureWorkerFetchEnv(c.env);
	const apiKey = c.env.SCRAPER_API_KEY?.trim();
	if (!apiKey) return next();
	const supplied = c.req.header('x-api-key') || c.req.query('api_key');
	if (supplied !== apiKey) return c.json({ error: 'Unauthorized' }, 401);
	return next();
});

app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }));

app.get('/sources', async (c) => {
	try {
		return c.json(await getSourceList());
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'failed' }, 500);
	}
});

app.get('/novel/sources', async (c) => c.json(await getNovelSourceList()));
app.get('/anime/sources', async (c) => c.json(await getAnimeSourceList()));
app.get('/movie/sources', async (c) => c.json(await getWorkerMovieSourceList()));

function page(c: any): number {
	const raw = Number(c.req.query('page') || 1);
	return Math.max(1, Number.isFinite(raw) ? raw : 1);
}

function wildcardId(c: any): string {
	const sourceId = String(c.req.param('sourceId') || '').toLowerCase();
	const segments = new URL(c.req.url).pathname.split('/').filter(Boolean);
	const decodeSegment = (segment: string): string => {
		try {
			return decodeURIComponent(segment);
		} catch {
			return segment;
		}
	};

	const sourceIndex = segments.findIndex(
		(segment) => decodeSegment(segment).toLowerCase() === sourceId
	);
	if (sourceIndex < 0) return '';

	const markerIndex = segments.findIndex(
		(segment, index) =>
			index > sourceIndex &&
			['series', 'episode', 'chapter', 'manga', 'novel-chapter', 'detail', 'streams'].includes(
				decodeSegment(segment).toLowerCase()
			)
	);
	if (markerIndex < 0) return '';

	const raw = segments
		.slice(markerIndex + 1)
		.map(decodeSegment)
		.join('/')
		.replace(/^\/+|\/+$/g, '');
	return raw ? `/${raw}` : '';
}

async function withCache<T>(c: any, key: string, load: () => Promise<T>): Promise<T> {
	const cached = await getCached<T>(c.env.SCRAPE_CACHE, key);
	if (cached !== undefined) return cached;
	const value = await load();
	await setCached(c.env.SCRAPE_CACHE, key, value);
	return value;
}

app.get('/:sourceId/latest', async (c) => {
	const sourceId = 	c.req.param('sourceId').toLowerCase();
	const p = page(c);
	const lang = c.req.query('lang') || 'all';
	const type = c.req.query('type') || 'all';
	const q = (c.req.query('q') || '').trim();
	try {
		if (hasMovieSource(sourceId)) {
			const key = cacheKey(sourceId, q ? 'movie/search' : 'movie/latest', { page: p, q });
			const value = await withCache(c, key, () => q
				? getWorkerMovieSource(sourceId).then((source) => source.search(q, p))
				: getWorkerMovieSource(sourceId).then((source) => source.latest(p)));
			return c.json(Array.isArray(value) ? value : []);
		}
		if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
		const key = cacheKey(sourceId, q ? 'manga/search' : 'manga/latest', { page: p, lang, type, q });
		const value = await withCache(c, key, () => getSource(sourceId).then((source) =>
			q ? source.searchManga(q, { page: p, lang, type }) : source.getLatestManga(p, { lang, type })
		));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/:sourceId/search', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const q = (c.req.query('q') || '').trim();
	if (!q) return c.json({ error: 'query is required' }, 400);
	const p = page(c);
	const lang = c.req.query('lang') || 'all';
	const type = c.req.query('type') || 'all';
	try {
		if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
		const key = cacheKey(sourceId, 'manga/search', { query: q, page: p, lang, type });
		const value = await withCache(c, key, () => getSource(sourceId).then((source) =>
			source.searchManga(q, { page: p, lang, type })
		));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/:sourceId/series/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid seriesId' }, 400);
	if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
	try {
		const lang = c.req.query('lang') || 'all';
		const key = cacheKey(sourceId, 'series/details', { seriesId: id, lang });
		const value = await withCache(c, key, () => getSource(sourceId).then((source) =>
			source.getMangaDetails(id, { lang })
		));
		return c.json(value);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/:sourceId/manga/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid seriesId' }, 400);
	if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
	try {
		const lang = c.req.query('lang') || 'all';
		const key = cacheKey(sourceId, 'series/details', { seriesId: id, lang });
		const value = await withCache(c, key, () => getSource(sourceId).then((source) =>
			source.getMangaDetails(id, { lang })
		));
		return c.json(value);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/:sourceId/chapter/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid chapterId' }, 400);
	if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
	try {
		const key = cacheKey(sourceId, 'chapter/pages', { chapterId: id });
		const value = await withCache(c, key, () => getSource(sourceId).then((source) => source.getChapterPages(id)));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/:sourceId/novel-chapter/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid chapterId' }, 400);
	if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
	try {
		const key = cacheKey(sourceId, 'novel/chapter', { chapterId: id });
		const value = await withCache(c, key, () => getSource(sourceId).then(async (source) => {
			const adapter = source as typeof source & { getChapterContent?: (chapterId: string) => Promise<any> };
			if (!adapter.getChapterContent) throw new Error(`Source "${sourceId}" does not support novel chapters`);
			const data = await adapter.getChapterContent(id);
			const novelId = data?.novelId || data?.novelInfo?.id || null;
			return {
				title: data?.title || 'Chapter',
				content: data?.content || '',
				prevChapterId: data?.prevChapterId ?? null,
				nextChapterId: data?.nextChapterId ?? null,
				prevChapter: data?.prevChapterId ? { id: data.prevChapterId } : null,
				nextChapter: data?.nextChapterId ? { id: data.nextChapterId } : null,
				novelId,
				novelInfo: data?.novelInfo || (novelId ? { id: novelId } : null)
			};
		}));
		return c.json(value);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/:sourceId/manga-from-chapter', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const chapter = (c.req.query('chapter') || '').trim();
	if (!chapter) return c.json({ error: 'chapter query required' }, 400);
	if (!isWorkerSource(sourceId)) return c.json({ error: `Unknown source "${sourceId}"` }, 404);
	try {
		const key = cacheKey(sourceId, 'manga/from-chapter', { chapter });
		const value = await withCache(c, key, () => getSource(sourceId).then(async (source) => {
			const adapter = source as typeof source & { resolveMangaIdFromChapter?: (id: string) => Promise<string | null> };
			const mangaId = adapter.resolveMangaIdFromChapter
				? await adapter.resolveMangaIdFromChapter(chapter)
				: null;
			return { mangaId: mangaId || null };
		}));
		return c.json(value);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'resolve failed' }, 500);
	}
});

app.get('/anime/:sourceId/latest', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	if (!hasAnimeSource(sourceId)) return c.json({ error: `Unknown anime source "${sourceId}"` }, 404);
	try {
		const p = page(c);
		const type = c.req.query('type') || 'all';
		const key = cacheKey(sourceId, 'anime/latest', { page: p, type });
		const value = await withCache(c, key, () => getAnimeSource(sourceId).then((source) => source.getLatestAnime(p, { type })));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/anime/:sourceId/search', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const q = (c.req.query('q') || '').trim();
	if (!q) return c.json({ error: 'query is required' }, 400);
	if (!hasAnimeSource(sourceId)) return c.json({ error: `Unknown anime source "${sourceId}"` }, 404);
	try {
		const p = page(c);
		const type = c.req.query('type') || 'all';
		const key = cacheKey(sourceId, 'anime/search', { query: q, page: p, type });
		const value = await withCache(c, key, () => getAnimeSource(sourceId).then((source) => source.searchAnime(q, { page: p, type })));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/anime/:sourceId/series/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid animeId' }, 400);
	if (!hasAnimeSource(sourceId)) return c.json({ error: `Unknown anime source "${sourceId}"` }, 404);
	try {
		const key = cacheKey(sourceId, 'anime/series', { animeId: id });
		return c.json(await withCache(c, key, () => getAnimeSource(sourceId).then((source) => source.getAnimeDetails(id))));
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/anime/:sourceId/episode/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid episodeId' }, 400);
	if (!hasAnimeSource(sourceId)) return c.json({ error: `Unknown anime source "${sourceId}"` }, 404);
	try {
		const source = await getAnimeSource(sourceId);
		const value = await source.getEpisodeStreams(id, { resolveEmbeds: c.req.query('resolveEmbeds') === '1' });
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/movie/:sourceId/latest', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	if (!hasMovieSource(sourceId)) return c.json({ error: `Unknown movie source "${sourceId}"` }, 404);
	try {
		const p = page(c);
		const key = cacheKey(sourceId, 'movie/latest', { page: p });
		const value = await withCache(c, key, () => getWorkerMovieSource(sourceId).then((source) => source.latest(p)));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/movie/:sourceId/search', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const q = (c.req.query('q') || '').trim();
	if (!q) return c.json({ error: 'query is required' }, 400);
	if (!hasMovieSource(sourceId)) return c.json({ error: `Unknown movie source "${sourceId}"` }, 404);
	try {
		const p = page(c);
		const key = cacheKey(sourceId, 'movie/search', { query: q, page: p });
		const value = await withCache(c, key, () => getWorkerMovieSource(sourceId).then((source) => source.search(q, p)));
		return c.json(Array.isArray(value) ? value : []);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/movie/:sourceId/detail/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid movie id' }, 400);
	if (!hasMovieSource(sourceId)) return c.json({ error: `Unknown movie source "${sourceId}"` }, 404);
	try {
		const key = cacheKey(sourceId, 'movie/detail', { movieId: id });
		return c.json(await withCache(c, key, () => getWorkerMovieSource(sourceId).then((source) => source.detail(id))));
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.get('/movie/:sourceId/streams/*', async (c) => {
	const sourceId = c.req.param('sourceId').toLowerCase();
	const id = wildcardId(c);
	if (!id) return c.json({ error: 'Invalid movie id' }, 400);
	if (!hasMovieSource(sourceId)) return c.json({ error: `Unknown movie source "${sourceId}"` }, 404);
	try {
		const source = await getWorkerMovieSource(sourceId);
		const value = (await source.streams?.(id)) || [];
		return c.json(value);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : 'scraping failed' }, 500);
	}
});

app.notFound((c) => c.json({ error: 'Not found' }, 404));

export default app;
