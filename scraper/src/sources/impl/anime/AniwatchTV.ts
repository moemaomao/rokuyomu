/**
 * AniwatchTV (aniwatchtv.ro) — Watch anime HD (sub/dub)
 *
 * WordPress + HiAnime (otakuthemes) theme.
 *
 * Latest  : GET /  &  /page/{n}/   (flw-item cards, ~24–30)
 * Search  : GET /?s={q}  or  REST search/suggestions
 * Detail  : GET /anime/{slug}/
 * Episodes: GET /wp-json/v1/otakuthemes/episode/list/{animeId}
 * Servers : GET /wp-json/v1/otakuthemes/episode/servers?episodeId={epPostId}
 *           → data-hash = base64(embed URL)  → atob
 *
 * ID format:
 *   series  : {slug}                    e.g. one-piece
 *   episode : {slug}/ep-{n}             e.g. one-piece/ep-1
 *
 * Numeric animeId / episode postId resolved from HTML / REST.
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

const PER_PAGE = 24;
const REST = '/wp-json/v1/otakuthemes';

export class AniwatchTVSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'aniwatchtv';
	name = 'AniwatchTV';
	baseUrl = 'https://aniwatchtv.ro';

	constructor() {
		super();
		this.headers = {
			...this.headers,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
			Accept: 'text/html,application/json,*/*',
			'Accept-Language': 'en-US,en;q=0.9',
			Referer: 'https://aniwatchtv.ro/'
		};
	}

	private abs(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanSlug(input: string): string {
		let s = String(input || '').trim();
		s = s.replace(/^https?:\/\/[^/]+/i, '');
		s = s.replace(/^\//, '').replace(/\/$/, '');
		s = s.replace(/^anime\//i, '');
		s = s.replace(/\/ep-\d+(?:\.\d+)?$/i, '');
		s = s.replace(/-episode-\d+\/?$/i, '');
		return s;
	}

	private episodeParts(episodeId: string): { slug: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(.+?)\/ep-(\d+(?:\.\d+)?)$/i);
		if (m) return { slug: this.cleanSlug(m[1]), ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { slug: this.cleanSlug(s), ep: m2?.[1] || '' };
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('playlist')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u) || /\/stream\/[a-f0-9]{16,}/i.test(u)) return 'mp4';
		return 'embed';
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		const img = $el.find('img').first();
		const src =
			img.attr('data-src') ||
			img.attr('data-lazy-src') ||
			img.attr('src') ||
			'';
		if (!src || src.startsWith('data:')) return '';
		return this.abs(src);
	}

	private parseEpisodeNumber(text: string): number | undefined {
		const t = (text || '').replace(/\s+/g, ' ').trim();
		if (!t) return undefined;
		if (!/^\d+(?:\.\d+)?$/.test(t) && !/^(?:ep(?:isode)?[.\s#-]*|e)\s*\d+/i.test(t)) {
			const only = t.match(/^(?:ep(?:isode)?[.\s#-]*|e)?\s*(\d+(?:\.\d+)?)\s*$/i);
			if (!only) return undefined;
			const n = parseFloat(only[1]);
			if (!Number.isFinite(n) || n <= 0) return undefined;
			if (n >= 1900 && n <= 2099) return undefined;
			return n;
		}
		const m =
			t.match(/^(?:ep(?:isode)?[.\s#-]*|e)?\s*(\d+(?:\.\d+)?)\s*$/i) ||
			t.match(/^(\d+(?:\.\d+)?)$/);
		if (!m) return undefined;
		const n = parseFloat(m[1]);
		if (!Number.isFinite(n) || n <= 0) return undefined;
		if (n >= 1900 && n <= 2099) return undefined;
		return n;
	}

	private latestFromTicks($el: cheerio.Cheerio<any>): number | undefined {
		const readOne = (sel: string): number | undefined => {
			const node = $el.find(sel).first();
			if (!node.length) return undefined;
			const text = node.clone().children().remove().end().text().replace(/\s+/g, ' ').trim()
				|| node.text().replace(/\s+/g, ' ').trim();
			const pure = text.match(/^(\d+(?:\.\d+)?)/);
			if (pure) {
				const n = parseFloat(pure[1]);
				if (Number.isFinite(n) && n > 0 && !(n >= 1900 && n <= 2099)) return n;
			}
			return this.parseEpisodeNumber(text);
		};

		const sub = readOne('.tick-item.tick-sub, .tick-sub');
		if (sub != null) return sub;

		const eps = readOne('.tick-item.tick-eps, .tick-eps');
		if (eps != null) return eps;

		const dub = readOne('.tick-item.tick-dub, .tick-dub');
		if (dub != null) return dub;

		let best: number | undefined;
		const items = $el.find('.tick-item');
		for (let i = 0; i < items.length; i++) {
			const node = items.eq(i);
			const text =
				node.clone().children().remove().end().text().replace(/\s+/g, ' ').trim() ||
				node.text().replace(/\s+/g, ' ').trim();
			const n = this.parseEpisodeNumber(text);
			if (n != null && (best == null || n > best)) best = n;
		}
		return best;
	}

	private parseCards($: cheerio.CheerioAPI, limit = PER_PAGE): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('.flw-item, .film_list-wrap .flw-item').each((_, el) => {
			if (out.length >= limit) return;
			const $el = $(el);
			const $a = $el
				.find('a.film-poster-ahref, a[href*="/anime/"], a[href*="-episode-"]')
				.first();
			let href = ($a.attr('href') || $el.find('a').first().attr('href') || '').trim();
			if (!href) return;

			let slug = '';
			const animeM = href.match(/\/anime\/([^/?#]+)/i);
			if (animeM) {
				slug = animeM[1];
			} else {
				const epM = href.match(/\/([^/?#]+)-episode-\d+/i);
				if (epM) slug = epM[1];
				else {
					const path = href.replace(/^https?:\/\/[^/]+/i, '').replace(/^\//, '');
					slug = path.split('/')[0] || '';
					slug = slug.replace(/-episode-\d+$/i, '');
				}
			}
			slug = this.cleanSlug(slug);
			if (!slug || seen.has(slug)) return;
			seen.add(slug);

			const title =
				$el.find('.film-name a, .film-name, .dynamic-name').first().text().replace(/\s+/g, ' ').trim() ||
				$a.attr('title') ||
				slug.replace(/-/g, ' ');

			const cover = this.imgSrc($el.find('.film-poster').length ? $el.find('.film-poster') : $el);

			const latest = this.latestFromTicks($el);

			out.push({
				id: slug,
				title,
				cover,
				sourceId: this.id,
				type: 'Anime',
				latestEpisode: latest
			});
		});

		return out;
	}

	private async fetchJsonPath<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const html = await this.fetchHtml(url);
		try {
			return JSON.parse(html) as T;
		} catch {
			return {} as T;
		}
	}

	private async resolveAnimeId(slug: string): Promise<string> {
		const html = await this.fetchHtml(`${this.baseUrl}/anime/${slug}/`);
		const $ = cheerio.load(html);
		const fromAttr =
			$('[data-animeid]').first().attr('data-animeid') ||
			$('.film-fav[data-animeid]').attr('data-animeid') ||
			$('.item-qtip[data-id]').first().attr('data-id') ||
			'';
		if (fromAttr && /^\d+$/.test(fromAttr)) return fromAttr;

		const m = html.match(/data-animeid=["'](\d+)["']/i);
		if (m) return m[1];
		const m2 = html.match(/\?p=(\d+)/);
		if (m2) return m2[1];
		return '';
	}

	private decodeHash(hash: string): string {
		try {
			return Buffer.from(hash.trim(), 'base64').toString('utf8').trim();
		} catch {
			return '';
		}
	}

	private async resolveEmbed(embedUrl: string, label: string): Promise<AnimeStreamSource[]> {
		const out: AnimeStreamSource[] = [];
		const push = (lbl: string, url: string, referer?: string) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			out.push({
				label: lbl,
				url: u,
				type: this.detectStreamType(u),
				headers: {
					Referer: referer || this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		if (this.detectStreamType(embedUrl) !== 'embed') {
			push(label, embedUrl, this.baseUrl + '/');
			return out;
		}

		try {
			const host = new URL(embedUrl).hostname;
			if (/1anime\.site$/i.test(host)) {
				const html = await this.fetchHtml(embedUrl);
				const m =
					html.match(/<source[^>]+src=["']([^"']+)["']/i) ||
					html.match(/src=["'](https?:\/\/[^"']*\/stream\/[^"']+)["']/i);
				if (m?.[1]) {
					const streamUrl = m[1].startsWith('http') ? m[1] : `https://${host}${m[1]}`;
					push(label, streamUrl, `https://${host}/`);
					return out;
				}
				const idM = embedUrl.match(/\/play\/([A-Za-z0-9_-]+)/i);
				if (idM?.[1]) {
					push(label, `https://${host}/stream/${idM[1]}`, `https://${host}/`);
					return out;
				}
			}
		} catch {
			/* fall through */
		}

		push(`${label} (embed)`, embedUrl, this.baseUrl + '/');
		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;
		const html = await this.fetchHtml(`${this.baseUrl}${path}`);
		const $ = cheerio.load(html);
		return this.parseCards($, PER_PAGE);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);

		const path =
			p <= 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${p}/?s=${encodeURIComponent(q)}`;
		try {
			const html = await this.fetchHtml(`${this.baseUrl}${path}`);
			const $ = cheerio.load(html);
			const cards = this.parseCards($, PER_PAGE);
			if (cards.length) return cards;
		} catch {
			/* fall through */
		}

		const data = await this.fetchJsonPath<{ success?: boolean; html?: string }>(
			`${REST}/search/suggestions?keyword=${encodeURIComponent(q)}`
		);
		if (!data?.html) return [];
		const $ = cheerio.load(data.html);
		const out: Anime[] = [];
		const seen = new Set<string>();
		$('a.nav-item, a[href*="/anime/"]').each((_, el) => {
			if (out.length >= PER_PAGE) return;
			const href = ($(el).attr('href') || '').trim();
			const m = href.match(/\/anime\/([^/?#]+)/i);
			if (!m) return;
			const slug = this.cleanSlug(m[1]);
			if (!slug || seen.has(slug)) return;
			seen.add(slug);
			const title =
				$(el).find('.film-name, h3').text().replace(/\s+/g, ' ').trim() ||
				slug.replace(/-/g, ' ');
			const cover = this.imgSrc($(el));
			out.push({
				id: slug,
				title,
				cover,
				sourceId: this.id,
				type: 'Anime'
			});
		});
		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanSlug(animeId);
		const html = await this.fetchHtml(`${this.baseUrl}/anime/${slug}/`);
		const $ = cheerio.load(html);

		const title =
			$('h2.film-name, h1.film-name, .anisc-detail h2, .anisc-detail h1')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('title').text().split('|')[0].trim() ||
			slug.replace(/-/g, ' ');

		const cover = this.imgSrc($('.anisc-poster .film-poster, .film-poster').first());

		const description = $(
			'.film-description .text, .anisc-info .film-description, #synopsys, .description'
		)
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();

		const genres: string[] = [];
		$('.anisc-info a[href*="/genre/"], .item-list a[href*="/genre/"]').each((_, a) => {
			const g = $(a).text().replace(/\s+/g, ' ').trim();
			if (g && !genres.includes(g)) genres.push(g);
		});

		let status: string | undefined;
		let type: string | undefined;
		let released: string | undefined;
		let studios: string[] | undefined;
		let score: string | undefined;
		let totalEpisodes: string | undefined;
		let japaneseTitle: string | undefined;

		$('.anisc-info .item, .anisc-info-wrap .item').each((_, el) => {
			const label = $(el).find('.item-title, .item-head').text().toLowerCase();
			const value =
				$(el)
					.find('.name, .item-content, a')
					.first()
					.text()
					.replace(/\s+/g, ' ')
					.trim() ||
				$(el).clone().children().remove().end().text().replace(/\s+/g, ' ').trim();
			if (/status/i.test(label)) status = value;
			else if (/type/i.test(label)) type = value;
			else if (/premiered|aired|release/i.test(label)) released = value;
			else if (/studio/i.test(label)) studios = value ? [value] : undefined;
			else if (/score|rating/i.test(label)) score = value;
			else if (/episodes/i.test(label)) totalEpisodes = value;
			else if (/japanese|native/i.test(label)) japaneseTitle = value;
		});

		const numericId =
			$('[data-animeid]').first().attr('data-animeid') ||
			$('.film-fav[data-animeid]').attr('data-animeid') ||
			(html.match(/data-animeid=["'](\d+)["']/i) || [])[1] ||
			'';

		const episodes: AnimeEpisode[] = [];
		if (numericId) {
			try {
				const data = await this.fetchJsonPath<{ status?: boolean; html?: string }>(
					`${REST}/episode/list/${numericId}`
				);
				if (data?.html) {
					const $ep = cheerio.load(data.html);
					$ep('a.ep-item, a.ssl-item').each((_, a) => {
						const num =
							parseFloat($ep(a).attr('data-number') || '') ||
							this.parseEpisodeNumber($ep(a).find('.ssli-order, .ep-num').text());
						if (!num || num <= 0) return;
						const epTitle =
							$ep(a).find('.ep-name, .dynamic-name').text().replace(/\s+/g, ' ').trim() ||
							`Episode ${num}`;
						episodes.push({
							id: `${slug}/ep-${num}`,
							title: epTitle,
							number: num
						});
					});
				}
			} catch {
				/* ignore */
			}
		}

		if (!episodes.length) {
			$('a[href*="-episode-"]').each((_, a) => {
				const href = $(a).attr('href') || '';
				const m = href.match(/-episode-(\d+)/i);
				if (!m) return;
				const num = parseInt(m[1], 10);
				if (!num || episodes.some((e) => e.number === num)) return;
				episodes.push({
					id: `${slug}/ep-${num}`,
					title: `Episode ${num}`,
					number: num
				});
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		return {
			id: slug,
			title,
			cover,
			sourceId: this.id,
			type: type || 'Anime',
			status,
			latestEpisode: episodes[0]?.number,
			description,
			genres,
			studios,
			totalEpisodes:
				totalEpisodes ||
				(episodes.length
					? String(Math.max(...episodes.map((e) => e.number)))
					: undefined),
			released,
			score,
			japaneseTitle,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { slug, ep } = this.episodeParts(episodeId);
		const epn = parseFloat(ep);
		if (!slug || !Number.isFinite(epn) || epn <= 0) return [];

		const animeId = await this.resolveAnimeId(slug);
		if (!animeId) return [];

		let epPostId = '';
		try {
			const data = await this.fetchJsonPath<{ status?: boolean; html?: string }>(
				`${REST}/episode/list/${animeId}`
			);
			if (data?.html) {
				const $ep = cheerio.load(data.html);
				$ep('a.ep-item, a.ssl-item').each((_, a) => {
					const num = parseFloat($ep(a).attr('data-number') || '');
					if (num === epn) {
						epPostId = ($ep(a).attr('data-id') || '').trim();
					}
				});
			}
		} catch {
			/* ignore */
		}

		if (!epPostId) {
			const epUrl = `${this.baseUrl}/${slug}-episode-${Math.floor(epn)}/`;
			try {
				const html = await this.fetchHtml(epUrl);
				const m =
					html.match(/hianime_comments\s*=\s*\{[^}]*"post_id"\s*:\s*"(\d+)"/) ||
					html.match(/data-id="(\d+)"/);
				if (m) epPostId = m[1];
			} catch {
				/* ignore */
			}
		}

		if (!epPostId) return [];

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		try {
			const data = await this.fetchJsonPath<{ status?: boolean; html?: string }>(
				`${REST}/episode/servers?episodeId=${encodeURIComponent(epPostId)}`
			);
			if (data?.html) {
				const $s = cheerio.load(data.html);
				const servers: { type: string; name: string; url: string }[] = [];
				$s('.server-item[data-hash]').each((_, el) => {
					const hash = ($s(el).attr('data-hash') || '').trim();
					const name = ($s(el).attr('data-server-name') || 'Server').trim();
					const type = ($s(el).attr('data-type') || 'sub').trim().toUpperCase();
					if (!hash) return;
					const url = this.decodeHash(hash);
					if (url && /^https?:\/\//i.test(url)) {
						servers.push({ type, name, url });
					}
				});

				for (const s of servers) {
					const label = `${s.type} · ${s.name}`;
					const resolved = await this.resolveEmbed(s.url, label);
					for (const r of resolved) {
						if (seen.has(r.url)) continue;
						seen.add(r.url);
						streams.push(r);
					}
				}
			}
		} catch {
			/* ignore */
		}

		streams.sort((a, b) => {
			const score = (t: AnimeStreamType) => (t === 'hls' ? 0 : t === 'mp4' ? 1 : 2);
			return score(a.type) - score(b.type);
		});

		return streams;
	}
}

export default AniwatchTVSource;
