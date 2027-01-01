/**
 * ZonaFilm (web.zonafilm.team) — Movie & Series
 *
 * Latest  : /  and /page/{n}/  + /tv/ and /tv/page/{n}/ (merged)
 * Search  : /?s={q}  (post_type post + tv)
 * Detail  : /{slug}/  or /tv/{slug}/
 * Episode : /eps/{slug}-episode-{n}/
 * Streams : MuviPro AJAX tabs → iframe embeds (Abyss, etc.)
 * Downloads: #download / .gmr-download-list (safelinkearn base64 decoded)
 *
 * Homepage target: ~24 titles from mixed sections + Series Terbaru / Arsip TV.
 * Episode badge from .gmr-quality-item / Eps meta / TV Show badge.
 * Cloudflare may appear → use fetchWithCf.
 *
 * Domain: zonafilm.shop / zonafilm.in redirect to web.zonafilm.team — update BASE if host changes.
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

const BASE = 'https://web.zonafilm.team';
const SOURCE_ID = 'zonafilm';
const SOURCE_NAME = 'ZonaFilm';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BLOCKED_SLUGS = new Set([
	'page',
	'search',
	'genre',
	'category',
	'country',
	'year',
	'quality',
	'tv',
	'series',
	'eps',
	'episode',
	'director',
	'tag',
	'author',
	'wp-admin',
	'wp-content',
	'wp-json',
	'feed',
	'comments',
	'login',
	'register',
	'contact',
	'about',
	'dmca',
	'dcma',
	'zonafilm21',
	'zonafilm',
	'order-by-title',
	'best-rating',
	'advertisment-zonafilm-xyz',
	'tutorial-cara-download-movie-di-zonafilm'
]);

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function cleanId(id: string): string {
	let s = String(id || '').trim();
	if (!s) return '';
	if (s.startsWith('http')) {
		try {
			s = new URL(s).pathname;
		} catch {
			/* ignore */
		}
	}
	s = s.replace(/^\/+|\/+$/g, '');
	const parts = s.split('/').filter(Boolean);
	if (parts[0] === 'tv' && parts[1]) return `tv/${parts[1]}`;
	if (parts[0] === 'eps' && parts[1]) return `eps/${parts[1]}`;
	return parts[parts.length - 1] || '';
}

function slugFromHref(href: string): string {
	try {
		const u = new URL(absUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		if (!parts.length) return '';
		if (parts[0] === 'tv' && parts[1]) {
			const slug = parts[1].replace(/\.html?$/i, '');
			if (BLOCKED_SLUGS.has(slug.toLowerCase())) return '';
			return `tv/${slug}`;
		}
		if (parts[0] === 'eps' && parts[1]) {
			return `eps/${parts[1].replace(/\.html?$/i, '')}`;
		}
		if (parts.length > 1 && BLOCKED_SLUGS.has(parts[0].toLowerCase())) return '';
		const last = parts[parts.length - 1].replace(/\.html?$/i, '');
		if (BLOCKED_SLUGS.has(last.toLowerCase())) return '';
		return last;
	} catch {
		return '';
	}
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
	const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return n > 0 && n <= 10 ? n : undefined;
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/(\d+)\s*h(?:ours?)?\s*(\d+)?\s*m/i);
	if (hm) return parseInt(hm[1], 10) * 60 + (hm[2] ? parseInt(hm[2], 10) : 0);
	const m = t.match(/(\d+)\s*(?:min|menit|m)\b/i);
	if (m) return parseInt(m[1], 10);
	const bare = t.match(/^(\d+)$/);
	if (bare) {
		const n = parseInt(bare[1], 10);
		if (n > 5 && n < 500) return n;
	}
	return undefined;
}

