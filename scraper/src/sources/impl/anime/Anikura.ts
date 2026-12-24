/**
 * Anikura (anikura.club)
 *
 * Latest  : homepage shelves → /library?ids=
 * Search  : GET /api/search?q={q}
 * Detail  : /anime/{id}/{slug}
 * Episodes: ep= links + listedEpisodes / is_sub on detail HTML
 * Streams : GET /api/watch/streams?id={id}&ep={n}&lang=sub|dub → HLS
 *
 * ID format:
 *   series  : {numericId}__{slug}   e.g. 8839__black-clover-season-2
 *             (__ not / — Rokuyomu strips path segments)
 *   episode : {numericId}/ep-{n}    e.g. 8839/ep-1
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

const PER_PAGE = 24;

type SearchResult = {
	key?: string;
	title?: string;
	native?: string;
	alternative?: string;
	poster?: string;
	type?: string;
	episodes?: string;
	href?: string;
};

type StreamItem = {
	label?: string;
	language?: string;
	kind?: string;
	url?: string;
};

type CardInfo = {
	numId: string;
	slug: string;
	title: string;
	cover: string;
};

export class AnikuraSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'anikura';
	name = 'Anikura';
	baseUrl = 'https://anikura.club';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('/stream/')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private streamHeaders(): Record<string, string> {
		return { Referer: `${this.baseUrl}/`, Origin: this.baseUrl };
	}

	private posterUrl(id: string): string {
		return `${this.baseUrl}/api/anime-poster/${encodeURIComponent(id)}?lang=en&v=23`;
	}

	private async fetchApiJson<T = any>(path: string, referer?: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const raw = await fetchWithCf(url, {
			headers: {
				...this.headers,
				Accept: 'application/json, text/plain, */*',
				Referer: referer || `${this.baseUrl}/`,
				Origin: this.baseUrl
			}
		});
		try {
			return JSON.parse(raw) as T;
		} catch {
			return {} as T;
		}
	}

	private encodeId(numId: string, slug?: string): string {
		return slug ? `${numId}__${slug}` : numId;
	}

	private parseIds(input: string): { numId: string; slug: string; ep?: string } {
		let s = String(input || '').trim();
		try {
			s = decodeURIComponent(s);
		} catch {
			/* keep */
		}
		s = s.replace(/^\/+/, '').split('?')[0];

		const epM = s.match(/^(\d+)\/ep-(\d+(?:\.\d+)?)/i);
		if (epM) return { numId: epM[1], slug: '', ep: epM[2] };

		const enc = s.match(/^(\d+)__(.+)$/);
		if (enc) return { numId: enc[1], slug: enc[2].replace(/\/+$/, '') };

		const slash = s.match(/^(\d+)\/([a-z0-9\-]+)$/i);
		if (slash) return { numId: slash[1], slug: slash[2] };

		if (/^\d+$/.test(s)) return { numId: s, slug: '' };
		return { numId: '', slug: '' };
	}

	private parseCards(html: string): Map<string, CardInfo> {
		const map = new Map<string, CardInfo>();
		try {
			const $ = cheerio.load(html);
			$('a[href*="/anime/"]').each((_, el) => {
				const href = ($(el).attr('href') || '').replace(/&amp;/g, '&');
				const m = href.match(/\/anime\/(\d+)\/([a-z0-9\-]+)/i);
				if (!m) return;
				const numId = m[1];
				const slug = m[2];
				const $img = $(el).find('img').first();
				let title = (
					$img.attr('alt') ||
					$(el).attr('title') ||
					''
				)
					.replace(/\s+/g, ' ')
					.trim();
				if (!title) {
					title = slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
				}
				let cover = ($img.attr('src') || $img.attr('data-src') || '').replace(/&amp;/g, '&');
				if (cover.startsWith('/')) cover = this.absUrl(cover);
				if (!cover) cover = this.posterUrl(numId);
				if (!map.has(numId)) {
					map.set(numId, { numId, slug, title, cover });
				}
			});
		} catch {
			/* ignore cheerio errors */
		}

		const re = /\/anime\/(\d+)\/([a-z0-9\-]+)/gi;
		let rm: RegExpExecArray | null;
		while ((rm = re.exec(html))) {
			if (map.has(rm[1])) continue;
			map.set(rm[1], {
				numId: rm[1],
				slug: rm[2],
				title: rm[2].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
				cover: this.posterUrl(rm[1])
			});
		}
		return map;
	}

	private async resolveCards(ids: string[]): Promise<Map<string, CardInfo>> {
		const map = new Map<string, CardInfo>();
		const unique = [...new Set(ids.filter((x) => /^\d+$/.test(x)))];
		for (let i = 0; i < unique.length; i += 24) {
			const chunk = unique.slice(i, i + 24);
			try {
				const html = await this.fetchHtml(
					`/library?ids=${chunk.join(',')}&shelf=recently-released`
				);
				for (const [k, v] of this.parseCards(html)) map.set(k, v);
			} catch {
				/* ignore */
			}
		}
		return map;
	}

	/** Safe episode extraction — no heavy matchAll on full page */
	private extractEpisodes(html: string, numId: string): AnimeEpisode[] {
		const byNum = new Map<number, string>();

		// 1) ?ep=N links
		const epLinkRe = /[?&]ep=(\d+)/g;
		let m: RegExpExecArray | null;
		while ((m = epLinkRe.exec(html))) {
			const n = parseInt(m[1], 10);
			if (n > 0 && n < 5000) byNum.set(n, `Episode ${n}`);
		}

		// 2) "number":N,"title":"..." (escaped and plain)
		const titleRe =
			/"number\\?":\s*(\d+)\s*,\s*\\?"title\\?":\s*\\?"([^"\\]*)\\?"/g;
		while ((m = titleRe.exec(html))) {
			const n = parseInt(m[1], 10);
			const t = m[2] || `Episode ${n}`;
			if (n > 0 && n < 5000) {
				const prev = byNum.get(n);
				if (!prev || (prev.startsWith('Episode') && !t.startsWith('Episode'))) {
					byNum.set(n, t);
				}
			}
		}

		// 3) fill from is_sub / listedEpisodes
		const isSub = parseInt((html.match(/is_sub":(\d+)/) || html.match(/is_sub\\":(\d+)/) || [])[1] || '0', 10);
		const listed = parseInt(
			(html.match(/listedEpisodes":(\d+)/) ||
				html.match(/listedEpisodes\\":(\d+)/) ||
				html.match(/episodeCount":(\d+)/) ||
				html.match(/episodeCount\\":(\d+)/) ||
				[])[1] || '0',
			10
		);
		const fillTo = isSub > 0 ? isSub : listed > 0 && listed <= 100 ? listed : 0;
		for (let i = 1; i <= fillTo; i++) {
			if (!byNum.has(i)) byNum.set(i, `Episode ${i}`);
		}

		if (!byNum.size) byNum.set(1, 'Episode 1');

		return [...byNum.entries()]
			.sort((a, b) => a[0] - b[0])
			.map(([n, title]) => ({
				id: `${numId}/ep-${n}`,
				title: title.startsWith('Episode') ? title : `Episode ${n} — ${title}`,
				number: n
			}));
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		let home = '';
		try {
			home = await this.fetchHtml('/');
		} catch {
			return [];
		}

		const orderedIds: string[] = [];
		const seen = new Set<string>();
		for (const raw of home.match(/ids=([0-9%2C,]+)/g) || []) {
			const decoded = raw
				.replace(/^ids=/, '')
				.replace(/%2C/gi, ',')
				.split(',')
				.map((x) => x.trim())
				.filter((x) => /^\d+$/.test(x));
			for (const id of decoded) {
				if (seen.has(id)) continue;
				seen.add(id);
				orderedIds.push(id);
			}
		}
		for (const mm of home.matchAll(/\/anime\/(\d+)\//g)) {
			if (!seen.has(mm[1])) {
				seen.add(mm[1]);
				orderedIds.push(mm[1]);
			}
		}

		const start = (p - 1) * PER_PAGE;
		const slice = orderedIds.slice(start, start + PER_PAGE);
		const cards = await this.resolveCards(slice);
		for (const [k, v] of this.parseCards(home)) {
			if (!cards.has(k)) cards.set(k, v);
		}

		return slice.map((numId) => {
			const info = cards.get(numId);
			return {
				id: this.encodeId(numId, info?.slug),
				title: info?.title || numId,
				cover: info?.cover || this.posterUrl(numId),
				sourceId: this.id
			};
		});
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);

		let results: SearchResult[] = [];
		try {
			const data = await this.fetchApiJson<{ results?: SearchResult[] }>(
				`/api/search?q=${encodeURIComponent(q)}`
			);
			results = data.results || [];
		} catch {
			return [];
		}

		const start = (p - 1) * PER_PAGE;
		const slice = results.slice(start, start + PER_PAGE);
		const out: Anime[] = [];

		for (const r of slice) {
			const href = r.href || '';
			const mm = href.match(/\/anime\/(\d+)\/([a-z0-9\-]+)/i);
			const numId = mm?.[1] || (r.key || '').replace(/^c-/, '');
			const slug = mm?.[2] || '';
			if (!numId) continue;
			out.push({
				id: this.encodeId(numId, slug),
				title: (r.title || r.alternative || numId).trim(),
				cover: r.poster ? this.absUrl(r.poster) : this.posterUrl(numId),
				sourceId: this.id,
				type: r.type
			});
		}
		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		try {
			return await this.getAnimeDetailsInner(animeId);
		} catch (e) {
			const { numId, slug } = this.parseIds(animeId);
			return {
				id: numId || String(animeId),
				title: slug ? slug.replace(/-/g, ' ') : String(animeId),
				cover: numId ? this.posterUrl(numId) : '',
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: numId
					? [{ id: `${numId}/ep-1`, title: 'Episode 1', number: 1 }]
					: []
			};
		}
	}

	private async getAnimeDetailsInner(animeId: string): Promise<AnimeDetails> {
		let { numId, slug } = this.parseIds(animeId);
		if (!numId) {
			return {
				id: String(animeId),
				title: String(animeId),
				cover: '',
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: []
			};
		}

		let titleHint = '';
		let coverHint = this.posterUrl(numId);

		if (!slug) {
			try {
				const cards = await this.resolveCards([numId]);
				const info = cards.get(numId);
				if (info?.slug) {
					slug = info.slug;
					titleHint = info.title;
					coverHint = info.cover;
				}
			} catch {
				/* ignore */
			}
		}

		if (!slug) {
			return {
				id: this.encodeId(numId),
				title: titleHint || numId,
				cover: coverHint,
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: [{ id: `${numId}/ep-1`, title: 'Episode 1', number: 1 }]
			};
		}

		const html = await this.fetchHtml(`/anime/${numId}/${slug}`);
		const $ = cheerio.load(html);

		let ld: any = null;
		try {
			$('script[type="application/ld+json"]').each((_, el) => {
				try {
					const raw = $(el).html() || '';
					const parsedLd = JSON.parse(raw);
					const graph =
						parsedLd?.['@graph'] ||
						(Array.isArray(parsedLd) ? parsedLd : [parsedLd]);
					for (const node of graph) {
						if (node?.['@type'] === 'TVSeries' || node?.['@type'] === 'Movie') {
							ld = node;
							return false;
						}
					}
				} catch {
					/* ignore */
				}
			});
		} catch {
			/* ignore */
		}

		const title =
			(ld?.name as string) ||
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			titleHint ||
			slug.replace(/-/g, ' ');

		const synonyms: string[] = Array.isArray(ld?.alternateName)
			? ld.alternateName.map((s: any) => String(s).trim()).filter(Boolean)
			: [];

		const description = String(
			ld?.description || $('[class*="synopsis"]').first().text() || ''
		)
			.replace(/\s+/g, ' ')
			.trim();

		let cover = '';
		if (Array.isArray(ld?.image)) {
			cover =
				ld.image.find(
					(x: string) => typeof x === 'string' && /^https?:\/\//.test(x) && !/anikura\.club/i.test(x)
				) ||
				ld.image.find((x: string) => typeof x === 'string' && /^https?:\/\//.test(x)) ||
				'';
		} else if (typeof ld?.image === 'string' && ld.image.startsWith('http')) {
			cover = ld.image;
		}
		if (!cover) cover = coverHint;
		cover = this.absUrl(cover);

		const pickStr = (key: string): string | undefined => {
			const re = new RegExp(`${key}\\\\?":\\\\?"([^"\\\\]+)`);
			const mm = html.match(re);
			return mm?.[1];
		};

		const status = pickStr('status');
		const studiosRaw = pickStr('studios');
		const studios = studiosRaw
			? studiosRaw
					.split(/[,/|]/)
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;
		const score = pickStr('score') || ld?.aggregateRating?.ratingValue;
		const seasonLabel = pickStr('seasonLabel');
		const year = pickStr('year') || (html.match(/"year\\?":(\d{4})/) || [])[1];
		const season =
			seasonLabel && year ? `${seasonLabel} ${year}` : seasonLabel || year || undefined;
		const type = ld?.['@type'] === 'Movie' ? 'Movie' : pickStr('type') || 'TV';

		let genres: string[] = [];
		const gMatch = html.match(/"genres\\?":(\[[^\]]{0,500}\])/);
		if (gMatch) {
			try {
				const arr = JSON.parse(gMatch[1].replace(/\\"/g, '"'));
				if (Array.isArray(arr)) genres = arr.map(String);
			} catch {
				/* ignore */
			}
		}

		const episodes = this.extractEpisodes(html, numId);
		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;
		const listed = parseInt(
			(html.match(/listedEpisodes\\?":(\d+)/) || [])[1] || String(episodes.length),
			10
		);

		return {
			id: this.encodeId(numId, slug),
			title: String(title).trim(),
			cover,
			sourceId: this.id,
			description,
			genres,
			synonyms: synonyms.length ? synonyms : undefined,
			studios,
			status,
			type,
			score: score != null ? String(score) : undefined,
			season,
			totalEpisodes: listed > 0 ? String(listed) : undefined,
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

		const { numId, ep: epParsed } = this.parseIds(episodeId);
		const ep =
			epParsed || (String(episodeId).match(/ep-(\d+(?:\.\d+)?)/i) || [])[1] || '1';
		if (!numId) return out;

		for (const lang of ['sub', 'dub'] as const) {
			try {
				const data = await this.fetchApiJson<{ streams?: StreamItem[] }>(
					`/api/watch/streams?id=${encodeURIComponent(numId)}&ep=${encodeURIComponent(ep)}&lang=${lang}`,
					`${this.baseUrl}/`
				);
				for (const s of data.streams || []) {
					let url = (s.url || '').trim();
					if (!url) continue;
					url = this.absUrl(url);
					const label = (s.label || `Server (${lang.toUpperCase()})`).trim();
					const key = `${url}|${label}`;
					if (seen.has(key)) continue;
					seen.add(key);
					out.push({
						label,
						url,
						type: s.kind === 'hls' ? 'hls' : this.detectStreamType(url),
						headers
					});
				}
			} catch {
				/* ignore */
			}
		}
		return out;
	}
}

export default AnikuraSource;
