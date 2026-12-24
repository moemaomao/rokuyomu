/**
 * RebahinLK21 (rebahinlk21.bar) — Movie / TV (MuviPro WordPress)
 *
 * - Latest (mixed) : /  + /page/{n}/   (homepage update terbaru)
 * - Search         : /?s={q}  (+ optional post_type movie/tv)
 * - Detail movie   : /{slug}/
 * - Detail TV      : /tv/{slug}/   (jika ada)
 * - Episode        : /eps/{slug}/  (jika ada)
 * - Streams        : iframe di halaman detail
 *                    (+ fallback POST muvipro_player_content bila tab ajax)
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

const BASE = 'https://rebahinlk21.bar';
const SOURCE_ID = 'rebahinlk21';
const SOURCE_NAME = 'RebahinLK21';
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
	'best-rating',
	'action',
	'adventure',
	'comedy',
	'crime',
	'drama',
	'fantasy',
	'mystery',
	'romance',
	'science-fiction',
	'thriller',
	'animation',
	'family',
	'sci-fi',
	'film-semi-korea',
	'film-semi-jepang',
	'film-semi-philippines'
]);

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
	if (segs.length === 1 && BLOCKED_SLUGS.has(segs[0])) return true;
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

function parseRating(text: string): number | undefined {
	const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return Number.isFinite(n) && n > 0 && n <= 10 ? n : undefined;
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

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (/\.(jpe?g|png|gif|webp|svg|ico)(\?|$)/i.test(url)) return false;
	if (/google|doubleclick|facebook|twitter|adservice|analytics/i.test(url)) return false;
	if (/rebahinlk21\.bar/i.test(url) && !/\/e\//i.test(url)) return false;
	return true;
}

function guessServerName(embedUrl: string, label = ''): string {
	const fromLabel = label.replace(/\s+/g, ' ').trim();
	if (fromLabel && fromLabel.length < 40 && !/^https?:/i.test(fromLabel)) {
		return fromLabel;
	}
	try {
		const host = new URL(embedUrl).hostname.replace(/^www\./, '');
		return host.split('.')[0] || 'Server';
	} catch {
		return fromLabel || 'Server';
	}
}

function parseListCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const out: MovieTitle[] = [];
	const seen = new Set<string>();

	const pushFromRoot = ($root: cheerio.Cheerio<any>) => {
		if (out.length >= limit) return;

		const $a =
			$root.find('h2.entry-title a, h2 a, .entry-title a').first().length
				? $root.find('h2.entry-title a, h2 a, .entry-title a').first()
				: $root.find('.content-thumbnail a[href], a[href]').first();

		const href = $a.attr('href') || $root.attr('href') || '';
		if (!href || isBlockedPath(href)) return;

		const id = cleanPath(href);
		if (seen.has(id) || isBlockedPath(id)) return;
		if (/^\/(category|page|genre|tag|year|country)\//i.test(id)) return;
		seen.add(id);

		let title = ($a.attr('title') || $a.text() || $root.attr('title') || '')
			.replace(/\s+/g, ' ')
			.trim();
		title = title.replace(/^Permalink ke:\s*/i, '').trim();
		title = title.replace(/^Tonton\s+Film\s+/i, '').trim();
		if (!title || title.length < 2) return;

		const cover = absUrl(imgSrc($root.find('img').first()));

		const typeLabel = $root.find('.gmr-posttype-item').first().text().trim().toLowerCase();
		const isSeries =
			id.startsWith('/tv/') ||
			id.startsWith('/eps/') ||
			/tv\s*show|serial|series|drama/i.test(typeLabel);

		const epsText = $root.find('.gmr-numbeps span, .gmr-numbeps').first().text().trim();
		const totalEpisodes =
			epsText && /\d+/.test(epsText)
				? parseInt(epsText.replace(/[^\d]/g, ''), 10)
				: undefined;

		const ratingText =
			$root.find('.gmr-rating-item, .gmr-rating, .rating').first().text() || '';
		const rating = parseRating(ratingText);

		const blob = $root.text();
		const year =
			parseYear(title) ||
			parseYear($root.find('time').attr('datetime') || '') ||
			parseYear(blob);

		const genres: string[] = [];
		$root.find('.gmr-movie-on a[rel="category tag"], a[rel="category tag"]').each((_, g) => {
			const name = $(g).text().trim();
			if (
				name &&
				!/movie|serial\s*tv|box\s*office|tv\s*show|trailer/i.test(name) &&
				genres.length < 8
			) {
				genres.push(name);
			}
		});

		out.push({
			id,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating,
			totalEpisodes,
			episodeBadge: totalEpisodes ? `Eps ${totalEpisodes}` : undefined
		});
	};

	$('article.item, article.item-infinite, #gmr-main-load article, article').each((_, el) => {
		pushFromRoot($(el));
	});

	if (out.length < limit) {
		$('.gmr-item-modulepost, .gmr-module-posts .item, .muvipro-posts-module .item').each(
			(_, el) => {
				pushFromRoot($(el));
			}
		);
	}

	if (out.length < Math.min(6, limit)) {
		$('a[href]').each((_, el) => {
			if (out.length >= limit) return;
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href || isBlockedPath(href)) return;
			const id = cleanPath(href);
			if (seen.has(id) || isBlockedPath(id)) return;
			if (!$a.find('img').length) return;
			let title = ($a.attr('title') || $a.find('img').attr('alt') || $a.text() || '')
				.replace(/\s+/g, ' ')
				.trim()
				.replace(/^Permalink ke:\s*/i, '')
				.replace(/^Tonton\s+Film\s+/i, '');
			if (!title || title.length < 3) return;
			seen.add(id);
			out.push({
				id,
				sourceId: SOURCE_ID,
				kind: 'movie',
				contentType: id.startsWith('/tv/') || id.startsWith('/eps/') ? 'series' : 'movie',
				title,
				cover: absUrl(imgSrc($a.find('img').first())) || undefined
			});
		});
	}

	return out.slice(0, limit);
}

