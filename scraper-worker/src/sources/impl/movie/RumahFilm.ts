/**
 * RumahFilm (rumahfilm.net) — Movie & Series
 *
 * Latest  : homepage carousels (Populer / Movies / Series / Anime / …) — mix, target ~24
 * List    : /category/movies?page=N  |  /category/series?page=N
 * Search  : /search?query={q}
 * Detail  : /{slug}
 * Streams : native HLS  /stream/{slug}/index.m3u8?provider=wasabi&v=…
 *           (+ proxy / fallback variants on <video data-stream-url>)
 * Subtitle: /stream/{slug}/subtitle.vtt
 * Meta    : JSON-LD Movie + .detail-facts-row / .detail-people-row
 *
 * Cloudflare hard-block possible → use fetchWithCf.
 * Mirror mentioned on site: https://rumahfilm.online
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

const BASE = 'https://rumahfilm.net';
const SOURCE_ID = 'rumahfilm';
const SOURCE_NAME = 'RumahFilm';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BLOCKED_SLUGS = new Set([
	'page',
	'search',
	'genre',
	'category',
	'account',
	'download',
	'api',
	'stream',
	'media',
	'static',
	'login',
	'register',
	'profile',
	'cdn-cgi',
	'request'
]);

function absUrl(href: string): string {
	if (!href) return '';
	let h = href.replace(/&amp;/g, '&').trim();
	if (h.startsWith('http')) return h;
	if (h.startsWith('//')) return `https:${h}`;
	return `${BASE}${h.startsWith('/') ? '' : '/'}${h}`;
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
	if (parts[0] === 'stream' && parts[1]) return parts[1];
	if (parts.length > 1 && BLOCKED_SLUGS.has(parts[0].toLowerCase())) return '';
	return parts[0] || '';
}

function slugFromHref(href: string): string {
	try {
		const u = new URL(absUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		if (!parts.length) return '';
		if (BLOCKED_SLUGS.has(parts[0].toLowerCase())) return '';
		if (parts.length >= 2 && /^(episode|ep|eps)-?\d+/i.test(parts[1])) {
			return `${parts[0]}/${parts[1]}`;
		}
		return parts[0];
	} catch {
		return '';
	}
}

function imgSrc($el: cheerio.Cheerio<any>): string {
	const raw = (
		$el.attr('src') ||
		$el.attr('data-src') ||
		$el.attr('data-lazy-src') ||
		''
	).trim();
	return raw ? absUrl(raw) : '';
}

function parseRating(text: string): number | undefined {
	const m = String(text || '').match(/(\d+(?:[.,]\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1].replace(',', '.'));
	return Number.isFinite(n) ? n : undefined;
}

function parseYear(text: string): number | undefined {
	const m = String(text || '').match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/PT(?:(\d+)H)?(?:(\d+)M)?/i);
	if (hm) {
		const h = parseInt(hm[1] || '0', 10);
		const m = parseInt(hm[2] || '0', 10);
		const total = h * 60 + m;
		return total > 0 ? total : undefined;
	}
	const m2 = t.match(/(\d+)\s*(?:min|menit|m)\b/i);
	if (m2) return parseInt(m2[1], 10);
	return undefined;
}

async function loadHtml(url: string): Promise<cheerio.CheerioAPI> {
	const html = await fetchWithCf(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
			Referer: BASE + '/'
		}
	});
	return cheerio.load(html);
}

function isSeriesBadge(badge: string, yearLine: string, title: string): boolean {
	if (/\bseries\b/i.test(badge)) return true;
	if (/\bS\d+\s*E\d+/i.test(yearLine) || /\bS\d+E\d+/i.test(yearLine)) return true;
	if (/\bseason\b/i.test(title) && /\b(ep|eps|episode)\b/i.test(yearLine + title)) return true;
	return false;
}

function episodeBadgeFromLine(yearLine: string): string | undefined {
	const m =
		yearLine.match(/(S\d+\s*E\d+)/i) ||
		yearLine.match(/(S\d+E\d+)/i) ||
		yearLine.match(/(E\d+)/i);
	return m ? m[1].replace(/\s+/g, '') : undefined;
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link = root.is('a') ? root : root.closest('a.catalog-card-link, a[href]');
	const href = link.attr('href') || root.find('a[href]').first().attr('href') || '';
	if (!href) return null;

	const slug = slugFromHref(href);
	if (!slug || BLOCKED_SLUGS.has(slug.toLowerCase())) return null;

	const title =
		root.find('.catalog-meta h3, .catalog-poster-copy h3, h3').first().text().trim() ||
		root.find('img').attr('alt')?.trim() ||
		'';
	if (!title || title.length < 2) return null;

	const cover = imgSrc(root.find('img').first());
	const typeBadge = root.find('.catalog-type-badge').first().text().replace(/\s+/g, ' ').trim();
	const rating = parseRating(root.find('.catalog-rating-badge').first().text());
	const yearLine = root.find('.catalog-poster-copy p').first().text().replace(/\s+/g, ' ').trim();
	const genresText = root.find('.catalog-meta > p').first().text().replace(/\s+/g, ' ').trim();
	const year = parseYear(yearLine) || parseYear(title);

	const series = isSeriesBadge(typeBadge, yearLine, title);
	const epsBadge = series ? episodeBadgeFromLine(yearLine) : undefined;

	const item: MovieTitle = {
		id: slug,
		sourceId: SOURCE_ID,
		lang: 'id',
		kind: 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover: cover || undefined,
		year,
		rating,
		status: series ? 'ongoing' : 'released',
		contentType: series ? 'series' : 'movie'
	};

	if (epsBadge) item.episodeBadge = epsBadge;

	if (genresText && !/director|cast/i.test(genresText)) {
		item.genres = genresText
			.split(/,/)
			.map((g) => g.trim())
			.filter(Boolean);
	}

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

	$('a.catalog-card-link').each((_, el) => {
		if (isTag(el) && results.length < limit) push(el);
	});

	if (results.length < limit) {
		$('article.catalog-card, article.home-catalog-card').each((_, el) => {
			if (isTag(el) && results.length < limit) push(el);
		});
	}

	return results.slice(0, limit);
}

function extractJsonLdMovie($: cheerio.CheerioAPI): Record<string, any> | null {
	let found: Record<string, any> | null = null;
	$('script[type="application/ld+json"]').each((_, el) => {
		if (found) return;
		try {
			const raw = $(el).html() || '';
			const data = JSON.parse(raw);
			const list = Array.isArray(data) ? data : data['@graph'] ? data['@graph'] : [data];
			for (const node of list) {
				if (
					node &&
					(node['@type'] === 'Movie' ||
						node['@type'] === 'TVSeries' ||
						node['@type'] === 'TVEpisode')
				) {
					found = node;
					return;
				}
			}
		} catch {
			/* ignore */
		}
	});
	return found;
}

