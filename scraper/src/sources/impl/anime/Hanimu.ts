/**
 * hanimu.tv — https://hanimu.tv/
 *
 * Catalog is client-side (hea-catalog-*.js). Streams are HLS under /stream/{slug}/.
 *
 * Latest  : section **New releases** → sort by `released` desc, series digabung, 24/page
 * Search  : filter catalog by title / alt titles
 * Detail  : all episodes sharing series.slug
 * Streams : /stream/{slug}/master.m3u8 + quality ladders + /embed/{slug}
 *
 * Cover   : prefer -hd slug when present
 *           /api/pictures/{slug}/cover.webp?w=480&v={pictures}
 *           fallback /stream/{slug}/media/cover.jpg
 *
 * ID:
 *   series  : {seriesSlug}  (or video slug if no series)
 *   episode : {videoSlug}
 *
 * Headers: X-Hea: 1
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
	isHd?: boolean;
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

	private coverUrl(v: CatalogVideo): string {
		const slug = v.slug;
		const vq = v.pictures ? `&v=${v.pictures}` : '';
		return `${this.baseUrl}/api/pictures/${encodeURIComponent(slug)}/cover.webp?w=480${vq}`;
	}

	private coverFallback(slug: string): string {
		return `${this.baseUrl}/stream/${encodeURIComponent(slug)}/media/cover.jpg`;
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
			censored,
			isHd: /-hd$/i.test(slug)
		};
	}

	private seriesKey(v: CatalogVideo): string {
		return v.seriesSlug || v.slug.replace(/-hd$/i, '');
	}

	private preferVideo(a: CatalogVideo, b: CatalogVideo): CatalogVideo {
		if (a.isHd !== b.isHd) return a.isHd ? a : b;
		const ea = a.episode || 0;
		const eb = b.episode || 0;
		if (ea !== eb) return ea > eb ? a : b;
		return a.uploaded >= b.uploaded ? a : b;
	}

	private buildNewReleases(catalog: CatalogVideo[]): CatalogVideo[] {
		const withRelease = catalog.filter((v) => !!v.released);
		withRelease.sort((a, b) => {
			const ra = a.released || '';
			const rb = b.released || '';
			return ra < rb ? 1 : ra > rb ? -1 : 0;
		});

		const best = new Map<string, CatalogVideo>();
		const order: string[] = [];

		for (const v of withRelease) {
			const key = this.seriesKey(v);
			const prev = best.get(key);
			if (!prev) {
				best.set(key, v);
				order.push(key);
			} else {
				best.set(key, this.preferVideo(prev, v));
			}
		}

		return order.map((k) => best.get(k)!);
	}

	private toAnimeCard(v: CatalogVideo): Anime {
		const key = this.seriesKey(v);
		const title = v.seriesName || v.english || v.title;
		const coverSlug = v.isHd ? v.slug : v.slug;
		return {
			id: key,
			title,
			cover: this.coverUrl({ ...v, slug: coverSlug }),
			sourceId: this.id,
			type: 'OVA',
			...(v.episode != null ? { latestEpisode: v.episode } : {})
		};
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const catalog = await this.loadCatalog();
		const list = this.buildNewReleases(catalog);
		const bySlug = new Map(catalog.map((v) => [v.slug, v]));
		const start = (p - 1) * PER_PAGE;
		const slice = list.slice(start, start + PER_PAGE);

		return slice.map((v) => {
			const hd = bySlug.get(`${v.slug.replace(/-hd$/i, '')}-hd`) || bySlug.get(v.slug);
			const coverSrc =
				(hd && hd.isHd ? hd : null) ||
				(v.isHd ? v : bySlug.get(`${v.slug}-hd`)) ||
				v;
			const card = this.toAnimeCard(v);
			card.cover = this.coverUrl(coverSrc);
			if (!coverSrc.isHd && !bySlug.has(`${coverSrc.slug}-hd`)) {
				card.cover = this.coverFallback(coverSrc.slug);
			}
			return card;
		});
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

		const grouped = this.buildNewReleases(matched);
		const start = (p - 1) * PER_PAGE;
		return grouped.slice(start, start + PER_PAGE).map((v) => this.toAnimeCard(v));
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId).split('/')[0];
		const catalog = await this.loadCatalog();

		const episodesVideos = catalog
			.filter((v) => this.seriesKey(v) === id || v.slug === id)
			.sort((a, b) => {
				const ea = a.episode || 0;
				const eb = b.episode || 0;
				if (ea !== eb) return ea - eb;
				if (a.isHd !== b.isHd) return a.isHd ? -1 : 1;
				return 0;
			});

		const byEp = new Map<number, CatalogVideo>();
		const noEp: CatalogVideo[] = [];
		for (const v of episodesVideos) {
			if (v.episode == null) {
				noEp.push(v);
				continue;
			}
			const prev = byEp.get(v.episode);
			if (!prev) byEp.set(v.episode, v);
			else byEp.set(v.episode, this.preferVideo(prev, v));
		}
		const unique = [
			...[...byEp.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v),
			...noEp
		];

		if (!unique.length) {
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

		const rep = unique.reduce((a, b) => this.preferVideo(a, b));
		const title = rep.seriesName || rep.english || rep.title;
		const synonyms = [rep.english, rep.native, rep.title]
			.filter((x): x is string => !!x && x !== title)
			.filter((v, i, a) => a.indexOf(v) === i);

		const episodes: AnimeEpisode[] = unique.map((v, i) => ({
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
			cover: this.coverUrl(rep),
			sourceId: this.id,
			description: '',
			genres: (rep.tags || []).slice(0, 24),
			japaneseTitle: rep.native || undefined,
			englishTitle: rep.english || undefined,
			synonyms: synonyms.length ? synonyms : undefined,
			studios: rep.studio ? [rep.studio] : undefined,
			released: rep.released || undefined,
			duration,
			type: 'OVA',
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
		let slug = this.cleanId(episodeId).split('/').pop() || '';
		if (!slug) return out;

		try {
			const catalog = await this.loadCatalog();
			const base = slug.replace(/-hd$/i, '');
			const hd = catalog.find((v) => v.slug === `${base}-hd`);
			if (hd) slug = hd.slug;
		} catch {
			/* ignore */
		}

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
