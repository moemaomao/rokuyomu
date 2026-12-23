import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { getSource, getSourceList } from './sources/index.js';
import {
	getAnimeSource,
	getAnimeSourceList,
	hasAnimeSource
} from './sources/anime/index.js';
import {
	getNovelSourceList
} from './sources/novel/index.js';
import {
	getMovieSource,
	getMovieSourceList,
	hasMovieSource
} from './sources/movie/index.js';
import { isByparrEnabled } from './lib/byparr';
import { cfJarStats } from './lib/cfCookieJar';
import { getDb } from './db';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const API_KEY = process.env.SCRAPER_API_KEY || '';
const MONGODB_URI = process.env.MONGODB_URI || '';
const parsedCacheTtl = Number(process.env.SCRAPE_CACHE_TTL_MINUTES);
const SCRAPE_CACHE_TTL_MS =
  (Number.isFinite(parsedCacheTtl) && parsedCacheTtl >= 15 && parsedCacheTtl <= 60
    ? parsedCacheTtl
    : 30) * 60 * 1000;
const SCRAPE_CACHE_COLLECTION = 'scrape_cache';
const MONGO_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

let mongoCacheDisabledUntil = 0;
let mongoFailureLogged = false;

function cacheKey(source: string, endpoint: string, params: Record<string, unknown>) {
  return `${source}:${endpoint}:${JSON.stringify(params)}`;
}

let cacheIndexPromise: Promise<void> | null = null;

async function getCacheCollection() {
  if (!MONGODB_URI) return null;
  if (Date.now() < mongoCacheDisabledUntil) return null;
  mongoFailureLogged = false;
  const db = await getDb();
  const collection = db.collection(SCRAPE_CACHE_COLLECTION);
  if (!cacheIndexPromise) {
    cacheIndexPromise = collection
      .createIndex({ key: 1 }, { unique: true })
      .then(() => undefined)
      .catch((error) => {
        cacheIndexPromise = null;
        throw error;
      });
  }
  await cacheIndexPromise;
  return collection;
}

function handleMongoCacheFailure(error: unknown) {
  mongoCacheDisabledUntil = Date.now() + MONGO_FAILURE_COOLDOWN_MS;
  if (!mongoFailureLogged) {
    mongoFailureLogged = true;
    console.warn('[mongo cache unavailable]', error);
  }
}

async function getCachedScrape(key: string): Promise<any | undefined> {
  try {
    const collection = await getCacheCollection();
    if (!collection) return undefined;
    const entry = await collection.findOne({
      key,
      updatedAt: { $gte: new Date(Date.now() - SCRAPE_CACHE_TTL_MS) }
    });
    return entry && Object.prototype.hasOwnProperty.call(entry, 'data') ? entry.data : undefined;
  } catch (error) {
    handleMongoCacheFailure(error);
    return undefined;
  }
}

async function persistCachedScrape(key: string, data: unknown): Promise<void> {
  try {
    const collection = await getCacheCollection();
    if (!collection) return;
    await collection.updateOne(
      { key },
      { $set: { key, data, updatedAt: new Date() } },
      { upsert: true }
    );
  } catch (error) {
    handleMongoCacheFailure(error);
  }
}

app.use(cors({ origin: true }));
app.use(express.json({ limit: '1mb' }));

app.use((req, res, next) => {
  if (!API_KEY) return next();
  const key = req.headers['x-api-key'] || req.query.api_key;
  if (key !== API_KEY) return res.status(401).json({ error: 'Unauthorized' });
  next();
});

app.get('/health', (_req, res) =>
  res.json({
    ok: true,
    ts: Date.now(),
    byparr: isByparrEnabled(),
    byparrUrl: process.env.BYPARR_URL ? '(set)' : null,
    cfJar: cfJarStats()
  })
);

app.get('/sources', (_req, res) => {
  try {
    res.json(getSourceList());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'failed' });
  }
});

app.get('/anime/sources', (_req, res) => {
  try {
    res.json(getAnimeSourceList());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'failed' });
  }
});

app.get('/novel/sources', (_req, res) => {
  try {
    res.json(getNovelSourceList());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'failed' });
  }
});

app.get('/movie/sources', (_req, res) => {
  res.json(getMovieSourceList());
});

