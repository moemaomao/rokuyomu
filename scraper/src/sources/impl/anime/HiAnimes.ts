/**
 * HiAnimes (hianimes.se) — Watch anime HD (sub/dub)
 *
 * Frontend: Next.js on hianimes.se
 * Backend : https://animehot.cc/api
 *
 * Latest  : GET /api/home  (latestEpisodes + latestAnime + trending)
 *           GET /api/anime?pageSize=24&cursor={id}  (catalog pages)
 * Search  : POST /api/search  body: { title: query }
 * Detail  : metadata from search/home; episodes 1..totalEpisodes
 * Streams : https://zokoanime.video/stream/mal/{mal}/{ep}/{sub|dub}
 *           https://megaplay.buzz/stream/mal/{mal}/{ep}/{sub|dub}
 *           (+ links embedded in /api/home latestEpisodes when available)
 *
 * ID format:
 *   series  : {slug}                 e.g. one-piece-gahocg
 *   episode : {slug}/ep-{n}          e.g. one-piece-gahocg/ep-1
 *
 * Note: detail page is SPA; full episode link lists often live only on
 * home "latest" payloads. Streams are resolved via known player hosts
 * using mal_id + episode number.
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

const PER_PAGE = 24;
const API = 'https://animehot.cc/api';
const SITE = 'https://hianimes.se';

type HomePayload = {
	featured?: { anime?: any }[];
	trending?: { animes?: any[] };
	popular?: { animes?: any[] };
	currentlyAiring?: { animes?: any[] };
	latestAnime?: { animes?: any[] };
	latestEpisodes?: { episodes?: any[] };
};

export class HiAnimesSource extends BaseAnimeSource implements IAnimeSource {
	id = 'hianimes';
	name = 'HiAnimes';
	baseUrl = SITE;
	meta = { flag: 'gb', lang: 'EN', isR18: false };

	private metaCache = new Map<
		string,
		{ malId?: number; title?: string; image?: string; total?: number; synopsis?: string; status?: string; type?: string; genres?: string[]; japanese?: string; english?: string }
	>();

	private streamCache = new Map<string, { sub: string[]; dub: string[] }>();

	constructor() {
		super();
		this.headers = {
			...this.headers,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
			Accept: 'application/json, text/plain, */*',
			'Accept-Language': 'en-US,en;q=0.9',
			Origin: SITE,
			Referer: SITE + '/'
		};
	}

	private abs(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${API.replace(/\/api$/, '')}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private pickSlug(item: any): string {
		if (!item) return '';
		if (typeof item.slug === 'string' && item.slug.trim()) return item.slug.trim();
		const slugs = item.slugs;
		if (Array.isArray(slugs) && slugs.length) {
			const s = (slugs[10] || slugs[0] || '').toString().trim();
			if (s) return s;
		}
		if (item.mal_id != null) return `mal-${item.mal_id}`;
		if (item._id) return String(item._id);
		return '';
	}

	private cleanId(input: string): string {
		let s = String(input || '').trim();
		s = s.replace(/^https?:\/\/[^/]+/i, '');
		s = s.replace(/^\//, '').replace(/\/$/, '');
		s = s.replace(/^details\//i, '');
		s = s.replace(/\/ep-\d+(?:\.\d+)?$/i, '');
		return s;
	}

	private episodeParts(episodeId: string): { slug: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(.+?)\/ep-(\d+(?:\.\d+)?)$/i);
		if (m) return { slug: this.cleanId(m[1]), ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { slug: this.cleanId(s), ep: m2?.[1] || '' };
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private rememberMeta(item: any, slugOverride?: string) {
		const slug = slugOverride || this.pickSlug(item);
		if (!slug) return;
		const mal =
			item.mal_id != null
				? Number(item.mal_id)
				: item.anime_info?.mal_id != null
					? Number(item.anime_info.mal_id)
					: undefined;
		const total =
			Number(item.totalEpisodes) ||
			Number(item.totalSubbed) ||
			(typeof item.episodes === 'object' && item.episodes?.sub
				? Number(item.episodes.sub)
				: undefined) ||
			undefined;
		const prev = this.metaCache.get(slug) || {};
		this.metaCache.set(slug, {
			...prev,
			malId: mal || prev.malId,
			title: item.title || item.English || item.anime_info?.title || prev.title,
			image: item.image || item.anime_info?.image || prev.image,
			total: total || prev.total,
			synopsis: item.synopsis || item.anime_info?.synopsis || prev.synopsis,
			status: item.Status || item.anime_info?.Status || prev.status,
			type: item.Type || item.anime_info?.Type || prev.type,
			genres: Array.isArray(item.genres)
				? item.genres
				: Array.isArray(item.anime_info?.genres)
					? item.anime_info.genres
					: prev.genres,
			japanese: item.Japanese || item.anime_info?.Japanese || prev.japanese,
			english: item.English || item.anime_info?.English || prev.english
		});
	}

	private rememberStreams(malId: number, ep: number, link: any) {
		if (!malId || !ep || !link) return;
		const key = `${malId}:${ep}`;
		const cur = this.streamCache.get(key) || { sub: [], dub: [] };
		const push = (arr: string[], urls: any) => {
			if (!Array.isArray(urls)) return;
			for (const u of urls) {
				const s = String(u || '').trim();
				if (s && /^https?:\/\//i.test(s) && !arr.includes(s)) arr.push(s);
			}
		};
		push(cur.sub, link.sub);
		push(cur.dub, link.dub);
		this.streamCache.set(key, cur);
	}

	private mapAnime(item: any): Anime | null {
		const src = item.anime_info || item.anime || item;
		const slug = this.pickSlug(src) || this.pickSlug(item);
		if (!slug) return null;
		this.rememberMeta(src, slug);
		if (item.link && src.mal_id && item.episodeNumber) {
			this.rememberStreams(Number(src.mal_id), Number(item.episodeNumber), item.link);
		}

		const title = (src.title || src.English || item.title || slug).toString().trim();
		const cover = this.abs(src.image || src.poster || '');
		const latest =
			Number(item.episodeNumber) ||
			Number(src.totalSubbed) ||
			Number(src.totalEpisodes) ||
			undefined;
		const statusRaw = (src.Status || '').toString();
		let status: string | undefined;
		if (/airing|releasing|current/i.test(statusRaw)) status = 'Ongoing';
		else if (/finish|complete/i.test(statusRaw)) status = 'Completed';
		else if (statusRaw) status = statusRaw;

		return {
			id: slug,
			title,
			cover,
			sourceId: this.id,
			type: (src.Type || 'Anime').toString(),
			status,
			latestEpisode: latest && latest > 0 ? latest : undefined
		};
	}

	private async fetchApi<T = any>(
		path: string,
		init?: { method?: string; body?: any }
	): Promise<T> {
		const url = path.startsWith('http') ? path : `${API}${path.startsWith('/') ? '' : '/'}${path}`;
		const headers: Record<string, string> = { ...this.headers };
		let body: string | undefined;
		if (init?.body != null) {
			headers['Content-Type'] = 'application/json';
			body = JSON.stringify(init.body);
		}
		const res = await fetch(url, {
			method: init?.method || 'GET',
			headers,
			body
		});
		if (!res.ok) return {} as T;
		try {
			return (await res.json()) as T;
		} catch {
			return {} as T;
		}
	}

	private async loadHome(): Promise<HomePayload> {
		return this.fetchApi<HomePayload>('/home?slugNth=10&includeSlugs=true');
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const out: Anime[] = [];
		const seen = new Set<string>();

		const push = (item: any) => {
			const a = this.mapAnime(item);
			if (!a || seen.has(a.id)) return;
			seen.add(a.id);
			out.push(a);
		};

		if (p === 1) {
			const home = await this.loadHome();
			for (const ep of home.latestEpisodes?.episodes || []) push(ep);
			for (const a of home.latestAnime?.animes || []) push(a);
			for (const a of home.currentlyAiring?.animes || []) push(a);
			for (const a of home.trending?.animes || []) push(a);
			return out.slice(0, PER_PAGE);
		}

		let cursor: string | undefined;
		let batch: any[] = [];
		for (let i = 1; i <= p; i++) {
			const q = cursor
				? `/anime?pageSize=${PER_PAGE}&cursor=${encodeURIComponent(cursor)}`
				: `/anime?pageSize=${PER_PAGE}`;
			const data = await this.fetchApi<{
				animes?: any[];
				nextCursor?: string;
				hasNextPage?: boolean;
			}>(q);
			batch = Array.isArray(data.animes) ? data.animes : [];
			cursor = data.nextCursor;
			if (!batch.length) break;
			if (i === p) break;
			if (!data.hasNextPage || !cursor) break;
		}
		for (const a of batch) push(a);
		return out.slice(0, PER_PAGE);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const data = await this.fetchApi<any[]>('/search', {
			method: 'POST',
			body: { title: q }
		});
		const items = Array.isArray(data) ? data : [];
		const mapped = items.map((it) => this.mapAnime(it)).filter(Boolean) as Anime[];
		const p = Math.max(1, Number(opts?.page) || 1);
		const start = (p - 1) * PER_PAGE;
		return mapped.slice(start, start + PER_PAGE);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId);
		let meta = this.metaCache.get(slug);

		if (!meta?.malId) {
			const titleGuess = slug
				.replace(/-[a-z0-9]{5,}$/i, '')
				.replace(/-/g, ' ')
				.replace(/[():]/g, ' ')
				.trim();
			if (titleGuess) {
				try {
					const results = await this.fetchApi<any[]>('/search', {
						method: 'POST',
						body: { title: titleGuess }
					});
					if (Array.isArray(results)) {
						for (const it of results) {
							this.rememberMeta(it);
							const s = this.pickSlug(it);
							if (s === slug || (it.slugs || []).includes(slug)) {
								meta = this.metaCache.get(s) || this.metaCache.get(slug);
								break;
							}
						}

						if (!meta?.malId && results[0]) {
							this.rememberMeta(results[0], slug);
							meta = this.metaCache.get(slug);
						}
					}
				} catch {
					/* ignore */
				}
			}
		}

		try {
			const home = await this.loadHome();
			for (const ep of home.latestEpisodes?.episodes || []) {
				const info = ep.anime_info || {};
				const s = this.pickSlug(info);
				if (s) this.rememberMeta(info, s);
				if (info.mal_id && ep.episodeNumber && ep.link) {
					this.rememberStreams(Number(info.mal_id), Number(ep.episodeNumber), ep.link);
				}
			}
			for (const a of [
				...(home.latestAnime?.animes || []),
				...(home.trending?.animes || []),
				...(home.popular?.animes || [])
			]) {
				this.rememberMeta(a);
			}
			meta = this.metaCache.get(slug) || meta;
		} catch {
			/* ignore */
		}

		const title = meta?.title || slug.replace(/-/g, ' ');
		const total = meta?.total && meta.total > 0 ? meta.total : 0;
		const episodes: AnimeEpisode[] = [];
		const maxEp = Math.min(total || 0, 2000) || 0;
		for (let n = 1; n <= maxEp; n++) {
			episodes.push({
				id: `${slug}/ep-${n}`,
				title: `Episode ${n}`,
				number: n
			});
		}
		episodes.sort((a, b) => b.number - a.number);

		let status = meta?.status;
		if (status) {
			if (/airing|releasing|current/i.test(status)) status = 'Ongoing';
			else if (/finish|complete/i.test(status)) status = 'Completed';
		}

		return {
			id: slug,
			title,
			cover: meta?.image ? this.abs(meta.image) : '',
			sourceId: this.id,
			type: meta?.type || 'Anime',
			status,
			latestEpisode: episodes[0]?.number,
			description: meta?.synopsis,
			genres: meta?.genres,
			totalEpisodes: total ? String(total) : undefined,
			japaneseTitle: meta?.japanese,
			englishTitle: meta?.english,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { slug, ep } = this.episodeParts(episodeId);
		const epn = Math.floor(parseFloat(ep));
		if (!slug || !Number.isFinite(epn) || epn <= 0) return [];

		let meta = this.metaCache.get(slug);
		if (!meta?.malId) {
			await this.getAnimeDetails(slug);
			meta = this.metaCache.get(slug);
		}
		const malId = meta?.malId;
		if (!malId) return [];

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (seen.has(u)) return;
			seen.add(u);
			streams.push({
				label,
				url: u,
				type: this.detectStreamType(u),
				headers: {
					Referer: SITE + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const cached = this.streamCache.get(`${malId}:${epn}`);
		if (cached) {
			cached.sub.forEach((u, i) => push(`SUB · Server ${i + 1}`, u));
			cached.dub.forEach((u, i) => push(`DUB · Server ${i + 1}`, u));
		}

		const candidates: { label: string; url: string }[] = [
			{
				label: 'SUB · Zoko',
				url: `https://zokoanime.video/stream/mal/${malId}/${epn}/sub`
			},
			{
				label: 'SUB · Megaplay',
				url: `https://megaplay.buzz/stream/mal/${malId}/${epn}/sub`
			},
			{
				label: 'DUB · Zoko',
				url: `https://zokoanime.video/stream/mal/${malId}/${epn}/dub`
			},
			{
				label: 'DUB · Megaplay',
				url: `https://megaplay.buzz/stream/mal/${malId}/${epn}/dub`
			}
		];
		for (const c of candidates) push(c.label, c.url);

		return streams;
	}
}

export default HiAnimesSource;
