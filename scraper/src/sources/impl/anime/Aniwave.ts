/**
 * Aniwave (aniwave.so) — Watch anime HD (sub/dub)
 *
 * Official mirrors (same backend): aniwave.so · aniwave.gs · aniwave.ms · aniwave.boo · aniwave.kim
 * Prefer updating BASE if one mirror dies.
 *
 * Latest  : /recently-updated  &  /recently-updated?page={n}
 * Search  : /filter?keyword={q}  (&page=)
 * Detail  : /watch/{slug}-{animeId}
 * Episodes: GET /api/theme/episode/list/{animeId}     → HTML ssl-item (data-id, data-number)
 * Servers : GET /api/theme/episode/servers?episodeId=  → server-item[data-hash] (base64 embed URL)
 * Downloads: GET /api/theme/episode/downloads?episodeId=
 *
 * ID format:
 *   series  : full slug              e.g. a-returner-s-magic-should-be-special-season-2-610
 *   episode : {animeId}/ep-{n}       e.g. 610/ep-1
 *
 * Stream URLs are often https://zokoanime.video/stream/... (embed) — returned as type embed/hls.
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

const DEFAULT_BASE = 'https://aniwave.so';

export class AniwaveSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'aniwave';
	name = 'Aniwave';
	baseUrl = DEFAULT_BASE;

	constructor() {
		super();
		this.headers = {
			...this.headers,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
			Accept:
				'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
			'Accept-Language': 'en-US,en;q=0.9',
			'Sec-Fetch-Dest': 'document',
			'Sec-Fetch-Mode': 'navigate',
			'Sec-Fetch-Site': 'none'
		};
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
		id = id.replace(/\/+$/, '').split('?')[0] || '';
		const m = id.match(/\/watch\/([^/]+)/i);
		if (m) return m[1];
		return id.replace(/^\//, '');
	}

	private animeNumericId(input: string): string {
		const s = String(input || '').replace(/^\//, '');
		const ep = s.match(/^(\d+)\/ep-/i);
		if (ep) return ep[1];
		const tail = s.match(/-(\d+)$/);
		if (tail) return tail[1];
		if (/^\d+$/.test(s)) return s;
		return '';
	}

	private episodeParts(episodeId: string): { animeId: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(\d+)\/ep-(\d+(?:\.\d+)?)/i);
		if (m) return { animeId: m[1], ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { animeId: this.animeNumericId(s), ep: m2?.[1] || '' };
	}

	private isPosterUrl(u: string): boolean {
		if (!u) return false;
		if (/icon-sub|icon-dub|fa-|pixel|spacer|data:image|placeholder|avatar/i.test(u)) return false;
		if (/\.svg(\?|$)/i.test(u)) return false;
		return true;
	}

	private attrImg($img: cheerio.Cheerio<any>): string {
		return (
			$img.attr('data-src') ||
			$img.attr('data-lazy-src') ||
			$img.attr('src') ||
			''
		).trim();
	}

	private posterFromCard($: cheerio.CheerioAPI, $el: cheerio.Cheerio<any>): string {
		const tryOne = (sel: string) => {
			const $img = $el.find(sel).first();
			if (!$img.length) return '';
			const u = this.attrImg($img);
			return this.isPosterUrl(u) ? this.absUrl(u) : '';
		};

		return (
			tryOne('.film-poster > img.film-poster-img') ||
			tryOne('.film-poster > img') ||
			tryOne('img.film-poster-img') ||
			(() => {
				let found = '';
				$el.find('.film-poster img, img').each((_, el) => {
					if (found) return;
					const u = this.attrImg($(el));
					if (this.isPosterUrl(u)) found = this.absUrl(u);
				});
				return found;
			})()
		);
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/download|pahe\.|nekostream|mega\.nz|mediafire/i.test(u)) return 'download';
		return 'embed';
	}

	private decodeDataHash(hash: string): string {
		const h = (hash || '').trim();
		if (!h) return '';
		try {
			const decoded = Buffer.from(h, 'base64').toString('utf8').trim();
			if (/^https?:\/\//i.test(decoded)) return decoded;
		} catch {
			/* ignore */
		}
		return '';
	}

	private async tryResolveZokoHls(embedUrl: string): Promise<string | null> {
		if (!embedUrl || !/zokoanime\.video/i.test(embedUrl)) return null;
		try {
			const html = await this.fetchHtml(embedUrl);
			const patterns = [
				/https?:\/\/[^"'\s<>]+\/master\.m3u8[^"'\s<>]*/gi,
				/https?:\/\/[^"'\s<>]+\.m3u8\?[^"'\s<>]*/gi,
				/https?:\/\/hls\.[^"'\s<>]+\.m3u8[^"'\s<>]*/gi
			];
			const found = new Set<string>();
			for (const re of patterns) {
				const r = new RegExp(re.source, re.flags);
				let m: RegExpExecArray | null;
				while ((m = r.exec(html)) !== null) {
					const u = (m[0] || '').replace(/[\\],+$/, '').trim();
					if (u.includes('.m3u8')) found.add(u);
				}
			}
			const list = Array.from(found);
			if (!list.length) return null;
			list.sort((a, b) => {
				const score = (u: string) =>
					(/master\.m3u8/i.test(u) ? 2 : 0) + (/hls\.dramahot/i.test(u) ? 1 : 0);
				return score(b) - score(a);
			});
			return list[0];
		} catch {
			return null;
		}
	}

	private async fetchApiJson<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const html = await this.fetchHtml(url);
		try {
			return JSON.parse(html) as T;
		} catch {
			return {} as T;
		}
	}

	private parseListItem($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a =
			$el.find('a[href*="/watch/"]').first().length > 0
				? $el.find('a[href*="/watch/"]').first()
				: $el.is('a')
					? $el
					: $el.find('a').first();
		const href = ($a.attr('href') || '').trim();
		if (!href || !/\/watch\//i.test(href)) return null;

		const id = this.cleanId(href);
		if (!id) return null;

		const title =
			this.cleanTitle(
				$el.find('.film-name a, .dynamic-name, .film-name, a.dynamic-name').first().text() ||
					$a.attr('title') ||
					$el.find('img').attr('alt') ||
					''
			) || id.replace(/-\d+$/, '').replace(/-/g, ' ');

		const cover = this.posterFromCard($, $el);

		let latestEpisode: number | undefined;
		const subText = $el.find('.tick-sub .aniwave-tick-content, .tick-item.tick-sub').first().text();
		const subNum = parseFloat(subText.replace(/[^\d.]/g, ''));
		if (Number.isFinite(subNum) && subNum > 0) latestEpisode = subNum;
		else {
			const epsText = $el.find('.tick-eps .aniwave-tick-content, .tick-item.tick-eps').first().text();
			const epsNum = parseFloat(epsText.replace(/[^\d.]/g, ''));
			if (Number.isFinite(epsNum) && epsNum > 0) latestEpisode = epsNum;
		}

		const typeText = $el.find('.fd-infor .fdi-item, .film-infor, .tick-type').first().text().trim();
		const typeClean =
			typeText && /TV|ONA|OVA|Movie|Special|Music/i.test(typeText)
				? typeText.match(/TV|ONA|OVA|Movie|Special|Music/i)?.[0]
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

	private collectCards($: cheerio.CheerioAPI): Anime[] {
		const items: Anime[] = [];
		const seen = new Set<string>();

		const push = (el: any) => {
			const item = this.parseListItem($, el);
			if (!item || seen.has(item.id)) return;
			seen.add(item.id);
			items.push(item);
		};

		$('.flw-item, .film_list-wrap .flw-item, .item').each((_, el) => push(el));

		if (!items.length) {
			$('a[href*="/watch/"]').each((_, el) => {
				const $a = $(el);
				if ($a.find('img').length || $a.closest('.flw-item').length) push(el);
			});
		}

		return items.slice(0, PER_PAGE_TARGET);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/recently-updated' : `/recently-updated?page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.collectCards($);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);
		const enc = encodeURIComponent(q);
		const path =
			p <= 1 ? `/filter?keyword=${enc}` : `/filter?keyword=${enc}&page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.collectCards($);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId);
		const numId = this.animeNumericId(slug);
		const html = await this.fetchHtml(`/watch/${slug}`);
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h2.film-name, h1.film-name, h1.heading-name, h1, h2').first().text() ||
					$('meta[property="og:title"]').attr('content') ||
					''
			)
				.replace(/\s*[-–|]\s*Aniwave.*$/i, '')
				.trim() || slug.replace(/-\d+$/, '').replace(/-/g, ' ');

		const og = ($('meta[property="og:image"]').attr('content') || '').trim();
		const cover =
			(og && this.isPosterUrl(og) ? this.absUrl(og) : '') ||
			this.posterFromCard($, $.root()) ||
			this.absUrl(
				this.attrImg($('.film-poster > img, .anime-poster img, .poster img').first())
			);

		const description =
			$('.film-description .text, .shorting, .description, .anime-description')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		const genres: string[] = [];
		$('a[href*="/genres/"], .item-list a[href*="genre"]').each((_, el) => {
			const g = $(el).text().replace(/,/g, '').trim();
			if (g && g.length < 40 && !genres.includes(g)) genres.push(g);
		});

		let type: string | undefined;
		let status: string | undefined;
		let season: string | undefined;
		let released: string | undefined;
		let totalEpisodes: string | undefined;
		let score: string | undefined;
		const studios: string[] = [];

		$('.anisc-info .item, .film-stats .item, .ani-info .item').each((_, el) => {
			const $it = $(el);
			const label = $it.find('.item-head, .name').first().text().replace(/:/g, '').trim();
			const value = $it
				.clone()
				.children('.item-head, .name')
				.remove()
				.end()
				.text()
				.replace(/\s+/g, ' ')
				.trim();
			if (!label) return;
			if (/^Type$/i.test(label)) type = value;
			else if (/^Status$/i.test(label)) status = value;
			else if (/^Premiered|Season$/i.test(label)) season = value;
			else if (/^Aired|Date$/i.test(label)) released = value;
			else if (/^Episodes$/i.test(label)) totalEpisodes = value;
			else if (/^Studios?$/i.test(label) && value) studios.push(value);
			else if (/^Score|Rating$/i.test(label)) {
				const m = value.match(/[\d.]+/);
				if (m) score = m[0];
			}
		});

		// Episodes via API
		const episodes: AnimeEpisode[] = [];
		if (numId) {
			try {
				const epData = await this.fetchApiJson<{ status?: boolean; html?: string }>(
					`/api/theme/episode/list/${numId}`
				);
				const epHtml = epData?.html || '';
				if (epHtml) {
					const $ep = cheerio.load(epHtml);
					$ep('a.ssl-item, .ssl-item, a[data-id][data-number]').each((_, el) => {
						const $a = $ep(el);
						const dbId = ($a.attr('data-id') || '').trim();
						const num =
							parseFloat($a.attr('data-number') || '') ||
							parseFloat($a.find('.ssli-order').text()) ||
							0;
						if (!num) return;
						const epTitle =
							$a.find('.ep-name, .ssli-detail').text().replace(/\s+/g, ' ').trim() ||
							`Episode ${num}`;
						episodes.push({
							id: `${numId}/ep-${num}`,
							title: epTitle,
							number: num
						});
						(episodes[episodes.length - 1] as any)._dbId = dbId;
					});
				}
			} catch {
				/* ignore */
			}
		}

		episodes.sort((a, b) => b.number - a.number);

		if (!totalEpisodes && episodes.length) {
			totalEpisodes = String(Math.max(...episodes.map((e) => e.number)));
		}

		if (status && /airing|releasing/i.test(status)) status = 'Ongoing';
		if (status && /finished|completed/i.test(status)) status = 'Completed';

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
			studios: studios.length ? studios : undefined,
			totalEpisodes,
			season,
			released,
			score,
			episodes
		};
	}

	private async resolveEpisodeDbId(animeNumId: string, epNum: string): Promise<string> {
		try {
			const epData = await this.fetchApiJson<{ html?: string }>(
				`/api/theme/episode/list/${animeNumId}`
			);
			const epHtml = epData?.html || '';
			if (!epHtml) return '';
			const $ep = cheerio.load(epHtml);
			let found = '';
			$ep('a[data-id][data-number], .ssl-item[data-id]').each((_, el) => {
				const $a = $ep(el);
				const num = ($a.attr('data-number') || $a.find('.ssli-order').text() || '').trim();
				if (num === epNum || parseFloat(num) === parseFloat(epNum)) {
					found = ($a.attr('data-id') || '').trim();
				}
			});
			return found;
		} catch {
			return '';
		}
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { animeId, ep } = this.episodeParts(episodeId);
		if (!animeId || !ep) return [];

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u)) return;
			seen.add(u);
			streams.push({
				label,
				url: u,
				type: type || this.detectStreamType(u),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const episodeDbId = await this.resolveEpisodeDbId(animeId, ep);
		if (!episodeDbId) return streams;

		try {
			const data = await this.fetchApiJson<{ status?: boolean; html?: string }>(
				`/api/theme/episode/servers?episodeId=${encodeURIComponent(episodeDbId)}`
			);
			const serverHtml = data?.html || '';
			if (serverHtml) {
				const $ = cheerio.load(serverHtml);
				const embeds: { label: string; url: string }[] = [];
				$('.server-item[data-hash], [data-hash][data-server-name]').each((_, el) => {
					const $el = $(el);
					const hash = ($el.attr('data-hash') || '').trim();
					const name = ($el.attr('data-server-name') || $el.text() || 'Server')
						.replace(/\s+/g, ' ')
						.trim();
					const kind = ($el.attr('data-type') || 'sub').toUpperCase();
					let embed = this.decodeDataHash(hash);
					if (!embed) return;
					if (/zokoanime\.video\/stream\//i.test(embed) && !/[?&]autostart=/i.test(embed)) {
						embed += (embed.includes('?') ? '&' : '?') + 'autostart=true&asi=0&autonext=0';
					}
					embeds.push({ label: `${kind} · ${name}`, url: embed });
				});

				for (const em of embeds) {
					const hls = await this.tryResolveZokoHls(em.url);
					if (hls) {
						push(`${em.label} · HLS`, hls, 'hls');
					}
					push(em.label, em.url, 'embed');
				}
			}
		} catch {
			/* ignore */
		}

		try {
			const data = await this.fetchApiJson<{ status?: boolean; html?: string }>(
				`/api/theme/episode/downloads?episodeId=${encodeURIComponent(episodeDbId)}`
			);
			const dlHtml = data?.html || '';
			if (dlHtml) {
				const $ = cheerio.load(dlHtml);
				$('.dl-list a.dl-chip[href], .dl-grp-items a[href], a.btn.dl-chip[href]').each(
					(_, el) => {
						const $a = $(el);
						const href = ($a.attr('href') || '').trim();
						if (!href || href.startsWith('javascript') || href === '#') return;
						const quality = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
						const group =
							$a
								.closest('.dl-grp')
								.find('.dl-grp-toggle')
								.first()
								.text()
								.replace(/\s+/g, ' ')
								.replace(/[▼▲]/g, '')
								.trim() || 'DL';
						push(`DL · ${group} · ${quality}`, this.absUrl(href), 'download');
					}
				);
			}
		} catch {
			/* ignore */
		}

		return streams;
	}
}

export default AniwaveSource;
