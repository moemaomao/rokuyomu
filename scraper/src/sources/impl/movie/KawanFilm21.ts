/**
 * KawanFilm21 (web.kawanfilm21.co) — Movie / TV (MuviPro WordPress)
 *
 * - Latest (Semua Postingan / Film Terbaru, mixed): /  + /page/{n}/
 *   Site ~18 post/page → digabung agar PAGE_SIZE (24) terisi.
 * - Search                       : /?s={q}  + /page/{n}/?s={q}
 * - Detail movie                 : /download-{slug}-sub-indo-full-movie/
 * - Detail TV                    : /tv/{slug}/ (atau subdomain tv2)
 * - Episode                      : /eps/{slug}/
 * - Streams                      :
 *     1) iframe di HTML (.gmr-embed-responsive / .player-wrap)
 *     2) multi-server via #p1…#p5 + POST admin-ajax muvipro_player_content
 * - Download                     : #download / .gmr-download-wrap (serverId dl-*)
 *
 * Cloudflare / LiteSpeed → fetchWithCf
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

const BASE = 'https://web.kawanfilm21.co';
const SOURCE_ID = 'kawanfilm21';
const SOURCE_NAME = 'KawanFilm21';
const PAGE_SIZE = 24;
const SITE_PER_PAGE = 18;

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
	'network',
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
	'movie',
	'animation',
	'box-office',
	'semi',
	'anime',
	'streamer',
	'list-semua-film',
	'cara-download-film-di-kawanfilm21'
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
		s.match(/eps?\.?\s*:?\s*(\d+)/i) ||
		s.match(/\bE(\d+)\b/i);
	return m ? parseInt(m[1], 10) : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/(\d+)\s*h(?:r|our)?s?\s*(\d+)?/i);
	if (hm) {
		const h = parseInt(hm[1], 10);
		const m = hm[2] ? parseInt(hm[2], 10) : 0;
		return h * 60 + m;
	}
	const mins = t.match(/(\d+)\s*min/i);
	if (mins) return parseInt(mins[1], 10);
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

async function fetchPlayerAjax(postId: string, tab: string): Promise<string> {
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
	const iframe = $(
		'.gmr-embed-responsive iframe, .player-wrap iframe, #player-1 iframe, iframe'
	).first();
	const src = (iframe.attr('src') || iframe.attr('data-src') || '').trim();
	if (src && !isJunkEmbed(src)) return absUrl(src);
	const m = html.match(
		/https?:\/\/(?:(?:player\.)?abyssplayer\.com|morencius\.com|hgcloud\.to|filemoon\.|streamtape\.|dood\.|vidsrc\.|putarin\.|gdplayer\.)[^\s"'<>]+/i
	);
	return m ? m[0] : '';
}

function isJunkEmbed(url: string): boolean {
	const u = url.toLowerCase();
	return (
		!u ||
		/facebook\.com|twitter\.com|t\.me\/|whatsapp|googletagmanager|doubleclick|adservice|youtube\.com\/embed\/xxx/i.test(
			u
		)
	);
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
		if (seen.has(id) || isBlockedPath(id)) return;
		if (/^\/(category|page|genre|tag|year|country)\//i.test(id)) return;
		seen.add(id);

		let title = ($a.attr('title') || $a.text() || '').replace(/\s+/g, ' ').trim();
		title = title.replace(/^Permalink (to|ke):\s*/i, '').trim();
		if (!title || title.length < 2) return;

		const cover = absUrl(imgSrc($art.find('img').first()));

		const typeLabel = $art.find('.gmr-posttype-item').first().text().trim().toLowerCase();
		const isSeries =
			id.startsWith('/tv/') ||
			id.startsWith('/eps/') ||
			/tv\s*show|serial|series|drama/i.test(typeLabel);

		const epsText = $art
			.find('.gmr-numbeps span, .gmr-numbeps, .gmr-duration')
			.first()
			.text()
			.trim();
		const epsNum = parseEpisodeNumber(epsText);
		const totalEpisodes =
			epsNum ||
			(epsText && /^\d+$/.test(epsText.replace(/[^\d]/g, ''))
				? parseInt(epsText.replace(/[^\d]/g, ''), 10)
				: undefined);

		const ratingText = $art
			.find('.gmr-rating-item, .gmr-rating-value, [itemprop="ratingValue"]')
			.first()
			.text()
			.replace(/[^\d.]/g, '');
		const rating = ratingText ? parseFloat(ratingText) : undefined;

		const year =
			parseYear(title) ||
			parseYear($art.find('time').attr('datetime') || '') ||
			parseYear($art.find('.gmr-movie-on, .entry-date').text() || '');

		const genres: string[] = [];
		$art.find('.gmr-movie-on a[rel="category tag"], a[rel="category tag"]').each((__, g) => {
			const name = $(g).text().trim();
			if (
				name &&
				!/movie|serial\s*tv|box\s*office|tv\s*show|update|animation/i.test(name) &&
				genres.length < 8
			) {
				genres.push(name);
			}
		});

		const quality =
			$art.find('.gmr-quality-item').first().text().trim() || undefined;

		out.push({
			id,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating: rating && rating > 0 ? rating : undefined,
			totalEpisodes,
			episodeBadge: totalEpisodes
				? `Eps ${totalEpisodes}`
				: quality || undefined
		});
	};

	$('#gmr-main-load article, #main article, main article, article.item').each((_, el) =>
		pushFromArticle(el)
	);

	if (out.length < Math.min(8, limit)) {
		$('article').each((_, el) => {
			if (out.length >= limit) return;
			pushFromArticle(el);
		});
	}

	if (out.length < Math.min(6, limit)) {
		$('.gmr-grid .item, .item-infinite, .item-article, .movie-item').each((_, el) => {
			if (out.length >= limit) return;
			pushFromArticle(el);
		});
	}

	return out.slice(0, limit);
}

