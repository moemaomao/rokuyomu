/**
 * Cineby (cineby.rocks) — Movie & Series
 *
 * Catalogue is TMDB-backed SSR:
 *   Home   : /  (hero + poster rails)
 *   Browse : /browse?type=movie|tv&page={n}
 *   Search : /search?q={q}
 *   Detail : /movie/{tmdbId}  |  /tv/{tmdbId}
 *   Watch  : /watch/movie/{tmdbId}
 *            /watch/tv/{tmdbId}?s={season}&e={episode}
 *
 * Streams: multi-origin iframe embeds from data-player-context:
 *   cinesrc.st, vidcore.io, vidnest.fun, vidlink.pro,
 *   vidsrcme.ru, vidgod.site, embed.filmu.in, vidbolt.xyz
 *
 * Cloudflare challenge is active → use fetchWithCf (Byparr).
 */

import * as cheerio from 'cheerio';
import { isTag, type Element } from 'domhandler';
import { fetchWithCf } from '../../../fetchWithCf';
import type {
	IMovieSource,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../../sources/types-movie';

const BASE = 'https://cineby.rocks';
const SOURCE_ID = 'cineby';
const SOURCE_NAME = 'Cineby';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const EMBED_ORIGINS: Array<{ key: string; name: string; origin: string }> = [
	{ key: 'cinesrc', name: 'Nova', origin: 'https://cinesrc.st' },
	{ key: 'vidcore', name: 'Crimson', origin: 'https://vidcore.io' },
	{ key: 'vidnest', name: 'Helix', origin: 'https://vidnest.fun' },
	{ key: 'vidlink', name: 'Astra', origin: 'https://vidlink.pro' },
	{ key: 'vidsrc', name: 'Ironclad', origin: 'https://vidsrcme.ru' },
	{ key: 'vidgod', name: 'Vale', origin: 'https://vidgod.site' },
	{ key: 'filmu', name: 'Lumen', origin: 'https://embed.filmu.in' },
	{ key: 'vidbolt', name: 'Cipher', origin: 'https://vidbolt.xyz' }
];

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
	s = s.replace(/^\/+|\/+$/g, '');
	const parts = s.split('/').filter(Boolean);
	if (parts[0] === 'watch' && parts[1] && parts[2]) {
		return `${parts[1]}/${parts[2]}${parts[3] ? `/${parts[3]}` : ''}${parts[4] ? `/${parts[4]}` : ''}`;
	}
	if ((parts[0] === 'movie' || parts[0] === 'tv') && parts[1]) {
		return parts.slice(0, parts[0] === 'tv' && parts.length >= 4 ? 4 : 2).join('/');
	}
	if (/^\d+$/.test(parts[0] || '')) return `movie/${parts[0]}`;
	return s;
}

