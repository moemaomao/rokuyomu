/**
 * Anichi (anichi.cz)
 *
 * Latest  : /home  — .item cards (~24)
 * Search  : /ajax/anime/search?keyword={q}  |  /filter?keyword={q}&page={n}
 * Detail  : /anime/{slug}  (meta)  |  /watch/{slug} (player)
 * Episodes: GET /ajax/episode/list/{animeId}
 * Servers : GET /ajax/server/list?servers={data-ids}
 * Streams : GET /ajax/server?get={data-link-id}  → megaplay.buzz
 *           resolved to HLS via /stream/getSources + AES decrypt
 *
 * ID format:
 *   series  : {slug}              e.g. one-piece-odmau
 *   episode : {animeId}/ep-{n}    e.g. 1642/ep-1
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
 */

import * as cheerio from 'cheerio';
import { createDecipheriv } from 'crypto';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

const PER_PAGE_TARGET = 24;

const MEGAPLAY_ENC_KEY = "i?LMTAx0Q6,:}50U";
const MEGAPLAY_ENC_IV = "W0;27ToaUpl_P%'c";

export class AnichiSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'anichi';
	name = 'Anichi';
	baseUrl = 'https://anichi.cz';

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
		id = id.replace(/\/ep-\d+(?:\.\d+)?$/i, '');
		const m = id.match(/\/(?:watch|anime)\/([^/]+)/i);
		if (m) return m[1];
		return id.replace(/^\//, '');
	}

	private numericId(input: string): string {
		const s = String(input || '');
		const ep = s.match(/^(\d+)\/ep-/i);
		if (ep) return ep[1];
		if (/^\d+$/.test(s)) return s;
		return '';
	}

	private episodeParts(episodeId: string): { animeId: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(\d+)\/ep-(\d+(?:\.\d+)?)/i);
		if (m) return { animeId: m[1], ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { animeId: this.numericId(s), ep: m2?.[1] || '' };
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
			.trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private streamHeaders(referer?: string): Record<string, string> {
		return {
			Referer: referer || `${this.baseUrl}/`,
			Origin: this.baseUrl
		};
	}

	private async fetchAjaxJson<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const html = await fetchWithCf(url, {
			headers: {
				...this.headers,
				'X-Requested-With': 'XMLHttpRequest',
				Accept: 'application/json, text/javascript, */*; q=0.01',
				Referer: `${this.baseUrl}/`,
				Origin: this.baseUrl
			}
		});
		try {
			return JSON.parse(html) as T;
		} catch {
			return {} as T;
		}
	}

	private padKeyBytes(s: string, len: number): Buffer {
		const src = Buffer.from(s, 'utf8');
		const out = Buffer.alloc(len);
		src.copy(out, 0, 0, Math.min(src.length, len));
		return out;
	}

	private b64UrlDecode(input: string): Buffer {
		let s = String(input).replace(/-/g, '+').replace(/_/g, '/');
		const pad = s.length % 4;
		if (pad) s += '='.repeat(4 - pad);
		return Buffer.from(s, 'base64');
	}

	private decryptMegaplayEnc(enc: string): { file?: string } | null {
		try {
			const key = this.padKeyBytes(MEGAPLAY_ENC_KEY, 32);
			const iv = this.padKeyBytes(MEGAPLAY_ENC_IV, 16);
			const data = this.b64UrlDecode(enc);
			const decipher = createDecipheriv('aes-256-cbc', key, iv);
			const pt = Buffer.concat([decipher.update(data), decipher.final()]);
			return JSON.parse(pt.toString('utf8')) as { file?: string };
		} catch {
			return null;
		}
	}

	private async resolveMegaplayToHls(embedUrl: string): Promise<string | null> {
		if (!embedUrl || !/megaplay\.buzz/i.test(embedUrl)) return null;

		try {
			const page = await fetchWithCf(embedUrl, {
				headers: {
					...this.headers,
					Referer: `${this.baseUrl}/`,
					Accept: 'text/html,application/xhtml+xml,*/*'
				}
			});

			const idMatch =
				page.match(/id=["']megaplay-player["'][^>]*data-id=["'](\d+)["']/i) ||
				page.match(/data-id=["'](\d+)["'][^>]*id=["']megaplay-player["']/i) ||
				page.match(/data-id=["'](\d+)["']/i) ||
				page.match(/File\s+(\d+)\s*-/i);
			const mediaId = idMatch?.[1];
			if (!mediaId) return null;

			const apiUrl = `https://megaplay.buzz/stream/getSources?id=${encodeURIComponent(mediaId)}`;
			const raw = await fetchWithCf(apiUrl, {
				headers: {
					...this.headers,
					'X-Requested-With': 'XMLHttpRequest',
					Accept: 'application/json, text/javascript, */*; q=0.01',
					Referer: embedUrl,
					Origin: 'https://megaplay.buzz'
				}
			});

			const data = JSON.parse(raw) as {
				enc?: string;
				sources?: Array<{ file?: string } | string>;
				file?: string;
			};

			if (data?.enc) {
				const dec = this.decryptMegaplayEnc(data.enc);
				if (dec?.file && /^https?:\/\//i.test(dec.file)) return dec.file;
			}
			if (typeof data?.file === 'string' && data.file.startsWith('http')) return data.file;
			if (Array.isArray(data?.sources) && data.sources.length) {
				const first = data.sources[0] as any;
				const f = first?.file || first?.src || (typeof first === 'string' ? first : '');
				if (f && /^https?:\/\//i.test(f)) return f;
			}
		} catch {
			/* ignore */
		}
		return null;
	}

	private parseItemCards($: cheerio.CheerioAPI, limit = PER_PAGE_TARGET): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('.item, .aitem').each((_, el) => {
			if (out.length >= limit) return;
			const $el = $(el);
			const $a =
				$el.find('a[href*="/watch/"], a[href*="/anime/"]').first().length > 0
					? $el.find('a[href*="/watch/"], a[href*="/anime/"]').first()
					: $el.is('a')
						? $el
						: $el.find('a').first();

			const href = $a.attr('href') || '';
			const id = this.cleanId(href);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const title =
				this.cleanTitle(
					$el.find('.d-title, .title, h6, h3').first().text() ||
						$a.attr('title') ||
						$el.find('img').attr('alt') ||
						''
				) || id.replace(/-/g, ' ');

			const cover = this.absUrl(this.imgSrc($el.find('img').first()) || this.imgSrc($el));

			let latestEpisode: number | undefined;
			const epText =
				$el.find('.ep-status, .epx, .episode, .tick-item').first().text() ||
				$el.find('.series-pill--sub, .sub').first().text() ||
				'';
			const em = epText.match(/(\d+)/);
			if (em) latestEpisode = parseInt(em[1], 10);

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				...(latestEpisode != null ? { latestEpisode } : {})
			});
		});

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = `/filter?page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseItemCards($, PER_PAGE_TARGET);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);

		try {
			const html = await this.fetchHtml(
				`/filter?keyword=${encodeURIComponent(q)}&page=${p}`
			);
			const $ = cheerio.load(html);
			const cards = this.parseItemCards($, PER_PAGE_TARGET);
			if (cards.length) return cards;
		} catch {
			/* fall through */
		}

		try {
			const data = await this.fetchAjaxJson<{
				status?: number;
				result?: { html?: string } | string;
			}>(`/ajax/anime/search?keyword=${encodeURIComponent(q)}`);

			const html =
				typeof data?.result === 'object' && data.result?.html
					? data.result.html
					: typeof data?.result === 'string'
						? data.result
						: '';
			if (html) {
				const $ = cheerio.load(html);
				return this.parseItemCards($, PER_PAGE_TARGET);
			}
		} catch {
			/* ignore */
		}

		return [];
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId);
		let html = '';
		try {
			html = await this.fetchHtml(`/anime/${slug}`);
		} catch {
			html = await this.fetchHtml(`/watch/${slug}`);
		}
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h1.series-title, h1.d-title, h1').first().text() ||
					$('.d-title').first().text() ||
					''
			) || slug.replace(/-/g, ' ');

		const japaneseTitle =
			$('h1.d-title, .d-title').first().attr('data-jp') || undefined;
		const englishTitle =
			$('h1.d-title, .d-title').first().attr('data-en') || undefined;

		const cover = this.absUrl(
			this.imgSrc($('.poster img, .series-poster img, .ani img, img').first())
		);

		const description = this.cleanTitle(
			$('.series-blurb__full, .series-blurb__short, .synopsis, .description')
				.first()
				.text()
		);

		const facts: Record<string, string> = {};
		$('.series-fact').each((_, el) => {
			const $el = $(el);
			const label = $el
				.find('.series-fact__label')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim()
				.toLowerCase();
			const val = $el
				.find('.series-fact__value, span')
				.not('.series-fact__label')
				.text()
				.replace(/\s+/g, ' ')
				.trim();
			if (label && val) facts[label] = val;
		});

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('.series-facts a[href*="/genre/"], .series-fact a[href*="/genre/"]').each(
			(_, a) => {
				const g = $(a).text().replace(/\s+/g, ' ').trim();
				if (!g || g.length > 28) return;
				const key = g.toLowerCase();
				if (seenG.has(key)) return;
				seenG.add(key);
				genres.push(g);
			}
		);

		if (!genres.length && facts['genres']) {
			for (const part of facts['genres'].split(/[,/|]/)) {
				const g = part.trim();
				if (!g || g.length > 28) continue;
				const key = g.toLowerCase();
				if (seenG.has(key)) continue;
				seenG.add(key);
				genres.push(g);
			}
		}

		const studios: string[] = [];
		$('.series-facts a[href*="/studio/"]').each((_, a) => {
			const s = $(a).text().replace(/\s+/g, ' ').trim();
			if (s) studios.push(s);
		});
		if (!studios.length && facts['studios']) {
			for (const part of facts['studios'].split(/[,/|]/)) {
				const s = part.trim();
				if (s) studios.push(s);
			}
		}

		const producers: string[] = [];
		$('.series-facts a[href*="/producer/"]').each((_, a) => {
			const s = $(a).text().replace(/\s+/g, ' ').trim();
			if (s) producers.push(s);
		});
		if (!producers.length && facts['producers']) {
			for (const part of facts['producers'].split(/[,/|]/)) {
				const s = part.trim();
				if (s && !/genres?/i.test(s)) producers.push(s);
			}
		}

		const status = facts['status'] || undefined;
		const type =
			facts['type'] ||
			$('.series-pill')
				.filter((_, el) => /TV|ONA|OVA|Movie|Special/i.test($(el).text()))
				.first()
				.text()
				.trim() ||
			undefined;
		const score = facts['mal'] || facts['score'] || undefined;
		const released = facts['aired'] || undefined;
		const duration = facts['duration'] || undefined;
		const totalEpisodes = facts['episodes'] || undefined;
		const season = facts['premiered']?.replace(/&nbsp;?/g, ' ').trim() || undefined;
		const synonyms = facts['other name']
			? facts['other name']
					.split(/[,;]/)
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;

		let numId =
			$('.favourite, .ctrl-dropdown, [data-id][data-fetch]').attr('data-id') ||
			$('#w-rating').attr('data-id') ||
			$('[data-manga-id]').attr('data-manga-id') ||
			$('.ani.poster').attr('data-id') ||
			'';
		if (!numId) {
			const m = html.match(/ajax\/episode\/list\/(\d+)/);
			if (m) numId = m[1];
		}
		if (!numId) {
			$('[data-id]').each((_, el) => {
				const v = ($(el).attr('data-id') || '').trim();
				if (/^\d{2,}$/.test(v) && !numId) numId = v;
			});
		}

		const episodes: AnimeEpisode[] = [];
		if (numId) {
			try {
				const epData = await this.fetchAjaxJson<{ status?: number; result?: string }>(
					`/ajax/episode/list/${numId}`
				);
				const epHtml =
					epData?.status === 200 && typeof epData?.result === 'string'
						? epData.result
						: '';
				if (epHtml) {
					const $e = cheerio.load(epHtml);
					const seenEp = new Set<number>();
					$e('a[data-num], a[data-ids]').each((_, el) => {
						const $a = $e(el);
						const num = parseFloat($a.attr('data-num') || $a.attr('data-slug') || '');
						if (!Number.isFinite(num) || num <= 0 || seenEp.has(num)) return;
						seenEp.add(num);
						episodes.push({
							id: `${numId}/ep-${num}`,
							title: `Episode ${num}`,
							number: num
						});
					});
					episodes.sort((a, b) => a.number - b.number);
				}
			} catch {
				/* ignore */
			}
		}

		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		return {
			id: slug,
			title,
			cover,
			sourceId: this.id,
			description,
			genres,
			japaneseTitle,
			englishTitle,
			synonyms,
			studios: studios.length ? studios : undefined,
			producers: producers.length ? producers : undefined,
			status,
			type,
			score,
			released,
			duration,
			totalEpisodes,
			season,
			latestEpisode,
			episodes
		};
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();
		const headers = this.streamHeaders();

		let { animeId, ep } = this.episodeParts(episodeId);
		const slug = this.cleanId(episodeId).replace(/\/ep-\d+(?:\.\d+)?$/i, '');

		if (!animeId) {
			try {
				const html = await this.fetchHtml(`/anime/${slug}`);
				const $ = cheerio.load(html);
				animeId =
					$('.favourite, .ctrl-dropdown, [data-id][data-fetch]').attr('data-id') ||
					$('[data-manga-id]').attr('data-manga-id') ||
					$('[data-id]').first().attr('data-id') ||
					(html.match(/ajax\/episode\/list\/(\d+)/) || [])[1] ||
					'';
			} catch {
				try {
					const html = await this.fetchHtml(`/watch/${slug}`);
					const $ = cheerio.load(html);
					animeId =
						$('[data-id]').first().attr('data-id') ||
						(html.match(/ajax\/episode\/list\/(\d+)/) || [])[1] ||
						'';
				} catch {
					/* ignore */
				}
			}
		}

		if (!animeId) return out;

		let dataIds = '';
		try {
			const epData = await this.fetchAjaxJson<{ status?: number; result?: string }>(
				`/ajax/episode/list/${animeId}`
			);
			const epHtml =
				epData?.status === 200 && typeof epData?.result === 'string'
					? epData.result
					: '';
			if (epHtml) {
				const $e = cheerio.load(epHtml);
				const targetEp = ep || '1';
				let $match = $e(`a[data-num="${targetEp}"]`).first();
				if (!$match.length) $match = $e(`a[data-slug="${targetEp}"]`).first();
				if (!$match.length) $match = $e('a[data-ids]').first();
				dataIds = $match.attr('data-ids') || '';
			}
		} catch {
			/* ignore */
		}

		if (!dataIds) return out;

		let serverHtml = '';
		try {
			const srv = await this.fetchAjaxJson<{ status?: number; result?: string }>(
				`/ajax/server/list?servers=${encodeURIComponent(dataIds)}`
			);
			serverHtml =
				srv?.status === 200 && typeof srv?.result === 'string' ? srv.result : '';
		} catch {
			/* ignore */
		}
		if (!serverHtml) return out;

		const $s = cheerio.load(serverHtml);
		type ServerEntry = { label: string; linkId: string; type: string };
		const servers: ServerEntry[] = [];

		$s('.servers .type, .type[data-type]').each((_, typeEl) => {
			const typeAttr = ($s(typeEl).attr('data-type') || '').toLowerCase();
			$s(typeEl)
				.find('li[data-link-id]')
				.each((_, li) => {
					const $li = $s(li);
					const linkId = ($li.attr('data-link-id') || '').trim();
					const name = $li.text().replace(/\s+/g, ' ').trim() || 'Server';
					if (!linkId) return;
					const label =
						typeAttr && /sub|dub|raw|hsub/i.test(typeAttr)
							? `${name} (${typeAttr.toUpperCase()})`
							: name;
					servers.push({ label, linkId, type: typeAttr });
				});
		});

		if (!servers.length) {
			$s('li[data-link-id]').each((_, li) => {
				const $li = $s(li);
				const linkId = ($li.attr('data-link-id') || '').trim();
				const name = $li.text().replace(/\s+/g, ' ').trim() || 'Server';
				if (linkId) servers.push({ label: name, linkId, type: '' });
			});
		}

		const batch = servers.slice(0, 10);
		const resolved = await Promise.all(
			batch.map(async (srv) => {
				try {
					const data = await this.fetchAjaxJson<{
						status?: number;
						result?: { url?: string } | string;
					}>(`/ajax/server?get=${encodeURIComponent(srv.linkId)}`);

					let embed = '';
					if (typeof data?.result === 'object' && data.result?.url) {
						embed = data.result.url;
					} else if (
						typeof data?.result === 'string' &&
						/^https?:\/\//i.test(data.result)
					) {
						embed = data.result;
					}
					if (!embed) {
						return {
							label: srv.label,
							url: '',
							type: undefined as AnimeStreamType | undefined
						};
					}

					if (/megaplay\.buzz/i.test(embed)) {
						const hls = await this.resolveMegaplayToHls(embed);
						if (hls) {
							return {
								label: srv.label,
								url: hls,
								type: 'hls' as AnimeStreamType,
								referer: 'https://megaplay.buzz/'
							};
						}
					}

					return {
						label: srv.label,
						url: embed,
						type: undefined as AnimeStreamType | undefined
					};
				} catch {
					return {
						label: srv.label,
						url: '',
						type: undefined as AnimeStreamType | undefined
					};
				}
			})
		);

		for (const r of resolved) {
			if (!r.url) continue;
			const key = r.url + '|' + r.label;
			if (seen.has(key)) continue;
			seen.add(key);

			const hdrs =
				r.type === 'hls'
					? {
							Referer: (r as any).referer || 'https://megaplay.buzz/',
							Origin: 'https://megaplay.buzz'
						}
					: headers;

			out.push({
				label: r.label,
				url: r.url,
				type: r.type || this.detectStreamType(r.url),
				headers: hdrs
			});
		}

		return out;
	}
}

export default AnichiSource;
