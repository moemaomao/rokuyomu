/**
 * FlixHQZ (flixhqz.net) — Movie & Series
 *
 * Latest  : /home  (Latest Movies + Latest TV Shows mixed, target ~24)
 *           pagination via /watch-movies-online/page/{n}/ + /watch-series-online/page/{n}/
 * Search  : /search/{query}?page={n}
 * Detail  : /watch-movie/{slug}/  or  /watch-series/{slug}/
 * Episode : /episode/{slug}/s{ss}-e{ep}/
 * Streams : POST /ajax/ajax.php  form field players_show={data-token}
 *           → JSON [{ name, link, en_sub }]  (iframe embeds — same as original site)
 * Downloads: not consistently present on this mirror; scrape if hoster links appear
 *
 * Homepage: 24 titles from Latest Movies + Latest TV Shows sections (mixed).
 * Episode badge: "SS X · EPS Y" from .fdi-item / quality pick.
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

const BASE = 'https://flixhqz.net';
const SOURCE_ID = 'flixhqz';
const SOURCE_NAME = 'FlixHQZ';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BLOCKED_SLUGS = new Set([
	'home',
	'page',
	'search',
	'genre',
	'country',
	'movie',
	'movies',
	'tv',
	'series',
	'episode',
	'watch-movies-online',
	'watch-series-online',
	'top-imdb',
	'login',
	'register',
	'ajax',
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
	s = s.replace(/^\/+|\/+$/g, '').split('?')[0] || '';
	const parts = s.split('/').filter(Boolean);
	if (parts[0] === 'watch-movie' && parts[1]) return `movie/${parts[1]}`;
	if (parts[0] === 'watch-series' && parts[1]) return `series/${parts[1]}`;
	if (parts[0] === 'episode' && parts[1]) {
		return parts.join('/');
	}
	return s;
}

function slugFromHref(href: string): string {
	try {
		const u = new URL(absUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		if (!parts.length) return '';
		if (parts[0] === 'watch-movie' && parts[1]) {
			const slug = parts[1].replace(/\.html?$/i, '');
			if (BLOCKED_SLUGS.has(slug.toLowerCase())) return '';
			return `movie/${slug}`;
		}
		if (parts[0] === 'watch-series' && parts[1]) {
			const slug = parts[1].replace(/\.html?$/i, '');
			if (BLOCKED_SLUGS.has(slug.toLowerCase())) return '';
			return `series/${slug}`;
		}
		if (parts[0] === 'episode' && parts[1]) {
			return parts.join('/');
		}
		const last = parts[parts.length - 1].replace(/\.html?$/i, '');
		if (BLOCKED_SLUGS.has(last.toLowerCase())) return '';
		return last;
	} catch {
		return '';
	}
}

function imgSrc($el: cheerio.Cheerio<any>): string {
	return (
		$el.attr('data-src') ||
		$el.attr('data-lazy-src') ||
		$el.attr('data-original') ||
		$el.attr('src') ||
		''
	).trim();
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
	const bare = t.match(/^(\d+)$/);
	if (bare) {
		const n = parseInt(bare[1], 10);
		if (n > 5 && n < 500) return n;
	}
	return undefined;
}

function isJunkDetailPage($: cheerio.CheerioAPI): boolean {
	const title = $('title').text().toLowerCase();
	const h1 = $('h1').first().text().toLowerCase();
	if (title.includes('404') || title.includes('not found') || title.includes('tidak ditemukan')) {
		return true;
	}
	if (/page not found|halaman tidak/i.test(title + ' ' + h1)) return true;
	return false;
}

async function loadHtml(url: string): Promise<cheerio.CheerioAPI> {
	const html = await fetchWithCf(url, {
		headers: {
			Referer: `${BASE}/`,
			'User-Agent': UA,
			'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
		}
	});
	return cheerio.load(html);
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link =
		root.find('a.film-poster-ahref[href], a[href*="watch-movie"], a[href*="watch-series"]').first()
			.length
			? root.find('a.film-poster-ahref[href], a[href*="watch-movie"], a[href*="watch-series"]').first()
			: root.find('a[href]').first();
	const href = link.attr('href') || '';
	if (!href) return null;
	if (/\/(genre|country|filter|page)\//i.test(href)) return null;

	const slug = slugFromHref(href);
	if (!slug || BLOCKED_SLUGS.has(slug.toLowerCase())) return null;

	const title =
		root.find('.film-name a, .film-name, h3 a, h3').first().text().replace(/\s+/g, ' ').trim() ||
		link.attr('title')?.replace(/\s*Watch Online.*$/i, '').trim() ||
		root.find('img').attr('alt')?.replace(/\s*Watch Online.*$/i, '').trim() ||
		'';
	if (!title || title.length < 2) return null;

	const img = root.find('img.film-poster-img, img').first();
	const coverRaw = imgSrc(img);
	const cover = coverRaw ? absUrl(coverRaw) : undefined;

	const qualityBadge = root
		.find('.film-poster-quality, .pick')
		.first()
		.text()
		.replace(/\s+/g, ' ')
		.trim();

	const fdiItems = root
		.find('.fdi-item')
		.map((_, node) => $(node).text().replace(/\s+/g, ' ').trim())
		.get()
		.filter(Boolean);

	const typeBadge = root.find('.fdi-type').first().text().replace(/\s+/g, ' ').trim();

	const year =
		parseYear(fdiItems.join(' ')) ||
		parseYear(title) ||
		parseYear(root.text());

	const durationText = fdiItems.find((t) => /\d+\s*m/i.test(t)) || '';
	const duration = parseDurationMinutes(durationText);

	const isSeries =
		slug.startsWith('series/') ||
		/\/watch-series\//i.test(href) ||
		/\bTV\b/i.test(typeBadge) ||
		/\b(SS|Season|EPS|Episode)\b/i.test(fdiItems.join(' ')) ||
		/\b(Returning Series|Ongoing)\b/i.test(qualityBadge);

	const epsBadgeParts = fdiItems.filter((t) => /^(SS|EPS|S\d|Ep)/i.test(t));
	const episodeBadge =
		epsBadgeParts.length > 0
			? epsBadgeParts.join(' · ')
			: qualityBadge && /eps|ss|season|episode/i.test(qualityBadge)
				? qualityBadge
				: undefined;

	const item: MovieTitle = {
		id: slug,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover,
		year,
		lang: 'en',
		duration: isSeries ? undefined : duration,
		status: isSeries ? 'ongoing' : 'released'
	};

	if (qualityBadge && !/returning\s*series|tv/i.test(qualityBadge)) {
		(item as any).quality = qualityBadge;
	}

	if (isSeries) {
		item.contentType = 'series';
		if (episodeBadge) item.episodeBadge = episodeBadge;
	} else if (episodeBadge) {
		item.episodeBadge = episodeBadge;
	}

	return item;
}

function collectCards(
	$: cheerio.CheerioAPI,
	limit = PAGE_SIZE,
	opts?: { onlyLatestSections?: boolean }
): MovieTitle[] {
	const seen = new Set<string>();

	const parseList = (els: cheerio.Cheerio<Element>, max: number): MovieTitle[] => {
		const out: MovieTitle[] = [];
		els.each((_, el) => {
			if (!isTag(el) || out.length >= max) return;
			const item = parseCard($, el);
			if (!item || seen.has(item.id)) return;
			seen.add(item.id);
			out.push(item);
		});
		return out;
	};

	const latestSectionRe = /^latest\s*(movies?|tv\s*shows?|series)$/i;

	if (opts?.onlyLatestSections) {
		const movieCards: MovieTitle[] = [];
		const seriesCards: MovieTitle[] = [];
		const half = Math.ceil(limit / 2);

		$('h2, h3, .cat-heading, .block-title, .section-title, .bah-heading').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (!latestSectionRe.test(t)) return;

			const scope = $(el).closest('.block_area, section, .film_list');
			const root = scope.length ? scope : $(el).parent();
			const cards = root.find('.flw-item');

			if (/movie/i.test(t)) {
				movieCards.push(...parseList(cards, half + 4));
			} else {
				seriesCards.push(...parseList(cards, half + 4));
			}
		});

		const merged: MovieTitle[] = [];
		const maxLen = Math.max(movieCards.length, seriesCards.length);
		for (let i = 0; i < maxLen && merged.length < limit; i++) {
			if (i < seriesCards.length) merged.push(seriesCards[i]);
			if (merged.length >= limit) break;
			if (i < movieCards.length) merged.push(movieCards[i]);
		}
		return merged;
	}

	return parseList($('.flw-item'), limit);
}

function extractMeta($: cheerio.CheerioAPI): Record<string, string> {
	const meta: Record<string, string> = {};

	const set = (rawKey: string, value: string) => {
		const key = rawKey
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!key || !value) return;
		const v = value.replace(/\s+/g, ' ').trim();
		if (!v || v.length > 500) return;

		const map: Array<[RegExp, string]> = [
			[/^(judul|title|nama)$/i, 'title'],
			[/^(judul\s*lain|also\s*known|aka|alt|alternative|alternate\s*name)$/i, 'alt'],
			[/^(genre|kategori)$/i, 'genre'],
			[/^(tahun|year)$/i, 'year'],
			[/^(rilis|release|released|aired|tanggal\s*rilis)$/i, 'released'],
			[/^(durasi|duration|runtime)$/i, 'duration'],
			[/^(kualitas|quality)$/i, 'quality'],
			[/^(negara|country)$/i, 'country'],
			[/^(bahasa|language)$/i, 'language'],
			[/^(rating|skor|score|imdb)$/i, 'score'],
			[/^(direksi|director|sutradara)$/i, 'director'],
			[/^(pemain|cast|casts|bintang|stars)$/i, 'cast'],
			[/^(studio|production\s*studio|production)$/i, 'studio'],
			[/^(produser|producer|producers)$/i, 'producers'],
			[/^(jaringan|network)$/i, 'network'],
			[/^(jumlah\s*episode|total\s*episode|episodes?)$/i, 'episodes'],
			[/^(tagline)$/i, 'tagline'],
			[/^(status)$/i, 'status'],
			[/^(tipe|type)$/i, 'type']
		];

		let mapped = key;
		for (const [re, k] of map) {
			if (re.test(key)) {
				mapped = k;
				break;
			}
		}
		if (!meta[mapped] || meta[mapped].length < v.length) meta[mapped] = v;
	};

	$('script[type="application/ld+json"]').each((_, el) => {
		try {
			const data = JSON.parse($(el).html() || '');
			if (data.name) set('title', data.name);
			if (data.alternateName) {
				const alt = Array.isArray(data.alternateName)
					? data.alternateName.join(', ')
					: String(data.alternateName);
				set('alt', alt);
			}
			if (data.description) set('description', data.description);
			if (data.datePublished) set('released', data.datePublished);
			if (data.genre) {
				const g = Array.isArray(data.genre) ? data.genre.join(', ') : String(data.genre);
				set('genre', g);
			}
			if (data.aggregateRating?.ratingValue) set('score', String(data.aggregateRating.ratingValue));
			if (data.duration) set('duration', String(data.duration));
			if (data.countryOfOrigin?.name) set('country', data.countryOfOrigin.name);
			if (data.productionCompany) {
				const studios = Array.isArray(data.productionCompany)
					? data.productionCompany.map((c: any) => c.name || c).join(', ')
					: data.productionCompany.name || String(data.productionCompany);
				set('studio', studios);
			}
		} catch {
			/* ignore */
		}
	});

	$('.row-line, .meta, .element, .info, .detail-info span, .film-stats span').each((_, el) => {
		const text = $(el).text().replace(/\s+/g, ' ').trim();
		const m = text.match(/^([^:]{1,40}):\s*(.+)$/);
		if (m) set(m[1], m[2]);
	});

	$('div, span, p, li').each((_, el) => {
		const $el = $(el);
		if ($el.children().length > 4) return;
		const text = $el.text().replace(/\s+/g, ' ').trim();
		if (text.length > 120 || text.length < 5) return;
		const m = text.match(
			/^(Country|Genre|Released|Aired|Production|Casts?|Director|Duration|IMDB|Rating|Studio|Producer|Network|Status|Type)\s*[:：]\s*(.+)$/i
		);
		if (m) set(m[1], m[2]);
	});

	return meta;
}

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (/googlesyndication|doubleclick|facebook|twitter|analytics|sharethis/i.test(url)) return false;
	if (/safelinkearn|ouo\.|linkvertise/i.test(url)) return false;
	if (/\/(e|v|embed|player|watch)\//i.test(url)) return true;
	return /player|embed|stream|video|vidmoly|vidcore|videasy|mfw|kaembed|dood|mixdrop|filemoon|streamtape|vidsrc|ok\.ru|vidhide|streamwish|voe\.sx|mp4upload/i.test(
		url
	);
}

