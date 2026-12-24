/**
 * FilmKeren21 / BALADFILM (filmkeren21.biz.id)
 *
 * - Latest (TERBARU, mixed movie+series): /index.php?cat=terbaru&status=now_showing&page={n}
 *   ~20 item/page → digabung agar PAGE_SIZE (24) terisi tanpa overlap
 * - Search                       : /index.php?q={query}&page={n}
 * - Detail                       : /movie/{id}/{slug}
 * - Streams                      : button[onclick=changePlayer(...)] + #main-player iframe
 * - Download                     : link download jika ada (serverId dl-*)
 *
 * Cloudflare → fetchWithCf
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

const BASE = 'https://filmkeren21.biz.id';
const SOURCE_ID = 'filmkeren21';
const SOURCE_NAME = 'FilmKeren21';
const PAGE_SIZE = 24;
const SITE_PER_PAGE = 20;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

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

function isJunkEmbed(url: string): boolean {
	const u = (url || '').toLowerCase();
	return (
		!u ||
		/facebook\.com|twitter\.com|t\.me\/|whatsapp|googletagmanager|doubleclick|adservice|a-ads\.com/i.test(
			u
		)
	);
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

function parseListCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const out: MovieTitle[] = [];
	const seen = new Set<string>();

	$('a.movie-3d-card, a[href*="/movie/"]').each((_, el) => {
		if (out.length >= limit) return;
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || !/\/movie\/\d+\//i.test(href)) return;

		const id = cleanPath(href);
		if (seen.has(id)) return;
		seen.add(id);

		let title =
			$a.find('h3, h2, .title, .movie-title').first().text().replace(/\s+/g, ' ').trim() ||
			'';
		if (!title) {
			const raw = $a.text().replace(/\s+/g, ' ').trim();
			title = raw
				.replace(/^(EPS|MOV|NEW|HD|PG|ANIME|SHORT)\s*/i, '')
				.replace(/\s*▶?\s*Tonton.*$/i, '')
				.replace(/\s*Coming Soon.*$/i, '')
				.trim();
		}
		if (!title || title.length < 2) return;

		const cover = absUrl(
			(
				$a.find('img').attr('data-src') ||
				$a.find('img').attr('data-lazy-src') ||
				$a.find('img').attr('src') ||
				''
			).trim()
		);

		const fullText = $a.text();
		const hrefLower = href.toLowerCase();
		const isSeries =
			/\/series\//i.test(hrefLower) ||
			/[?&]cat=series\b/i.test(hrefLower) ||
			/\b(tv\s*series|serial\s*tv)\b/i.test(fullText.slice(0, 40));

		const year = parseYear(title) || parseYear(fullText);
		const genres: string[] = [];
		const genreBits = fullText
			.replace(title, '')
			.replace(/▶?\s*Tonton.*$/i, '')
			.replace(/Coming Soon/i, '')
			.replace(/^(EPS|MOV|NEW|HD|PG|ANIME|SHORT)\s*/i, '')
			.split(/[,|/]/)
			.map((s) => s.trim())
			.filter(
				(s) =>
					s.length > 2 &&
					s.length < 30 &&
					!/\d{4}/.test(s) &&
					!/tonton|coming|siap|eps|mov|new|hd|pg|anime|short/i.test(s)
			);
		for (const g of genreBits.slice(0, 4)) {
			if (!genres.includes(g)) genres.push(g);
		}

		out.push({
			id,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			genres: genres.length ? genres : undefined,
			year
		});
	});

	return out.slice(0, limit);
}

function extractServers($: cheerio.CheerioAPI): Array<{ name: string; url: string }> {
	const servers: Array<{ name: string; url: string }> = [];
	const seen = new Set<string>();

	$('[onclick*="changePlayer"]').each((_, el) => {
		const $el = $(el);
		const onclick = $el.attr('onclick') || '';
		const m = onclick.match(/changePlayer\s*\([^,]+,\s*['"]([^'"]+)['"]/);
		const url = (m?.[1] || '').trim();
		if (!url || isJunkEmbed(url) || seen.has(url)) return;
		seen.add(url);
		const name = $el.text().replace(/\s+/g, ' ').trim() || `Server ${servers.length + 1}`;
		servers.push({ name, url });
	});

	const iframeSrc = (
		$('#main-player').attr('src') ||
		$('.player-box iframe').attr('src') ||
		$('iframe').attr('src') ||
		''
	).trim();
	if (iframeSrc && !isJunkEmbed(iframeSrc) && !seen.has(iframeSrc)) {
		seen.add(iframeSrc);
		servers.unshift({ name: 'Server 1', url: iframeSrc });
	}

	return servers;
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();
	let idx = 0;

	$(
		'a[href*="download"], a[href*="pixeldrain"], a[href*="mediafire"], a[href*="mega."], a[href*="gofile"], a[href*="drive.google"]'
	).each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || href.startsWith('#') || href.includes(BASE)) return;
		const url = absUrl(href);
		if (seen.has(url)) return;
		seen.add(url);
		idx += 1;
		downloads.push({
			serverId: `dl-${idx}`,
			serverName: ($a.text().replace(/\s+/g, ' ').trim() || `Download ${idx}`).slice(0, 80),
			type: 'sub',
			url,
			embedUrl: undefined
		});
	});

	return downloads;
}

