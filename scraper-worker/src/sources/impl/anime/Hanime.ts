/**
 * Hanime.tv
 *
 * API:
 *   Latest/Search : POST https://search.htv-services.com/
 *   Detail/Stream : GET  https://hanime.tv/api/v8/video?id={slug}
 *
 * ID: /{slug}
 *
 * Catatan CF:
 *   hanime.tv sering challenge. Listing lewat search.htv-services.com.
 *   Detail/stream tetap butuh api.v8 — jika 403/challenge, pakai fetchWithCf di Base.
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
	is_censored?: boolean;
	released_at?: string;
	created_at?: string;
	duration_in_ms?: number;
	hentai_tags?: Array<{ text?: string }>;
};

type HtManifestStream = {
	width?: number;
	height?: number;
	filesize_mbs?: number;
	url?: string;
	is_premium_only?: boolean;
};

type HtVideoResponse = {
	hentai_video?: HtVideo;
	hentai_tags?: Array<{ text?: string }>;
	hentai_franchise?: { name?: string; slug?: string };
	hentai_franchise_hentai_videos?: HtVideo[];
	videos_manifest?: {
		servers?: Array<{ name?: string; streams?: HtManifestStream[] }>;
	};
};

type HtSearchHit = HtVideo;

export class HanimeSource extends BaseAnimeSource implements IAnimeSource {
	id = 'hanime';
	name = 'Hanime';
	baseUrl = 'https://hanime.tv';
	meta = { flag: 'gb', lang: 'EN', isR18: true };

	private searchApi = 'https://search.htv-services.com/';

	private makeSignature(): string {
		try {
			const bytes = new Uint8Array(32);
			crypto.getRandomValues(bytes);
			return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
		} catch {
			return '0'.repeat(64);
		}
	}

	private apiHeaders(extra?: Record<string, string>): Record<string, string> {
		return {
			...(this.headers || {}),
			'User-Agent':
				(this.headers as any)?.['User-Agent'] ||
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
			Accept: 'application/json, text/plain, */*',
			'Content-Type': 'application/json;charset=UTF-8',
			'X-Signature-Version': 'web2',
			'X-Signature': this.makeSignature(),
			Origin: this.baseUrl,
			Referer: `${this.baseUrl}/`,
			...extra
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
		const m = id.match(/\/videos\/hentai\/([^/?#]+)/i);
		if (m?.[1]) id = `/${m[1]}`;
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '') || '/';
	}

	private slugFromId(animeId: string): string {
		return this.cleanId(animeId).replace(/^\//, '').split('/')[0] || '';
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private coverOf(v: HtVideo): string {
		return this.absUrl(v.cover_url || v.poster_url || '');
	}

	private async fetchJsonFromUrl<T>(url: string, init?: RequestInit): Promise<T> {
		const headers = this.apiHeaders(init?.headers as Record<string, string>);

		let res: Response;
		let text: string;

		const anyThis = this as any;
		if (typeof anyThis.fetchWithCf === 'function') {
			res = await anyThis.fetchWithCf(url, { ...init, headers });
			text = await res.text();
		} else {
			res = await fetch(url, { ...init, headers });
			text = await res.text();
		}

		if (
			!res.ok ||
			/just a moment|cf-browser-verification|challenge-platform|attention required|cloudflare/i.test(
				text.slice(0, 1200)
			)
		) {
			throw new Error(
				`Hanime blocked/CF (${res.status}) on ${url}. Need CF bypass / fetchWithCf.`
			);
		}

		try {
			return JSON.parse(text) as T;
		} catch {
			throw new Error(`Hanime invalid JSON from ${url}`);
		}
	}

	private parseSearchHits(raw: unknown): HtSearchHit[] {
		const data = raw as { hits?: string | HtSearchHit[] };
		if (!data) return [];

		if (typeof data.hits === 'string') {
			try {
				return JSON.parse(data.hits) as HtSearchHit[];
			} catch {
				return [];
			}
		}

		if (Array.isArray(data.hits)) return data.hits;
		return [];
	}

	private hitsToAnime(hits: HtSearchHit[]): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		for (const v of hits) {
			const slug = (v.slug || String(v.id || '')).trim();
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

	private async searchHits(
		searchText: string,
		page0: number,
		orderBy = 'created_at_unix',
		ordering = 'desc'
	): Promise<HtSearchHit[]> {
		const body = {
			search_text: searchText,
			tags: [] as string[],
			tags_mode: 'AND',
			brands: [] as string[],
			blacklist: [] as string[],
			order_by: orderBy,
			ordering,
			page: page0
		};

		const raw = await this.fetchJsonFromUrl<unknown>(this.searchApi, {
			method: 'POST',
			body: JSON.stringify(body)
		});

		return this.parseSearchHits(raw);
	}

	private async fetchVideo(slug: string): Promise<HtVideoResponse> {
		const url = `${this.baseUrl}/api/v8/video?id=${encodeURIComponent(slug)}`;
		return this.fetchJsonFromUrl<HtVideoResponse>(url);
	}

	// ── Latest ──────────────────────────────────────────────────────────────
	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const page0 = Math.max(0, (Number(page) || 1) - 1);

		try {
			const hits = await this.searchHits('', page0, 'created_at_unix', 'desc');
			const list = this.hitsToAnime(hits);
			if (list.length) return list;
		} catch (e) {
			console.warn('[hanime] search latest failed:', e);
		}

		try {
			const hits = await this.searchHits('', page0, 'views', 'desc');
			const list = this.hitsToAnime(hits);
			if (list.length) return list;
		} catch (e) {
			console.warn('[hanime] search by views failed:', e);
		}

		try {
			const url =
				`${this.baseUrl}/api/v8/browse-trending` +
				`?time=month&page=${page0}&order_by=views&ordering=desc`;
			const data = await this.fetchJsonFromUrl<{ hentai_videos?: HtVideo[] }>(url);
			return this.hitsToAnime(data.hentai_videos || []);
		} catch (e) {
			console.warn('[hanime] trending failed:', e);
		}

		return [];
	}

	// ── Search ──────────────────────────────────────────────────────────────
	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const page0 = Math.max(0, (Number(opts?.page) || 1) - 1);

		try {
			const hits = await this.searchHits(q, page0);
			return this.hitsToAnime(hits);
		} catch (e) {
			console.warn('[hanime] search failed:', e);
			return [];
		}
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
		const description = (v.description || '')
			.replace(/<[^>]+>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();

		const tags =
			data.hentai_tags?.map((t) => t.text || '').filter(Boolean) ||
			v.hentai_tags?.map((t) => t.text || '').filter(Boolean) ||
			[];

		const genres = tags.map((t) => t.replace(/_/g, ' '));

		const episodeSource = related.length ? related : [v];
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		episodeSource.forEach((ep, idx) => {
			const epSlug = (ep.slug || String(ep.id || '')).trim();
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
			durationMs && durationMs > 0 ? `${Math.round(durationMs / 60000)} min` : undefined;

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
			sourceMaterial:
				v.is_censored === false ? 'Uncensored' : v.is_censored ? 'Censored' : undefined
		};
	}

	// ── Streams ─────────────────────────────────────────────────────────────
	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const slug = this.slugFromId(episodeId);
		if (!slug) throw new Error('Invalid Hanime episode id');

		const data = await this.fetchVideo(slug);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		for (const server of data.videos_manifest?.servers || []) {
			const serverName = server.name || 'Server';

			for (const s of server.streams || []) {
				const url = (s.url || '').trim();
				if (!url || seen.has(url)) continue;
				if (s.is_premium_only && !url) continue;

				seen.add(url);

				const h = s.height || 0;
				const quality =
					h >= 1080
						? '1080p'
						: h >= 720
							? '720p'
							: h >= 480
								? '480p'
								: h >= 360
									? '360p'
									: '';

				const label = [serverName, quality].filter(Boolean).join(' · ') || 'Stream';

				streams.push({
					label,
					url,
					type: this.detectStreamType(url),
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
			throw new Error(
				`No streams for ${slug} (CF blocked, premium-only, or empty manifest)`
			);
		}

		return streams;
	}
}