function extractFacts($: cheerio.CheerioAPI): Record<string, string> {
	const facts: Record<string, string> = {};
	$('.detail-facts-row .detail-fact, .detail-facts-row > span, .detail-facts-row > a').each(
		(_, el) => {
			const $el = $(el);
			const label = $el.find('span').first().text().replace(/\s+/g, ' ').trim().toLowerCase();
			const value = $el.find('strong').first().text().replace(/\s+/g, ' ').trim();
			if (!label || !value) return;
			facts[label] = value.replace(/^★\s*/, '');
		}
	);
	return facts;
}

function extractPeople($: cheerio.CheerioAPI): Record<string, string[]> {
	const people: Record<string, string[]> = {};
	$('.detail-people-row').each((_, el) => {
		const $el = $(el);
		const label = $el
			.find('.detail-people-label')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim()
			.toLowerCase();
		const values = $el
			.find('.detail-genre-chip, .detail-person-chip, .detail-people-values a')
			.map((__, a) => $(a).text().replace(/\s+/g, ' ').trim())
			.get()
			.filter(Boolean);
		if (label && values.length) people[label] = values;
	});
	return people;
}

function extractSynopsis($: cheerio.CheerioAPI): string {
	const rich = $('.detail-description.detail-rich-content, .detail-description')
		.first()
		.text()
		.replace(/\s+/g, ' ')
		.trim();
	if (rich) return rich;
	const ld = extractJsonLdMovie($);
	return (ld?.description || '').trim();
}

