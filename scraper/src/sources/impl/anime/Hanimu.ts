/**
 * hanimu.tv — https://hanimu.tv/
 *
 * Worker-safe (no node:vm). Catalogue JS is partially expanded:
 *  - parse every full `raw` video object from hea-catalog-*.js
 *  - for series detail, fill missing episodes by probing
 *    /api/pictures/{series}-{n}/thumb.webp (and -hd)
 *
 * Latest  : **New releases** = sort by `released` desc, 24 series/page
 * Search  : filter by title / alt / series
 * Streams : /stream/{slug}/master.m3u8 + quality ladders + /embed/{slug}
 *
 * Cover   : prefer -hd; /api/pictures/{slug}/cover.webp
 *           fallback /stream/{slug}/media/cover.jpg
 *
 * ID:
 *   series  : {seriesSlug}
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
	meta = { flag: 'gb', lang: 'EN', isR18: true };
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

	private coverUrl(v: { slug: string; pictures?: number }): string {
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

	private async pictureExists(slug: string): Promise<boolean> {
		const url = `${this.baseUrl}/api/pictures/${encodeURIComponent(slug)}/thumb.webp?w=160`;
		try {
			const res = await fetch(url, {
				method: 'GET',
				headers: {
					...this.headers,
					Referer: `${this.baseUrl}/`,
					'X-Hea': '1',
					Accept: 'image/webp,*/*'
				}
			});
			return res.ok;
		} catch {
			return false;
		}
	}

	private async loadCatalog(): Promise<CatalogVideo[]> {
		const now = Date.now();
		if (this.catalogCache && now - this.catalogFetchedAt < this.catalogTtlMs) {
			return this.catalogCache;
		}

		const home = await this.getText('/');
		const assetPaths = Array.from(
			home.matchAll(/src="(\/assets\/hea-catalog-\d+-[^"]+\.js)"/g)
		).map((m) => m[1]);

		if (!assetPaths.length) {
			throw new Error('[hanimu] catalog assets not found');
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

		if (!all.length) {
			throw new Error('[hanimu] no videos parsed from catalog');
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
		return v.seriesSlug || v.slug.replace(/-hd$/i, '').replace(/-\d+$/, '') || v.slug;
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
		return {
			id: key,
			title,
			cover: this.coverUrl(coverFrom),
			sourceId: this.id,
			type: 'OVA',
			...(v.episode != null ? { latestEpisode: v.episode } : {})
		};
	}

	private async expandSeriesEpisodes(
		seriesSlug: string,
		known: CatalogVideo[]
	): Promise<CatalogVideo[]> {
		const byEp = new Map<number, CatalogVideo>();
		let maxEp = 0;
		for (const v of known) {
			const ep = v.episode || 0;
			if (ep > 0) {
				maxEp = Math.max(maxEp, ep);
				const prev = byEp.get(ep);
				byEp.set(ep, prev ? this.preferVideo(prev, v) : v);
			}
		}

		const probeUntil = Math.min(Math.max(maxEp + 3, 12), 40);
		const missing: number[] = [];
		for (let n = 1; n <= probeUntil; n++) {
			if (!byEp.has(n)) missing.push(n);
		}

		for (let i = 0; i < missing.length; i += 6) {
			const batch = missing.slice(i, i + 6);
			const results = await Promise.all(
				batch.map(async (n) => {
					const base = `${seriesSlug}-${n}`;
					const hd = `${base}-hd`;
					if (await this.pictureExists(hd)) {
						return {
							n,
							slug: hd,
							isHd: true
						};
					}
					if (await this.pictureExists(base)) {
						return { n, slug: base, isHd: false };
					}
					return null;
				})
			);
			for (const r of results) {
				if (!r) continue;
				maxEp = Math.max(maxEp, r.n);
				byEp.set(r.n, {
					slug: r.slug,
					title: `Episode ${r.n}`,
					seriesSlug,
					seriesName: known[0]?.seriesName || seriesSlug,
					episode: r.n,
					uploaded: known[0]?.uploaded || '',
					duration: 0,
					views: 0,
					pictures: 0,
					tags: [],
					isHd: r.isHd
				});
			}
		}

		return [...byEp.entries()]
			.sort((a, b) => a[0] - b[0])
			.map(([, v]) => v);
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

		const known = catalog.filter(
			(v) => this.seriesKey(v) === id || v.seriesSlug === id || v.slug === id
		);

		const unique = await this.expandSeriesEpisodes(id, known);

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

		const rep =
			known.find((v) => v.isHd) ||
			known[0] ||
			unique.reduce((a, b) => this.preferVideo(a, b));

		const title = rep.seriesName || rep.english || rep.title || id;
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

		if (!/-hd$/i.test(slug)) {
			const hd = `${slug}-hd`;
			if (await this.pictureExists(hd)) slug = hd;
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