async function extractEmbedsFromToken(
	token: string,
	referer: string,
	preferField?: 'players' | 'players_show'
): Promise<MovieStream[]> {
	if (!token) return [];
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const fields: Array<'players' | 'players_show'> = preferField
		? preferField === 'players'
			? ['players', 'players_show']
			: ['players_show', 'players']
		: ['players', 'players_show'];

	const parsePayload = (data: unknown): void => {
		if (!Array.isArray(data)) return;
		for (const entry of data as Array<{ name?: string; link?: string }>) {
			const url = absUrl(String(entry.link || '').trim());
			if (!isValidEmbed(url) || seen.has(url)) continue;
			seen.add(url);
			const name = String(entry.name || 'Server').slice(0, 60);
			streams.push({
				serverId: `srv-${streams.length + 1}`,
				serverName: name,
				type: 'sub',
				url,
				embedUrl: url
			});
		}
	};

	for (const field of fields) {
		try {
			const body = new URLSearchParams({ [field]: token }).toString();

			const res = await fetch(`${BASE}/ajax/ajax.php`, {
				method: 'POST',
				headers: {
					'User-Agent': UA,
					Accept: 'application/json, text/javascript, */*; q=0.01',
					'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
					'X-Requested-With': 'XMLHttpRequest',
					Origin: BASE,
					Referer: referer
				},
				body,
				signal: AbortSignal.timeout(20_000)
			});
			if (!res.ok) continue;

			const raw = await res.text();
			if (!raw || /just a moment|cf-browser-verification|challenge-platform/i.test(raw)) {
				continue;
			}

			let data: unknown;
			try {
				data = JSON.parse(raw);
			} catch {
				const m = raw.match(/\[[\s\S]*\]/);
				if (m) {
					try {
						data = JSON.parse(m[0]);
					} catch {
						continue;
					}
				} else {
					continue;
				}
			}

			parsePayload(data);
			if (streams.length) return streams;
		} catch (err) {
			console.warn(`[FlixHQZ] ajax field "${field}" failed:`, err);
		}
	}

	return streams;
}

