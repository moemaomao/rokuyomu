/**
 * NontonGo Source
 * https://nontongo.site/
 *
 * IMPORTANT for UI badges:
 * - year        → release year only (e.g. 2026)
 * - episodes    → episode count for series/anime (e.g. 12)
 * - latestEpisode → same as episodes (alias for UI that reads this)
 *
 * List/Search: WordPress REST API (lebih stabil vs HTML scrape + CF)
 *   movie  → categories=2823
 *   series → categories=2718
 *   anime  → categories=2663
 *   search → /wp-json/wp/v2/posts?search=...
 *
 * Detail/streams: tetap HTML scrape (butuh player embed + cover)
 *
 * Fallback HTML pagination (jika API gagal):
 *   all    → /page/{n}/
 *   movie  → /movie/page/{n}/
 *   series → /series/page/{n}/
 *   anime  → /anime/page/{n}/
 */

import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type { IMovieSource as MovieRegistrySource, MovieTitle } from '../../types-movie';

export type NontonGoKind = 'movie' | 'series' | 'anime';

export interface MovieServer {
  id: string;
  name: string;
  supportsDub?: boolean;
}

export interface MovieStream {
  serverId: string;
  serverName: string;
  type: 'sub' | 'dub' | 'raw';
  quality?: string;
  url: string;
  embedUrl?: string;
}

export interface NontonGoTitle {
  id: string;
  sourceId: string;
  kind: 'movie' | 'anime' | 'series';
  mediaType: NontonGoKind;
  title: string;
  altTitles?: string[];
  cover?: string;
  banner?: string;
  description?: string;
  genres?: string[];
  year?: number;
  status?: string;
  duration?: number;
  rating?: number;
  country?: string;
  director?: string;
  cast?: string[];
  episodes?: number;
  latestEpisode?: number;
  chapters?: number;
  servers?: MovieServer[];
  streams?: MovieStream[];
  url?: string;
}

export interface IMovieSource {
  id: string;
  name: string;
  kind: 'movie';
  baseUrl: string;
  supportsSearch: boolean;
  supportsLatest: boolean;
  supportsDownload?: boolean;

  latest(page?: number): Promise<NontonGoTitle[]>;
  search(query: string, page?: number): Promise<NontonGoTitle[]>;
  detail(id: string): Promise<NontonGoTitle>;
  streams?(id: string): Promise<MovieStream[]>;
}

const BASE = 'https://nontongo.site';
const WP_API = `${BASE}/wp-json/wp/v2/posts`;

const CAT = {
  movie: 2823,
  series: 2718,
  anime: 2663,
} as const;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BLOCKED_SLUGS = new Set([
  'movie',
  'series',
  'anime',
  'rating',
  'genre',
  'page',
  'cari',
  'search',
  'aksi',
  'animasi',
  'drama',
  'fantasi',
  'horor',
  'komedi',
  'kriminal',
  'misteri',
  'romantis',
  'thriller',
  'beranda',
]);

interface WpPost {
  id: number;
  slug: string;
  link: string;
  date: string;
  title: { rendered: string };
  categories?: number[];
}

async function fetchHtml(url: string): Promise<string> {
  return fetchWithCf(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      Referer: BASE + '/',
    },
  });
}

async function fetchJson<T>(url: string): Promise<T> {
  const body = await fetchWithCf(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      Referer: BASE + '/',
    },
  });
  return JSON.parse(body) as T;
}

function absoluteUrl(href: string): string {
  if (!href) return '';
  if (href.startsWith('http')) return href;
  if (href.startsWith('//')) return 'https:' + href;
  return BASE + (href.startsWith('/') ? href : '/' + href);
}

function slugFromHref(href: string): string {
  try {
    const u = new URL(absoluteUrl(href));
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'genre') return '';
    if (['movie', 'series', 'anime'].includes(parts[0]) && parts.length === 1) return '';
    if (parts[0] === 'page') return '';
    return parts[parts.length - 1] || '';
  } catch {
    return '';
  }
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&apos;/g, "'");
}

function parseDurationToMinutes(text: string): number | undefined {
  if (!text) return undefined;
  const h = text.match(/(\d+)\s*(?:j|h|jam)/i);
  const m = text.match(/(\d+)\s*(?:m|menit|min)/i);
  const hours = h ? parseInt(h[1], 10) : 0;
  const mins = m ? parseInt(m[1], 10) : 0;
  const total = hours * 60 + mins;
  return total > 0 ? total : undefined;
}

