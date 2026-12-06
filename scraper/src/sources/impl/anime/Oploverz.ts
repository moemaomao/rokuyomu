/**
 * Oploverz (aku.oploverz.diy) — API-backed
 *
 * Site   : https://aku.oploverz.diy
 * API    : https://backapi.oploverz.ac
 *
 * Latest  : GET /api/episodes?page={n}  (latest update; dedupe series → ~24)
 * Search  : GET /api/series?q={query}&page={n}
 * Detail  : GET /api/series/{slug}
 * Episodes: GET /api/series/{slug}/episodes?page={n}  (paginated, 10/page)
 * Streams : GET /api/series/{slug}/episodes/{episodeNumber}
 *           → streamUrl[] (embed) + downloadUrl[] (host links)
 *
 * ID format:
 *   anime   : /series/{slug}
 *   episode : /series/{slug}/episode/{n}
 */

import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

type ApiSeries = {
	id?: number;
	seriesId?: number;
	title?: string;
	japaneseTitle?: string;
	slug?: string;
	description?: string;
	releaseDate?: string;
	status?: string;
	poster?: string;
	duration?: string;
	releaseType?: string;
	score?: number | string;
	genres?: Array<{ id?: number; name?: string; slug?: string }>;
	studio?: { id?: number; name?: string; slug?: string } | null;
	season?: { id?: number; name?: string; slug?: string } | null;
	totalEpisodes?: number | string;
	updatedAt?: string;
	batchDownloadUrl?: string | null;
};

type ApiEpisode = {
	id?: number;
	subbed?: string;
	title?: string | null;
	episodeNumber?: string | number;
	downloadUrl?: Array<{
		format?: string;
		resolutions?: Array<{
			quality?: string;
			download_links?: Array<{ host?: string; url?: string | null }>;
		}>;
	}>;
	streamUrl?: Array<{ source?: string; url?: string }>;
	releasedAt?: string;
	updatedAt?: string;
	series?: ApiSeries;
};

type ApiList<T> = {
	meta?: {
		currentPage?: number;
		lastPage?: number;
		perPage?: number;
		total?: number;
	};
	data?: T[];
};

export class OploverzSource extends BaseAnimeSource implements IAnimeSource {
	id = 'oploverz';
	name = 'Oploverz';
	baseUrl = 'https://aku.oploverz.diy';

