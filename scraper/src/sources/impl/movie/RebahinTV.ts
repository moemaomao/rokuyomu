/**
 * RebahinTV (rebahintv.com) — Movie / TV (MuviPro WordPress)
 *
 * - Latest (mixed) : /  + /page/{n}/   (homepage = movie + series + update terbaru)
 * - Latest movie   : /category/movie/  + /category/movie/page/{n}/
 * - Latest series  : /category/serial-tv/ or /tv/ (fallback ke homepage filter)
 * - Search         : /?s={q}  + /page/{n}/?s={q}
 * - Detail movie   : /{slug}/
 * - Detail TV      : /tv/{slug}/
 * - Episode        : /eps/{slug}/
 * - Streams        : POST /wp-admin/admin-ajax.php
 *                    action=muvipro_player_content&tab=p1&post_id={id}
 *
 * Cloudflare / LiteSpeed → use fetchWithCf.
 */

import * as cheerio from 'cheerio';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieEpisode,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://rebahintv.com';
const SOURCE_ID = 'rebahintv';
const SOURCE_NAME = 'RebahinTV';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BLOCKED_SLUGS = new Set([
	'page',
	'search',
	'category',
	'genre',
	'country',
	'year',
	'quality',
	'tag',
	'director',
	'cast',
	'tv',
	'eps',
	'episode',
	'author',
	'feed',
	'wp-admin',
	'wp-content',
	'wp-json',
	'wp-login',
	'contact',
	'about',
	'dmca',
	'request',
	'jadwal',
	'serial-tv',
	'movie'
]);

// ── helpers ────────────────────────────────────────────────────────────────

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function cleanPath(link: string): string {
	let id = (link || '').trim();
	if (id.startsWith('http')) {
		try {
			id = new URL(id).pathname;
		} catch {
			/* ignore */
		}
	}
	id = id.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
	if (!id.startsWith('/')) id = `/${id}`;
	return id;
}

function isBlockedPath(path: string): boolean {
	const p = cleanPath(path).toLowerCase();
	const segs = p.split('/').filter(Boolean);
	if (!segs.length) return true;
	if (BLOCKED_SLUGS.has(segs[0])) {
		if (segs[0] === 'tv' && segs.length >= 2) return false;
		if (segs[0] === 'eps' && segs.length >= 2) return false;
		return true;
	}
	if (segs[0] === 'category' || segs[0] === 'page') return true;
	return false;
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

function parseEpisodeNumber(text: string, href = ''): number | undefined {
	const s = `${text} ${href}`;
	const m =
		s.match(/episode[-\s_]*(\d+)/i) ||
		s.match(/eps?\.?\s*(\d+)/i) ||
		s.match(/\bE(\d+)\b/i);
	return m ? parseInt(m[1], 10) : undefined;
}

function contentTypeFromPath(path: string): 'movie' | 'series' {
	const p = cleanPath(path).toLowerCase();
	if (p.startsWith('/tv/') || p.startsWith('/eps/')) return 'series';
	return 'movie';
}

async function fetchHtml(pathOrUrl: string): Promise<string> {
	const url = pathOrUrl.startsWith('http') ? pathOrUrl : absUrl(pathOrUrl);
	return fetchWithCf(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
			Referer: BASE + '/'
		}
	});
}

async function fetchPlayerEmbed(postId: string, tab: string): Promise<string> {
	const body = new URLSearchParams({
		action: 'muvipro_player_content',
		tab,
		post_id: postId
	}).toString();

	const res = await fetchWithCf(`${BASE}/wp-admin/admin-ajax.php`, {
		method: 'POST',
		headers: {
			'User-Agent': UA,
			Accept: '*/*',
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			'X-Requested-With': 'XMLHttpRequest',
			Referer: BASE + '/',
			Origin: BASE
		},
		body
	});

	return typeof res === 'string' ? res : String(res ?? '');
}

