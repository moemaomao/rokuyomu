/**
 * SoapToday (soaptoday3.com) — Movie & Series
 *
 * Latest  : /home/  (mix Movies + TV Series sections, target 24 titles)
 *           page > 1 → /genre/action/page/{n}/ (paginated listing)
 * Search  : /?s={q}&page={n}
 * Detail  : /movie/{slug}/  or  /serie/{id}/{slug}/
 * Episode : /serie/{id}-{season}-{ep}/{slug}/
 * Streams : /play/ page → video.js <source> MP4 (same player as site)
 *           Direct MP4 only — never embed the site /play/ page
 * Downloads: site gates download behind /register — omitted unless real hoster links appear
 *
 * Episode badge from SERIE badge / episode list count / 1xN labels.
 * Cloudflare may appear → use fetchWithCf.
 */

import * as cheerio from 'cheerio';
import { isTag, type Element } from 'domhandler';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieEpisode,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://soaptoday3.com';
const SOURCE_ID = 'soaptoday';
const SOURCE_NAME = 'SoapToday';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const TMDB_KEY = '484366b7235bc8db84aba0f9e3b1bec6';
const TMDB_BASES = [
	'https://api.tmdb.org/3',
	'https://db.videasy.net/3',
	'https://jumpfreedom.com/3'
];

const MOVIE_EMBEDS: Array<{ id: string; name: string; url: (id: string) => string }> = [
	{ id: 'vidsrc-me', name: 'Vidsrc.me', url: (id) => `https://vidsrc.me/embed/movie?tmdb=${id}` },
	{ id: 'vidsrc-cc', name: 'Vidsrc.cc', url: (id) => `https://vidsrc.cc/v2/embed/movie/${id}` },
	{ id: 'vidsrc-mov', name: 'Vidsrc.mov', url: (id) => `https://vidsrc.mov/embed/movie/${id}` },
	{ id: 'vidfast', name: 'VidFast', url: (id) => `https://vidfast.pro/movie/${id}?autoPlay=true` },
	{ id: 'videasy', name: 'Videasy', url: (id) => `https://player.videasy.net/movie/${id}` },
	{ id: 'vidlink', name: 'VidLink', url: (id) => `https://vidlink.pro/movie/${id}?autoplay=true&title=true` },
	{ id: 'autoembed', name: 'AutoEmbed', url: (id) => `https://test.autoembed.cc/embed/movie/${id}` },
	{ id: 'rivestream', name: 'RiveStream', url: (id) => `https://rivestream.org/embed?type=movie&id=${id}` }
];

const TV_EMBEDS: Array<{
	id: string;
	name: string;
	url: (id: string, s: number, e: number) => string;
}> = [
	{
		id: 'vidsrc-me',
		name: 'Vidsrc.me',
		url: (id, s, e) => `https://vidsrc.me/embed/tv?tmdb=${id}&season=${s}&episode=${e}`
	},
	{ id: 'vidsrc-cc', name: 'Vidsrc.cc', url: (id, s, e) => `https://vidsrc.cc/v2/embed/tv/${id}/${s}/${e}` },
	{ id: 'vidsrc-mov', name: 'Vidsrc.mov', url: (id, s, e) => `https://vidsrc.mov/embed/tv/${id}/${s}/${e}` },
	{ id: 'vidfast', name: 'VidFast', url: (id, s, e) => `https://vidfast.pro/tv/${id}/${s}/${e}?autoPlay=true` },
	{ id: 'videasy', name: 'Videasy', url: (id, s, e) => `https://player.videasy.net/tv/${id}/${s}/${e}` },
	{
		id: 'vidlink',
		name: 'VidLink',
		url: (id, s, e) => `https://vidlink.pro/tv/${id}/${s}/${e}?autoplay=true&title=true`
	},
	{ id: 'autoembed', name: 'AutoEmbed', url: (id, s, e) => `https://test.autoembed.cc/embed/tv/${id}/${s}/${e}` },
	{
		id: 'rivestream',
		name: 'RiveStream',
		url: (id, s, e) => `https://rivestream.org/embed?type=tv&id=${id}&season=${s}&episode=${e}`
	}
];

