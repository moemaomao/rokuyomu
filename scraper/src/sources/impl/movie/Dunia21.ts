/**
 * Dunia21 (194.156.156.40) — Movie / TV (MuviPro WordPress)
 *
 * Brand  : Dunia21
 * Base   : http://194.156.156.40
 *
 * - Latest (mixed) : /  + /page/{n}/   (homepage sudah campur movie + TV Show, ~30/page)
 * - Series archive : /tv/ + /tv/page/{n}/
 * - Search         : /?s={q}&post_type[]=post&post_type[]=tv
 * - Detail movie   : /{slug}/
 * - Detail series  : /tv/{slug}/
 * - Episode        : /eps/{slug}/
 * - Streams        : iframe langsung di halaman (playsobat / embed partner)
 *
 * Target PAGE_SIZE = 24 judul (mix movie + series).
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

const BASE = 'http://194.156.156.40';
const SOURCE_ID = 'dunia21';
const SOURCE_NAME = 'Dunia21';
const PAGE_SIZE = 24;
const TMDB_API = 'https://api.themoviedb.org/3';
const TMDB_KEY = '484366b7235bc8db84aba0f9e3b1bec6';
const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500';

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
	'drama',
	'comedy',
	'anime',
	'romance',
	'action',
	'drama-china',
	'drama-korea',
	'west-series',
	'layarkaca21',
	'lk21',
	'bokep-indo-update',
	'jav-update',
	'pasang-iklan',
	'film-action-terbaru'
]);

// ── helpers ────────────────────────────────────────────────────────────────

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `http:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function normalizeCoverUrl(cover?: string): string | undefined {
	if (!cover) return undefined;
	try {
		const url = new URL(cover);
		if (url.hostname === 'imagetmdb.playsobat.xyz') {
			return `https://image.tmdb.org${url.pathname}`;
		}
		if (url.hostname === 'boks.playsobat.xyz') {
			const filename = decodeURIComponent(url.pathname.split('/').pop() || '');
			return filename ? `${TMDB_POSTER_BASE}/${encodeURIComponent(filename)}` : undefined;
		}
		if (url.hostname === 'storage.cumapemula.xyz') return undefined;
		return url.toString();
	} catch {
		return undefined;
	}
}

function normalizeTitle(title: string): string {
	return title
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/\bseason\s+\d+\b/gi, ' ')
		.replace(/\b(?:19|20)\d{2}\b/g, ' ')
		.toLowerCase()
		.replace(/[^a-z0-9]/g, '');
}

async function lookupTmdbMetadata(
	title: string,
	kind: 'movie' | 'tv',
	loadEpisodeCount: boolean
): Promise<{ cover?: string; totalEpisodes?: number }> {
	const query = title
		.replace(/\bseason\s+\d+\b/gi, ' ')
		.replace(/\b(?:19|20)\d{2}\b/g, ' ')
		.replace(/\(\s*\)/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const expectedTitle = normalizeTitle(title);
	if (!query || !expectedTitle) return {};

	const searchUrl = new URL(`${TMDB_API}/search/${kind}`);
	searchUrl.searchParams.set('api_key', TMDB_KEY);
	searchUrl.searchParams.set('language', 'en-US');
	searchUrl.searchParams.set('query', query);
	const searchResponse = await fetch(searchUrl, {
		headers: { 'User-Agent': UA, Accept: 'application/json' },
		signal: AbortSignal.timeout(12_000)
	});
	if (!searchResponse.ok) throw new Error(`TMDB search ${searchResponse.status}: ${query}`);

	const searchData = await searchResponse.json();
	const match = (searchData.results || []).find((result: any) =>
		[result.title, result.name, result.original_title, result.original_name]
			.filter(Boolean)
			.some((name: string) => normalizeTitle(name) === expectedTitle)
	);
	if (!match) return {};

	const metadata: { cover?: string; totalEpisodes?: number } = {
		cover: match.poster_path ? `${TMDB_POSTER_BASE}${match.poster_path}` : undefined
	};
	if (kind === 'tv' && loadEpisodeCount) {
		try {
			const detailUrl = new URL(`${TMDB_API}/tv/${match.id}`);
			detailUrl.searchParams.set('api_key', TMDB_KEY);
			detailUrl.searchParams.set('language', 'en-US');
			const detailResponse = await fetch(detailUrl, {
				headers: { 'User-Agent': UA, Accept: 'application/json' },
				signal: AbortSignal.timeout(12_000)
			});
			if (!detailResponse.ok) throw new Error(`TMDB series ${detailResponse.status}: ${match.id}`);
			const details = await detailResponse.json();
			const count = Number(details.number_of_episodes);
			if (Number.isFinite(count) && count > 0) metadata.totalEpisodes = count;
		} catch (error) {
			console.warn(`[Dunia21] TMDB episode count unavailable for "${title}"`, error);
		}
	}
	return metadata;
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

/**
 * Valid title paths:
 *   /{slug}/          movie
 *   /tv/{slug}/       series
 *   /eps/{slug}/      episode
 */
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
	// strip size query / thumb class when possible
	return raw.replace(/-\d+x\d+(?=\.(jpe?g|png|webp))/i, '').replace(/\?class=thumb$/i, '');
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
	if (/194\.156\.156\.40/i.test(url)) return false;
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
		title = title.replace(/^Permalink\s+(ke|to):\s*/i, '').trim();
		if (!title || title.length < 2) return;

		const cover = normalizeCoverUrl(absUrl(imgSrc($root.find('img').first())));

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
				!/movie|serial\s*tv|box\s*office|tv\s*show|trailer|nonton\s*film/i.test(name) &&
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
			lang: 'id',
			cover: cover || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating,
			duration,
			totalEpisodes,
			episodeBadge: totalEpisodes ? `Eps ${totalEpisodes}` : quality || undefined
		});
	};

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
	// fallback: scan for known embed hosts in HTML
	if (out.length === 0) {
		const html = $.html() || '';
		const re =
			/https?:\/\/(?:playsobat\.xyz|[^"'\s]*player[^"'\s]*)\/[^\s"'<>]+/gi;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html))) {
			const url = m[0];
			if (isValidEmbed(url) && !seen.has(url)) {
				seen.add(url);
				out.push(url);
			}
		}
	}
	return out;
}

