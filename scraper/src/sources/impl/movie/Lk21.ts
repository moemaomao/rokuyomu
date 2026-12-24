/**
 * LK21 / Layarkaca21 (tv13.lk21official.cc) — MOVIE ONLY
 *
 * Series / drama sengaja tidak di-parse (beda domain & struktur link).
 *
 * Latest  : /  and /release/page/{n}
 * Search  : /search?s={q}  and /search?s={q}&page={n}
 * Detail  : /{slug}/   (movie only — no /series/)
 * Streams : #player-select option[value] + iframe embeds
 * Download: #download / .download-movie section
 *
 * Cloudflare-protected → always use fetchWithCf.
 * Domain rotates (tv13 / tv12 / .cc / .life / .my) — update BASE if needed.
 */

import * as cheerio from 'cheerio';
import { isTag, type Element } from 'domhandler';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://tv13.lk21official.cc';
const SOURCE_ID = 'lk21';
const SOURCE_NAME = 'LK21';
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
	'series',
	'tv-series',
	'tv',
	'drama',
	'nontondrama',
	'movie',
	'film',
	'download',
	'jadwal',
	'request',
	'dmca',
	'contact',
	'about',
	'release'
]);

// ── helpers ────────────────────────────────────────────────────────────────

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function isSeriesHref(href: string): boolean {
	const h = String(href || '').toLowerCase();
	return (
		/\/series\//i.test(h) ||
		/\/tv-series\//i.test(h) ||
		/\/drama\//i.test(h) ||
		/nontondrama/i.test(h) ||
		/[?&]type=series/i.test(h) ||
		/\/season-\d+/i.test(h)
	);
}