function isJunkDetailPage($: cheerio.CheerioAPI): boolean {
	const title = $('title').text().toLowerCase();
	const h1 = $('h1').first().text().toLowerCase();
	if (title.includes('tidak ditemukan') || title.includes('not found') || title.includes('404')) {
		return true;
	}
	if (/page not found|halaman tidak/i.test(title + ' ' + h1)) return true;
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
	const link =
		root.is('a') && root.attr('href')
			? root
			: root.find('a[href*="zonafilm"], a[href]').first();
	const href = link.attr('href') || '';
	if (!href) return null;
	if (/\/(category|genre|country|year|director|tag|page)\//i.test(href)) return null;

	const slug = slugFromHref(href);
	if (!slug || BLOCKED_SLUGS.has(slug.toLowerCase())) return null;

	const title =
		root.find('h2, h3, .entry-title, .title').first().text().trim() ||
		link.attr('title')?.replace(/^Permalink ke:\s*/i, '').trim() ||
		link.find('img').attr('alt')?.trim() ||
		'';
	if (!title || title.length < 2) return null;

	const img = root.find('img').first();
	const coverRaw = imgSrc(img);
	const cover = coverRaw ? absUrl(coverRaw) : undefined;

	const rating = parseRating(
		root.find('.gmr-rating-item, .rating, .score').first().text() || ''
	);
	const durationText = root.find('.gmr-duration-item, .duration').first().text();
	const duration = parseDurationMinutes(durationText);
	const qualityBadge = root
		.find('.gmr-quality-item, .quality, .mli-quality')
		.first()
		.text()
		.replace(/\s+/g, ' ')
		.trim();

	const badgeText = root
		.find('.gmr-posttype, .post-type, .item-type, .badge, span')
		.map((_, node) => $(node).text().replace(/\s+/g, ' ').trim())
		.get()
		.join(' ');

	const year = parseYear(title) || parseYear(root.text());

	const epsBadge =
		root.find('.gmr-numb, .episode, .eps').first().text().trim() ||
		root.text().match(/Eps?\s*[:.]?\s*(\d+)/i)?.[0] ||
		'';

	const combined = `${title} ${badgeText} ${qualityBadge}`;
	const isSeries =
		slug.startsWith('tv/') ||
		/\/tv\//i.test(href) ||
		/\b(tv\s*show|series|season)\b/i.test(combined) ||
		/\bEps?\s*[:.]?\s*\d+/i.test(epsBadge) ||
		/\bEps?\s*[:.]?\s*\d+/i.test(root.text());

	const item: MovieTitle = {
		id: slug,
		sourceId: SOURCE_ID,
		lang: 'id',
		kind: 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover,
		year,
		rating,
		duration: isSeries ? undefined : duration,
		status: isSeries ? 'ongoing' : 'released'
	};

	if (qualityBadge && !/tv\s*show/i.test(qualityBadge)) {
		(item as any).quality = qualityBadge;
	}
	if (isSeries) {
		item.contentType = 'series';
		if (epsBadge) {
			item.episodeBadge = String(epsBadge).replace(/\s+/g, ' ').trim();
		}
	} else if (epsBadge) {
		item.episodeBadge = String(epsBadge).replace(/\s+/g, ' ').trim();
	}

	return item;
}

function collectCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const results: MovieTitle[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	const sectionKeywords =
		/upload.?an\s*movie|movie\s*&\s*series\s*terakhir|terakhir|latest\s*update|film\s*terbaru|update\s*terbaru|latest\s*release|series\s*terbaru|tv\s*show|arsip:\s*tv/i;

	let sectionRoot: cheerio.Cheerio<Element> | null = null;
	$('h1, h2, h3, h4, .section-title, .widget-title').each((_, el) => {
		if (sectionRoot) return;
		const t = $(el).text().replace(/\s+/g, ' ').trim();
		if (sectionKeywords.test(t) && t.length < 100) {
			sectionRoot = $(el) as cheerio.Cheerio<Element>;
		}
	});

	const cardSelectors = [
		'article.item-infinite',
		'article.item',
		'article.has-post-thumbnail',
		'article',
		'.item',
		'.gmr-box-content'
	].join(', ');

	if (sectionRoot) {
		const scope = (sectionRoot as cheerio.Cheerio<Element>).parent();
		const cards = scope.find(cardSelectors);
		if (cards.length) {
			cards.each((_, el) => {
				if (isTag(el) && results.length < limit) push(el);
			});
		} else {
			let sib = (sectionRoot as cheerio.Cheerio<Element>).get(0)?.nextSibling as any;
			let guard = 0;
			while (sib && guard++ < 50 && results.length < limit) {
				if (sib.type === 'tag') {
					const $sib = $(sib);
					$sib.find(cardSelectors).addBack(cardSelectors).each((_, el) => {
						if (isTag(el) && results.length < limit) push(el);
					});
				}
				sib = sib.nextSibling;
			}
		}
	}

	if (results.length < limit) {
		$(cardSelectors).each((_, el) => {
			if (isTag(el) && results.length < limit) push(el);
		});
	}

	if (results.length === 0) {
		$('a[href]').each((_, el) => {
			const $a = $(el);
			if ($a.find('img').length && results.length < limit) push(el);
		});
	}

	return results.slice(0, limit);
}

function extractMeta($: cheerio.CheerioAPI): Record<string, string> {
	const meta: Record<string, string> = {};

	const set = (rawKey: string, value: string) => {
		const key = rawKey
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!key || !value) return;
		const v = value.replace(/\s+/g, ' ').trim();
		if (!v || v.length > 400) return;

		const map: Array<[RegExp, string]> = [
			[/^(judul|title|nama)$/i, 'title'],
			[/^(judul\s*lain|also\s*known|aka|alt|alternative)/i, 'alt'],
			[/^(genre|kategori)$/i, 'genre'],
			[/^(tahun|year)$/i, 'year'],
			[/^(rilis|release|released|tanggal\s*rilis)$/i, 'released'],
			[/^(durasi|duration|runtime)$/i, 'duration'],
			[/^(kualitas|quality)$/i, 'quality'],
			[/^(negara|country)$/i, 'country'],
			[/^(bahasa|language)$/i, 'language'],
			[/^(rating|skor|score)$/i, 'score'],
			[/^(direksi|director|sutradara)$/i, 'director'],
			[/^(pemain|cast|bintang|stars)$/i, 'cast'],
			[/^(studio|production\s*studio)$/i, 'studio'],
			[/^(produser|producer|producers)$/i, 'producers'],
			[/^(jaringan|network)$/i, 'network'],
			[/^(jumlah\s*episode|total\s*episode|episodes?)$/i, 'episodes'],
			[/^(tagline)$/i, 'tagline'],
			[/^(status)$/i, 'status'],
			[/^(tipe|type)$/i, 'type']
		];

		let mapped = key;
		for (const [re, k] of map) {
			if (re.test(key)) {
				mapped = k;
				break;
			}
		}
		if (!meta[mapped] || meta[mapped].length < v.length) meta[mapped] = v;
	};

	$('.gmr-moviedata, .content-moviedata .gmr-moviedata').each((_, el) => {
		const $el = $(el);
		const text = $el.text().replace(/\s+/g, ' ').trim();
		const m = text.match(/^([^:]{1,40}):\s*(.+)$/);
		if (m) set(m[1], m[2]);
	});

	$('.gmr-movie-data span, .moviedata span, .info-content span').each((_, el) => {
		const t = $(el).text().replace(/\s+/g, ' ').trim();
		const m = t.match(/^([^:]{1,40}):\s*(.+)$/);
		if (m) set(m[1], m[2]);
	});

	const ratingBlock = $('.gmr-meta-rating, .gmr-movie-data-top').text();
	const score =
		ratingBlock.match(/rata-rata\s*([\d.]+)/i)?.[1] ||
		ratingBlock.match(/([\d.]+)\s*dari\s*10/i)?.[1];
	if (score) set('score', score);

	return meta;
}

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (
		/googlesyndication|doubleclick|facebook|twitter|analytics|zonafilm\.(shop|in|team)/i.test(
			url
		)
	) {
		return false;
	}
	if (/\/d\/[a-z0-9]+/i.test(url) && !/\/e\//i.test(url)) return false;
	if (/safelinkearn|ouo\.|linkvertise|gofile|filedon|acefile|pixeldrain/i.test(url)) return false;
	if (/player\.abyssplayer|abysscdn|abyssplayer|morencius|iamcdn/i.test(url)) return true;
	if (/\/(e|v|embed|player|watch)\//i.test(url)) return true;
	return /player|embed|stream|video|bysel|dood|mixdrop|filemoon|mp4upload|streamtape|vidsrc|ok\.ru|vidhide|luluvdo|vidmoly|streamwish|voe\.sx|hydra/i.test(
		url
	);
}

async function fetchPlayerTab(postId: string, tab: string, referer: string): Promise<string> {
	const body = new URLSearchParams({
		action: 'muvipro_player_content',
		tab,
		post_id: postId
	}).toString();

	const res = await fetchWithCf(`${BASE}/wp-admin/admin-ajax.php`, {
		method: 'POST',
		headers: {
			'User-Agent': UA,
			Accept: 'text/html, */*; q=0.01',
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			'X-Requested-With': 'XMLHttpRequest',
			Origin: BASE,
			Referer: referer
		},
		body
	});
	return typeof res === 'string' ? res : await (res as Response).text?.() ?? String(res);
}

async function extractEmbeds($: cheerio.CheerioAPI, referer: string): Promise<MovieStream[]> {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const push = (url: string, name: string, serverId: string) => {
		const u = absUrl(url);
		if (!isValidEmbed(u) || seen.has(u)) return;
		seen.add(u);
		streams.push({
			serverId,
			serverName: name.slice(0, 60) || 'Server',
			type: 'sub',
			url: u,
			embedUrl: u
		});
	};

	const playerRoot = $('#muvipro_player_content_id, .muvipro_player_content');
	const postId =
		playerRoot.attr('data-id') ||
		$('body')
			.attr('class')
			?.match(/postid-(\d+)/)?.[1] ||
		'';

	// Static iframes already in HTML
	playerRoot.find('iframe[src], iframe[data-src], iframe[data-lazy-src]').each((_, el) => {
		const $el = $(el);
		const src = $el.attr('src') || $el.attr('data-src') || $el.attr('data-lazy-src') || '';
		if (!src || src.startsWith('about:')) return;
		const name =
			$el.attr('title') ||
			$el.attr('name') ||
			$el.parent().find('.server-name, .name').text().trim() ||
			'Embed';
		push(src, name || 'Embed', `embed-${streams.length + 1}`);
	});

	playerRoot.find('[data-src], [data-url], [data-embed], [data-iframe]').each((_, el) => {
		const $el = $(el);
		if ($el.is('iframe') || $el.is('img')) return;
		const src =
			$el.attr('data-embed') ||
			$el.attr('data-iframe') ||
			$el.attr('data-url') ||
			$el.attr('data-src') ||
			'';
		if (src && isValidEmbed(src)) {
			push(src, 'Player', `embed-${streams.length + 1}`);
		}
	});

	if (!postId) return streams;

	const tabs: Array<{ id: string; label: string }> = [];
	$('#gmr-tab a[href^="#"], ul.muvipro-player-tabs a[href^="#"]').each((_, el) => {
		const $tab = $(el);
		const id = ($tab.attr('href') || '').replace(/^#/, '');
		if (!id || id === 'download' || !/^p\d+$/i.test(id)) return;
		tabs.push({
			id,
			label: $tab.text().replace(/\s+/g, ' ').trim() || `Server ${tabs.length + 1}`
		});
	});
	if (!tabs.length) {
		tabs.push({ id: 'p1', label: 'Server 1' });
	}

	const tabStreams = await Promise.all(
		tabs.map(async ({ id, label }) => {
			try {
				const html = await fetchPlayerTab(postId, id, referer);
				const player = cheerio.load(html);
				const found: MovieStream[] = [];
				player('iframe[src], iframe[data-src], iframe[data-lazy-src]').each((_, el) => {
					const $frame = player(el);
					const src =
						$frame.attr('src') ||
						$frame.attr('data-src') ||
						$frame.attr('data-lazy-src') ||
						'';
					if (!src || src.startsWith('about:')) return;
					const url = absUrl(src);
					if (!isValidEmbed(url) || seen.has(url)) return;
					seen.add(url);
					found.push({
						serverId: id,
						serverName: label,
						type: 'sub',
						url,
						embedUrl: url
					});
				});
				return found;
			} catch (error) {
				console.warn(`[ZonaFilm] failed to load ${label} player for ${referer}:`, error);
				return [] as MovieStream[];
			}
		})
	);

	return [...streams, ...tabStreams.flat()];
}

function isDownloadHost(url: string, text = ''): boolean {
	const u = `${url} ${text}`.toLowerCase();
	return /gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|zippyshare|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzheavier|byselapuix|safelinkearn|drive\.google|uptobox|filespayouts|filemoon|dood|buzz|fpgo|send\.now|telegra\.ph/i.test(
		u
	);
}

function decodeSafelink(href: string): string {
	try {
		const full = href.startsWith('//') ? `https:${href}` : href;
		const u = new URL(full);
		const b64 = u.searchParams.get('url');
		if (b64) {
			const decoded =
				typeof atob === 'function'
					? atob(b64)
					: typeof Buffer !== 'undefined'
						? Buffer.from(b64, 'base64').toString('utf8')
						: '';
			if (decoded && /^https?:\/\//i.test(decoded)) return decoded;
		}
	} catch {
		/* ignore */
	}
	return href;
}

function qualityNear($: cheerio.CheerioAPI, $a: cheerio.Cheerio<any>): string {
	const rowText = $a.closest('li, tr, div, p').text().replace(/\s+/g, ' ').trim();
	const m =
		rowText.match(/\b(360p|480p|720p|1080p|1440p|2160p|4k|mp4hd|fullhd|hd)\b/i) ||
		rowText.match(/\b(mkv|mp4|x265|x264)\b/i);
	return m ? m[1].toUpperCase() : '';
}

function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
	const downloads: MovieStream[] = [];
	const seen = new Set<string>();

	const hosterRe =
		/gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|racaty|hxfile|byselapuix|safelinkearn|drive\.google|uptobox|buzzheavier|filespayouts|filemoon|doodstream|\bdood\b|fpgo|send\.now/i;

	$(
		'#download a[href], .gmr-download-list a[href], .gmr-download-wrap a[href], .list-inline.gmr-download-list a[href]'
	).each((_, el) => {
		const $a = $(el);
		let href = ($a.attr('href') || '').trim();
		if (!href || href === '#' || /^javascript:/i.test(href)) return;

		if (/safelinkearn/i.test(href)) {
			href = decodeSafelink(href);
		}
		const abs = absUrl(href);
		if (!abs || seen.has(abs)) return;

		const hostText = $a.text().replace(/\s+/g, ' ').trim();
		const isHoster =
			isDownloadHost(abs, hostText) || hosterRe.test(abs) || hosterRe.test(hostText);

		if (!isHoster) return;
		if (/ouo\.|linkvertise|shrink|bit\.ly/i.test(abs) && !hosterRe.test(hostText)) return;

		seen.add(abs);

		const quality = qualityNear($, $a);
		const hostLabel =
			hostText.replace(/\s*\|\s*/g, ' · ').trim() ||
			(abs.match(
				/(gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega|byselapuix|fpgo)/i
			)?.[1] ??
				'Download');

		const parts = [hostLabel, quality].filter(Boolean);
		const label =
			parts.length && quality && hostText.toLowerCase().includes(quality.toLowerCase())
				? hostLabel
				: parts.length
					? parts.join(' · ')
					: hostLabel;

		downloads.push({
			serverId: `dl-${downloads.length + 1}`,
			serverName: label.slice(0, 60),
			type: 'download' as MovieStream['type'],
			quality: quality || undefined,
			url: abs
		});
	});

	return downloads;
}

function episodeSortKey(title: string, id: string): number {
	const fromTitle = title.match(/S(?:eason)?\s*(\d+)\s*Eps?\s*(\d+(?:\.\d+)?)/i);
	if (fromTitle) {
		return parseInt(fromTitle[1], 10) * 1000 + parseFloat(fromTitle[2]);
	}
	const fromPath = id.match(/season[_-]?(\d+).*?episode[_-]?(\d+(?:\.\d+)?)/i);
	if (fromPath) {
		return parseInt(fromPath[1], 10) * 1000 + parseFloat(fromPath[2]);
	}
	const bareEp =
		id.match(/episode[_-]?(\d+(?:\.\d+)?)/i) || title.match(/Eps?\s*(\d+(?:\.\d+)?)/i);
	if (bareEp) return parseFloat(bareEp[1]);
	return 0;
}

function formatEpisodeTitle(title: string, id: string, index: number): string {
	const t = title.replace(/\s+/g, ' ').trim();
	if (t && !/^episode\s*\d+$/i.test(t)) return t;
	const fromPath = id.match(/season[_-]?(\d+).*?episode[_-]?(\d+)/i);
	if (fromPath) return `S${fromPath[1]} Eps${fromPath[2]}`;
	const bare = id.match(/episode[_-]?(\d+)/i);
	if (bare) return `Eps${bare[1]}`;
	return `Episode ${index}`;
}

function extractEpisodeLinks(
	$: cheerio.CheerioAPI
): Array<{ id: string; title: string; number?: number }> {
	const raw: Array<{ id: string; title: string; sort: number }> = [];
	const seen = new Set<string>();

	$('a[href*="/eps/"]').each((_, el) => {
		const $a = $(el);
		const href = $a.attr('href') || '';
		const id = slugFromHref(href);
		if (!id.startsWith('eps/') || seen.has(id)) return;
		if (/tutorial|download|contact|dmca/i.test(id)) return;
		seen.add(id);
		const title = $a.text().replace(/\s+/g, ' ').trim() || id.replace(/^eps\//, '');
		raw.push({
			id,
			title,
			sort: episodeSortKey(title, id)
		});
	});

	raw.sort((a, b) => a.sort - b.sort);

	return raw.map((ep, i) => ({
		id: ep.id,
		title: formatEpisodeTitle(ep.title, ep.id, i + 1),
		number: i + 1
	}));
}

export class ZonaFilmMovieSource implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	baseUrl = BASE;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;

	private listUrl(page: number, kind: 'all' | 'series' = 'all'): string {
		const p = Math.max(1, page | 0);
		if (kind === 'series') {
			return p <= 1 ? `${BASE}/tv/` : `${BASE}/tv/page/${p}/`;
		}
		return p <= 1 ? `${BASE}/` : `${BASE}/page/${p}/`;
	}

	private searchUrl(query: string, page: number): string {
		const q = encodeURIComponent(query.trim());
		const p = Math.max(1, page | 0);
		const base = `${BASE}/?s=${q}&post_type[]=post&post_type[]=tv`;
		if (p <= 1) return base;
		return `${BASE}/page/${p}/?s=${q}&post_type[]=post&post_type[]=tv`;
	}

	private detailUrl(id: string): string {
		const slug = cleanId(id);
		if (slug.startsWith('tv/')) return `${BASE}/${slug}/`;
		if (slug.startsWith('eps/')) return `${BASE}/${slug}/`;
		return `${BASE}/${slug}/`;
	}

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		const [home$, series$] = await Promise.all([
			loadHtml(this.listUrl(p, 'all')),
			loadHtml(this.listUrl(p, 'series'))
		]);

		const home = collectCards(home$, PAGE_SIZE);
		const series = collectCards(series$, PAGE_SIZE);

		const seen = new Set<string>();
		const merged: MovieTitle[] = [];

		for (const item of [...series, ...home]) {
			if (seen.has(item.id)) continue;
			seen.add(item.id);
			merged.push(item);
			if (merged.length >= PAGE_SIZE) break;
		}

		return merged;
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const $ = await loadHtml(this.searchUrl(q, page));
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const slug = cleanId(id);
		if (!slug) throw new Error('Empty movie id');

		const url = this.detailUrl(slug);
		const $ = await loadHtml(url);

		if (isJunkDetailPage($)) {
			throw new Error(`ZonaFilm detail for "${slug}" not found (404).`);
		}

		const meta = extractMeta($);

		const title =
			$('h1.entry-title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			meta.title ||
			$('meta[property="og:title"]')
				.attr('content')
				?.replace(/^Download Film\s+/i, '')
				.trim() ||
			slug.replace(/^tv\//, '').replace(/-/g, ' ');

		const coverRaw =
			$('meta[property="og:image"]').attr('content') ||
			$('.gmr-movie-data img, .poster img, .content-thumbnail img, img.wp-post-image')
				.first()
				.attr('data-src') ||
			$('.gmr-movie-data img, .poster img, .content-thumbnail img, img.wp-post-image')
				.first()
				.attr('src') ||
			'';
		const cover = coverRaw ? absUrl(coverRaw) : undefined;

		const description =
			$('.entry-content p')
				.filter((_, el) => {
					const t = $(el).text();
					return /sinopsis|menceritakan|cerita/i.test(t) || t.length > 80;
				})
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[name="description"]').attr('content')?.trim() ||
			undefined;

		const genres = meta.genre
			? meta.genre
					.split(/[,/|]/)
					.map((g) => g.trim())
					.filter((g) => g && !/^populer$/i.test(g) && g.length < 40)
			: undefined;

		const altTitles = meta.alt
			? meta.alt
					.split(/[,/|]/)
					.map((t) => t.trim())
					.filter(Boolean)
			: undefined;

		const year =
			parseYear(meta.year || '') || parseYear(meta.released || '') || parseYear(title);

		const duration = parseDurationMinutes(meta.duration || '');
		const rating = parseRating(meta.score || '');

		const episodes = extractEpisodeLinks($);
		const isSeries =
			slug.startsWith('tv/') ||
			slug.startsWith('eps/') ||
			(genres || []).some((g) => /series|tv/i.test(g)) ||
			!!meta.episodes ||
			episodes.length > 0 ||
			/\btv\s*show\b/i.test($('.gmr-posttype, .post-type, .badge').text());

		let streams = await extractEmbeds($, url);
		const downloads = extractDownloads($);

		if (slug.startsWith('tv/') && episodes.length) {
			streams = streams.filter(
				(s) => !/youtube\.com|youtu\.be|trailer/i.test(s.url + s.serverName)
			);
		}

		const allStreams = [...streams, ...downloads];

		const servers: MovieServer[] = allStreams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		const item: MovieTitle = {
			id: slug,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			title,
			altTitles,
			cover,
			description,
			genres,
			year,
			status: meta.status || (isSeries ? 'ongoing' : 'released'),
			duration: isSeries && !slug.startsWith('eps/') ? undefined : duration,
			rating,
			servers: servers.length ? servers : undefined,
			streams: allStreams.length ? allStreams : undefined
		};

		if (meta.studio) (item as any).studio = meta.studio;
		if (meta.producers) (item as any).producers = meta.producers;
		if (meta.director) (item as any).director = meta.director;
		if (meta.network) (item as any).network = meta.network;
		if (meta.quality) (item as any).quality = meta.quality;
		if (meta.country) (item as any).country = meta.country;
		if (meta.language) (item as any).language = meta.language;
		if (meta.tagline) (item as any).tagline = meta.tagline;
		if (meta.cast) {
			(item as any).cast = meta.cast
				.split(/[,;]/)
				.map((s) => s.trim())
				.filter(Boolean);
		}

		if (isSeries) item.contentType = 'series';
		if (episodes.length) {
			(item as any).episodes = episodes;
			(item as any).totalEpisodes = episodes.length;
			item.episodeBadge = `Eps ${episodes.length}`;
		} else if (meta.episodes) {
			(item as any).totalEpisodes = parseInt(meta.episodes, 10) || meta.episodes;
			item.episodeBadge = `Eps ${meta.episodes}`;
		}

		(item as any).url = url;
		if (downloads.length) (item as any).downloads = downloads;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const slug = cleanId(id);
		if (!slug) return [];

		if (slug.startsWith('eps/')) {
			const url = this.detailUrl(slug);
			const $ = await loadHtml(url);
			if (isJunkDetailPage($)) return [];
			const embeds = await extractEmbeds($, url);
			const downloads = extractDownloads($);
			return [...embeds, ...downloads];
		}

		if (slug.startsWith('tv/')) {
			const url = this.detailUrl(slug);
			const $ = await loadHtml(url);
			if (isJunkDetailPage($)) return [];
			const episodes = extractEpisodeLinks($);
			if (episodes.length) {
				return this.streams(episodes[0].id);
			}

			const embeds = await extractEmbeds($, url);
			const downloads = extractDownloads($);
			return [...embeds, ...downloads].filter(
				(s) => !/youtube\.com|youtu\.be/i.test(s.url)
			);
		}

		const url = this.detailUrl(slug);
		const $ = await loadHtml(url);
		if (isJunkDetailPage($)) return [];
		const embeds = await extractEmbeds($, url);
		const downloads = extractDownloads($);
		return [...embeds, ...downloads];
	}
}

export const zonafilmSource = new ZonaFilmMovieSource();
export default zonafilmSource;
