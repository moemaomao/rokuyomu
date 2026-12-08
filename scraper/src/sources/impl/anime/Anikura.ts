/**
 * Anikura (anikura.club)
 *
 * Latest  : homepage shelves → /library?ids=…&shelf=recently-released
 * Search  : GET /api/search?q={q}
 * Detail  : /anime/{id}/{slug}  (JSON-LD + embedded fields)
 * Episodes: scrape ep= links from detail / watch page (1..N)
 * Streams : GET /api/watch/streams?id={id}&ep={n}&lang=sub|dub
 *           → kind:hls (proxied m3u8 via anikura-stream-edge / /api/stream/proxy)
 *
 * ID format:
 *   series  : {numericId}              e.g. 8839
 *   episode : {numericId}/ep-{n}       e.g. 8839/ep-1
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

const PER_PAGE = 24;

type SearchResult = {
	key?: string;
	title?: string;
	native?: string;
	alternative?: string;
	poster?: string;
	type?: string;
	year?: number | string;
	score?: string;
	episodes?: string;
	status?: string;
	genres?: string[];
	href?: string;
};

type StreamItem = {
	id?: string;
	label?: string;
	language?: string;
	kind?: string;
	url?: string;
	tracks?: Array<{ label?: string; language?: string; url?: string }>;
};

export class AnikuraSource extends BaseAnimeSource implements IAnimeSource {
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
		return {
			Referer: `${this.baseUrl}/`,
			Origin: this.baseUrl
		};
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

	private parseSeriesId(input: string): { id: string; slug: string } {
		const s = String(input || '').replace(/^\/+/, '').split('?')[0];
		const ep = s.match(/^(\d+)\/ep-\d+/i);
		if (ep) return { id: ep[1], slug: '' };
		const full = s.match(/^(\d+)(?:\/([a-z0-9\-]+))?/i);
		if (full) return { id: full[1], slug: full[2] || '' };
		const path = s.match(/anime\/(\d+)(?:\/([a-z0-9\-]+))?/i);
		if (path) return { id: path[1], slug: path[2] || '' };
		if (/^\d+$/.test(s)) return { id: s, slug: '' };
		return { id: '', slug: s };
	}

	private posterUrl(id: string): string {
		return `${this.baseUrl}/api/anime-poster/${id}?lang=en`;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const html = await this.fetchHtml('/');
		const $ = cheerio.load(html);
		const idLists: string[][] = [];
		const rawIds = html.match(/ids=([0-9%2C,]+)/g) || [];
		for (const raw of rawIds) {
			const decoded = raw
				.replace(/^ids=/, '')
				.replace(/%2C/gi, ',')
				.split(',')
				.map((x) => x.trim())
				.filter((x) => /^\d+$/.test(x));
			if (decoded.length >= 6) idLists.push(decoded);
		}

		const seenList = new Set<string>();
		const orderedIds: string[] = [];
		for (const list of idLists) {
			for (const id of list) {
				if (seenList.has(id)) continue;
				seenList.add(id);
				orderedIds.push(id);
			}
		}

		const slugMap = new Map<string, string>();
		const linkRe = /\/anime\/(\d+)\/([a-z0-9\-]+)/gi;
		let m: RegExpExecArray | null;
		while ((m = linkRe.exec(html))) {
			if (!slugMap.has(m[1])) slugMap.set(m[1], m[2]);
			if (!seenList.has(m[1])) {
				seenList.add(m[1]);
				orderedIds.push(m[1]);
			}
		}

		const titleMap = new Map<string, string>();
		const coverMap = new Map<string, string>();
		if (idLists[0]?.length) {
			try {
				const libHtml = await this.fetchHtml(
					`/library?ids=${idLists[0].join(',')}&shelf=recently-released`
				);
				const $l = cheerio.load(libHtml);
				$l('a[href*="/anime/"]').each((_, el) => {
					const href = $l(el).attr('href') || '';
					const mm = href.match(/\/anime\/(\d+)\/([a-z0-9\-]+)/i);
					if (!mm) return;
					const id = mm[1];
					slugMap.set(id, mm[2]);
					const title =
						$l(el).find('img').attr('alt') ||
						$l(el).attr('title') ||
						$l(el).text();
					if (title) titleMap.set(id, title.replace(/\s+/g, ' ').trim());
					const img =
						$l(el).find('img').attr('src') ||
						$l(el).find('img').attr('data-src') ||
						'';
					if (img) coverMap.set(id, this.absUrl(img));
				});
			} catch {
				/* ignore */
			}
		}

		const start = (p - 1) * PER_PAGE;
		const slice = orderedIds.slice(start, start + PER_PAGE);
		const out: Anime[] = [];

		for (const id of slice) {
			const slug = slugMap.get(id) || '';
			const title =
				titleMap.get(id) ||
				(slug ? slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : id);
			out.push({
				id,
				title,
				cover: coverMap.get(id) || this.posterUrl(id),
				sourceId: this.id
			});
		}

		return out;
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);

		const data = await this.fetchApiJson<{ results?: SearchResult[] }>(
			`/api/search?q=${encodeURIComponent(q)}`
		);
		const results = data.results || [];
		const start = (p - 1) * PER_PAGE;
		const slice = results.slice(start, start + PER_PAGE);

		const out: Anime[] = [];
		for (const r of slice) {
			const href = r.href || '';
			const mm = href.match(/\/anime\/(\d+)/i);
			const id = mm?.[1] || (r.key || '').replace(/^c-/, '');
			if (!id) continue;
			out.push({
				id,
				title: (r.title || r.alternative || id).trim(),
				cover: r.poster ? this.absUrl(r.poster) : this.posterUrl(id),
				sourceId: this.id,
				type: r.type,
				...(r.episodes && /^\d+$/.test(r.episodes)
					? { latestEpisode: parseInt(r.episodes, 10) }
					: {})
			});
		}
		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const { id, slug } = this.parseSeriesId(animeId);
		if (!id) {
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

		let pathSlug = slug;
		let html = '';
		if (pathSlug) {
			html = await this.fetchHtml(`/anime/${id}/${pathSlug}`);
		} else {
			try {
				html = await this.fetchHtml(`/anime/${id}`);
			} catch {
				html = '';
			}
			if (!html || html.length < 500) {
				try {
					html = await this.fetchHtml(`/watch/${id}`);
				} catch {
					html = '';
				}
			}
		}

		const $ = cheerio.load(html || '<html></html>');

		// JSON-LD
		let ld: any = null;
		$('script[type="application/ld+json"]').each((_, el) => {
			try {
				const raw = $(el).html() || '';
				const parsed = JSON.parse(raw);
				const graph = parsed?.['@graph'] || (Array.isArray(parsed) ? parsed : [parsed]);
				for (const node of graph) {
					if (node?.['@type'] === 'TVSeries' || node?.['@type'] === 'Movie') {
						ld = node;
						break;
					}
				}
			} catch {
				/* ignore */
			}
		});

		const title =
			ld?.name ||
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			(html.match(/"title\\?":\\?"([^"\\]+)/) || [])[1] ||
			`Anime ${id}`;

		const synonyms: string[] = Array.isArray(ld?.alternateName)
			? ld.alternateName.map((s: any) => String(s).trim()).filter(Boolean)
			: [];

		const description = (
			ld?.description ||
			$('[class*="synopsis"]').first().text() ||
			''
		)
			.replace(/\s+/g, ' ')
			.trim();

		const cover =
			(Array.isArray(ld?.image) ? ld.image[0] : ld?.image) ||
			this.posterUrl(id);

		const pickStr = (key: string): string | undefined => {
			const m = html.match(new RegExp(`${key}\\\\?":\\\\?"([^"\\\\]+)`));
			return m?.[1]?.replace(/\\u[\dA-Fa-f]{4}/g, (u) =>
				String.fromCharCode(parseInt(u.slice(2), 16))
			);
		};

		const status = pickStr('status') || undefined;
		const studiosRaw = pickStr('studios');
		const studios = studiosRaw
			? studiosRaw.split(/[,/|]/).map((s) => s.trim()).filter(Boolean)
			: ld?.author?.name
				? [ld.author.name]
				: undefined;
		const score = pickStr('score') || ld?.aggregateRating?.ratingValue || undefined;
		const seasonLabel = pickStr('seasonLabel');
		const year = pickStr('year') || (html.match(/"year\\?":(\d{4})/) || [])[1];
		const season =
			seasonLabel && year ? `${seasonLabel} ${year}` : seasonLabel || year || undefined;
		const type =
			pickStr('type') ||
			(ld?.['@type'] === 'Movie' ? 'Movie' : 'TV') ||
			undefined;

		let genres: string[] = [];
		const gMatch = html.match(/"genres\\?":(\[[^\]]*\])/);
		if (gMatch) {
			try {
				const arr = JSON.parse(gMatch[1].replace(/\\"/g, '"'));
				if (Array.isArray(arr)) genres = arr.map(String);
			} catch {
				/* ignore */
			}
		}
		if (!genres.length) {
			$('a[href*="/genre/"]').each((_, a) => {
				const g = $(a).text().replace(/\s+/g, ' ').trim();
				if (g && g.length < 30) genres.push(g);
			});
			genres = [...new Set(genres)];
		}

		const epNums = new Set<number>();
		const epRe = /[?&]ep=(\d+)/g;
		let em: RegExpExecArray | null;
		while ((em = epRe.exec(html))) {
			const n = parseInt(em[1], 10);
			if (n > 0) epNums.add(n);
		}

		const epCountMatch = html.match(/episodeCount\\?":(\d+)/);
		const epCount = epCountMatch ? parseInt(epCountMatch[1], 10) : 0;
		if (epCount > 0 && epCount <= 2000 && epNums.size < epCount) {
			for (let i = 1; i <= epCount; i++) epNums.add(i);
		}

		const episodes: AnimeEpisode[] = [...epNums]
			.sort((a, b) => a - b)
			.map((n) => ({
				id: `${id}/ep-${n}`,
				title: `Episode ${n}`,
				number: n
			}));

		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		const totalEpisodes =
			epCount > 0
				? String(epCount)
				: episodes.length > 0
					? String(episodes.length)
					: undefined;

		return {
			id,
			title: String(title).trim(),
			cover: this.absUrl(String(cover)),
			sourceId: this.id,
			description,
			genres,
			synonyms: synonyms.length ? synonyms : undefined,
			studios,
			status,
			type,
			score: score ? String(score) : undefined,
			season,
			totalEpisodes,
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

		const { id } = this.parseSeriesId(episodeId);
		const epMatch = String(episodeId).match(/ep-(\d+(?:\.\d+)?)/i);
		const ep = epMatch?.[1] || '1';
		if (!id) return out;

		const langs = ['sub', 'dub'] as const;
		for (const lang of langs) {
			try {
				const data = await this.fetchApiJson<{ streams?: StreamItem[] }>(
					`/api/watch/streams?id=${encodeURIComponent(id)}&ep=${encodeURIComponent(ep)}&lang=${lang}`,
					`${this.baseUrl}/watch/${id}?ep=${ep}&lang=${lang}`
				);

				for (const s of data.streams || []) {
					let url = (s.url || '').trim();
					if (!url) continue;
					url = this.absUrl(url);
					const label =
						(s.label || 'Server').trim() +
						(s.language && !/sub|dub/i.test(s.label || '')
							? ` (${s.language.toUpperCase()})`
							: '');
					const key = url + '|' + label;
					if (seen.has(key)) continue;
					seen.add(key);

					const type: AnimeStreamType =
						s.kind === 'hls' ? 'hls' : this.detectStreamType(url);

					out.push({
						label,
						url,
						type,
						headers
					});
				}
			} catch {
				/* ignore lang */
			}
		}

		return out;
	}
}

export default AnikuraSource;