function parseRating(text: string): number | undefined {
  const m = text.match(/([\d.]+)/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

function parseYear(text: string): number | undefined {
  const m = text.match(/\b(19|20)\d{2}\b/);
  return m ? parseInt(m[0], 10) : undefined;
}

function parseEpisodeCount(text: string): number | undefined {
  const m = text.match(/(\d+)\s*Eps?/i);
  if (!m) return undefined;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function detectMediaType(card: cheerio.Cheerio<Element>): NontonGoKind | null {
  if (card.find('.ng-b-movie').length > 0) return 'movie';
  if (card.find('.ng-b-series').length > 0) return 'series';
  if (card.find('.ng-b-anime').length > 0) return 'anime';

  const badge = card.find('.ng-badge').text();
  if (/\bFilm\b/i.test(badge)) return 'movie';
  if (/\bSerial\b/i.test(badge)) return 'series';
  if (/\bAnime\b/i.test(badge)) return 'anime';

  return 'movie';
}

function parseJsonLd($: cheerio.CheerioAPI): { meta?: any; video?: any } {
  let meta: any;
  let video: any;

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html() || '');
      if (data['@type'] === 'Movie' || data['@type'] === 'TVSeries') meta = data;
      if (data['@type'] === 'VideoObject') video = data;
    } catch {
      // ignore
    }
  });

  return { meta, video };
}

function parseCard(
  $: cheerio.CheerioAPI,
  el: Element,
  filter: NontonGoKind | 'all'
): NontonGoTitle | null {
  const root = $(el);
  const card = root.hasClass('ng-kartu') ? root : root.find('a.ng-kartu').first();
  if (!card.length) return null;

  const href = card.attr('href');
  if (!href) return null;
  if (/\/genre\//i.test(href)) return null;
  if (/\/(movie|series|anime)\/?$/i.test(href)) return null;

  const slug = slugFromHref(href);
  if (!slug || BLOCKED_SLUGS.has(slug.toLowerCase())) return null;

  const mediaType = detectMediaType(card);
  if (!mediaType) return null;
  if (filter !== 'all' && mediaType !== filter) return null;

  const title =
    card.find('.ng-judul').first().text().trim() ||
    card.attr('title')?.trim() ||
    card.find('img').attr('alt')?.trim() ||
    '';

  if (!title || BLOCKED_SLUGS.has(title.toLowerCase())) return null;

  const img = card.find('.ng-poster img, img').first();
  const cover =
    img.attr('src') ||
    img.attr('data-src') ||
    img.attr('data-lazy-src') ||
    undefined;

  const yearText = card.find('.ng-sub').first().text().trim();
  const rateText = card.find('.ng-rate').first().text().trim();
  const epsText =
    card.find('.ng-b-eps').first().text().trim() ||
    card.find('.ng-badge').text();

  const year = parseYear(yearText) || parseYear(title);
  const episodes =
    mediaType === 'movie' ? undefined : parseEpisodeCount(epsText);

  const kind: NontonGoTitle['kind'] =
    mediaType === 'movie' ? 'movie' : mediaType === 'anime' ? 'anime' : 'series';

  const item: NontonGoTitle = {
    id: slug,
    sourceId: 'nontongo',
    kind,
    mediaType,
    title,
    cover: cover ? absoluteUrl(cover) : undefined,
    year,
    rating: parseRating(rateText),
    url: absoluteUrl(href),
    status: 'released',
  };

  if (episodes != null) {
    item.episodes = episodes;
    item.latestEpisode = episodes;
    item.chapters = episodes;
  }

  return item;
}

function collectCards(
  $: cheerio.CheerioAPI,
  filter: NontonGoKind | 'all'
): NontonGoTitle[] {
  const results: NontonGoTitle[] = [];
  const seen = new Set<string>();

  const push = (el: Element) => {
    const item = parseCard($, el, filter);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      results.push(item);
    }
  };

  const gridCards = $('.ng-grid a.ng-kartu, a.ng-kartu');
  if (gridCards.length > 0) {
    gridCards.each((_, el) => push(el));
    if (results.length > 0) return results;
  }

  let sectionRoot: cheerio.Cheerio<Element> | null = null;
  $('*').each((_, el) => {
    if (sectionRoot) return;
    const t = $(el).children().first().text() || $(el).text();
    if (/Semua Judul Terbaru/i.test(t) && t.length < 80) {
      sectionRoot = $(el) as cheerio.Cheerio<Element>;
    }
  });

  if (sectionRoot) {
    const scope = sectionRoot.parent();
    const inScope = scope.find('a.ng-kartu');
    if (inScope.length) {
      inScope.each((_, el) => push(el));
    } else {
      let sib = sectionRoot.get(0)?.nextSibling as any;
      let guard = 0;
      while (sib && guard++ < 30) {
        if (sib.type === 'tag') {
          const $sib = $(sib);
          const head = $sib.text().slice(0, 40);
          if (/^(Film Terbaru|Serial Terbaru|Anime Terbaru|Rating)/i.test(head)) {
            break;
          }
          $sib.find('a.ng-kartu').addBack('a.ng-kartu').each((_, el) => {
            if (el.type === 'tag') push(el);
          });
        }
        sib = sib.nextSibling;
      }
    }
  }

  return results;
}