function extractToken($: cheerio.CheerioAPI): string {
	return (
		$('.page-detail[data-token]').attr('data-token') ||
		$('[data-token]').first().attr('data-token') ||
		$('#series-player').attr('data-token') ||
		$('.w_b-player').attr('data-token') ||
		''
	);
}

function detectPlayerField($: cheerio.CheerioAPI, id: string): 'players' | 'players_show' {
	const dataType = $('.watch_block[data-type]').attr('data-type');
	if (dataType === '2') return 'players';
	if (dataType === '1') return 'players_show';
	if (id.startsWith('movie/') || /\/watch-movie\//i.test(id)) return 'players';
	if (id.startsWith('series/') || id.startsWith('episode/') || /\/watch-series\/|\/episode\//i.test(id)) {
		return 'players_show';
	}
	return 'players';
}

function extractEpisodeLinks($: cheerio.CheerioAPI): MovieEpisode[] {
	const raw: Array<{ id: string; title: string; number?: number; season?: number }> = [];
	const seen = new Set<string>();

	$('a[href*="/episode/"]').each((_, el) => {
		const $a = $(el);
		const href = $a.attr('href') || '';
		const id = slugFromHref(href);
		if (!id.startsWith('episode/') || seen.has(id)) return;
		seen.add(id);

		const text = $a.text().replace(/\s+/g, ' ').trim() || id;
		const seMatch = id.match(/s(\d+)-e(\d+(?:\.\d+)?)/i) || text.match(/S(?:eason)?\s*(\d+).*?Eps?\s*(\d+)/i);
		const epMatch = text.match(/Eps?\s*(\d+(?:\.\d+)?)/i) || id.match(/e(\d+(?:\.\d+)?)/i);

		const season = seMatch ? parseInt(seMatch[1], 10) : undefined;
		const number = seMatch
			? parseFloat(seMatch[2])
			: epMatch
				? parseFloat(epMatch[1])
				: undefined;

		raw.push({
			id,
			title: text || (number != null ? `Episode ${number}` : id),
			number,
			season
		});
	});

	raw.sort((a, b) => {
		const sa = (a.season || 1) * 10000 + (a.number || 0);
		const sb = (b.season || 1) * 10000 + (b.number || 0);
		return sa - sb;
	});

	return raw.map((ep, i) => ({
		id: ep.id,
		title: ep.title,
		number: ep.number ?? i + 1,
		season: ep.season
	}));
}

function isDownloadHost(url: string, text = ''): boolean {
	const u = `${url} ${text}`.toLowerCase();
	return /gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|zippyshare|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzheavier|drive\.google|uptobox|filespayouts|filemoon|dood|buzz/i.test(
		u
	);
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();

	$('a[href]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || href === '#' || /^javascript:/i.test(href)) return;
		const abs = absUrl(href);
		if (!abs || seen.has(abs)) return;
		const hostText = $a.text().replace(/\s+/g, ' ').trim();
		if (!isDownloadHost(abs, hostText)) return;
		if (/ouo\.|linkvertise|shrink|bit\.ly/i.test(abs)) return;

		seen.add(abs);
		const qualityMatch = hostText.match(/\b(360p|480p|720p|1080p|1440p|2160p|4k|hd)\b/i);
		const quality = qualityMatch ? qualityMatch[1].toUpperCase() : undefined;
		const label = hostText.slice(0, 60) || 'Download';

		downloads.push({
			serverId: `dl-${downloads.length + 1}`,
			serverName: label,
			type: 'download' as MovieStream['type'],
			quality,
			url: abs
		});
	});

	return downloads;
}