function requireMovieSource(req: Request, res: Response, next: NextFunction) {
  if (!hasMovieSource(req.params.sourceId)) {
    return res.status(404).json({ error: `Unknown movie source "${req.params.sourceId}"` });
  }
  next();
}

function movieIdFromWildcard(req: Request): string {
  const raw = String((req.params as any)[0] || '').replace(/^\/+|\/+$/g, '');
  return raw ? `/${raw}` : '';
}

app.get('/movie/:sourceId/latest', requireMovieSource, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    res.json(await getMovieSource(req.params.sourceId).latest(page));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'scraping failed' });
  }
});

app.get('/movie/:sourceId/search', requireMovieSource, async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'query is required' });
  try {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    res.json(await getMovieSource(req.params.sourceId).search(query, page));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'scraping failed' });
  }
});

app.get('/movie/:sourceId/detail/*', requireMovieSource, async (req, res) => {
  const id = movieIdFromWildcard(req);
  if (!id) return res.status(400).json({ error: 'Invalid movie id' });
  try {
    res.json(await getMovieSource(req.params.sourceId).detail(id));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'scraping failed' });
  }
});

app.get('/movie/:sourceId/streams/*', requireMovieSource, async (req, res) => {
  const id = movieIdFromWildcard(req);
  if (!id) return res.status(400).json({ error: 'Invalid movie id' });
  try {
    res.json((await getMovieSource(req.params.sourceId).streams?.(id)) || []);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'scraping failed' });
  }
});

function requireAnimeSource(req: Request, res: Response, next: NextFunction) {
  const { sourceId } = req.params;
  if (!hasAnimeSource(sourceId)) {
    return res.status(404).json({ error: `Unknown anime source "${sourceId}"` });
  }
  next();
}

function animeIdFromWildcard(req: Request): string {
  const raw = String((req.params as any)[0] || '').replace(/^\/+|\/+$/g, '');
  return raw ? `/${raw}` : '';
}

function sendAnimeRouteError(route: string, sourceId: string, res: Response, error: unknown) {
  console.error(`[anime:${route}]`, sourceId, error);
  const message = error instanceof Error ? error.message : 'scraping failed';
  const status = message.startsWith('Not implemented:') ? 501 : 500;
  return res.status(status).json({ error: message });
}

app.get('/anime/:sourceId/latest', requireAnimeSource, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const type = String(req.query.type || 'all');
    const key = cacheKey(req.params.sourceId, 'anime/latest', { page, type });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const data = await getAnimeSource(req.params.sourceId).getLatestAnime(page, { type });
    const result = Array.isArray(data) ? data : [];
    await persistCachedScrape(key, result);
    res.json(result);
  } catch (error) {
    sendAnimeRouteError('latest', req.params.sourceId, res, error);
  }
});

app.get('/anime/:sourceId/search', requireAnimeSource, async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'query is required' });

  try {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const type = String(req.query.type || 'all');
    const key = cacheKey(req.params.sourceId, 'anime/search', { query, page, type });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const data = await getAnimeSource(req.params.sourceId).searchAnime(query, { page, type });
    const result = Array.isArray(data) ? data : [];
    await persistCachedScrape(key, result);
    res.json(result);
  } catch (error) {
    sendAnimeRouteError('search', req.params.sourceId, res, error);
  }
});

app.get('/anime/:sourceId/series/*', requireAnimeSource, async (req, res) => {
  const animeId = animeIdFromWildcard(req);
  if (!animeId) return res.status(400).json({ error: 'Invalid animeId' });

  try {
    const key = cacheKey(req.params.sourceId, 'anime/series', { animeId });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const data = await getAnimeSource(req.params.sourceId).getAnimeDetails(animeId);
    await persistCachedScrape(key, data);
    res.json(data);
  } catch (error) {
    sendAnimeRouteError('series', req.params.sourceId, res, error);
  }
});

app.get('/anime/:sourceId/episode/*', requireAnimeSource, async (req, res) => {
  const episodeId = animeIdFromWildcard(req);
  if (!episodeId) return res.status(400).json({ error: 'Invalid episodeId' });

  try {
    // Stream URLs expire quickly; keep this endpoint uncached.
    const data = await getAnimeSource(req.params.sourceId).getEpisodeStreams(episodeId, {
      resolveEmbeds: req.query.resolveEmbeds === '1'
    });
    res.json(Array.isArray(data) ? data : []);
  } catch (error) {
    sendAnimeRouteError('episode', req.params.sourceId, res, error);
  }
});