function listUrl(filter: NontonGoKind | 'all', page: number): string {
  const p = Math.max(1, page | 0);

  if (filter === 'movie') {
    return p <= 1 ? `${BASE}/movie/` : `${BASE}/movie/page/${p}/`;
  }
  if (filter === 'series') {
    return p <= 1 ? `${BASE}/series/` : `${BASE}/series/page/${p}/`;
  }
  if (filter === 'anime') {
    return p <= 1 ? `${BASE}/anime/` : `${BASE}/anime/page/${p}/`;
  }
  return p <= 1 ? `${BASE}/` : `${BASE}/page/${p}/`;
}

function catToMediaType(cats: number[] = []): NontonGoKind {
  if (cats.includes(CAT.anime)) return 'anime';
  if (cats.includes(CAT.series)) return 'series';
  return 'movie';
}

function wpPostToTitle(
  post: WpPost,
  filter: NontonGoKind | 'all'
): NontonGoTitle | null {
  const mediaType = catToMediaType(post.categories);
  if (filter !== 'all' && mediaType !== filter) return null;

  const title = decodeHtmlEntities(post.title?.rendered || '').trim();
  if (!title || !post.slug) return null;
  if (BLOCKED_SLUGS.has(post.slug.toLowerCase())) return null;

  const year = post.date ? parseInt(post.date.slice(0, 4), 10) : undefined;
  const kind: NontonGoTitle['kind'] =
    mediaType === 'movie' ? 'movie' : mediaType === 'anime' ? 'anime' : 'series';

  return {
    id: post.slug,
    sourceId: 'nontongo',
    kind,
    mediaType,
    title,
    year: Number.isFinite(year) ? year : undefined,
    url: post.link || `${BASE}/${post.slug}/`,
    status: 'released',
  };
}

function listApiUrl(filter: NontonGoKind | 'all', page: number): string {
  const p = Math.max(1, page | 0);
  const params = new URLSearchParams({
    page: String(p),
    per_page: '24',
    _fields: 'id,slug,title,link,date,categories',
  });

  if (filter === 'movie') params.set('categories', String(CAT.movie));
  else if (filter === 'series') params.set('categories', String(CAT.series));
  else if (filter === 'anime') params.set('categories', String(CAT.anime));

  return `${WP_API}?${params}`;
}

function mapWpPosts(
  posts: WpPost[],
  filter: NontonGoKind | 'all'
): NontonGoTitle[] {
  if (!Array.isArray(posts)) return [];
  const results: NontonGoTitle[] = [];
  const seen = new Set<string>();
  for (const post of posts) {
    const item = wpPostToTitle(post, filter);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      results.push(item);
    }
  }
  return results;
}