function slugFromHref(href: string): string {
	if (isSeriesHref(href)) return '';
	try {
		const u = new URL(absUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		if (!parts.length) return '';
		if (parts.length > 1 && BLOCKED_SLUGS.has(parts[0].toLowerCase())) return '';
		const last = parts[parts.length - 1].replace(/\.html?$/i, '');
		if (BLOCKED_SLUGS.has(last.toLowerCase())) return '';
		return last;
	} catch {
		return '';
	}
}

function cleanId(id: string): string {
	let s = String(id || '').trim();
	if (s.startsWith('http')) {
		try {
			s = new URL(s).pathname;
		} catch {
			/* ignore */
		}
	}
	s = s.replace(/^\/?(series|tv-series|drama)\//i, '');
	s = s.replace(/^\/+|\/+$/g, '').replace(/\.html?$/i, '');
	return s;
}

function parseYear(text: string): number | undefined {
	const m = String(text).match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

function parseRating(text: string): number | undefined {
	const m = String(text).match(/([\d.]+)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return Number.isFinite(n) && n > 0 && n <= 10 ? n : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text);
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

function imgSrc($el: cheerio.Cheerio<any>): string {
	return (
		$el.attr('data-src') ||
		$el.attr('data-lazy-src') ||
		$el.attr('data-original') ||
		$el.attr('src') ||
		''
	).trim();
}

function isDownloadHost(url: string, label = ''): boolean {
	const u = `${url} ${label}`.toLowerCase();
	return /mega\.nz|mediafire|gdrive|drive\.google|zippyshare|pixeldrain|gofile|krakenfiles|terabox|acefile|uptobox|uploaded|rapidgator|nitroflare|ddlto|download|\.mp4(\?|$)|filespayouts|byselapuix|buzzheavier/i.test(
		u
	);
}

function isImageUrl(url: string): boolean {
	return /\.(jpe?g|png|gif|webp|svg|ico|bmp)(\?|$)/i.test(url);
}

/** Strict: only real player/embed URLs, never posters or ad links. */
function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (isImageUrl(url)) return false;
	if (/google|doubleclick|facebook|twitter|adservice|analytics|nontondrama|lk21official\.(cc|life|my)|safelinkearn|ouo\./i.test(url)) {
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
		return host.split('.')[0] || 'Server';
	} catch {
		return fromLabel || 'Server';
	}
}

function isJunkDetailPage($: cheerio.CheerioAPI): boolean {
	const title = $('title').text().toLowerCase();
	const h1 = $('h1').first().text().toLowerCase();
	const bodyText = $('body').text().slice(0, 2000).toLowerCase();

	if (title.includes('tidak ditemukan') || title.includes('not found') || title.includes('404')) {
		return true;
	}
	if (/just a moment|checking your browser|cf-browser/i.test(title)) {
		return true;
	}
	if (/dialihkan|redirect|nontondrama|dalam\s*\d+\s*detik/i.test(title + ' ' + h1)) {
		return true;
	}
	if (/anda akan dialihkan/i.test(bodyText) && /nontondrama|series|drama/i.test(bodyText)) {
		return true;
	}
	return false;
}

async function loadHtml(url: string): Promise<cheerio.CheerioAPI> {
	const html = await fetchWithCf(url, {
		headers: {
			Referer: `${BASE}/`,
			'User-Agent': UA,
			'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
		}
	});
	return cheerio.load(html);
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link = root.is('a') && root.attr('href') ? root : root.find('a[href]').first();
	const href = link.attr('href') || '';
	if (!href) return null;
	if (isSeriesHref(href)) return null;
	if (/\/(genre|country|year|quality|page|series|drama)\//i.test(href)) return null;

	const slug = slugFromHref(href);
	if (!slug || BLOCKED_SLUGS.has(slug.toLowerCase())) return null;

	const title =
		root.find('.title, .entry-title, .film-title, h2, h3, .quality + span').first().text().trim() ||
		link.attr('title')?.trim() ||
		link.find('img').attr('alt')?.trim() ||
		'';
	if (!title || title.length < 2) return null;

	const badgeText =
		root.find('.quality, .status, .episode, .eps, .ribbon, .mli-quality, .mli-eps, .type').text() ||
		root.find('span').text() ||
		'';
	if (/\b(series|tv\s*series|drama|season)\b/i.test(badgeText) && !/\bmovie\b/i.test(badgeText)) {
		return null;
	}
	if (/\b(series|tv\s*series|season\s*\d+)\b/i.test(title)) return null;

	const img = root.find('img').first();
	const coverRaw = imgSrc(img);
	const cover = coverRaw ? absUrl(coverRaw) : undefined;

	const year = parseYear(title) || parseYear(badgeText) || parseYear(root.text());
	const rating = parseRating(root.find('.rating, .score, .rate').first().text() || badgeText);

	const item: MovieTitle = {
		id: slug,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover,
		year,
		rating,
		status: 'released'
	};

	return item;
}

function collectLatestCards($: cheerio.CheerioAPI): MovieTitle[] {
	const results: MovieTitle[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	const sectionKeywords =
		/latest\s*update|update\s*film|film\s*terbaru|terbaru|release|update\s*terbaru|latest\s*release/i;

	const sectionRoots: cheerio.Cheerio<Element>[] = [];
	$('h1, h2, h3, h4, .section-title, .heading, .widget-title, .title-section').each((_, el) => {
		if (sectionRoots.length) return;
		const t = $(el).text().replace(/\s+/g, ' ').trim();
		if (sectionKeywords.test(t) && t.length < 80) {
			sectionRoots.push($(el) as cheerio.Cheerio<Element>);
		}
	});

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
		'li.video-item'
	].join(', ');

	const sectionRoot = sectionRoots[0];
	if (sectionRoot) {
		const scope = sectionRoot.parent();
		const cards = scope.find(cardSelectors);
		if (cards.length) {
			cards.each((_, el) => {
				if (isTag(el)) push(el);
			});
		} else {
			let sib = sectionRoot.get(0)?.nextSibling as any;
			let guard = 0;
			while (sib && guard++ < 40 && results.length < PAGE_SIZE) {
				if (sib.type === 'tag') {
					const $sib = $(sib);
					const head = $sib.text().slice(0, 50);
					if (/popular|coming|genre|footer|sidebar|series/i.test(head) && head.length < 40) break;
					$sib.find(cardSelectors).addBack(cardSelectors).each((_, el) => {
						if (isTag(el)) push(el);
					});
				}
				sib = sib.nextSibling;
			}
		}
	}

	if (results.length === 0) {
		$(cardSelectors).each((_, el) => {
			if (isTag(el)) push(el);
		});
	}

	if (results.length === 0) {
		$('a[href]').each((_, el) => {
			const $a = $(el);
			if ($a.find('img').length) push(el);
		});
	}

	return results.slice(0, PAGE_SIZE);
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
			[/^(judul\s*lain|also\s*known|nama\s*lain|synonym|alt|alternative)/, 'alt'],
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
			[/^(kualitas|quality)$/, 'quality']
		];

		for (const [re, mapped] of map) {
			if (re.test(key)) {
				meta[mapped] = v;
				return;
			}
		}
	};

	$(
		'.info-file li, .film-info li, .movie-info li, .content-detail li, .desc li, .meta li, .data-info li, table tr, .spe span, .info span'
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
		$('a[href*="/genre/"], a[href*="genre="]').each((_, el) => {
			const g = $(el).text().trim();
			if (g && g.length < 30 && !genres.includes(g)) genres.push(g);
		});
		if (genres.length) meta.genre = genres.join(', ');
	}

	return meta;
}

function extractEmbeds($: cheerio.CheerioAPI): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const pushEmbed = (url: string, label?: string) => {
		const src = absUrl(String(url || '').trim());
		if (!isValidEmbed(src) || seen.has(src)) return;
		seen.add(src);
		const serverName = guessServerName(src, label);
		if (/^poster$/i.test(serverName)) return;
		streams.push({
			serverId: String(streams.length + 1),
			serverName,
			type: 'sub',
			url: src,
			embedUrl: src
		});
	};

	$('#player-select option[value], select.player-select option[value], select[name*="player"] option[value]').each(
		(_, el) => {
			const $opt = $(el);
			const val = ($opt.attr('value') || '').trim();
			if (!val || val === '#' || val === '0') return;
			const label =
				$opt.attr('data-server') ||
				$opt.attr('data-name') ||
				$opt.text().trim() ||
				'';
			pushEmbed(val, label);
		}
	);

	$(
		'#player iframe, #pembed iframe, .player iframe, .video-content iframe, .watch-iframe iframe, .embed-responsive iframe, #player-embed iframe'
	).each((_, el) => {
		const $el = $(el);
		const src = $el.attr('src') || $el.attr('data-src') || $el.attr('data-lazy-src') || '';
		if (src) pushEmbed(src);
	});

	$('.server-item, .mirror, .player-opt, ul.server li a, .list-server a, [data-iframe], [data-embed]').each(
		(_, el) => {
			const $el = $(el);
			const src =
				$el.attr('data-url') ||
				$el.attr('data-iframe') ||
				$el.attr('data-embed') ||
				$el.attr('data-src') ||
				'';
			const label = $el.text().trim() || $el.attr('title') || '';
			if (src && /^https?:\/\//i.test(src)) {
				pushEmbed(src, label);
			} else if (src && src.startsWith('//')) {
				pushEmbed(`https:${src}`, label);
			}
		}
	);

	return streams;
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();

	const selectors = [
		'#download',
		'.download',
		'.download-movie',
		'.download-eps',
		'.list-download',
		'.box-download',
		'.download-content',
		'.dl-box',
		'.downloady',
		'#download-movie',
		'.entry-content .download'
	];

	const scope = $(selectors.join(', '));
	const roots = scope.length ? scope : $.root();

	roots.find('a[href]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || href.startsWith('#')) return;
		const label = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
		if (!isDownloadHost(href, label) && !/\.(mp4|mkv|avi|zip|rar)(\?|$)/i.test(href)) {
			return;
		}
		const url = absUrl(href);
		if (seen.has(url) || isImageUrl(url)) return;
		seen.add(url);

		const quality = label.match(/\b(2160p|1080p|720p|480p|360p)\b/i)?.[1];
		downloads.push({
			serverId: `dl-${downloads.length + 1}`,
			serverName: label.slice(0, 60) || 'Download',
			type: 'download' as MovieStream['type'],
			quality: quality || undefined,
			url
		});
	});

	return downloads;
}