function parseMetaRows($: cheerio.CheerioAPI): Record<string, string> {
	const meta: Record<string, string> = {};
	const bodyText = $('body').text();

	$('table tr, .info-row, .detail-row, .meta-item, .movie-meta li').each((_, el) => {
		const text = $(el).text().replace(/\s+/g, ' ').trim();
		const m = text.match(/^([^:]+)\s*:\s*(.+)$/);
		if (m) {
			meta[m[1].trim().toLowerCase()] = m[2].trim();
		}
	});

	for (const key of ['Genre', 'Sutradara', 'Pemeran', 'Rilis Resmi', 'Durasi', 'Negara', 'Studio']) {
		if (meta[key.toLowerCase()]) continue;
		const re = new RegExp(`${key}\\s*:\\s*([^\\n]+)`, 'i');
		const m = bodyText.match(re);
		if (m?.[1]) meta[key.toLowerCase()] = m[1].replace(/\s+/g, ' ').trim();
	}

	return meta;
}

export class Filmkeren21Source implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const startIndex = (p - 1) * PAGE_SIZE;
		const siteStartPage = Math.floor(startIndex / SITE_PER_PAGE) + 1;
		const skipOnFirst = startIndex % SITE_PER_PAGE;

		const collected: MovieTitle[] = [];
		const seen = new Set<string>();
		let sitePage = siteStartPage;
		let skipped = 0;

		while (collected.length < PAGE_SIZE && sitePage < siteStartPage + 4) {
			const path = `/index.php?cat=terbaru&status=now_showing&page=${sitePage}`;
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
		const path =
			p <= 1
				? `/index.php?q=${enc}`
				: `/index.php?q=${enc}&page=${p}`;
		const html = await fetchHtml(path);
		const $ = cheerio.load(html);
		return parseListCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const path = cleanPath(id);
		if (!/\/movie\/\d+\//i.test(path)) {
			throw new Error(`Invalid id: ${id}`);
		}

		const html = await fetchHtml(path);
		const $ = cheerio.load(html);

		const pageTitle = ($('title').text() || '').toLowerCase();
		if (!html || html.length < 400 || /not found|tidak ditemukan|404/i.test(pageTitle)) {
			throw new Error(`Title not found: ${path}`);
		}

		let title =
			$('h1').first().text().trim() ||
			$('meta[property="og:title"]').attr('content') ||
			$('title').text().split('|')[0]?.split('-')[0]?.trim() ||
			path;
		title = title.replace(/\s+/g, ' ').trim();

		const cover =
			absUrl($('meta[property="og:image"]').attr('content') || '') ||
			absUrl(
				(
					$('.poster img, .movie-poster img, img.poster').attr('src') ||
					$('img[src*="tmdb"]').attr('src') ||
					''
				).trim()
			);

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			$('.synopsis, .sinopsis, .description, [class*="sinopsis"]').first().text() ||
			'';
		description = description.replace(/\s+/g, ' ').trim();

		const meta = parseMetaRows($);

		const genres = (meta['genre'] || '')
			.split(/[,|/]/)
			.map((s) => s.trim())
			.filter((s) => s && s !== '-');

		const year =
			parseYear(meta['rilis resmi'] || '') ||
			parseYear(title) ||
			parseYear($('body').text().slice(0, 2000));

		const director = meta['sutradara'] && meta['sutradara'] !== '-' ? meta['sutradara'] : undefined;
		const cast = (meta['pemeran'] || '')
			.split(/[,;]/)
			.map((s) => s.trim())
			.filter((s) => s && s !== '-');

		const serverList = extractServers($);
		const servers: MovieServer[] = serverList.map((s, i) => ({
			id: `s${i + 1}`,
			name: s.name,
			supportsDub: false
		}));

		const streams: MovieStream[] = serverList.map((s, i) => ({
			serverId: `s${i + 1}`,
			serverName: s.name,
			type: 'sub',
			url: s.url,
			embedUrl: s.url
		}));

		const downloads = extractDownloads($);
		const allStreams = [...streams, ...downloads];
		const episodes: MovieEpisode[] = [];
		const seenEp = new Set<string>();
		$('a[href*="episode"], .episode-list a, .eps-list a').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const epId = cleanPath(href);
			if (!epId || seenEp.has(epId)) return;
			seenEp.add(epId);
			const epTitle = $a.text().replace(/\s+/g, ' ').trim() || epId;
			episodes.push({
				id: epId,
				title: epTitle,
				number: parseEpisodeNumber(epTitle, href)
			});
		});
		episodes.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));

		const isSeries = episodes.length > 1;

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
			totalEpisodes: isSeries ? episodes.length : undefined,
			episodes: isSeries ? episodes : undefined,
			episodeBadge: isSeries ? `Eps ${episodes.length}` : undefined,
			servers: servers.length ? servers : undefined,
			streams: allStreams.length ? allStreams : undefined,
			downloads: downloads.length ? downloads : undefined
		};

		if (director) (item as any).director = director;
		if (cast.length) (item as any).cast = cast;
		if (meta['negara']) (item as any).country = meta['negara'];
		if (meta['studio']) (item as any).studio = meta['studio'];
		(item as any).url = absUrl(path);

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const path = cleanPath(id);
		const html = await fetchHtml(path);
		const $ = cheerio.load(html);
		const serverList = extractServers($);
		const streams: MovieStream[] = serverList.map((s, i) => ({
			serverId: `s${i + 1}`,
			serverName: s.name,
			type: 'sub',
			url: s.url,
			embedUrl: s.url
		}));
		return [...streams, ...extractDownloads($)];
	}
}

export const filmkeren21Source = new Filmkeren21Source();
export default filmkeren21Source;