function extractHlsStreams($: cheerio.CheerioAPI, slug: string): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const push = (url: string, label: string, quality?: string) => {
		const abs = absUrl(url);
		if (!abs || seen.has(abs)) return;
		if (!/\.m3u8(\?|$)/i.test(abs) && !/\/stream\//i.test(abs)) return;
		seen.add(abs);
		streams.push({
			serverId: `hls-${streams.length + 1}`,
			serverName: label,
			type: 'sub',
			quality: quality || undefined,
			url: abs
		});
	};

	const $video = $('video.detail-stream-player, video[data-stream-url]').first();
	const qualityLabel = $video.attr('data-default-quality-label') || '720p';

	const primary = $video.attr('data-stream-url') || $video.attr('data-master-stream-url') || '';
	const proxy = $video.attr('data-proxy-stream-url') || $video.attr('data-fallback-stream-url') || '';
	const secondary = $video.attr('data-secondary-stream-url') || '';

	if (primary) push(primary, `HLS · ${qualityLabel}`, qualityLabel);
	if (proxy) push(proxy, `HLS Proxy · ${qualityLabel}`, qualityLabel);
	if (secondary) push(secondary, 'HLS Secondary', qualityLabel);

	$('meta[property="og:video"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').each(
		(_, el) => {
			const content = ($(el).attr('content') || '').trim();
			if (content) push(content, 'HLS · OG', qualityLabel);
		}
	);

	$('script[type="application/ld+json"]').each((_, el) => {
		try {
			const data = JSON.parse($(el).html() || '');
			const list = Array.isArray(data) ? data : data['@graph'] ? data['@graph'] : [data];
			for (const node of list) {
				if (node?.['@type'] === 'VideoObject' && node.contentUrl) {
					push(String(node.contentUrl), 'HLS · JSON-LD', qualityLabel);
				}
			}
		} catch {
			/* ignore */
		}
	});

	if (!streams.length && slug) {
		push(`/stream/${slug}/index.m3u8`, 'HLS', qualityLabel);
	}

	return streams;
}

function extractEpisodeLinks(
	$: cheerio.CheerioAPI,
	parentSlug: string
): Array<{ id: string; title: string; number?: number }> {
	const raw: Array<{ id: string; title: string; sort: number }> = [];
	const seen = new Set<string>();

	const consider = (href: string, text: string) => {
		const id = slugFromHref(href);
		if (!id || seen.has(id)) return;
		if (BLOCKED_SLUGS.has(id.split('/')[0].toLowerCase())) return;
		const isEp =
			/episode|\/ep\d|\/eps\d|S\d+E\d+/i.test(href + text) ||
			(id.includes('/') && id.startsWith(parentSlug));
		if (!isEp && id === parentSlug) return;
		if (!isEp && !/e\d+/i.test(id)) return;
		seen.add(id);
		const numMatch =
			(href + ' ' + text).match(/(?:episode|ep|eps)[\/\s\-]*(\d+)/i) || text.match(/\b(\d+)\b/);
		const num = numMatch ? parseFloat(numMatch[1]) : 0;
		raw.push({
			id,
			title: text.replace(/\s+/g, ' ').trim() || `Episode ${num || raw.length + 1}`,
			sort: num || raw.length + 1
		});
	};

	$('a[href]').each((_, el) => {
		const $a = $(el);
		const href = $a.attr('href') || '';
		if (!href || href === '#') return;
		if (!href.includes(parentSlug) && !/episode/i.test(href)) return;
		const text = $a.text().replace(/\s+/g, ' ').trim();
		if (!text || text.length > 80) return;
		consider(href, text);
	});

	$('[data-episode-id], [data-episode-url], [data-ep-url]').each((_, el) => {
		const $el = $(el);
		const href =
			$el.attr('data-episode-url') || $el.attr('data-ep-url') || $el.attr('href') || '';
		const text = $el.text().replace(/\s+/g, ' ').trim() || $el.attr('data-episode-id') || '';
		if (href) consider(href, text);
	});

	raw.sort((a, b) => a.sort - b.sort);
	return raw.map((ep, i) => ({
		id: ep.id,
		title: ep.title,
		number: ep.sort || i + 1
	}));
}

// ── source ─────────────────────────────────────────────────────────────────

