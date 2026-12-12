/**
 * hanimu.tv — https://hanimu.tv/
 *
 * Full catalogue is compressed client-side (hea-catalog-*.js + virtual decoder).
 * We run the site's own decoder in Node `vm` so all ~3800+ videos (all episodes)
 * are available — partial regex parsing only saw ~1200 raw overrides.
 *
 * Latest  : section **New releases** → sort by `released` desc, 24 series/page
 * Search  : filter catalog titles
 * Detail  : every episode of a series from full catalog
 * Streams : /stream/{slug}/master.m3u8 + quality ladders + /embed/{slug}
 *
 * Cover   : prefer -hd slug; /api/pictures/{slug}/cover.webp
 *           fallback /stream/{slug}/media/cover.jpg
 *
 * ID:
 *   series  : {seriesSlug}
 *   episode : {videoSlug}
 *
 * Headers: X-Hea: 1
 * CF: fetchWithCf
 */

import vm from 'vm';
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
		const vq = v.pictures ? `&v=${v.pictures}` : '';
		return `${this.baseUrl}/api/pictures/${encodeURIComponent(v.slug)}/cover.webp?w=480${vq}`;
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

		const home = await this.getText('/');
		const catalogAssets = Array.from(
			home.matchAll(/src="(\/assets\/hea-catalog[^"]+\.js)"/g)
		).map((m) => m[1]);
		const virtualAsset =
			home.match(/src="(\/assets\/_virtual_hea-catalog-[^"]+\.js)"/)?.[1] ||
			'';

		if (!catalogAssets.length) {
			throw new Error('[hanimu] hea-catalog assets not found');
		}

		const paths = [...catalogAssets];
		if (virtualAsset) paths.push(virtualAsset);
		else {
	
			paths.push('/assets/_virtual_hea-catalog-y49BXWgI.js');
		}

		const texts = await Promise.all(
			paths.map(async (p) => {
				try {
					return { path: p, text: await this.getText(p) };
				} catch {
					return { path: p, text: '' };
				}
			})
		);

		const byPath = new Map(texts.map((t) => [t.path, t.text]));
		const headCode = texts.find((t) => t.path.includes('hea-catalog-head'))?.text || '';
		const chunkCodes = texts
			.filter((t) => /hea-catalog-\d+-/.test(t.path) && t.text)
			.sort((a, b) => a.path.localeCompare(b.path))
			.map((t) => t.text);
		let virtualCode =
			texts.find((t) => t.path.includes('_virtual_hea-catalog'))?.text || '';

		if (!headCode || !chunkCodes.length || !virtualCode) {
			throw new Error('[hanimu] incomplete catalog assets');
		}

		virtualCode = virtualCode.replace(
			/export\{_ as n,v as t\};?\s*$/,
			'globalThis.__heaOut = { n: _, t: v };'
		);

		const sandbox: Record<string, any> = {
			console,
			Object,
			Array,
			Map,
			Math,
			Date,
			String,
			Number,
			JSON,
			Error,
			TypeError,
			RangeError,
			Proxy,
			Reflect,
			Symbol,
			Uint8Array,
			Int8Array,
			Int32Array,
			performance: { now: () => Date.now(), measure() {} },
			sessionStorage: {
				getItem: () => null,
				setItem: () => {},
				removeItem: () => {}
			},
			location: { reload() {} }
		};
		sandbox.globalThis = sandbox;
		sandbox.self = sandbox;
		sandbox.window = sandbox;

		vm.createContext(sandbox);
		vm.runInContext(headCode, sandbox, { timeout: 10000 });
		for (const code of chunkCodes) {
			vm.runInContext(code, sandbox, { timeout: 15000 });
		}
		vm.runInContext(virtualCode, sandbox, { timeout: 30000 });

		const decoded = sandbox.__heaOut?.t;
		if (!decoded?.videos || !decoded.count) {
			throw new Error('[hanimu] catalog decode failed');
		}

		const all: CatalogVideo[] = [];
		const seen = new Set<string>();
		const count = Number(decoded.count) || 0;

		for (let i = 0; i < count; i++) {
			const v = decoded.videos[i];
			if (!v?.slug || seen.has(v.slug)) continue;
			seen.add(v.slug);
			all.push({
				slug: String(v.slug),
				title: String(v.title || v.slug),
				english: v.titles?.english ?? null,
				native: v.titles?.native ?? null,
				seriesSlug: v.series?.slug ?? null,
				seriesName: v.series?.name ?? null,
				episode:
					v.series?.episode != null ? Number(v.series.episode) : null,
				studio: v.studio ?? null,
				released: v.released ?? null,
				uploaded: String(v.uploaded || ''),
				duration: Number(v.duration || 0),
				views: Number(v.views || 0),
				pictures: Number(v.pictures || 0),
				tags: Array.isArray(v.tags) ? v.tags.map(String) : [],
				censored: !!v.censored,
				isHd: /-hd$/i.test(String(v.slug))
			});
		}

		this.catalogCache = all;
		this.catalogFetchedAt = now;
		return all;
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
		const maxEp = new Map<string, number>();

		for (const v of withRelease) {
			const key = this.seriesKey(v);
			const ep = v.episode || 0;
			if (ep > (maxEp.get(key) || 0)) maxEp.set(key, ep);

			const prev = best.get(key);
			if (!prev) {
				best.set(key, v);
				order.push(key);
			} else {
				best.set(key, this.preferVideo(prev, v));
			}
		}

		return order.map((k) => {
			const v = best.get(k)!;
			const latest = maxEp.get(k);
			return latest != null ? { ...v, episode: latest } : v;
		});
	}

	private toAnimeCard(v: CatalogVideo, coverSrc?: CatalogVideo): Anime {
		const key = this.seriesKey(v);
		const title = v.seriesName || v.english || v.title;
		const coverFrom = coverSrc || v;
		let cover = this.coverUrl(coverFrom);
		if (!coverFrom.isHd) {
		}
		return {
			id: key,
			title,
			cover,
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
		return list.slice(start, start + PER_PAGE).map((v) => {
			const base = v.slug.replace(/-hd$/i, '');
			const hd = bySlug.get(`${base}-hd`);
			const coverSrc = hd || v;
			const card = this.toAnimeCard(v, coverSrc);
			if (!hd && !v.isHd) {
				card.cover = this.coverFallback(v.slug);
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
