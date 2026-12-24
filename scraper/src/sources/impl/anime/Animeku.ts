/**
 * AnimeKU (animeku.im) — Anime + Donghua subtitle Indonesia
 *
 * Latest  : /  (section anime + donghua)  &  /ongoing?page={n}
 * Search  : /search?q={q}
 * Detail  : /series/{hash}-{slug}
 * Episode : /watch/{hash}-{slug}-episode-{n}-subtitle-indonesia
 * Streams : .ak-player iframe (blogger embed) + multi-server (hd-1, hd-2, …)
 *           + download .ak-downloads (480p/720p · host)
 *
 * ID format:
 *   series  : /series/{hash}-{slug}
 *   episode : /watch/{hash}-{slug}-episode-{n}-...
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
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

const PER_PAGE_TARGET = 24;

export class AnimekuSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'animeku';
	name = 'AnimeKU';
	baseUrl = 'https://animeku.im';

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

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-lazy') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/^Nonton\s+/i, '')
			.replace(/\s*Sub(?:title)?\s*Indo(?:nesia)?$/i, '')
			.replace(/\s*Episode\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s*Ep\.?\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const p = String(path || '');
		const fromPath =
			p.match(/(?:^|[-_/])episode[-_]?(\d+(?:\.\d+)?)/i) ||
			p.match(/(?:^|[-_/])ep[-_]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);

		const t = String(text || '');
		const fromText = t.match(/(?:episode|ep)\s*[#.:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);

		return 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private seriesIdFromWatchHtml($: cheerio.CheerioAPI): string {
		const scripts = $('script[type="application/ld+json"]');
		for (let i = 0; i < scripts.length; i++) {
			try {
				const data = JSON.parse($(scripts[i]).html() || '');
				const url =
					data?.partOfSeries?.url ||
					data?.partOfSeason?.partOfSeries?.url ||
					'';
				if (url && /\/series\//i.test(url)) return this.cleanId(url);
			} catch {
				/* ignore */
			}
		}
		const href =
			$('a[href*="/series/"]').first().attr('href') ||
			$('a.ak-btn[href*="/series/"]').attr('href') ||
			'';
		return href ? this.cleanId(href) : '';
	}

	private normalizeTypeFilter(raw?: string): 'all' | 'donghua' | 'anime' | string {
		const t = String(raw || '')
			.trim()
			.toLowerCase();
		if (!t || t === 'all' || t === 'all types') return 'all';
		if (t === 'donghua' || t === 'chinese' || t === 'china') return 'donghua';
		if (t === 'anime' || t === 'tv') return 'anime';
		return t;
	}

	private matchesTypeFilter(item: Anime, filter: string): boolean {
		if (filter === 'all') return true;
		const itemType = String(item.type || '').toLowerCase();
		if (filter === 'donghua') return itemType === 'donghua';
		if (filter === 'anime') {
			return itemType !== 'donghua';
		}
		return itemType === filter;
	}

	private parseCard(
		$: cheerio.CheerioAPI,
		el: any,
		forcedType?: string
	): Anime | null {
		const $el = $(el);
		const href = ($el.attr('href') || $el.find('a[href]').first().attr('href') || '').trim();
		if (!href) return null;

		const path = this.cleanId(href);
		const isWatch = /^\/watch\//i.test(path);
		const isSeries = /^\/series\//i.test(path);
		if (!isWatch && !isSeries) return null;

		const title =
			this.cleanTitle(
				$el.find('.ak-card-title').first().text() ||
					$el.attr('title') ||
					$el.find('img').attr('alt') ||
					''
			) ||
			path
				.split('/')
				.pop()
				?.replace(/^[a-z0-9]+-/i, '')
				.replace(/-episode-.*$/i, '')
				.replace(/-/g, ' ') ||
			'';

		if (!title) return null;

		const cover = this.absUrl(
			this.imgSrc($el.find('.ak-card-poster img, img').first())
		);

		const epBadge = $el.find('.ak-badge-ep').first().text().replace(/\s+/g, ' ').trim();
		const epNum = this.parseEpisodeNumber(epBadge, path);

		const statusBadge = $el
			.find('.ak-badge-ongoing, .ak-badge-completed, .ak-badge-status')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();

		let type = forcedType || undefined;
		if (!type) {
			const typeBadge = $el
				.find('.ak-badge-type, .ak-card-type, [class*="type"]')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim();
			if (/donghua/i.test(typeBadge)) type = 'Donghua';
			else if (/movie/i.test(typeBadge)) type = 'Movie';
			else if (/ova/i.test(typeBadge)) type = 'OVA';
			else if (/ona/i.test(typeBadge)) type = 'ONA';
			else if (/tv|anime/i.test(typeBadge)) type = 'Anime';
		}
		if (!type) type = 'Anime';

		return {
			id: path,
			title,
			cover,
			sourceId: this.id,
			type,
			status: statusBadge || undefined,
			latestEpisode: epNum || undefined
		};
	}

	private cardsFromSection(
		$: cheerio.CheerioAPI,
		sectionTitleRe: RegExp,
		forcedType?: string
	): Anime[] {
		const out: Anime[] = [];
		$('.ak-section').each((_, sec) => {
			const title = $(sec).find('.ak-section-title').first().text().replace(/\s+/g, ' ').trim();
			if (!sectionTitleRe.test(title)) return;
			const sectionType =
				forcedType ||
				(/donghua/i.test(title) ? 'Donghua' : /movie/i.test(title) ? 'Movie' : 'Anime');
			$(sec)
				.find('a.ak-card')
				.each((__, el) => {
					const item = this.parseCard($, el, sectionType);
					if (item) out.push(item);
				});
		});
		return out;
	}

	private dedupeByTitle(items: Anime[]): Anime[] {
		const seen = new Set<string>();
		const out: Anime[] = [];
		for (const it of items) {
			const key = it.title.toLowerCase().replace(/\s+/g, ' ').trim();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(it);
		}
		return out;
	}

	async getLatestAnime(page: number, opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const filter = this.normalizeTypeFilter(opts?.type);

		if (p <= 1) {
			const html = await this.fetchHtml('/');
			const $ = cheerio.load(html);

			const anime = this.cardsFromSection(
				$,
				/anime\s+sub\s+indo\s+terbaru|serial\s+anime|update/i,
				'Anime'
			);
			const donghua = this.cardsFromSection($, /donghua/i, 'Donghua');

			let mixed: Anime[];
			if (filter === 'donghua') mixed = donghua;
			else if (filter === 'anime') mixed = anime;
			else mixed = [...anime, ...donghua];

			const result = this.dedupeByTitle(mixed)
				.filter((it) => this.matchesTypeFilter(it, filter))
				.slice(0, PER_PAGE_TARGET);
			if (result.length) return result;

			const all: Anime[] = [];
			$('a.ak-card').each((_, el) => {
				const item = this.parseCard($, el);
				if (item) all.push(item);
			});
			return this.dedupeByTitle(all)
				.filter((it) => this.matchesTypeFilter(it, filter))
				.slice(0, PER_PAGE_TARGET);
		}

		// Page > 1
		if (filter === 'donghua') {
			const html = await this.fetchHtml('/donghua-list');
			const $ = cheerio.load(html);
			const items: Anime[] = [];
			const seen = new Set<string>();
			$('a[href*="/series/"]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				if (!href) return;
				const id = this.cleanId(href);
				if (seen.has(id)) return;
				seen.add(id);
				const title = this.cleanTitle(
					$(el).find('.ak-card-title').text() || $(el).attr('title') || $(el).text()
				);
				if (!title || title.length < 2) return;
				items.push({
					id,
					title,
					cover: this.absUrl(this.imgSrc($(el).find('img').first())),
					sourceId: this.id,
					type: 'Donghua'
				});
			});
			const start = (p - 1) * PER_PAGE_TARGET;
			return items.slice(start, start + PER_PAGE_TARGET);
		}

		const html = await this.fetchHtml(`/ongoing?page=${p}`);
		const $ = cheerio.load(html);
		const items: Anime[] = [];
		$('a.ak-card').each((_, el) => {
			const item = this.parseCard($, el, 'Anime');
			if (item) items.push(item);
		});
		return this.dedupeByTitle(items)
			.filter((it) => this.matchesTypeFilter(it, filter))
			.slice(0, PER_PAGE_TARGET);
	}

	// ─── Search ────────────────────────────────────────────────────────────

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const path =
			page > 1
				? `/search?q=${encodeURIComponent(q)}&page=${page}`
				: `/search?q=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const items: Anime[] = [];
		const seen = new Set<string>();

		$('a.ak-card, .ak-card-grid a[href*="/series/"]').each((_, el) => {
			const item = this.parseCard($, el);
			if (!item || seen.has(item.id)) return;
			seen.add(item.id);
			items.push(item);
		});

		if (!items.length) {
			$('a[href*="/series/"]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				if (!href) return;
				const id = this.cleanId(href);
				if (seen.has(id)) return;
				const title = this.cleanTitle(
					$(el).find('.ak-card-title').text() || $(el).attr('title') || $(el).text()
				);
				if (!title || title.length < 2) return;
				seen.add(id);
				items.push({
					id,
					title,
					cover: this.absUrl(this.imgSrc($(el).find('img').first())),
					sourceId: this.id,
					type: 'Anime'
				});
			});
		}

		const filter = this.normalizeTypeFilter(opts?.type);
		return this.dedupeByTitle(items).filter((it) => this.matchesTypeFilter(it, filter));
	}

	// ─── Details ───────────────────────────────────────────────────────────

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		let path = this.cleanId(animeId);

		if (/^\/watch\//i.test(path)) {
			const epHtml = await this.fetchHtml(path);
			const $ep = cheerio.load(epHtml);
			const seriesPath = this.seriesIdFromWatchHtml($ep);
			if (seriesPath) path = seriesPath;
		}

		if (!/^\/series\//i.test(path) && !/^\/watch\//i.test(path)) {
			path = `/series/${path.replace(/^\//, '')}`;
		}

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const rawTitle =
			$('h1.ak-detail-title').first().text() ||
			$('meta[property="og:title"]').attr('content') ||
			$('h1').first().text() ||
			'';
		const title =
			this.cleanTitle(rawTitle) ||
			path
				.split('/')
				.pop()
				?.replace(/^[a-z0-9]+-/i, '')
				.replace(/-/g, ' ') ||
			'Unknown';

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.ak-detail-poster img, .ak-detail-top img').first())
		);

		const description =
			$('.ak-detail-synopsis').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[name="description"]').attr('content') ||
			'';

		const genres: string[] = [];
		$('.ak-detail-genres a.ak-genre-pill, .ak-detail-genres a').each((_, el) => {
			const g = $(el).text().replace(/\s+/g, ' ').trim();
			if (g) genres.push(g);
		});

		let status: string | undefined;
		let type: string | undefined;
		let totalEpisodes: string | undefined;
		let score: string | undefined;
		const studios: string[] = [];

		$('.ak-detail-meta > span').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (!t) return;
			if (/ongoing|completed|hiatus|upcoming/i.test(t)) status = t;
			else if (/^(TV|ONA|OVA|Movie|Special|Donghua)$/i.test(t)) type = t;
			else if (/episodes?/i.test(t)) {
				const m = t.match(/(\d+)/);
				if (m) totalEpisodes = m[1];
			} else if (/★/.test(t) || /^[\d.]+$/.test(t.replace(/[★\s]/g, ''))) {
				const n = t.replace(/[★\s]/g, '').trim();
				if (n) score = n;
			} else if (/studio/i.test(t)) {
				const name = t.replace(/^studio\s*:?\s*/i, '').trim();
				if (name) studios.push(name);
			}
		});

		$('.ak-detail-meta a[href*="/studio/"]').each((_, el) => {
			const name = $(el).text().trim();
			if (name && !studios.includes(name)) studios.push(name);
		});

		let synonyms: string[] | undefined;
		let japaneseTitle: string | undefined;
		$('.ak-editorial-box p').each((_, el) => {
			const txt = $(el).text().replace(/\s+/g, ' ').trim();
			if (/judul\s+lain/i.test(txt)) {
				const raw = txt.replace(/^.*?judul\s+lain\s*:?\s*/i, '');
				synonyms = raw
					.split(/[·•|,]/)
					.map((s) => s.trim())
					.filter((s) => s && s.length > 1 && !/sub\s*indo/i.test(s));
			}
		});

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();
		$('.ak-episode-table tbody tr').each((_, tr) => {
			const $tr = $(tr);
			const $a = $tr.find('a[href*="/watch/"]').first();
			const href = ($a.attr('href') || '').trim();
			if (!href) return;
			const epPath = this.cleanId(href);
			if (seenEp.has(epPath)) return;
			seenEp.add(epPath);

			const numText = $tr.find('td').first().text();
			const titleText = $tr.find('td').eq(1).text() || $a.text();
			const dateText = $tr.find('td').last().text().replace(/\s+/g, ' ').trim();
			const num = this.parseEpisodeNumber(numText + ' ' + titleText, epPath);

			episodes.push({
				id: epPath,
				title: this.cleanTitle(titleText) || `Episode ${num || ''}`,
				number: num || episodes.length + 1,
				date: dateText || undefined
			});
		});

		if (!episodes.length) {
			$('a[href*="/watch/"]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				const epPath = this.cleanId(href);
				if (seenEp.has(epPath)) return;
				seenEp.add(epPath);
				const text = $(el).text().replace(/\s+/g, ' ').trim();
				const num = this.parseEpisodeNumber(text, epPath);
				if (!num && !/episode|ep\s*\d/i.test(text + epPath)) return;
				episodes.push({
					id: epPath,
					title: this.cleanTitle(text) || `Episode ${num}`,
					number: num || episodes.length + 1
				});
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		if (!totalEpisodes && episodes.length) {
			totalEpisodes = String(Math.max(...episodes.map((e) => e.number)));
		}

		const latestEpisode = episodes[0]?.number;

		return {
			id: path,
			title,
			cover,
			sourceId: this.id,
			type,
			status,
			latestEpisode,
			description,
			genres,
			studios: studios.length ? studios : undefined,
			japaneseTitle,
			synonyms,
			totalEpisodes,
			score,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, rawUrl: string, forceType?: AnimeStreamType) => {
			let u = (rawUrl || '').trim();
			if (!u || u === '#' || /^javascript:/i.test(u)) return;
			if (u.startsWith('//')) u = `https:${u}`;
			if (!/^https?:\/\//i.test(u)) u = this.absUrl(u);
			if (seen.has(u)) return;
			seen.add(u);
			streams.push({
				label: label || 'Server',
				url: u,
				type: forceType || this.detectStreamType(u),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		$('.ak-player iframe, iframe[src*="blogger"], iframe[src*="video"]').each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (src) push(i === 0 ? 'Default' : `Server ${i + 1}`, src);
		});

		const serverMap = new Map<string, string>();
		const re = /\\?"hd-(\d+)\\?"\s*:\s*\\?"(https?:[^"\\]+)\\?"/gi;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) {
			serverMap.set(
				`HD-${m[1]}`,
				m[2].replace(/\\u0026/g, '&').replace(/\\\//g, '/')
			);
		}
		const re2 = /"hd-(\d+)":"(https?:[^"]+)"/gi;
		while ((m = re2.exec(html)) !== null) {
			serverMap.set(`HD-${m[1]}`, m[2]);
		}
		for (const [label, url] of serverMap) {
			push(label, url);
		}

		$('video source, video').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (src && !src.startsWith('blob:')) push('Direct', src, 'mp4');
		});

		$('.ak-downloads').each((_, root) => {
			const $root = $(root);
			$root.find('strong').each((__, strong) => {
				const quality = $(strong).text().replace(/\s+/g, ' ').trim();
				if (!/\d{3,4}p|4k|hd|sd/i.test(quality)) return;
				const sib = $(strong).next();
				const $links = sib.find('a[href]').length
					? sib.find('a[href]')
					: $(strong).parent().find('a[href]');
				$links.each((___, a) => {
					const href = ($(a).attr('href') || '').trim();
					if (!href || href === '#') return;
					const host = $(a).text().replace(/\s+/g, ' ').trim() || 'DL';
					const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
					const isHls = /\.m3u8(\?|$)/i.test(href);
					const label = `${quality} · ${host}`;
					if (isDirect) push(label, href, 'mp4');
					else if (isHls) push(label, href, 'hls');
					else push(label, href, 'download');
				});
			});
		});

		if (!streams.some((s) => s.type === 'download')) {
			$(
				'.ak-downloads a[href], a[href*="pixeldrain"], a[href*="gofile"], a[href*="acefile"], a[href*="mirrored"], a[href*="buzzheavier"]'
			).each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				if (!href || !/^https?:\/\//i.test(href)) return;
				if (seen.has(href)) return;
				const host = $(el).text().replace(/\s+/g, ' ').trim() || 'Download';
				const quality =
					$(el).closest('div').find('strong').first().text().trim() ||
					$(el).parent().prevAll('strong').first().text().trim() ||
					'';
				const label = quality ? `${quality} · ${host}` : host;
				const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
				push(label, href, isDirect ? 'mp4' : 'download');
			});
		}

		return streams;
	}
}