export class NontonGoMovieSource implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
  id = 'nontongo';
  name = 'NontonGo';
  kind = 'movie' as const;
  baseUrl = BASE;
  supportsSearch = true;
  supportsLatest = true;
  supportsDownload = true;

  async latest(
    page = 1,
    filter: NontonGoKind | 'all' = 'all'
  ): Promise<NontonGoTitle[]> {
    try {
      const url = listApiUrl(filter, page);
      const posts = await fetchJson<WpPost[]>(url);
      return mapWpPosts(posts, filter);
    } catch (err) {
      console.warn('[nontongo] WP API latest failed, fallback HTML:', err);
      const url = listUrl(filter, page);
      const html = await fetchHtml(url);
      const $ = cheerio.load(html);
      return collectCards($, filter);
    }
  }

  async latestMovies(page = 1): Promise<NontonGoTitle[]> {
    return this.latest(page, 'movie');
  }

  async search(
    query: string,
    page = 1,
    filter: NontonGoKind | 'all' = 'all'
  ): Promise<NontonGoTitle[]> {
    const q = query.trim();
    if (!q) return [];

    const p = Math.max(1, page | 0);
    const params = new URLSearchParams({
      search: q,
      page: String(p),
      per_page: '24',
      _fields: 'id,slug,title,link,date,categories',
    });

    if (filter === 'movie') params.set('categories', String(CAT.movie));
    else if (filter === 'series') params.set('categories', String(CAT.series));
    else if (filter === 'anime') params.set('categories', String(CAT.anime));

    try {
      const posts = await fetchJson<WpPost[]>(`${WP_API}?${params}`);
      return mapWpPosts(posts, filter === 'all' ? 'all' : filter);
    } catch (err) {
      console.warn('[nontongo] WP API search failed, fallback HTML:', err);
      const enc = encodeURIComponent(q);
      const url =
        p <= 1 ? `${BASE}/?s=${enc}` : `${BASE}/page/${p}/?s=${enc}`;
      const html = await fetchHtml(url);
      const $ = cheerio.load(html);
      return collectCards($, filter);
    }
  }

  async detail(id: string): Promise<NontonGoTitle> {
    const slug = id.replace(/^\/+|\/+$/g, '');
    const url = `${BASE}/${slug}/`;
    const html = await fetchHtml(url);
    const $ = cheerio.load(html);

    const { meta: ld, video: ldVideo } = parseJsonLd($);

    let mediaType: NontonGoKind = 'movie';
    if ($('.ng-b-series').length || ld?.['@type'] === 'TVSeries') mediaType = 'series';
    else if ($('.ng-b-anime').length) mediaType = 'anime';
    else if ($('.ng-b-movie').length) mediaType = 'movie';
    else {
      const head = $('body').text().slice(0, 1500);
      if (/\bSerial\b/i.test(head)) mediaType = 'series';
      else if (/\bAnime\b/i.test(head)) mediaType = 'anime';
    }

    const title =
      ld?.name ||
      $('h1.ng-h1, h1')
        .first()
        .text()
        .replace(/^Nonton\s+(Film|Serial|Anime)\s*/i, '')
        .replace(/\s*Sub Indo.*$/i, '')
        .trim() ||
      $('title')
        .text()
        .split(/[-|]/)[0]
        .replace(/Nonton\s+(Film|Serial|Anime)/i, '')
        .trim();

    const cover =
      ld?.image ||
      ldVideo?.thumbnailUrl ||
      $('#ng-play').attr('style')?.match(/url\(['"]?([^'")]+)/)?.[1] ||
      $('meta[property="og:image"]').attr('content');

    const description =
      ld?.description ||
      ldVideo?.description ||
      $('meta[name="description"]').attr('content') ||
      undefined;

    let genres: string[] = Array.isArray(ld?.genre)
      ? ld.genre
      : typeof ld?.genre === 'string'
        ? [ld.genre]
        : [];

    if (genres.length === 0) {
      $('a[href*="/genre/"]').each((_, el) => {
        const g = $(el).text().trim();
        if (g && g.length < 30 && !genres.includes(g)) genres.push(g);
      });
    }

    const metaLine =
      $('h1').first().parent().text() ||
      $('[class*="meta"], .ng-meta').first().text() ||
      '';

    const year = ld?.datePublished
      ? parseInt(String(ld.datePublished).slice(0, 4), 10)
      : parseYear(metaLine);

    const duration =
      mediaType === 'movie' ? parseDurationToMinutes(metaLine) : undefined;

    const rating = parseRating(
      metaLine.match(/★\s*([\d.]+)/)?.[0] || metaLine
    );

    let episodes: number | undefined;
    if (mediaType !== 'movie') {
      episodes =
        parseEpisodeCount($('.ng-b-eps').first().text()) ||
        parseEpisodeCount(metaLine);
    }

    let country: string | undefined;
    let director: string | undefined;
    let cast: string[] | undefined;

    const bodyText = $('body').text();
    const countryM = bodyText.match(/Negara\s+([^\n]+)/i);
    if (countryM) country = countryM[1].trim().split('\n')[0].trim();
    const directorM = bodyText.match(/Sutradara\s+([^\n]+)/i);
    if (directorM) director = directorM[1].trim().split('\n')[0].trim();
    const castM = bodyText.match(/Pemeran\s+([^\n]+)/i);
    if (castM) {
      cast = castM[1]
        .trim()
        .split('\n')[0]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const embedUrl =
      $('#ng-player').attr('data-src')?.trim() ||
      ldVideo?.embedUrl?.trim() ||
      undefined;

    const streams: MovieStream[] = [];
    const servers: MovieServer[] = [];

    if (embedUrl) {
      const serverId = '1';
      const serverName = this.guessServerName(embedUrl);
      servers.push({ id: serverId, name: serverName, supportsDub: false });
      streams.push({
        serverId,
        serverName,
        type: 'sub',
        url: embedUrl,
        embedUrl,
      });
    }

    $('.ng-eps-t[data-src]').each((_, el) => {
      const src = $(el).attr('data-src')?.trim();
      if (!src || streams.some((s) => s.embedUrl === src)) return;
      const serverId = String(servers.length + 1);
      const serverName = $(el).text().trim() || this.guessServerName(src);
      servers.push({ id: serverId, name: serverName });
      streams.push({
        serverId,
        serverName,
        type: 'sub',
        url: src,
        embedUrl: src,
      });
    });

    const kind: NontonGoTitle['kind'] =
      mediaType === 'movie' ? 'movie' : mediaType === 'anime' ? 'anime' : 'series';

    const item: NontonGoTitle = {
      id: slug,
      sourceId: this.id,
      kind,
      mediaType,
      title: title || slug,
      cover: cover ? absoluteUrl(cover) : undefined,
      description: description || undefined,
      genres: genres.length ? genres : undefined,
      year,
      duration,
      rating,
      country,
      director,
      cast,
      servers: servers.length ? servers : undefined,
      streams: streams.length ? streams : undefined,
      url,
      status: 'released',
    };

    if (episodes != null) {
      item.episodes = episodes;
      item.latestEpisode = episodes;
      item.chapters = episodes;
    }

    return item;
  }

  async streams(id: string): Promise<MovieStream[]> {
    return (await this.detail(id)).streams || [];
  }

  private guessServerName(embedUrl: string): string {
    try {
      const host = new URL(embedUrl).hostname.replace(/^www\./, '');
      if (host.includes('putarin')) return 'Putarin';
      if (host.includes('megaplay')) return 'MegaPlay';
      if (host.includes('filemoon')) return 'Filemoon';
      if (host.includes('streamtape')) return 'Streamtape';
      if (host.includes('dood')) return 'Dood';
      return host.split('.')[0] || 'Server';
    } catch {
      return 'Server';
    }
  }
}

export const nontongoSource = new NontonGoMovieSource();
export default nontongoSource;

function asMovieTitle(item: NontonGoTitle): MovieTitle {
  const { episodes, ...movie } = item;
  return {
    ...movie,
    kind: 'movie',
    contentType: item.mediaType === 'movie' ? 'movie' : 'series',
    totalEpisodes: episodes,
    episodeBadge: episodes == null ? undefined : String(episodes)
  };
}

export const nontongoMovieSource: MovieRegistrySource = {
  id: nontongoSource.id,
  name: nontongoSource.name,
  kind: 'movie',
  meta: nontongoSource.meta,
  supportsSearch: nontongoSource.supportsSearch,
  supportsLatest: nontongoSource.supportsLatest,
  supportsDownload: nontongoSource.supportsDownload,
  async latest(page = 1) {
    return (await nontongoSource.latest(page, 'movie')).map(asMovieTitle);
  },
  async search(query, page = 1) {
    return (await nontongoSource.search(query, page, 'movie')).map(asMovieTitle);
  },
  async detail(id) {
    return asMovieTitle(await nontongoSource.detail(id));
  },
  async streams(id) {
    return (await nontongoSource.streams?.(id)) || [];
  }
};