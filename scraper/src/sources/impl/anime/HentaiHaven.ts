/**
 * HentaiHaven (hentaihaven.xxx)
 *
 * Latest  : /  (homepage Recently Updated)  &  /watch/?sort=latest&page={n}
 * Search  : /?s={q}&post_type=wp-manga   OR  /watch/?s={q}
 * Detail  : /watch/{slug}/
 * Episode : /watch/{slug}/episode-{n}/
 *
 * Fix 2026-12-08 (v11):
 *   - Page 1 prioritaskan path "/" (homepage) karena /watch/?sort=latest page=1 sering kosong / beda struktur
 *   - Page >=2 tetap /watch/?sort=latest&page={n}
 *   - Selector Madara + fallback a[href*="/watch/"]
 *   - Title: prioritaskan slug kalau text jelek (view count dll)
 *   - Jangan skip card hanya karena title jelek → pakai slug
 *   - Nuclear fallback: harvest semua /watch/{slug}/ via regex kalau card parse < 5 item
 *   - Episodes: filter by series slug only (hindari episode serial lain di sidebar)
 *   - Streams: embed selalu didaftarkan dulu; player-logic API + iframe HLS; header Referer iframe untuk octopusmanifest
 *   - v11: jangan treat path *sop* / anpustream player-page (…/7sop/i.mp4) sebagai direct mp4
 *   - v11: skip junk media URL (preview/thumb/fake player mp4); prefer real .m3u8
 *   - v11: sort prioritaskan HLS playable; Referer/Origin HLS dari iframe origin
 */

import * as cheerio from 'cheerio';
import * as https from 'node:https';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

const PER_PAGE_TARGET = 24;

const insecureAgent = new https.Agent({
	rejectUnauthorized: false,
	keepAlive: true
});

