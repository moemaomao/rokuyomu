/**
 * PusatMovie21 (pusatmovie21.cc)
 *
 * Latest  : /  + /page/{n}/
 *           (gabung section latest update/release + series)
 * Search  : /?s={q}  + /page/{n}/?s={q}
 * Detail  : /{slug}/  atau /series/{slug}/  atau /tv/{slug}/
 * Streams : iframe player (sama seperti web asli) + optional download links
 *
 * Cloudflare-protected → selalu pakai fetchWithCf.
 * Domain sering rotate — update BASE jika mirror berubah.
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

const BASE = 'https://pusatmovie21.cc';
const SOURCE_ID = 'pusatmovie21';
const SOURCE_NAME = 'PusatMovie21';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BLOCKED_SLUGS = new Set([
	'page',
	'search',
	'genre',
	'country',
	'year',
	'quality',
	'latest',
	'popular',
	'coming-soon',
	'category',
	'tag',
	'director',
	'cast',
	'author',
	'feed',
	'wp-admin',
	'wp-content',
	'wp-json',
	'wp-login',
	'download',
	'jadwal',
	'request',
	'dmca',
	'contact',
	'about',
	'release',
	'movie',
	'film',
	'series',
	'tv',
	'tv-series',
	'drama'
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
	if (
		(segs[0] === 'series' || segs[0] === 'tv' || segs[0] === 'eps') &&
		segs.length >= 2
	) {
		return false;
	}
	if (BLOCKED_SLUGS.has(segs[0])) return true;
	if (segs[0] === 'category' || segs[0] === 'page') return true;
	return false;
}

function contentTypeFromPath(path: string): 'movie' | 'series' {
	const p = cleanPath(path).toLowerCase();
	if (
		p.startsWith('/series/') ||
		p.startsWith('/tv/') ||
		p.startsWith('/eps/') ||
		/\/season-\d+/i.test(p)
	) {
		return 'series';
	}
	return 'movie';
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
	const m = String(text || '').match(/([\d.]+)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return Number.isFinite(n) && n > 0 && n <= 10 ? n : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const h = t.match(/(\d+)\s*(?:j|h|jam|hr|hour)/i);
	const m = t.match(/(\d+)\s*(?:m|menit|min)/i);
	const hours = h ? parseInt(h[1], 10) : 0;
	const mins = m ? parseInt(m[1], 10) : 0;
	const total = hours * 60 + mins;
	if (total > 0) return total;
	const bare = t.match(/\b(\d{2,3})\b/);
	if (bare) {
		const n = parseInt(bare[1], 10);
		if (n >= 20 && n <= 300) return n;
	}
	return undefined;
}

function parseEpisodeNumber(text: string, href = ''): number | undefined {
	const s = `${text} ${href}`;
	const m =
		s.match(/episode[-\s_]*(\d+)/i) ||
		s.match(/eps?\.?\s*(\d+)/i) ||
		s.match(/\bE(\d+)\b/i) ||
		s.match(/\((\d+)\s*(?:END)?\)/i);
	return m ? parseInt(m[1], 10) : undefined;
}

function isDownloadHost(url: string, label = ''): boolean {
	const u = `${url} ${label}`.toLowerCase();
	return /mega\.nz|mediafire|gdrive|drive\.google|zippyshare|pixeldrain|gofile|krakenfiles|terabox|acefile|uptobox|uploaded|rapidgator|nitroflare|ddlto|download|\.mp4(\?|$)|filespayouts|byselapuix|buzzheavier|ouo\.|safelink/i.test(
		u
	);
}

function isImageUrl(url: string): boolean {
	return /\.(jpe?g|png|gif|webp|svg|ico|bmp)(\?|$)/i.test(url);
}

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (isImageUrl(url)) return false;
	if (
		/google|doubleclick|facebook|twitter|adservice|analytics|safelinkearn|ouo\./i.test(
			url
		)
	) {
		return false;
	}
	if (/\/d\/[a-z0-9]+/i.test(url) && !/\/e\//i.test(url)) return false;

	if (/\/(e|v|embed|player|watch|f\/|video)\//i.test(url)) return true;
	return /player|embed|stream|video|hydrax|videonode|putarin|megaplay|filemoon|streamtape|dood|mixdrop|upstream|vidhide|luluvdo|earnvids|playerwish|ok\.ru|vidsrc|voe\.sx|streamwish|vidmoly|abyss|p2p|cast\./i.test(
		url
	);
}

function guessServerName(embedUrl: string, label = ''): string {
	const fromLabel = label.replace(/\s+/g, ' ').trim();
	if (fromLabel && fromLabel.length < 40 && !/^https?:/i.test(fromLabel)) {
		return fromLabel;
	}
	try {
		const host = new URL(embedUrl).hostname.replace(/^www\./, '');
		if (/hydrax/i.test(host)) return 'HYDRAX';
		if (/videonode/i.test(host)) return 'videonode';
		if (/putarin/i.test(host)) return 'Putarin';
		if (/megaplay/i.test(host)) return 'MegaPlay';
		if (/filemoon/i.test(host)) return 'Filemoon';
		if (/streamtape/i.test(host)) return 'Streamtape';
		if (/dood/i.test(host)) return 'Dood';
		if (/mixdrop/i.test(host)) return 'Mixdrop';
		if (/upstream/i.test(host)) return 'Upstream';
		if (/vidhide|vid-hide/i.test(host)) return 'VidHide';
		if (/luluvdo|lulu/i.test(host)) return 'LuluVdo';
		if (/earnvids|playerwish/i.test(host)) return 'Earnvids';
		if (/\bp2p\b/i.test(host)) return 'P2P';
		if (/\bcast\b/i.test(host)) return 'CAST';
		if (/ok\.ru/i.test(host)) return 'OK.ru';
		return host.split('.')[0] || 'Server';
	} catch {
		return fromLabel || 'Server';
	}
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

function isJunkDetailPage($: cheerio.CheerioAPI): boolean {
	const title = $('title').text().toLowerCase();
	const h1 = $('h1').first().text().toLowerCase();
	const bodyText = $('body').text().slice(0, 2000).toLowerCase();

	if (
		title.includes('tidak ditemukan') ||
		title.includes('not found') ||
		title.includes('404')
	) {
		return true;
	}
	if (/just a moment|checking your browser|cf-browser/i.test(title)) {
		return true;
	}
	if (/dialihkan|redirect|dalam\s*\d+\s*detik/i.test(title + ' ' + h1)) {
		return true;
	}
	return false;
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link =
		root.is('a') && root.attr('href')
			? root
			: root.find('a[href]').first();
	const href = link.attr('href') || '';
	if (!href) return null;
	if (isBlockedPath(href) && !/\/(series|tv|eps)\//i.test(href)) return null;
	if (/\/(genre|country|year|quality|page|category|tag)\//i.test(href)) {
		return null;
	}

	const id = cleanPath(href);
	if (!id || id === '/' || isBlockedPath(id)) return null;

	const title =
		root
			.find('.title, .entry-title, .film-title, h2, h3, .quality + span')
			.first()
			.text()
			.trim() ||
		link.attr('title')?.trim() ||
		link.find('img').attr('alt')?.trim() ||
		'';
	if (!title || title.length < 2) return null;

	const badgeText =
		root
			.find(
				'.quality, .status, .episode, .eps, .ribbon, .mli-quality, .mli-eps, .type, .gmr-numbeps, .episode-badge'
			)
			.text() ||
		root.find('span').text() ||
		'';

	const img = root.find('img').first();
	const coverRaw = imgSrc(img);
	const cover = coverRaw ? absUrl(coverRaw) : undefined;

	const year =
		parseYear(title) || parseYear(badgeText) || parseYear(root.text());
	const rating = parseRating(
		root.find('.rating, .score, .rate, .gmr-rating-item').first().text() ||
			badgeText
	);

	const isSeries =
		contentTypeFromPath(id) === 'series' ||
		/\b(series|tv\s*show|serial|drama|season)\b/i.test(badgeText) ||
		/\b(series|tv\s*series|season\s*\d+)\b/i.test(title);

	const epNum =
		parseEpisodeNumber(badgeText) ||
		parseEpisodeNumber(title) ||
		parseEpisodeNumber('', id);
	const episodeBadge =
		epNum != null
			? `Eps ${epNum}${/\bEND\b/i.test(badgeText) ? ' (END)' : ''}`
			: badgeText.match(/Eps?\s*[:.]?\s*[\d()END\s]+/i)?.[0]?.trim();

	const item: MovieTitle = {
		id,
		sourceId: SOURCE_ID,
		kind: 'movie',
		contentType: isSeries ? 'series' : 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover,
		year,
		rating,
		status: 'released',
		totalEpisodes: epNum,
		episodeBadge: episodeBadge || undefined
	};

	return item;
}

function collectCards(
	$: cheerio.CheerioAPI,
	limit = PAGE_SIZE
): MovieTitle[] {
	const results: MovieTitle[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		if (results.length >= limit) return;
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	const sectionKeywords =
		/latest\s*update|update\s*film|film\s*terbaru|terbaru|release|update\s*terbaru|latest\s*release|series|serial|tv\s*show|more\s*movie/i;

	const sectionRoots: cheerio.Cheerio<Element>[] = [];
	$('h1, h2, h3, h4, .section-title, .heading, .widget-title, .title-section').each(
		(_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (sectionKeywords.test(t) && t.length < 80) {
				sectionRoots.push($(el) as cheerio.Cheerio<Element>);
			}
		}
	);

	const cardSelectors = [
		'article',
		'.item',
		'.movie-item',
		'.grid-item',
		'.poster',
		'.ml-item',
		'.film-poster',
		'.col-lg-2',
		'.col-md-3',
		'.col-sm-4',
		'.col-6',
		'li.video-item',
		'.gmr-grid .item',
		'.item-article'
	].join(', ');

	for (const sectionRoot of sectionRoots) {
		if (results.length >= limit) break;
		const scope = sectionRoot.parent();
		const cards = scope.find(cardSelectors);
		if (cards.length) {
			cards.each((_, el) => {
				if (isTag(el)) push(el);
			});
		} else {
			let sib = sectionRoot.get(0)?.nextSibling as any;
			let guard = 0;
			while (sib && guard++ < 50 && results.length < limit) {
				if (sib.type === 'tag') {
					const $sib = $(sib);
					const head = $sib.text().slice(0, 50);
					if (
						/popular|coming|genre|footer|sidebar/i.test(head) &&
						head.length < 40
					) {
						break;
					}
					$sib
						.find(cardSelectors)
						.addBack(cardSelectors)
						.each((_, el) => {
							if (isTag(el)) push(el);
						});
				}
				sib = sib.nextSibling;
			}
		}
	}

	if (results.length < Math.min(12, limit)) {
		$(cardSelectors).each((_, el) => {
			if (isTag(el)) push(el);
		});
	}

	if (results.length < Math.min(8, limit)) {
		$('a[href]').each((_, el) => {
			const $a = $(el);
			if ($a.find('img').length) push(el);
		});
	}

	return results.slice(0, limit);
}

function mergeTitles(
	primary: MovieTitle[],
	secondary: MovieTitle[],
	limit = PAGE_SIZE
): MovieTitle[] {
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

function extractMeta($: cheerio.CheerioAPI): Record<string, string> {
	const meta: Record<string, string> = {};

	const set = (rawKey: string, value: string) => {
		const key = rawKey
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		const v = value.replace(/\s+/g, ' ').trim();
		if (!key || !v || v.length > 300) return;

		const map: Array<[RegExp, string]> = [
			[/^(judul|title|nama)$/, 'title'],
			[
				/^(judul\s*lain|also\s*known|nama\s*lain|synonym|alt|alternative|judul\s*alternatif)/,
				'alt'
			],
			[/^(status)$/, 'status'],
			[/^(tipe|type|jenis)$/, 'type'],
			[/^(durasi|duration|runtime)$/, 'duration'],
			[/^(rilis|release|released|tahun|year|aired)$/, 'released'],
			[/^(score|rating|nilai)$/, 'score'],
			[/^(studio|studios)$/, 'studio'],
			[/^(produser|producer|producers|produksi)$/, 'producers'],
			[/^(sutradara|director|direktur)$/, 'director'],
			[/^(pemeran|cast|bintang|stars|aktor)$/, 'cast'],
			[/^(negara|country)$/, 'country'],
			[/^(genre|kategori|category)$/, 'genre'],
			[/^(kualitas|quality)$/, 'quality'],
			[/^(total\s*episode|episodes?)$/, 'episodes']
		];

		for (const [re, mapped] of map) {
			if (re.test(key)) {
				meta[mapped] = v;
				return;
			}
		}
	};

	$(
		'.info-file li, .film-info li, .movie-info li, .content-detail li, .desc li, .meta li, .data-info li, table tr, .spe span, .info span, .gmr-moviedata li, .gmr-movie-data li'
	).each((_, el) => {
		const $el = $(el);
		const $b = $el.find('b, strong, span, th').first();
		if ($b.length) {
			const label = $b.text().replace(/:/g, '').trim();
			const value = $el
				.clone()
				.children('b, strong, span, th')
				.first()
				.remove()
				.end()
				.text()
				.replace(/^[:\s]+/, '')
				.trim();
			if (label && value) set(label, value);
		} else {
			const text = $el.text();
			const m = text.match(/^([^:]+):\s*(.+)$/);
			if (m) set(m[1], m[2]);
		}
	});

	if (!meta.genre) {
		const genres: string[] = [];
		$('a[href*="/genre/"], a[rel="category tag"], .genre a, .genxed a').each(
			(_, el) => {
				const g = $(el).text().replace(/\s+/g, ' ').trim();
				if (
					g &&
					g.length < 30 &&
					!/^(more|genre|genres|\d+|movie|series)$/i.test(g)
				) {
					genres.push(g);
				}
			}
		);
		if (genres.length) meta.genre = genres.join(', ');
	}

	return meta;
}

function splitMetaList(value?: string): string[] | undefined {
	const items = value
		?.split(/[,;/|]/)
		.map((item) => item.trim())
		.filter((item) => item && item.length < 60);
	return items?.length ? items : undefined;
}

function extractIframes($: cheerio.CheerioAPI): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const push = (url: string, label = '') => {
		const u = absUrl(url);
		if (!u || seen.has(u) || !isValidEmbed(u)) return;
		seen.add(u);
		const name = guessServerName(u, label);
		streams.push({
			serverId: `s${streams.length + 1}`,
			serverName: name,
			type: 'sub',
			url: u,
			embedUrl: u
		});
	};

	$('#player-select option[value], select.player option[value], .player-option[data-url], [data-embed], [data-src]').each(
		(_, el) => {
			const $el = $(el);
			const val =
				$el.attr('value') ||
				$el.attr('data-url') ||
				$el.attr('data-embed') ||
				$el.attr('data-src') ||
				'';
			const label = $el.text().trim() || $el.attr('data-name') || '';
			if (val && /^https?:/i.test(val)) push(val, label);
		}
	);

	$('iframe[src], iframe[data-src]').each((_, el) => {
		const $el = $(el);
		const src = ($el.attr('src') || $el.attr('data-src') || '').trim();
		if (src) push(src);
	});

	$('.player iframe, #player iframe, .embed-responsive iframe, .video-player iframe').each(
		(_, el) => {
			const src =
				($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (src) push(src);
		}
	);

	return streams;
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();

	const selectors = [
		'#download a[href]',
		'.download-movie a[href]',
		'.download a[href]',
		'.dl-box a[href]',
		'.list-download a[href]',
		'a[href*="mega.nz"]',
		'a[href*="mediafire"]',
		'a[href*="drive.google"]',
		'a[href*="pixeldrain"]',
		'a[href*="gofile"]',
		'a[href*="terabox"]'
	].join(', ');

	$(selectors).each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const label = $a.text().replace(/\s+/g, ' ').trim();
		if (!href || seen.has(href)) return;
		if (!isDownloadHost(href, label)) return;
		if (isImageUrl(href)) return;
		seen.add(href);

		downloads.push({
			serverId: `dl${downloads.length + 1}`,
			serverName: label || guessServerName(href, 'Download'),
			type: 'sub',
			quality: label.match(/\b(360|480|720|1080|2160|4K)p?\b/i)?.[0],
			url: absUrl(href)
		});
	});

	return downloads;
}

function extractEpisodes($: cheerio.CheerioAPI, seriesId: string): MovieEpisode[] {
	const episodes: MovieEpisode[] = [];
	const seen = new Set<string>();

	$(
		'.episode-list a, .episodelist a, .ep-list a, .list-eps a, a[href*="episode"], a[href*="/eps/"]'
	).each((_, el) => {
		const $a = $(el);
		const href = $a.attr('href') || '';
		if (!href) return;
		const id = cleanPath(href);
		if (seen.has(id) || isBlockedPath(id)) return;
		seen.add(id);

		const text = $a.text().replace(/\s+/g, ' ').trim();
		const num = parseEpisodeNumber(text, id);
		episodes.push({
			id,
			title: text || (num != null ? `Episode ${num}` : id),
			number: num
		});
	});

	episodes.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
	return episodes;
}

// ── source ─────────────────────────────────────────────────────────────────

export class PusatMovie21Source implements IMovieSource {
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
		let items = collectCards($, PAGE_SIZE);

		if (items.length < PAGE_SIZE && p === 1) {
			try {
				const extraPaths = [
					'/category/movie/',
					'/category/series/',
					'/series/',
					'/tv/',
					'/release/'
				];
				for (const extra of extraPaths) {
					if (items.length >= PAGE_SIZE) break;
					try {
						const extraHtml = await fetchHtml(extra);
						if (!extraHtml) continue;
						const $e = cheerio.load(extraHtml);
						const more = collectCards($e, PAGE_SIZE);
						items = mergeTitles(items, more, PAGE_SIZE);
					} catch {
						/* skip */
					}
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
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const path = cleanPath(id);
		if (
			isBlockedPath(path) &&
			!path.startsWith('/series/') &&
			!path.startsWith('/tv/') &&
			!path.startsWith('/eps/')
		) {
			throw new Error(`Invalid movie id: ${id}`);
		}

		const html = await fetchHtml(path);
		const $ = cheerio.load(html);

		if (isJunkDetailPage($)) {
			throw new Error(`Detail page not found or blocked: ${path}`);
		}

		const title =
			$('h1.entry-title, h1.title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('title').text().split('|')[0].trim() ||
			path;

		const cover =
			absUrl(
				imgSrc(
					$('.poster img, .thumb img, .wp-post-image, .gmr-movie-data img, img.attachment-post-thumbnail').first()
				)
			) || undefined;

		const meta = extractMeta($);
		const genres = splitMetaList(meta.genre);
		const altTitles = splitMetaList(meta.alt);
		const year =
			parseYear(meta.released || '') ||
			parseYear(meta.title || '') ||
			parseYear(title);
		const rating = parseRating(meta.score || '');
		const duration = parseDurationMinutes(meta.duration || '');
		const contentType = contentTypeFromPath(path);

		const description =
			$('.entry-content p, .desc p, .sinopsis p, .plot, .gmr-movie-sinopsis')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() || undefined;

		const streams = extractIframes($);
		const downloads = extractDownloads($);
		const episodes =
			contentType === 'series' ? extractEpisodes($, path) : undefined;

		const servers: MovieServer[] = streams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		const totalEpisodes =
			episodes?.length ||
			(meta.episodes ? parseInt(meta.episodes.replace(/[^\d]/g, ''), 10) : undefined);

		const episodeBadge =
			totalEpisodes != null
				? `Eps ${totalEpisodes}${/\bEND\b/i.test(meta.status || '') ? ' (END)' : ''}`
				: undefined;

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType,
			title,
			altTitles,
			cover,
			description,
			genres,
			year,
			status: meta.status || 'released',
			duration,
			rating,
			totalEpisodes,
			episodeBadge,
			episodes,
			servers: servers.length ? servers : undefined,
			streams: streams.length ? streams : undefined,
			downloads: downloads.length ? downloads : undefined
		};

		if (meta.studio || meta.producers || meta.director || meta.cast || meta.country) {
			const extras: string[] = [];
			if (meta.studio) extras.push(`Studio: ${meta.studio}`);
			if (meta.producers) extras.push(`Producer: ${meta.producers}`);
			if (meta.director) extras.push(`Director: ${meta.director}`);
			if (meta.cast) extras.push(`Cast: ${meta.cast}`);
			if (meta.country) extras.push(`Country: ${meta.country}`);
			if (extras.length) {
				item.description = [item.description, extras.join(' · ')]
					.filter(Boolean)
					.join('\n\n');
			}
		}

		return item;
	}

	async streams?(id: string): Promise<MovieStream[]> {
		const detail = await this.detail(id);
		const out: MovieStream[] = [];
		if (detail.streams?.length) out.push(...detail.streams);
		if (detail.downloads?.length) out.push(...detail.downloads);
		return out;
	}
}

export const pusatMovie21Source = new PusatMovie21Source();
export default pusatMovie21Source;
