/**
 * Kuramanime (v20.kuramanime.ing)
 *
 * Latest  : /  (section latest / product__item)  &  /quick/ongoing?order_by=updated&page={n}
 * Search  : /anime?search={q}&order_by=latest&page={n}
 * Detail  : /anime/{id}/{slug}
 * Episode : /anime/{id}/{slug}/episode/{n}
 * Streams : iframe player (same as site) + select#changeServer + download links
 *
 * ID format:
 *   anime   : /anime/{id}/{slug}
 *   episode : /anime/{id}/{slug}/episode/{n}
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf (Byparr + cookie jar)
 * Target homepage: ~24 judul dari latest update / ongoing
 */

import * as cheerio from 'cheerio';
import vm from 'node:vm';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { applyCfSessionHeaders, getCfSession } from '../../../lib/cfCookieJar';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

export class KuramanimeSource extends BaseAnimeSource implements IAnimeSource {
	id = 'kuramanime';
	name = 'Kuramanime';
	baseUrl = 'https://v20.kuramanime.ing';

	private readonly targetPerPage = 24;
	private readonly FALLBACK_AUTH = 'kJuHHkaqcBFXiGMHQf6bJw8YAyDcwGD8Ur';
	private cachedAuth: string | null = null;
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

	private extractAuthFromLeviathan(jsCode: string): string | null {
		if (!jsCode || jsCode.trim().startsWith('<')) return null;

		let extracted = 'FAILED_EMPTY';
		const host = (() => {
			try {
				return new URL(this.baseUrl).hostname;
			} catch {
				return 'v20.kuramanime.ing';
			}
		})();

		const sandbox: Record<string, any> = {
			window: {} as Record<string, any>,
			global: {} as Record<string, any>,
			document: {
				createElement: () => ({}),
				getElementsByTagName: () => [],
				querySelector: () => null,
				querySelectorAll: () => []
			},
			navigator: { userAgent: this.headers['User-Agent'] || 'Mozilla/5.0' },
			location: { hostname: host, href: this.baseUrl, protocol: 'https:' },
			console: { log() {}, warn() {}, error() {}, info() {} },
			setTimeout: (fn: Function) => {
				try {
					fn();
				} catch {
					/* ignore */
				}
				return 0;
			},
			clearTimeout() {},
			setInterval() {
				return 0;
			},
			clearInterval() {}
		};
		sandbox.window = sandbox;
		sandbox.global = sandbox;
		sandbox.globalThis = sandbox;

		const capture = (opts: any) => {
			const h = opts?.headers || opts?.header || {};
			const auth =
				h['Authorization'] ||
				h['authorization'] ||
				h['AUTHORIZATION'] ||
				(typeof opts === 'string' ? null : null);
			if (auth && typeof auth === 'string' && auth.length > 8) {
				extracted = auth;
			}
		};

		sandbox.fetch = (url: string, options?: any) => {
			capture(options || {});
			return Promise.resolve({
				ok: true,
				status: 200,
				text: async () => '',
				json: async () => ({}),
				headers: { get: () => null }
			});
		};

		const jq: any = (opts: any) => {
			if (opts && typeof opts === 'object') capture(opts);
			return {
				done() {
					return this;
				},
				fail() {
					return this;
				},
				always() {
					return this;
				},
				then() {
					return this;
				}
			};
		};
		jq.ajax = (opts: any) => {
			capture(opts || {});
			return jq(opts);
		};
		jq.get = jq.ajax;
		jq.post = jq.ajax;
		sandbox.$ = jq;
		sandbox.jQuery = jq;
		sandbox.window.$ = jq;
		sandbox.window.jQuery = jq;
		sandbox.window.fetch = sandbox.fetch;

		try {
			vm.runInNewContext(jsCode, sandbox, { timeout: 3000, displayErrors: false });
		} catch {
		}

		if (extracted === 'FAILED_EMPTY') {
			for (const key of Object.keys(sandbox.window || {})) {
				const val = sandbox.window[key];
				if (typeof val === 'function' && key !== 'fetch' && key !== '$' && key !== 'jQuery') {
					try {
						val('https://dummy', 'GET', '{}');
					} catch {
						/* ignore */
					}
					try {
						val({ url: 'https://dummy', headers: {} });
					} catch {
						/* ignore */
					}
				}
			}
		}

		if (extracted === 'FAILED_EMPTY') {
			const patterns = [
				/Authorization['"\s:]+['"]Bearer\s+([A-Za-z0-9_\-.=+/]{16,})['"]/i,
				/['"]Bearer\s+([A-Za-z0-9_\-.=+/]{20,})['"]/,
				/authorization\s*[:=]\s*['"]([A-Za-z0-9_\-.=+/]{20,})['"]/i,
				/auth(?:Token|Key|Header)?\s*[:=]\s*['"]([A-Za-z0-9_\-.=+/]{20,})['"]/i
			];
			for (const re of patterns) {
				const m = jsCode.match(re);
				if (m?.[1]) {
					extracted = m[1];
					break;
				}
			}
		}

		if (!extracted || extracted.startsWith('FAILED') || extracted.startsWith('ERROR')) {
			return null;
		}
		return extracted.replace(/^Bearer\s+/i, '').trim();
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
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return t
			.replace(/Subtitle Indonesia/gi, '')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	// ── Latest (homepage / ongoing) ─────────────────────────────────────────
	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path =
			p <= 1
				? '/'
				: `/quick/ongoing?order_by=updated&page=${p}`;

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
				$el.find('div.ep span, .ep, .episode, .badge').first().text().replace(/\s+/g, ' ').trim() ||
				'';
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

		return out.slice(0, this.targetPerPage * (p === 1 ? 1 : 1));
	}

	// ── Search ──────────────────────────────────────────────────────────────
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

	// ── Meta helpers ────────────────────────────────────────────────────────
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
			$('.ratingvalue, .score, .rtg, .anime__details__rating').first().text().replace(/[^\d.]/g, '').trim();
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
			} else if (st.length > 30) delete meta['status'];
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
			const m = blob.match(/Genre\s*:?\s*([A-Za-z0-9][A-Za-z0-9\s,/&-]{2,120}?)(?:\n|Status|Type|Tipe|Studio|Score|Episode|$)/i);
			if (m?.[1]) {
				for (const part of m[1].split(/[,|/]/)) add(part);
			}
		}

		return genres;
	}

