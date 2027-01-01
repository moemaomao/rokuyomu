/**
 * Reynime / DonghuaID (reynime.my.id)
 *
 * Latest  : /backend/api/series.php?sort=updated&limit=24&page={n}
 * Search  : /backend/api/series.php?q={query}&limit=24&page={n}
 * Detail  : /backend/api/series.php?id={slug|numericId}
 * Episode : /backend/api/episodes.php?id={episodeId}
 *           /backend/api/episodes.php?series_id={seriesId}
 * Stream  : regular_video_url_* fields + stream.php?action=sign&url=...
 *
 * ID format:
 *   anime   : /series/{id}   or  /series/{slug}
 *   episode : /watch/{episodeId}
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

type ApiListResponse<T> = {
	data?: T[];
	total?: number;
	page?: number;
	limit?: number;
	total_pages?: number;
};

type ReynimeSeries = {
	id: number;
	title?: string | null;
	title_indo?: string | null;
	slug?: string | null;
	description?: string | null;
	image?: string | null;
	created_at?: string | null;
	status?: string | null;
	type?: string | null;
	is_vertical?: number;
	views?: number;
	rating?: string | null;
	mal_id?: number | null;
	alternative_titles?: string | null;
	episode_duration?: string | null;
	aired_from?: string | null;
	aired_to?: string | null;
	season?: string | null;
	year?: number | null;
	studios?: string | null;
	genres?: string | null;
	source?: string | null;
	trailer_url?: string | null;
	background?: string | null;
	score?: string | null;
	episode_count?: number | null;
	latest_episode_date?: string | null;
	latest_episode_number?: string | number | null;
	is_adult?: number;
};

type ReynimeEpisode = {
	id: number;
	series_id?: number;
	download_url?: string | null;
	episode_number?: string | number | null;
	views?: number;
	video_url?: string | null;
	reynime_video_url?: string | null;
	sub_by?: string | null;
	created_at?: string | null;
	regular_video_url_2?: string | null;
	regular_video_url_3?: string | null;
	regular_video_url_4?: string | null;
	regular_video_url_5?: string | null;
	series?: ReynimeSeries;
	[key: string]: unknown;
};

export class ReynimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'reynime';
	name = 'Reynime';
	baseUrl = 'https://reynime.my.id';

	private api(path: string): string {
		if (path.startsWith('http')) return path;
		return `${this.baseUrl}/backend/api/${path.replace(/^\//, '')}`;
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
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '').split('?')[0] || '/';
	}

	private seriesIdFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/series\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '');
	}

	private episodeIdFromEpisodeId(episodeId: string): string {
		const id = this.cleanId(episodeId);
		const m = id.match(/\/watch\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '');
	}

	private splitList(value?: string | null): string[] | undefined {
		if (!value) return undefined;
		const items = String(value)
			.split(/[,;/|]/)
			.map((s) => s.trim())
			.filter((s) => s && s.length < 80);
		return items.length ? items : undefined;
	}

	private parseNumber(v: unknown): number | undefined {
		if (v == null || v === '') return undefined;
		const n = Number(String(v).replace(/[^\d.]/g, ''));
		return Number.isFinite(n) ? n : undefined;
	}

	private mapSeriesToAnime(item: ReynimeSeries): Anime {
		const seriesKey = item.slug || String(item.id);
		const latest = this.parseNumber(item.latest_episode_number);
		return {
			id: `/series/${seriesKey}`,
			title: (item.title || item.title_indo || seriesKey).trim(),
			cover: this.absUrl(item.image || ''),
			sourceId: this.id,
			type: item.type || undefined,
			status: item.status || undefined,
			latestEpisode: latest
		};
	}

	private async fetchApiJson<T>(pathWithQuery: string): Promise<T> {
		const url = this.api(pathWithQuery);
		const htmlOrJson = await this.fetchHtml(url, { useWreq: false });
		try {
			return JSON.parse(htmlOrJson) as T;
		} catch {
			throw new Error(`Reynime: invalid JSON from ${url}`);
		}
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const json = await this.fetchApiJson<ApiListResponse<ReynimeSeries>>(
			`series.php?sort=updated&limit=24&page=${p}`
		);
		const list = Array.isArray(json?.data) ? json.data : [];
		const out: Anime[] = [];
		const seen = new Set<string>();

		for (const item of list) {
			if (!item?.id && !item?.slug) continue;
			const anime = this.mapSeriesToAnime(item);
			if (seen.has(anime.id)) continue;
			seen.add(anime.id);
			out.push(anime);
		}

		return out;
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		let json = await this.fetchApiJson<ApiListResponse<ReynimeSeries>>(
			`series.php?q=${encodeURIComponent(q)}&limit=24&page=${page}`
		);

		if (!Array.isArray(json?.data) || json.data.length === 0) {
			json = await this.fetchApiJson<ApiListResponse<ReynimeSeries>>(
				`series.php?search=${encodeURIComponent(q)}&limit=24&page=${page}`
			);
		}

		const list = Array.isArray(json?.data) ? json.data : [];
		const out: Anime[] = [];
		const seen = new Set<string>();

		for (const item of list) {
			if (!item?.id && !item?.slug) continue;
			const anime = this.mapSeriesToAnime(item);
			if (seen.has(anime.id)) continue;
			seen.add(anime.id);
			out.push(anime);
		}

		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const key = this.seriesIdFromAnimeId(animeId);
		const json = await this.fetchApiJson<ApiListResponse<ReynimeSeries> | { data: ReynimeSeries }>(
			`series.php?id=${encodeURIComponent(key)}`
		);

		let item: ReynimeSeries | undefined;
		if (Array.isArray((json as ApiListResponse<ReynimeSeries>)?.data)) {
			item = (json as ApiListResponse<ReynimeSeries>).data![0];
		} else if ((json as any)?.data && !Array.isArray((json as any).data)) {
			item = (json as any).data as ReynimeSeries;
		} else if ((json as any)?.id) {
			item = json as unknown as ReynimeSeries;
		}

		if (!item?.id && !item?.slug) {
			throw new Error(`Reynime: series not found for ${key}`);
		}

		const seriesKey = item.slug || String(item.id);
		const title = (item.title || item.title_indo || seriesKey).trim();
		const cover = this.absUrl(item.image || '');
		const description = (item.description || '').replace(/\s+/g, ' ').trim();
		const genres = this.splitList(item.genres) || [];
		const studios = this.splitList(item.studios);
		const synonyms = this.splitList(item.alternative_titles);
		const year = item.year != null ? Number(item.year) : undefined;
		const latestEpisode = this.parseNumber(item.latest_episode_number);
		const totalEpisodes =
			item.episode_count != null ? String(item.episode_count) : undefined;
		const status = item.status || undefined;
		const type = item.type || 'Donghua';
		const score = item.score || item.rating || undefined;
		const duration = item.episode_duration || undefined;
		const released = item.aired_from || item.latest_episode_date || undefined;
		const sourceMaterial = item.source || undefined;

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		try {
			const epJson = await this.fetchApiJson<ApiListResponse<ReynimeEpisode>>(
				`episodes.php?series_id=${encodeURIComponent(String(item.id))}&limit=500`
			);
			const epList = Array.isArray(epJson?.data) ? epJson.data : [];

			for (const ep of epList) {
				if (!ep?.id) continue;
				const eid = `/watch/${ep.id}`;
				if (seenEp.has(eid)) continue;
				seenEp.add(eid);
				const num = this.parseNumber(ep.episode_number) || episodes.length + 1;
				episodes.push({
					id: eid,
					title: `Episode ${num}`,
					number: num,
					date: ep.created_at || undefined
				});
			}
		} catch {
		}

		if (!episodes.length && (item.episode_count || latestEpisode)) {
			const max = Math.max(
				Number(item.episode_count) || 0,
				latestEpisode || 0
			);
		}

		episodes.sort((a, b) => b.number - a.number);

		return {
			id: `/series/${seriesKey}`,
			title,
			cover,
			sourceId: this.id,
			type,
			status,
			latestEpisode,
			year,
			description,
			genres,
			studios,
			japaneseTitle: undefined,
			englishTitle: item.title_indo || undefined,
			synonyms,
			sourceMaterial,
			duration,
			totalEpisodes,
			season: item.season || undefined,
			producers: undefined,
			released,
			score,
			episodes
		};
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/gofile|mediafire|pixeldrain|mega\.nz|krakenfiles/i.test(u)) return 'download';
		return 'embed';
	}

	private async signStreamUrl(rawUrl: string): Promise<string | null> {
		if (!rawUrl) return null;
		if (/\.(mp4|m3u8|mkv)(\?|$)/i.test(rawUrl) && !rawUrl.includes('stream.php')) {
			return this.absUrl(rawUrl);
		}

		try {
			const signPath = `stream.php?action=sign&url=${encodeURIComponent(rawUrl)}`;
			const signed = await this.fetchApiJson<{ url?: string; expires_in?: number }>(signPath);
			if (signed?.url) {
				return this.absUrl(signed.url);
			}
		} catch {
			/* fall through */
		}
		return this.absUrl(rawUrl);
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const eid = this.episodeIdFromEpisodeId(episodeId);
		const json = await this.fetchApiJson<ReynimeEpisode>(`episodes.php?id=${encodeURIComponent(eid)}`);

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = async (label: string, raw: string | null | undefined, asDownload = false) => {
			if (!raw || !String(raw).trim()) return;
			const resolved = asDownload ? this.absUrl(raw) : (await this.signStreamUrl(raw)) || this.absUrl(raw);
			if (!resolved || seen.has(resolved)) return;
			seen.add(resolved);

			const type: AnimeStreamType = asDownload
				? 'download'
				: this.detectStreamType(resolved);

			streams.push({
				label: label || (asDownload ? 'Download' : 'Server'),
				url: resolved,
				type,
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		await push('Server 1', json.regular_video_url_2);
		await push('Server 2', json.regular_video_url_3);
		await push('Server 3', json.regular_video_url_4);
		await push('Server 4', json.regular_video_url_5);
		await push('Reynime', json.reynime_video_url);
		await push('Video', json.video_url);

		if (json.download_url) {
			await push('Download', json.download_url, true);
		}

		for (const [k, v] of Object.entries(json)) {
			if (typeof v !== 'string' || !v.trim()) continue;
			if (!/video|stream|url|src|embed/i.test(k)) continue;
			if (seen.has(this.absUrl(v))) continue;
			if (/^https?:\/\//i.test(v) || v.startsWith('//') || v.startsWith('/backend')) {
				await push(k.replace(/_/g, ' '), v);
			}
		}

		return streams;
	}
}