function parseMediaPath(href: string): { type: 'movie' | 'tv'; tmdbId: string; season?: number; episode?: number } | null {
	try {
		const u = new URL(absUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		if (parts[0] === 'watch' && (parts[1] === 'movie' || parts[1] === 'tv') && parts[2]) {
			const season = Number(u.searchParams.get('s') || parts[3] || 1) || 1;
			const episode = Number(u.searchParams.get('e') || parts[4] || 1) || 1;
			return {
				type: parts[1] as 'movie' | 'tv',
				tmdbId: parts[2],
				season: parts[1] === 'tv' ? season : undefined,
				episode: parts[1] === 'tv' ? episode : undefined
			};
		}
		if ((parts[0] === 'movie' || parts[0] === 'tv') && parts[1]) {
			return {
				type: parts[0] as 'movie' | 'tv',
				tmdbId: parts[1],
				season: parts[0] === 'tv' && parts[2] ? Number(parts[2]) || 1 : undefined,
				episode: parts[0] === 'tv' && parts[3] ? Number(parts[3]) || 1 : undefined
			};
		}
	} catch {
		/* ignore */
	}
	return null;
}

function unwrapPoster(src: string): string {
	if (!src) return '';
	try {
		const u = new URL(src.startsWith('http') ? src : absUrl(src));
		if (u.hostname.includes('wsrv.nl') || u.hostname.includes('wsrv')) {
			const inner = u.searchParams.get('url');
			if (inner) return decodeURIComponent(inner);
		}
	} catch {
		/* ignore */
	}
	if (src.startsWith('/')) {
		if (/^\/[a-zA-Z0-9]+\.(jpg|png|webp)/i.test(src)) {
			return `https://image.tmdb.org/t/p/w500${src}`;
		}
		return absUrl(src);
	}
	return src;
}

function parseYear(text: string): number | undefined {
	const m = String(text || '').match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

function parseRating(text: string): number | undefined {
	const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return n > 0 && n <= 10 ? n : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/(\d+)\s*h(?:ours?)?\s*(\d+)?\s*m/i);
	if (hm) return parseInt(hm[1], 10) * 60 + (hm[2] ? parseInt(hm[2], 10) : 0);
	const m = t.match(/(\d+)\s*(?:min|menit|m)\b/i);
	if (m) return parseInt(m[1], 10);
	return undefined;
}

async function loadHtml(url: string): Promise<cheerio.CheerioAPI> {
	const html = await fetchWithCf(url, {
		headers: {
			Referer: `${BASE}/`,
			'User-Agent': UA,
			'Accept-Language': 'en-US,en;q=0.9',
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
		}
	});
	return cheerio.load(html);
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link =
		root.is('a') && root.attr('href')
			? root
			: root.find('a[href*="/movie/"], a[href*="/tv/"]').first();
	const href = link.attr('href') || '';
	const media = parseMediaPath(href);
	if (!media) return null;

	const id = `${media.type}/${media.tmdbId}`;
	const title =
		root.find('.card-copy strong, strong').first().text().trim() ||
		link.attr('aria-label')?.replace(/^Open\s+/i, '').trim() ||
		link.attr('title')?.trim() ||
		'';
	if (!title || title.length < 2) return null;

	const img =
		root.find('img').first().attr('src') ||
		(root.attr('style') || '').match(/url\(['"]?([^'")]+)/)?.[1] ||
		'';
	const cover = unwrapPoster(img) || undefined;

	const metaText = root.find('.card-copy small, small').first().text().replace(/\s+/g, ' ').trim();
	const rating = parseRating(metaText);
	const year = parseYear(metaText);
	const isSeries =
		media.type === 'tv' ||
		/\b(tv|series)\b/i.test(metaText) ||
		/\/tv\//i.test(href);

	const item: MovieTitle = {
		id,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover,
		year,
		rating,
		status: isSeries ? 'ongoing' : 'released',
		contentType: isSeries ? 'series' : 'movie'
	};

	return item;
}

function collectCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const results: MovieTitle[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	$('article.poster-card, .poster-card').each((_, el) => {
		if (isTag(el) && results.length < limit) push(el);
	});

	if (results.length < limit) {
		$('[data-media-id][data-media-type]').each((_, el) => {
			if (!isTag(el) || results.length >= limit) return;
			const $el = $(el);
			const tmdbId = $el.attr('data-media-id') || '';
			const type = ($el.attr('data-media-type') || 'movie') as 'movie' | 'tv';
			const title = $el.attr('data-media-title') || '';
			if (!tmdbId || !title) return;
			const id = `${type}/${tmdbId}`;
			if (seen.has(id)) return;
			seen.add(id);
			const poster = $el.attr('data-media-poster') || '';
			results.push({
				id,
				sourceId: SOURCE_ID,
				kind: 'movie',
				title,
				cover: unwrapPoster(poster) || undefined,
				contentType: type === 'tv' ? 'series' : 'movie',
				status: type === 'tv' ? 'ongoing' : 'released'
			});
		});
	}

	if (results.length < Math.min(8, limit)) {
		$('a[href*="/movie/"], a[href*="/tv/"]').each((_, el) => {
			if (isTag(el) && results.length < limit) push(el);
		});
	}

	return results.slice(0, limit);
}

function extractJsonLd($: cheerio.CheerioAPI): Record<string, any> | null {
	let found: Record<string, any> | null = null;
	$('script[type="application/ld+json"]').each((_, el) => {
		if (found) return;
		try {
			const raw = $(el).html() || '';
			const data = JSON.parse(raw);
			if (data && (data['@type'] === 'Movie' || data['@type'] === 'TVSeries' || data['@type'] === 'TVEpisode')) {
				found = data;
			}
		} catch {
			/* ignore */
		}
	});
	return found;
}

function buildEmbedUrl(
	origin: string,
	type: 'movie' | 'tv',
	tmdbId: string,
	season?: number,
	episode?: number
): string {
	const base = origin.replace(/\/$/, '');
	if (type === 'tv') {
		const s = season || 1;
		const e = episode || 1;
		return `${base}/embed/tv/${tmdbId}/${s}/${e}`;
	}
	
	if (base.includes('cinesrc')) {
		return `${base}/embed/movie/${tmdbId}?color=%239b5cff&controls=true&continueprompt=true`;
	}
	return `${base}/embed/movie/${tmdbId}`;
}

function streamsFromContext(
	ctx: { id?: number | string; type?: string; season?: number; episode?: number; origins?: string[] },
	fallbackType: 'movie' | 'tv',
	fallbackId: string
): MovieStream[] {
	const tmdbId = String(ctx.id || fallbackId);
	const type = (ctx.type === 'tv' ? 'tv' : fallbackType) as 'movie' | 'tv';
	const season = ctx.season;
	const episode = ctx.episode;
	const origins =
		Array.isArray(ctx.origins) && ctx.origins.length
			? ctx.origins
			: EMBED_ORIGINS.map((o) => o.origin);

	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	for (const origin of origins) {
		const meta =
			EMBED_ORIGINS.find((o) => origin.includes(o.origin.replace('https://', '')) || origin.includes(o.key)) ||
			EMBED_ORIGINS.find((o) => origin.startsWith(o.origin));
		const name = meta?.name || origin.replace(/^https?:\/\//, '').split('/')[0];
		const key = meta?.key || name.toLowerCase();
		const url = buildEmbedUrl(origin, type, tmdbId, season, episode);
		if (seen.has(url)) continue;
		seen.add(url);
		streams.push({
			serverId: key,
			serverName: name,
			type: 'sub',
			url,
			embedUrl: url
		});
	}

	for (const o of EMBED_ORIGINS) {
		const url = buildEmbedUrl(o.origin, type, tmdbId, season, episode);
		if (seen.has(url)) continue;
		seen.add(url);
		streams.push({
			serverId: o.key,
			serverName: o.name,
			type: 'sub',
			url,
			embedUrl: url
		});
	}

	return streams;
}

function extractIframeStreams($: cheerio.CheerioAPI, type: 'movie' | 'tv', tmdbId: string): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const ctxRaw =
		$('[data-player-context]').attr('data-player-context') ||
		$('.watch-page').attr('data-player-context') ||
		'';
	if (ctxRaw) {
		try {
			const ctx = JSON.parse(ctxRaw.replace(/&quot;/g, '"'));
			return streamsFromContext(ctx, type, tmdbId);
		} catch {
			/* fall through */
		}
	}

	$('iframe.authorized-player, iframe[src*="embed"]').each((_, el) => {
		const src = ($(el).attr('src') || '').trim();
		if (!src || !/^https?:\/\//i.test(src) || seen.has(src)) return;
		seen.add(src);
		const host = (() => {
			try {
				return new URL(src).hostname;
			} catch {
				return 'Server';
			}
		})();
		streams.push({
			serverId: host.split('.')[0] || 'server',
			serverName: host,
			type: 'sub',
			url: src,
			embedUrl: src
		});
	});

	if (streams.length) return streams;
	return streamsFromContext({}, type, tmdbId);
}

export class CinebySource implements IMovieSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	baseUrl = BASE;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);

		if (p === 1) {
			const $ = await loadHtml(`${BASE}/`);
			const home = collectCards($, PAGE_SIZE);
			if (home.length >= 12) return home;
		}

		const [movies$, tv$] = await Promise.all([
			loadHtml(`${BASE}/browse?type=movie&page=${p}`),
			loadHtml(`${BASE}/browse?type=tv&page=${p}`)
		]);
		const movies = collectCards(movies$, Math.ceil(PAGE_SIZE / 2) + 4);
		const series = collectCards(tv$, Math.ceil(PAGE_SIZE / 2) + 4);

		const seen = new Set<string>();
		const merged: MovieTitle[] = [];
		const maxLen = Math.max(movies.length, series.length);
		for (let i = 0; i < maxLen && merged.length < PAGE_SIZE; i++) {
			if (i < series.length && !seen.has(series[i].id)) {
				seen.add(series[i].id);
				merged.push(series[i]);
			}
			if (merged.length >= PAGE_SIZE) break;
			if (i < movies.length && !seen.has(movies[i].id)) {
				seen.add(movies[i].id);
				merged.push(movies[i]);
			}
		}
		return merged;
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);
		const url = `${BASE}/search?q=${encodeURIComponent(q)}${p > 1 ? `&page=${p}` : ''}`;
		const $ = await loadHtml(url);
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const slug = cleanId(id);
		const media = parseMediaPath(`/${slug}`) || parseMediaPath(slug);
		if (!media) {
			throw new Error(`Invalid Cineby id: ${id}`);
		}

		const detailUrl = `${BASE}/${media.type}/${media.tmdbId}`;
		const $ = await loadHtml(detailUrl);
		const ld = extractJsonLd($);

		const title =
			ld?.name ||
			$('.detail-content h1, .title-logo').attr('alt') ||
			$('meta[property="og:title"]')
				.attr('content')
				?.replace(/^Watch\s+/i, '')
				.replace(/\s+Free Online$/i, '') ||
			$('title')
				.text()
				.replace(/^Watch\s+/i, '')
				.replace(/\s+Free Online$/i, '') ||
			`TMDB ${media.tmdbId}`;

		const overview =
			ld?.description ||
			$('.detail-overview').text().replace(/\s+/g, ' ').trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		const cover =
			unwrapPoster(
				$('meta[property="og:image"]').attr('content') ||
					$('.detail-content img, .title-logo').attr('src') ||
					''
			) || undefined;

		const rating =
			(typeof ld?.aggregateRating?.ratingValue === 'number'
				? ld.aggregateRating.ratingValue
				: parseRating(String(ld?.aggregateRating?.ratingValue || ''))) ||
			parseRating($('.meta-line .rating').text());

		const year =
			parseYear(String(ld?.datePublished || '')) || parseYear($('.meta-line').text());

		const duration =
			(ld?.duration
				? parseDurationMinutes(
						String(ld.duration).replace(/^PT/i, '').replace('H', 'h ').replace('M', 'm')
					)
				: undefined) || parseDurationMinutes($('.meta-line').text());

		const genres: string[] = Array.isArray(ld?.genre)
			? ld.genre.map(String)
			: String(ld?.genre || '')
					.split(/[·,|]/)
					.map((s: string) => s.trim())
					.filter(Boolean);

		const directors: string[] = Array.isArray(ld?.director)
			? ld.director.map((d: any) => d?.name || d).filter(Boolean)
			: ld?.director?.name
				? [ld.director.name]
				: [];

		const cast: string[] = Array.isArray(ld?.actor)
			? ld.actor.map((a: any) => a?.name || a).filter(Boolean)
			: [];

		if (!cast.length) {
			$('.cast-card strong').each((_, el) => {
				const n = $(el).text().trim();
				if (n) cast.push(n);
			});
		}

		const isSeries = media.type === 'tv';
		const season = media.season ?? 1;
		const episode = media.episode ?? 1;

		const streamList = await this.streams(
			isSeries ? `tv/${media.tmdbId}/${season}/${episode}` : `movie/${media.tmdbId}`
		);
		const servers: MovieServer[] = [];
		const seenSrv = new Set<string>();
		for (const s of streamList) {
			if (seenSrv.has(s.serverId)) continue;
			seenSrv.add(s.serverId);
			servers.push({ id: s.serverId, name: s.serverName });
		}

		let episodes: MovieTitle['episodes'];
		if (isSeries) {
			const eps: NonNullable<MovieTitle['episodes']> = [];
			const seenEp = new Set<string>();
			$('a[href*="/watch/tv/"], a[href*="/tv/"]').each((_, el) => {
				const href = $(el).attr('href') || '';
				const m = parseMediaPath(href);
				if (!m || m.type !== 'tv' || m.tmdbId !== media.tmdbId) return;
				if (m.season == null || m.episode == null) return;
				const eid = `tv/${m.tmdbId}/${m.season}/${m.episode}`;
				if (seenEp.has(eid)) return;
				seenEp.add(eid);
				const epTitle =
					$(el).attr('title') ||
					$(el).text().replace(/\s+/g, ' ').trim() ||
					`S${m.season}E${m.episode}`;
				eps.push({
					id: eid,
					title: epTitle,
					number: m.episode,
					season: m.season
				});
			});
			if (eps.length) {
				eps.sort((a, b) => {
					const as = a.season || 0;
					const bs = b.season || 0;
					if (as !== bs) return as - bs;
					return (a.number || 0) - (b.number || 0);
				});
				episodes = eps;
			} else {
				episodes = [
					{
						id: `tv/${media.tmdbId}/1/1`,
						title: 'S1E1',
						number: 1,
						season: 1
					}
				];
			}
		}

		const item: MovieTitle = {
			id: `${media.type}/${media.tmdbId}`,
			sourceId: SOURCE_ID,
			kind: 'movie',
			title: String(title).replace(/\s+/g, ' ').trim(),
			cover,
			year,
			rating,
			duration: isSeries ? undefined : duration,
			status: isSeries ? 'ongoing' : 'released',
			contentType: isSeries ? 'series' : 'movie',
			description: overview || undefined,
			genres: genres.length ? genres : undefined,
			servers,
			streams: streamList,
			episodes,
			totalEpisodes: episodes?.length
		};

		if (cast.length) (item as any).cast = cast.slice(0, 12).join(', ');
		if (directors.length) (item as any).director = directors.join(', ');
		if (ld?.datePublished) (item as any).released = String(ld.datePublished);

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const slug = cleanId(id);
		const media = parseMediaPath(`/${slug}`) || parseMediaPath(slug);
		if (!media) return [];

		const watchUrl =
			media.type === 'tv'
				? `${BASE}/watch/tv/${media.tmdbId}?s=${media.season || 1}&e=${media.episode || 1}`
				: `${BASE}/watch/movie/${media.tmdbId}`;

		const $ = await loadHtml(watchUrl);
		return extractIframeStreams($, media.type, media.tmdbId);
	}
}

export default CinebySource;
export const cinebySource = new CinebySource();