	// ── Details ─────────────────────────────────────────────────────────────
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
				.trim() || seriesPath.split('/').pop() || seriesPath;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('.anime__details__pic').attr('data-setbg') ||
				this.imgSrc($('.anime__details__pic img, .thumb img, .poster img').first())
		);

		const description =
			$('.anime__details__text > p, .anime__details__text p, .sinopsis, .desc')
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

		const collectEpisodes = ($root: cheerio.CheerioAPI | cheerio.Cheerio<any>) => {
			const $doc = 'load' in $root ? $root : cheerio.load($.html());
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
				if (seenEp.has(id) || id.includes('/anime/') && !/\/episode\//i.test(id)) return;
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
			const $eps = cheerio.load(dataContent);
			collectEpisodes($eps);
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

	// ── Stream helpers ──────────────────────────────────────────────────────
	private parseAssetsFromJs(js: string): {
		prefixAuthRoute: string;
		authRouteParam: string;
		authKey: string;
		authToken: string;
		pageTokenKey: string;
		streamServerKey: string;
	} {
		const cfg = (key: string) => {
			const m = js.match(new RegExp(`\\b${key}\\s*:\\s*['"]([^'"]+)['"]`));
			return m?.[1] || '';
		};
		return {
			prefixAuthRoute: cfg('MIX_PREFIX_AUTH_ROUTE_PARAM'),
			authRouteParam: cfg('MIX_AUTH_ROUTE_PARAM'),
			authKey: cfg('MIX_AUTH_KEY'),
			authToken: cfg('MIX_AUTH_TOKEN'),
			pageTokenKey: cfg('MIX_PAGE_TOKEN_KEY'),
			streamServerKey: cfg('MIX_STREAM_SERVER_KEY')
		};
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
				/* fall through to jar-aware fetch */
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

	private collectDownloadsFromHtml(
		$: cheerio.CheerioAPI,
		pushStream: (label: string, url: string, forceType?: AnimeStreamType) => void
	) {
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

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
				const isHls = /\.m3u8(\?|$)/i.test(href);
				const label = $a.text().replace(/\s+/g, ' ').trim() || 'Download';

				if (isDirectVideo || isHls) {
					pushStream(label, href, isDirectVideo ? 'mp4' : 'hls');
					return;
				}
				if (
					/mega\.nz|mediafire|gofile|pixeldrain|acefile|krakenfiles|racaty|zippyshare|solidfiles|userscloud|dropbox|drive\.google/i.test(
						href
					)
				) {
					pushStream(label, href, 'download');
				}
			});

		$('#animeDownloadLink h6, #downloadLinkSection h6').each((_, el) => {
			const quality = $(el).text().replace(/\s+/g, ' ').trim();
			let $n = $(el).next();
			while ($n.length && !$n.is('h6') && !$n.is('br')) {
				if ($n.is('a[href]')) {
					const href = ($n.attr('href') || '').trim();
					const label = `${quality} — ${$n.text().replace(/\s+/g, ' ').trim() || 'Link'}`;
					if (href && href !== '#') {
						const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
						pushStream(label, href, isDirect ? 'mp4' : 'download');
					}
				}
				$n = $n.next();
			}
		});
	}

	private extractPlayerFromHtml(
		html: string,
		pushStream: (label: string, url: string, forceType?: AnimeStreamType) => void,
		labelPrefix = 'Server'
	) {
		const $ = cheerio.load(html);

		$('video#player source[src], video source[src], video[src]').each((i, el) => {
			const src = ($(el).attr('src') || '').trim();
			const size = ($(el).attr('size') || '').trim();
			if (!src) return;
			const label = size ? `${labelPrefix} ${size}p` : `${labelPrefix} ${i + 1}`;
			pushStream(label, src);
		});

		$(
			'div.iframe-container iframe, #player iframe, .player iframe, .anime__video__player iframe, iframe[src], iframe[data-src]'
		).each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|twitter|doubleclick/i.test(src)) return;
			pushStream(`${labelPrefix} ${i + 1}`, src);
		});

		this.collectDownloadsFromHtml($, pushStream);
	}

	// ── Streams ─────────────────────────────────────────────────────────────
	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;
		const episodeUrl = this.absUrl(pagePath);
		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|adservice/i.test(abs)) return;
			if (this.isIntroBumper(abs)) return;
			seen.add(abs);
			const type: AnimeStreamType = forceType || this.detectStreamType(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type,
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		this.extractPlayerFromHtml(html, pushStream, 'Embed');

		const csrf =
			$('meta[name="csrf-token"]').attr('content')?.trim() ||
			$('meta[name=csrf-token]').attr('content')?.trim() ||
			'';
		const kk =
			$('[data-kk]').first().attr('data-kk')?.trim() ||
			(html.match(/data-kk=["']([^"']+)["']/) || [])[1] ||
			'';
		const servers = $('select#changeServer option, #changeServer option')
			.map((_, el) => ($(el).attr('value') || '').trim())
			.get()
			.filter(Boolean);
	
		const preferredOrder = [
			'filemoon',
			'filelions',
			'streamwish',
			'mega',
			'vidguard',
			'streamtape',
			'archive',
			'archive-v2',
			'kuramadrive'
		];
		let uniqueServers = [
			...preferredOrder.filter((s) => servers.includes(s)),
			...servers.filter((s) => !preferredOrder.includes(s))
		];
		if (!uniqueServers.length) {
			uniqueServers = ['kuramadrive', 'archive'];
		}

		try {
			let assets = {
				prefixAuthRoute: '',
				authRouteParam: '',
				authKey: '',
				authToken: '',
				pageTokenKey: 'pageToken',
				streamServerKey: 'stream_server'
			};

			if (kk) {
				try {
					const jsText = await this.cfFetch(`/assets/js/${kk}.js`);
					const parsed = this.parseAssetsFromJs(jsText);
					if (parsed.pageTokenKey) assets = { ...assets, ...parsed };
				} catch {
					/* ignore missing config */
				}
			}

			const tokenAuthPath =
				$('input#tokenAuthJs').attr('value')?.trim() ||
				`/storage/leviathan.js?v=${Date.now()}`;
			const authScriptUrl = tokenAuthPath.startsWith('http')
				? tokenAuthPath
				: this.absUrl(tokenAuthPath);
			const authorization = await this.resolveAuthorization(authScriptUrl, episodeUrl);

			let pageToken = '';
			if (csrf && assets.authRouteParam) {
				const fuckId = `${assets.authKey}:${assets.authToken}`;
				const tokenHeaders: Record<string, string> = {
					'X-Fuck-ID': fuckId,
					'X-Request-ID': Math.random().toString(36).slice(2, 8),
					'X-Request-Index': '0',
					'X-CSRF-TOKEN': csrf,
					'X-Requested-With': 'XMLHttpRequest',
					Authorization: `Bearer ${authorization}`
				};
				const routes = [
					`/assets/${assets.authRouteParam}`,
					`/${(assets.prefixAuthRoute || '').replace(/^\//, '')}${assets.authRouteParam}`
				].filter((r) => r.length > 2);

				for (const route of routes) {
					try {
						const tokenText = (await this.cfFetch(route, tokenHeaders)).trim();
						if (tokenText && !tokenText.startsWith('<') && tokenText.length < 800) {
							pageToken = tokenText;
							break;
						}
					} catch {
						/* next */
					}
				}
			}

			if (!pageToken) {
				pageToken =
					$('input#pageToken, input[name="pageToken"]').attr('value')?.trim() || '';
			}

			const pageTokenKey = assets.pageTokenKey || 'pageToken';
			const streamServerKey = assets.streamServerKey || 'stream_server';

			for (const server of uniqueServers.slice(0, 10)) {
				try {
					const qs = new URLSearchParams();
					if (pageToken) qs.set(pageTokenKey, pageToken);
					qs.set(streamServerKey, server);
					qs.set('page', '1');
					const postUrl = `${episodeUrl.replace(/\/$/, '')}?${qs.toString()}`;

					const postHeaders: Record<string, string> = {
						Accept: 'text/html, */*; q=0.01',
						'X-Requested-With': 'XMLHttpRequest',
						Origin: this.baseUrl,
						Referer: episodeUrl
					};
					if (csrf) postHeaders['X-CSRF-TOKEN'] = csrf;

					let postHtml = '';
					try {
						postHtml = await this.cfFetch(
							postUrl,
							postHeaders,
							'POST',
							new URLSearchParams({ authorization }).toString()
						);
					} catch {
						/* try GET fallback */
					}

					if (
						!postHtml ||
						/just a moment|cf-browser-verification|challenge-platform/i.test(postHtml)
					) {
						try {
							postHtml = await this.cfFetch(postUrl, {
								...postHeaders,
								Accept: 'text/html,application/xhtml+xml'
							});
						} catch {
							continue;
						}
					}

					if (
						postHtml &&
						!/just a moment|cf-browser-verification|challenge-platform/i.test(postHtml)
					) {
						const before = streams.length;
						this.extractPlayerFromHtml(postHtml, pushStream, server);
						if (streams.length === before && /kuramadrive/i.test(server)) {
							continue;
						}
					}
				} catch {
					/* skip server */
				}
			}

			if (streams.length === 0) {
				for (const server of uniqueServers.slice(0, 4)) {
					for (const key of ['stream_server', 'server', 's']) {
						try {
							const tryUrl = `${episodeUrl.replace(/\/$/, '')}?${key}=${encodeURIComponent(server)}&page=1`;
							const more = await this.cfFetch(tryUrl);
							this.extractPlayerFromHtml(more, pushStream, server);
							if (streams.length) break;
						} catch {
							/* ignore */
						}
					}
					if (streams.length) break;
				}
			}
		} catch {
		}

		if (streams.length === 0) {
			this.collectDownloadsFromHtml($, pushStream);
		}

		return streams;
	}
}

export default KuramanimeSource;