const BLOCKED_SLUGS = new Set([
	'page',
	'search',
	'genre',
	'category',
	'country',
	'year',
	'quality',
	'tv',
	'series',
	'serie',
	'movie',
	'movies',
	'home',
	'cast',
	'director',
	'tag',
	'author',
	'wp-admin',
	'wp-content',
	'wp-json',
	'feed',
	'comments',
	'login',
	'register',
	'contact',
	'about',
	'dmca',
	'play',
	'filter'
]);

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function cleanId(id: string): string {
	let s = String(id || '').trim();
	if (!s) return '';
	if (s.startsWith('http')) {
		try {
			s = new URL(s).pathname;
		} catch {
			/* ignore */
		}
	}
	s = s.replace(/^\/+|\/+$/g, '').replace(/\/play\/?$/i, '');
	const parts = s.split('/').filter(Boolean);
	if (!parts.length) return '';

	if (parts[0] === 'movie' && parts[1]) {
		return `movie/${parts[1]}`;
	}
	if (parts[0] === 'serie' && parts[1]) {
		if (parts[2]) return `serie/${parts[1]}/${parts[2]}`;
		return `serie/${parts[1]}`;
	}
	return parts.join('/');
}

function slugFromHref(href: string): string {
	try {
		const u = new URL(absUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		if (!parts.length) return '';
		if (parts[0] === 'movie' && parts[1]) {
			const slug = parts[1].replace(/\.html?$/i, '');
			if (BLOCKED_SLUGS.has(slug.toLowerCase())) return '';
			return `movie/${slug}`;
		}
		if (parts[0] === 'serie' && parts[1]) {
			const idPart = parts[1];
			const slug = (parts[2] || '').replace(/\.html?$/i, '');
			if (slug && !BLOCKED_SLUGS.has(slug.toLowerCase())) {
				return `serie/${idPart}/${slug}`;
			}
			return `serie/${idPart}`;
		}
		return '';
	} catch {
		return '';
	}
}

function imgSrc($img: cheerio.Cheerio<any>): string {
	return (
		$img.attr('data-src') ||
		$img.attr('data-lazy-src') ||
		$img.attr('data-original') ||
		$img.attr('src') ||
		''
	).trim();
}

function parseYear(text: string): number | undefined {
	const m = String(text || '').match(/\b(19|20)\d{2}\b/);
	if (!m) return undefined;
	const y = parseInt(m[0], 10);
	return y >= 1900 && y <= 2099 ? y : undefined;
}

function parseRating(text: string): number | undefined {
	const m = String(text || '').replace(',', '.').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return n > 0 && n <= 10 ? n : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/(\d+)\s*h(?:ours?)?\s*(\d+)?\s*m/i);
	if (hm) {
		return parseInt(hm[1], 10) * 60 + (hm[2] ? parseInt(hm[2], 10) : 0);
	}
	const m = t.match(/(\d+)\s*min/i);
	if (m) return parseInt(m[1], 10);
	return undefined;
}

function isSeriesId(id: string): boolean {
	return /^serie\//i.test(id);
}

function isEpisodeId(id: string): boolean {
	const parts = id.split('/');
	if (parts[0] !== 'serie' || !parts[1]) return false;
	return /^\d+-\d+-\d+/.test(parts[1]);
}

function detailUrl(id: string): string {
	const slug = cleanId(id);
	if (!slug) return BASE;
	return `${BASE}/${slug}/`;
}

function playUrl(id: string): string {
	const slug = cleanId(id);
	if (!slug) return BASE;
	return `${BASE}/${slug}/play/`;
}

