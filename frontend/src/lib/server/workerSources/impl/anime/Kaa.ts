/**
 * KickAssAnime mirror — https://kaa.lt/
 *
 * Latest  : GET /api/recent_update          (episode badges via episode_number)
 *           page>1 → GET /api/anime?page={n}
 * Search  : POST /api/fsearch  { query, page }
 * Detail  : GET /api/show/{slug}
 * Episodes: GET /api/show/{slug}/episodes?lang={locale}&page={n}
 * Episode : GET /api/show/{slug}/episode/ep-{n}-{epSlug}
 *           → servers[].src (krussdomi) → HLS if resolvable
 *
 * Poster  : https://kaa.lt/image/poster/{hq|sm}.webp
 *
 * ID:
 *   series  : {slug}
 *   episode : {slug}/ep-{n}-{epSlug}   (leading "/" stripped)
 */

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

type PosterObj = {
	formats?: string[];
	sm?: string;
	hq?: string;
	aspectRatio?: number;
};

type ShowItem = {
	slug?: string;
	title?: string;
	title_en?: string;
	title_original?: string;
	synopsis?: string;
	genres?: string[];
	status?: string;
	type?: string;
	year?: number;
	season?: string;
	rating?: string;
	locales?: string[];
	episode_duration?: number;
	episode_count?: number;
	poster?: PosterObj;
	banner?: PosterObj;
	start_date?: string;
	end_date?: string;
	watch_uri?: string;
};

type RecentItem = {
	language?: string;
	locales?: string[];
	title?: string;
	title_en?: string;
	episode_title?: string;
	episode_number?: number;
	episode_string?: string;
	poster?: PosterObj;
	type?: string;
	year?: number;
	slug?: string;
};

type EpisodeRow = {
	slug?: string;
	title?: string;
	episode_number?: number;
	episode_string?: string;
	thumbnail?: PosterObj;
};

type ServerRow = {
	name?: string;
	shortName?: string;
	src?: string;
};

