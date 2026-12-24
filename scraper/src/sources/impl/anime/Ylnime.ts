/**
 * YLnime (ylnime.com) — Anime subtitle Indonesia
 *
 * Latest  : /baru.php  &  /baru.php?page={n}   (~25 kartu)
 * Search  : /?search={q}  |  /index.php?search={q}
 * Detail  : /?series={slug}
 * Episode : /?series={slug}&episode={epId}&reso={360p|480p|720p|1080p}
 * Streams : JS payload ylBuka([{reso, link:"~"+base64(reverse(url)), provide, id}])
 *           Decode: atob(link.slice(1)).split('').reverse().join('')
 *
 * ID format:
 *   series  : {slug}                         e.g. blk-clver-s2-sub-indo
 *   episode : {slug}/{episodeId}             e.g. blk-clver-s2-sub-indo/al-154261-10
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

export class YlnimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'ylnime';
	name = 'YLnime';
	baseUrl = 'https://ylnime.com';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		if (url.startsWith('?') || url.startsWith('index.php?') || url.startsWith('baru.php')) {
			return `${this.baseUrl}/${url.replace(/^\//, '')}`;
		}
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private seriesSlug(input: string): string {
		const s = String(input || '').trim();
		if (!s) return '';
		try {
			if (s.includes('series=')) {
				const u = s.startsWith('http')
					? new URL(s)
					: new URL(s, this.baseUrl);
				return decodeURIComponent(u.searchParams.get('series') || '').replace(/\/+$/, '');
			}
		} catch {
			/* ignore */
		}

		if (s.includes('/')) {
			const parts = s.replace(/^\//, '').split('/');
			if (parts[0] && parts[0] !== 'series') return parts[0];
		}
		return s.replace(/^\//, '').replace(/^series\//, '');
	}

	private episodeKey(input: string): { series: string; episode: string } {
		const s = String(input || '').trim();
		try {
			if (s.includes('episode=')) {
				const u = s.startsWith('http') ? new URL(s) : new URL(s, this.baseUrl);
				return {
					series: decodeURIComponent(u.searchParams.get('series') || ''),
					episode: decodeURIComponent(u.searchParams.get('episode') || '')
				};
			}
		} catch {
			/* ignore */
		}

		const m = s.replace(/^\//, '').match(/^([^/]+)\/(.+)$/);
		if (m) return { series: m[1], episode: m[2] };
		return { series: this.seriesSlug(s), episode: '' };
	}

	private seriesUrl(slug: string): string {
		return `/?series=${encodeURIComponent(slug)}`;
	}

	private episodeUrl(series: string, episode: string, reso?: string): string {
		let u = `/?series=${encodeURIComponent(series)}&episode=${encodeURIComponent(episode)}`;
		if (reso) u += `&reso=${encodeURIComponent(reso)}`;
		return u;
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\s*Subtitle\s*Indonesia/gi, '')
			.replace(/\s*Sub\s*Indo/gi, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private parseEpisodeNumber(text: string, epId = ''): number {
		const t = String(text || '');
		const fromText = t.match(/(?:episode|ep)\s*[#.:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const fromId = String(epId).match(/(?:^|[-_])(\d+(?:\.\d+)?)$/);
		if (fromId) return parseFloat(fromId[1]);
		return 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u) || /pixeldrain\.com\/api\/file/i.test(u))
			return 'mp4';
		if (/pixeldrain|gofile|mediafire|mega\.nz|drive\.google/i.test(u)) return 'download';
		return 'embed';
	}

	private decodeYlLink(raw: string): string {
		let s = String(raw || '').trim();
		if (!s) return '';
		if (s.startsWith('~')) {
			try {
				let b64 = s.slice(1).replace(/\\u002f/gi, '/').replace(/\\\//g, '/');

				const pad = (4 - (b64.length % 4)) % 4;
				if (pad) b64 += '='.repeat(pad);
				const decoded = Buffer.from(b64, 'base64').toString('utf8');
				s = decoded.split('').reverse().join('');
			} catch {
				return '';
			}
		}
		if (s.startsWith('//')) s = `https:${s}`;
		return s;
	}

	private parseCard($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a =
			$el.is('a') && ($el.attr('href') || '').includes('series=')
				? $el
				: $el.find('a[href*="series="]').first();
		const href = ($a.attr('href') || '').trim();
		if (!href || !/series=/i.test(href)) return null;

		const slug = this.seriesSlug(href);
		if (!slug) return null;

		const title =
			this.cleanTitle(
				$el.find('.card-title').first().text() ||
					$a.attr('title') ||
					$el.find('img').attr('alt') ||
					''
			) || slug.replace(/-/g, ' ');

		const cover = this.absUrl(
			this.imgSrc($el.find('.card-img-top, img').first())
		);

		return {
			id: slug,
			title,
			cover,
			sourceId: this.id,
			type: 'Anime'
		};
	}

	private dedupe(items: Anime[]): Anime[] {
		const seen = new Set<string>();
		const out: Anime[] = [];
		for (const it of items) {
			if (seen.has(it.id)) continue;
			seen.add(it.id);
			out.push(it);
		}
		return out;
	}

	private async fetchLatestEpisodeMeta(
		slug: string
	): Promise<{ latestEpisode?: number; status?: string; type?: string }> {
		try {
			const html = await this.fetchHtml(this.seriesUrl(slug));
			const $ = cheerio.load(html);
			let latestEpisode: number | undefined;
			$('a[href*="episode="]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				const { episode } = this.episodeKey(href);
				const label = $(el).text().replace(/\s+/g, ' ').trim();
				const num = this.parseEpisodeNumber(label, episode);
				if (num && (!latestEpisode || num > latestEpisode)) latestEpisode = num;
			});
			let status: string | undefined;
			let type: string | undefined;
			$('.col-md-9 .d-flex.flex-wrap span, .col-md-9 .d-flex span').each((_, el) => {
				const t = $(el).text().replace(/\s+/g, ' ').trim();
				if (/ongoing|completed|hiatus|tamat|upcoming/i.test(t)) status = t;
				else if (/^(TV|ONA|OVA|Movie|Special|Donghua)$/i.test(t)) type = t;
			});
			return { latestEpisode, status, type };
		} catch {
			return {};
		}
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/baru.php' : `/baru.php?page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const items: Anime[] = [];

		$('.card').each((_, el) => {
			const item = this.parseCard($, el);
			if (item) items.push(item);
		});

		if (!items.length) {
			$('a[href*="series="]').each((_, el) => {
				const item = this.parseCard(
					$,
					$(el).closest('.card').length ? $(el).closest('.card') : el
				);
				if (item) items.push(item);
			});
		}

		const list = this.dedupe(items).slice(0, PER_PAGE_TARGET);

		await Promise.all(
			list.map(async (item) => {
				const meta = await this.fetchLatestEpisodeMeta(item.id);
				if (meta.latestEpisode) item.latestEpisode = meta.latestEpisode;
				if (meta.status) item.status = meta.status;
				if (meta.type) item.type = meta.type;
			})
		);

		return list;
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page > 1
				? `/?search=${encodeURIComponent(q)}&page=${page}`
				: `/?search=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const items: Anime[] = [];

		$('.card').each((_, el) => {
			const item = this.parseCard($, el);
			if (item) items.push(item);
		});

		if (!items.length) {
			$('a[href*="series="]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				const slug = this.seriesSlug(href);
				if (!slug) return;
				const title = this.cleanTitle(
					$(el).find('.card-title').text() || $(el).attr('title') || $(el).text()
				);
				if (!title || title.length < 2) return;
				items.push({
					id: slug,
					title,
					cover: this.absUrl(this.imgSrc($(el).find('img').first())),
					sourceId: this.id,
					type: 'Anime'
				});
			});
		}

		return this.dedupe(items);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.seriesSlug(animeId);
		const html = await this.fetchHtml(this.seriesUrl(slug));
		const $ = cheerio.load(html);

		const rawTitle =
			$('h1').first().text() ||
			$('meta[property="og:title"]').attr('content') ||
			'';
		const title =
			this.cleanTitle(rawTitle)
				.replace(/\s*[-–|]\s*YLnime.*$/i, '')
				.replace(/^Nonton\s+/i, '')
				.replace(/\s*HD.*$/i, '')
				.trim() || slug.replace(/-/g, ' ');

		const cover = this.absUrl(
			this.imgSrc($('.col-md-3 img.img-fluid, .col-md-3 img').first()) ||
				$('meta[property="og:image"]').attr('content') ||
				''
		);

		const description =
			$('.col-md-9 p.text-light, .col-md-9 p').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		let status: string | undefined;
		let type: string | undefined;
		let year: number | undefined;
		$('.col-md-9 .d-flex.flex-wrap span, .col-md-9 .d-flex span').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (!t) return;
			if (/ongoing|completed|hiatus|tamat|upcoming/i.test(t)) status = t;
			else if (/^(TV|ONA|OVA|Movie|Special|Donghua)$/i.test(t)) type = t;
			else if (/^\d{4}$/.test(t)) year = parseInt(t, 10);
		});

		const genres: string[] = [];
		$('.col-md-9 a[href*="search="]').each((_, el) => {
			const g = $(el)
				.text()
				.replace(/,/g, '')
				.replace(/\s+/g, ' ')
				.trim();
			if (g && !/genre/i.test(g)) genres.push(g);
		});

		let score: string | undefined;
		const scoreText = $('.col-md-3 h3, .yl-avg-stars')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();
		const scoreM = scoreText.match(/([\d.]+)/);
		if (scoreM) score = scoreM[1];

		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();
		$('a[href*="episode="]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (!href) return;
			const { series, episode } = this.episodeKey(href);
			if (!episode) return;
			const id = `${series || slug}/${episode}`;
			if (seen.has(id)) return;
			seen.add(id);

			const label = $(el).find('span.fw-medium, span').first().text().replace(/\s+/g, ' ').trim() ||
				$(el).text().replace(/\s+/g, ' ').trim();
			const date =
				$(el).find('small').first().text().replace(/\s+/g, ' ').trim() || undefined;
			const num = this.parseEpisodeNumber(label, episode);

			episodes.push({
				id,
				title: label || `Episode ${num}`,
				number: num || episodes.length + 1,
				date
			});
		});

		episodes.sort((a, b) => b.number - a.number);

		const totalEpisodes = episodes.length
			? String(Math.max(...episodes.map((e) => e.number)))
			: undefined;

		return {
			id: slug,
			title,
			cover,
			sourceId: this.id,
			type: type || 'Anime',
			status,
			year,
			latestEpisode: episodes[0]?.number,
			description,
			genres,
			score,
			totalEpisodes,
			episodes
		};
	}

	// ─── Streams ───────────────────────────────────────────────────────────
	private extractStreamsFromHtml(html: string): { reso: string; link: string; provide: string }[] {
		const out: { reso: string; link: string; provide: string }[] = [];
		const re =
			/\{"reso":"([^"]+)","link":"([^"]+)","provide":(\d+),"id":(\d+)\}/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) {
			const link = this.decodeYlLink(m[2].replace(/\\u002f/gi, '/').replace(/\\\//g, '/'));
			if (!link) continue;
			out.push({ reso: m[1], link, provide: m[3] });
		}
		return out;
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { series, episode } = this.episodeKey(episodeId);
		if (!series || !episode) return [];

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, forceType?: AnimeStreamType) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u)) return;
			seen.add(u);
			streams.push({
				label,
				url: u,
				type: forceType || this.detectStreamType(u),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const baseHtml = await this.fetchHtml(this.episodeUrl(series, episode));
		const $base = cheerio.load(baseHtml);
		const resos: string[] = [];
		$base('a.yl-reso-btn, a[href*="reso="]').each((_, el) => {
			const href = ($base(el).attr('href') || '').trim();
			const text = $base(el).text().replace(/\s+/g, ' ').trim();
			let reso = text;
			try {
				const u = href.startsWith('http') ? new URL(href) : new URL(href, this.baseUrl);
				reso = u.searchParams.get('reso') || text;
			} catch {
				/* ignore */
			}
			if (reso && !resos.includes(reso)) resos.push(reso);
		});
		if (!resos.length) resos.push('360p', '480p', '720p', '1080p');

		for (const s of this.extractStreamsFromHtml(baseHtml)) {
			const host = /pixeldrain/i.test(s.link)
				? 'Pixeldrain'
				: /animeverse/i.test(s.link)
					? 'Animeverse'
					: `Server ${s.provide}`;
			push(`${s.reso} · ${host}`, s.link);
		}

		const haveReso = new Set(
			streams.map((s) => (s.label.match(/(\d{3,4}p)/i) || [])[1]?.toLowerCase()).filter(Boolean)
		);
		const missing = resos.filter((r) => !haveReso.has(r.toLowerCase()));

		if (missing.length) {
			const pages = await Promise.all(
				missing.map(async (reso) => {
					try {
						const html = await this.fetchHtml(this.episodeUrl(series, episode, reso));
						return this.extractStreamsFromHtml(html);
					} catch {
						return [];
					}
				})
			);
			for (const list of pages) {
				for (const s of list) {
					const host = /pixeldrain/i.test(s.link)
						? 'Pixeldrain'
						: /animeverse/i.test(s.link)
							? 'Animeverse'
							: `Server ${s.provide}`;
					push(`${s.reso} · ${host}`, s.link);
				}
			}
		}

		const rank = (label: string) => {
			const m = label.match(/(\d{3,4})p/i);
			return m ? -parseInt(m[1], 10) : 0;
		};
		streams.sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label));

		return streams;
	}
}
