/**
 * AnimeGO (animego.net)
 *
 * Latest  : /  &  /page/{n}/          (poster grid, ~24–30 kartu)
 * Catalog : /catalog/  &  /catalog/page/{n}/
 * Search  : /?do=search&subaction=search&story={q}
 * Detail  : /{id}-{slug}.html         e.g. /265-black-clover-season-2-p1.html
 * Player  : GET /engine/ajax/controller.php?mod=player&id={numId}&slot={0|1}
 *           → JSON { status, data: { name, kind, src, anixo?: { episodes, mal, ... } } }
 *
 * ID format:
 *   series  : /{id}-{slug}.html       e.g. /265-black-clover-season-2-p1.html
 *   episode : {numId}/ep-{n}          e.g. 265/ep-3
 *
 * Streams:
 *   1) iframe embed Anixo — PRIMARY, type: embed
 *      https://anixo.buzz/embed/mal/{mal}?ep={n}&track=sub
 *   2) HLS via embed page (__INITIAL_STREAM__ / resolve + x-embed-ticket)
 *      Catatan: m3u8 Anixo CORS hanya izinkan origin anixo.buzz.
 *      Solusi: wrap URL HLS dengan /api/stream-proxy (referer + optional ticket)
 *      supaya browser app bisa download / play.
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

/** Encode extra headers as base64url(JSON) for /api/stream-proxy?headers= */
function encodeProxyHeaders(headers: Record<string, string>): string {
	const json = JSON.stringify(headers);
	const b64 =
		typeof btoa === 'function'
			? btoa(json)
			: Buffer.from(json, 'utf8').toString('base64');
	return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Build a proxied stream URL that goes through the Worker stream-proxy.
 * Frontend / download code should treat this as a normal HLS/MP4 URL.
 */
function toStreamProxyUrl(
	rawUrl: string,
	opts: { referer?: string; headers?: Record<string, string> } = {}
): string {
	const params = new URLSearchParams({ url: rawUrl });
	if (opts.referer) params.set('referer', opts.referer);
	if (opts.headers && Object.keys(opts.headers).length) {
		params.set('headers', encodeProxyHeaders(opts.headers));
	}
	// Relative path — works both on rokuyomu.workers.dev and local dev
	return `/api/stream-proxy?${params.toString()}`;
}

export class AnimegoSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'animego';
	name = 'AnimeGO';
	baseUrl = 'https://animego.net';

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
		id = id.replace(/\/+$/, '').split('?')[0] || '';
		if (!id.startsWith('/')) id = `/${id}`;
		return id || '/';
	}

	private numericId(input: string): string {
		const s = String(input || '');
		const ep = s.match(/^(\d+)\/ep-/i);
		if (ep) return ep[1];
		const fromPath = s.match(/\/(\d+)-[^/]+\.html/i) || s.match(/^\/?(\d+)-/);
		if (fromPath) return fromPath[1];
		if (/^\d+$/.test(s.replace(/^\//, ''))) return s.replace(/^\//, '');
		return '';
	}

	private episodeParts(episodeId: string): { animeId: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(\d+)\/ep-(\d+(?:\.\d+)?)/i);
		if (m) return { animeId: m[1], ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { animeId: this.numericId(s), ep: m2?.[1] || '1' };
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			$el.find('img').attr('data-src') ||
			$el.find('img').attr('src') ||
			''
		).trim();
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\s+/g, ' ')
			.replace(/\s*(Sub|Dub)\s*$/i, '')
			.trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('/api/stream/m3u8'))
			return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/download/i.test(u)) return 'download';
		return 'embed';
	}

	private parseEpBadge(text: string): number | undefined {
		const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*ep/i);
		if (m) return parseFloat(m[1]);
		const bare = String(text || '').match(/^(\d+(?:\.\d+)?)$/);
		return bare ? parseFloat(bare[1]) : undefined;
	}

	private parsePosterItem($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a =
			$el.find('a.poster-item__link[href], a[href*=".html"]').first().length > 0
				? $el.find('a.poster-item__link[href], a[href*=".html"]').first()
				: $el.is('a')
					? $el
					: $el.find('a').first();
		const href = ($a.attr('href') || '').trim();
		if (!href || !/\.html/i.test(href)) return null;
		if (/\/catalog\//i.test(href) || href === '/') return null;

		const id = this.cleanId(href);
		if (!id || id === '/') return null;

		const title =
			this.cleanTitle(
				$el.find('.poster-item__title').first().text() ||
					$a.attr('title') ||
					$el.find('img').attr('alt') ||
					''
			) || id.replace(/^\//, '').replace(/\.html$/i, '');

		const cover = this.absUrl(
			this.imgSrc($el.find('.poster-item__img img, img').first())
		);

		let latestEpisode: number | undefined;
		const seriesLabel = $el
			.find('.poster-item__label--series, .poster-item__label')
			.first()
			.text()
			.trim();
		latestEpisode = this.parseEpBadge(seriesLabel);

		const typeText = $el
			.find('.poster-item__meta-item[title="Type"], .poster-item__meta-item')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();
		const typeClean =
			typeText && /TV|ONA|OVA|Movie|Special|Series/i.test(typeText)
				? typeText
				: undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: typeClean || 'Anime',
			latestEpisode
		};
	}

	private parseUpdItem($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a = $el.find('a.upd-item__link, a').first();
		const href = ($a.attr('href') || '').trim();
		if (!href || !/\.html/i.test(href)) return null;

		const id = this.cleanId(href);
		const title = this.cleanTitle(
			$el.find('.upd-item__title').clone().children().remove().end().text() ||
				$el.find('.upd-item__title').first().text() ||
				''
		);
		const cover = this.absUrl(this.imgSrc($el.find('img').first()));
		const epText = $el.find('.upd-item__series').text().replace(/\s+/g, ' ').trim();
		const latestEpisode = this.parseEpBadge(epText);

		if (!id || !title) return null;
		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: 'Anime',
			latestEpisode
		};
	}

	private dedupe(items: Anime[]): Anime[] {
		const seen = new Set<string>();
		const out: Anime[] = [];
		for (const it of items) {
			if (!it.id || seen.has(it.id)) continue;
			seen.add(it.id);
			out.push(it);
		}
		return out;
	}

	private collectPosters($: cheerio.CheerioAPI): Anime[] {
		const items: Anime[] = [];
		$('.poster-item, .grid-item.poster-item, div.poster-item').each((_, el) => {
			const item = this.parsePosterItem($, el);
			if (item) items.push(item);
		});
		if (!items.length) {
			$('.grid-item').each((_, el) => {
				const item = this.parsePosterItem($, el);
				if (item) items.push(item);
			});
		}
		return this.dedupe(items);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		let items = this.collectPosters($);

		if (items.length < 8) {
			$('.upd-item').each((_, el) => {
				const item = this.parseUpdItem($, el);
				if (item) items.push(item);
			});
			items = this.dedupe(items);
		}

		if (!items.length) {
			const catPath = p <= 1 ? '/catalog/' : `/catalog/page/${p}/`;
			const catHtml = await this.fetchHtml(catPath);
			const $c = cheerio.load(catHtml);
			items = this.collectPosters($c);
		}

		return items.slice(0, PER_PAGE_TARGET);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		let path = `/?do=search&subaction=search&story=${encodeURIComponent(q)}`;
		if (page > 1) path += `&from_page=${page}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		let items = this.collectPosters($);

		if (!items.length && page > 1) {
			const alt = await this.fetchHtml(
				`/page/${page}/?do=search&subaction=search&story=${encodeURIComponent(q)}`
			);
			items = this.collectPosters(cheerio.load(alt));
		}

		return this.dedupe(items).slice(0, PER_PAGE_TARGET);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const path = this.cleanId(animeId);
		const numId = this.numericId(path);
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h1.al-hero__title, .al-hero__title, h1').first().text() ||
					$('meta[property="og:title"]').attr('content') ||
					''
			).replace(/\s*Watch online.*$/i, '') ||
			path
				.replace(/^\//, '')
				.replace(/\.html$/i, '')
				.replace(/^\d+-/, '')
				.replace(/-/g, ' ');

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.al-hero__poster img, .page__poster img, img').first())
		);

		const description =
			$('meta[property="og:description"]').attr('content') ||
			$('.al-hero__desc, .full-text, .page__text').first().text().replace(/\s+/g, ' ').trim() ||
			'';

		const japaneseTitle = this.cleanTitle($('.al-hero__orig').first().text()) || undefined;

		let status: string | undefined;
		let type: string | undefined;
		let releasedYear: string | undefined;
		let totalEpisodes: string | undefined;
		let duration: string | undefined;

		$('.al-hero__chips .al-chip, .al-chip').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			const cls = ($(el).attr('class') || '').toLowerCase();
			if (/ongoing|released|completed|airing|finished/i.test(t) || cls.includes('status')) {
				status = t;
			} else if (/TV|ONA|OVA|Movie|Special|Series/i.test(t) && !type) {
				type = t;
			} else if (/^\d{4}$/.test(t)) {
				releasedYear = t;
			} else if (/\d+\s*ep/i.test(t)) {
				totalEpisodes = t.match(/(\d+)/)?.[1] || t;
			} else if (/\d+\s*min/i.test(t)) {
				duration = t;
			}
		});

		if (status) {
			if (/ongoing|airing/i.test(status)) status = 'Ongoing';
			else if (/released|completed|finished/i.test(status)) status = 'Completed';
		}

		const rowMap: Record<string, string> = {};
		$('.al-hero__row, .al-hero__info > div').each((_, el) => {
			const $row = $(el);
			const raw = $row.text().replace(/\s+/g, ' ').trim();
			const label = $row.find('span, .label, b, strong').first().text().trim();
			const value = raw
				.replace(new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*', 'i'), '')
				.trim();
			const key = (label || raw.split(/\s+/)[0] || '').toLowerCase();
			if (key && value) rowMap[key] = value;
			const m = raw.match(
				/^(Episodes|Aired|Season|Source|Studio|Demographic|Themes|Producers?|Genres?)\s+(.+)$/i
			);
			if (m) rowMap[m[1].toLowerCase()] = m[2].trim();
		});

		if (!totalEpisodes && rowMap['episodes']) {
			totalEpisodes = rowMap['episodes'].match(/(\d+)/)?.[1] || rowMap['episodes'];
		}
		const season = rowMap['season'] || undefined;
		const sourceMaterial = rowMap['source'] || undefined;
		const released =
			rowMap['aired'] || (releasedYear ? releasedYear : undefined) || undefined;

		const studios: string[] = [];
		if (rowMap['studio']) {
			rowMap['studio'].split(/,|\//).forEach((s) => {
				const v = s.trim();
				if (v) studios.push(v);
			});
		}
		const producers: string[] = [];
		if (rowMap['producer'] || rowMap['producers']) {
			(rowMap['producer'] || rowMap['producers'] || '').split(/,|\//).forEach((s) => {
				const v = s.trim();
				if (v) producers.push(v);
			});
		}

		const genres: string[] = [];
		$('.al-hero__genres a, .al-hero__genres')
			.first()
			.text()
			.split(/,/)
			.forEach((g) => {
				const v = g.replace(/\s+/g, ' ').trim();
				if (v && !/^more genres$/i.test(v) && !genres.includes(v)) genres.push(v);
			});
		$('.al-hero__genres a').each((_, el) => {
			const g = $(el).text().replace(/\s+/g, ' ').trim();
			if (g && !genres.includes(g)) genres.push(g);
		});

		let score =
			$('.al-hero__score').first().text().replace(/\s+/g, ' ').trim() ||
			$('.al-rate--mal').first().text().replace(/[^\d.]/g, '') ||
			undefined;
		if (score) {
			const m = score.match(/[\d.]+/);
			score = m ? m[0] : score;
		}

		let playerEpisodes = 0;
		if (numId) {
			try {
				const player = await this.fetchPlayer(numId, 0);
				const n = Number(player?.anixo?.episodes || 0);
				if (Number.isFinite(n) && n > 0) playerEpisodes = n;
			} catch {
				/* ignore */
			}
		}

		const epCount = Math.max(
			playerEpisodes,
			parseInt(String(totalEpisodes || '0'), 10) || 0,
			1
		);
		if (!totalEpisodes && epCount > 0) totalEpisodes = String(epCount);

		const episodes: AnimeEpisode[] = [];
		for (let i = epCount; i >= 1; i--) {
			episodes.push({
				id: `${numId || this.numericId(path)}/ep-${i}`,
				title: `Episode ${i}`,
				number: i
			});
		}

		return {
			id: path,
			title,
			cover,
			sourceId: this.id,
			type: type || 'Anime',
			status,
			latestEpisode: episodes[0]?.number,
			description,
			genres,
			studios: studios.length ? studios : undefined,
			producers: producers.length ? producers : undefined,
			japaneseTitle,
			sourceMaterial,
			totalEpisodes,
			season,
			released,
			duration,
			score,
			episodes
		};
	}

	private async fetchPlayer(
		numId: string,
		slot: number
	): Promise<{
		name?: string;
		kind?: string;
		src?: string;
		label?: string;
		anixo?: {
			id?: number;
			mal?: number;
			base?: string;
			episodes?: number;
			movie?: boolean;
		};
	} | null> {
		const path = `/engine/ajax/controller.php?mod=player&id=${encodeURIComponent(numId)}&slot=${slot}`;
		const raw = await this.fetchHtml(path);
		try {
			const data = JSON.parse(raw) as {
				status?: boolean;
				data?: any;
			};
			if (!data?.status || !data.data) return null;
			if (typeof data.data === 'string') return null;
			return data.data;
		} catch {
			return null;
		}
	}

	private async scrapeAnixoEmbed(
		base: string,
		malId: string | number,
		episode: string
	): Promise<{
		ticket?: string;
		malId?: string;
		anilistId?: string;
		title?: string;
		streamUrl?: string;
		fallbackStreams?: string[];
		server?: string;
		episode?: number;
	}> {
		const origin = (base || 'https://anixo.buzz').replace(/\/$/, '');
		const ep = episode && episode !== '0' ? episode : '1';
		const embedUrl = `${origin}/embed/mal/${malId}?ep=${encodeURIComponent(ep)}&track=sub`;

		const html = await this.fetchHtml(embedUrl);
		const out: {
			ticket?: string;
			malId?: string;
			anilistId?: string;
			title?: string;
			streamUrl?: string;
			fallbackStreams?: string[];
			server?: string;
			episode?: number;
		} = {};

		const ticketM = html.match(/const\s+ticket\s*=\s*["']([^"']+)["']/);
		if (ticketM?.[1]) out.ticket = ticketM[1];

		const malM = html.match(/const\s+malId\s*=\s*["']?(\d+)["']?/);
		if (malM?.[1]) out.malId = malM[1];
		const aniM = html.match(/const\s+anilistId\s*=\s*["']?(\d+)["']?/);
		if (aniM?.[1]) out.anilistId = aniM[1];
		const titleM = html.match(/const\s+animeTitle\s*=\s*["']([^"']*)["']/);
		if (titleM?.[1]) out.title = titleM[1];

		const initM = html.match(/window\.__INITIAL_STREAM__\s*=\s*(\{[\s\S]*?\});/);
		if (initM?.[1]) {
			try {
				const data = JSON.parse(initM[1]) as {
					success?: boolean;
					server?: string;
					streamUrl?: string;
					fallbackStreams?: string[];
					episode?: number;
				};
				if (data?.streamUrl) {
					out.streamUrl = data.streamUrl;
					out.fallbackStreams = data.fallbackStreams || [];
					out.server = data.server;
					out.episode = data.episode;
				}
			} catch {
				/* ignore */
			}
		}

		if (!out.streamUrl) {
			const urls =
				html.match(/https?:\/\/[^"'\s]+\/api\/stream\/m3u8\?t=[^"'\s]+/g) || [];
			if (urls.length) {
				out.streamUrl = urls[0];
				out.fallbackStreams = urls.slice(1);
			}
		}

		return out;
	}

	private async resolveAnixoWithTicket(
		base: string,
		malId: string | number,
		episode: string,
		ticket?: string,
		extra?: { anilistId?: string; title?: string }
	): Promise<{ label: string; url: string; ticket?: string }[]> {
		const out: { label: string; url: string; ticket?: string }[] = [];
		const origin = (base || 'https://anixo.buzz').replace(/\/$/, '');
		const ep = episode && episode !== '0' ? episode : '1';

		const resolveUrl = new URL('/api/stream/resolve', origin);
		resolveUrl.searchParams.set('malId', String(malId));
		resolveUrl.searchParams.set('episode', ep);
		resolveUrl.searchParams.set('track', 'sub');
		resolveUrl.searchParams.set('server', '1');
		if (extra?.anilistId) resolveUrl.searchParams.set('anilistId', extra.anilistId);
		if (extra?.title) resolveUrl.searchParams.set('title', extra.title);

		try {
			const headers: Record<string, string> = {
				...this.headers,
				Referer: `${origin}/`,
				Origin: origin,
				Accept: 'application/json'
			};
			if (ticket) headers['x-embed-ticket'] = ticket;

			const raw = await this.fetchHtml(resolveUrl.toString());
			const data = JSON.parse(raw) as {
				success?: boolean;
				server?: string;
				streamUrl?: string;
				fallbackStreams?: string[];
				error?: string;
			};

			if (data?.success && data.streamUrl) {
				out.push({
					label: data.server || 'Anixo HLS',
					url: data.streamUrl,
					ticket
				});
				(data.fallbackStreams || []).forEach((u, i) => {
					if (u) out.push({ label: `Anixo fallback ${i + 1}`, url: u, ticket });
				});
			}
		} catch {
			/* ignore */
		}

		return out;
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { animeId, ep } = this.episodeParts(episodeId);
		if (!animeId) return [];

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (
			label: string,
			url: string,
			type?: AnimeStreamType,
			extraHeaders?: Record<string, string>
		) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u)) return;
			seen.add(u);

			const detected = type || this.detectStreamType(u);

			// For HLS / MP4 that need special headers or have CORS, route via stream-proxy
			let finalUrl = u;
			if (detected === 'hls' || detected === 'mp4') {
				const needsProxy =
					/anixo\.buzz/i.test(u) ||
					(extraHeaders && Object.keys(extraHeaders).length > 0);

				if (needsProxy) {
					finalUrl = toStreamProxyUrl(u, {
						referer: extraHeaders?.Referer || extraHeaders?.Origin || 'https://anixo.buzz/',
						headers: extraHeaders
							? Object.fromEntries(
									Object.entries(extraHeaders).filter(
										([k]) => !/^referer$|^origin$|^user-agent$/i.test(k)
									)
								)
							: undefined
					});
				}
			}

			streams.push({
				label,
				url: finalUrl,
				type: detected,
				headers: {
					Referer: extraHeaders?.Referer || this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent'],
					...extraHeaders
				}
			});
		};

		let mal: string | number | undefined;
		let base = 'https://anixo.buzz';
		let playerSrc = '';

		try {
			const player = await this.fetchPlayer(animeId, 0);
			mal = player?.anixo?.mal;
			base = player?.anixo?.base || base;
			playerSrc = (player?.src || '').trim();
		} catch {
			/* ignore */
		}

		const origin = base.replace(/\/$/, '');

		// Always keep the embed as fallback for in-player viewing
		if (mal) {
			const embedUrl = `${origin}/embed/mal/${mal}?ep=${encodeURIComponent(ep)}&track=sub`;
			push('Anixo Player', embedUrl, 'embed', {
				Referer: this.baseUrl + '/'
			});
		} else if (playerSrc) {
			const srcWithEp = playerSrc.includes('?')
				? `${playerSrc}&ep=${encodeURIComponent(ep)}`
				: `${playerSrc}?ep=${encodeURIComponent(ep)}`;
			push('Anixo Player', srcWithEp, 'embed', {
				Referer: this.baseUrl + '/'
			});
		}

		// Try to extract real HLS and proxy it
		if (mal) {
			try {
				const scraped = await this.scrapeAnixoEmbed(origin, mal, ep);
				const anixoHeaders: Record<string, string> = {
					Referer: origin + '/',
					Origin: origin
				};
				if (scraped.ticket) {
					anixoHeaders['x-embed-ticket'] = scraped.ticket;
				}

				const initEp = scraped.episode != null ? String(scraped.episode) : '';
				if (scraped.streamUrl && (initEp === ep || initEp === '' || ep === '1')) {
					push(scraped.server || 'Anixo HLS', scraped.streamUrl, 'hls', anixoHeaders);
					(scraped.fallbackStreams || []).forEach((u, i) => {
						push(`Anixo fallback ${i + 1}`, u, 'hls', anixoHeaders);
					});
				}

				if (!streams.some((s) => s.type === 'hls') || initEp !== ep) {
					const resolved = await this.resolveAnixoWithTicket(
						origin,
						mal,
						ep,
						scraped.ticket,
						{ anilistId: scraped.anilistId, title: scraped.title }
					);
					for (const h of resolved) {
						const headers = { ...anixoHeaders };
						if (h.ticket) headers['x-embed-ticket'] = h.ticket;
						push(h.label, h.url, 'hls', headers);
					}
				}

				if (!streams.some((s) => s.type === 'hls') && scraped.streamUrl) {
					push(
						(scraped.server || 'Anixo HLS') +
							(initEp && initEp !== ep ? ` (ep ${initEp})` : ''),
						scraped.streamUrl,
						'hls',
						anixoHeaders
					);
					(scraped.fallbackStreams || []).forEach((u, i) => {
						push(`Anixo fallback ${i + 1}`, u, 'hls', anixoHeaders);
					});
				}
			} catch {
				/* ignore */
			}
		}

		// Other player slots (1, 2, 3)
		for (const slot of [1, 2, 3]) {
			try {
				const player = await this.fetchPlayer(animeId, slot);
				if (!player?.src) continue;
				const t = this.detectStreamType(player.src);
				const label = player.label || player.name || `Server ${slot + 1}`;
				if (t === 'hls' || t === 'mp4') {
					push(label, player.src, t);
				} else {
					push(label, player.src, 'embed');
				}
			} catch {
				/* skip */
			}
		}

		return streams;
	}
}

export default AnimegoSource;
