/**
 * Re:ANIME (reanime.cz)
 *
 * Latest  : GET /api/v1/home  → latest_aired (+ new_on_site)
 * Search  : GET /api/v1/search?q={q}&offset={n}
 * Detail  : GET /api/v1/anime/{anime_id}
 * Episodes: GET /api/v1/anime/{anime_id}/episodes
 * Streams : GET /api/flix/{anilist_id}/{ep}?mal={mal_id}
 *           → servers[].dataLink (flixcloud.cc embed)
 *
 * ID format:
 *   series  : {anime_id}           e.g. psyren-9qpamm
 *   episode : {anime_id}/ep-{n}    e.g. psyren-9qpamm/ep-1
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
 */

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

type TitleObj = {
	english?: string;
	native?: string;
	romaji?: string;
	user_preferred?: string;
};

type CoverObj = {
	extra_large?: string;
	large?: string;
	medium?: string;
	color?: string;
};

type ApiAnime = {
	anime_id: string;
	anilist_id?: number;
	mal_id?: number;
	title?: TitleObj | string;
	cover_image?: CoverObj;
	banner_image?: string;
	format?: string;
	type?: string;
	status?: string;
	genres?: string[];
	synonyms?: string[];
	description?: string;
	season?: string;
	season_year?: number;
	episodes_total?: number;
	duration?: number;
	average_score?: number;
	mean_score?: number;
	mal_score?: number;
	last_episode?: number;
	subbed?: number;
	dubbed?: number;
	start_date?: { day?: number; month?: number; year?: number };
	end_date?: { day?: number; month?: number; year?: number };
	source?: string;
	studios?: Array<{ name?: string } | string>;
	producers?: Array<{ name?: string } | string>;
};

type ApiEpisode = {
	episodeId?: string;
	episode_number?: number;
	number?: number;
	title?: string;
	subbed?: boolean;
	dubbed?: boolean;
	playable?: boolean;
	thumbnail?: string;
};