// ── source ─────────────────────────────────────────────────────────────────

export class Lk21MovieSource implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	baseUrl = BASE;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	private listUrl(page: number): string {
		const p = Math.max(1, page | 0);
		return p <= 1 ? `${BASE}/` : `${BASE}/release/page/${p}`;
	}

	private searchUrl(query: string, page: number): string {
		const q = encodeURIComponent(query.trim());
		const p = Math.max(1, page | 0);
		if (p <= 1) return `${BASE}/search?s=${q}`;
		return `${BASE}/search?s=${q}&page=${p}`;
	}

	async latest(page = 1): Promise<MovieTitle[]> {
		const $ = await loadHtml(this.listUrl(page));
		return collectLatestCards($);
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const $ = await loadHtml(this.searchUrl(q, page));
		return collectLatestCards($);
	}

	async detail(id: string): Promise<MovieTitle> {
		const slug = cleanId(id);
		if (!slug) throw new Error('Empty movie id');

		const url = `${BASE}/${slug}/`;
		const $ = await loadHtml(url);

		if (isJunkDetailPage($)) {
			throw new Error(
				`LK21 detail for "${slug}" is a redirect/series page (Nontondrama) or 404 — not a movie.`
			);
		}

		const meta = extractMeta($);

		if (meta.type && /\b(series|tv|drama)\b/i.test(meta.type)) {
			throw new Error(
				`LK21 "${slug}" is typed as series/drama — skipped (movie-only source).`
			);
		}

		const title =
			meta.title ||
			$('h1.entry-title, h1.title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[property="og:title"]').attr('content')?.trim() ||
			slug;

		if (/dialihkan|nontondrama/i.test(title)) {
			throw new Error(`LK21 detail for "${slug}" resolved to redirect page.`);
		}

		const coverRaw =
			$('meta[property="og:image"]').attr('content') ||
			$('.poster img, .film-poster img, .thumb img').first().attr('data-src') ||
			$('.poster img, .film-poster img, .thumb img').first().attr('src') ||
			'';
		const cover = coverRaw ? absUrl(coverRaw) : undefined;

		const description =
			$('meta[name="description"]').attr('content')?.trim() ||
			$('.entry-content p, .desc p, .synopsis p, .sinopsis p')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			undefined;

		const genres = meta.genre
			? meta.genre
					.split(/[,/|]/)
					.map((g) => g.trim())
					.filter(Boolean)
			: undefined;

		const altTitles = meta.alt
			? meta.alt
					.split(/[,/|]/)
					.map((t) => t.trim())
					.filter(Boolean)
			: undefined;

		const year =
			parseYear(meta.released || '') ||
			parseYear(title) ||
			parseYear($('time').first().text());

		const duration = parseDurationMinutes(meta.duration || '');
		const rating = parseRating(meta.score || '');

		const embedStreams = extractEmbeds($);
		const downloadStreams = extractDownloads($);
		const streams = [...embedStreams, ...downloadStreams];

		const servers: MovieServer[] = streams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		const item: MovieTitle = {
			id: slug,
			sourceId: SOURCE_ID,
			kind: 'movie',
			title,
			altTitles,
			cover,
			description,
			genres,
			year,
			status: meta.status || 'released',
			duration,
			rating,
			servers: servers.length ? servers : undefined,
			streams: streams.length ? streams : undefined
		};

		if (meta.studio) (item as any).studio = meta.studio;
		if (meta.producers) (item as any).producers = meta.producers;
		if (meta.director) (item as any).director = meta.director;
		if (meta.cast) {
			(item as any).cast = meta.cast
				.split(/[,;]/)
				.map((s) => s.trim())
				.filter(Boolean);
		}
		if (meta.country) (item as any).country = meta.country;
		(item as any).url = url;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		return (await this.detail(id)).streams || [];
	}
}

export const lk21Source = new Lk21MovieSource();
export default lk21Source;
