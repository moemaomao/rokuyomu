/**
 * Tokusatsuindo (www.tokusatsuindo.com)
 *
 * Tokusatsu (Kamen Rider / Super Sentai / Ultraman / movie & special) Sub Indonesia.
 *
 * Latest  : /movie-special/ and /movie-special/?_page={n}
 * Search  : /?s={q}&gmp_page={n}
 * Detail  : /{episode-or-movie-slug}/  OR series hub /{franchise}/{series}/
 * Episode : same as post URL (each episode is its own WP post)
 * Streams : data-embed (base64 iframe) → player.tokusatsuindo.com/p/ → stream.php MP4
 *           + Google Drive preview mirrors (outer /x/ embeds are X-Frame blocked)
 * Downloads: .gmp-download-links a (Gofile, pndk, dll)
 *
 * Theme: custom GMP (muvipro parent). No Cloudflare challenge observed.
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';
import type { IMovieSource, MovieStream, MovieTitle } from '../../types-movie';

const SOURCE_ID = 'tokusatsuindo';
const SOURCE_NAME = 'Tokusatsuindo';
const BASE = 'https://www.tokusatsuindo.com';
const TARGET_PER_PAGE = 24;
const GROUPED_PAGE_CACHE_TTL_MS = 30 * 60 * 1000;

interface GroupedPageCache {
	items: Anime[];
	upstreamPage: number;
	exhausted: boolean;
	lastPageSignature: string;
	expiresAt: number;
	loading: Promise<void> | null;
}

const BLOCKED_SEGMENTS = new Set([
	'',
	'page',
	'search',
	'category',
	'tag',
	'author',
	'wp-admin',
	'wp-content',
	'wp-json',
	'feed',
	'comments',
	'sub-indonesia',
	'movie',
	'movie-special',
	'movie-kamen-rider',
	'kamen-rider',
	'kamen-rider-2',
	'ultraman2',
	'ultraman',
	'super-sentai',
	'super-sentai2',
	'other-tokusatsu',
	'genre',
	'year'
]);

const FRANCHISES = new Set([
	'kamen-rider',
	'kamen-rider-2',
	'ultraman2',
	'ultraman',
	'super-sentai',
	'super-sentai2',
	'other-tokusatsu',
	'movie'
]);

class TokusatsuindoParser extends BaseAnimeSource implements IAnimeSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	baseUrl = BASE;
	private groupedPageCaches = new Map<string, GroupedPageCache>();

	protected headers: Record<string, string> = {
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
		'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
		Referer: BASE + '/'
	};

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '').split('?')[0] || '/';
	}

	private isSeriesHub(pathname: string): boolean {
		const parts = pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
		if (parts.length !== 2) return false;
		const [a] = parts.map((p) => p.toLowerCase());
		return FRANCHISES.has(a);
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		const raw =
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			$el.attr('data-full-url') ||
			'';
		return this.absUrl(raw.trim());
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(
			/episode[_-]?(\d+(?:\.\d+)?)|ep[_-]?(\d+(?:\.\d+)?)/i
		);
		if (fromPath) return parseFloat(fromPath[1] || fromPath[2]);
		const fromText = String(text).match(
			/(?:episode|ep\.?|eps\.?)\s*[#:]?\s*(\d+(?:\.\d+)?)/i
		);
		if (fromText) return parseFloat(fromText[1]);
		return 0;
	}

	private cleanTitle(title: string): string {
		return title
			.replace(/&#8211;/g, '–')
			.replace(/&#8217;/g, "'")
			.replace(/&amp;/g, '&')
			.replace(/&quot;/g, '"')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private seriesTitleFromEpisode(title: string): string {
		return this.cleanTitle(title)
			.replace(/\s*episode\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s*ep\.?\s*\d+.*$/i, '')
			.replace(/\s*sub\s*indonesia.*$/i, '')
			.replace(/\s*tamat\s*$/i, '')
			.replace(/\s*final\s*$/i, '')
			.trim();
	}

	private seriesKey(title: string, path = ''): string {
		let t = this.seriesTitleFromEpisode(title).toLowerCase();
		t = t
			.replace(
				/\s*(farewell mission|the movie|movie|special|vs\.?|versus|hyper battle|spin.?off|gaiden|ova|substory).*$/i,
				''
			)
			.replace(/\s+/g, ' ')
			.trim();

		if (path) {
			const slug =
				path
					.replace(/^\/+|\/+$/g, '')
					.split('/')
					.pop() || '';
			const fromSlug = slug
				.replace(/-episode-\d+.*$/i, '')
				.replace(/-sub-indonesia.*$/i, '')
				.replace(/-tamat.*$/i, '')
				.replace(
					/-(farewell-mission|the-movie|movie|special|hyper-battle|spin-off|gaiden).*$/i,
					''
				)
				.replace(/-/g, ' ')
				.trim();
			if (fromSlug.split(' ').length >= 2 && fromSlug.length >= t.length - 5) {
				t = fromSlug;
			}
		}

		return t.replace(/\s+/g, ' ').trim();
	}

	private sameSeries(mainKey: string, candidateTitle: string, candidatePath = ''): boolean {
		if (!mainKey) return false;
		const cand = this.seriesKey(candidateTitle, candidatePath);
		if (!cand) return false;
		if (cand === mainKey) return true;

		const GENERIC = new Set([
			'kamen',
			'rider',
			'sentai',
			'super',
			'ultra',
			'ultraman',
			'no',
			'the',
			'and',
			'sub',
			'dvd',
			'hbv',
			'movie',
			'special',
			'episode',
			'indo',
			'indonesia'
		]);

		const tokens = (s: string) =>
			s
				.toLowerCase()
				.split(/\s+/)
				.filter((w) => w.length > 1 && !GENERIC.has(w));

		const a = tokens(mainKey);
		const b = tokens(cand);
		if (!a.length || !b.length) return false;

		const setA = new Set(a);
		const shared = b.filter((w) => setA.has(w));
		if (!shared.length) return false;

		const aliases: Record<string, string> = { w: 'double', double: 'w' };
		const expand = (ws: string[]) => {
			const out = new Set(ws);
			for (const w of ws) if (aliases[w]) out.add(aliases[w]);
			return out;
		};
		const expA = expand(a);
		const expB = expand(b);
		const shared2 = [...expB].filter((w) => expA.has(w));
		if (!shared2.length) return false;

		if (cand.startsWith(mainKey) || mainKey.startsWith(cand)) return true;
		const shorter = Math.min(expA.size, expB.size);
		return shared2.length >= Math.max(1, Math.ceil(shorter * 0.5));
	}

	private isMovieLike(title: string, path: string, categoryHrefs: string[] = []): boolean {
		const t = title.toLowerCase();
		const p = path.toLowerCase();
		if (/(?:^|[^a-z])episode[_-]?\d+|ep[_-]?\d+/i.test(t) || /episode[_-]\d+/i.test(p)) {
			return false;
		}
		if (/\/movie\//i.test(categoryHrefs.join(' '))) return true;
		if (
			/\b(movie|special|the movie|farewell mission|vs\.?|versus|hyper battle|ova|gaiden|spin\.?off|dvd)\b/i.test(
				t
			)
		) {
			return true;
		}
		if (
			/-the-movie-|-movie-|-special-|-farewell-mission|-hyper-battle|-vs-|-ova-|-gaiden-|-dvd/i.test(
				p
			)
		) {
			return true;
		}
		return false;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u) || /stream\.php/i.test(u)) return 'mp4';
		if (
			/gofile\.io|pixeldrain|pndk\.|mediafire|mega\.nz|drive\.google|racaty|zippyshare|solidfiles|krakenfiles|acefile/i.test(
				u
			)
		) {
			return 'download';
		}
		return 'embed';
	}

	private decodeBase64Maybe(value: string): string {
		const raw = (value || '').trim();
		if (!raw) return '';
		try {
			const decoded = Buffer.from(raw, 'base64').toString('utf8');
			if (decoded.includes('<') || decoded.includes('http')) return decoded;
		} catch {
			/* not base64 */
		}
		return raw;
	}

	private extractIframeSrc(htmlOrIframe: string): string {
		const m = htmlOrIframe.match(/src=["']([^"']+)["']/i);
		if (m?.[1]) return m[1].replace(/&amp;/g, '&');
		if (/^https?:\/\//i.test(htmlOrIframe.trim())) return htmlOrIframe.trim();
		return '';
	}

	private parseCards($: cheerio.CheerioAPI, limit = TARGET_PER_PAGE): Anime[] {
		const results: Anime[] = [];
		const seen = new Set<string>();

		$('article.gmp-card, article.gmp-recommendation-card').each((_, el) => {
			if (results.length >= limit) return false;
			const $el = $(el);
			const $a = $el
				.find('a.gmp-card__poster, a.gmp-recommendation-card__poster, h3 a')
				.first();
			const href = (
				$a.attr('href') ||
				$el.find('a[href*="tokusatsuindo"]').first().attr('href') ||
				''
			).trim();
			if (!href) return;

			const id = this.cleanId(href);
			if (seen.has(id)) return;
			const segs = id.replace(/^\/+|\/+$/g, '').split('/');
			if (segs.length === 1 && BLOCKED_SEGMENTS.has(segs[0].toLowerCase())) return;

			seen.add(id);

			const title = this.cleanTitle(
				$el.find('h3 a, h3').first().text() ||
					$a.attr('aria-label') ||
					$el.find('img').attr('alt') ||
					''
			);
			if (!title) return;

			const cover = this.imgSrc($el.find('img').first());
			const epNum = this.parseEpisodeNumber(title, id);
			const catHrefs: string[] = [];
			$el.find('.gmp-card__genres a, .gmp-card__meta a').each((__, g) => {
				catHrefs.push($(g).attr('href') || '');
			});

			results.push({
				id,
				title,
				cover,
				sourceId: SOURCE_ID,
				type: this.isMovieLike(title, id, catHrefs) ? 'Movie' : 'TV',
				latestEpisode: epNum || undefined
			});
		});

		return results;
	}

	private parseMovieCategoryCards(html: string): Anime[] {
		const $ = cheerio.load(html);
		const results: Anime[] = [];
		const seen = new Set<string>();

		$('.pt-cv-content-item, article.gmp-card').each((_, el) => {
			const $el = $(el);
			const $a = $el
				.find('.pt-cv-title a, a.pt-cv-href-thumbnail, a.gmp-card__poster, h3 a')
				.first();
			const href = ($a.attr('href') || '').trim();
			if (!href) return;

			const id = this.cleanId(href);
			if (seen.has(id)) return;
			seen.add(id);

			const title = this.cleanTitle(
				$el.find('.pt-cv-title a, h3 a, h3').first().text() || $a.attr('aria-label') || ''
			);
			if (!title) return;

			const epNum = this.parseEpisodeNumber(title, id);
			results.push({
				id,
				title,
				cover: this.imgSrc($el.find('img').first()),
				sourceId: SOURCE_ID,
				type: this.isMovieLike(title, id) ? 'Movie' : 'TV',
				latestEpisode: epNum || undefined
			});
		});

		return results;
	}

	private groupEpisodeCards(items: Anime[]): Anime[] {
		const groups = new Map<string, Anime>();
		const seenIds = new Set<string>();
		const result: Anime[] = [];

		for (const item of items) {
			if (item.type === 'Movie' || this.isMovieLike(item.title, item.id)) {
				if (seenIds.has(item.id)) continue;
				seenIds.add(item.id);
				result.push({ ...item, type: 'Movie' });
				continue;
			}

			const title = this.seriesTitleFromEpisode(item.title);
			const key = this.seriesKey(item.title, item.id);
			if (!key) {
				result.push(item);
				continue;
			}

			const group = groups.get(key);
			if (!group) {
				const first = { ...item, title: title || item.title };
				groups.set(key, first);
				result.push(first);
				continue;
			}

			const itemEpisode = Number(item.latestEpisode) || 0;
			const groupEpisode = Number(group.latestEpisode) || 0;
			const groupHasSeriesPage = this.isSeriesHub(group.id);
			const itemHasSeriesPage = this.isSeriesHub(item.id);

			if (
				(!groupHasSeriesPage && itemHasSeriesPage) ||
				(!groupHasSeriesPage && !itemHasSeriesPage && itemEpisode > groupEpisode)
			) {
				group.id = item.id;
			}
			if (itemEpisode > groupEpisode) {
				group.latestEpisode = item.latestEpisode;
				group.cover = item.cover || group.cover;
				group.status = item.status || group.status;
			}
		}

		return result;
	}

	private async getGroupedPage(
		cacheKey: string,
		page: number,
		pathForPage: (page: number) => string,
		parsePage: (html: string) => Anime[]
	): Promise<Anime[]> {
		const now = Date.now();
		for (const [key, cache] of this.groupedPageCaches) {
			if (cache.expiresAt <= now && !cache.loading) this.groupedPageCaches.delete(key);
		}

		let cache = this.groupedPageCaches.get(cacheKey);
		if (!cache || (cache.expiresAt <= now && !cache.loading)) {
			cache = {
				items: [],
				upstreamPage: 0,
				exhausted: false,
				lastPageSignature: '',
				expiresAt: now + GROUPED_PAGE_CACHE_TTL_MS,
				loading: null
			};
			this.groupedPageCaches.set(cacheKey, cache);
		}

		const requiredCount = page * TARGET_PER_PAGE;
		while (cache.items.length < requiredCount && !cache.exhausted) {
			if (cache.loading) {
				await cache.loading;
				continue;
			}

			const currentCache = cache;
			const nextPage = currentCache.upstreamPage + 1;
			const loadPage = (async () => {
				const html = await this.fetchHtml(pathForPage(nextPage));
				const items = parsePage(html);
				if (!items.length) {
					currentCache.exhausted = true;
					return;
				}

				const signature = items.map((item) => item.id).join('|');
				if (signature === currentCache.lastPageSignature) {
					currentCache.exhausted = true;
					return;
				}

				currentCache.lastPageSignature = signature;
				currentCache.items = this.groupEpisodeCards([
					...currentCache.items,
					...items
				]);
				currentCache.upstreamPage = nextPage;
			})();
			currentCache.loading = loadPage;
			try {
				await loadPage;
			} finally {
				if (currentCache.loading === loadPage) currentCache.loading = null;
			}
		}

		const start = (page - 1) * TARGET_PER_PAGE;
		return cache.items.slice(start, start + TARGET_PER_PAGE);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, page | 0);
		return this.getGroupedPage(
			'latest',
			p,
			(upstreamPage) =>
				upstreamPage === 1
					? '/movie-special/'
					: `/movie-special/?_page=${upstreamPage}`,
			(html) => this.parseMovieCategoryCards(html)
		);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = (query || '').trim();
		if (!q) return [];
		const page = Math.max(1, opts?.page ?? 1);
		const encodedQuery = encodeURIComponent(q);
		const path =
			page <= 1
				? `/?s=${encodedQuery}`
				: `/?s=${encodedQuery}&gmp_page=${page}`;
		const html = await this.fetchHtml(path);
		return this.groupEpisodeCards(
			this.parseCards(cheerio.load(html), TARGET_PER_PAGE)
		);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const html = await this.fetchHtml(id.endsWith('/') ? id : `${id}/`);
		const $ = cheerio.load(html);

		const rawTitle =
			$('h1').first().text() ||
			$('meta[property="og:title"]').attr('content') ||
			$('title').text() ||
			'';
		const title = this.cleanTitle(
			rawTitle.replace(/\s*[—|–-]\s*tokusatsuindo\.com.*$/i, '')
		);

		const cover =
			this.imgSrc($('meta[property="og:image"]').first()) ||
			this.imgSrc($('.gmp-card__poster img, .gmp-player-gate, article img').first()) ||
			$('meta[property="og:image"]').attr('content') ||
			'';

		const description =
			$('meta[name="description"]').attr('content')?.trim() ||
			$('.gmp-post-content, .entry-content, article .gmp-shell p')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			'';

		const genres: string[] = [];
		const categoryHrefs: string[] = [];
		$(
			'.gmp-card__genres a, a[rel="category tag"], .gmp-post-meta a, .gmp-hero a, .gmp-player-card a'
		).each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			const href = ($(el).attr('href') || '').trim();
			if (href) categoryHrefs.push(href);
			if (!t || /^sub indonesia$/i.test(t)) return;
			if (/sub-indonesia|page|feed/i.test(href)) return;
			if (!genres.includes(t)) genres.push(t);
		});

		const mainKey = this.seriesKey(title, id);
		const movie = this.isMovieLike(title, id, categoryHrefs);

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();
		const usedNumbers = new Set<number>();

		const pushEp = (href: string, epTitle: string, force = false) => {
			const epId = this.cleanId(href);
			if (!epId || seenEp.has(epId)) return;
			const cleaned = this.cleanTitle(epTitle);
			if (!force && !this.sameSeries(mainKey, cleaned, epId)) return;

			let num = this.parseEpisodeNumber(cleaned, epId);
			if (!num) {
				if (force || movie) num = 1;
				else return;
			}
			if (usedNumbers.has(num) && !force) return;

			seenEp.add(epId);
			usedNumbers.add(num);
			episodes.push({
				id: epId,
				title: cleaned || `Episode ${num}`,
				number: num
			});
		};

		const hasPlayer =
			$('[data-embed]').length > 0 ||
			$('.gmp-player-panel').length > 0 ||
			$('#player').length > 0;

		if (movie) {
			if (hasPlayer) pushEp(id, title, true);
			return {
				id,
				title,
				cover: this.absUrl(cover),
				sourceId: SOURCE_ID,
				type: 'Movie',
				description,
				genres,
				episodes,
				totalEpisodes: String(episodes.length || 1)
			};
		}

		// Series: prefer series hub page
		let seriesHub = '';
		if (this.isSeriesHub(id)) {
			seriesHub = id;
		} else {
			$('a[href]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				const path = this.cleanId(href);
				if (!this.isSeriesHub(path) || path === id) return;
				const segs = path.replace(/^\/+|\/+$/g, '').split('/');
				if (segs.length !== 2) return;
				const hubKey = segs[1].replace(/-/g, ' ');
				const lastToken = mainKey.split(' ').slice(-1)[0] || '___';
				if (this.sameSeries(mainKey, hubKey, path) || hubKey.includes(lastToken)) {
					seriesHub = path;
					return false;
				}
			});
		}

		if (seriesHub) {
			try {
				const hubPath = seriesHub.endsWith('/') ? seriesHub : `${seriesHub}/`;
				const hubHtml = seriesHub === id ? html : await this.fetchHtml(hubPath);
				const $h = cheerio.load(hubHtml);
				$h('article.gmp-card').each((_, el) => {
					const $el = $h(el);
					const href =
						$el.find('a.gmp-card__poster, h3 a').first().attr('href') || '';
					const epTitle = $el.find('h3 a, h3').first().text();
					if (href) pushEp(href, epTitle);
				});
			} catch {
				/* ignore */
			}
		}

		if (this.isSeriesHub(id) || $('section.gmp-section h2').text().match(/hasil/i)) {
			$('article.gmp-card').each((_, el) => {
				const $el = $(el);
				const href = $el.find('a.gmp-card__poster, h3 a').first().attr('href') || '';
				const epTitle = $el.find('h3 a, h3').first().text();
				if (href) pushEp(href, epTitle);
			});
		}

		// Recommendations — same series only
		$('.gmp-recommendation-card, .gmp-recommendations article').each((_, el) => {
			const $el = $(el);
			const href =
				$el.find('a.gmp-recommendation-card__poster, h3 a').first().attr('href') ||
				'';
			const epTitle = $el.find('h3 a, h3').first().text();
			if (href) pushEp(href, epTitle);
		});

		if (hasPlayer && !seenEp.has(id)) {
			pushEp(id, title, true);
		}

		episodes.sort((a, b) => a.number - b.number);

		const displayTitle = this.seriesTitleFromEpisode(title) || title;
		const details: AnimeDetails = {
			id,
			title: displayTitle,
			cover: this.absUrl(cover),
			sourceId: SOURCE_ID,
			type: 'TV',
			description,
			genres,
			episodes,
			totalEpisodes: String(episodes.length || 1)
		};

		if (episodes.length) {
			(details as any).latestEpisode = episodes[episodes.length - 1].number;
		}

		return details;
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (
			label: string,
			url: string,
			forceType?: AnimeStreamType,
			extraHeaders?: Record<string, string>
		) => {
			const abs = this.absUrl((url || '').replace(/&amp;/g, '&'));
			if (!abs || seen.has(abs)) return;
			if (
				/chatango|discord\.com|doubleclick|googlesyndication|adservice|popunder/i.test(
					abs
				)
			)
				return;
			if (/player\.tokusatsuindo\.com\/x\/\?/i.test(abs)) return;
			seen.add(abs);
			const type = forceType || this.detectStreamType(abs);
			const headers: Record<string, string> = {
				Referer: 'https://player.tokusatsuindo.com/',
				...(extraHeaders || {})
			};
			if (/drive\.google\.com/i.test(abs)) {
				headers.Referer = 'https://www.tokusatsuindo.com/';
			}
			streams.push({
				label: label || 'Server',
				url: abs,
				type,
				headers
			});
		};

		try {
			const id = this.cleanId(episodeId);
			const path = id.endsWith('/') ? id : `${id}/`;
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);

			const playerPages: string[] = [];
			$('[data-embed]').each((_, el) => {
				const raw = ($(el).attr('data-embed') || '').trim();
				if (!raw) return;
				const decoded = this.decodeBase64Maybe(raw);
				const src = this.extractIframeSrc(decoded);
				if (src && /player\.tokusatsuindo\.com/i.test(src)) {
					playerPages.push(src.replace(/&amp;/g, '&'));
				} else if (src) {
					push('Embed', src, 'embed');
				}
			});

			$('.gmp-player-panel iframe, #player iframe').each((_, el) => {
				const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
				if (!src) return;
				if (/player\.tokusatsuindo\.com\/x\/\?/i.test(src)) {
					playerPages.push(src.replace(/&amp;/g, '&'));
				} else if (!/player\.tokusatsuindo\.com/i.test(src)) {
					push('Embed', src, 'embed');
				}
			});

			const uniquePlayers = [...new Set(playerPages)].slice(0, 4);
			for (let i = 0; i < uniquePlayers.length; i++) {
				try {
					await this.expandTokuPlayer(uniquePlayers[i], push, i + 1);
				} catch (err) {
					console.warn('[tokusatsuindo] expand player failed', err);
				}
			}

			$(
				'.gmp-download-links a[href], .gmp-download-area a[href], a.gmp-button[download]'
			).each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				if (!href || href.startsWith('#') || /javascript:/i.test(href)) return;
				const label = $(el).text().replace(/\s+/g, ' ').trim() || 'Download';
				if (/mulai nonton|watch/i.test(label)) return;
				push(label, href, this.detectStreamType(href));
			});
		} catch (err) {
			console.warn('[tokusatsuindo] getEpisodeStreams error', err);
		}

		const rank = (s: AnimeStreamSource) => {
			if (s.type === 'mp4' || s.type === 'hls') return 0;
			if (/drive\.google/i.test(s.url)) return 1;
			if (s.type === 'embed') return 2;
			return 3;
		};
		streams.sort((a, b) => rank(a) - rank(b));

		return streams;
	}

	private async expandTokuPlayer(
		embedUrl: string,
		push: (
			label: string,
			url: string,
			forceType?: AnimeStreamType,
			extraHeaders?: Record<string, string>
		) => void,
		playerIndex = 1
	): Promise<void> {
		const page = await this.fetchHtml(embedUrl);
		const $ = cheerio.load(page);

		const nested = (
			$('#internalPlayerFrame').attr('data-src') ||
			$('iframe[data-src*="/p/"]').attr('data-src') ||
			$('iframe[src*="/p/"]').attr('src') ||
			''
		).replace(/&amp;/g, '&');

		const parseJwtPayload = (tokenUrl: string): Record<string, string> => {
			const m = tokenUrl.match(/[?&]t=([^&]+)/);
			if (!m?.[1]) return {};
			try {
				const payloadPart = m[1].split('.')[0];
				const pad = payloadPart + '='.repeat((4 - (payloadPart.length % 4)) % 4);
				const json = Buffer.from(pad, 'base64url').toString('utf8');
				return JSON.parse(json) as Record<string, string>;
			} catch {
				return {};
			}
		};

		const data = {
			...parseJwtPayload(embedUrl),
			...(nested ? parseJwtPayload(nested) : {})
		};

		for (const key of Object.keys(data)) {
			if (/google_drive_url/i.test(key) && data[key]) {
				const drive = String(data[key]);
				const fileId =
					(drive.match(/\/file\/d\/([^/]+)/) || [])[1] ||
					(key.includes('1') ? data['file_id_1'] : data['file_id_2']) ||
					data['file_id'] ||
					'';
				if (fileId) {
					push(
						`Google Drive ${playerIndex}`,
						`https://drive.google.com/file/d/${fileId}/preview`,
						'embed'
					);
				}
			}
			if (/mirror_url/i.test(key) && data[key] && /^https?:/i.test(String(data[key]))) {
				push(`Mirror ${playerIndex}`, String(data[key]));
			}
		}

		for (const fidKey of ['file_id', 'file_id_1', 'file_id_2']) {
			const fid = data[fidKey];
			if (fid && /^[A-Za-z0-9_-]{10,}$/.test(fid)) {
				push(
					`Google Drive ${playerIndex}`,
					`https://drive.google.com/file/d/${fid}/preview`,
					'embed'
				);
			}
		}

		if (!nested) return;

		try {
			const inner = await this.fetchHtml(nested);
			const proxyMatch = inner.match(/proxySources\s*=\s*(\[[\s\S]*?\])\s*;/);
			if (proxyMatch?.[1]) {
				try {
					const sources = JSON.parse(proxyMatch[1]) as Array<{
						label?: string;
						url?: string;
					}>;
					for (const s of sources) {
						if (s?.url) {
							push(s.label || `MP4 Source ${playerIndex}`, s.url, 'mp4', {
								Referer: 'https://player.tokusatsuindo.com/',
								Origin: 'https://player.tokusatsuindo.com'
							});
						}
					}
				} catch {
					/* fall through */
				}
			}

			const $i = cheerio.load(inner);
			$i('source#proxySource, source[data-src*="stream.php"], video source').each(
				(_, el) => {
					const src = ($i(el).attr('data-src') || $i(el).attr('src') || '').trim();
					if (src && /stream\.php/i.test(src)) {
						push(`MP4 Source ${playerIndex}`, src, 'mp4', {
							Referer: 'https://player.tokusatsuindo.com/',
							Origin: 'https://player.tokusatsuindo.com'
						});
					}
				}
			);

			const streamUrls = inner.match(
				/https:\/\/player\.tokusatsuindo\.com\/stream\.php\?t=[^"'&\s]+/g
			);
			if (streamUrls) {
				for (const u of [...new Set(streamUrls)]) {
					push(`MP4 Source ${playerIndex}`, u.replace(/&amp;/g, '&'), 'mp4', {
						Referer: 'https://player.tokusatsuindo.com/',
						Origin: 'https://player.tokusatsuindo.com'
					});
				}
			}

			const drives = inner.match(
				/https:\/\/drive\.google\.com\/file\/d\/[^/"'\s]+\/(?:preview|view)[^"'&\s]*/g
			);
			if (drives) {
				for (const d of [...new Set(drives)].slice(0, 3)) {
					const clean = d.replace(/\/view.*/, '/preview');
					push(`Google Drive ${playerIndex}`, clean, 'embed');
				}
			}
		} catch (err) {
			console.warn('[tokusatsuindo] nested player fetch failed', err);
		}
	}
}

const parser = new TokusatsuindoParser();

function toMovieTitle(item: Anime): MovieTitle {
	const latestEpisode = Number(item.latestEpisode) || undefined;
	return {
		id: item.id,
		sourceId: SOURCE_ID,
		kind: 'movie',
		contentType: item.type?.toLowerCase() === 'tv' ? 'series' : 'movie',
		title: item.title,
		cover: item.cover,
		year: item.year,
		status: item.status,
		lang: 'id',
		episodeBadge: latestEpisode ? `Eps ${latestEpisode}` : undefined
	};
}

export const tokusatsuindoSource: IMovieSource = {
	id: SOURCE_ID,
	name: SOURCE_NAME,
	kind: 'movie',
	supportsSearch: true,
	supportsLatest: true,
	supportsDownload: true,
	async latest(page = 1) {
		return (await parser.getLatestAnime(page)).map(toMovieTitle);
	},
	async search(query, page = 1) {
		return (await parser.searchAnime(query, { page })).map(toMovieTitle);
	},
	async detail(id) {
		const details = await parser.getAnimeDetails(id);
		const episodes = details.episodes.map((episode) => ({
			id: episode.id,
			episodeId: episode.id,
			title: episode.title,
			number: episode.number
		}));
		const isSeries = details.type === 'TV';
		const latestEpisode = episodes[episodes.length - 1]?.number;
		return {
			id: details.id,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: isSeries ? 'series' : 'movie',
			title: details.title,
			cover: details.cover,
			description: details.description,
			genres: details.genres,
			year: details.year,
			status: details.status,
			lang: 'id',
			totalEpisodes: details.totalEpisodes || episodes.length || undefined,
			episodeBadge: isSeries && latestEpisode ? `Eps ${latestEpisode}` : undefined,
			episodes: episodes.length ? episodes : undefined
		};
	},
	async streams(id): Promise<MovieStream[]> {
		return (await parser.getEpisodeStreams(id)).map((stream, index) => ({
			serverId:
				stream.type === 'download'
					? `dl-${index + 1}`
					: `${SOURCE_ID}-${index + 1}`,
			serverName: stream.label,
			type: 'sub',
			url: stream.url,
			embedUrl: stream.type === 'embed' ? stream.url : undefined,
			headers: stream.headers
		}));
	}
};

export default tokusatsuindoSource;