app.get('/:sourceId/latest', async (req, res) => {
  try {
    const { sourceId } = req.params;
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const lang = String(req.query.lang || 'all');
    const type = String(req.query.type || 'all');
    const q = String(req.query.q || '').trim();
    if (hasMovieSource(sourceId)) {
      const key = cacheKey(sourceId, q ? 'movie/search' : 'movie/latest', {
        page,
        ...(sourceId.toLowerCase() === 'tokusatsuindo' ? { catalogVersion: 3 } : {}),
        ...(q ? { q } : {})
      });
      const cached = await getCachedScrape(key);
      if (cached !== undefined) return res.json(cached);
      const source = getMovieSource(sourceId);
      const data = q ? await source.search(q, page) : await source.latest(page);
      const result = Array.isArray(data) ? data : [];
      await persistCachedScrape(key, result);
      return res.json(result);
    }

    const key = cacheKey(sourceId, q ? 'manga/search' : 'manga/latest', {
      page,
      lang,
      type,
      ...(q ? { q } : {})
    });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const adapter = getSource(sourceId);
    const data = q
      ? await adapter.searchManga(q, { page, lang, type })
      : await adapter.getLatestManga(page, { lang, type });
    const result = Array.isArray(data) ? data : [];
    await persistCachedScrape(key, result);
    res.json(result);
  } catch (e: any) {
    console.error('[latest]', req.params.sourceId, e);
    res.status(500).json({ error: e?.message || 'scraping failed' });
  }
});

const getSeriesDetails = async (req: Request, res: Response) => {
  try {
    const sourceId = req.params.sourceId;
    const raw = (req.params as any)[0] || '';
    const seriesId = '/' + String(raw).replace(/^\/+/, '');
    const lang = String(req.query.lang || 'all');
    if (!seriesId || seriesId === '/') return res.status(400).json({ error: 'Invalid seriesId' });
    const key = cacheKey(sourceId, 'series/details', { seriesId, lang });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const adapter = getSource(sourceId);
    const data = await adapter.getMangaDetails(seriesId, { lang });
    await persistCachedScrape(key, data);
    res.json(data);
  } catch (e: any) {
    console.error('[series]', req.params.sourceId, e);
    res.status(500).json({ error: e?.message || 'scraping failed' });
  }
};

app.get('/:sourceId/series/*', getSeriesDetails);
app.get('/:sourceId/manga/*', getSeriesDetails);

app.get('/:sourceId/chapter/*', async (req, res) => {
  try {
    const sourceId = req.params.sourceId;
    const raw = (req.params as any)[0] || '';
    const chapterId = '/' + String(raw).replace(/^\/+/, '');
    if (!chapterId || chapterId === '/') return res.status(400).json({ error: 'Invalid chapterId' });
    const key = cacheKey(sourceId, 'chapter/pages', { chapterId });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const adapter = getSource(sourceId);
    const pages = await adapter.getChapterPages(chapterId);
    const result = Array.isArray(pages) ? pages : [];
    await persistCachedScrape(key, result);
    res.json(result);
  } catch (e: any) {
    console.error('[chapter]', req.params.sourceId, e);
    res.status(500).json({ error: e?.message || 'scraping failed' });
  }
});

