/**
 * SarangFilm (sarangfilm.global) — Movie / TV (MuviPro WordPress)
 *
 * - Latest (mixed) : homepage / + /page/{n}/  digabung dengan /tv/ + /tv/page/{n}/
 * - Search         : /?s={q}&post_type[]=post&post_type[]=tv
 * - Detail movie   : /{category}/{slug}/
 * - Detail series  : /tv/{slug}/
 * - Episode        : /eps/{slug}/
 * - Streams        : POST /wp-admin/admin-ajax.php
 *                    action=muvipro_player_content&tab=p1&post_id={id}
 *
 * Cloudflare / cache → use fetchWithCf.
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

const BASE = 'https://sarangfilm.global';
const SOURCE_ID = 'sarangfilm';
const SOURCE_NAME = 'SarangFilm';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BLOCKED_ROOTS = new Set([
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
	'coming-soon',
	'best-rating',
	'trending'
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

	if (segs[0] === 'tv') return segs.length < 2;
	if (segs[0] === 'eps') return segs.length < 2;
	if (segs[0] === 'category') return true;
	if (segs[0] === 'page') return true;
	if (segs[0] === 'year' || segs[0] === 'country' || segs[0] === 'quality') return true;

	if (segs.length === 1) return true;
	if (BLOCKED_ROOTS.has(segs[0]) && segs.length < 2) return true;

	return false;
}

function imgSrc($el: cheerio.Cheerio<any>): string {
	const raw = (
		$el.attr('data-src') ||
		$el.attr('data-lazy-src') ||
		$el.attr('data-original') ||
		$el.attr('src') ||
		''
	).trim();
	if (!raw || raw.startsWith('data:')) {
		const srcset = $el.attr('data-srcset') || $el.attr('srcset') || '';
		if (srcset) {
			const parts = srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
			if (parts.length) return parts[parts.length - 1];
		}
		return '';
	}
	return raw.replace(/-\d+x\d+(?=\.(jpe?g|png|webp))/i, '');
}

function parseYear(text: string): number | undefined {
	const m = String(text || '').match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

function parseEpisodeNumber(text: string, href = ''): number | undefined {
	const s = `${text} ${href}`;
	const m =
		s.match(/(?:season\s*(\d+)\s*)?episode[-\s_]*(\d+)/i) ||
		s.match(/s(\d+)\s*e(?:ps?|p)?\s*(\d+)/i) ||
		s.match(/eps?\.?\s*(\d+)/i) ||
		s.match(/\bE(\d+)\b/i);
	if (!m) return undefined;
	const n = parseInt(m[m.length - 1], 10);
	return Number.isFinite(n) ? n : undefined;
}

function parseRating(text: string): number | undefined {
	const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return Number.isFinite(n) && n > 0 && n <= 10 ? n : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const m = t.match(/(\d+)\s*min/i);
	if (m) return parseInt(m[1], 10);
	return undefined;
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
	if (src && !/about:blank/i.test(src)) return absUrl(src);
	const m = html.match(/https?:\/\/[^\s"'<>]+/i);
	return m ? m[0] : '';
}

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (/\.(jpe?g|png|gif|webp|svg|ico)(\?|$)/i.test(url)) return false;
	if (/google|doubleclick|facebook|twitter|adservice|analytics/i.test(url)) return false;
	if (/sarangfilm\.global/i.test(url)) return false;
	return true;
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

		const href = $a.attr('href') || '';
		if (!href || isBlockedPath(href)) return;

		const id = cleanPath(href);
		if (seen.has(id) || isBlockedPath(id)) return;
		seen.add(id);

		let title = ($a.attr('title') || $a.text() || '').replace(/\s+/g, ' ').trim();
		title = title.replace(/^Permalink\s+(to|ke):\s*/i, '').trim();
		if (!title || title.length < 2) return;

		const cover = absUrl(imgSrc($root.find('img').first()));

		const typeLabel = $root.find('.gmr-posttype-item').first().text().trim().toLowerCase();
		const isSeries =
			id.startsWith('/tv/') ||
			id.startsWith('/eps/') ||
			/tv\s*show|serial|series/i.test(typeLabel);

		const epsText = $root.find('.gmr-numbeps').first().text().trim();
		let totalEpisodes: number | undefined;
		const epsMatch = epsText.match(/(\d+)/);
		if (epsMatch) totalEpisodes = parseInt(epsMatch[1], 10);

		const rating = parseRating($root.find('.gmr-rating-item').first().text());
		const quality = $root.find('.gmr-quality-item').first().text().trim() || undefined;
		const duration = parseDurationMinutes($root.find('.gmr-duration-item').first().text());

		const year =
			parseYear(title) ||
			parseYear($root.find('time').attr('datetime') || '') ||
			parseYear($root.find('time').text() || '');

		const genres: string[] = [];
		$root.find('.gmr-movie-on a[rel="category tag"]').each((_, g) => {
			const name = $(g).text().trim();
			if (
				name &&
				!/movie|serial\s*tv|box\s*office|tv\s*show|trailer/i.test(name) &&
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
			rating,
			duration,
			totalEpisodes,
			episodeBadge: totalEpisodes
				? `Eps ${totalEpisodes}`
				: quality || undefined
		};
		out.push(item);
	};

	$('article.item, article.item-infinite, #gmr-main-load article, article').each((_, el) => {
		pushFromRoot($(el));
	});

	if (out.length < Math.min(8, limit)) {
		$('.gmr-item-modulepost').each((_, el) => pushFromRoot($(el)));
	}

	return out.slice(0, limit);
}