export class FlixHQZMovieSource implements IMovieSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	baseUrl = BASE;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	private listUrl(page: number, kind: 'movies' | 'series' | 'home' = 'home'): string {
		const p = Math.max(1, page | 0);
		if (kind === 'movies') {
			return p <= 1 ? `${BASE}/watch-movies-online/` : `${BASE}/watch-movies-online/page/${p}/`;
		}
		if (kind === 'series') {
			return p <= 1 ? `${BASE}/watch-series-online/` : `${BASE}/watch-series-online/page/${p}/`;
		}
		return `${BASE}/home`;
	}

	private searchUrl(query: string, page: number): string {
		const q = encodeURIComponent(query.trim().replace(/\s+/g, '-'));
		const p = Math.max(1, page | 0);
		if (p <= 1) return `${BASE}/search/${q}`;
		return `${BASE}/search/${q}?page=${p}`;
	}

	private detailUrl(id: string): string {
		const slug = cleanId(id);
		if (slug.startsWith('movie/')) return `${BASE}/watch-movie/${slug.slice(6)}/`;
		if (slug.startsWith('series/')) return `${BASE}/watch-series/${slug.slice(7)}/`;
		if (slug.startsWith('episode/')) return `${BASE}/${slug}/`;
		// fallback
		if (/watch-movie|watch-series|episode\//i.test(slug)) return `${BASE}/${slug}/`;
		return `${BASE}/watch-movie/${slug}/`;
	}

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);

		if (p === 1) {
			const home$ = await loadHtml(this.listUrl(1, 'home'));
			const fromHome = collectCards(home$, PAGE_SIZE, { onlyLatestSections: true });
			if (fromHome.length >= 12) return fromHome;
		}

		const [movies$, series$] = await Promise.all([
			loadHtml(this.listUrl(p, 'movies')),
			loadHtml(this.listUrl(p, 'series'))
		]);
		const movies = collectCards(movies$, Math.ceil(PAGE_SIZE / 2) + 4);
		const series = collectCards(series$, Math.ceil(PAGE_SIZE / 2) + 4);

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
		const $ = await loadHtml(this.searchUrl(q, page));
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const slug = cleanId(id);
		if (!slug) throw new Error('Empty movie id');

		const url = this.detailUrl(slug);
		const $ = await loadHtml(url);

		if (isJunkDetailPage($)) {
			throw new Error(`FlixHQZ detail for "${slug}" not found (404).`);
		}

		const meta = extractMeta($);

		const title =
			$('h1, .heading-name, .film-name').first().text().replace(/\s+/g, ' ').trim() ||
			meta.title ||
			$('meta[property="og:title"]')
				.attr('content')
				?.replace(/\s*[-|].*$/, '')
				.trim() ||
			slug.replace(/^(movie|series)\//, '').replace(/-/g, ' ');

		const coverRaw =
			$('meta[property="og:image"]').attr('content') ||
			$('.film-poster img, .poster img, img.film-poster-img').first().attr('data-src') ||
			$('.film-poster img, .poster img, img.film-poster-img').first().attr('src') ||
			'';
		const cover = coverRaw ? absUrl(coverRaw) : undefined;

		const description =
			meta.description ||
			$('.description, .film-description, .m-none').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[name="description"]').attr('content')?.trim() ||
			undefined;

		const genres = meta.genre
			? meta.genre
					.split(/[,/|]/)
					.map((g) => g.trim())
					.filter((g) => g && g.length < 40)
			: $('a[href*="/genre/"]')
					.map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
					.get()
					.filter((g) => g && g.length < 40 && !/^(genre|more)$/i.test(g));

		const uniqueGenres = genres?.length
			? [...new Set(genres.map((g) => g.trim()).filter(Boolean))]
			: undefined;

		const altTitles = meta.alt
			? meta.alt
					.split(/[,/|]/)
					.map((t) => t.trim())
					.filter(Boolean)
			: undefined;

		const year =
			parseYear(meta.year || '') || parseYear(meta.released || '') || parseYear(title);

		const duration = parseDurationMinutes(meta.duration || '');
		const rating = parseRating(meta.score || '') || parseRating($('.imdb, .rating').first().text());

		const episodes = extractEpisodeLinks($);
		const isSeries =
			slug.startsWith('series/') ||
			slug.startsWith('episode/') ||
			episodes.length > 0 ||
			/\bTV\b/i.test($('.fdi-type, .badge').text()) ||
			!!meta.episodes;

		const token = extractToken($);
		const playerField = detectPlayerField($, slug);
		let streams = token ? await extractEmbedsFromToken(token, url, playerField) : [];
		const downloads = extractDownloads($);

		if (isSeries && episodes.length && streams.length === 0) {
			try {
				const firstEpUrl = this.detailUrl(episodes[0].id);
				const $ep = await loadHtml(firstEpUrl);
				const epToken = extractToken($ep);
				if (epToken) {
					streams = await extractEmbedsFromToken(epToken, firstEpUrl, 'players_show');
				}
			} catch {
				/* ignore */
			}
		}

		const allStreams = [...streams, ...downloads];
		const servers: MovieServer[] = allStreams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		const item: MovieTitle = {
			id: slug.startsWith('episode/')
				? slug.replace(/\/s\d+-e[\d.]+$/i, '').replace(/^episode\//, 'series/')
				: slug,
			sourceId: SOURCE_ID,
			kind: 'movie',
			title,
			altTitles,
			cover,
			description,
			genres: uniqueGenres,
			year,
			lang: 'en',
			status: meta.status || (isSeries ? 'ongoing' : 'released'),
			duration: isSeries ? undefined : duration,
			rating,
			servers: servers.length ? servers : undefined,
			streams: allStreams.length ? allStreams : undefined
		};

		if (meta.studio && meta.studio !== '—') (item as any).studio = meta.studio;
		if (meta.producers) (item as any).producers = meta.producers;
		if (meta.director) (item as any).director = meta.director;
		if (meta.network) (item as any).network = meta.network;
		if (meta.quality) (item as any).quality = meta.quality;
		if (meta.country) (item as any).country = meta.country;
		if (meta.language) (item as any).language = meta.language;
		if (meta.tagline) (item as any).tagline = meta.tagline;
		if (meta.cast) {
			(item as any).cast = meta.cast
				.split(/[,;]/)
				.map((s) => s.trim())
				.filter(Boolean);
		}
		if (meta.released) (item as any).released = meta.released;

		if (isSeries) item.contentType = 'series';
		if (episodes.length) {
			item.episodes = episodes;
			item.totalEpisodes = episodes.length;
			item.episodeBadge = `Eps ${episodes.length}`;
		} else if (meta.episodes) {
			item.totalEpisodes = parseInt(meta.episodes, 10) || meta.episodes;
			item.episodeBadge = `Eps ${meta.episodes}`;
		}

		(item as any).url = url;
		if (downloads.length) (item as any).downloads = downloads;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const slug = cleanId(id);
		if (!slug) return [];

		const url = this.detailUrl(slug);
		const $ = await loadHtml(url);
		if (isJunkDetailPage($)) return [];

		const token = extractToken($);
		const playerField = detectPlayerField($, slug);
		let embeds = token ? await extractEmbedsFromToken(token, url, playerField) : [];
		const downloads = extractDownloads($);

		if (slug.startsWith('series/') && embeds.length === 0) {
			const episodes = extractEpisodeLinks($);
			if (episodes.length) {
				return this.streams(episodes[0].id);
			}
		}

		return [...embeds, ...downloads];
	}
}

export const flixhqzSource = new FlixHQZMovieSource();
export default flixhqzSource;
