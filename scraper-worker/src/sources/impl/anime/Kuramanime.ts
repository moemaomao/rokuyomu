/**
 * Kuramanime
 *
 * Active base: https://v21.kuramanime.bet
 * Domain chain (Dec 2026): v20.kuramanime.ing → kuramalink.app → s3.kuramanime.bet → v21.kuramanime.bet
 *
 * Latest  : /  &  /quick/ongoing?order_by=updated&page={n}
 * Search  : /anime?search={q}&order_by=latest&page={n}
 * Detail  : /anime/{id}/{slug}
 * Episode : /anime/{id}/{slug}/episode/{n}
 *
 * Streams (Dec 2026 reality):
 *   - External servers (filemoon, mega, streamwish, …) still return iframe/embed via
 *     POST episode?{pageTokenKey}&{streamServerKey}&page=1 + authorization body.
 *   - kuramadrive / archive no longer put plain <video>/<source> in the POST HTML.
 *     Playback uses session cookies + POST /misc/drive/retrieve + AWS4 presigned URLs
 *     that a Worker cannot reliably mint/replay (CF session, HttpOnly cookies, SW).
 *   - Strategy: prefer embed servers first; for kuramadrive only harvest download
 *     mirrors / any residual media URL; never treat empty player as success.
 *   - Pixeldrain download links are resolved to https://pixeldrain.com/api/file/{id}
 *     and exposed as mp4 stream (+ original page as download).
 *
 * Auth still needed for embed path:
 *   1. Episode HTML → csrf + data-kk
 *   2. /assets/js/{kk}.js → MIX_* keys
 *   3. GET /assets/{MIX_AUTH_ROUTE_PARAM} (+ X-Fuck-ID) → pageToken
 *   4. leviathan.js → Authorization bearer (fallback static token)
 *   5. POST episode with pageToken + stream_server + authorization
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf (Byparr + cookie jar)
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { applyCfSessionHeaders, getCfSession } from '../../../cfCookieJar';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

export class KuramanimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'kuramanime';
	name = 'Kuramanime';
	baseUrl = 'https://v21.kuramanime.bet';

	private readonly targetPerPage = 24;
	private readonly FALLBACK_AUTH = 'kJuHHkaqcBFXiGMHQf6bJw8YAyDcwGD8Ur';
	private cachedAuth: string | null = null;
	private cachedMix: {
		prefixAuthRoute: string;
		authRouteParam: string;
		authKey: string;
		authToken: string;
		pageTokenKey: string;
		streamServerKey: string;
	} | null = null;

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private isIntroBumper(url: string): boolean {
		const u = url.toLowerCase();
		return (
			/kuramanime.*?(logo|intro|credit|opening|bumper|splash)/i.test(u) ||
			/\/(logo|intro|credit|opening|bumper|splash)[._-]/i.test(u) ||
			/kura[-_]?intro|kura[-_]?logo|kura[-_]?credit/i.test(u) ||
			/storage\/.*?(intro|logo|credit)/i.test(u)
		);
	}

	/** Pixeldrain page → direct API file URL (playable as mp4 if video). */
	private resolvePixeldrain(url: string): string | null {
	if (/pixeldrain\.com\/d\//i.test(url)) return null;
	const m =
		url.match(/pixeldrain\.com\/u\/([a-zA-Z0-9]+)/i) ||
		url.match(/pixeldrain\.com\/api\/(?:file|filesystem)\/([a-zA-Z0-9]+)/i);
	if (!m?.[1]) return null;
	return `https://pixeldrain.com/api/file/${m[1]}`;
}

	private async resolvePixeldrainFolder(url: string): Promise<string[]> {
		const match = url.match(/pixeldrain\.com\/d\/([a-zA-Z0-9]+)/i);
		if (!match?.[1]) return [];

		try {
			const response = await fetch(`https://pixeldrain.com/api/list/${match[1]}`, {
				headers: { Referer: 'https://pixeldrain.com/' }
			});
			if (!response.ok) return [];
			const data = await response.json() as {
				files?: Array<{ id?: string; name?: string; mime_type?: string }>;
			};
			return (data.files || [])
				.filter((file) => file.id && (/^(video\/|application\/x-mpeg)/i.test(file.mime_type || '') || /\.(mp4|mkv|webm|m3u8)$/i.test(file.name || '')))
				.map((file) => `https://pixeldrain.com/api/file/${file.id}`);
		} catch {
			return [];
		}
	}

	private extractAuthFromLeviathan(jsCode: string): string | null {
		if (!jsCode || jsCode.trimStart().startsWith('<')) return null;
		const patterns = [
			/Authorization['"\s:]+['"]Bearer\s+([A-Za-z0-9_\-.=+/]{16,})['"]/i,
			/['"]Bearer\s+([A-Za-z0-9_\-.=+/]{20,})['"]/,
			/authorization\s*[:=]\s*['"]([A-Za-z0-9_\-.=+/]{20,})['"]/i,
			/auth(?:Token|Key|Header)?\s*[:=]\s*['"]([A-Za-z0-9_\-.=+/]{20,})['"]/i
		];
		for (const pattern of patterns) {
			const match = jsCode.match(pattern);
			if (match?.[1]) return match[1].replace(/^Bearer\s+/i, '').trim();
		}
		return null;
	}

	private async resolveAuthorization(authScriptUrl: string, referer: string): Promise<string> {
		if (this.cachedAuth) return this.cachedAuth;
		try {
			const jsCode = await this.cfFetch(authScriptUrl, {
				Accept: '*/*',
				Referer: referer,
				'X-Requested-With': 'XMLHttpRequest'
			});
			const token = this.extractAuthFromLeviathan(jsCode);
			if (token) {
				this.cachedAuth = token;
				return token;
			}
		} catch {
			/* fall through */
		}
		return this.FALLBACK_AUTH;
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

	private animeSeriesId(href: string): string {
		const path = this.cleanId(href);
		const m = path.match(/\/anime\/(\d+)\/([^/]+)/i);
		if (m) return `/anime/${m[1]}/${m[2]}`;
		const stripped = path.replace(/\/episode\/.+$/i, '');
		return stripped || path;
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-setbg') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/episode[_/-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/pixeldrain\.com\/api\/file\//i.test(u)) return 'mp4';
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return t
			.replace(/Subtitle Indonesia/gi, '')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/quick/ongoing?order_by=updated&page=${p}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		const pushCard = ($el: cheerio.Cheerio<any>) => {
			const $a = $el.find('a').first();
			const href = $a.attr('href') || '';
			if (!href || !/\/anime\//i.test(href)) return;

			const id = this.animeSeriesId(href);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const title =
				this.cleanTitle(
					$el.find('h5 a, h5, .product__item__text h5, .title').first().text().trim() ||
						$a.attr('title') ||
						$a.text().trim()
				) || id;

			const cover = this.absUrl(
				this.imgSrc(
					$el.find('.product__item__pic.set-bg, .product__item__pic, .set-bg, img').first()
				)
			);

			const epBadgeText =
				$el
					.find('div.ep span, .ep, .episode, .badge')
					.first()
					.text()
					.replace(/\s+/g, ' ')
					.trim() || '';
			const latestEpisode = this.parseEpisodeNumber(epBadgeText, href) || undefined;

			let status: string | undefined;
			const stRaw = $el.find('.status, .badge, .label').text();
			if (/ongoing|sedang tayang/i.test(stRaw)) status = 'Ongoing';
			else if (/selesai|completed|finished/i.test(stRaw)) status = 'Completed';

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				latestEpisode,
				status,
				type: 'TV'
			});
		};

		$('div.product__item').each((_, el) => pushCard($(el)));

		if (out.length === 0) {
			$(
				'.anime-list .item, .listupd .bs, .bsx, article, .card, .grid-item, .col-lg-4.col-md-6'
			).each((_, el) => pushCard($(el)));
		}

		return out.slice(0, this.targetPerPage);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const path = `/anime?search=${encodeURIComponent(q)}&order_by=latest&page=${page}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('div.product__item, #animeList div.col-lg-4, .anime-item, article').each((_, el) => {
			const $el = $(el);
			const $a = $el.find('a').first();
			const href = $a.attr('href') || '';
			if (!href || !/\/anime\//i.test(href)) return;

			const id = this.animeSeriesId(href);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const title = this.cleanTitle(
				$el.find('h5 a, h5, .title, h2, h3').first().text().trim() ||
					$a.attr('title') ||
					$a.text().trim()
			);
			if (!title) return;

			const cover = this.absUrl(
				this.imgSrc(
					$el.find('.product__item__pic.set-bg, .product__item__pic, .set-bg, img').first()
				)
			);

			out.push({
				id,
				title,
				cover,
				sourceId: this.id
			});
		});

		return out;
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^japanese$|^judul\s*jepang$|^japan$/, 'japanese'],
			[/^english$|^judul\s*inggris$/, 'english'],
			[/^synonyms?$|^judul\s*lain$|^alt$/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type$|^tipe$/, 'type'],
			[/^source$|^sumber$/, 'source'],
			[/^duration$|^durasi$/, 'duration'],
			[/^total\s*episodes?$|^episodes?$|^episode$/, 'total episodes'],
			[/^season$|^musim$/, 'season'],
			[/^studios?$/, 'studio'],
			[/^producers?$|^produser$/, 'producers'],
			[/^released?$|^rilis$|^aired$|^tayang$/, 'released'],
			[/^score$|^rating$|^skor$/, 'score']
		];
		for (const [re, key] of map) {
			if (re.test(k)) return key;
		}
		return null;
	}

	private extractMeta($: cheerio.CheerioAPI): Record<string, string> {
		const meta: Record<string, string> = {};

		const setMeta = (rawKey: string, value: string) => {
			const key = this.normalizeMetaKey(rawKey);
			if (!key) return;
			const v = value.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 200) return;
			if (meta[key] && meta[key].length <= v.length && meta[key].length < 40) return;
			meta[key] = v;
		};

		$('.anime__details__widget li, .anime__details__widget ul li, .details-info li, .info li').each(
			(_, el) => {
				const $el = $(el);
				const $b = $el.find('b, strong, span').first();
				const full = $el.text().replace(/\s+/g, ' ').trim();

				if ($b.length) {
					const label = $b.text().replace(/:/g, '').trim();
					const value = $el
						.clone()
						.children('b, strong, span')
						.remove()
						.end()
						.text()
						.replace(/^[:\s]+/, '')
						.trim();
					if (label && value) setMeta(label, value);
					else if (full.includes(':')) {
						const [l, ...rest] = full.split(':');
						setMeta(l, rest.join(':'));
					}
					return;
				}

				const colon = full.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s]{1,24}?)\s*:\s*(.+)$/);
				if (colon) setMeta(colon[1], colon[2]);
			}
		);

		$('.spe span, .infoanime .spe span, .anime-info span, .detail span').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			const m = t.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s]{1,24}?)\s*:\s*(.+)$/);
			if (m) setMeta(m[1], m[2]);
		});

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg, .anime__details__rating')
				.first()
				.text()
				.replace(/[^\d.]/g, '')
				.trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba|selesai)\b/i);
			if (m) {
				const s = m[1].toLowerCase();
				meta['status'] =
					s === 'selesai' || s === 'complete' || s === 'finished'
						? 'Completed'
						: s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
			} else if (st.length > 30) {
				delete meta['status'];
			}
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 20) delete meta['type'];
		}

		return meta;
	}

	private splitMetaList(value?: string): string[] | undefined {
		const items = value
			?.split(/[,;/|]/)
			.map((item) => item.trim())
			.filter((item) => item && item.length < 60);
		return items?.length ? items : undefined;
	}

	private extractGenres($: cheerio.CheerioAPI): string[] {
		const genres: string[] = [];
		const seen = new Set<string>();

		const add = (g: string) => {
			const v = g.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 28) return;
			if (/^(more|genre|genres|genred|\d+)$/i.test(v)) return;
			const key = v.toLowerCase();
			if (seen.has(key)) return;
			seen.add(key);
			genres.push(v);
		};

		const selectors = [
			'.anime__details__widget a[href*="genre"]',
			'.anime__details__widget li:contains("Genre") a',
			'.genre-info a',
			'.genxed a',
			'.genres a',
			'a[href*="/genre/"]',
			'a[href*="/properties/genre/"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => add($(el).text()));
			if (genres.length) break;
		}

		if (!genres.length) {
			const blob = $('.anime__details__widget, .anime__details__text, .info').text();
			const m = blob.match(
				/Genre\s*:?\s*([A-Za-z0-9][A-Za-z0-9\s,/&-]{2,120}?)(?:\n|Status|Type|Tipe|Studio|Score|Episode|$)/i
			);
			if (m?.[1]) {
				for (const part of m[1].split(/[,|/]/)) add(part);
			}
		}

		return genres;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const path = this.cleanId(animeId);
		const seriesPath = path.startsWith('/anime/') ? path : `/anime/${path.replace(/^\//, '')}`;
		const pagePath = seriesPath.endsWith('/') ? seriesPath : `${seriesPath}/`;

		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);

		const title =
			$('.anime__details__title > h3, .anime__details__title h3, h1, h3.title')
				.first()
				.text()
				.replace(/\s*Sub Indo\s*$/i, '')
				.trim() ||
			seriesPath.split('/').pop() ||
			seriesPath;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('.anime__details__pic').attr('data-setbg') ||
				this.imgSrc($('.anime__details__pic img, .thumb img, .poster img').first())
		);

		const description = $('.anime__details__text > p, .anime__details__text p, .sinopsis, .desc')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();

		const meta = this.extractMeta($);
		const status = meta['status'] || undefined;
		const type = meta['type'] || 'TV';
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const synonyms = this.splitMetaList(meta['synonyms']);
		const sourceMaterial = meta['source'] || undefined;
		const duration = meta['duration'] || undefined;
		const totalEpisodes = meta['total episodes'] || undefined;
		const season = meta['season'] || undefined;
		const released = meta['released'] || undefined;
		const score = meta['score'] || undefined;
		const yearRaw = released || season || '';
		const yearMatch = yearRaw.match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
		const genres = this.extractGenres($);
		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		const collectEpisodes = ($doc: cheerio.CheerioAPI) => {
			const selectors = [
				'#episodeLists a.btn, #episodeLists a.ep-button, a.ep-button',
				'#animeEpisodes a',
				'a.btn.btn-sm.btn-danger',
				'.episode-list a',
				'a[href*="/episode/"]'
			].join(', ');

			$doc(selectors).each((_, el) => {
				const $a = $doc(el);
				const href = $a.attr('href') || '';
				if (!href || !/episode/i.test(href)) return;
				const id = this.cleanId(href);
				if (seenEp.has(id)) return;
				if (id.includes('/anime/') && !/\/episode\//i.test(id)) return;
				seenEp.add(id);

				const epTitle = $a.text().replace(/\s+/g, ' ').trim() || `Episode ${id}`;
				const number = this.parseEpisodeNumber(epTitle, id) || episodes.length + 1;

				episodes.push({
					id,
					title: epTitle,
					number,
					date: undefined
				});
			});
		};

		const dataContent = $('#episodeLists').attr('data-content') || '';
		if (dataContent.trim()) {
			collectEpisodes(cheerio.load(dataContent));
		}
		collectEpisodes($);

		if (episodes.length > 0 && episodes.length < 50) {
			for (let i = 2; i <= 15; i++) {
				try {
					const moreHtml = await this.fetchHtml(`${pagePath}?page=${i}`);
					const $more = cheerio.load(moreHtml);
					const before = episodes.length;
					const dc = $more('#episodeLists').attr('data-content') || '';
					if (dc.trim()) collectEpisodes(cheerio.load(dc));
					collectEpisodes($more);
					if (episodes.length === before) break;
				} catch {
					break;
				}
			}
		}

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;
		const totalEpisodesFinal =
			totalEpisodes ||
			(episodes.length > 0 ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

		return {
			id: this.animeSeriesId(pagePath),
			title,
			cover,
			sourceId: this.id,
			type,
			status,
			latestEpisode,
			year,
			description,
			genres,
			studios,
			japaneseTitle: meta['japanese'] || undefined,
			englishTitle: meta['english'] || undefined,
			synonyms,
			sourceMaterial,
			duration,
			totalEpisodes: totalEpisodesFinal,
			season,
			producers,
			released,
			score,
			episodes
		};
	}

	private parseMixConfig(js: string): {
		prefixAuthRoute: string;
		authRouteParam: string;
		authKey: string;
		authToken: string;
		pageTokenKey: string;
		streamServerKey: string;
	} {
		const cfg = (key: string) => {
			const m =
				js.match(new RegExp(`\\b${key}\\s*:\\s*['"]([^'"]+)['"]`)) ||
				js.match(new RegExp(`${key}\\s*=\\s*['"]([^'"]+)['"]`));
			return m?.[1] || '';
		};
		return {
			prefixAuthRoute: cfg('MIX_PREFIX_AUTH_ROUTE_PARAM'),
			authRouteParam: cfg('MIX_AUTH_ROUTE_PARAM'),
			authKey: cfg('MIX_AUTH_KEY'),
			authToken: cfg('MIX_AUTH_TOKEN'),
			pageTokenKey: cfg('MIX_PAGE_TOKEN_KEY') || 'pageToken',
			streamServerKey: cfg('MIX_STREAM_SERVER_KEY') || 'stream_server'
		};
	}

	private randomId(len = 6): string {
		const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
		let s = '';
		for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
		return s;
	}

	private async cfFetch(
		url: string,
		extraHeaders: Record<string, string> = {},
		method: 'GET' | 'POST' = 'GET',
		body?: string
	): Promise<string> {
		const full = url.startsWith('http') ? url : this.absUrl(url);

		if (method === 'GET' && !extraHeaders['X-Requested-With'] && !extraHeaders['X-CSRF-TOKEN']) {
			try {
				return await this.fetchHtml(full);
			} catch {
				/* fall through */
			}
		}

		const baseHeaders: Record<string, string> = {
			...this.headers,
			Referer: this.baseUrl + '/',
			...extraHeaders
		};
		if (method === 'POST') {
			baseHeaders['Content-Type'] =
				baseHeaders['Content-Type'] || 'application/x-www-form-urlencoded; charset=UTF-8';
		}

		const headers = applyCfSessionHeaders(full, baseHeaders);
		const session = getCfSession(full);
		if (session?.userAgent) headers['User-Agent'] = session.userAgent;

		const res = await fetch(full, {
			method,
			headers,
			body: method === 'POST' ? body : undefined,
			redirect: 'follow'
		});
		const text = await res.text();
		if (/just a moment|cf-browser-verification|challenge-platform/i.test(text)) {
			await this.fetchHtml(full.split('?')[0]);
			const headers2 = applyCfSessionHeaders(full, baseHeaders);
			const session2 = getCfSession(full);
			if (session2?.userAgent) headers2['User-Agent'] = session2.userAgent;
			const retry = await fetch(full, {
				method,
				headers: headers2,
				body: method === 'POST' ? body : undefined,
				redirect: 'follow'
			});
			return await retry.text();
		}
		if (!res.ok) throw new Error(`HTTP ${res.status} for ${full}`);
		return text;
	}

	private async collectDownloadsFromHtml(
		$: cheerio.CheerioAPI,
		pushStream: (label: string, url: string, forceType?: AnimeStreamType) => void
	): Promise<void> {
		const collectMirrorLinks = ($.root().find('#animeDownloadLink a[href], #downloadLinkSection a[href], .anime_episode_links a[href]').toArray());
		for (const el of collectMirrorLinks) {
			const href = ($(el).attr('href') || '').trim();
			const label = $(el).text().replace(/\s+/g, ' ').trim() || 'Download';
			if (!href || href === '#') continue;

			const pixeldrain = this.resolvePixeldrain(href);
			if (pixeldrain) {
				if (/pixeldrain\.com\/d\//i.test(href)) {
					const folderFiles = await this.resolvePixeldrainFolder(href);
					for (const fileUrl of folderFiles) {
						pushStream(`${label || 'Pixeldrain'} · Stream`, fileUrl, 'mp4');
					}
				} else {
					pushStream(`${label || 'Pixeldrain'} · Stream`, pixeldrain, 'mp4');
				}
				pushStream(`${label || 'Pixeldrain'} · Download`, href, 'download');
				continue;
			}

			if (/^https?:\/\//i.test(href) && /pixeldrain\.com\/(?:u|d)\//i.test(href)) {
				const id = href.match(/pixeldrain\.com\/(?:u|d)\/([a-zA-Z0-9]+)/i)?.[1];
				if (id) {
					pushStream(`${label || 'Pixeldrain'} · Stream`, `https://pixeldrain.com/api/file/${id}`, 'mp4');
					pushStream(`${label || 'Pixeldrain'} · Download`, href, 'download');
					continue;
				}
			}

			if (/\.(mp4|mkv|webm)(\?|$)/i.test(href)) {
				pushStream(label, href, 'mp4');
			} else if (/\.m3u8(\?|$)/i.test(href)) {
				pushStream(label, href, 'hls');
			} else if (/mega(\.co)?\.nz|gofile\.io|transfer\.it|kuramadrive\.com|kuramadrive/i.test(href)) {
				pushStream(label, href, 'embed');
			}
		}

		const downloadSelectors = [
			'#animeDownloadLink',
			'#downloadLinkSection',
			'.download-eps',
			'.download',
			'.dl-box',
			'.list-download',
			'.mirror',
			'.download-content',
			'.box-download',
			'#download',
			'.downloady',
			'.rld',
			'.download-link',
			'.dlbox'
		].join(', ');

		const handleHref = (href: string, label: string) => {
			if (!href || href === '#' || /^javascript:/i.test(href)) return;

			// Pixeldrain → direct API as stream + page as download
			const pd = this.resolvePixeldrain(href);
			if (pd) {
				pushStream(`${label} · Pixeldrain`, pd, 'mp4');
				pushStream(`${label} · Pixeldrain DL`, href, 'download');
				return;
			}

			const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
			const isHls = /\.m3u8(\?|$)/i.test(href);

			if (isDirectVideo || isHls) {
				pushStream(label, href, isDirectVideo ? 'mp4' : 'hls');
				return;
			}

			if (
				/mega\.nz|mediafire|gofile|acefile|krakenfiles|racaty|zippyshare|solidfiles|userscloud|dropbox|drive\.google/i.test(
					href
				)
			) {
				pushStream(label, href, 'download');
			}
		};

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				const label = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
				handleHref(href, label);
			});

		$('#animeDownloadLink h6, #downloadLinkSection h6').each((_, el) => {
			const quality = $(el).text().replace(/\s+/g, ' ').trim();
			let $n = $(el).next();
			while ($n.length && !$n.is('h6') && !$n.is('br')) {
				if ($n.is('a[href]')) {
					const href = ($n.attr('href') || '').trim();
					const hostText = $n.text().replace(/\s+/g, ' ').trim() || 'Link';
					const label = `${quality} — ${hostText}`;
					handleHref(href, label);
				}
				$n = $n.next();
			}
		});
	}

	private async extractPlayerFromHtml(
		html: string,
		pushStream: (label: string, url: string, forceType?: AnimeStreamType) => void,
		labelPrefix = 'Server'
	): Promise<void> {
		const $ = cheerio.load(html);

		$('video#player source[src], #player source[src], video source[src], video[src]').each(
			(i, el) => {
				const src = ($(el).attr('src') || '').trim();
				const size = ($(el).attr('size') || '').trim();
				if (!src) return;
				const label = size ? `${labelPrefix} ${size}p` : `${labelPrefix} ${i + 1}`;
				pushStream(label, src);
			}
		);

		$(
			'div.iframe-container iframe, #player iframe, .player iframe, .anime__video__player iframe, iframe[src], iframe[data-src]'
		).each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|twitter|doubleclick/i.test(src)) return;
			pushStream(`${labelPrefix} ${i + 1}`, src);
		});

		$('[data-src*="http"], [data-url*="http"]').each((i, el) => {
			const src = ($(el).attr('data-src') || $(el).attr('data-url') || '').trim();
			if (!src || /chatango|discord|ads/i.test(src)) return;
			if (/\.(mp4|m3u8|mkv)(\?|$)/i.test(src) || /embed|player|filemoon|stream/i.test(src)) {
				pushStream(`${labelPrefix} data ${i + 1}`, src);
			}
		});

		await this.collectDownloadsFromHtml($, pushStream);
	}

	private async createStreamSession(html: string, episodeUrl: string): Promise<{
		csrf: string;
		pageToken: string;
		assets: {
			prefixAuthRoute: string;
			authRouteParam: string;
			authKey: string;
			authToken: string;
			pageTokenKey: string;
			streamServerKey: string;
		};
		authScriptUrl: string;
		authorization: string;
	} | null> {
		const $ = cheerio.load(html);

		const csrf =
			$('meta[name="csrf-token"]').attr('content')?.trim() ||
			$('meta[name=csrf-token]').attr('content')?.trim() ||
			'';
		if (!csrf) {
			console.warn('[kuramanime] no csrf-token');
			return null;
		}

		let kk =
			$('[data-kk]').first().attr('data-kk')?.trim() ||
			(html.match(/data-kk=["']([^"']+)["']/) || [])[1] ||
			'app-config-js';

		let assets = this.cachedMix;
		if (!assets?.authRouteParam) {
			try {
				const jsText = await this.cfFetch(`/assets/js/${kk}.js`, {
					Accept: '*/*',
					Referer: episodeUrl
				});
				if (jsText && !jsText.trimStart().startsWith('<')) {
					assets = this.parseMixConfig(jsText);
					if (assets.authRouteParam) this.cachedMix = assets;
					else console.warn('[kuramanime] MIX_* empty in', kk);
				} else {
					console.warn('[kuramanime] app-config JS blocked/challenged');
				}
			} catch (err) {
				console.warn('[kuramanime] mix config fetch failed', err);
			}
		}

		assets = assets || {
			prefixAuthRoute: '',
			authRouteParam: '',
			authKey: '',
			authToken: '',
			pageTokenKey: 'pageToken',
			streamServerKey: 'stream_server'
		};

		if (!assets.authRouteParam) {
			console.warn('[kuramanime] missing MIX_AUTH_ROUTE_PARAM — cannot get pageToken');
			return null;
		}

		const tokenAuthPath =
			$('input#tokenAuthJs').attr('value')?.trim() ||
			`/storage/leviathan.js?v=${Date.now()}`;
		const authScriptUrl = tokenAuthPath.startsWith('http')
			? tokenAuthPath
			: this.absUrl(tokenAuthPath);

		const fuckId = assets.authKey ? `${assets.authKey}:${assets.authToken}` : '';
		const tokenHeaders: Record<string, string> = {
			'X-Request-ID': this.randomId(),
			'X-Request-Index': '0',
			'X-CSRF-TOKEN': csrf,
			'X-Requested-With': 'XMLHttpRequest',
			Accept: '*/*',
			Referer: episodeUrl
		};
		if (fuckId) tokenHeaders['X-Fuck-ID'] = fuckId;

		let pageToken = '';
		const routes = [
			`/assets/${assets.authRouteParam}`,
			assets.prefixAuthRoute
				? `/${String(assets.prefixAuthRoute).replace(/^\//, '')}${assets.authRouteParam}`
				: ''
		].filter((r) => r.length > 2);

		for (const route of routes) {
			try {
				const tokenText = (await this.cfFetch(route, tokenHeaders)).trim();
				if (tokenText && !tokenText.startsWith('<') && tokenText.length < 800) {
					pageToken = tokenText;
					break;
				}
			} catch (err) {
				console.warn('[kuramanime] pageToken route failed', route, err);
			}
		}

		if (!pageToken) {
			console.warn('[kuramanime] pageToken empty after routes', routes);
			return null;
		}

		let authorization = this.FALLBACK_AUTH;
		try {
			authorization = await this.resolveAuthorization(authScriptUrl, episodeUrl);
		} catch {
			/* fallback */
		}

		return {
			csrf,
			pageToken,
			assets,
			authScriptUrl,
			authorization
		};
	}

	private isExternalEmbedServer(server: string): boolean {
		return /^(mega|filemoon|filelions|streamwish|doodstream|vidguard|streamtape|mp4upload|okru|yourupload|lulustream|voe)$/i.test(
			server.trim()
		);
	}

	private isLocalDriveServer(server: string): boolean {
		return /kuramadrive|archive/i.test(server);
	}

	private async harvestMediaFromPostHtml(
		postHtml: string,
		server: string,
		pushStream: (label: string, url: string, forceType?: AnimeStreamType) => void
	): Promise<void> {
		const $p = cheerio.load(postHtml);

		$p('#player source, video#player source, video source, source[src], video[src]').each(
			(i, el) => {
				const src = ($p(el).attr('src') || '').trim();
				const size = ($p(el).attr('size') || '').trim();
				if (!src) return;
				pushStream(size ? `${server} ${size}p` : `${server} ${i + 1}`, src);
			}
		);

		$p(
			'div.iframe-container iframe, #player iframe, .player iframe, .anime__video__player iframe, iframe[src], iframe[data-src]'
		).each((_, el) => {
			const src = ($p(el).attr('src') || $p(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|twitter|doubleclick|kuramachat/i.test(src)) return;
			pushStream(server, src, 'embed');
		});

		const urlMatches = postHtml.match(/https?:\/\/[^\s"'<>\\]+/g) || [];
		for (const raw of urlMatches) {
			const u = raw.replace(/\\\//g, '/').replace(/&amp;/g, '&');
			if (this.isIntroBumper(u)) continue;
			if (/chatango|discord|doubleclick|googlesyndication|adservice/i.test(u)) continue;

			const pd = this.resolvePixeldrain(u);
			if (pd) {
				pushStream(`${server} · Pixeldrain`, pd, 'mp4');
				continue;
			}
			if (/pixeldrain\.com\/d\/([a-zA-Z0-9]+)/i.test(u)) {
				const folderFiles = await this.resolvePixeldrainFolder(u);
				for (const fileUrl of folderFiles) {
					pushStream(`${server} · Pixeldrain`, fileUrl, 'mp4');
				}
				pushStream(`${server} · Pixeldrain Download`, u, 'download');
				continue;
			}

			if (/\.(m3u8|mp4|mkv|webm)(\?|$)/i.test(u)) {
				pushStream(`${server} media`, u);
				continue;
			}

			if (/X-Amz-Algorithm=AWS4-HMAC-SHA256/i.test(u) || /X-Amz-Signature=/i.test(u)) {
				const type: AnimeStreamType = /\.m3u8/i.test(u)
					? 'hls'
					: /\.(mp4|mkv|webm)/i.test(u)
						? 'mp4'
						: 'download';
				pushStream(`${server} signed`, u, type);
			}
		}

		await this.collectDownloadsFromHtml($p, pushStream);
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (
				/chatango|discord\.com|doubleclick|googlesyndication|adservice|kuramachat/i.test(abs)
			) {
				return;
			}
			if (this.isIntroBumper(abs)) return;
			seen.add(abs);

			const type: AnimeStreamType = forceType || this.detectStreamType(abs);

			const headers: Record<string, string> = {
				Referer: this.baseUrl + '/'
			};
			// Pixeldrain direct API often happier with its own referer
			if (/pixeldrain\.com\/api\/file\//i.test(abs)) {
				headers.Referer = 'https://pixeldrain.com/';
			}

			streams.push({
				label: label || 'Server',
				url: abs,
				type,
				headers
			});
		};

		const playableCount = () =>
			streams.filter((s) => s.type === 'hls' || s.type === 'mp4' || s.type === 'embed').length;

		try {
			const path = this.cleanId(episodeId);
			const pagePath = path.endsWith('/') ? path : `${path}/`;
			const episodeUrl = this.absUrl(pagePath);

			let html = '';
			try {
				html = await this.fetchHtml(pagePath);
			} catch (err) {
				console.warn('[kuramanime] episode page fetch failed', err);
				return [];
			}

			if (!html || /just a moment|cf-browser-verification|challenge-platform/i.test(html)) {
				console.warn('[kuramanime] episode page blocked by CF');
				return [];
			}

			const $ = cheerio.load(html);

			await this.extractPlayerFromHtml(html, pushStream, 'Embed');
			await this.collectDownloadsFromHtml($, pushStream);

			const session = await this.createStreamSession(html, episodeUrl);
			if (!session) {
				console.warn(
					'[kuramanime] stream session failed (csrf/MIX/pageToken) — embed POST skipped'
				);
			}

			const servers = $('select#changeServer option, #changeServer option')
				.map((_, el) => ($(el).attr('value') || '').trim())
				.get()
				.filter(Boolean);

			const preferredOrder = [
				'filemoon',
				'filelions',
				'mega',
				'streamwish',
				'doodstream',
				'vidguard',
				'streamtape',
				'mp4upload',
				'kuramadrive',
				'archive',
				'archive-v2'
			];
			let uniqueServers = [
				...preferredOrder.filter((s) => servers.includes(s)),
				...servers.filter((s) => !preferredOrder.includes(s))
			];
			if (!uniqueServers.length) {
				uniqueServers = ['filemoon', 'mega', 'streamwish', 'kuramadrive'];
			}

			uniqueServers = uniqueServers.slice(0, 8);

			// --- Download mirrors (pixeldrain / mega / gofile / kdrive) ---
if (session) {
	const pageTokenKey = session.assets.pageTokenKey || 'pageToken';
	const streamServerKey = session.assets.streamServerKey || 'stream_server';

	try {
		const u = new URL(episodeUrl);
		u.searchParams.set(pageTokenKey, session.pageToken);
		u.searchParams.set(streamServerKey, 'kuramadrive'); // atau server apa pun
		u.searchParams.set('page', '1');

		const dlHtml = await this.cfFetch(
			u.toString(),
			{
				Accept: 'text/html, */*; q=0.01',
				'X-Requested-With': 'XMLHttpRequest',
				'X-CSRF-TOKEN': session.csrf,
				Origin: this.baseUrl,
				Referer: episodeUrl
			},
			'POST', // coba POST dulu (sama seperti stream); kalau kosong coba GET
			new URLSearchParams({ authorization: session.authorization }).toString()
		);

		const $dl = cheerio.load(dlHtml);
		await this.collectDownloadsFromHtml($dl, pushStream);

		// fallback: scan semua a[href] di response
		$dl('a[href*="pixeldrain"], a[href*="mega.nz"], a[href*="gofile"], a[href*="transfer.it"], a[href*="kuramadrive.com"]').each(
			(_, el) => {
				const href = ($dl(el).attr('href') || '').trim();
				const label = $dl(el).text().replace(/\s+/g, ' ').trim() || 'Download';
				if (!href || href === '#') return;

				const pd = this.resolvePixeldrain(href);
				if (pd) {
					// MKV → download only; MP4 bisa coba stream
					const soft = /mkv/i.test(label) || /\.mkv/i.test(href);
					if (soft) pushStream(`${label} · Pixeldrain`, href, 'download');
					else {
						pushStream(`${label} · Pixeldrain`, pd, 'mp4');
						pushStream(`${label} · Pixeldrain DL`, href, 'download');
					}
					return;
				}
				pushStream(label, href, 'download');
			}
		);
	} catch (err) {
		console.warn('[kuramanime] download harvest failed', err);
	}
}

			if (playableCount() === 0) {
				const fallbackServers = uniqueServers
					.filter((s) => this.isExternalEmbedServer(s))
					.slice(0, 4);
				for (const server of fallbackServers) {
					try {
						let more = '';
						if (session) {
							const pageTokenKey = session.assets.pageTokenKey || 'pageToken';
							const streamServerKey = session.assets.streamServerKey || 'stream_server';
							const tryUrl = new URL(episodeUrl);
							tryUrl.searchParams.set(pageTokenKey, session.pageToken);
							tryUrl.searchParams.set(streamServerKey, server);
							tryUrl.searchParams.set('page', '1');
							more = await this.cfFetch(
								tryUrl.toString(),
								{
									Accept: 'text/html, */*; q=0.01',
									Referer: episodeUrl,
									Origin: this.baseUrl,
									'X-Requested-With': 'XMLHttpRequest',
									'X-CSRF-TOKEN': session.csrf
								},
								'POST',
								new URLSearchParams({ authorization: session.authorization }).toString()
							);
						}

						if (!more || /Terjadi kesalahan saat mengambil video/i.test(more)) {
							const streamServerKey =
								session?.assets.streamServerKey || 'stream_server';
							const tryUrl = new URL(episodeUrl);
							tryUrl.searchParams.set(streamServerKey, server);
							tryUrl.searchParams.set('page', '1');
							more = await this.cfFetch(tryUrl.toString(), {
								Accept: 'text/html, */*; q=0.01',
								Referer: episodeUrl,
								'X-Requested-With': 'XMLHttpRequest'
							});
						}
						if (more && !/just a moment|challenge-platform/i.test(more)) {
							await this.harvestMediaFromPostHtml(more, server, pushStream);
						}
						if (playableCount() > 0) break;
					} catch (err) {
						console.warn('[kuramanime] fallback GET failed', server, err);
					}
				}
			}

			if (streams.length === 0) {
				await this.collectDownloadsFromHtml($, pushStream);
			}

			if (playableCount() === 0 && streams.length > 0) {
				console.warn(
					'[kuramanime] only download/non-playable links; kuramadrive needs browser session'
				);
			} else if (streams.length === 0) {
				console.warn('[kuramanime] streams empty after all strategies');
			}
		} catch (err) {
			console.warn('[kuramanime] getEpisodeStreams error', err);
		}

		return streams;
	}
}

export default KuramanimeSource;