function interleaveMerge(
	movies: MovieTitle[],
	series: MovieTitle[],
	limit = PAGE_SIZE
): MovieTitle[] {
	const seen = new Set<string>();
	const out: MovieTitle[] = [];
	const a = [...movies];
	const b = [...series];
	let i = 0;
	let j = 0;
	while (out.length < limit && (i < a.length || j < b.length)) {
		if (i < a.length) {
			const item = a[i++];
			if (!seen.has(item.id)) {
				seen.add(item.id);
				out.push(item);
			}
		}
		if (out.length >= limit) break;
		if (j < b.length) {
			const item = b[j++];
			if (!seen.has(item.id)) {
				seen.add(item.id);
				out.push(item);
			}
		}
	}
	return out;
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
	const seen = new Set<string>();

	const results = await Promise.all(
		tabs.map(async ({ tab, name }) => {
			try {
				const html = await fetchPlayerEmbed(postId, tab);
				const embedUrl = extractIframeSrc(html);
				if (!embedUrl || !isValidEmbed(embedUrl)) return null;
				if (seen.has(embedUrl)) return null;
				seen.add(embedUrl);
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

function extractPostId($: cheerio.CheerioAPI): string {
	return (
		$('.muvipro_player_content').attr('data-id') ||
		$('#muvipro_player_content_id').attr('data-id') ||
		$('article[id^="post-"]').attr('id')?.replace(/^post-/, '') ||
		($('body').attr('class') || '').match(/postid-(\d+)/)?.[1] ||
		''
	);
}

export class SarangFilmSource implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const homePath = p <= 1 ? '/' : `/page/${p}/`;
		const tvPath = p <= 1 ? '/tv/' : `/tv/page/${p}/`;

		const [homeHtml, tvHtml] = await Promise.all([
			fetchHtml(homePath).catch(() => ''),
			fetchHtml(tvPath).catch(() => '')
		]);

		const homeItems = homeHtml ? parseListCards(cheerio.load(homeHtml), PAGE_SIZE) : [];
		const tvItems = tvHtml ? parseListCards(cheerio.load(tvHtml), PAGE_SIZE) : [];

		for (const item of tvItems) {
			item.contentType = 'series';
		}

		const mixed = interleaveMerge(homeItems, tvItems, PAGE_SIZE);
		if (mixed.length >= Math.min(12, PAGE_SIZE)) return mixed;

		if (homeItems.length < PAGE_SIZE && p === 1) {
			try {
				const html2 = await fetchHtml('/page/2/');
				const more = parseListCards(cheerio.load(html2), PAGE_SIZE);
				return interleaveMerge(homeItems, [...tvItems, ...more], PAGE_SIZE);
			} catch {
				/* ignore */
			}
		}
		return mixed.length ? mixed : homeItems.slice(0, PAGE_SIZE);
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
		if (isBlockedPath(path)) {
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
			absUrl(
				imgSrc(
					$(
						'img[itemprop="image"], .gmr-movie-data img, .content-thumbnail img, article img.wp-post-image'
					).first()
				)
			);

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			$('.entry-content p, .gmr-description, [itemprop="description"]').first().text() ||
			'';
		description = description.replace(/\s+/g, ' ').trim();

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('article a[rel="category tag"], .gmr-movie-data a[rel="category tag"]').each((_, el) => {
			const name = $(el).text().trim();
			if (
				name &&
				!seenG.has(name) &&
				!/^(movie|serial\s*tv|box\s*office|tv\s*show|trailer)$/i.test(name)
			) {
				seenG.add(name);
				if (genres.length < 12) genres.push(name);
			}
		});

		const year = parseYear(title) || parseYear(description);
		const quality =
			$('.gmr-quality-item').first().text().trim() ||
			$('a[href*="/quality/"]').first().text().trim() ||
			undefined;
		const rating = parseRating($('.gmr-rating-item').first().text());
		const duration = parseDurationMinutes($('.gmr-duration-item').first().text());

		const postId = extractPostId($);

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
			/tv-template|single-tv|single-episode/i.test($('body').attr('class') || '');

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
			rating,
			duration,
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
		const postId = extractPostId($);
		if (!postId) return [];
		const { streamTabs } = parseStreamsFromDetail($, postId);
		return loadStreams(postId, streamTabs);
	}
}

export const sarangfilmSource = new SarangFilmSource();
export default sarangfilmSource;