function extractIframeSrc(html: string): string {
	if (!html) return '';
	const $ = cheerio.load(html);
	const iframe = $('iframe').first();
	const src = (iframe.attr('src') || iframe.attr('data-src') || '').trim();
	if (src) return absUrl(src);
	const m = html.match(/https?:\/\/[^\s"'<>]+/i);
	return m ? m[0] : '';
}

function parseListCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const out: MovieTitle[] = [];
	const seen = new Set<string>();

	const pushFromArticle = (el: any) => {
		if (out.length >= limit) return;
		const $art = $(el);

		const $a =
			$art.find('h2.entry-title a, h2 a, .entry-title a').first().length
				? $art.find('h2.entry-title a, h2 a, .entry-title a').first()
				: $art.find('.content-thumbnail a[href], a[href]').first();

		const href = $a.attr('href') || '';
		if (!href || isBlockedPath(href)) return;

		const id = cleanPath(href);
		if (seen.has(id)) return;
		if (isBlockedPath(id)) return;
		if (/^\/(category|page|genre|tag)\//i.test(id)) return;
		seen.add(id);

		let title = ($a.attr('title') || $a.text() || '').replace(/\s+/g, ' ').trim();
		title = title.replace(/^Permalink ke:\s*/i, '').trim();
		if (!title || title.length < 2) return;

		const cover = absUrl(imgSrc($art.find('img').first()));

		const typeLabel = $art.find('.gmr-posttype-item').first().text().trim().toLowerCase();
		const isSeries =
			id.startsWith('/tv/') ||
			id.startsWith('/eps/') ||
			/tv\s*show|serial|series|drama|tv\s*series/i.test(typeLabel);

		const epsText = $art.find('.gmr-numbeps span, .gmr-numbeps').first().text().trim();
		const totalEpisodes =
			epsText && /^\d+$/.test(epsText.replace(/[^\d]/g, ''))
				? parseInt(epsText.replace(/[^\d]/g, ''), 10)
				: undefined;

		const ratingText = $art.find('.gmr-rating-item').text().replace(/[^\d.]/g, '');
		const rating = ratingText ? parseFloat(ratingText) : undefined;

		const year =
			parseYear(title) ||
			parseYear($art.find('time').attr('datetime') || '') ||
			parseYear($art.find('.gmr-movie-on').text() || '');

		const genres: string[] = [];
		$art.find('.gmr-movie-on a[rel="category tag"], a[rel="category tag"]').each((__, g) => {
			const name = $(g).text().trim();
			if (
				name &&
				!/movie|serial\s*tv|box\s*office|tv\s*show/i.test(name) &&
				genres.length < 8
			) {
				genres.push(name);
			}
		});

		const item: MovieTitle = {
			id,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating: rating && rating > 0 ? rating : undefined,
			totalEpisodes,
			episodeBadge: totalEpisodes ? `Eps ${totalEpisodes}` : undefined
		};
		out.push(item);
	};

	$('article').each((_, el) => pushFromArticle(el));

	if (out.length < Math.min(8, limit)) {
		$(
			'.gmr-grid .item, .item-article, .grid-item, .movie-item, .content-list article, #gmr-main-load article'
		).each((_, el) => {
			if (out.length >= limit) return;
			pushFromArticle(el);
		});
	}

	if (out.length < Math.min(6, limit)) {
		$('a[href]').each((_, el) => {
			if (out.length >= limit) return;
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href || isBlockedPath(href)) return;
			const id = cleanPath(href);
			if (seen.has(id) || isBlockedPath(id)) return;
			if (!$a.find('img').length && !$a.closest('article').length) return;

			const title =
				($a.attr('title') || $a.find('img').attr('alt') || $a.text() || '')
					.replace(/\s+/g, ' ')
					.trim();
			if (!title || title.length < 3) return;

			seen.add(id);
			const isSeries = id.startsWith('/tv/') || id.startsWith('/eps/');
			out.push({
				id,
				sourceId: SOURCE_ID,
				lang: 'id',
				kind: 'movie',
				contentType: isSeries ? 'series' : 'movie',
				title,
				cover: absUrl(imgSrc($a.find('img').first())) || undefined
			});
		});
	}

	return out.slice(0, limit);
}

function parseStreamsFromDetail(
	$: cheerio.CheerioAPI,
	postId: string
): { servers: MovieServer[]; streamTabs: Array<{ tab: string; name: string }> } {
	const servers: MovieServer[] = [];
	const streamTabs: Array<{ tab: string; name: string }> = [];

	$('ul.muvipro-player-tabs a[href^="#p"], a[id^="player"][href^="#p"]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const tab = href.replace(/^#/, '');
		if (!/^p\d+$/i.test(tab)) return;
		const name = $a.text().replace(/\s+/g, ' ').trim() || tab;
		if (streamTabs.some((t) => t.tab === tab)) return;
		streamTabs.push({ tab, name });
		servers.push({ id: tab, name, supportsDub: false });
	});

	if (streamTabs.length === 0) {
		$('.tab-content-ajax[id^="p"]').each((_, el) => {
			const tab = ($(el).attr('id') || '').trim();
			if (!/^p\d+$/i.test(tab)) return;
			const name = `Server ${tab.replace(/^p/i, '')}`;
			streamTabs.push({ tab, name });
			servers.push({ id: tab, name, supportsDub: false });
		});
	}

	if (streamTabs.length === 0 && postId) {
		streamTabs.push({ tab: 'p1', name: 'Server 1' });
		servers.push({ id: 'p1', name: 'Server 1', supportsDub: false });
	}

	return { servers, streamTabs };
}

