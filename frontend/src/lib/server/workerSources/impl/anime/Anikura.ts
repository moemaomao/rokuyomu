/**
 * Anikura (anikura.club)
 *
 * Latest  : homepage id shelves + /library?ids=
 * Search  : GET /api/search?q={q}
 * Detail  : /anime/{id}/{slug}  (slug required — bare /anime/{id} → 403)
 * Episodes: ?ep=N links + listedEpisodes / episodeCount
 * Streams : GET /api/watch/streams?id={id}&ep={n}&lang=sub|dub → HLS
 *
 * ID format:
 *   series  : {numericId}/{slug}     e.g. 8839/black-clover-season-2
 *   episode : {numericId}/ep-{n}     e.g. 8839/ep-1
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { fetchWithCf } from '../../../fetchWithCf';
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
};

export class AnikuraSource extends BaseAnimeSource implements IAnimeSource {
	id = 'anikura';
	name = 'Anikura';
	baseUrl = 'https://anikura.club';

	/** slug cache: numericId → slug */
	private slugCache = new Map<string, string>();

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

	private posterUrl(id: string): string {
		return `${this.baseUrl}/api/anime-poster/${id}?lang=en&v=23`;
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

	private parseSeriesId(input: string): { numId: string; slug: string; ep?: string } {
		const s = String(input || '')
			.replace(/^\/+/, '')
			.split('?')[0]
			.replace(/^anime\//i, '');

		const epOnly = s.match(/^(\d+)\/ep-(\d+(?:\.\d+)?)/i);
		if (epOnly) return { numId: epOnly[1], slug: '', ep: epOnly[2] };

		const full = s.match(/^(\d+)\/([a-z0-9\-]+)/i);
		if (full) {
			this.slugCache.set(full[1], full[2]);
			return { numId: full[1], slug: full[2] };
		}

		if (/^\d+$/.test(s)) {
			return { numId: s, slug: this.slugCache.get(s) || '' };
		}

		const path = s.match(/(\d+)(?:\/([a-z0-9\-]+))?/i);
		if (path) {
			if (path[2]) this.slugCache.set(path[1], path[2]);
			return { numId: path[1], slug: path[2] || this.slugCache.get(path[1]) || '' };
		}

		return { numId: '', slug: '' };
	}

	private seriesId(numId: string, slug?: string): string {
		const s = slug || this.slugCache.get(numId) || '';
		return s ? `${numId}/${s}` : numId;
	}

	private rememberSlug(numId: string, slug: string) {
		if (numId && slug) this.slugCache.set(numId, slug);
	}

	private parseLibraryCards(
		html: string
	): Map<string, { slug: string; title: string; cover: string }> {
		const map = new Map<string, { slug: string; title: string; cover: string }>();
		const $ = cheerio.load(html);

		$('a[href*="/anime/"]').each((_, el) => {
			const href = $(el).attr('href') || '';
			const m = href.match(/\/anime\/(\d+)\/([a-z0-9\-]+)/i);
			if (!m) return;
			const numId = m[1];
			const slug = m[2];
			this.rememberSlug(numId, slug);

			const $img = $(el).find('img').first();
			const title = (
				$img.attr('alt') ||
				$(el).attr('title') ||
				$(el).find('[class*="title"]').first().text() ||
				slug.replace(/-/g, ' ')
			)
				.replace(/\s+/g, ' ')
				.trim();

			let cover = ($img.attr('src') || $img.attr('data-src') || '').replace(/&amp;/g, '&');
			if (cover.startsWith('/')) cover = this.absUrl(cover);
			if (!cover) cover = this.posterUrl(numId);

			if (!map.has(numId)) {
				map.set(numId, { slug, title, cover });
			}
		});

		const re = /\/anime\/(\d+)\/([a-z0-9\-]+)/gi;
		let rm: RegExpExecArray | null;
		while ((rm = re.exec(html))) {
			const numId = rm[1];
			const slug = rm[2];
			this.rememberSlug(numId, slug);
			if (!map.has(numId)) {
				map.set(numId, {
					slug,
					title: slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
					cover: this.posterUrl(numId)
				});
			}
		}

		return map;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const home = await this.fetchHtml('/');

		const orderedIds: string[] = [];
		const seen = new Set<string>();
		const rawIds = home.match(/ids=([0-9%2C,]+)/g) || [];
		for (const raw of rawIds) {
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

		const cardMap = this.parseLibraryCards(home);

		if (orderedIds.length) {
			const batch = orderedIds.slice(0, 36).join(',');
			try {
				const libHtml = await this.fetchHtml(
					`/library?ids=${batch}&shelf=recently-released`
				);
				const libMap = this.parseLibraryCards(libHtml);
				for (const [k, v] of libMap) cardMap.set(k, v);
			} catch {
				/* CF may block occasionally */
			}
		}

		for (const id of orderedIds) {
			if (!cardMap.has(id)) {
				cardMap.set(id, {
					slug: this.slugCache.get(id) || '',
					title: id,
					cover: this.posterUrl(id)
				});
			}
		}

		const start = (p - 1) * PER_PAGE;
		const slice = orderedIds.slice(start, start + PER_PAGE);
		const out: Anime[] = [];

		for (const numId of slice) {
			const info = cardMap.get(numId)!;
			out.push({
				id: this.seriesId(numId, info.slug),
				title: info.title || numId,
				cover: info.cover || this.posterUrl(numId),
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
			const mm = href.match(/\/anime\/(\d+)\/([a-z0-9\-]+)/i);
			const numId = mm?.[1] || (r.key || '').replace(/^c-/, '');
			const slug = mm?.[2] || '';
			if (!numId) continue;
			if (slug) this.rememberSlug(numId, slug);

			out.push({
				id: this.seriesId(numId, slug),
				title: (r.title || r.alternative || numId).trim(),
				cover: r.poster ? this.absUrl(r.poster) : this.posterUrl(numId),
				sourceId: this.id,
				type: r.type,
				...(r.episodes && /^\d+$/.test(String(r.episodes))
					? { latestEpisode: parseInt(String(r.episodes), 10) }
					: {})
			});
		}
		return out;
	}

	private async resolveSlug(numId: string, hintSlug?: string): Promise<string> {
		if (hintSlug) {
			this.rememberSlug(numId, hintSlug);
			return hintSlug;
		}
		const cached = this.slugCache.get(numId);
		if (cached) return cached;

		try {
			const data = await this.fetchApiJson<{ results?: SearchResult[] }>(
				`/api/search?q=${encodeURIComponent(numId)}`
			);
			for (const r of data.results || []) {
				const href = r.href || '';
				const mm = href.match(new RegExp(`/anime/${numId}/([a-z0-9\\-]+)`, 'i'));
				if (mm) {
					this.rememberSlug(numId, mm[1]);
					return mm[1];
				}
			}
		} catch {
			/* ignore */
		}

		return '';
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const parsed = this.parseSeriesId(animeId);
		const numId = parsed.numId;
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

		const slug = await this.resolveSlug(numId, parsed.slug);
		if (!slug) {
			return {
				id: numId,
				title: numId,
				cover: this.posterUrl(numId),
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: []
			};
		}

		const html = await this.fetchHtml(`/anime/${numId}/${slug}`);
		const $ = cheerio.load(html);

		let ld: any = null;
		$('script[type="application/ld+json"]').each((_, el) => {
			try {
				const raw = $(el).html() || '';
				const parsedLd = JSON.parse(raw);
				const graph =
					parsedLd?.['@graph'] || (Array.isArray(parsedLd) ? parsedLd : [parsedLd]);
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
			slug.replace(/-/g, ' ');

		const synonyms: string[] = Array.isArray(ld?.alternateName)
			? ld.alternateName.map((s: any) => String(s).trim()).filter(Boolean)
			: [];

		const description = (ld?.description || $('[class*="synopsis"]').first().text() || '')
			.replace(/\s+/g, ' ')
			.trim();

		let cover =
			(Array.isArray(ld?.image)
				? ld.image.find((x: string) => /^https?:\/\//.test(x))
				: null) ||
			(typeof ld?.image === 'string' && ld.image.startsWith('http') ? ld.image : null) ||
			this.posterUrl(numId);
		cover = this.absUrl(String(cover));

		const pickStr = (key: string): string | undefined => {
			const m = html.match(new RegExp(`${key}\\\\?":\\\\?"([^"\\\\]+)`));
			return m?.[1];
		};

		const status = pickStr('status') || undefined;
		const studiosRaw = pickStr('studios');
		const studios = studiosRaw
			? studiosRaw
					.split(/[,/|]/)
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;
		const score = pickStr('score') || ld?.aggregateRating?.ratingValue || undefined;
		const seasonLabel = pickStr('seasonLabel');
		const year = pickStr('year') || (html.match(/"year\\?":(\d{4})/) || [])[1];
		const season =
			seasonLabel && year ? `${seasonLabel} ${year}` : seasonLabel || year || undefined;
		const type = ld?.['@type'] === 'Movie' ? 'Movie' : pickStr('type') || 'TV';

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

		const epNums = new Set<number>();
		const epRe = /[?&]ep=(\d+)/g;
		let em: RegExpExecArray | null;
		while ((em = epRe.exec(html))) {
			const n = parseInt(em[1], 10);
			if (n > 0 && n < 5000) epNums.add(n);
		}

		const listed =
			parseInt((html.match(/listedEpisodes\\?":(\d+)/) || [])[1] || '0', 10) ||
			parseInt((html.match(/episodeCount\\?":(\d+)/) || [])[1] || '0', 10) ||
			0;

		if (listed > 0 && listed <= 2000) {
			const maxFound = epNums.size ? Math.max(...epNums) : 0;
			if (epNums.size < listed && listed <= 100) {
				for (let i = 1; i <= listed; i++) epNums.add(i);
			} else if (maxFound > 0 && maxFound < listed && listed - maxFound < 50) {
				for (let i = 1; i <= listed; i++) epNums.add(i);
			} else if (!epNums.size && listed <= 100) {
				for (let i = 1; i <= listed; i++) epNums.add(i);
			}
		}

		const episodes: AnimeEpisode[] = [...epNums]
			.sort((a, b) => a - b)
			.map((n) => ({
				id: `${numId}/ep-${n}`,
				title: `Episode ${n}`,
				number: n
			}));

		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;
		const totalEpisodes =
			listed > 0 ? String(listed) : episodes.length ? String(episodes.length) : undefined;

		return {
			id: this.seriesId(numId, slug),
			title: String(title).trim(),
			cover,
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

		const { numId, ep: epFromId } = this.parseSeriesId(episodeId);
		const epMatch = String(episodeId).match(/ep-(\d+(?:\.\d+)?)/i);
		const ep = epFromId || epMatch?.[1] || '1';
		if (!numId) return out;

		for (const lang of ['sub', 'dub'] as const) {
			try {
				const data = await this.fetchApiJson<{ streams?: StreamItem[] }>(
					`/api/watch/streams?id=${encodeURIComponent(numId)}&ep=${encodeURIComponent(ep)}&lang=${lang}`,
					`${this.baseUrl}/watch/${numId}?ep=${ep}&lang=${lang}`
				);

				for (const s of data.streams || []) {
					let url = (s.url || '').trim();
					if (!url) continue;
					url = this.absUrl(url);
					const label = (s.label || `Server (${lang.toUpperCase()})`).trim();
					const key = url + '|' + label;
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
