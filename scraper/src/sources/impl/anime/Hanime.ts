/**
 * Hanime.tv
 *
 * API (undocumented, dipakai client resmi):
 *   Latest   : GET  /api/v8/browse-trending?time=month&page={n}
 *   Search   : POST https://search.htv-services.com/
 *   Detail   : GET  /api/v8/video?id={slug}
 *   Streams  : videos_manifest.servers[].streams[]  (m3u8 / mp4)
 *
 * ID format:
 *   anime   : /{slug}          (slug video / franchise entry)
 *   episode : /{slug}          (tiap video di franchise = 1 episode)
 *
 * Frontend Worker — JSON API, tanpa cheerio.
 * Header X-Signature-Version: web2 + X-Signature acak (hex 64).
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

type HtVideo = {
	id?: number | string;
	name?: string;
	slug?: string;
	cover_url?: string;
	poster_url?: string;
	views?: number;
	description?: string;
	brand?: string;
	brand_id?: number;
	is_censored?: boolean;
	released_at?: string;
	created_at?: string;
	duration_in_ms?: number;
	hentai_tags?: Array<{ text?: string; id?: number }>;
	tags?: string[];
};

type HtManifestStream = {
	id?: number;
	width?: number;
	height?: number;
	filesize_mbs?: number;
	url?: string;
	extension?: string;
	kind?: string;
	is_guest_allowed?: boolean;
	is_premium_only?: boolean;
};

type HtVideoResponse = {
	hentai_video?: HtVideo;
	hentai_tags?: Array<{ text?: string }>;
	hentai_franchise?: { id?: number; name?: string; slug?: string };
	hentai_franchise_hentai_videos?: HtVideo[];
	videos_manifest?: {
		servers?: Array<{
			name?: string;
			streams?: HtManifestStream[];
		}>;
	};
};

type HtSearchHit = HtVideo & {
	id?: number;
	name?: string;
	slug?: string;
	cover_url?: string;
	views?: number;
};

export class HanimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'hanime';
	name = 'Hanime';
	baseUrl = 'https://hanime.tv';

	private searchApi = 'https://search.htv-services.com/';

	private signatureHeaders(): Record<string, string> {
		const bytes = new Uint8Array(32);
		crypto.getRandomValues(bytes);
		const sig = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
		return {
			...this.headers,
			'X-Signature-Version': 'web2',
			'X-Signature': sig,
			Accept: 'application/json, text/plain, */*',
			Origin: this.baseUrl,
			Referer: `${this.baseUrl}/`
		};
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
		// /videos/hentai/{slug} → /{slug}
		const m = id.match(/\/videos\/hentai\/([^/?#]+)/i);
		if (m?.[1]) id = `/${m[1]}`;
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '') || '/';
	}

	private slugFromId(animeId: string): string {
		const id = this.cleanId(animeId);
		return id.replace(/^\//, '').split('/')[0] || '';
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('m3u8s')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private coverOf(v: HtVideo): string {
		return this.absUrl(v.cover_url || v.poster_url || '');
	}

	private async fetchHanimeJson<T>(url: string, init?: RequestInit): Promise<T> {
		const res = await fetch(url, {
			...init,
			headers: {
				...this.signatureHeaders(),
				...(init?.headers as Record<string, string> | undefined)
			}
		});
		if (!res.ok) {
			throw new Error(`Hanime API ${res.status}: ${url}`);
		}
		return (await res.json()) as T;
	}

	private async fetchVideo(slug: string): Promise<HtVideoResponse> {
		const url = `${this.baseUrl}/api/v8/video?id=${encodeURIComponent(slug)}`;
		return this.fetchHanimeJson<HtVideoResponse>(url);
	}

	// ── Latest (trending) ───────────────────────────────────────────────────
	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(0, (Number(page) || 1) - 1); // API 0-indexed
		const url =
			`${this.baseUrl}/api/v8/browse-trending` +
			`?time=month&page=${p}&order_by=views&ordering=desc`;

		const data = await this.fetchHanimeJson<{ hentai_videos?: HtVideo[] }>(url);
		const list = data.hentai_videos || [];
		const out: Anime[] = [];
		const seen = new Set<string>();

		for (const v of list) {
			const slug = v.slug || String(v.id || '');
			if (!slug) continue;
			const id = `/${slug}`;
			if (seen.has(id)) continue;
			seen.add(id);

			out.push({
				id,
				title: v.name || slug,
				cover: this.coverOf(v),
				sourceId: this.id,
				type: 'Hentai',
				latestEpisode: 1
			});
		}

		return out;
	}

	// ── Search ──────────────────────────────────────────────────────────────
	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(0, (Number(opts?.page) || 1) - 1);

		const body = {
			search_text: q,
			tags: [] as string[],
			tags_mode: 'AND',
			brands: [] as string[],
			blacklist: [] as string[],
			order_by: 'created_at_unix',
			ordering: 'desc',
			page
		};

		const res = await fetch(this.searchApi, {
			method: 'POST',
			headers: {
				...this.signatureHeaders(),
				'Content-Type': 'application/json;charset=UTF-8'
			},
			body: JSON.stringify(body)
		});
		if (!res.ok) {
			throw new Error(`Hanime search ${res.status}`);
		}

		const raw = (await res.json()) as { hits?: string | HtSearchHit[]; page?: number };
		let hits: HtSearchHit[] = [];
		if (typeof raw.hits === 'string') {
			try {
				hits = JSON.parse(raw.hits) as HtSearchHit[];
			} catch {
				hits = [];
			}
		} else if (Array.isArray(raw.hits)) {
			hits = raw.hits;
		}

		const out: Anime[] = [];
		const seen = new Set<string>();

		for (const v of hits) {
			const slug = v.slug || String(v.id || '');
			if (!slug) continue;
			const id = `/${slug}`;
			if (seen.has(id)) continue;
			seen.add(id);

			out.push({
				id,
				title: v.name || slug,
				cover: this.coverOf(v),
				sourceId: this.id,
				type: 'Hentai'
			});
		}

		return out;
	}

	// ── Details ─────────────────────────────────────────────────────────────
	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromId(animeId);
		if (!slug) throw new Error('Invalid Hanime id');

		const data = await this.fetchVideo(slug);
		const v = data.hentai_video || {};
		const franchise = data.hentai_franchise;
		const related = data.hentai_franchise_hentai_videos || [];

		const title = v.name || franchise?.name || slug;
		const cover = this.coverOf(v);
		const description = (v.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

		const tags =
			data.hentai_tags?.map((t) => t.text || '').filter(Boolean) ||
			v.hentai_tags?.map((t) => t.text || '').filter(Boolean) ||
			[];

		const genres = tags.map((t) => t.replace(/_/g, ' '));
		const episodeSource = related.length ? related : [v];
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		episodeSource.forEach((ep, idx) => {
			const epSlug = ep.slug || String(ep.id || '');
			if (!epSlug || seen.has(epSlug)) return;
			seen.add(epSlug);
			episodes.push({
				id: `/${epSlug}`,
				title: ep.name || `Episode ${idx + 1}`,
				number: idx + 1,
				date: ep.released_at || ep.created_at
			});
		});

		episodes.sort((a, b) => a.number - b.number);

		const yearMatch = (v.released_at || v.created_at || '').match(/(20\d{2}|19\d{2})/);
		const durationMs = v.duration_in_ms;
		const duration =
			durationMs && durationMs > 0
				? `${Math.round(durationMs / 60000)} min`
				: undefined;

		return {
			id: `/${slug}`,
			title,
			cover,
			sourceId: this.id,
			type: 'Hentai',
			status: 'Completed',
			description,
			genres,
			episodes,
			latestEpisode: episodes.length,
			totalEpisodes: String(episodes.length),
			studios: v.brand ? [v.brand] : undefined,
			released: v.released_at || v.created_at,
			year: yearMatch ? parseInt(yearMatch[1], 10) : undefined,
			duration,
			sourceMaterial: v.is_censored === false ? 'Uncensored' : v.is_censored ? 'Censored' : undefined
		};
	}

	// ── Streams ─────────────────────────────────────────────────────────────
	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const slug = this.slugFromId(episodeId);
		if (!slug) throw new Error('Invalid Hanime episode id');

		const data = await this.fetchVideo(slug);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const servers = data.videos_manifest?.servers || [];
		for (const server of servers) {
			const serverName = server.name || 'Server';
			for (const s of server.streams || []) {
				const url = (s.url || '').trim();
				if (!url || seen.has(url)) continue;
				if (s.is_premium_only && !url) continue;
				seen.add(url);

				const h = s.height || 0;
				const quality = h >= 1080 ? '1080p' : h >= 720 ? '720p' : h >= 480 ? '480p' : h >= 360 ? '360p' : '';
				const label = [serverName, quality].filter(Boolean).join(' · ') || 'Stream';
				const type = this.detectStreamType(url);

				streams.push({
					label,
					url,
					type,
					headers: {
						Referer: `${this.baseUrl}/`,
						Origin: this.baseUrl
					}
				});
			}
		}

		streams.sort((a, b) => {
			const qa = parseInt(a.label.match(/(\d{3,4})p/)?.[1] || '0', 10);
			const qb = parseInt(b.label.match(/(\d{3,4})p/)?.[1] || '0', 10);
			return qb - qa;
		});

		if (!streams.length) {
			throw new Error(`No streams found for ${slug} (premium-only or geo-blocked)`);
		}

		return streams;
	}
}

export default HanimeSource;