export class HentaiHavenSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'hentaihaven';
	name = 'HentaiHaven';
	baseUrl = 'https://hentaihaven.xxx';

	protected async fetchHtml(path: string): Promise<string> {
		const url = /^https?:\/\//i.test(path)
			? path
			: `${this.baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;

		try {
			return await super.fetchHtml(path);
		} catch (err: any) {
			const msg = String(err?.message || err || '');
			const cause = String(err?.cause?.message || err?.cause?.code || '');
			const isCertError =
				/CERT_HAS_EXPIRED|certificate has expired|UNABLE_TO_VERIFY_LEAF_SIGNATURE|self.signed/i.test(
					msg + ' ' + cause
				) || err?.cause?.code === 'CERT_HAS_EXPIRED';

			if (!isCertError) throw err;

			console.warn('[hentaihaven] CERT_HAS_EXPIRED detected → fallback insecure TLS agent');
		}

		const res = await fetch(url, {
			agent: insecureAgent,
			dispatcher: insecureAgent as any,
			headers: {
				...this.headers,
				Referer: this.baseUrl + '/',
				'User-Agent':
					this.headers['User-Agent'] ||
					'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
			},
			redirect: 'follow'
		} as RequestInit);

		const text = await res.text();

		if (
			!res.ok ||
			/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
				text.slice(0, 1500)
			)
		) {
			throw new Error(
				`HentaiHaven blocked/CF (${res.status}) on ${url}. Need stronger CF bypass.`
			);
		}

		return text;
	}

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

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/watch\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/\/episode-\d+$/i, '');
	}

	private episodeNumberFromPath(path: string): number {
		const m = String(path).match(/\/episode-(\d+(?:\.\d+)?)/i);
		return m ? parseFloat(m[1]) : 0;
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = this.episodeNumberFromPath(path);
		if (fromPath > 0) return fromPath;

		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);

		return 0;
	}

	private isPlayerPageUrl(url: string): boolean {
		const u = url.toLowerCase();
		return (
			/\.html?(\?|$)/i.test(u) ||
			/\/\d*sop\//i.test(u) ||
			/\/sop\//i.test(u) ||
			/\/player(?:\/|\?|$)/i.test(u) ||
			/\/embed(?:\/|\?|$)/i.test(u) ||
			/ha\d+\.html/i.test(u) ||
			/nhplayer|playmogo|streamsb|doodstream|dood\.|mp4upload|vidmoly|filemoon/i.test(u) ||
			/anpustream\.com\/s\/[^/]+\/\d*sop\//i.test(u) ||
			/\/s\/[0-9a-f-]{8,}\/\d*sop\//i.test(u)
		);
	}

	private isJunkMediaUrl(url: string): boolean {
		const u = url.toLowerCase();
		if (/preview|thumb|sprite|sample|poster|snapshot|banner|ads?/i.test(u)) return true;
		if (/\/[a-z]\.(mp4|webm|mkv)(\?|$)/i.test(u) && this.isPlayerPageUrl(u)) return true;
		return false;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();

		if (/\.m3u8(\?|$)/i.test(u) || /\/playlist\.m3u8/i.test(u) || /mpegurl/i.test(u)) {
			return 'hls';
		}

		if (this.isPlayerPageUrl(u)) return 'embed';

		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';

		if (/gofile|mediafire|pixeldrain|mega\.nz|krakenfiles|racaty|hxfile/i.test(u)) {
			return 'download';
		}

		return 'embed';
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-original') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private extractCover($: cheerio.CheerioAPI, $card?: cheerio.Cheerio<any>): string {
		const root = $card || $.root();
		const selectors = [
			'.c-image-hover img',
			'.summary_image img',
			'img.poster',
			'img.cover',
			'.poster img',
			'.cover img',
			'.thumb img',
			'.thumbnail img',
			'.c-image img',
			'img[itemprop="image"]',
			'.series-poster img',
			'img[src*="cover"]',
			'img[src*="poster"]',
			'img[src*="thumb"]',
			'img'
		];

		for (const sel of selectors) {
			const $img = root.find(sel).first();
			const src = this.imgSrc($img);
			if (src && !/favicon|logo|sprite|emoji|avatar|badge|placeholder|blank|1x1|pixel/i.test(src)) {
				return this.absUrl(src);
			}
		}

		const style = root.find('[style*="background"]').first().attr('style') || '';
		const m = style.match(/url\((['"]?)([^'")]+)\1\)/i);
		if (m?.[2]) return this.absUrl(m[2]);

		return '';
	}

	private isSpamDescription(text: string): boolean {
		const t = text.toLowerCase();
		return (
			t.length < 40 ||
			/watch .+ all episodes|full hd english free|hentai stream and download|online stream hentaihaven|milf hentai|rape virgin sex tentacle/i.test(
				t
			)
		);
	}

	private isBadTitle(text: string): boolean {
		const t = text.replace(/\s+/g, ' ').trim();
		if (!t || t.length < 2) return true;
		if (/^\d+$/.test(t)) return true;
		if (/^\d[\d.,]*[KkMmBb]?$/.test(t)) return true;
		if (/\d[\d.,]*[KkMmBb]/.test(t) && t.length < 18) return true;
		if (/^(uncensored|views?|rating|score)$/i.test(t)) return true;
		return false;
	}

	private titleFromSlug(id: string): string {
		const slug = decodeURIComponent(id.split('/').pop() || '');
		if (!slug || /^\d+$/.test(slug)) return '';
		return slug
			.replace(/-/g, ' ')
			.replace(/\b\w/g, (c) => c.toUpperCase())
			.trim();
	}

	private parseListCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const cardSelectors = [
			'.c-tabs-item__content',
			'.c-tabs-item',
			'.page-item-detail',
			'.page-listing-item',
			'.item-wrap',
			'.manga-item',
			'.video-block',
			'.item',
			'.post',
			'.series-item',
			'.anime-card',
			'.video-item',
			'.c-blog_item',
			'article',
			'.grid-item',
			'.browse-item',
			'.result-item',
			'.video',
			'.thumb',
			'.card',
			'.col-6',
			'.col-md-3',
			'.col-sm-6'
		];

		const candidates: cheerio.Cheerio<any>[] = [];

		for (const sel of cardSelectors) {
			const nodes = $(sel).toArray();
			if (nodes.length >= 3) {
				for (const n of nodes) candidates.push($(n));
				break;
			}
		}

		$('a[href*="/watch/"]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (/\/watch\/[^/]+\/?(?:$|\?)/i.test(href) && !/episode-/i.test(href)) {
				const $parent = $(el).closest(
					'div, article, li, .item, .card, .c-tabs-item__content, .page-item-detail, .col-6, .col-md-3'
				);
				candidates.push($parent.length ? $parent : $(el));
			}
		});

		for (const $card of candidates) {
			const $link =
				$card
					.find('a[href*="/watch/"]')
					.filter((_, a) => {
						const h = ($(a).attr('href') || '').trim();
						return /\/watch\/[^/]+\/?(?:$|\?)/i.test(h) && !/episode-/i.test(h);
					})
					.first() || $card.filter('a[href*="/watch/"]').first();

			const href = ($link.attr('href') || $card.attr('href') || '').trim();
			if (!href || /episode-/i.test(href)) continue;

			const id = this.cleanId(href);
			if (!id.startsWith('/watch/') || seen.has(id)) continue;
			seen.add(id);

			const candidatesTitle: string[] = [
				$link.attr('title') || '',
				$card.find('.post-title h3, .post-title h2, .post-title a').first().text(),
				$card.find('h3 a, h2 a, h3, h2').first().text(),
				$link.find('h2, h3, .title, .name, .entry-title, .post-title').first().text(),
				$card.find('h2, h3, .title, .name, .c-title, .entry-title, .post-title').first().text(),
				$card.find('.caption, .info .title, .details .title').first().text(),
				$link.text()
			]
				.map((t) => t.replace(/\s+/g, ' ').trim())
				.filter(Boolean);

			let title = '';
			for (const t of candidatesTitle) {
				if (!this.isBadTitle(t)) {
					title = t;
					break;
				}
			}

			if (!title || this.isBadTitle(title)) {
				title = this.titleFromSlug(id);
			}

			if (!title) continue;
			if (this.isBadTitle(title) && !this.titleFromSlug(id)) continue;
			if (this.isBadTitle(title)) title = this.titleFromSlug(id) || title;

			const cover = this.extractCover($, $card);
			const epBadge =
				$card
					.find('.episode, .ep, .badge, .c-episode, .latest-episode, .ep-num, .latest-chap, .chapter')
					.first()
					.text()
					.trim() ||
				$card.find('[class*="episode"], [class*="ep-"]').first().text().trim();

			const latestEpisode = this.parseEpisodeNumber(epBadge) || undefined;

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type: 'Hentai',
				latestEpisode
			});

			if (out.length >= PER_PAGE_TARGET) break;
		}

		if (out.length < 5) {
			const html = $.html() || '';
			const re = /href=["']([^"']*\/watch\/([^/"'?#]+)\/?)["']/gi;
			let m: RegExpExecArray | null;
			while ((m = re.exec(html)) && out.length < PER_PAGE_TARGET) {
				const rawHref = m[1];
				const slug = m[2];
				if (!slug || /episode-/i.test(slug) || /^\d+$/.test(slug)) continue;
				const id = this.cleanId(rawHref.startsWith('http') ? rawHref : `/watch/${slug}`);
				if (!id.startsWith('/watch/') || seen.has(id)) continue;
				seen.add(id);
				const title = this.titleFromSlug(id);
				if (!title) continue;
				out.push({
					id,
					title,
					cover: '',
					sourceId: this.id,
					type: 'Hentai'
				});
			}
		}

		return out;
	}

	// ── Latest ──────────────────────────────────────────────────────────────
	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);

		const paths: string[] =
			p === 1
				? [
						'/',
						'/watch/?sort=latest',
						'/watch/?sort=latest&page=1',
						'/watch/?m_orderby=latest'
					]
				: [
						`/watch/?sort=latest&page=${p}`,
						`/watch/?m_orderby=latest&page=${p}`,
						`/watch/page/${p}/?sort=latest`,
						`/page/${p}/`
					];

		for (const path of paths) {
			try {
				const html = await this.fetchHtml(path);
				if (
					/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
						html.slice(0, 1500)
					)
				) {
					console.warn('[hentaihaven] CF challenge on', path);
					continue;
				}
				const $ = cheerio.load(html);
				const list = this.parseListCards($);
				console.log(`[hentaihaven] path=${path} → ${list.length} items`);
				if (list.length) return list.slice(0, PER_PAGE_TARGET);
			} catch (e) {
				console.warn('[hentaihaven] latest failed on', path, e);
			}
		}

		return [];
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const encoded = encodeURIComponent(q);

		const paths = [
			`/?s=${encoded}&post_type=wp-manga${p > 1 ? `&page=${p}` : ''}`,
			`/watch/?s=${encoded}${p > 1 ? `&page=${p}` : ''}`,
			`/?s=${encoded}${p > 1 ? `&page=${p}` : ''}`
		];

		for (const path of paths) {
			try {
				const html = await this.fetchHtml(path);
				if (/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))) {
					continue;
				}
				const $ = cheerio.load(html);
				const list = this.parseListCards($);
				if (list.length) return list.slice(0, PER_PAGE_TARGET);
			} catch (e) {
				console.warn('[hentaihaven] search failed on', path, e);
			}
		}

		return [];
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		if (!slug) throw new Error('Invalid HentaiHaven id');

		const path = `/watch/${slug}/`;
		const html = await this.fetchHtml(path);
		if (/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))) {
			throw new Error('HentaiHaven CF blocked on detail page. Need stronger fetchWithCf.');
		}

		const $ = cheerio.load(html);

		const title =
			$('.post-title h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[property="og:title"]').attr('content')?.replace(/\s*[-|].*$/, '').trim() ||
			slug.replace(/-/g, ' ');

		const cover =
			this.extractCover($) ||
			$('meta[property="og:image"]').attr('content') ||
			$('meta[name="twitter:image"]').attr('content') ||
			'';

		let description =
			$('.description-summary p, .description, .synopsis, .summary, .entry-content p, [itemprop="description"], .c-content')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			'';

		if (this.isSpamDescription(description)) {
			description = '';
		}

		const genres: string[] = [];
		const genreSeen = new Set<string>();
		$(
			'.genres-content a, .genres a, .genre a, a[href*="/series/"], a[href*="/genre/"], .tags a, .c-genres a'
		).each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (t && t.length < 40 && !genreSeen.has(t.toLowerCase())) {
				genreSeen.add(t.toLowerCase());
				genres.push(t);
			}
		});

		const meta: Record<string, string> = {};
		const setMeta = (k: string, v: string) => {
			const key = k.toLowerCase().replace(/\s+/g, ' ').trim();
			if (key && v) meta[key] = v.trim();
		};

		$('.post-content_item, .info, .details, .meta, .c-info, .series-info, .post-meta, .entry-meta')
			.find('li, div, span, p, .summary-content')
			.each((_, el) => {
				const $el = $(el);
				const $b = $el.find('b, strong, .label, .summary-heading').first();
				if ($b.length) {
					const label = $b.text().replace(/:/g, '').trim();
					const value = $el
						.clone()
						.children('b, strong, .label, .summary-heading')
						.remove()
						.end()
						.text()
						.replace(/^[:\s]+/, '')
						.trim();
					if (label && value) setMeta(label, value);
					return;
				}
				const t = $el.text().replace(/\s+/g, ' ').trim();
				const colon = t.match(/^([A-Za-z][A-Za-z\s]{1,25}?)\s*:\s*(.+)$/);
				if (colon) setMeta(colon[1], colon[2]);
			});

		let year: number | undefined;
		const yearMatch =
			meta['released']?.match(/(20\d{2}|19\d{2})/) ||
			$('a[href*="/release/"]').first().text().match(/(20\d{2}|19\d{2})/) ||
			description.match(/(20\d{2}|19\d{2})/);
		if (yearMatch) year = parseInt(yearMatch[1], 10);

		const released =
			meta['released'] ||
			meta['release'] ||
			meta['aired'] ||
			$('a[href*="/release/"]').first().text().trim() ||
			undefined;

		const studios = this.splitList(meta['studio'] || meta['studios'] || meta['animation studio']);
		const producers = this.splitList(meta['producer'] || meta['producers'] || meta['production']);
		const status = meta['status'] || 'Completed';
		const score =
			meta['score'] ||
			meta['rating'] ||
			$('.rating, .score, [itemprop="ratingValue"], .total_votes').first().text().replace(/[^\d.]/g, '').trim() ||
			undefined;
		const duration = meta['duration'] || meta['runtime'] || undefined;
		const japaneseTitle = meta['japanese'] || meta['japanese title'] || meta['native'] || undefined;
		const englishTitle = meta['english'] || meta['english title'] || undefined;
		const synonyms = this.splitList(
			meta['synonyms'] || meta['alternative'] || meta['aka'] || meta['other names']
		);

		const episodes: AnimeEpisode[] = [];
		const epSeen = new Set<string>();
		const numberSeen = new Set<number>();
		const slugLower = slug.toLowerCase();
		const belongsToSeries = (idPath: string): boolean => {
			const p = idPath.toLowerCase();
			return p.includes(`/watch/${slugLower}/`) || p.includes(`/watch/${slugLower}?`);
		};

		$('li.wp-manga-chapter, .listing-chapters_wrap a, .version-chap a, a[href*="/episode-"]').each((_, el) => {
			const $a = $(el).is('a') ? $(el) : $(el).find('a').first();
			const href = ($a.attr('href') || '').trim();
			if (!href) return;

			const id = this.cleanId(href);
			if (!/\/episode-\d+/i.test(id)) return;
			if (!belongsToSeries(id)) return;
			if (epSeen.has(id)) return;

			const number = this.episodeNumberFromPath(id);
			if (!number || numberSeen.has(number)) return;

			epSeen.add(id);
			numberSeen.add(number);

			const epTitle =
				$a.find('.title, .name, .ep-title').text().replace(/\s+/g, ' ').trim() ||
				$a.attr('title') ||
				$a.text().replace(/\s+/g, ' ').trim() ||
				`Episode ${number}`;

			let cleanTitle = epTitle
				.replace(/\s+/g, ' ')
				.replace(/Overflow\s*Episode/i, 'Episode')
				.replace(/EP\s*0*(\d+)\s*Episode/i, 'Episode $1')
				.trim();
			if (!/episode/i.test(cleanTitle) || cleanTitle.length > 80) {
				cleanTitle = `Episode ${number}`;
			}

			const date =
				$a
					.closest('li, div, .item, .episode-item, .wp-manga-chapter')
					.find('.date, time, .ep-date, .chapter-release-date')
					.first()
					.text()
					.replace(/\s+/g, ' ')
					.trim() || undefined;

			episodes.push({
				id,
				title: cleanTitle.includes(String(number)) ? cleanTitle : `Episode ${number}`,
				number,
				date
			});
		});

		if (!episodes.length) {
			const bodyText = $('body').html() || '';
			const re = new RegExp(
				`/watch/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/episode-(\\d+)`,
				'gi'
			);
			let m: RegExpExecArray | null;
			while ((m = re.exec(bodyText))) {
				const num = parseInt(m[1], 10);
				const id = `/watch/${slug}/episode-${num}`;
				if (epSeen.has(id) || numberSeen.has(num)) continue;
				epSeen.add(id);
				numberSeen.add(num);
				episodes.push({
					id,
					title: `Episode ${num}`,
					number: num
				});
			}
		}

		episodes.sort((a, b) => a.number - b.number);

		const latestEpisode = episodes.length ? episodes[episodes.length - 1].number : undefined;
		const totalEpisodes = episodes.length
			? String(episodes.length)
			: meta['total episodes'] || meta['episodes'] || undefined;

		return {
			id: `/watch/${slug}`,
			title,
			cover: this.absUrl(cover),
			sourceId: this.id,
			type: 'Hentai',
			status,
			description,
			genres,
			studios,
			producers,
			japaneseTitle,
			englishTitle,
			synonyms,
			duration,
			totalEpisodes,
			released,
			year,
			score,
			episodes,
			latestEpisode
		};
	}

	private splitList(value?: string): string[] | undefined {
		if (!value) return undefined;
		const items = value
			.split(/[,;/|]/)
			.map((s) => s.trim())
			.filter((s) => s && s.length < 60);
		return items.length ? items : undefined;
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;

		const html = await this.fetchHtml(pagePath);
		if (/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))) {
			throw new Error('HentaiHaven CF blocked on episode page. Need stronger fetchWithCf.');
		}

		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const defaultHeaders = (): Record<string, string> => ({
			Referer: this.baseUrl + '/',
			Origin: this.baseUrl,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
		});

		const push = (
			label: string,
			url: string,
			forceType?: AnimeStreamType,
			extraHeaders?: Record<string, string>
		) => {
			let u = (url || '').trim();
			if (!u) return;
			if (u.startsWith('//')) u = 'https:' + u;
			if (!/^https?:\/\//i.test(u)) u = this.absUrl(u);
			if (!u || seen.has(u)) return;
			if (/chatango|discord|ads|facebook|twitter|googlesyndication|doubleclick|analytics/i.test(u)) {
				return;
			}
			if (this.isJunkMediaUrl(u)) return;

			let type = forceType || this.detectStreamType(u);
			if (type === 'mp4' && this.isPlayerPageUrl(u)) {
				type = 'embed';
			}
			if (type === 'mp4' && this.isJunkMediaUrl(u)) return;
			if (type === 'hls' && !/\.m3u8(\?|$)/i.test(u) && !/mpegurl/i.test(u)) {
				type = this.detectStreamType(u);
			}

			seen.add(u);

			const headers: Record<string, string> = {
				...defaultHeaders(),
				...(extraHeaders || {})
			};

			if (type === 'hls' || type === 'mp4') {
				headers['Accept'] = '*/*';
				try {
					const host = new URL(u).origin;
					if (!headers['Referer'] || headers['Referer'] === this.baseUrl + '/') {
						if (/octopus|anpustream|fdsk|bunny|cloudfront|manifest/i.test(host)) {
							headers['Referer'] = host + '/';
							headers['Origin'] = host;
						}
					}
				} catch {
					/* ignore */
				}
				if (!headers['Referer']) headers['Referer'] = this.baseUrl + '/';
			}

			const resolvedLabel =
				label ||
				(type === 'embed'
					? 'Server'
					: type === 'download'
						? 'Download'
						: type === 'hls'
							? 'Direct HLS'
							: type === 'mp4'
								? 'Direct MP4'
								: 'Stream');

			streams.push({
				label: resolvedLabel,
				url: u,
				type,
				headers
			});
		};

		const rot13 = (str: string): string =>
			str.replace(/[a-zA-Z]/g, (c) => {
				const code = c.charCodeAt(0);
				const base = code >= 97 ? 97 : 65;
				return String.fromCharCode(((code - base + 13) % 26) + base);
			});

		const decodeSecureToken = (token: string): { en: string; iv: string; uri?: string } | null => {
			try {
				let x = token.replace(/^sha512-/, '').trim();
				for (let i = 0; i < 3; i++) {
					x = rot13(x);
					x = Buffer.from(x, 'base64').toString('utf8');
				}
				const data = JSON.parse(x);
				if (data?.en && data?.iv) return data;
			} catch {
				/* ignore */
			}
			return null;
		};

		const iframeUrls: string[] = [];
		const iframeSelectors = [
			'.player_logic_item iframe',
			'#player iframe',
			'.player iframe',
			'.video-player iframe',
			'.embed-responsive iframe',
			'#pembed iframe',
			'.player-embed iframe',
			'.c-video iframe',
			'.watch-iframe iframe',
			'.video-container iframe',
			'iframe[src*="player"]',
			'iframe[src*="embed"]',
			'iframe[data-src]',
			'iframe'
		];
		for (const sel of iframeSelectors) {
			$(sel).each((_, el) => {
				const $ifr = $(el);
				const src = (
					$ifr.attr('src') ||
					$ifr.attr('data-src') ||
					$ifr.attr('data-lazy-src') ||
					''
				).trim();
				if (!src || src.startsWith('about:') || src.startsWith('javascript:')) return;
				const abs = this.absUrl(src);
				if (abs && !iframeUrls.includes(abs)) iframeUrls.push(abs);
			});
			if (iframeUrls.length) break;
		}

		iframeUrls.forEach((u, i) => {
			push(i === 0 ? 'Player Embed' : `Embed ${i + 1}`, u, 'embed');
		});

		for (const iframeUrl of iframeUrls.slice(0, 2)) {
			try {
				const iframeHtml = await this.fetchHtml(iframeUrl);

				let en = '';
				let iv = '';
				let apiBase = `${this.baseUrl}/wp-content/plugins/player-logic/`;

				const tokenMatch =
					iframeHtml.match(
						/<meta[^>]+name=["']x-secure-token["'][^>]+content=["']([^"']+)["']/i
					) ||
					iframeHtml.match(/content=["']([^"']+)["'][^>]+name=["']x-secure-token["']/i);
				if (tokenMatch?.[1]) {
					const decoded = decodeSecureToken(tokenMatch[1]);
					if (decoded) {
						en = decoded.en;
						iv = decoded.iv;
						if (decoded.uri) apiBase = decoded.uri.endsWith('/') ? decoded.uri : decoded.uri + '/';
					}
				}

				if (!en || !iv) {
					const enMatch = iframeHtml.match(/var\s+en\s*=\s*['"]([^'"]+)['"]/i);
					const ivMatch = iframeHtml.match(/var\s+iv\s*=\s*['"]([^'"]+)['"]/i);
					if (enMatch?.[1] && ivMatch?.[1]) {
						en = enMatch[1];
						iv = ivMatch[1];
					}
				}

				const iframeM3u8 = iframeHtml.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*/gi) || [];
				for (const m of iframeM3u8) {
					const clean = m.replace(/\\u002F/g, '/').replace(/\\+/g, '');
					push('Iframe HLS', clean, 'hls', {
						Referer: iframeUrl,
						Origin: new URL(iframeUrl).origin
					});
				}

				if (!en || !iv) continue;

				const apiUrl = `${apiBase.replace(/\/+$/, '')}/api.php`;
				const body = new URLSearchParams({
					action: 'zarat_get_data_player_ajax',
					a: en,
					b: iv
				});

				const apiRes = await fetch(apiUrl, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
						Referer: iframeUrl,
						Origin: this.baseUrl,
						'User-Agent': defaultHeaders()['User-Agent'],
						'X-Requested-With': 'XMLHttpRequest',
						Accept: 'application/json, text/javascript, */*; q=0.01'
					},
					body: body.toString(),
					redirect: 'follow'
				} as RequestInit);

				const apiText = await apiRes.text();
				let apiJson: any = null;
				try {
					apiJson = JSON.parse(apiText);
				} catch {
					console.warn('[hentaihaven] player API non-JSON', apiText.slice(0, 200));
				}

				const sources: any[] = apiJson?.data?.sources || apiJson?.sources || [];
				console.log('[hentaihaven] player API sources:', sources.length);

				for (const s of sources) {
					const srcUrl = (s.src || s.file || s.url || '').trim();
					if (!srcUrl) continue;
					if (this.isJunkMediaUrl(srcUrl) || this.isPlayerPageUrl(srcUrl)) {
						if (this.isPlayerPageUrl(srcUrl) && !this.isJunkMediaUrl(srcUrl)) {
							push(String(s.label || 'Player'), srcUrl, 'embed', {
								Referer: iframeUrl,
								Origin: new URL(iframeUrl).origin
							});
						}
						continue;
					}
					const t = this.detectStreamType(srcUrl);
					const label = String(
						s.label || s.type || s.quality || (t === 'hls' ? 'Direct HLS' : t === 'mp4' ? 'Direct MP4' : 'Source')
					);
					push(label, srcUrl, t === 'hls' || t === 'mp4' ? t : 'embed', {
						Referer: iframeUrl,
						Origin: new URL(iframeUrl).origin
					});
				}

				if (sources.length) break;
			} catch (e) {
				console.warn('[hentaihaven] player-logic failed for', iframeUrl, e);
			}
		}

		$('[data-src], [data-url], [data-embed], [data-player], [data-video]').each((_, el) => {
			const $el = $(el);
			const src =
				$el.attr('data-src') ||
				$el.attr('data-url') ||
				$el.attr('data-embed') ||
				$el.attr('data-player') ||
				$el.attr('data-video') ||
				'';
			if (src && /^https?:\/\//i.test(src) && !seen.has(src)) {
				const t = this.detectStreamType(src);
				push($el.attr('title') || (t === 'hls' ? 'HLS' : 'Player'), src, t === 'hls' ? 'hls' : 'embed');
			}
		});

		const raw = $.html() || html;
		const m3u8Matches = raw.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*/gi) || [];
		for (const m of m3u8Matches) {
			const clean = m.replace(/\\u002F/g, '/').replace(/\\+/g, '');
			if (/\.m3u8/i.test(clean)) {
				push('Direct HLS', clean, 'hls');
			}
		}

		const mp4Matches = raw.match(/https?:\/\/[^\s"'<>\\]+?\.(mp4|mkv|webm)(\?[^\s"'<>\\]*)?/gi) || [];
		for (const m of mp4Matches) {
			const clean = m.replace(/\\u002F/g, '/');
			if (this.isJunkMediaUrl(clean) || this.isPlayerPageUrl(clean)) continue;
			push('Direct MP4', clean, 'mp4');
		}

		$('video source, video[src], source[src]').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src) return;
			if (/\.m3u8(\?|$)/i.test(src)) {
				push('Direct HLS', src, 'hls');
			} else if (/\.(mp4|mkv|webm)(\?|$)/i.test(src)) {
				if (this.isJunkMediaUrl(src) || this.isPlayerPageUrl(src)) return;
				push('Direct MP4', src, 'mp4');
			}
		});

		const downloadSelectors = [
			'.download',
			'.dl-box',
			'.list-download',
			'.download-eps',
			'.mirror',
			'#download',
			'.download-link',
			'.box-download',
			'.entry-content'
		].join(', ');

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
				const isHls = /\.m3u8(\?|$)/i.test(href);
				const isHoster =
					/gofile|mediafire|pixeldrain|mega\.nz|krakenfiles|racaty|hxfile|upstream|solidfiles|dbree|anonfiles|zippyshare/i.test(
						href
					);

				if (isHls) {
					push($a.text().replace(/\s+/g, ' ').trim() || 'HLS Download', href, 'hls');
				} else if (isDirect && !this.isPlayerPageUrl(href) && !this.isJunkMediaUrl(href)) {
					push($a.text().replace(/\s+/g, ' ').trim() || 'Direct Download', href, 'mp4');
				} else if (isHoster) {
					push($a.text().replace(/\s+/g, ' ').trim() || 'Download', href, 'download');
				}
			});

		streams.sort((a, b) => {
			const order = (t: AnimeStreamType) =>
				t === 'hls' ? 0 : t === 'mp4' ? 1 : t === 'embed' ? 2 : 3;
			return order(a.type) - order(b.type);
		});

		if (!streams.length) {
			throw new Error(
				`No streams found for ${path} (CF blocked, empty player, or page structure changed)`
			);
		}

		return streams;
	}
}

export default HentaiHavenSource;