export class KaaSource extends BaseAnimeSource implements IAnimeSource {
	id = 'kaa';
	name = 'KickAssAnime';
	baseUrl = 'https://kaa.lt';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(id: string): string {
		return String(id || '').replace(/^\/+/, '').trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('/manifest')) return 'hls';
		if (u.includes('mpd') || u.includes('dash')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private posterUrl(poster?: PosterObj | null): string {
		if (!poster) return '';
		const key = poster.hq || poster.sm;
		if (!key) return '';
		const fmt = (poster.formats || []).includes('webp') ? 'webp' : 'jpeg';
		return `${this.baseUrl}/image/poster/${key}.${fmt}`;
	}

	private async apiGet<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http')
			? path
			: `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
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
			throw new Error(`Kaa API returned invalid JSON: ${url}`);
		}
	}

	private async apiPost<T = any>(path: string, body: any): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const res = await fetch(url, {
			method: 'POST',
			headers: {
				...this.headers,
				Accept: 'application/json, text/plain, */*',
				'Content-Type': 'application/json',
				Referer: `${this.baseUrl}/`,
				Origin: this.baseUrl
			},
			body: JSON.stringify(body)
		});
		if (!res.ok) {
			throw new Error(`POST ${url} failed: ${res.status}`);
		}
		return (await res.json()) as T;
	}

	private mapShow(s: ShowItem): Anime | null {
		const slug = this.cleanId(s.slug || '').split('/')[0];
		if (!slug) return null;
		return {
			id: slug,
			title: (s.title_en || s.title || slug).trim(),
			cover: this.posterUrl(s.poster),
			sourceId: this.id,
			type: s.type,
			...(s.episode_count ? { latestEpisode: Number(s.episode_count) } : {})
		};
	}

	private mapRecent(item: RecentItem): Anime | null {
		const full = this.cleanId(item.slug || '');
		if (!full) return null;
		const showSlug = full.split('/')[0];
		if (!showSlug) return null;
		const epNum = Number(item.episode_number || 0);
		return {
			id: showSlug,
			title: (item.title_en || item.title || showSlug).trim(),
			cover: this.posterUrl(item.poster),
			sourceId: this.id,
			type: item.type,
			...(epNum > 0 ? { latestEpisode: epNum } : {})
		};
	}

	private pickLang(locales?: string[]): string {
		const list = locales || [];
		if (list.includes('ja-JP')) return 'ja-JP';
		if (list.includes('en-US')) return 'en-US';
		return list[0] || 'ja-JP';
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		if (p === 1) {
			try {
				const list = await this.apiGet<RecentItem[]>('/api/recent_update');
				if (Array.isArray(list) && list.length) {
					const out: Anime[] = [];
					const seen = new Set<string>();
					for (const item of list) {
						const a = this.mapRecent(item);
						if (!a || seen.has(a.id)) continue;
						seen.add(a.id);
						out.push(a);
					}
					if (out.length) return out;
				}
			} catch {
				/* fall through to catalog */
			}
		}

		const data = await this.apiGet<{ result?: ShowItem[] }>(`/api/anime?page=${p}`);
		return (data.result || [])
			.map((s) => this.mapShow(s))
			.filter((x): x is Anime => !!x);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);
		const data = await this.apiPost<{ result?: ShowItem[] }>('/api/fsearch', {
			query: q,
			page: p
		});
		return (data.result || [])
			.map((s) => this.mapShow(s))
			.filter((x): x is Anime => !!x);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId).split('/')[0];

		const show = await this.apiGet<ShowItem>(`/api/show/${encodeURIComponent(slug)}`);

		if (!show?.slug) {
			return {
				id: slug,
				title: slug,
				cover: '',
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: []
			};
		}

		const lang = this.pickLang(show.locales);
		const episodes = await this.loadAllEpisodes(show.slug, lang);

		const synonyms: string[] = [];
		if (show.title && show.title_en && show.title !== show.title_en) {
			synonyms.push(show.title);
		}
		if (show.title_original) synonyms.push(show.title_original);

		const duration =
			show.episode_duration && show.episode_duration > 0
				? `${Math.round(show.episode_duration / 60)} min`
				: undefined;

		const released = show.start_date
			? String(show.start_date).slice(0, 10)
			: show.year
				? String(show.year)
				: undefined;

		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		return {
			id: show.slug,
			title: (show.title_en || show.title || show.slug).trim(),
			cover: this.posterUrl(show.poster),
			sourceId: this.id,
			description: (show.synopsis || '').trim(),
			genres: (show.genres || []).map((g) => String(g).trim()).filter(Boolean),
			japaneseTitle: show.title_original || undefined,
			synonyms: synonyms.length ? synonyms : undefined,
			status: show.status,
			type: show.type,
			score: show.rating || undefined,
			released,
			duration,
			totalEpisodes: episodes.length
				? String(episodes.length)
				: show.episode_count
					? String(show.episode_count)
					: undefined,
			season: show.season
				? `${show.season}${show.year ? ` ${show.year}` : ''}`
				: undefined,
			latestEpisode,
			episodes
		};
	}

	private async loadAllEpisodes(
		slug: string,
		lang: string
	): Promise<AnimeEpisode[]> {
		const out: AnimeEpisode[] = [];
		const seen = new Set<number>();

		let page = 1;
		let maxPage = 1;
		while (page <= maxPage && page <= 50) {
			const data = await this.apiGet<{
				current_page?: number;
				pages?: Array<{ number?: number }>;
				result?: EpisodeRow[];
			}>(
				`/api/show/${encodeURIComponent(slug)}/episodes?lang=${encodeURIComponent(lang)}&page=${page}`
			);

			const pages = data.pages || [];
			if (pages.length) {
				maxPage = Math.max(...pages.map((p) => Number(p.number || 1)));
			}

			for (const row of data.result || []) {
				const n = Number(row.episode_number || 0);
				const epSlug = row.slug || '';
				if (!n || !epSlug || seen.has(n)) continue;
				seen.add(n);
				out.push({
					id: `${slug}/ep-${n}-${epSlug}`,
					title: row.title || `Episode ${n}`,
					number: n
				});
			}

			if (!(data.result || []).length) break;
			page += 1;
		}

		out.sort((a, b) => a.number - b.number);
		return out;
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const raw = this.cleanId(episodeId);
		const m = raw.match(/^([^/]+)\/(ep-\d+-[a-z0-9]+)$/i);
		const showSlug = m?.[1] || raw.split('/')[0];
		const epPath = m?.[2] || '';
		if (!showSlug || !epPath) return out;

		const data = await this.apiGet<{ servers?: ServerRow[] }>(
			`/api/show/${encodeURIComponent(showSlug)}/episode/${encodeURIComponent(epPath)}`
		);

		for (const srv of data.servers || []) {
			const src = String(srv.src || '').trim();
			if (!src.startsWith('http')) continue;

			const label = srv.name || srv.shortName || 'Server';

			const hls = await this.tryResolveHls(src);
			if (hls && !seen.has(hls)) {
				seen.add(hls);
				out.push({
					label: `${label} (HLS)`,
					url: hls,
					type: 'hls',
					headers: {
						Referer: 'https://krussdomi.com/',
						Origin: 'https://krussdomi.com'
					}
				});
			}

			if (!seen.has(src)) {
				seen.add(src);
				out.push({
					label,
					url: src,
					type: this.detectStreamType(src),
					headers: {
						Referer: 'https://krussdomi.com/',
						Origin: 'https://krussdomi.com'
					}
				});
			}
		}

		return out;
	}

	private async tryResolveHls(playerUrl: string): Promise<string | null> {
		try {
			if (!/krussdomi\.com/i.test(playerUrl)) return null;
			const html = await fetchWithCf(playerUrl, {
				headers: {
					...this.headers,
					Accept: 'text/html,*/*',
					Referer: `${this.baseUrl}/`
				}
			});
			const escaped = html.match(
				/https?:\\\/\\\/hls\.krussdomi\.com\\\/manifest\\\/[a-z0-9]+\\\/master\.m3u8/i
			);
			if (escaped) return escaped[0].replace(/\\\//g, '/');
			const plain = html.match(
				/https?:\/\/hls\.krussdomi\.com\/manifest\/[a-z0-9]+\/master\.m3u8/i
			);
			return plain ? plain[0] : null;
		} catch {
			return null;
		}
	}
}