async function loadHtml(url: string): Promise<cheerio.CheerioAPI> {
	const res = await fetchWithCf(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'en-US,en;q=0.9',
			Referer: BASE + '/'
		}
	});
	const html = typeof res === 'string' ? res : await (res as Response).text?.() ?? String(res);
	return cheerio.load(html);
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link =
		root.find('a[href*="/movie/"], a[href*="/serie/"]').first().length
			? root.find('a[href*="/movie/"], a[href*="/serie/"]').first()
			: root.find('a[href]').first();
	const href = link.attr('href') || '';
	if (!href) return null;
	if (/\/(genre|cast|director|category|page|register)\//i.test(href)) return null;

	const id = slugFromHref(href);
	if (!id) return null;

	const titleEl = root.find('.Title').first();
	let title = titleEl.clone().children().remove().end().text().replace(/\s+/g, ' ').trim();
	if (!title) {
		title =
			link.attr('title')?.trim() ||
			root.find('img').attr('alt')?.trim() ||
			titleEl.text().replace(/\s+/g, ' ').trim() ||
			'';
	}

	title = title.replace(/\s*(MOVIE|SERIE|TV|SERIES)\s*$/i, '').trim();
	if (!title || title.length < 2) return null;

	const img = root.find('img').first();
	const coverRaw = imgSrc(img);
	const cover =
		coverRaw && !/loading\.gif|logo\.png|user\.svg/i.test(coverRaw)
			? absUrl(coverRaw)
			: undefined;

	const vote = root.find('.Vote').first().text().trim();
	const rating = parseRating(vote);
	const yearText = root.find('.Date, .Year').first().text().trim();
	const year = parseYear(yearText) || parseYear(title);
	const quality = root.find('.Qlty').first().text().replace(/\s+/g, ' ').trim();

	const badge =
		root.find('.TpTv').first().text().replace(/\s+/g, ' ').trim() ||
		root.find('.Year').first().text().replace(/\s+/g, ' ').trim();

	const series =
		isSeriesId(id) ||
		/^serie$/i.test(badge) ||
		/\b(tv\s*series|series)\b/i.test(badge) ||
		/^\d+x\d+$/i.test(badge);

	const item: MovieTitle = {
		id,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title,
		cover,
		year,
		rating,
		status: series ? 'ongoing' : 'released'
	};

	if (quality) (item as any).quality = quality;

	if (series) {
		item.contentType = 'series';
		if (/^\d+x\d+$/i.test(badge)) {
			item.episodeBadge = badge.toUpperCase();
		} else {
			item.episodeBadge = 'SERIE';
		}
	}

	return item;
}

function collectCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const results: MovieTitle[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		if (!isTag(el)) return;
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	const movieSection = $('.home-movies, section.home-movies').first();
	const seriesSection = $('.home-series, section.home-series').first();

	if (movieSection.length || seriesSection.length) {
		movieSection.find('.TPostMv, .item').each((_, el) => {
			if (results.length < limit) push(el);
		});
		seriesSection.find('.TPostMv, .item').each((_, el) => {
			if (results.length < limit) push(el);
		});
	}

	if (results.length < limit) {
		$('.MovieList .TPostMv, .TPostMv, article.TPost').each((_, el) => {
			if (results.length < limit) push(el);
		});
	}

	if (results.length < limit) {
		$('a[href*="/movie/"], a[href*="/serie/"]').each((_, el) => {
			const $a = $(el);
			if ($a.find('img').length && results.length < limit) push(el);
		});
	}

	return results.slice(0, limit);
}

function extractMeta($: cheerio.CheerioAPI): Record<string, string> {
	const meta: Record<string, string> = {};

	const set = (key: string, value: string) => {
		const k = key.toLowerCase().replace(/[:\s]+$/g, '').trim();
		const v = value.replace(/\s+/g, ' ').trim();
		if (!k || !v || v.length > 500) return;
		meta[k] = v;
	};

	$('.InfoList li, ul.InfoList li').each((_, el) => {
		const $li = $(el);
		const strong = $li.find('strong').first().text().replace(/[:\s]+$/g, '').trim();
		if (!strong) return;
		const clone = $li.clone();
		clone.find('strong').remove();
		const value = clone.text().replace(/\s+/g, ' ').replace(/^[,:\s]+/, '').trim();
		set(strong, value);
	});

	const genres: string[] = [];
	$('.InfoList a[href*="/genre/"], a[href*="/genre/"]').each((_, el) => {
		const g = $(el).text().replace(/\s+/g, ' ').trim();
		if (g && g.length < 40 && !genres.includes(g)) genres.push(g);
	});
	if (genres.length) meta['genre'] = genres.join(', ');

	return meta;
}

