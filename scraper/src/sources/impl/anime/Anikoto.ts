/**
 * Anikoto (anikoto.cz)
 *
 * Latest  : /home  (& /home?page={n})  — .item cards (~24+)
 * Search  : /ajax/anime/search?keyword={q}  |  /filter?keyword={q}&page={n}
 * Detail  : /watch/{slug}
 * Episodes: GET /ajax/episode/list/{animeId}
 * Servers : GET /ajax/server/list?servers={data-ids}
 * Streams : GET /ajax/server?get={data-link-id}  → result.url (megaplay embed)
 *
 * ID format:
 *   series  : {slug}              e.g. one-piece-odmau
 *   episode : {animeId}/ep-{n}    e.g. 1642/ep-1
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
 */

import * as cheerio from 'cheerio';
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

export class AnikotoSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'anikoto';
	name = 'Anikoto';
	baseUrl = 'https://anikoto.cz';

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

	/** Numeric anime id from series slug or episode id */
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

	private streamHeaders(): Record<string, string> {
		return {
			Referer: `${this.baseUrl}/`,
			Origin: this.baseUrl
		};
	}

	/**
	 * Anikoto ajax endpoints require X-Requested-With: XMLHttpRequest
	 * (without it → status 500 "bad request").
	 */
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

	// ── List cards ───────────────────────────────────────────────────────────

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
				$el.find('.name.d-title, a.name, .d-title, .name').first().text() ||
					$a.attr('title') ||
					$el.find('img').attr('alt') ||
					''
			) || id.replace(/-[a-z0-9]{4,}$/i, '').replace(/-/g, ' ');

		const cover = this.absUrl(this.imgSrc($el.find('.poster img, img, .poster').first()));

		let latestEpisode: number | undefined;
		const subEp = $el.find('.ep-status.sub span, .ep-status.sub').first().text().trim();
		const subNum = parseFloat(subEp);
		if (Number.isFinite(subNum) && subNum > 0) latestEpisode = subNum;
		else {
			$el.find('.ep-status span').each((_, s) => {
				const n = parseFloat($(s).text().trim());
				if (Number.isFinite(n) && n > 0 && !latestEpisode) latestEpisode = n;
			});
		}

		const type =
			$el.find('.meta .right, .m-item, .right').last().text().replace(/\s+/g, ' ').trim() ||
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

	private collectItems($: cheerio.CheerioAPI, limit = PER_PAGE_TARGET): Anime[] {
		const items: Anime[] = [];
		const roots = [
			$('#recent-update .body, .body .items, .ani.items, .items').first(),
			$('.ani.items'),
			$('body')
		];

		for (const root of roots) {
			if (!root.length) continue;
			root.find('div.item').each((_, el) => {
				const item = this.parseListItem($, el);
				if (item) items.push(item);
			});
			if (items.length >= 8) break;
		}

		if (!items.length) {
			$('div.item').each((_, el) => {
				const item = this.parseListItem($, el);
				if (item) items.push(item);
			});
		}

		return this.dedupe(items).slice(0, limit);
	}

	// ── Latest ───────────────────────────────────────────────────────────────

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/home' : `/home?page=${p}`;
		const html = await this.fetchHtml(path);
		return this.collectItems(cheerio.load(html), PER_PAGE_TARGET);
	}

	// ── Search ───────────────────────────────────────────────────────────────

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);

		// Prefer ajax search on page 1
		if (p <= 1) {
			const data = await this.fetchAjaxJson<{
				status?: number;
				result?: { html?: string } | string;
			}>(`/ajax/anime/search?keyword=${encodeURIComponent(q)}`);

			let html = '';
			if (typeof data?.result === 'string') html = data.result;
			else if (data?.result && typeof data.result === 'object')
				html = (data.result as any).html || '';

			if (html) {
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
				if (items.length) return this.dedupe(items);
			}
		}

		const params = new URLSearchParams({ keyword: q });
		if (p > 1) params.set('page', String(p));
		const pageHtml = await this.fetchHtml(`/filter?${params.toString()}`);
		return this.collectItems(cheerio.load(pageHtml), PER_PAGE_TARGET);
	}

	// ── Detail ───────────────────────────────────────────────────────────────

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId).replace(/\/ep-\d+(?:\.\d+)?$/i, '');
		const html = await this.fetchHtml(`/watch/${slug}`);
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h1.title, h1.d-title, h1').first().text() ||
					$('meta[property="og:title"]').attr('content') ||
					''
			).replace(/\s*[-–|]\s*Anikoto.*$/i, '') ||
			slug.replace(/-[a-z0-9]{4,}$/i, '').replace(/-/g, ' ');

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.poster img, .player-bg, .watch-bg, #player').first())
		);

		const description =
			$('.synopsis .content, .synopsis, .shorting .content')
				.first()
				.text()
				.replace(/\s*\[more\]\s*$/i, '')
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		// Meta + genres only from .bmeta (sidebar menu lists every genre)
		const meta: Record<string, string> = {};
		const genres: string[] = [];
		const seenG = new Set<string>();

		$('.bmeta .meta > div, .binfo .meta > div').each((_, el) => {
			const $el = $(el);
			const text = $el.text().replace(/\s+/g, ' ').trim();
			const m = text.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
			if (!m) return;
			const key = m[1].toLowerCase().trim();
			const val = m[2].replace(/\s+/g, ' ').trim();
			if (!val) return;
			meta[key] = val;

			if (key === 'genres' || key === 'genre') {
				$el.find('a[href*="/genre/"]').each((_, a) => {
					const g = $(a).text().replace(/\s+/g, ' ').trim();
					if (!g || g.length > 28) return;
					const gk = g.toLowerCase();
					if (seenG.has(gk)) return;
					seenG.add(gk);
					genres.push(g);
				});
				// fallback split if no anchors
				if (!genres.length) {
					for (const part of val.split(/[,/|]/)) {
						const g = part.trim();
						if (!g || g.length > 28) continue;
						const gk = g.toLowerCase();
						if (seenG.has(gk)) continue;
						seenG.add(gk);
						genres.push(g);
					}
				}
			}
		});

		const type = meta['type'] || undefined;
		const status = meta['status']
			? meta['status'].replace(/\s+/g, ' ').trim().slice(0, 40)
			: undefined;
		const score = meta['mal'] || meta['score'] || undefined;
		const released = meta['aired'] || meta['premiered'] || undefined;
		const duration = meta['duration'] || undefined;
		const totalEpisodes = meta['episodes'] || undefined;
		const season = meta['premiered'] || undefined;

		const studios =
			meta['studios']
				?.split(',')
				.map((s) => s.trim())
				.filter(Boolean) || undefined;
		const producers =
			meta['producers']
				?.split(',')
				.map((s) => s.trim())
				.filter(Boolean) || undefined;

		// Alternate titles
		const namesRaw = $('.names, .alias, .aka').first().text().replace(/\s+/g, ' ').trim();
		const synonyms = namesRaw
			? namesRaw
					.split(',')
					.map((s) => s.trim())
					.filter((s) => s && s.toLowerCase() !== title.toLowerCase())
			: undefined;

		// Anime numeric id (prefer rating / main widget — avoid unrelated data-tip ids)
		let numId =
			$('#w-rating').attr('data-id') ||
			$('[data-id][data-score]').attr('data-id') ||
			$('#w-episodes').attr('data-id') ||
			'';
		if (!numId) {
			const m = html.match(/ajax\/episode\/list\/(\d+)/);
			if (m) numId = m[1];
		}
		if (!numId) {
			// last resort: first pure numeric data-id on page
			$('[data-id]').each((_, el) => {
				const v = ($(el).attr('data-id') || '').trim();
				if (/^\d{2,}$/.test(v) && !numId) numId = v;
			});
		}

		// Episodes via ajax (requires X-Requested-With — see fetchAjaxJson)
		const episodes: AnimeEpisode[] = [];
		if (numId) {
			try {
				const epData = await this.fetchAjaxJson<{ status?: number; result?: string }>(
					`/ajax/episode/list/${numId}`
				);
				const epHtml =
					epData?.status === 200 && typeof epData?.result === 'string' ? epData.result : '';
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
			synonyms,
			studios,
			producers,
			status,
			type,
			score,
			released,
			duration,
			totalEpisodes,
			season,
			latestEpisode,
			episodes,
			// keep numeric id accessible for streams
			...(numId ? { numericId: numId } : {})
		} as AnimeDetails;
	}

	// ── Streams ──────────────────────────────────────────────────────────────

	/**
	 * episodeId formats:
	 *   - 1642/ep-1
	 *   - one-piece-odmau/ep-1  (resolve numeric via detail)
	 *   - one-piece-odmau       (defaults to ep 1 if no list)
	 */
	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();
		const headers = this.streamHeaders();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			let u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u)) return;
			seen.add(u);
			out.push({
				label: label || 'Server',
				url: u,
				type: type || this.detectStreamType(u),
				headers
			});
		};

		let { animeId, ep } = this.episodeParts(episodeId);
		const slug = this.cleanId(episodeId).replace(/\/ep-\d+(?:\.\d+)?$/i, '');

		// Resolve numeric anime id if missing
		if (!animeId) {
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

		if (!animeId) return out;

		// Episode list → find data-ids for this ep
		let dataIds = '';
		try {
			const epData = await this.fetchAjaxJson<{ status?: number; result?: string }>(
				`/ajax/episode/list/${animeId}`
			);
			const epHtml = typeof epData?.result === 'string' ? epData.result : '';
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

		// Server list
		let serverHtml = '';
		try {
			const srv = await this.fetchAjaxJson<{ status?: number; result?: string }>(
				`/ajax/server/list?servers=${encodeURIComponent(dataIds)}`
			);
			serverHtml = typeof srv?.result === 'string' ? srv.result : '';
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

		// Fallback: any li with data-link-id
		if (!servers.length) {
			$s('li[data-link-id]').each((_, li) => {
				const $li = $s(li);
				const linkId = ($li.attr('data-link-id') || '').trim();
				const name = $li.text().replace(/\s+/g, ' ').trim() || 'Server';
				if (linkId) servers.push({ label: name, linkId, type: '' });
			});
		}

		// Resolve each server (cap to avoid rate limits)
		const batch = servers.slice(0, 12);
		const resolved = await Promise.all(
			batch.map(async (srv) => {
				try {
					const data = await this.fetchAjaxJson<{
						status?: number;
						result?: { url?: string } | string;
					}>(`/ajax/server?get=${encodeURIComponent(srv.linkId)}`);

					let url = '';
					if (typeof data?.result === 'object' && data.result?.url) {
						url = data.result.url;
					} else if (typeof data?.result === 'string' && /^https?:\/\//i.test(data.result)) {
						url = data.result;
					}
					return { label: srv.label, url };
				} catch {
					return { label: srv.label, url: '' };
				}
			})
		);

		for (const r of resolved) {
			if (r.url) push(r.label, r.url);
		}

		return out;
	}
}

export default AnikotoSource;
