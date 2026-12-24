/**
 * PusatMovie21 (pusatmovie21.cc)
 *
 * Latest  : /  + /page/{n}/
 *           (gabung section latest update/release + series)
 * Search  : /?s={q}  + /page/{n}/?s={q}
 * Detail  : /{slug}/  atau /series/{slug}/  atau /tv/{slug}/
 * Streams : MuviPro AJAX player (POST admin-ajax.php action=muvipro_player_content)
 *           tab=p1..p4 → iframe embed (AbyssPlayer dll) — sama pola RebahinTV
 *           + optional download links (terpisah, type download)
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
		s.match(/episode[-\s_]*(\d{1,3})\b/i) ||
		s.match(/\beps?\.?\s*[:#-]?\s*(\d{1,3})\b/i) ||
		s.match(/\bE(\d{1,3})\b/i) ||
		s.match(/\((\d{1,3})\s*(?:END)?\)/i) ||
		s.match(/\/eps?[-/]?(\d{1,3})\b/i);
	if (!m) return undefined;
	const n = parseInt(m[1], 10);
	if (n >= 1900 && n <= 2099) return undefined;
	if (n < 1 || n > 500) return undefined;
	return n;
}

function isDownloadHost(url: string, label = ''): boolean {
	const u = `${url} ${label}`.toLowerCase();
	return /mega\.nz|mediafire|gdrive|drive\.google|zippyshare|pixeldrain|gofile|krakenfiles|terabox|acefile|uptobox|uploaded|rapidgator|nitroflare|ddlto|download|\.mp4(\?|$)|filespayouts|byselapuix|buzzheavier|ouo\.|safelink|morencius\.com\/download|hgcloud\.to|luplaylu\.com|\/download\//i.test(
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
	if (isDownloadHost(url)) return false;
	if (
		/google|doubleclick|facebook|twitter|adservice|analytics|safelinkearn|ouo\./i.test(
			url
		)
	) {
		return false;
	}
	if (/\/d\/[a-z0-9]+/i.test(url) && !/\/e\//i.test(url)) return false;

	try {
		const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
		const baseHost = new URL(BASE).hostname.replace(/^www\./, '').toLowerCase();
		if (host === baseHost || /pusatmovie21|pusatfilm21/i.test(host)) {
			return false;
		}
	} catch {
		return false;
	}

	if (
		/abysscdn\.com|abyssplayer\.com|short\.ink|playhydrax\.com|hydrax\.net|iamcdn\.net|morencius\.com|acek-cdn\.com/i.test(
			url
		)
	) {
		return true;
	}

	if (/\/(e|v|embed|player|watch|f\/|video)\//i.test(url)) return true;
	return /player|embed|stream|video|hydrax|videonode|putarin|megaplay|filemoon|streamtape|dood|mixdrop|upstream|vidhide|luluvdo|earnvids|playerwish|ok\.ru|vidsrc|voe\.sx|streamwish|vidmoly|abyss|p2p|cast\.|morencius/i.test(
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
		if (/abysscdn|abyssplayer|short\.ink|iamcdn/i.test(host)) return 'Abyss';
		if (/hydrax|playhydrax/i.test(host)) return 'HYDRAX';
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

function extractIframeSrcFromAjax(html: string): string {
	if (!html) return '';
	const $ = cheerio.load(html);
	const iframe = $('iframe').first();
	const src = (iframe.attr('src') || iframe.attr('data-src') || '').trim();
	if (src) {
		const u = absUrl(src);
		if (isValidEmbed(u)) return u;
	}
	const m = html.match(/https?:\/\/[^\s"'<>]+/gi) || [];
	for (const cand of m) {
		const u = absUrl(cand.replace(/[\\]+$/g, ''));
		if (isValidEmbed(u)) return u;
	}
	return '';
}

function parseMuviproPlayer(
	$: cheerio.CheerioAPI
): { postId: string; streamTabs: Array<{ tab: string; name: string }> } {
	const postId =
		$('#muvipro_player_content_id').attr('data-id') ||
		$('.muvipro_player_content').attr('data-id') ||
		$('article[id^="post-"]').attr('id')?.replace(/^post-/, '') ||
		$('body').attr('class')?.match(/postid-(\d+)/)?.[1] ||
		'';

	const streamTabs: Array<{ tab: string; name: string }> = [];

	$('ul.muvipro-player-tabs a[href^="#p"], a[id^="player"][href^="#p"]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		const tab = href.replace(/^#/, '');
		if (!/^p\d+$/i.test(tab)) return;
		const name = $a.text().replace(/\s+/g, ' ').trim() || `Server ${tab.replace(/^p/i, '')}`;
		if (streamTabs.some((t) => t.tab === tab)) return;
		streamTabs.push({ tab, name });
	});

	if (streamTabs.length === 0) {
		$('.tab-content-ajax[id^="p"]').each((_, el) => {
			const tab = ($(el).attr('id') || '').trim();
			if (!/^p\d+$/i.test(tab)) return;
			streamTabs.push({ tab, name: `Server ${tab.replace(/^p/i, '')}` });
		});
	}

	if (streamTabs.length === 0 && postId) {
		streamTabs.push({ tab: 'p1', name: 'Server 1' });
	}

	return { postId, streamTabs };
}

async function loadMuviproStreams(
	postId: string,
	streamTabs: Array<{ tab: string; name: string }>
): Promise<MovieStream[]> {
	if (!postId) return [];
	const tabs = streamTabs.length ? streamTabs : [{ tab: 'p1', name: 'Server 1' }];
	const results = await Promise.all(
		tabs.map(async ({ tab, name }) => {
			try {
				const html = await fetchPlayerEmbed(postId, tab);
				const embedUrl = extractIframeSrcFromAjax(html);
				if (!embedUrl || !isValidEmbed(embedUrl)) return null;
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
	return results.filter((s): s is MovieStream => !!s);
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

	let episodeBadge: string | undefined;
	if (epNum != null) {
		episodeBadge = `Eps ${epNum}${/\bEND\b/i.test(badgeText) ? ' (END)' : ''}`;
	} else {
		const raw = badgeText.match(/\bEps?\.?\s*[:#-]?\s*(\d{1,3})\b/i);
		if (raw) {
			const n = parseInt(raw[1], 10);
			if (n >= 1 && n <= 500 && !(n >= 1900 && n <= 2099)) {
				episodeBadge = `Eps ${n}`;
			}
		}
	}

	const item: MovieTitle = {
		id,
		sourceId: SOURCE_ID,
		lang: 'id',
		kind: 'movie',
		contentType: isSeries ? 'series' : 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover,
		year,
		rating,
		status: 'released',
		totalEpisodes: epNum,
		episodeBadge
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

function toAbyssEmbed(raw: string): string | null {
	const s = String(raw || '').trim();
	if (!s) return null;
	if (/^https?:\/\//i.test(s) || s.startsWith('//')) {
		const u = absUrl(s);
		if (/abysscdn|abyssplayer|short\.ink|playhydrax|hydrax|iamcdn|player\.abyss/i.test(u)) {
			return u;
		}
		return null;
	}
	if (/^[A-Za-z0-9_\-]{6,}$/.test(s)) {
		return `https://abysscdn.com/?v=${s}`;
	}
	return null;
}

function extractIframes($: cheerio.CheerioAPI): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const push = (url: string, label = '') => {
		let u = absUrl(String(url || '').trim());
		const abyss = toAbyssEmbed(url);
		if (abyss) u = abyss;
		if (!u || seen.has(u)) return;
		if (isDownloadHost(u, label)) return;
		if (!isValidEmbed(u) && !abyss) return;
		seen.add(u);
		const name = guessServerName(u, label);
		if (/^poster$/i.test(name) || /download/i.test(name)) return;
		streams.push({
			serverId: `s${streams.length + 1}`,
			serverName: name || label || 'Server',
			type: 'sub',
			url: u,
			embedUrl: u
		});
	};

	$(
		'#player-select option[value], select.player option[value], select.player-select option[value], select[name*="player"] option[value]'
	).each((_, el) => {
		const $el = $(el);
		const val = ($el.attr('value') || '').trim();
		if (!val || val === '#' || val === '0') return;
		const label =
			$el.attr('data-server') ||
			$el.attr('data-name') ||
			$el.text().trim() ||
			'';
		push(val, label);
	});

	$(
		'a, button, div, li, span'
	).each((_, el) => {
		const $el = $(el);
		const text = $el.text().replace(/\s+/g, ' ').trim();
		const isServerBtn =
			/^server\s*\d+$/i.test(text) ||
			/^mirror\s*\d+$/i.test(text) ||
			$el.hasClass('server') ||
			$el.hasClass('server-item') ||
			$el.hasClass('mirror');
		if (!isServerBtn && !/server\s*\d/i.test(text)) {
		}

		const candidates = [
			$el.attr('data-url'),
			$el.attr('data-iframe'),
			$el.attr('data-embed'),
			$el.attr('data-src'),
			$el.attr('data-link'),
			$el.attr('data-player'),
			$el.attr('data-id'),
			$el.attr('data-vid'),
			$el.attr('data-video'),
			$el.attr('data-v'),
			$el.attr('href'),
			$el.attr('onclick')
		];

		for (const c of candidates) {
			if (!c) continue;
			const fromOnclick =
				c.match(/['"](https?:\/\/[^'"]+)['"]/) ||
				c.match(/['"]([A-Za-z0-9_\-]{6,})['"]/) ||
				c.match(/[?&]v=([A-Za-z0-9_\-]+)/);
			const raw = fromOnclick ? fromOnclick[1] : c;
			if (
				/^https?:/i.test(raw) ||
				raw.startsWith('//') ||
				/abyss|short\.ink|hydrax|iamcdn/i.test(raw) ||
				(isServerBtn && /^[A-Za-z0-9_\-]{6,}$/.test(raw))
			) {
				push(raw, text || undefined);
			}
		}
	});

	$('[data-iframe], [data-embed], [data-url], [data-player], [data-vid]').each((_, el) => {
		const $el = $(el);
		const src =
			($el.attr('data-iframe') ||
				$el.attr('data-embed') ||
				$el.attr('data-url') ||
				$el.attr('data-player') ||
				$el.attr('data-vid') ||
				'').trim();
		const label = $el.text().replace(/\s+/g, ' ').trim() || $el.attr('title') || '';
		if (src) push(src, label);
	});

	$(
		'#player iframe, #pembed iframe, .player iframe, .video-content iframe, .watch-iframe iframe, .embed-responsive iframe, #player-embed iframe, .video-player iframe, iframe[src*="abyss"], iframe[src*="hydrax"], iframe[src*="short.ink"]'
	).each((_, el) => {
		const $el = $(el);
		const src = ($el.attr('src') || $el.attr('data-src') || $el.attr('data-lazy-src') || '').trim();
		if (src) push(src);
	});

	$('script:not([src])').each((_, el) => {
		const code = $(el).html() || '';
		if (!code || code.length < 20) return;
		const patterns = [
			/https?:\/\/(?:www\.)?abysscdn\.com\/\?v=([A-Za-z0-9_\-]+)/gi,
			/https?:\/\/(?:player\.)?abyssplayer\.com\/([A-Za-z0-9_\-]+)/gi,
			/https?:\/\/short\.ink\/([A-Za-z0-9_\-@.]+)/gi,
			/https?:\/\/(?:www\.)?playhydrax\.com\/[^\s'"]+/gi,
			/["'](https?:\/\/[^"']*(?:abyss|hydrax|short\.ink|iamcdn)[^"']*)["']/gi,
			/\bv\s*[:=]\s*["']([A-Za-z0-9_\-]{6,})["']/gi
		];
		for (const re of patterns) {
			let m: RegExpExecArray | null;
			re.lastIndex = 0;
			while ((m = re.exec(code)) !== null) {
				const full = m[0].startsWith('http') ? m[0] : m[1];
				const id = m[1];
				if (full && /^https?:/i.test(full)) push(full, 'Abyss');
				else if (id) push(id, 'Abyss');
			}
		}
	});

	return streams;
}

function qualityNear($a: cheerio.Cheerio<any>): string {
	const rowText = $a
		.closest('li, tr, div, p')
		.text()
		.replace(/\s+/g, ' ')
		.trim();
	const m =
		rowText.match(/\b(360p|480p|720p|1080p|1440p|2160p|4k|mp4hd|fullhd|hd)\b/i) ||
		rowText.match(/\b(mkv|mp4|x265|x264)\b/i);
	return m ? m[1].toUpperCase() : '';
}

function formatNear($a: cheerio.Cheerio<any>): string {
	const candidates = [
		$a.closest('ul, table, ol').prevAll('h2, h3, h4, p, div, b, strong').first().text(),
		$a.closest('ul, table, ol').parent().children('h2, h3, h4, b, strong, p').first().text(),
		$a.closest('li, tr').parent().prev().text(),
		$a
			.closest('.download-eps, .download, .dl-box, .list-download, .box-download, #download')
			.find('h2, h3, h4')
			.first()
			.text()
	];
	for (const raw of candidates) {
		const t = String(raw || '')
			.replace(/\s+/g, ' ')
			.trim();
		const m = t.match(/\b(MKV|MP4|x265|x264|HEVC)\b/i);
		if (m) return m[1].toUpperCase();
	}
	return '';
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();

	const sectionSelectors = [
		'#download',
		'.gmr-download-wrap',
		'.gmr-download-list',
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

	const scope = $(sectionSelectors.join(', '));
	const hasDedicated = scope.length > 0;
	const roots = hasDedicated ? scope : $.root();

	const hosterRe =
		/gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzheavier|terabox|drive\.google|gdrive|morencius|hgcloud|luplaylu|uploadhaven|1fichier|uptobox|zippyshare|filemoon|streamtape/i;

	const baseHost = (() => {
		try {
			return new URL(BASE).hostname.replace(/^www\./, '').toLowerCase();
		} catch {
			return 'pusatmovie21.cc';
		}
	})();

	roots.find('a[href]').each((_, el) => {
		const $a = $(el);
		const href = ($a.attr('href') || '').trim();
		if (!href || href === '#' || href.startsWith('#') || /^javascript:/i.test(href)) return;
		if (isImageUrl(href)) return;

		const url = absUrl(href);
		if (seen.has(url)) return;

		try {
			const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
			if (host === baseHost || /pusatmovie21|pusatfilm21/i.test(host)) return;
		} catch {
			return;
		}

		const hostText = $a
			.text()
			.replace(/\s+/g, ' ')
			.trim()
			.replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, '');
		const titleAttr = ($a.attr('title') || '').trim();

		const isHoster =
			isDownloadHost(href, hostText) ||
			hosterRe.test(href) ||
			hosterRe.test(hostText) ||
			hosterRe.test(titleAttr);
		const isDirectVideo = /\.(mp4|mkv|webm|avi|zip|rar)(\?|$)/i.test(href);
		const looksLikeDlLabel = /download|unduh|ddl|mirror/i.test(hostText + ' ' + titleAttr);
		if (!hasDedicated) {
			if (!isHoster && !isDirectVideo && !looksLikeDlLabel) return;
		}

		if (/ouo\.|linkvertise|shrink\.|bit\.ly|adf\.ly|s\.id\//i.test(href) && !looksLikeDlLabel) {
			return;
		}

		seen.add(url);

		const quality = qualityNear($a);
		const fmt = formatNear($a);

		let hostLabel = hostText || titleAttr;
		hostLabel = hostLabel
			.replace(/\s+/g, ' ')
			.replace(/\s+The\s+.+$/i, '')
			.trim();
		if (!hostLabel || hostLabel.length < 2) {
			try {
				hostLabel = new URL(url).hostname.replace(/^www\./, '');
			} catch {
				hostLabel = 'Download';
			}
		}

		const parts = [fmt, quality, hostLabel].filter(Boolean);
		const label = parts.length ? parts.join(' · ') : hostLabel;

		downloads.push({
			serverId: `dl-${downloads.length + 1}`,
			serverName: label.slice(0, 80) || 'Download',
			type: 'download' as MovieStream['type'],
			quality: quality || undefined,
			url
		});
	});

	return downloads;
}

function extractEpisodes($: cheerio.CheerioAPI, _seriesId: string): MovieEpisode[] {
	const episodes: MovieEpisode[] = [];
	const seen = new Set<string>();

	const pushEp = (href: string, text: string) => {
		if (!href) return;
		const id = cleanPath(href);
		if (!id || id === '/' || seen.has(id)) return;
		const looksLikeEp =
			/\/eps?\//i.test(id) ||
			/episode/i.test(id) ||
			/episode/i.test(text) ||
			/\beps?\s*\d+/i.test(text);
		if (!looksLikeEp && isBlockedPath(id)) return;
		if (isBlockedPath(id) && !/\/(eps|episode|tv|series)\//i.test(id)) return;
		seen.add(id);

		const num = parseEpisodeNumber(text, id);
		episodes.push({
			id,
			title: text || (num != null ? `Episode ${num}` : id),
			number: num
		});
	};

	$(
		'.episode-list a, .episodelist a, .ep-list a, .list-eps a, .gmr-listseries a, .episodes a, a[href*="episode"], a[href*="/eps/"]'
	).each((_, el) => {
		const $a = $(el);
		pushEp($a.attr('href') || '', $a.text().replace(/\s+/g, ' ').trim());
	});

	if (episodes.length === 0) {
		$('a[href]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const text = $a.text().replace(/\s+/g, ' ').trim();
			if (!/episode|\/eps\//i.test(href + ' ' + text)) return;
			pushEp(href, text);
		});
	}

	episodes.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
	return episodes;
}

export class PusatMovie21Source implements IMovieSource {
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

		const episodes = extractEpisodes($, path);
		const isSeries =
			contentType === 'series' ||
			episodes.length > 1 ||
			/\b(series|tv\s*show|serial)\b/i.test(meta.type || '');

		const downloads = extractDownloads($);

		const { postId, streamTabs } = parseMuviproPlayer($);
		let streams: MovieStream[] = [];
		if (postId && !(isSeries && episodes.length > 0)) {
			streams = await loadMuviproStreams(postId, streamTabs);
		}

		if (streams.length === 0 && !(isSeries && episodes.length > 0)) {
			streams = extractIframes($).filter(
				(s) => (s.type as string) !== 'download' && !!s.embedUrl
			);
		}

		const servers: MovieServer[] = (streams.length ? streams : streamTabs).map((s) => ({
			id: 'serverId' in s ? s.serverId : s.tab,
			name: 'serverName' in s ? s.serverName : s.name,
			supportsDub: false
		}));

		const metaEps = meta.episodes
			? parseInt(meta.episodes.replace(/[^\d]/g, ''), 10)
			: NaN;
		const totalEpisodes =
			episodes.length ||
			(Number.isFinite(metaEps) && metaEps > 0 && metaEps < 500 ? metaEps : undefined);

		const episodeBadge =
			totalEpisodes != null
				? `Eps ${totalEpisodes}${/\bEND\b/i.test(meta.status || '') ? ' (END)' : ''}`
				: undefined;

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title,
			altTitles,
			cover,
			description,
			genres,
			year,
			status: meta.status || (isSeries ? 'ongoing' : 'released'),
			duration,
			rating,
			totalEpisodes,
			episodeBadge,
			episodes: episodes.length ? episodes : undefined,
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

	async streams(id: string): Promise<MovieStream[]> {
		const path = cleanPath(id);
		const html = await fetchHtml(path);
		const $ = cheerio.load(html);

		if (isJunkDetailPage($)) return [];

		let embeds: MovieStream[] = [];
		const { postId, streamTabs } = parseMuviproPlayer($);
		if (postId) {
			embeds = await loadMuviproStreams(postId, streamTabs);
		}
		if (embeds.length === 0) {
			embeds = extractIframes($).filter(
				(s) => (s.type as string) !== 'download' && !!s.embedUrl && isValidEmbed(s.embedUrl)
			);
		}

		const downloads = extractDownloads($);

		return [...embeds, ...downloads];
	}
}

export const pusatMovie21Source = new PusatMovie21Source();
export default pusatMovie21Source;