function extractDescription($: cheerio.CheerioAPI): string {
	const d =
		$('.Description').first().text().replace(/\s+/g, ' ').trim() ||
		$('[itemprop="description"]').first().text().replace(/\s+/g, ' ').trim() ||
		$('.entry-content p').first().text().replace(/\s+/g, ' ').trim() ||
		'';
	return d.replace(/^Watch\s+.+\s+FMovies?\.\s*/i, '').trim();
}

function extractCover($: cheerio.CheerioAPI): string | undefined {
	const og =
		$('meta[property="og:image"]').attr('content') ||
		$('meta[name="twitter:image"]').attr('content') ||
		$('meta[property="og:image:secure_url"]').attr('content') ||
		'';
	if (og && /^https?:\/\//i.test(og) && !/loading\.gif|logo\.png/i.test(og)) {
		return absUrl(og);
	}

	const candidates: string[] = [];
	$('img').each((_, el) => {
		const raw = imgSrc($(el));
		if (!raw || /loading\.gif|logo\.png|user\.svg|favicon/i.test(raw)) return;
		if (!/themoviedb|tmdb|poster|w780|w1280|w500|w342/i.test(raw)) return;
		candidates.push(absUrl(raw));
	});

	const score = (u: string) => {
		if (/w1280|original/i.test(u)) return 4;
		if (/w780|w500/i.test(u)) return 3;
		if (/w342|w300/i.test(u)) return 2;
		if (/w185|w92/i.test(u)) return 1;
		return 0;
	};
	candidates.sort((a, b) => score(b) - score(a));
	if (candidates[0]) return candidates[0];

	const fallback = $('.Image img, .Objf img, figure.Objf img').filter((_, el) => {
		const raw = imgSrc($(el));
		return !!raw && !/loading\.gif|logo\.png|user\.svg/i.test(raw);
	});
	if (fallback.length) {
		const raw = imgSrc(fallback.first());
		if (raw) return absUrl(raw);
	}
	return undefined;
}

function extractEpisodes($: cheerio.CheerioAPI): MovieEpisode[] {
	const episodes: MovieEpisode[] = [];
	const seen = new Set<string>();

	$('.all-episodes a[href*="/serie/"], .episodes a[href*="/serie/"], ul.episodes a[href]').each(
		(_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const id = slugFromHref(href);
			if (!id || !isEpisodeId(id) || seen.has(id)) return;
			seen.add(id);

			const text = $a.text().replace(/\s+/g, ' ').trim();
			const yearLabel = $a.find('.Year').text().trim();
			let season: number | undefined;
			let number: number | undefined;

			const mx = (yearLabel || text).match(/(\d+)\s*[x×]\s*(\d+)/i);
			if (mx) {
				season = parseInt(mx[1], 10);
				number = parseInt(mx[2], 10);
			} else {
				const idPart = id.split('/')[1] || '';
				const im = idPart.match(/^(\d+)-(\d+)-(\d+)/);
				if (im) {
					season = parseInt(im[2], 10);
					number = parseInt(im[3], 10);
				}
			}

			const title =
				$a.find('.Title, h2').first().text().replace(/\s+/g, ' ').trim() ||
				(number != null ? `Episode ${number}` : text) ||
				id;

			episodes.push({
				id,
				title,
				number,
				season,
				episodeId: id
			});
		}
	);

	episodes.sort((a, b) => {
		const sa = a.season ?? 0;
		const sb = b.season ?? 0;
		if (sa !== sb) return sa - sb;
		return (a.number ?? 0) - (b.number ?? 0);
	});

	return episodes;
}

