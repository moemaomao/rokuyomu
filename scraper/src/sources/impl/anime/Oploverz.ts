/**
 * Oploverz (aku.oploverz.diy) — API + site SSR for streams
 *
 * Site   : https://aku.oploverz.diy
 * API    : https://backapi.oploverz.ac
 *
 * Latest  : GET /api/episodes?page={n}  (dedupe series → ~24)
 * Search  : GET /api/series?q={query}&page={n}
 * Detail  : GET /api/series/{slug}
 * Episodes: GET /api/series/{slug}/episodes?page={n}
 * Streams : Site SSR  GET /series/{slug}/episode/{n}/__data.json
 *           (public API strips streamUrl/downloadUrl — must use site payload)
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
	meta = { flag: 'id', lang: 'ID', isR18: false };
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

	private absPoster(url?: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		if (url.startsWith('/')) return `${this.apiBase}${url}`;
		return `${this.apiBase}/uploads/${url.replace(/^uploads\//, '')}`;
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
		if (/vikingfile|pixeldrain|mediafire|gofile|mega\.nz|zippyshare|krakenfiles/i.test(u)) {
			return 'download';
		}
		return 'embed';
	}

	private normalizeStatus(s?: string): string | undefined {
		if (!s) return undefined;
		if (/ongoing|airing|currently/i.test(s)) return 'Ongoing';
		if (/completed|complete|finish/i.test(s)) return 'Completed';
		return s;
	}

	private async apiGet<T>(path: string): Promise<T> {
		const url = path.startsWith('http')
			? path
			: `${this.apiBase}${path.startsWith('/') ? '' : '/'}${path}`;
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
			cover: this.absPoster(s.poster),
			sourceId: this.id,
			type: s.releaseType || undefined,
			status: this.normalizeStatus(s.status),
			latestEpisode: latestEpisode ?? s.totalEpisodes ?? undefined,
			year: year ? parseInt(year, 10) : undefined
		};
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const pagesPerUi = Math.ceil(this.targetPerPage / this.apiPageSize);
		const startApiPage = (p - 1) * pagesPerUi + 1;

		const out: Anime[] = [];
		const seen = new Set<string>();

		for (let i = 0; i < pagesPerUi; i++) {
			const apiPage = startApiPage + i;
			try {
				const res = await this.apiGet<ApiList<ApiEpisode>>(
					`/api/episodes?page=${apiPage}`
				);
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
			cover: this.absPoster(s.poster),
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

	private parseSiteEpisodePayload(raw: string): {
		streams: Array<{ source: string; url: string }>;
		downloads: Array<{ host: string; quality: string; format: string; url: string }>;
	} {
		const streams: Array<{ source: string; url: string }> = [];
		const downloads: Array<{ host: string; quality: string; format: string; url: string }> = [];

		try {
			const root = JSON.parse(raw) as {
				nodes?: Array<{ type?: string; data?: unknown }>;
			};
			const flat: unknown[] = [];
			for (const node of root.nodes || []) {
				if (Array.isArray(node.data)) flat.push(...node.data);
				else if (node.data != null) flat.push(node.data);
			}

			const resolve = (v: unknown, depth = 0): unknown => {
				if (depth > 12) return v;
				if (typeof v === 'number' && v >= 0 && v < flat.length) {
					return resolve(flat[v], depth + 1);
				}
				if (Array.isArray(v)) return v.map((x) => resolve(x, depth + 1));
				if (v && typeof v === 'object') {
					const out: Record<string, unknown> = {};
					for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
						out[k] = resolve(val, depth + 1);
					}
					return out;
				}
				return v;
			};

			for (const item of flat) {
				if (!item || typeof item !== 'object') continue;
				const obj = item as Record<string, unknown>;
				if (!('streamUrl' in obj) && !('downloadUrl' in obj)) continue;

				const streamUrl = resolve(obj.streamUrl);
				if (Array.isArray(streamUrl)) {
					for (const s of streamUrl) {
						if (!s || typeof s !== 'object') continue;
						const src = s as { source?: string; url?: string };
						if (src.url) {
							streams.push({
								source: String(src.source || 'Stream'),
								url: String(src.url)
							});
						}
					}
				}

				const downloadUrl = resolve(obj.downloadUrl);
				if (Array.isArray(downloadUrl)) {
					for (const block of downloadUrl) {
						if (!block || typeof block !== 'object') continue;
						const b = block as {
							format?: string;
							resolutions?: Array<{
								quality?: string;
								download_links?: Array<{ host?: string; url?: string }>;
							}>;
						};
						const format = String(b.format || 'mp4').toUpperCase();
						for (const resn of b.resolutions || []) {
							const quality = String(resn?.quality || 'SD');
							for (const link of resn?.download_links || []) {
								if (!link?.url) continue;
								downloads.push({
									host: String(link.host || 'DL'),
									quality,
									format,
									url: String(link.url)
								});
							}
						}
					}
				}
			}
		} catch {
			/* fall through to regex */
		}

		if (!streams.length) {
			const re =
				/\{\s*"source"\s*:\s*"([^"]+)"\s*,\s*"url"\s*:\s*"(https?:[^"]+)"\s*\}/gi;
			let m: RegExpExecArray | null;
			while ((m = re.exec(raw))) {
				streams.push({ source: m[1], url: m[2] });
			}
	
			if (!streams.length) {
				const re2 =
					/"(HD|SD|360p|480p|720p|1080p|FHD|FullHD)"\s*,\s*"(https?:\/\/[^"]+\/(?:embed|e)\/[^"]+)"/gi;
				while ((m = re2.exec(raw))) {
					streams.push({ source: m[1], url: m[2] });
				}
			}
	
			if (!streams.length) {
				const re3 =
					/"(https?:\/\/(?:filedon|megaplay|kwik|mp4upload|streamtape)[^"]+)"/gi;
				while ((m = re3.exec(raw))) {
					streams.push({ source: 'Embed', url: m[1] });
				}
			}
		}

		if (!downloads.length) {
			const re =
				/\{\s*"host"\s*:\s*"([^"]+)"\s*,\s*"url"\s*:\s*"(https?:[^"]+)"\s*\}/gi;
			let m: RegExpExecArray | null;
			while ((m = re.exec(raw))) {
				downloads.push({
					host: m[1],
					quality: '',
					format: '',
					url: m[2]
				});
			}
		}

		return { streams, downloads };
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { slug, number } = this.parseEpisodeRef(episodeId);
		if (!slug) {
			throw new Error(`Oploverz: cannot parse series slug from ${episodeId}`);
		}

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

		try {
			const dataUrl = `${this.baseUrl}/series/${encodeURIComponent(slug)}/episode/${encodeURIComponent(number)}/__data.json`;
			const res = await fetch(dataUrl, {
				headers: {
					...this.headers,
					Accept: 'application/json',
					Referer: `${this.baseUrl}/series/${slug}/episode/${number}`
				},
				redirect: 'follow'
			});
			if (res.ok) {
				const raw = await res.text();
				const parsed = this.parseSiteEpisodePayload(raw);

				for (const s of parsed.streams) {
					push(s.source || 'Stream', s.url, 'embed');
				}
				for (const d of parsed.downloads) {
					const parts = [d.format, d.quality, d.host].filter(Boolean);
					push(parts.length ? `DL ${parts.join(' · ')}` : d.host || 'Download', d.url, 'download');
				}
			}
		} catch {
			/* try API fallback */
		}

		if (!streams.length) {
			try {
				const res = await this.apiGet<{ data: ApiEpisode }>(
					`/api/series/${encodeURIComponent(slug)}/episodes/${encodeURIComponent(number)}`
				);
				const ep = res.data;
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
			} catch {
				/* ignore */
			}
		}

		return streams;
	}
}