function parsePlayerTabs(
	$: cheerio.CheerioAPI,
	basePath: string
): Array<{ key: string; name: string; fetchPath: string }> {
	const tabs: Array<{ key: string; name: string; fetchPath: string }> = [];
	const seen = new Set<string>();

	$('ul.muvipro-player-tabs a, .muvipro-player-tabs li a').each((i, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const name = $a.text().replace(/\s+/g, ' ').trim() || `Server ${i + 1}`;

		const playerMatch = href.match(/[?&]player=(\d+)/i);
		if (playerMatch) {
			const n = playerMatch[1];
			const key = `p${n}`;
			if (seen.has(key)) return;
			seen.add(key);
			const path = cleanPath(href) + `?player=${n}`;
			tabs.push({ key, name, fetchPath: path });
			return;
		}

		if (/^#p\d+$/i.test(href)) {
			const key = href.replace(/^#/, '');
			if (seen.has(key)) return;
			seen.add(key);
			tabs.push({ key, name, fetchPath: basePath });
			return;
		}

		const key = `p${i + 1}`;
		if (seen.has(key)) return;
		seen.add(key);
		tabs.push({ key, name, fetchPath: basePath });
	});

	if (tabs.length === 0) {
		tabs.push({ key: 'p1', name: 'Server 1', fetchPath: basePath });
	}

	return tabs;
}

function extractStaticEmbeds($: cheerio.CheerioAPI): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	$('.gmr-embed-responsive iframe, .player-wrap iframe, #player-1 iframe, iframe').each(
		(i, el) => {
			const src = (($(el).attr('src') || $(el).attr('data-src') || '') as string).trim();
			if (!src || isJunkEmbed(src)) return;
			const url = absUrl(src);
			if (seen.has(url)) return;
			seen.add(url);
			streams.push({
				serverId: `s${i + 1}`,
				serverName: `Server ${i + 1}`,
				type: 'sub',
				url,
				embedUrl: url
			});
		}
	);

	return streams;
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();
	let idx = 0;

	const selectors = [
		'#download a[href]',
		'.gmr-download-wrap a[href]',
		'.download-content a[href]',
		'a[href*="morencius.com/download"]',
		'a[href*="pixeldrain"]',
		'a[href*="mediafire"]',
		'a[href*="mega."]',
		'a[href*="gofile"]',
		'a[href*="krakenfiles"]',
		'a[href*="drive.google"]',
		'a[href*="acefile"]',
		'a[href*="racaty"]',
		'a[href*="hxfile"]'
	].join(', ');

	$(selectors).each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || href.startsWith('#')) return;
		if (/tag\/|category\/|genre\//i.test(href)) return;
		if (href.includes(BASE) && !/morencius|pixeldrain|mediafire|mega\.|gofile/i.test(href)) {
			return;
		}
		const url = absUrl(href);
		if (seen.has(url)) return;
		seen.add(url);
		idx += 1;
		const label =
			$a.text().replace(/\s+/g, ' ').trim() ||
			$a.attr('title') ||
			`Download ${idx}`;
		downloads.push({
			serverId: `dl-${idx}`,
			serverName: label.slice(0, 80),
			type: 'sub',
			url,
			embedUrl: undefined
		});
	});

	return downloads;
}