	private readonly apiBase = 'https://backapi.oploverz.ac';
	private readonly targetPerPage = 24;
	private readonly apiPageSize = 10;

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
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '').split('?')[0] || '/';
	}

	private seriesIdFromSlug(slug: string): string {
		const s = (slug || '').replace(/^\/+|\/+$/g, '');
		return `/series/${s}`;
	}

	private parseSlugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/series\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/\/episode\/.*$/i, '');
	}

	private parseEpisodeRef(episodeId: string): { slug: string; number: string } {
		const id = this.cleanId(episodeId);
		const m = id.match(/\/series\/([^/]+)\/episode\/([^/]+)/i);
		if (m) return { slug: decodeURIComponent(m[1]), number: m[2] };

		const m2 = id.match(/\/episode\/([^/]+)/i);
		if (m2) return { slug: '', number: m2[1] };

		return { slug: this.parseSlugFromAnimeId(id), number: '1' };
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private normalizeStatus(s?: string): string | undefined {
		if (!s) return undefined;
		if (/ongoing|airing|currently/i.test(s)) return 'Ongoing';
		if (/completed|complete|finish/i.test(s)) return 'Completed';
		return s;
	}

	private async apiGet<T>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.apiBase}${path.startsWith('/') ? '' : '/'}${path}`;
		const res = await fetch(url, {
			headers: {
				...this.headers,
				Accept: 'application/json',
				Referer: this.baseUrl + '/'
			},
			redirect: 'follow'
		});
		if (!res.ok) {
			throw new Error(`Oploverz API ${res.status} ${url}`);
		}
		return (await res.json()) as T;
	}

	private mapSeriesCard(s: ApiSeries, latestEpisode?: string | number): Anime | null {
		const slug = s.slug?.trim();
		if (!slug) return null;
		const title = (s.title || slug).trim();
		if (!title) return null;

		const year = s.releaseDate?.match(/\b(19|20)\d{2}\b/)?.[0];

		return {
			id: this.seriesIdFromSlug(slug),
			title,
			cover: s.poster || '',
			sourceId: this.id,
			type: s.releaseType || undefined,
			status: this.normalizeStatus(s.status),
			latestEpisode: latestEpisode ?? s.totalEpisodes ?? undefined,
			year: year ? parseInt(year, 10) : undefined
		};
	}

	// ── Latest (from episode updates) ────────────────────────────────────────

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const pagesPerUi = Math.ceil(this.targetPerPage / this.apiPageSize);
		const startApiPage = (p - 1) * pagesPerUi + 1;

		const out: Anime[] = [];
		const seen = new Set<string>();

		for (let i = 0; i < pagesPerUi; i++) {
			const apiPage = startApiPage + i;
			try {
				const res = await this.apiGet<ApiList<ApiEpisode>>(`/api/episodes?page=${apiPage}`);
				const rows = res.data || [];
				if (!rows.length) break;

				for (const ep of rows) {
					const series = ep.series;
					if (!series?.slug) continue;
					const id = this.seriesIdFromSlug(series.slug);
					if (seen.has(id)) continue;
					seen.add(id);

					const card = this.mapSeriesCard(series, ep.episodeNumber);
					if (card) out.push(card);
					if (out.length >= this.targetPerPage) break;
				}
			} catch {
				break;
			}
			if (out.length >= this.targetPerPage) break;
		}

		// Fallback: daftar series biasa
		if (out.length < 8) {
			try {
				const res = await this.apiGet<ApiList<ApiSeries>>(`/api/series?page=${p}`);
				for (const s of res.data || []) {
					const card = this.mapSeriesCard(s);
					if (!card || seen.has(card.id)) continue;
					seen.add(card.id);
					out.push(card);
					if (out.length >= this.targetPerPage) break;
				}
			} catch {
				/* ignore */
			}
		}

		return out.slice(0, this.targetPerPage);
	}

	// ── Search ───────────────────────────────────────────────────────────────

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = (query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const res = await this.apiGet<ApiList<ApiSeries>>(
			`/api/series?q=${encodeURIComponent(q)}&page=${p}`
		);

		const out: Anime[] = [];
		const seen = new Set<string>();
		for (const s of res.data || []) {
			const card = this.mapSeriesCard(s);
			if (!card || seen.has(card.id)) continue;
			seen.add(card.id);
			out.push(card);
		}
		return out;
	}

	// ── Episodes (all pages) ─────────────────────────────────────────────────

	private async fetchAllEpisodes(slug: string): Promise<AnimeEpisode[]> {
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();
		let page = 1;
		let lastPage = 1;

		while (page <= lastPage && page <= 50) {
			const res = await this.apiGet<ApiList<ApiEpisode>>(
				`/api/series/${encodeURIComponent(slug)}/episodes?page=${page}`
			);
			lastPage = res.meta?.lastPage || page;
			const rows = res.data || [];
			if (!rows.length) break;

			for (const ep of rows) {
				const numRaw = ep.episodeNumber;
				const num =
					typeof numRaw === 'number' ? numRaw : parseFloat(String(numRaw || '0')) || 0;
				const epId = `/series/${slug}/episode/${numRaw ?? num}`;
				if (seen.has(epId)) continue;
				seen.add(epId);

				const title =
					(ep.title && String(ep.title).trim()) ||
					(num ? `Episode ${num}` : `Episode ${numRaw}`);

				episodes.push({
					id: epId,
					title,
					number: num || episodes.length + 1,
					date: ep.releasedAt || ep.updatedAt || undefined
				});
			}

			page += 1;
		}

		episodes.sort((a, b) => (a.number || 0) - (b.number || 0));
		return episodes;
	}

	// ── Details ──────────────────────────────────────────────────────────────

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.parseSlugFromAnimeId(animeId);
		const res = await this.apiGet<{ data: ApiSeries }>(
			`/api/series/${encodeURIComponent(slug)}`
		);
		const s = res.data;
		if (!s?.slug) {
			throw new Error(`Oploverz series not found: ${slug}`);
		}

		const genres = (s.genres || [])
			.map((g) => g.name?.trim() || '')
			.filter(Boolean);

		const studios = s.studio?.name ? [s.studio.name] : undefined;
		const year = s.releaseDate?.match(/\b(19|20)\d{2}\b/)?.[0];
		const episodes = await this.fetchAllEpisodes(s.slug);

		const totalEpisodes =
			s.totalEpisodes != null
				? String(s.totalEpisodes)
				: episodes.length
					? String(episodes.length)
					: undefined;

		return {
			id: this.seriesIdFromSlug(s.slug),
			title: (s.title || s.slug).trim(),
			cover: s.poster || '',
			sourceId: this.id,
			type: s.releaseType || undefined,
			status: this.normalizeStatus(s.status),
			year: year ? parseInt(year, 10) : undefined,
			description: (s.description || '').replace(/\s+/g, ' ').trim(),
			genres,
			studios,
			japaneseTitle: s.japaneseTitle || undefined,
			duration: s.duration || undefined,
			totalEpisodes,
			season: s.season?.name || undefined,
			released: s.releaseDate || undefined,
			score: s.score != null ? String(s.score) : undefined,
			episodes
		};
	}

	// ── Streams ──────────────────────────────────────────────────────────────

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { slug, number } = this.parseEpisodeRef(episodeId);
		if (!slug) {
			throw new Error(`Oploverz: cannot parse series slug from ${episodeId}`);
		}

		const res = await this.apiGet<{ data: ApiEpisode }>(
			`/api/series/${encodeURIComponent(slug)}/episodes/${encodeURIComponent(number)}`
		);
		const ep = res.data;
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication/i.test(abs)) return;
			seen.add(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type: type || this.detectStreamType(abs),
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		for (const s of ep.streamUrl || []) {
			if (!s?.url) continue;
			push(s.source || 'Stream', s.url, 'embed');
		}

		for (const block of ep.downloadUrl || []) {
			const format = (block.format || 'mp4').toUpperCase();
			for (const resn of block.resolutions || []) {
				const quality = (resn.quality || '').trim() || 'SD';
				for (const link of resn.download_links || []) {
					if (!link?.url) continue;
					const host = (link.host || 'DL').trim();
					push(`DL ${quality} ${host} (${format})`, link.url, 'download');
				}
			}
		}

		return streams;
	}
}
