/**
 * Aniwaves (aniwaves.tv) — Watch anime HD (sub/dub)
 *
 * Latest  : /updated  &  /updated/page/{n}   (~24 kartu)
 * Search  : /ajax/anime/search?keyword={q}
 * Detail  : /watch/{slug}-{id}
 * Episodes: GET /ajax/episode/list/{id}
 * Servers : GET /ajax/server/list?servers={id}&eps={n}
 * Streams : GET /ajax/sources?id={data-link-id}  → result.url (embed)
 *           then resolve VhsCDN/Vidplay via /embed-1/getSources?id=...
 *
 * ID format:
 *   series  : {slug}-{id}          e.g. ao-no-hako-season-2-82776
 *   episode : {id}/ep-{n}          e.g. 82776/ep-9
 *
 * CF: hardcode CF_CLEARANCE di bawah + setCfSession di constructor
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { setCfSession } from '../../../lib/cfCookieJar';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

const PER_PAGE_TARGET = 24;

const CF_CLEARANCE =
	'CjxaZ5VUErrgEXaxLOVnv_fCg2eEyE_2dHjwFpDxV4nbcQxY8msaTEzkL2jhYZhzcnkKrwaJ1JsoaSp0MUkMA3-Gfhd14RVclTk8mjwD7KWbOxGE4qcTrdA4BCPBmzIZGmP8jM-m9R-M7EmmWNYb-8EX4HkHSdjytB9fOXWMG6Cj0hODpp31ySbl3QYllEwPAkq3OrxgkR-16g-1a1QGoYSHE-FkbYqn9LGzVz9LiUcZapgU5tZ4fB5herZXuQXsp4RMf3zh3FLT7EIbZBh08LOxSW_8R7GtOfmZhgzudwWif12RVHgSktYkaqpLuHumfu9RHF2uSUQWnnelAm6RhZIBoKJFjbUk8ZajrPAg5r-q4a1eYg';

const CF_USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CF_EXTRA_COOKIES = '';

const CF_TTL_MS = 4 * 60 * 60 * 1000;

function buildCfCookieHeader(): string {
	const raw = (CF_CLEARANCE || '').trim();
	if (!raw || raw.startsWith('PASTE_')) return '';
	const clearance = raw.includes('cf_clearance=') ? raw : `cf_clearance=${raw}`;
	const extra = (CF_EXTRA_COOKIES || '').trim();
	return extra ? `${clearance}; ${extra}` : clearance;
}

export class AniwavesSource extends BaseAnimeSource implements IAnimeSource {
	id = 'aniwaves';
	name = 'Aniwaves';
	baseUrl = 'https://aniwaves.tv';

	constructor() {
		super();
		const ua = (CF_USER_AGENT || '').trim() || this.headers['User-Agent'];
		this.headers = {
			...this.headers,
			'User-Agent': ua,
			Accept:
				'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
			'Accept-Language': 'en-US,en;q=0.9',
			'Sec-Fetch-Dest': 'document',
			'Sec-Fetch-Mode': 'navigate',
			'Sec-Fetch-Site': 'none',
			'Sec-Ch-Ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
			'Sec-Ch-Ua-Mobile': '?0',
			'Sec-Ch-Ua-Platform': '"Windows"'
		};

		const cookie = buildCfCookieHeader();
		if (cookie) {
			setCfSession(this.baseUrl + '/', cookie, ua, CF_TTL_MS);
			console.log('[aniwaves] hardcoded CF cookie seeded');
		} else {
			console.warn('[aniwaves] CF_CLEARANCE kosong — isi const CF_CLEARANCE');
		}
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

	private numericId(input: string): string {
		const s = String(input || '');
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
		return { animeId: this.numericId(s), ep: m2?.[1] || '' };
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		const style = $el.attr('style') || $el.find('[style*="background"]').attr('style') || '';
		const bg = style.match(/url\(['"]?([^'")]+)['"]?\)/i);
		if (bg?.[1]) return bg[1].trim();
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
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
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('m3u8')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private async fetchAjaxJson<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const html = await this.fetchHtml(url);
		try {
			return JSON.parse(html) as T;
		} catch {
			return {} as T;
		}
	}

	private async resolveEmbedToStream(embedUrl: string): Promise<string | null> {
		if (!embedUrl || !/^https?:\/\//i.test(embedUrl)) return null;
		if (/\.m3u8(\?|$)/i.test(embedUrl) || /\.(mp4|mkv|webm)(\?|$)/i.test(embedUrl)) {
			return embedUrl;
		}

		try {
			const u = new URL(embedUrl);
			const host = u.hostname.toLowerCase();

			if (
				host.includes('vhscdn') ||
				host.includes('vidplay') ||
				host.includes('megacloud') ||
				/\/embed-\d+\//i.test(u.pathname)
			) {
				const pathParts = u.pathname.split('/').filter(Boolean);
				const embedPrefix = pathParts.find((p) => /^embed-\d+$/i.test(p)) || 'embed-1';
				const sourceId =
					pathParts.find((p) => p.length > 40 && /^[a-f0-9]+$/i.test(p)) ||
					pathParts[pathParts.length - 1] ||
					'';

				if (sourceId && sourceId.length > 16) {
					const apiUrl = `${u.origin}/${embedPrefix}/getSources?id=${encodeURIComponent(sourceId)}`;
					const raw = await this.fetchHtml(apiUrl);
					try {
						const data = JSON.parse(raw) as {
							sources?: string | { file?: string; src?: string }[];
							file?: string;
						};

						if (typeof data?.sources === 'string' && data.sources.startsWith('http')) {
							return data.sources;
						}
						if (Array.isArray(data?.sources) && data.sources.length) {
							const first = data.sources[0] as any;
							const f = first?.file || first?.src || first?.url || '';
							if (f && /^https?:\/\//i.test(f)) return f;
						}
						if (typeof data?.file === 'string' && data.file.startsWith('http')) {
							return data.file;
						}
					} catch {
						/* ignore */
					}
				}
			}

			const html = await this.fetchHtml(embedUrl);
			const patterns: RegExp[] = [
				/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/gi,
				/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/gi,
				/file\s*[:=]\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/gi,
				/source\s*[:=]\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/gi,
				/src\s*[:=]\s*["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/gi
			];

			const found = new Set<string>();
			for (const re of patterns) {
				const r = new RegExp(re.source, re.flags);
				let m: RegExpExecArray | null;
				while ((m = r.exec(html)) !== null) {
					const candidate = (m[1] || m[0] || '').trim();
					if (candidate.includes('.m3u8')) found.add(candidate);
				}
			}
			const list = Array.from(found);
			if (list.length) {
				list.sort((a, b) => b.length - a.length);
				return list[0];
			}
		} catch {
			/* ignore */
		}

		return null;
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
				$el.find('.name.d-title, a.name, .d-title').first().text() ||
					$a.attr('title') ||
					$el.find('img').attr('alt') ||
					''
			) || id.replace(/-\d+$/, '').replace(/-/g, ' ');

		const cover = this.absUrl(this.imgSrc($el.find('.poster img, img, .poster').first()));

		let latestEpisode: number | undefined;
		const subEp = $el.find('.ep-status.sub span, .m-item').first().text().trim();
		const subNum = parseFloat(subEp);
		if (Number.isFinite(subNum) && subNum > 0) latestEpisode = subNum;
		else {
			$el.find('.ep-status span, .m-item span').each((_, s) => {
				const n = parseFloat($(s).text().trim());
				if (Number.isFinite(n) && n > 0 && !latestEpisode) latestEpisode = n;
			});
		}

		const type =
			$el.find('.meta .right, .m-item label').last().text().replace(/\s+/g, ' ').trim() ||
			undefined;
		const typeClean = type && /TV|ONA|OVA|Movie|Special/i.test(type) ? type : undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: typeClean || 'Anime',
			latestEpisode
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

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/updated' : `/updated/page/${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const items: Anime[] = [];

		const selectedRoot = $('#recent-update .body, .body .items, .items').first();
		const root = selectedRoot.length ? selectedRoot : $('body');

		root.find('div.item').each((_, el) => {
			const item = this.parseListItem($, el);
			if (item) items.push(item);
		});

		if (!items.length) {
			$('div.item').each((_, el) => {
				const item = this.parseListItem($, el);
				if (item) items.push(item);
			});
		}

		return this.dedupe(items).slice(0, PER_PAGE_TARGET);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const data = await this.fetchAjaxJson<{
			status?: number;
			result?: { html?: string } | string;
		}>(`/ajax/anime/search?keyword=${encodeURIComponent(q)}`);

		let html = '';
		if (typeof data?.result === 'string') html = data.result;
		else if (data?.result && typeof data.result === 'object')
			html = (data.result as any).html || '';

		if (!html) {
			const pageHtml = await this.fetchHtml(`/filter?keyword=${encodeURIComponent(q)}`);
			const $f = cheerio.load(pageHtml);
			const items: Anime[] = [];
			$f('div.item').each((_, el) => {
				const item = this.parseListItem($f, el);
				if (item) items.push(item);
			});
			return this.dedupe(items);
		}

		const $ = cheerio.load(html);
		const items: Anime[] = [];
		$('a.item, div.item, a[href*="/watch/"]').each((_, el) => {
			const $el = $(el);
			if ($el.is('a') && /\/watch\//i.test($el.attr('href') || '')) {
				const id = this.cleanId($el.attr('href') || '');
				const title = this.cleanTitle(
					$el.find('.name, .d-title, .info').text() || $el.attr('title') || ''
				);
				const cover = this.absUrl(this.imgSrc($el.find('img, .poster').first()));
				if (id && title) {
					items.push({ id, title, cover, sourceId: this.id, type: 'Anime' });
				}
				return;
			}
			const item = this.parseListItem($, el);
			if (item) items.push(item);
		});

		return this.dedupe(items);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId);
		const numId = this.numericId(slug);
		const html = await this.fetchHtml(`/watch/${slug}`);
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h1.title, h1.d-title, h1').first().text() ||
					$('meta[property="og:title"]').attr('content') ||
					''
			).replace(/\s*[-–|]\s*Aniwave.*$/i, '') ||
			slug.replace(/-\d+$/, '').replace(/-/g, ' ');

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.poster img, .player-bg, .watch-bg').first())
		);

		const description =
			$('.synopsis')
				.first()
				.text()
				.replace(/\s*\[more\]\s*$/i, '')
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		const namesRaw = $('.names').first().text().replace(/\s+/g, ' ').trim();
		const synonyms = namesRaw
			? namesRaw
					.split(',')
					.map((s) => s.trim())
					.filter((s) => s && s.toLowerCase() !== title.toLowerCase())
			: undefined;
		const japaneseTitle = synonyms?.find((s) => /[\u3040-\u30ff\u4e00-\u9faf]/.test(s));

		let type: string | undefined;
		let status: string | undefined;
		let season: string | undefined;
		let released: string | undefined;
		let totalEpisodes: string | undefined;
		let sourceMaterial: string | undefined;
		const studios: string[] = [];
		const producers: string[] = [];
		const genres: string[] = [];

		$('.bmeta > div, .bmeta span').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (!t) return;
			if (/^Type:/i.test(t)) type = t.replace(/^Type:\s*/i, '').trim();
			else if (/^Status:/i.test(t)) status = t.replace(/^Status:\s*/i, '').trim();
			else if (/^Premiered:/i.test(t)) season = t.replace(/^Premiered:\s*/i, '').trim();
			else if (/^Date aired:/i.test(t)) released = t.replace(/^Date aired:\s*/i, '').trim();
			else if (/^Source:/i.test(t)) sourceMaterial = t.replace(/^Source:\s*/i, '').trim();
			else if (/^Episodes:/i.test(t)) {
				const m = t.match(/Episodes:\s*([\d?]+\s*\/\s*[\d?]+|[\d?]+)/i);
				if (m) totalEpisodes = m[1].trim();
			} else if (/^Studios:/i.test(t)) {
				const v = t.replace(/^Studios:\s*/i, '').trim();
				if (v) studios.push(v);
			} else if (/^Producers:/i.test(t)) {
				const v = t.replace(/^Producers:\s*/i, '').trim();
				if (v) producers.push(v);
			}
		});

		$('.bmeta a[href*="/genre/"], .info a[href*="/genre/"]').each((_, el) => {
			const g = $(el).text().replace(/,/g, '').trim();
			if (g && !genres.includes(g)) genres.push(g);
		});

		let score: string | undefined;
		const scoreText = $('.rating, .score, .rated span').first().text().trim();
		if (scoreText && /[\d.]+/.test(scoreText)) {
			score = scoreText.match(/[\d.]+/)?.[0];
		}

		const episodes: AnimeEpisode[] = [];
		if (numId) {
			try {
				const epData = await this.fetchAjaxJson<{ status?: number; result?: string }>(
					`/ajax/episode/list/${numId}`
				);
				const epHtml = epData?.result || '';
				if (epHtml) {
					const $ep = cheerio.load(epHtml);
					$ep('a[data-num], a[href*="/ep-"]').each((_, el) => {
						const num =
							parseFloat($ep(el).attr('data-num') || '') ||
							parseFloat(($ep(el).attr('href') || '').match(/ep-(\d+)/i)?.[1] || '') ||
							0;
						if (!num) return;
						const epTitle =
							$ep(el).text().replace(/\s+/g, ' ').trim() || `Episode ${num}`;
						const aired = $ep(el).attr('data-aired') || '';
						const date = aired ? aired.slice(0, 10) : undefined;
						episodes.push({
							id: `${numId}/ep-${num}`,
							title: epTitle,
							number: num,
							date
						});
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

		if (status && /airing/i.test(status)) status = 'Ongoing';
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
			producers: producers.length ? producers : undefined,
			japaneseTitle,
			synonyms: synonyms?.length ? synonyms : undefined,
			sourceMaterial,
			totalEpisodes,
			season,
			released,
			score,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { animeId, ep } = this.episodeParts(episodeId);
		if (!animeId || !ep) return [];

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u)) return;
			seen.add(u);
			streams.push({
				label,
				url: u,
				type: this.detectStreamType(u),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		let serverHtml = '';
		try {
			const data = await this.fetchAjaxJson<{ status?: number; result?: string }>(
				`/ajax/server/list?servers=${animeId}&eps=${ep}`
			);
			serverHtml = data?.result || '';
		} catch {
			serverHtml = '';
		}

		if (!serverHtml) {
			try {
				const data2 = await this.fetchAjaxJson<{ status?: number; result?: string }>(
					`/ajax/server/list?servers=${encodeURIComponent(animeId)}&eps=${ep}`
				);
				serverHtml = data2?.result || '';
			} catch {
				/* ignore */
			}
		}

		if (!serverHtml) return streams;

		const $ = cheerio.load(serverHtml);
		const servers: { label: string; linkId: string; type: string }[] = [];
		$('li[data-link-id], [data-link-id]').each((_, el) => {
			const linkId = ($(el).attr('data-link-id') || '').trim();
			if (!linkId) return;
			const label = $(el).text().replace(/\s+/g, ' ').trim() || 'Server';
			const type =
				$(el).closest('.type').attr('data-type') ||
				$(el).closest('[data-type]').attr('data-type') ||
				'sub';
			servers.push({ label, linkId, type });
		});

		await Promise.all(
			servers.map(async (sv) => {
				try {
					const src = await this.fetchAjaxJson<{
						status?: number;
						result?: { url?: string; server?: number };
					}>(`/ajax/sources?id=${encodeURIComponent(sv.linkId)}`);

					const embedUrl = (src?.result?.url || '').trim();
					if (!embedUrl) return;

					const tag = sv.type ? sv.type.toUpperCase() : 'SUB';
					const direct = await this.resolveEmbedToStream(embedUrl);
					if (direct) {
						push(`${tag} · ${sv.label}`, direct);
						return;
					}

					const t = this.detectStreamType(embedUrl);
					if (t === 'hls' || t === 'mp4') {
						push(`${tag} · ${sv.label}`, embedUrl);
					}
				} catch {
					/* ignore */
				}
			})
		);

		return streams;
	}
}

export default AniwavesSource;