async function loadStreams(
	basePath: string,
	tabs: Array<{ key: string; name: string; fetchPath: string }>,
	postId: string,
	staticStreams: MovieStream[] = []
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [];
	const seen = new Set<string>(staticStreams.map((s) => s.url));
	for (const s of staticStreams) {
		streams.push(s);
	}

	const results = await Promise.all(
		tabs.map(async ({ key, name, fetchPath }) => {
			try {
				const needsFetch =
					/[?&]player=\d+/i.test(fetchPath) || fetchPath !== basePath;

				let embedUrl = '';
				if (needsFetch) {
					const html = await fetchHtml(fetchPath);
					embedUrl = extractIframeSrc(html);
				}

				if (!embedUrl && postId && /^p\d+$/i.test(key)) {
					const ajaxHtml = await fetchPlayerAjax(postId, key);
					embedUrl = extractIframeSrc(ajaxHtml);
				}

				if (!embedUrl || isJunkEmbed(embedUrl) || seen.has(embedUrl)) return null;
				seen.add(embedUrl);
				return {
					serverId: key,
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

export class KawanFilm21Source implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const startIndex = (p - 1) * PAGE_SIZE; // 0, 24, 48, …
		const siteStartPage = Math.floor(startIndex / SITE_PER_PAGE) + 1;
		const skipOnFirst = startIndex % SITE_PER_PAGE;

		const collected: MovieTitle[] = [];
		const seen = new Set<string>();
		let sitePage = siteStartPage;
		let skipped = 0;

		while (collected.length < PAGE_SIZE && sitePage < siteStartPage + 4) {
			const path = sitePage <= 1 ? '/' : `/page/${sitePage}/`;
			try {
				const html = await fetchHtml(path);
				const $ = cheerio.load(html);
				const batch = parseListCards($, SITE_PER_PAGE + 5);
				if (!batch.length) break;

				for (const item of batch) {
					if (seen.has(item.id)) continue;
					if (sitePage === siteStartPage && skipped < skipOnFirst) {
						skipped += 1;
						seen.add(item.id);
						continue;
					}
					seen.add(item.id);
					collected.push(item);
					if (collected.length >= PAGE_SIZE) break;
				}
			} catch {
				break;
			}
			sitePage += 1;
		}

		return collected.slice(0, PAGE_SIZE);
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
		$('a[rel="category tag"], a[href*="/genre/"]').each((_, el) => {
			const name = $(el).text().trim();
			if (
				name &&
				!seenG.has(name.toLowerCase()) &&
				!/^(movie|serial\s*tv|box\s*office|box-office|anime|animasi|donghua|update)$/i.test(
					name
				)
			) {
				seenG.add(name.toLowerCase());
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

		const ratingText =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.gmr-rating-value, .gmr-rating-item').first().text().replace(/[^\d.]/g, '');
		const rating = ratingText ? parseFloat(ratingText) : undefined;

		const duration =
			parseDurationMinutes(
				$('[itemprop="duration"]').first().text() ||
					$('.gmr-duration, time').first().text() ||
					''
			) || undefined;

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

		const playerTabs = parsePlayerTabs($, path);
		const servers: MovieServer[] = playerTabs.map((t) => ({
			id: t.key,
			name: t.name,
			supportsDub: false
		}));

		const staticEmbeds = extractStaticEmbeds($);
		const downloads = extractDownloads($);

		let streams: MovieStream[] = [];
		const shouldLoadStreams =
			path.startsWith('/eps/') ||
			!isSeries ||
			staticEmbeds.length > 0 ||
			playerTabs.length > 0;

		if (shouldLoadStreams && (!isSeries || path.startsWith('/eps/') || staticEmbeds.length)) {
			streams = await loadStreams(path, playerTabs, postId, staticEmbeds);
		}
		streams = [...streams, ...downloads];

		const altTitles: string[] = [];
		const bodyText = $('.entry-content, article').text();
		const aka = bodyText.match(/Also Known As\s*:\s*([^\n]+)/i);
		if (aka?.[1]) {
			for (const part of aka[1].split(/[,;/|]/)) {
				const t = part.trim();
				if (t && t.length < 80) altTitles.push(t);
			}
		}

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			altTitles: altTitles.length ? altTitles : undefined,
			cover: cover || undefined,
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating: rating && rating > 0 ? rating : undefined,
			duration,
			status: isSeries ? 'Ongoing' : 'Released',
			totalEpisodes:
				episodes.length ||
				(bodyText.match(/Number Of Episode\s*:\s*(\d+)/i)?.[1]
					? parseInt(bodyText.match(/Number Of Episode\s*:\s*(\d+)/i)![1], 10)
					: undefined) ||
				undefined,
			episodes: episodes.length ? episodes : undefined,
			episodeBadge: episodes.length
				? `Eps ${episodes.length}`
				: quality || undefined,
			servers: servers.length ? servers : undefined,
			streams: streams.length ? streams : undefined,
			downloads: downloads.length ? downloads : undefined
		};

		const director =
			$('a[href*="/director/"]').first().text().trim() ||
			bodyText.match(/Director\s*:\s*([^\n]+)/i)?.[1]?.trim();
		const country =
			$('a[href*="/country/"]').first().text().trim() ||
			bodyText.match(/Country\s*:\s*([^\n]+)/i)?.[1]?.trim();
		const studio =
			$('a[href*="/network/"]').first().text().trim() ||
			bodyText.match(/(?:Network|Studio|Original Network)\s*:\s*([^\n]+)/i)?.[1]?.trim();

		const cast: string[] = [];
		$('a[href*="/cast/"]').each((_, el) => {
			const n = $(el).text().trim();
			if (n && cast.length < 12) cast.push(n);
		});

		if (director) (item as any).director = director;
		if (country) (item as any).country = country;
		if (studio) (item as any).studio = studio;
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

		const playerTabs = parsePlayerTabs($, path);
		const staticEmbeds = extractStaticEmbeds($);
		const downloads = extractDownloads($);

		const embeds = await loadStreams(path, playerTabs, postId, staticEmbeds);
		return [...embeds, ...downloads];
	}
}

export const kawanFilm21Source = new KawanFilm21Source();
export default kawanFilm21Source;