async function loadStreams(
	postId: string,
	streamTabs: Array<{ tab: string; name: string }>
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [];
	const tabs = streamTabs.length ? streamTabs : [{ tab: 'p1', name: 'Server 1' }];

	const results = await Promise.all(
		tabs.map(async ({ tab, name }) => {
			try {
				const html = await fetchPlayerEmbed(postId, tab);
				const embedUrl = extractIframeSrc(html);
				if (!embedUrl) return null;
				const stream: MovieStream = {
					serverId: tab,
					serverName: name,
					type: 'sub',
					url: embedUrl,
					embedUrl
				};
				return stream;
			} catch {
				return null;
			}
		})
	);

	for (const s of results) {
		if (s) streams.push(s);
	}
	return streams;
}

function mergeTitles(primary: MovieTitle[], secondary: MovieTitle[], limit = PAGE_SIZE): MovieTitle[] {
	const seen = new Set<string>();
	const out: MovieTitle[] = [];
	for (const item of [...primary, ...secondary]) {
		if (out.length >= limit) break;
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		out.push(item);
	}
	return out;
}

// ── source ─────────────────────────────────────────────────────────────────

export class RebahinTVSource implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;

		const html = await fetchHtml(path);
		const $ = cheerio.load(html);
		let items = parseListCards($, PAGE_SIZE);

		if (items.length < PAGE_SIZE && p === 1) {
			try {
				const [movieHtml, seriesHtml] = await Promise.all([
					fetchHtml('/category/movie/').catch(() => ''),
					fetchHtml('/category/serial-tv/')
						.catch(() => fetchHtml('/tv/').catch(() => ''))
						.catch(() => '')
				]);

				if (movieHtml) {
					const $m = cheerio.load(movieHtml);
					const movies = parseListCards($m, PAGE_SIZE);
					items = mergeTitles(items, movies, PAGE_SIZE);
				}
				if (seriesHtml && items.length < PAGE_SIZE) {
					const $s = cheerio.load(seriesHtml);
					const series = parseListCards($s, PAGE_SIZE);
					items = mergeTitles(items, series, PAGE_SIZE);
				}
			} catch {
				/* keep whatever we have */
			}
		}

		return items.slice(0, PAGE_SIZE);
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(page) || 1);
		const enc = encodeURIComponent(q);
		const path = p <= 1 ? `/?s=${enc}` : `/page/${p}/?s=${enc}`;
		const html = await fetchHtml(path);
		const $ = cheerio.load(html);
		return parseListCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const path = cleanPath(id);
		if (isBlockedPath(path) && !path.startsWith('/tv/') && !path.startsWith('/eps/')) {
			throw new Error(`Invalid id: ${id}`);
		}

		const html = await fetchHtml(path);
		const $ = cheerio.load(html);

		const pageTitle = ($('title').text() || '').toLowerCase();
		if (!html || html.length < 400 || /not found|tidak ditemukan|404/i.test(pageTitle)) {
			throw new Error(`Title not found: ${path}`);
		}

		let title =
			$('h1.entry-title, h1').first().text().trim() ||
			$('meta[property="og:title"]').attr('content') ||
			$('title').text().split('-')[0]?.trim() ||
			path;
		title = title.replace(/\s+/g, ' ').trim();

		const cover =
			absUrl($('meta[property="og:image"]').attr('content') || '') ||
			absUrl(imgSrc($('img[itemprop="image"], .gmr-movie-data img, article img').first()));

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			$('.entry-content p, .gmr-description, [itemprop="description"]').first().text() ||
			'';
		description = description.replace(/\s+/g, ' ').trim();

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('a[rel="category tag"]').each((_, el) => {
			const name = $(el).text().trim();
			if (
				name &&
				!seenG.has(name) &&
				!/^(movie|serial\s*tv|box\s*office|anime|animasi|donghua)$/i.test(name)
			) {
				seenG.add(name);
				genres.push(name);
			}
		});

		const year =
			parseYear(
				$('a[href*="/year/"]').first().text() ||
					$('a[href*="/year/"]').attr('href') ||
					''
			) || parseYear(title);

		const quality = $('a[href*="/quality/"]').first().text().trim() || undefined;

		const postId =
			$('.muvipro_player_content').attr('data-id') ||
			$('#muvipro_player_content_id').attr('data-id') ||
			$('article[id^="post-"]').attr('id')?.replace(/^post-/, '') ||
			'';

		const episodes: MovieEpisode[] = [];
		const seenEp = new Set<string>();
		$('.gmr-listseries a[href*="/eps/"], a[href*="/eps/"]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href.includes('/eps/')) return;
			const epId = cleanPath(href);
			if (seenEp.has(epId)) return;
			seenEp.add(epId);
			const epTitle = $a.text().replace(/\s+/g, ' ').trim() || epId;
			episodes.push({
				id: epId,
				title: epTitle,
				number: parseEpisodeNumber(epTitle, href)
			});
		});
		if (episodes.length === 0) {
			$('a[href*="/eps/"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const epId = cleanPath(href);
				if (seenEp.has(epId)) return;
				seenEp.add(epId);
				const epTitle = $a.text().replace(/\s+/g, ' ').trim() || epId;
				episodes.push({
					id: epId,
					title: epTitle,
					number: parseEpisodeNumber(epTitle, href)
				});
			});
		}
		episodes.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));

		const isSeries =
			path.startsWith('/tv/') ||
			path.startsWith('/eps/') ||
			episodes.length > 0 ||
			/tv-template|single-tv/i.test($('body').attr('class') || '');

		const { servers, streamTabs } = parseStreamsFromDetail($, postId);

		let streams: MovieStream[] = [];
		if (postId && (path.startsWith('/eps/') || !isSeries || streamTabs.length > 0)) {
			if (!isSeries || path.startsWith('/eps/')) {
				streams = await loadStreams(postId, streamTabs);
			}
		}

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			year,
			status: isSeries ? 'Ongoing' : 'Released',
			totalEpisodes: episodes.length || undefined,
			episodes: episodes.length ? episodes : undefined,
			episodeBadge: episodes.length
				? `Eps ${episodes.length}`
				: quality || undefined,
			servers: servers.length ? servers : undefined,
			streams: streams.length ? streams : undefined
		};

		const director = $('a[href*="/director/"]').first().text().trim();
		const country = $('a[href*="/country/"]').first().text().trim();
		const cast: string[] = [];
		$('a[href*="/cast/"]').each((_, el) => {
			const n = $(el).text().trim();
			if (n && cast.length < 12) cast.push(n);
		});
		if (director) (item as any).director = director;
		if (country) (item as any).country = country;
		if (cast.length) (item as any).cast = cast;
		if (quality) (item as any).quality = quality;
		(item as any).url = absUrl(path);
		if (postId) (item as any).postId = postId;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const path = cleanPath(id);
		const html = await fetchHtml(path);
		const $ = cheerio.load(html);

		const postId =
			$('.muvipro_player_content').attr('data-id') ||
			$('#muvipro_player_content_id').attr('data-id') ||
			$('article[id^="post-"]').attr('id')?.replace(/^post-/, '') ||
			'';

		if (!postId) return [];

		const { streamTabs } = parseStreamsFromDetail($, postId);
		return loadStreams(postId, streamTabs);
	}
}

export const rebahintvSource = new RebahinTVSource();
export default rebahintvSource;