function pageTitle($: cheerio.CheerioAPI): string {
	const h1 = $('h1').first().text().replace(/\s+/g, ' ').trim();
	if (h1 && h1.length > 1) {
		return h1
			.replace(/\(\d{4}\)/g, '')
			.replace(/\s*(MOVIE|SERIE|Full Movies? Online.*)$/i, '')
			.trim();
	}
	const og = $('meta[property="og:title"]').attr('content') || '';
	return og
		.split('|')[0]
		.replace(/\(\d{4}\)/g, '')
		.replace(/\s*(Full Movies? Online.*|Soap2[dD]ay.*)$/i, '')
		.trim();
}

function pageYear($: cheerio.CheerioAPI): number | undefined {
	const t =
		$('h1').first().text() +
		' ' +
		($('meta[property="og:title"]').attr('content') || '') +
		' ' +
		$('.Date').first().text();
	const m = t.match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

async function tmdbGet<T = any>(path: string): Promise<T> {
	const qs = path.includes('?') ? '&' : '?';
	const suffix = path.includes('api_key=') ? path : `${path}${qs}api_key=${TMDB_KEY}`;
	let lastErr: unknown;
	for (const base of TMDB_BASES) {
		const url = `${base}${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
		try {
			const res = await fetchWithCf(url, {
				headers: { 'User-Agent': UA, Accept: 'application/json', Referer: `${BASE}/` }
			});
			const text =
				typeof res === 'string' ? res : await (res as Response).text?.() ?? String(res);
			const data = JSON.parse(text);
			if (data?.status_code === 7 || data?.success === false) {
				throw new Error(data.status_message || 'TMDB error');
			}
			return data as T;
		} catch (e) {
			lastErr = e;
		}
	}
	throw lastErr || new Error('TMDB failed');
}

async function resolveTmdbId(
	title: string,
	kind: 'movie' | 'tv',
	year?: number
): Promise<string | null> {
	const q = title.replace(/\s+/g, ' ').trim();
	if (!q) return null;
	try {
		const path =
			kind === 'tv'
				? `/search/tv?query=${encodeURIComponent(q)}&page=1`
				: `/search/movie?query=${encodeURIComponent(q)}&page=1`;
		const data = await tmdbGet<{ results?: any[] }>(path);
		const results = data.results || [];
		if (!results.length) return null;
		if (year) {
			const hit = results.find((r) => {
				const d = String(r.release_date || r.first_air_date || '').slice(0, 4);
				return d === String(year);
			});
			if (hit?.id) return String(hit.id);
		}
		return results[0]?.id != null ? String(results[0].id) : null;
	} catch (e) {
		console.warn('[SoapToday] TMDB resolve failed:', e);
		return null;
	}
}

function externalMovieStreams(tmdbId: string): MovieStream[] {
	return MOVIE_EMBEDS.map((e) => {
		const url = e.url(tmdbId);
		return {
			serverId: e.id,
			serverName: e.name,
			type: 'sub' as const,
			url,
			embedUrl: url
		};
	});
}

function externalTvStreams(tmdbId: string, season: number, episode: number): MovieStream[] {
	return TV_EMBEDS.map((e) => {
		const url = e.url(tmdbId, season, episode);
		return {
			serverId: e.id,
			serverName: e.name,
			type: 'sub' as const,
			url,
			embedUrl: url
		};
	});
}

async function extractStreamsFromPlay(
	$: cheerio.CheerioAPI,
	id: string
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const series = isSeriesId(id) || isEpisodeId(id);
	const title = pageTitle($);
	const year = pageYear($);

	let season = 1;
	let episode = 1;
	if (isEpisodeId(id)) {
		const idPart = cleanId(id).split('/')[1] || '';
		const im = idPart.match(/^(\d+)-(\d+)-(\d+)/);
		if (im) {
			season = parseInt(im[2], 10) || 1;
			episode = parseInt(im[3], 10) || 1;
		}
	}

	const tmdbId = await resolveTmdbId(title, series ? 'tv' : 'movie', year);
	if (tmdbId) {
		const embeds = series
			? externalTvStreams(tmdbId, season, episode)
			: externalMovieStreams(tmdbId);
		for (const s of embeds) {
			if (seen.has(s.url)) continue;
			seen.add(s.url);
			streams.push(s);
		}
	}

	const trailerUrls = new Set<string>();
	$('video source, #my-video source, #video-player source').each((_, el) => {
		const src = ($(el).attr('src') || '').trim();
		if (src && /^https?:\/\//i.test(src)) trailerUrls.add(src);
	});
	if (trailerUrls.size) {
		const src = [...trailerUrls][0];
		streams.push({
			serverId: 'trailer',
			serverName: 'Site trailer (preview)',
			type: 'sub',
			quality: 'Trailer',
			url: src
		});
	}

	$('iframe[src], iframe[data-src], iframe[data-lazy-src]').each((i, el) => {
		const $f = $(el);
		const src = ($f.attr('src') || $f.attr('data-src') || $f.attr('data-lazy-src') || '').trim();
		if (!src || src.startsWith('about:')) return;
		if (/google|facebook|twitter|ads|doubleclick|analytics/i.test(src)) return;
		const url = absUrl(src);
		try {
			const host = new URL(url).hostname.replace(/^www\./, '');
			const baseHost = new URL(BASE).hostname.replace(/^www\./, '');
			if (host === baseHost || /soaptoday3\.com$/i.test(host)) return;
		} catch {
			return;
		}
		if (seen.has(url)) return;
		seen.add(url);
		streams.push({
			serverId: `embed-${i + 1}`,
			serverName: `Embed ${i + 1}`,
			type: 'sub',
			url,
			embedUrl: url
		});
	});

	return streams;
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();
	let n = 0;

	$('a[href]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const text = $a.text().replace(/\s+/g, ' ').trim();
		if (!href || href.startsWith('#') || /\/register/i.test(href)) return;
		if (!/^https?:\/\//i.test(href) && !href.startsWith('//')) return;
		const url = absUrl(href);
		if (seen.has(url)) return;
		if (!isDownloadHost(url, text)) return;
		if (/soaptoday3\.com/i.test(url)) return;
		seen.add(url);
		n += 1;
		const quality =
			text.match(/\b(360p|480p|720p|1080p|2160p|4k|hd)\b/i)?.[1]?.toUpperCase() || undefined;
		downloads.push({
			serverId: `dl-${n}`,
			serverName: text.slice(0, 60) || `Download ${n}`,
			type: 'sub',
			quality,
			url
		});
	});

	return downloads;
}

function isDownloadHost(url: string, text = ''): boolean {
	const u = `${url} ${text}`.toLowerCase();
	return /gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|zippyshare|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzheavier|safelinkearn|drive\.google|uptobox|filespayouts|filemoon|dood|buzz|vidplayz|github/i.test(
		u
	);
}

class SoapTodayMovieSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);

		if (p === 1) {
			const $ = await loadHtml(`${BASE}/home/`);
			return collectCards($, PAGE_SIZE);
		}

		const url =
			p === 2
				? `${BASE}/genre/action/page/2/`
				: `${BASE}/genre/action/page/${p}/`;
		const $ = await loadHtml(url);
		const items = collectCards($, PAGE_SIZE);
		if (items.length) return items;

		return [];
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);
		const url =
			p <= 1
				? `${BASE}/?s=${encodeURIComponent(q)}`
				: `${BASE}/?s=${encodeURIComponent(q)}&page=${p}`;
		const $ = await loadHtml(url);
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const slug = cleanId(id);
		if (!slug) {
			return {
				id: String(id),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: String(id)
			};
		}

		const url = detailUrl(slug);
		const $ = await loadHtml(url);

		const h1 =
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('.Title').first().text().replace(/\s+/g, ' ').trim() ||
			$('title').text().split('|')[0]?.trim() ||
			slug;

		const title = h1
			.replace(/\s*\(\d{4}\)\s*/g, ' ')
			.replace(/\s+/g, ' ')
			.replace(/\s*(MOVIE|SERIE)\s*$/i, '')
			.trim();

		const meta = extractMeta($);
		const description = extractDescription($);
		const cover = extractCover($);
		const genres = meta['genre']
			? meta['genre'].split(/[,/|]/).map((s) => s.trim()).filter(Boolean)
			: [];
		const year =
			parseYear(meta['year'] || meta['release'] || meta['released'] || '') ||
			parseYear(h1) ||
			parseYear($('.Date').first().text());
		const rating =
			parseRating(meta['rating'] || meta['score'] || '') ||
			parseRating($('.Vote').first().text());
		const duration = parseDurationMinutes(
			meta['duration'] || meta['runtime'] || meta['time'] || ''
		);

		const series = isSeriesId(slug) || isEpisodeId(slug);
		const episodes = series ? extractEpisodes($) : [];

		let streams: MovieStream[] = [];
		let downloads: MovieStream[] = [];
		try {
			const playTarget = isEpisodeId(slug)
				? slug
				: episodes.length
					? episodes[0].id
					: slug;
			const $play = await loadHtml(playUrl(playTarget));
			streams = await extractStreamsFromPlay($play, playTarget);
			downloads = extractDownloads($play);
			if (!downloads.length) downloads = extractDownloads($);
		} catch (err) {
			console.warn(`[SoapToday] streams load failed for ${slug}:`, err);
		}

		const servers: MovieServer[] = streams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		const item: MovieTitle = {
			id: slug,
			sourceId: SOURCE_ID,
			kind: 'movie',
			title,
			cover,
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			year,
			status: series ? (episodes.length ? 'ongoing' : 'released') : 'released',
			duration: series ? undefined : duration,
			rating,
			servers: servers.length ? servers : undefined,
			streams: streams.length ? streams : undefined
		};

		if (meta['also known as'] || meta['original title'] || meta['aka']) {
			const alt = meta['also known as'] || meta['original title'] || meta['aka'];
			item.altTitles = alt
				.split(/[,;/|]/)
				.map((s) => s.trim())
				.filter(Boolean);
		}

		if (meta['director']) (item as any).director = meta['director'];
		if (meta['country']) (item as any).country = meta['country'];
		if (meta['studio'] || meta['production']) {
			(item as any).studio = meta['studio'] || meta['production'];
		}
		if (meta['producer'] || meta['producers']) {
			(item as any).producers = meta['producer'] || meta['producers'];
		}
		if (meta['network']) (item as any).network = meta['network'];
		if (meta['quality']) (item as any).quality = meta['quality'];
		if (meta['language']) (item as any).language = meta['language'];
		if (meta['cast'] || meta['actors'] || meta['stars']) {
			const castRaw = meta['cast'] || meta['actors'] || meta['stars'] || '';
			(item as any).cast = castRaw
				.split(/[,;]/)
				.map((s) => s.trim())
				.filter(Boolean);
		}

		if (series) item.contentType = 'series';
		if (episodes.length) {
			(item as any).episodes = episodes;
			(item as any).totalEpisodes = episodes.length;
			item.episodeBadge = `Eps ${episodes.length}`;
		} else if (series) {
			item.episodeBadge = 'SERIE';
		}

		(item as any).url = url;
		if (downloads.length) {
			(item as any).downloads = downloads;
			item.streams = [...(item.streams || []), ...downloads];
		}

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const slug = cleanId(id);
		if (!slug) return [];

		if (isEpisodeId(slug) || slug.startsWith('movie/')) {
			const $ = await loadHtml(playUrl(slug));
			const embeds = await extractStreamsFromPlay($, slug);
			const downloads = extractDownloads($);
			return [...embeds, ...downloads];
		}

		if (slug.startsWith('serie/')) {
			const $ = await loadHtml(detailUrl(slug));
			const episodes = extractEpisodes($);
			if (episodes.length) {
				return this.streams(episodes[0].id);
			}
			const $play = await loadHtml(playUrl(slug));
			return await extractStreamsFromPlay($play, slug);
		}

		const detail = await this.detail(slug);
		return detail.streams || [];
	}
}

export const soaptodaySource = new SoapTodayMovieSource();
export default soaptodaySource;