export class ReanimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'reanime';
	name = 'Reanime';
	baseUrl = 'https://reanime.cz';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private pickTitle(t?: TitleObj | string): string {
		if (!t) return '';
		if (typeof t === 'string') return t.trim();
		return (
			t.user_preferred ||
			t.english ||
			t.romaji ||
			t.native ||
			''
		).trim();
	}

	private pickCover(c?: CoverObj): string {
		if (!c) return '';
		return c.extra_large || c.large || c.medium || '';
	}

	private formatDate(d?: { day?: number; month?: number; year?: number }): string | undefined {
		if (!d?.year) return undefined;
		const parts: string[] = [String(d.year)];
		if (d.month) parts.push(String(d.month).padStart(2, '0'));
		if (d.day) parts.push(String(d.day).padStart(2, '0'));
		return parts.join('-');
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

	private async fetchApiJson<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const raw = await fetchWithCf(url, {
			headers: {
				...this.headers,
				Accept: 'application/json, text/plain, */*',
				Referer: `${this.baseUrl}/`,
				Origin: this.baseUrl
			}
		});
		try {
			return JSON.parse(raw) as T;
		} catch {
			return {} as T;
		}
	}

	private mapCard(a: ApiAnime): Anime | null {
		const id = (a.anime_id || '').trim();
		if (!id) return null;
		const title = this.pickTitle(a.title) || id.replace(/-[a-z0-9]{4,}$/i, '').replace(/-/g, ' ');
		const cover = this.pickCover(a.cover_image);
		const latestEpisode = a.last_episode || a.subbed || undefined;
		const type = a.format || a.type || undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type,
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
		const data = await this.fetchApiJson<{
			latest_aired?: ApiAnime[];
			new_on_site?: ApiAnime[];
			trending?: ApiAnime[];
		}>('/api/v1/home');

		const pool: ApiAnime[] = [
			...(data.latest_aired || []),
			...(data.new_on_site || []),
			...(data.trending || [])
		];

		const mapped = this.dedupe(
			pool.map((a) => this.mapCard(a)).filter((x): x is Anime => !!x)
		);

		const start = (p - 1) * PER_PAGE;
		return mapped.slice(start, start + PER_PAGE);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const offset = (p - 1) * 20;
		const data = await this.fetchApiJson<{ results?: ApiAnime[] }>(
			`/api/v1/search?q=${encodeURIComponent(q)}&offset=${offset}`
		);

		const results = data.results || [];
		return this.dedupe(
			results.map((a) => this.mapCard(a)).filter((x): x is Anime => !!x)
		).slice(0, PER_PAGE);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = String(animeId || '')
			.trim()
			.replace(/^\/+/, '')
			.replace(/\/ep-\d+(?:\.\d+)?$/i, '')
			.split('/')[0];

		const a = await this.fetchApiJson<ApiAnime>(`/api/v1/anime/${encodeURIComponent(id)}`);
		if (!a?.anime_id) {
			return {
				id,
				title: id,
				cover: '',
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: []
			};
		}

		const title = this.pickTitle(a.title) || id;
		const cover = this.pickCover(a.cover_image) || a.banner_image || '';
		const description = (a.description || '')
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<[^>]+>/g, '')
			.replace(/\s+\n/g, '\n')
			.trim();

		const genres = Array.isArray(a.genres)
			? a.genres.map((g) => String(g).trim()).filter(Boolean)
			: [];

		const synonyms = Array.isArray(a.synonyms)
			? a.synonyms.map((s) => String(s).trim()).filter(Boolean)
			: undefined;

		const studios = Array.isArray(a.studios)
			? a.studios
					.map((s) => (typeof s === 'string' ? s : s?.name || ''))
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;

		const producers = Array.isArray(a.producers)
			? a.producers
					.map((s) => (typeof s === 'string' ? s : s?.name || ''))
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;

		const status = a.status
			? a.status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
			: undefined;
		const type = a.format || a.type || undefined;
		const score =
			a.average_score != null
				? String(a.average_score > 10 ? (a.average_score / 10).toFixed(2) : a.average_score)
				: a.mean_score != null
					? String(a.mean_score > 10 ? (a.mean_score / 10).toFixed(2) : a.mean_score)
					: undefined;

		const season =
			a.season && a.season_year ? `${a.season} ${a.season_year}` : a.season || undefined;
		const released = this.formatDate(a.start_date);
		const duration = a.duration ? `${a.duration} min` : undefined;
		const totalEpisodes =
			a.episodes_total && a.episodes_total > 0 ? String(a.episodes_total) : undefined;
		const sourceMaterial = a.source || undefined;

		const japaneseTitle =
			typeof a.title === 'object' ? a.title.native || undefined : undefined;
		const englishTitle =
			typeof a.title === 'object' ? a.title.english || undefined : undefined;

		const episodes: AnimeEpisode[] = [];
		try {
			const epData = await this.fetchApiJson<{ data?: ApiEpisode[] }>(
				`/api/v1/anime/${encodeURIComponent(id)}/episodes`
			);
			const list = epData.data || [];
			for (const ep of list) {
				const num = Number(ep.episode_number ?? ep.number ?? 0);
				if (!Number.isFinite(num) || num <= 0) continue;
				episodes.push({
					id: `${id}/ep-${num}`,
					title: ep.title ? `Episode ${num} — ${ep.title}` : `Episode ${num}`,
					number: num
				});
			}
			episodes.sort((x, y) => x.number - y.number);
		} catch {
			/* ignore */
		}

		const latestEpisode =
			episodes.length > 0
				? Math.max(...episodes.map((e) => e.number))
				: a.last_episode || undefined;

		return {
			id: a.anime_id || id,
			title,
			cover,
			sourceId: this.id,
			description,
			genres,
			japaneseTitle,
			englishTitle,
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
			sourceMaterial,
			latestEpisode,
			episodes,
			...(a.anilist_id ? { anilistId: a.anilist_id } : {}),
			...(a.mal_id ? { malId: a.mal_id } : {})
		} as AnimeDetails;
	}

	// ── Streams ──────────────────────────────────────────────────────────────

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();
		const headers = this.streamHeaders();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u + '|' + label)) return;
			seen.add(u + '|' + label);
			out.push({
				label: label || 'Server',
				url: u,
				type: type || this.detectStreamType(u),
				headers
			});
		};

		const raw = String(episodeId || '').replace(/^\/+/, '');
		const m = raw.match(/^(.+?)\/ep-(\d+(?:\.\d+)?)/i);
		const animeId = m?.[1] || raw.split('/')[0];
		const epNum = m?.[2] || '1';

		let anilistId = '';
		let malId = '';
		try {
			const a = await this.fetchApiJson<ApiAnime>(
				`/api/v1/anime/${encodeURIComponent(animeId)}`
			);
			anilistId = a?.anilist_id != null ? String(a.anilist_id) : '';
			malId = a?.mal_id != null ? String(a.mal_id) : '';
		} catch {
			/* ignore */
		}

		if (!anilistId) return out;

		const flixPath =
			`/api/flix/${encodeURIComponent(anilistId)}/${encodeURIComponent(epNum)}` +
			(malId ? `?mal=${encodeURIComponent(malId)}` : '');

		try {
			const flix = await this.fetchApiJson<{
				success?: boolean;
				servers?: Array<{
					serverName?: string;
					dataLink?: string;
					dataType?: string;
					$id?: string;
				}>;
			}>(flixPath);

			const servers = flix.servers || [];
			for (const s of servers) {
				const link = (s.dataLink || '').trim();
				if (!link) continue;
				const name = (s.serverName || 'Server').trim();
				const dtype = (s.dataType || '').toLowerCase();
				const label =
					dtype && /sub|dub|raw/i.test(dtype)
						? `${name} (${dtype.toUpperCase()})`
						: name;

				let url = link;
				try {
					const u = new URL(link);
					if (!u.searchParams.has('autoPlay')) u.searchParams.set('autoPlay', 'true');
					url = u.toString();
				} catch {
					/* keep */
				}

				push(label, url, 'embed');
			}
		} catch {
			/* ignore */
		}

		return out;
	}
}

export default ReanimeSource;