export class RumahFilmMovieSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	baseUrl = BASE;
	meta = { flag: 'id', lang: 'ID', isR18: false };
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	private listUrl(page: number, kind: 'all' | 'movies' | 'series' = 'all'): string {
		const p = Math.max(1, page | 0);
		if (kind === 'movies') {
			return p <= 1 ? `${BASE}/category/movies` : `${BASE}/category/movies?page=${p}`;
		}
		if (kind === 'series') {
			return p <= 1 ? `${BASE}/category/series` : `${BASE}/category/series?page=${p}`;
		}
		if (p <= 1) return `${BASE}/`;
		return `${BASE}/category/movies?page=${p}`;
	}

	private searchUrl(query: string, page: number): string {
		const q = encodeURIComponent(query.trim());
		const p = Math.max(1, page | 0);
		const base = `${BASE}/search?query=${q}`;
		return p <= 1 ? base : `${base}&page=${p}`;
	}

	private detailUrl(id: string): string {
		const slug = cleanId(id);
		return `${BASE}/${slug}`;
	}

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		const $ = await loadHtml(this.listUrl(p, 'all'));
		const cards = collectCards($, PAGE_SIZE);
		if (cards.length >= 8 || p > 1) return cards;

		const [m$, s$] = await Promise.all([
			loadHtml(this.listUrl(1, 'movies')),
			loadHtml(this.listUrl(1, 'series'))
		]);
		const merged: MovieTitle[] = [];
		const seen = new Set<string>();
		for (const item of [...cards, ...collectCards(m$, PAGE_SIZE), ...collectCards(s$, PAGE_SIZE)]) {
			if (seen.has(item.id)) continue;
			seen.add(item.id);
			merged.push(item);
			if (merged.length >= PAGE_SIZE) break;
		}
		return merged;
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const $ = await loadHtml(this.searchUrl(q, page));
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const slug = cleanId(id);
		if (!slug) {
			return {
				id: String(id || ''),
				sourceId: SOURCE_ID,
				lang: 'id',
				kind: 'movie',
				title: String(id || '')
			};
		}

		const $ = await loadHtml(this.detailUrl(slug));

		const ld = extractJsonLdMovie($);
		const facts = extractFacts($);
		const people = extractPeople($);

		const title =
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			ld?.name ||
			$('meta[property="og:title"]')
				.attr('content')
				?.replace(/\s*Sub Indo.*$/i, '')
				.trim() ||
			slug;

		const cover =
			imgSrc($('.detail-poster').first()) ||
			absUrl($('meta[property="og:image"]').attr('content') || '') ||
			(Array.isArray(ld?.image) ? String(ld.image[0]) : ld?.image ? String(ld.image) : undefined);

		const kindAttr = ($('[data-public-kind]').attr('data-public-kind') || '').toLowerCase();
		const kategori = (facts['kategori'] || '').toLowerCase();
		const isSeries =
			kindAttr === 'series' ||
			kindAttr === 'tv' ||
			/\bseries\b/.test(kategori) ||
			ld?.['@type'] === 'TVSeries' ||
			ld?.['@type'] === 'TVEpisode';

		const rating =
			parseRating(facts['rating'] || '') ||
			parseRating($('.detail-fact-rating strong').text()) ||
			undefined;

		const year =
			parseYear(facts['tahun'] || '') ||
			parseYear(String(ld?.datePublished || '')) ||
			parseYear(title);

		const duration =
			parseDurationMinutes(facts['durasi'] || '') ||
			parseDurationMinutes(String(ld?.duration || ''));

		const synopsis = extractSynopsis($);
		const genres =
			people['genre'] ||
			(Array.isArray(ld?.genre)
				? ld.genre.map(String)
				: ld?.genre
					? [String(ld.genre)]
					: undefined);

		const streams = extractHlsStreams($, slug);
		const servers: MovieServer[] = streams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		const episodes = isSeries ? extractEpisodeLinks($, slug) : [];

		const item: MovieTitle = {
			id: slug,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			title: title.replace(/\s+/g, ' ').trim(),
			cover: cover || undefined,
			year,
			rating,
			duration: isSeries ? undefined : duration,
			status: isSeries ? 'ongoing' : 'released',
			contentType: isSeries ? 'series' : 'movie',
			description: synopsis || undefined,
			genres,
			servers: servers.length ? servers : undefined,
			streams: streams.length ? streams : undefined,
			episodes: episodes.length ? episodes : undefined
		};

		const country = facts['negara'];
		if (country) (item as any).country = country;

		const directors = people['director'];
		if (directors?.length) (item as any).director = directors.join(', ');

		const cast = people['cast'];
		if (cast?.length) (item as any).cast = cast.join(', ');

		const imdb =
			(typeof ld?.sameAs === 'string' && /imdb\.com/i.test(ld.sameAs) ? ld.sameAs : undefined) ||
			$('a[href*="imdb.com/title"]').attr('href') ||
			undefined;
		if (imdb) (item as any).imdbUrl = imdb;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const slug = cleanId(id);
		if (!slug) return [];
		const $ = await loadHtml(this.detailUrl(slug));
		return extractHlsStreams($, slug);
	}
}

export default RumahFilmMovieSource;
export const rumahfilmSource = new RumahFilmMovieSource();
