/**
 * hanimu.tv — https://hanimu.tv/
 *
 * Catalog is client-side (hea-catalog-*.js). Streams are HLS under /stream/{slug}/.
 *
 * Latest  : catalog sorted by `uploaded` desc → series digabung, 24/page
 * Search  : filter catalog by title / alt titles
 * Detail  : all episodes sharing series.slug (metadata from catalog)
 * Streams : /stream/{slug}/master.m3u8 + quality ladders + /embed/{slug}
 *
 * Cover   : /api/pictures/{slug}/cover.webp?w=480&v={pictures}
 *
 * ID:
 *   series  : {seriesSlug}   (or video slug if no series)
 *   episode : {videoSlug}
 *
 * Headers: X-Hea: 1  (required by API / stream edge)
 * CF: fetchWithCf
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

type CatalogVideo = {
	slug: string;
	title: string;
	english?: string | null;
	native?: string | null;
	seriesSlug?: string | null;
	seriesName?: string | null;
	episode?: number | null;
	studio?: string | null;
	released?: string | null;
	uploaded: string;
	duration: number;
	views: number;
	pictures: number;
	tags: string[];
	censored?: boolean;
};

const PER_PAGE = 24;
const QUALITIES = ['1080p', '1080p-saver', '720p', '720p-saver', '480p', '360p'];

export class HanimuSource extends BaseAnimeSource implements IAnimeSource {
	id = 'hanimu';
	name = 'hanimu';
	baseUrl = 'https://hanimu.tv';

	private catalogCache: CatalogVideo[] | null = null;
	private catalogFetchedAt = 0;
	private readonly catalogTtlMs = 30 * 60 * 1000;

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
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('master.m3u8')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private coverUrl(slug: string, pictures?: number): string {
		const v = pictures ? `&v=${pictures}` : '';
		return `${this.baseUrl}/api/pictures/${encodeURIComponent(slug)}/cover.webp?w=480${v}`;
	}

	private streamHeaders(): Record<string, string> {
		return {
			Referer: `${this.baseUrl}/`,
			Origin: this.baseUrl,
			'X-Hea': '1',
			'User-Agent': this.headers['User-Agent'] || ''
		};
	}

	private async getHtml(path: string): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: `${this.baseUrl}/`,
				'X-Hea': '1',
				Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
			}
		});
	}

	private async getText(path: string): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: `${this.baseUrl}/`,
				'X-Hea': '1',
				Accept: '*/*'
			}
		});
	}

	private async loadCatalog(): Promise<CatalogVideo[]> {
		const now = Date.now();
		if (this.catalogCache && now - this.catalogFetchedAt < this.catalogTtlMs) {
			return this.catalogCache;
		}

		const home = await this.getHtml('/');
		const assetPaths = Array.from(
			home.matchAll(/src="(\/assets\/hea-catalog-\d+-[^"]+\.js)"/g)
		).map((m) => m[1]);

		if (!assetPaths.length) {
			throw new Error('[hanimu] catalog assets not found on homepage');
		}

		const all: CatalogVideo[] = [];
		const seen = new Set<string>();

		for (const path of assetPaths) {
			let js = '';
			try {
				js = await this.getText(path);
			} catch {
				continue;
			}
			for (const obj of this.extractRawObjects(js)) {
				const v = this.parseVideoObject(obj);
				if (!v || seen.has(v.slug)) continue;
				seen.add(v.slug);
				all.push(v);
			}
		}

		this.catalogCache = all;
		this.catalogFetchedAt = now;
		return all;
	}

	private extractRawObjects(js: string): string[] {
		const out: string[] = [];
		const re = /(?:\[|,)(?:\d+,)?\{slug:"([^"]+)"/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(js)) !== null) {
			const brace = js.indexOf('{', m.index);
			if (brace < 0) continue;
			let depth = 0;
			let inStr = false;
			let esc = false;
			for (let i = brace; i < js.length && i - brace < 6000; i++) {
				const ch = js[i];
				if (inStr) {
					if (esc) esc = false;
					else if (ch === '\\') esc = true;
					else if (ch === '"') inStr = false;
				} else {
					if (ch === '"') inStr = true;
					else if (ch === '{') depth++;
					else if (ch === '}') {
						depth--;
						if (depth === 0) {
							const obj = js.slice(brace, i + 1);
							if (obj.includes('uploaded:') && obj.includes('title:')) {
								out.push(obj);
							}
							break;
						}
					}
				}
			}
		}
		return out;
	}

	private parseVideoObject(s: string): CatalogVideo | null {
		const slug = s.match(/slug:"([^"]+)"/)?.[1];
		const title = s.match(/title:"((?:\\.|[^"\\])*)"/)?.[1];
		const uploaded = s.match(/uploaded:"([^"]+)"/)?.[1];
		if (!slug || !title || !uploaded) return null;

		const unescape = (x: string) =>
			x.replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\');

		const eng = s.match(/english:("(?:\\.|[^"\\])*"|null)/);
		const nat = s.match(/native:("(?:\\.|[^"\\])*"|null)/);
		const ser = s.match(
			/series:\{slug:"([^"]+)",name:"((?:\\.|[^"\\])*)",episode:(\d+)\}/
		);
		const studioM = s.match(/studio:("(?:\\.|[^"\\])*"|null)/);
		const relM = s.match(/released:("(?:\\.|[^"\\])*"|null)/);
		const dur = Number(s.match(/duration:(\d+)/)?.[1] || 0);
		const views = Number(s.match(/views:(\d+)/)?.[1] || 0);
		const pictures = Number(s.match(/pictures:(\d+)/)?.[1] || 0);
		const censored = /censored:true/.test(s);

		let tags: string[] = [];
		const tagsM = s.match(/tags:(\[[^\]]*\])/);
		if (tagsM) {
			try {
				tags = JSON.parse(tagsM[1]) as string[];
			} catch {
				tags = [];
			}
		}

		const strOrNull = (m: RegExpMatchArray | null) => {
			if (!m || m[1] === 'null') return null;
			return unescape(m[1].slice(1, -1));
		};

		return {
			slug,
			title: unescape(title),
			english: strOrNull(eng),
			native: strOrNull(nat),
			seriesSlug: ser ? ser[1] : null,
			seriesName: ser ? unescape(ser[2]) : null,
			episode: ser ? Number(ser[3]) : null,
			studio: strOrNull(studioM),
			released: strOrNull(relM),
			uploaded,
			duration: dur,
			views,
			pictures,
			tags,
			censored
		};
	}

	private async latestSeriesPage(page: number): Promise<Anime[]> {
		const catalog = await this.loadCatalog();
		const sorted = [...catalog].sort((a, b) =>
			a.uploaded < b.uploaded ? 1 : a.uploaded > b.uploaded ? -1 : 0
		);

		const seriesOrder: string[] = [];
		const bySeries = new Map<string, CatalogVideo>();

		for (const v of sorted) {
			const key = v.seriesSlug || v.slug;
			if (bySeries.has(key)) continue;
			bySeries.set(key, v);
			seriesOrder.push(key);
		}

		const start = (Math.max(1, page) - 1) * PER_PAGE;
		const slice = seriesOrder.slice(start, start + PER_PAGE);

		return slice.map((key) => {
			const v = bySeries.get(key)!;
			const title = v.seriesName || v.english || v.title;
			return {
				id: key,
				title,
				cover: this.coverUrl(v.slug, v.pictures),
				sourceId: this.id,
				type: 'OVA',
				...(v.episode != null ? { latestEpisode: v.episode } : {})
			};
		});
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		return this.latestSeriesPage(Math.max(1, Number(page) || 1));
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '')
			.trim()
			.toLowerCase();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);
		const catalog = await this.loadCatalog();

		const matched = catalog.filter((v) => {
			const hay = [v.title, v.english, v.native, v.seriesName, v.slug]
				.filter(Boolean)
				.join(' ')
				.toLowerCase();
			return hay.includes(q);
		});

		matched.sort((a, b) => (a.uploaded < b.uploaded ? 1 : -1));
		const seen = new Set<string>();
		const series: CatalogVideo[] = [];
		for (const v of matched) {
			const key = v.seriesSlug || v.slug;
			if (seen.has(key)) continue;
			seen.add(key);
			series.push(v);
		}

		const start = (p - 1) * PER_PAGE;
		return series.slice(start, start + PER_PAGE).map((v) => {
			const key = v.seriesSlug || v.slug;
			return {
				id: key,
				title: v.seriesName || v.english || v.title,
				cover: this.coverUrl(v.slug, v.pictures),
				sourceId: this.id,
				type: 'OVA',
				...(v.episode != null ? { latestEpisode: v.episode } : {})
			};
		});
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId).split('/')[0];
		const catalog = await this.loadCatalog();

		const episodesVideos = catalog
			.filter((v) => (v.seriesSlug || v.slug) === id || v.slug === id)
			.sort((a, b) => (a.episode || 0) - (b.episode || 0));

		if (!episodesVideos.length) {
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

		const rep =
			[...episodesVideos].sort((a, b) => (b.episode || 0) - (a.episode || 0))[0] ||
			episodesVideos[0];

		const title = rep.seriesName || rep.english || rep.title;
		const synonyms = [rep.english, rep.native, rep.title]
			.filter((x): x is string => !!x && x !== title)
			.filter((v, i, a) => a.indexOf(v) === i);

		const episodes: AnimeEpisode[] = episodesVideos.map((v, i) => ({
			id: v.slug,
			title: v.title || `Episode ${v.episode ?? i + 1}`,
			number: v.episode != null && v.episode > 0 ? v.episode : i + 1
		}));

		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		const duration =
			rep.duration > 0 ? `${Math.round(rep.duration / 60)} min` : undefined;

		return {
			id,
			title,
			cover: this.coverUrl(rep.slug, rep.pictures),
			sourceId: this.id,
			description: '',
			genres: (rep.tags || []).slice(0, 24),
			japaneseTitle: rep.native || undefined,
			englishTitle: rep.english || undefined,
			synonyms: synonyms.length ? synonyms : undefined,
			studios: rep.studio ? [rep.studio] : undefined,
			producers: undefined,
			released: rep.released || undefined,
			duration,
			type: 'OVA',
			status: undefined,
			totalEpisodes: String(episodes.length),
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
		const slug = this.cleanId(episodeId).split('/').pop() || '';
		if (!slug) return out;

		const headers = this.streamHeaders();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			if (!url || seen.has(url)) return;
			seen.add(url);
			out.push({
				label,
				url,
				type: type || this.detectStreamType(url),
				headers
			});
		};

		push('HLS · Master', `${this.baseUrl}/stream/${encodeURIComponent(slug)}/master.m3u8`);

		for (const q of QUALITIES) {
			push(
				`HLS · ${q}`,
				`${this.baseUrl}/stream/${encodeURIComponent(slug)}/${q}/index.m3u8`
			);
		}

		push('Embed', `${this.baseUrl}/embed/${encodeURIComponent(slug)}`, 'embed');

		return out;
	}
}

export default HanimuSource;
