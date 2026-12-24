/**
 * 21MovieMania (21moviemania.xyz) — Movie / TV (MuviPro WordPress)
 *
 * - Latest (mixed movie+series, paling update): /  + /page/{n}/
 *   Homepage UPDATE TERBARU sudah campur movie & series — tidak dipisah.
 * - Search                       : /?s={q}  + /page/{n}/?s={q}
 * - Detail movie                 : /{slug}/
 * - Detail TV                    : /tv/{slug}/
 * - Episode                      : /eps/{slug}/
 * - Streams                      :
 *     1) iframe langsung di HTML (.gmr-embed-responsive iframe)
 *     2) fallback POST /wp-admin/admin-ajax.php
 *        action=muvipro_player_content&tab=p1&post_id={id}
 * - Download                     : section #download / .gmr-download-wrap (jika ada)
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

const BASE = 'https://21moviemania.xyz';
const SOURCE_ID = 'moviemania21';
const SOURCE_NAME = '21MovieMania';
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
	'drama-korea',
	'west-series',
	'film-horror-terbaru',
	'semi'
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
	if (src && !/facebook|twitter|youtube\.com\/embed\/videoseries/i.test(src)) {
		return absUrl(src);
	}
	const m = html.match(/https?:\/\/(?!www\.facebook)[^\s"'<>]+/i);
	return m ? m[0] : '';
}

function isJunkEmbed(url: string): boolean {
	const u = url.toLowerCase();
	return (
		!u ||
		/facebook\.com|twitter\.com|t\.me\/|whatsapp|googletagmanager|doubleclick|adservice/i.test(u)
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
		if (seen.has(id)) return;
		if (isBlockedPath(id)) return;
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
			/tv\s*show|serial|series|drama|tv\s*series/i.test(typeLabel);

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
				!/movie|serial\s*tv|box\s*office|tv\s*show|update/i.test(name) &&
				genres.length < 8
			) {
				genres.push(name);
			}
		});

		const item: MovieTitle = {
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
			episodeBadge: totalEpisodes ? `Eps ${totalEpisodes}` : undefined
		};
		out.push(item);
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
		$(
			'.gmr-grid .item, .item-article, .grid-item, .movie-item, .content-list article, .item-infinite'
		).each((_, el) => {
			if (out.length >= limit) return;
			pushFromArticle(el);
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
		$('ul.muvipro-player-tabs a, .muvipro-player-tabs li a').each((i, el) => {
			const $a = $(el);
			const name = $a.text().replace(/\s+/g, ' ').trim() || `Server ${i + 1}`;
			const tab = `p${i + 1}`;
			if (streamTabs.some((t) => t.name === name)) return;
			streamTabs.push({ tab, name });
			servers.push({ id: tab, name, supportsDub: false });
		});
	}

	if (streamTabs.length === 0) {
		$('.tab-content-ajax[id^="p"], .gmr-pagi-player[id^="player"]').each((_, el) => {
			const idAttr = ($(el).attr('id') || '').trim();
			const tab = idAttr.replace(/^player-?/i, 'p');
			if (!/^p\d+$/i.test(tab) && !/^player/i.test(idAttr)) return;
			const normalized = /^p\d+$/i.test(tab) ? tab : 'p1';
			const name = `Server ${normalized.replace(/^p/i, '')}`;
			if (streamTabs.some((t) => t.tab === normalized)) return;
			streamTabs.push({ tab: normalized, name });
			servers.push({ id: normalized, name, supportsDub: false });
		});
	}

	if (streamTabs.length === 0 && postId) {
		streamTabs.push({ tab: 'p1', name: 'Server 1' });
		servers.push({ id: 'p1', name: 'Server 1', supportsDub: false });
	}

	return { servers, streamTabs };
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
		'.entry-content a[href*="pixeldrain"]',
		'.entry-content a[href*="mediafire"]',
		'.entry-content a[href*="mega."]',
		'.entry-content a[href*="gofile"]',
		'.entry-content a[href*="krakenfiles"]',
		'.entry-content a[href*="drive.google"]',
		'.entry-content a[href*="zippyshare"]',
		'.entry-content a[href*="acefile"]',
		'.entry-content a[href*="racaty"]',
		'.entry-content a[href*="hxfile"]'
	].join(', ');

	$(selectors).each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || href.startsWith('#') || href.includes(BASE.replace('https://', ''))) return;
		if (/tag\/|category\/|genre\//i.test(href)) return;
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
	postId: string,
	streamTabs: Array<{ tab: string; name: string }>,
	staticStreams: MovieStream[] = []
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [...staticStreams];
	const seen = new Set(staticStreams.map((s) => s.url));

	const tabs = streamTabs.length ? streamTabs : [{ tab: 'p1', name: 'Server 1' }];

	if (postId) {
		const results = await Promise.all(
			tabs.map(async ({ tab, name }) => {
				try {
					const html = await fetchPlayerEmbed(postId, tab);
					const embedUrl = extractIframeSrc(html);
					if (!embedUrl || isJunkEmbed(embedUrl) || seen.has(embedUrl)) return null;
					seen.add(embedUrl);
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
	}

	return streams;
}


export class Moviemania21Source implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;

		const html = await fetchHtml(path);
		const $ = cheerio.load(html);
		return parseListCards($, PAGE_SIZE);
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
				!/^(movie|serial\s*tv|box\s*office|anime|animasi|donghua|update)$/i.test(name)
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
		if (episodes.length === 0) {
			$('a[href*="/eps/"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const epId = cleanPath(href);
				if (seenEp.has(epId) || !epId.includes('/eps/')) return;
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
		const staticEmbeds = extractStaticEmbeds($);
		const downloads = extractDownloads($);

		let streams: MovieStream[] = [];
		if (postId && (path.startsWith('/eps/') || !isSeries || streamTabs.length > 0 || staticEmbeds.length)) {
			if (!isSeries || path.startsWith('/eps/') || staticEmbeds.length) {
				streams = await loadStreams(postId, streamTabs, staticEmbeds);
			}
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
		const producers: string[] = [];
		const prodMatch = bodyText.match(/Producers?\s*:\s*([^\n]+)/i);
		if (prodMatch?.[1]) {
			for (const p of prodMatch[1].split(/[,;/|]/)) {
				const n = p.trim();
				if (n && n.length < 60) producers.push(n);
			}
		}

		const cast: string[] = [];
		$('a[href*="/cast/"]').each((_, el) => {
			const n = $(el).text().trim();
			if (n && cast.length < 12) cast.push(n);
		});

		if (director) (item as any).director = director;
		if (country) (item as any).country = country;
		if (studio) (item as any).studio = studio;
		if (producers.length) (item as any).producers = producers;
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

		const { streamTabs } = parseStreamsFromDetail($, postId);
		const staticEmbeds = extractStaticEmbeds($);
		const downloads = extractDownloads($);

		const embeds = await loadStreams(postId, streamTabs, staticEmbeds);
		return [...embeds, ...downloads];
	}
}

export const moviemania21Source = new Moviemania21Source();
export default moviemania21Source;