// ── Novel chapter (teks) ────────────────────────────────────────────────────
app.get('/:sourceId/novel-chapter/*', async (req, res) => {
  try {
    const sourceId = req.params.sourceId;
    const raw = (req.params as any)[0] || '';
    const chapterId = '/' + String(raw).replace(/^\/+/, '');
    if (!chapterId || chapterId === '/') {
      return res.status(400).json({ error: 'Invalid chapterId' });
    }
    const key = cacheKey(sourceId, 'novel/chapter', { chapterId });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const adapter = getSource(sourceId) as any;
    if (typeof adapter.getChapterContent !== 'function') {
      return res.status(400).json({
        error: `Source "${sourceId}" does not support novel chapters (no getChapterContent)`
      });
    }
    const data = await adapter.getChapterContent(chapterId);
    // Pass novelId through so novel-reader can key read-markers to the same
    // manga.id used on the detail page (Themesia: /series/{slug}).
    const novelId = data?.novelId || data?.novelInfo?.id || null;
    const result = {
      title: data?.title || 'Chapter',
      content: data?.content || '',
      prevChapterId: data?.prevChapterId ?? null,
      nextChapterId: data?.nextChapterId ?? null,
      prevChapter: data?.prevChapterId ? { id: data.prevChapterId } : null,
      nextChapter: data?.nextChapterId ? { id: data.nextChapterId } : null,
      novelId,
      novelInfo: data?.novelInfo || (novelId ? { id: novelId } : null)
    };
    await persistCachedScrape(key, result);
    res.json(result);
  } catch (e: any) {
    console.error('[novel-chapter]', req.params.sourceId, e);
    res.status(500).json({ error: e?.message || 'scraping failed' });
  }
});

app.get('/:sourceId/manga-from-chapter', async (req, res) => {
  try {
    const { sourceId } = req.params;
    const chapter = String(req.query.chapter || '').trim();
    if (!chapter) {
      return res.status(400).json({ error: 'chapter query required' });
    }
    const key = cacheKey(sourceId, 'manga/from-chapter', { chapter });
    const cached = await getCachedScrape(key);
    if (cached !== undefined) return res.json(cached);
    const adapter = getSource(sourceId) as any;
    if (typeof adapter.resolveMangaIdFromChapter === 'function') {
      const mangaId = await adapter.resolveMangaIdFromChapter(chapter);
      const result = { mangaId: mangaId || null };
      await persistCachedScrape(key, result);
      return res.json(result);
    }

    const hierarchical = chapter.replace(
      /\/(chapter|ch|episode|ep)[-/_]?[\d.-]*\/?$/i,
      ''
    );
    const mangaId =
      hierarchical !== chapter && hierarchical.length > 1 ? hierarchical : null;
    const result = { mangaId };
    await persistCachedScrape(key, result);
    res.json(result);
  } catch (e: any) {
    console.error('[manga-from-chapter]', req.params.sourceId, e);
    res.status(500).json({ error: e?.message || 'resolve failed' });
  }
});

app.get('/proxy', async (req, res) => {
  const target = req.query.url;
  if (typeof target !== 'string' || !target) {
    return res.status(400).json({ error: 'Missing url' });
  }

  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return res.status(400).json({ error: 'Invalid url' });
  }

  const isAllowedProxyUrl = (url: URL) =>
    url.protocol === 'https:' &&
    ['anilist.co', 'pixeldrain.com', 'pixeldra.in'].some(
      (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`)
    );

  if (!isAllowedProxyUrl(url)) {
    return res.status(400).json({ error: 'Unsupported proxy URL' });
  }

  const refererParam = req.query.referer;
  let referer = `${url.origin}/`;
  if (typeof refererParam === 'string') {
    try {
      const parsedReferer = new URL(refererParam);
      if (parsedReferer.protocol !== 'https:') {
        return res.status(400).json({ error: 'Invalid referer' });
      }
      referer = parsedReferer.toString();
    } catch {
      return res.status(400).json({ error: 'Invalid referer' });
    }
  }

  try {
    let response: Awaited<ReturnType<typeof fetch>>;
    for (let redirects = 0; ; redirects++) {
      response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: referer,
          ...(req.headers.range ? { Range: req.headers.range } : {})
        },
        redirect: 'manual'
      });

      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) break;
      if (redirects >= 5) {
        return res.status(502).json({ error: 'Upstream redirect limit exceeded' });
      }

      url = new URL(location, url);
      if (!isAllowedProxyUrl(url)) {
        return res.status(502).json({ error: 'Upstream redirected to an unsupported URL' });
      }
    }

    res.status(response.status);
    for (const header of ['content-type', 'content-range', 'content-length', 'accept-ranges']) {
      const value = response.headers.get(header);
      if (value) res.setHeader(header, value);
    }

    res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error('[proxy]', error);
    res.status(502).json({ error: String(error) });
  }
});

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`[mikoroku-scraper] :${PORT}`);
    console.log(`[mikoroku-scraper] Byparr: ${isByparrEnabled() ? 'enabled' : 'disabled'}`);
  });
}

export default app;