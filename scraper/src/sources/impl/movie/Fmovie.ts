/**
 * Fmovie (fmovie.win) — Movie & Series
 *
 * Latest  : /home/  (mix Movies + TV Series sections, target 24 titles)
 *           page > 1 → /genre/action/page/{n}/ (paginated listing)
 * Search  : /?s={q}&page={n}
 * Detail  : /movie/{slug}/  or  /serie/{id}/{slug}/
 * Episode : /serie/{id}-{season}-{ep}/{slug}/
 * Streams : /play/ page → video.js <source> MP4 (same player as site)
 *           embedUrl points to site play page when no third-party iframe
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

const BASE = 'https://fmovie.win';
const SOURCE_ID = 'fmovie';
const SOURCE_NAME = 'Fmovie';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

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
			const yearLabel = $a.find('.Year').text().trim(); // e.g. 1x3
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

function extractStreamsFromPlay($: cheerio.CheerioAPI, id: string): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	$('video source, #my-video source, #video-player source').each((i, el) => {
		const $s = $(el);
		const src = ($s.attr('src') || '').trim();
		if (!src || !/^https?:\/\//i.test(src)) return;
		const label = ($s.attr('label') || $s.attr('data-quality') || '').trim() || `Source ${i + 1}`;
		const key = `${src}|${label}`;
		if (seen.has(key)) return;
		seen.add(key);
		streams.push({
			serverId: `mp4-${label.replace(/\s+/g, '').toLowerCase() || i + 1}`,
			serverName: label,
			type: 'sub',
			quality: label,
			url: src
		});
	});

	const html = $.html();
	const jsSrcRe =
		/(?:player\.src\s*\(\s*\{\s*src\s*:\s*|src\s*:\s*)['"](https?:\/\/[^'"]+\.(?:mp4|m3u8)[^'"]*)['"]/gi;
	let jm: RegExpExecArray | null;
	while ((jm = jsSrcRe.exec(html))) {
		const src = jm[1];
		const key = `${src}|js`;
		if (seen.has(key) || seen.has(`${src}|`)) continue;
		let already = false;
		for (const s of seen) {
			if (s.startsWith(src + '|')) {
				already = true;
				break;
			}
		}
		if (already) continue;
		seen.add(key);
		const isHls = /\.m3u8/i.test(src);
		streams.push({
			serverId: `mp4-js-${streams.length + 1}`,
			serverName: isHls ? 'HLS' : 'MP4',
			type: 'sub',
			quality: isHls ? 'HLS' : 'HD',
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
			if (host === baseHost || /fmovie\.win$/i.test(host)) return;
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
		if (/fmovie\.win/i.test(url)) return;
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

class FmovieMovieSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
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
			streams = extractStreamsFromPlay($play, playTarget);
			downloads = extractDownloads($play);
			if (!downloads.length) downloads = extractDownloads($);
		} catch (err) {
			console.warn(`[Fmovie] streams load failed for ${slug}:`, err);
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
			const embeds = extractStreamsFromPlay($, slug);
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
			return extractStreamsFromPlay($play, slug);
		}

		const detail = await this.detail(slug);
		return detail.streams || [];
	}
}

export const fmovieSource = new FmovieMovieSource();
export default fmovieSource;