function mergeTitles(lists: MovieTitle[][], limit = PAGE_SIZE): MovieTitle[] {
	const seen = new Set<string>();
	const out: MovieTitle[] = [];
	for (const list of lists) {
		for (const item of list) {
			if (out.length >= limit) return out;
			if (seen.has(item.id)) continue;
			seen.add(item.id);
			out.push(item);
		}
	}
	return out;
}

function parseStreamsFromDetail(
	$: cheerio.CheerioAPI,
	postId: string
): {
	servers: MovieServer[];
	streamTabs: Array<{ tab: string; name: string }>;
	inlineStreams: MovieStream[];
} {
	const servers: MovieServer[] = [];
	const streamTabs: Array<{ tab: string; name: string }> = [];
	const inlineStreams: MovieStream[] = [];
	const seenEmbed = new Set<string>();

	$('ul.muvipro-player-tabs a, a[href^="#p"], a[id^="player"]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const tab = href.startsWith('#') ? href.replace(/^#/, '') : '';
		const name = $a.text().replace(/\s+/g, ' ').trim() || tab || 'Server';
		if (tab && /^p\d+$/i.test(tab)) {
			if (!streamTabs.some((t) => t.tab === tab)) {
				streamTabs.push({ tab, name });
				servers.push({ id: tab, name, supportsDub: false });
			}
		}
	});

	$('.gmr-pagi-player iframe, .gmr-embed-responsive iframe, .tab-content iframe, iframe').each(
		(idx, el) => {
			const src = (($(el).attr('src') || $(el).attr('data-src') || '') as string).trim();
			if (!src || !isValidEmbed(src)) return;
			const embedUrl = absUrl(src);
			if (seenEmbed.has(embedUrl)) return;
			seenEmbed.add(embedUrl);

			const parentId = $(el).closest('[id^="p"], [id^="player"]').attr('id') || '';
			const tab = /^p\d+$/i.test(parentId) ? parentId : `p${idx + 1}`;
			const name =
				streamTabs.find((t) => t.tab === tab)?.name ||
				guessServerName(embedUrl, `Server ${idx + 1}`);

			if (!servers.some((s) => s.id === tab)) {
				servers.push({ id: tab, name, supportsDub: false });
			}
			if (!streamTabs.some((t) => t.tab === tab)) {
				streamTabs.push({ tab, name });
			}

			inlineStreams.push({
				serverId: tab,
				serverName: name,
				type: 'sub',
				url: embedUrl,
				embedUrl
			});
		}
	);

	if (streamTabs.length === 0 && postId) {
		streamTabs.push({ tab: 'p1', name: 'Server 1' });
		servers.push({ id: 'p1', name: 'Server 1', supportsDub: false });
	}

	return { servers, streamTabs, inlineStreams };
}

