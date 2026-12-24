/**
 * DutaMovie21 (arringtonaccuracy.com) — Movie / TV (MuviPro WordPress)
 *
 * Brand  : Dutamovie21
 * Domain : https://arringtonaccuracy.com
 *
 * - Latest (mixed) : /  + /page/{n}/   (homepage sudah campur movie + TV Show)
 * - Series archive : /serial-tv/ + /serial-tv/page/{n}/
 * - Movie archive  : /movie/
 * - Search         : /?s={q}&post_type[]=post&post_type[]=tv
 * - Detail movie   : /{slug}/
 * - Detail series  : /tv/{slug}/
 * - Episode        : /eps/{slug}/
 * - Streams        : iframe di halaman detail + /{path}/?player={n}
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

const BASE = 'https://arringtonaccuracy.com';
const SOURCE_ID = 'dutamovie21';
const SOURCE_NAME = 'DutaMovie21';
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
	'movie',
	'serial-tv',
	'serial-tv-terbaru',
	'rebahin',
	'dunia21',
	'idlix',
	'kelas-bintang',
	'vivamax-sub-indo',
	'nonton-semi-korea',
	'animasi',
	'action',
	'adventure',
	'comedy',
	'crime',
	'drama',
	'fantasy',
	'horror',
	'mystery',
	'romance',
	'science-fiction',
	'thriller',
	'blog-category',
	'blog-tag'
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
	if (segs[0] === 'page' || segs[0] === 'category' || segs[0] === 'year' || segs[0] === 'country') {
		return true;
	}
	if (segs.length === 1 && BLOCKED_ROOTS.has(segs[0])) return true;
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
			const parts = srcset
				.split(',')
				.map((s) => s.trim().split(/\s+/)[0])
				.filter(Boolean);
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
	const m = String(text || '').match(/(\d+)\s*min/i);
	return m ? parseInt(m[1], 10) : undefined;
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

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (/\.(jpe?g|png|gif|webp|svg|ico)(\?|$)/i.test(url)) return false;
	if (/google|doubleclick|facebook|twitter|adservice|analytics/i.test(url)) return false;
	if (/arringtonaccuracy\.com/i.test(url)) return false;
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
		if (! interlinkValid(href)) return;

		const id = cleanPath(href);
		if (seen.has(id) || isBlockedPath(id)) return;
		seen.add(id);

		let title = ($a.attr('title') || $a.text() || '').replace(/\s+/g, ' ').trim();
		title = title.replace(/^Permalink\s+(ke|to):\s*/i, '').trim();
		if (!title || title.length < 2) return;

		const cover = absUrl(imgSrc($root.find('img').first()));

		const typeLabel = $root.find('.gmr-posttype-item').first().text().trim().toLowerCase();
		const isSeries =
			id.startsWith('/tv/') ||
			id.startsWith('/eps/') ||
			/tv\s*show|serial|series/i.test(typeLabel);

		const epsText = $root.find('.gmr-numbeps').first().text().trim();
		const epsMatch = epsText.match(/(\d+)/);
		const totalEpisodes = epsMatch ? parseInt(epsMatch[1], 10) : undefined;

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

		out.push({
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
			episodeBadge: totalEpisodes ? `Eps ${totalEpisodes}` : quality || undefined
		});
	};

	function interlinkValid(href: string): boolean {
		if (!href) return false;
		if (isBlockedPath(href)) return false;
		return true;
	}

	$('article.item, article.item-infinite, #gmr-main-load article, article').each((_, el) => {
		pushFromRoot($(el));
	});

	if (out.length < Math.min(8, limit)) {
		$('.gmr-item-modulepost').each((_, el) => pushFromRoot($(el)));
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

function parsePlayerServers(
	$: cheerio.CheerioAPI,
	pagePath: string
): { servers: MovieServer[]; playerLinks: Array<{ id: string; name: string; url: string }> } {
	const servers: MovieServer[] = [];
	const playerLinks: Array<{ id: string; name: string; url: string }> = [];
	const seen = new Set<string>();

	const push = (id: string, name: string, url: string) => {
		if (seen.has(id)) return;
		seen.add(id);
		servers.push({ id, name, supportsDub: false });
		playerLinks.push({ id, name, url });
	};

	$('a[href*="player="], ul.muvipro-player-tabs a, .gmr-server-list a, a[href^="#p"]').each(
		(_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			const name = $a.text().replace(/\s+/g, ' ').trim() || 'Server';
			if (!href) return;

			const playerMatch = href.match(/[?&]player=(\d+)/i);
			if (playerMatch) {
				const n = playerMatch[1];
				const id = `p${n}`;
				const url = absUrl(href.startsWith('http') ? href : href.startsWith('/') ? href : `${pagePath}?player=${n}`);
				push(id, name || `Server ${n}`, url);
				return;
			}

			const hash = href.match(/^#(p\d+)$/i);
			if (hash) {
				push(hash[1].toLowerCase(), name || hash[1], absUrl(pagePath));
				return;
			}

			if (/server\s*1/i.test(name) || $a.hasClass('active')) {
				push('p1', name || 'Server 1', absUrl(pagePath));
			}
		}
	);

	if (playerLinks.length === 0) {
		push('p1', 'Server 1', absUrl(pagePath));
	}

	return { servers, playerLinks };
}

function extractInlineEmbeds($: cheerio.CheerioAPI): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	$('iframe').each((_, el) => {
		const src = (($(el).attr('src') || $(el).attr('data-src') || '') as string).trim();
		if (!src || !isValidEmbed(src)) return;
		const url = absUrl(src);
		if (seen.has(url)) return;
		seen.add(url);
		out.push(url);
	});
	return out;
}

async function loadStreamsFromPlayerLinks(
	playerLinks: Array<{ id: string; name: string; url: string }>,
	inlineFirst?: string[]
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [];
	const seenEmbed = new Set<string>();

	if (inlineFirst?.length) {
		const first = playerLinks[0];
		for (let i = 0; i < inlineFirst.length; i++) {
			const embedUrl = inlineFirst[i];
			if (seenEmbed.has(embedUrl)) continue;
			if (/youtube\.com|youtu\.be/i.test(embedUrl) && playerLinks.length > 1 && i === 0) {
			}
			seenEmbed.add(embedUrl);
			const id = first?.id || `p${i + 1}`;
			const name = first?.name || `Server ${i + 1}`;
			streams.push({
				serverId: id,
				serverName: name,
				type: 'sub',
				url: embedUrl,
				embedUrl
			});
		}
	}

	const pending = playerLinks.filter((p) => !streams.some((s) => s.serverId === p.id));
	const results = await Promise.all(
		pending.map(async ({ id, name, url }) => {
			try {
				const html = await fetchHtml(url);
				const $ = cheerio.load(html);
				const embeds = extractInlineEmbeds($);
				const embedUrl = embeds.find((e) => !seenEmbed.has(e));
				if (!embedUrl) return null;
				seenEmbed.add(embedUrl);
				return {
					serverId: id,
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

export class DutaMovie21Source implements IMovieSource {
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
		const nextPath = `/page/${p + 1}/`;
		const serialPath = p <= 1 ? '/serial-tv/' : `/serial-tv/page/${p}/`;

		const [homeHtml, serialHtml] = await Promise.all([
			fetchHtml(homePath).catch(() => ''),
			fetchHtml(serialPath).catch(() => '')
		]);

		const homeItems = homeHtml ? parseListCards(cheerio.load(homeHtml), PAGE_SIZE) : [];
		const serialItems = serialHtml
			? parseListCards(cheerio.load(serialHtml), PAGE_SIZE).map((it) => ({
					...it,
					contentType: 'series' as const
				}))
			: [];

		let items = mergeTitles([homeItems, serialItems], PAGE_SIZE);

		if (items.length < PAGE_SIZE) {
			try {
				const html2 = await fetchHtml(nextPath);
				const more = parseListCards(cheerio.load(html2), PAGE_SIZE);
				items = mergeTitles([items, more], PAGE_SIZE);
			} catch {
				/* keep */
			}
		}

		return items.slice(0, PAGE_SIZE);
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
			/tv-template|single-tv|single-episode/i.test($('body').attr('class') || '');

		const { servers, playerLinks } = parsePlayerServers($, path);
		const inlineEmbeds = extractInlineEmbeds($);

		let streams: MovieStream[] = [];
		if (path.startsWith('/eps/') || !isSeries) {
			streams = await loadStreamsFromPlayerLinks(playerLinks, inlineEmbeds);
		} else if (inlineEmbeds.length && !inlineEmbeds.every((u) => /youtube\.com|youtu\.be/i.test(u))) {
			streams = await loadStreamsFromPlayerLinks(playerLinks, inlineEmbeds);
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
		const { playerLinks } = parsePlayerServers($, path);
		const inlineEmbeds = extractInlineEmbeds($);
		return loadStreamsFromPlayerLinks(playerLinks, inlineEmbeds);
	}
}

export const dutamovie21Source = new DutaMovie21Source();
export default dutamovie21Source;