/**
 * Collect optional multi-server links (?player=N / #pN).
 * Site often only has one iframe; keep single Server 1.
 */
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

	$('a[href*="player="], ul.muvipro-player-tabs a, a[href^="#p"]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const name = $a.text().replace(/\s+/g, ' ').trim() || 'Server';
		if (!href) return;

		const playerMatch = href.match(/[?&]player=(\d+)/i);
		if (playerMatch) {
			const n = playerMatch[1];
			push(`p${n}`, name || `Server ${n}`, absUrl(href));
			return;
		}
		const hash = href.match(/^#(p\d+)$/i);
		if (hash) {
			push(hash[1].toLowerCase(), name || hash[1], absUrl(pagePath));
		}
	});

	if (playerLinks.length === 0) {
		push('p1', 'Server 1', absUrl(pagePath));
	}

	return { servers, playerLinks };
}

async function loadStreams(
	$: cheerio.CheerioAPI,
	pagePath: string
): Promise<{ servers: MovieServer[]; streams: MovieStream[] }> {
	const { servers, playerLinks } = parsePlayerServers($, pagePath);
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const inline = extractInlineEmbeds($);
	for (let i = 0; i < inline.length; i++) {
		const embedUrl = inline[i];
		if (seen.has(embedUrl)) continue;
		seen.add(embedUrl);
		const meta = playerLinks[i] || playerLinks[0] || { id: `p${i + 1}`, name: `Server ${i + 1}` };
		streams.push({
			serverId: meta.id,
			serverName: meta.name,
			type: 'sub',
			url: embedUrl,
			embedUrl
		});
	}

	// fetch alternate player pages if any beyond default
	const pending = playerLinks.filter((p) => !streams.some((s) => s.serverId === p.id));
	if (pending.length) {
		const results = await Promise.all(
			pending.map(async ({ id, name, url }) => {
				try {
					const html = await fetchHtml(url);
					const embeds = extractInlineEmbeds(cheerio.load(html));
					const embedUrl = embeds.find((e) => !seen.has(e));
					if (!embedUrl) return null;
					seen.add(embedUrl);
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
	}

	return {
		servers: servers.length ? servers : streams.map((s) => ({
			id: s.serverId,
			name: s.serverName || s.serverId,
			supportsDub: false
		})),
		streams
	};
}

// ── source ─────────────────────────────────────────────────────────────────

export class Dunia21Source implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	private async enrichBrowseItems(items: MovieTitle[]): Promise<MovieTitle[]> {
		return Promise.all(
			items.map(async (item) => {
				const isSeries = item.contentType === 'series';
				let cover = normalizeCoverUrl(item.cover);
				let totalEpisodes = item.totalEpisodes;
				if (!cover || (isSeries && !totalEpisodes)) {
					try {
						const metadata = await lookupTmdbMetadata(
							item.title,
							isSeries ? 'tv' : 'movie',
							isSeries && !totalEpisodes
						);
						cover ||= metadata.cover;
						totalEpisodes ||= metadata.totalEpisodes;
					} catch (error) {
						console.warn(`[Dunia21] TMDB metadata unavailable for "${item.title}"`, error);
					}
				}

				if (isSeries && !totalEpisodes) {
					try {
						const detail = await this.detail(item.id);
						totalEpisodes = detail.totalEpisodes || detail.episodes?.length;
						cover ||= normalizeCoverUrl(detail.cover);
					} catch (error) {
						console.warn(`[Dunia21] episode count unavailable for "${item.title}"`, error);
					}
				}

				return {
					...item,
					lang: 'id',
					cover,
					totalEpisodes,
					episodeBadge: isSeries && totalEpisodes ? `Eps ${totalEpisodes}` : item.episodeBadge
				};
			})
		);
	}

	/**
	 * Homepage sudah campur movie + series (~30/page).
	 * Juga merge /tv/ agar series tetap terwakili.
	 */
	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const homePath = p <= 1 ? '/' : `/page/${p}/`;
		const tvPath = p <= 1 ? '/tv/' : `/tv/page/${p}/`;

		const [homeHtml, tvHtml] = await Promise.all([
			fetchHtml(homePath).catch(() => ''),
			fetchHtml(tvPath).catch(() => '')
		]);

		const homeItems = homeHtml ? parseListCards(cheerio.load(homeHtml), PAGE_SIZE) : [];
		const tvItems = tvHtml
			? parseListCards(cheerio.load(tvHtml), PAGE_SIZE).map((it) => ({
					...it,
					contentType: 'series' as const
				}))
			: [];

		// interleave slightly so series not pushed entirely after movies
		const mixed: MovieTitle[] = [];
		const seen = new Set<string>();
		let i = 0;
		let j = 0;
		while (mixed.length < PAGE_SIZE && (i < homeItems.length || j < tvItems.length)) {
			if (i < homeItems.length) {
				const item = homeItems[i++];
				if (!seen.has(item.id)) {
					seen.add(item.id);
					mixed.push(item);
				}
			}
			if (mixed.length >= PAGE_SIZE) break;
			if (j < tvItems.length) {
				const item = tvItems[j++];
				if (!seen.has(item.id)) {
					seen.add(item.id);
					mixed.push(item);
				}
			}
		}

		if (mixed.length >= Math.min(12, PAGE_SIZE)) {
			return this.enrichBrowseItems(mixed.slice(0, PAGE_SIZE));
		}
		return this.enrichBrowseItems(mergeTitles([homeItems, tvItems], PAGE_SIZE));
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
		return this.enrichBrowseItems(parseListCards($, PAGE_SIZE));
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
		title = title
			.replace(/\s+/g, ' ')
			.replace(/^DUNIA21\s+/i, '')
			.trim();

		const cover =
			absUrl($('meta[property="og:image"]').attr('content') || '') ||
			absUrl(
				imgSrc(
					$(
						'img[itemprop="image"], .gmr-movie-data img, .content-thumbnail img, article img.wp-post-image, article img'
					).first()
				)
			);

		// site often uses site icon as og:image — prefer content thumbnail / external cover
		let finalCover = cover;
		if (finalCover && /cropped-ikon|logo|icon/i.test(finalCover)) {
			const alt = absUrl(
				imgSrc($('article img.wp-post-image, .content-thumbnail img, article img').first())
			);
			if (alt && !/cropped-ikon|logo|icon/i.test(alt)) finalCover = alt;
		}
		finalCover = normalizeCoverUrl(finalCover);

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
				!/^(movie|serial\s*tv|box\s*office|tv\s*show|trailer|nonton\s*film)$/i.test(name)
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

		let tmdbMetadata: { cover?: string; totalEpisodes?: number } = {};
		if (!finalCover || (isSeries && !episodes.length)) {
			try {
				tmdbMetadata = await lookupTmdbMetadata(
					title,
					isSeries ? 'tv' : 'movie',
					isSeries && !episodes.length
				);
				finalCover ||= tmdbMetadata.cover;
			} catch (error) {
				console.warn(`[Dunia21] TMDB metadata unavailable for "${title}"`, error);
			}
		}

		let servers: MovieServer[] | undefined;
		let streams: MovieStream[] | undefined;

		if (path.startsWith('/eps/') || !isSeries) {
			const loaded = await loadStreams($, path);
			servers = loaded.servers.length ? loaded.servers : undefined;
			streams = loaded.streams.length ? loaded.streams : undefined;
		}

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			lang: 'id',
			cover: finalCover || undefined,
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating,
			duration,
			status: isSeries ? 'Ongoing' : 'Released',
			totalEpisodes: episodes.length || tmdbMetadata.totalEpisodes || undefined,
			episodes: episodes.length ? episodes : undefined,
			episodeBadge: episodes.length
				? `Eps ${episodes.length}`
				: tmdbMetadata.totalEpisodes
					? `Eps ${tmdbMetadata.totalEpisodes}`
					: quality || undefined,
			servers,
			streams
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
		const { streams } = await loadStreams($, path);
		return streams;
	}
}

export const dunia21Source = new Dunia21Source();
export default dunia21Source;