async function loadStreams(
	postId: string,
	streamTabs: Array<{ tab: string; name: string }>,
	inlineStreams: MovieStream[] = []
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [...inlineStreams];
	const have = new Set(streams.map((s) => s.embedUrl || s.url));
	const pending = streamTabs.filter((t) => !streams.some((s) => s.serverId === t.tab));
	if (!postId || pending.length === 0) return streams;

	const results = await Promise.all(
		pending.map(async ({ tab, name }) => {
			try {
				const html = await fetchPlayerEmbed(postId, tab);
				const embedUrl = extractIframeSrc(html);
				if (!embedUrl || !isValidEmbed(embedUrl) || have.has(embedUrl)) return null;
				have.add(embedUrl);
				return {
					serverId: tab,
					serverName: name,
					type: 'sub' as const,
					url: embedUrl,
					embedUrl
				};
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

export class RebahinLK21Source implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const pathA = p <= 1 ? '/' : `/page/${p}/`;
		const pathB = `/page/${p + 1}/`;

		const htmlA = await fetchHtml(pathA);
		const $a = cheerio.load(htmlA);
		const listA = parseListCards($a, PAGE_SIZE);

		let listB: MovieTitle[] = [];
		if (listA.length < PAGE_SIZE) {
			try {
				const htmlB = await fetchHtml(pathB);
				const $b = cheerio.load(htmlB);
				listB = parseListCards($b, PAGE_SIZE);
			} catch {
				/* keep A */
			}
		}

		return mergeTitles([listA, listB], PAGE_SIZE);
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(page) || 1);
		const enc = encodeURIComponent(q);
		const path =
			p <= 1
				? `/?s=${enc}&post_type[]=post&post_type[]=tv`
				: `/page/${p}/?s=${enc}&post_type[]=post&post_type[]=tv`;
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
			$('title').text().split('|')[0]?.split('-')[0]?.trim() ||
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
		const genreScope = $('.gmr-movie-data, .gmr-moviedata, .entry-content, article').first();
		const genreLinks = genreScope.length
			? genreScope.find('a[rel="category tag"]')
			: $('a[rel="category tag"]');
		genreLinks.each((_, el) => {
			const name = $(el).text().trim();
			if (
				name &&
				!seenG.has(name) &&
				!/^(movie|serial\s*tv|box\s*office|anime|animasi|donghua|trailer)$/i.test(name)
			) {
				seenG.add(name);
				if (genres.length < 12) genres.push(name);
			}
		});

		// Year: try content, image filename, title
		const year =
			parseYear(
				$('.gmr-movie-data a[href*="/year/"], a[href*="/year/"]').first().text() || ''
			) ||
			parseYear(cover) ||
			parseYear(title) ||
			parseYear(description);

		const quality = $('a[href*="/quality/"]').first().text().trim() || undefined;

		const postId =
			$('.muvipro_player_content').attr('data-id') ||
			$('#muvipro_player_content_id').attr('data-id') ||
			$('article[id^="post-"]').attr('id')?.replace(/^post-/, '') ||
			($('body').attr('class') || '').match(/postid-(\d+)/)?.[1] ||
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
		episodes.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));

		const isSeries =
			path.startsWith('/tv/') ||
			path.startsWith('/eps/') ||
			episodes.length > 0 ||
			/tv-template|single-tv/i.test($('body').attr('class') || '');

		const { servers, streamTabs, inlineStreams } = parseStreamsFromDetail($, postId);

		let streams: MovieStream[] = [];
		if (path.startsWith('/eps/') || !isSeries) {
			streams = await loadStreams(postId, streamTabs, inlineStreams);
		} else if (inlineStreams.length) {
			streams = inlineStreams;
		}

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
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
			($('body').attr('class') || '').match(/postid-(\d+)/)?.[1] ||
			'';

		const { streamTabs, inlineStreams } = parseStreamsFromDetail($, postId);
		return loadStreams(postId, streamTabs, inlineStreams);
	}
}

export const rebahinlk21Source = new RebahinLK21Source();
export default rebahinlk21Source;
