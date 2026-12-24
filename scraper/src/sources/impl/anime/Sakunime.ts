/**
 * Sakunime (sakunime.com)
 *
 * Bukan CF challenge — situs SPA. Data di-load via JSON API internal:
 *
 * Latest / list :
 *   /sanka-en/list?type=ongoing|completed&page={n}
 *   /sanka-id/home          (jadwal / upcoming mix)
 * Search        : /sanka-en/search?q={q}
 * Detail        : /sanka-en/info/{slug}
 * Servers       : /sanka-en/servers/{slug}?ep={n}
 * Stream        : /sanka-en/stream/{slug}?ep={n}&server={id}&type=sub|dub
 * Download      : /sanka-en/download/{slug}?ep={n}
 *
 * ID format di UI Sakunime:
 *   anime   : /anime/hid~{slug} | /anime/si~{id} | /anime/sm~{slug}
 *   episode : /watch/{prefix}~{slug}~{ep}~{ep}
 *
 * Di source ini kita normalisasi ke slug API (sanka-en) supaya stream stabil.
 * Prefix hid~/si~/sm~ tetap didukung saat parsing ID dari URL.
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

type Json = Record<string, any>;

export class SakunimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'sakunime';
	name = 'Sakunime';
	baseUrl = 'https://sakunime.com';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private toApiSlug(raw: string): string {
		let id = (raw || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		id = id.replace(/^\/+/, '').replace(/\/+$/, '');

		const mWatch = id.match(/^(?:watch\/)?(?:hid|si|sm)~([^~/]+)/i);
		if (mWatch) return decodeURIComponent(mWatch[1]);

		const mAnime = id.match(/^anime\/(?:hid|si|sm)~([^/]+)/i);
		if (mAnime) return decodeURIComponent(mAnime[1]);

		const mPlain = id.match(/^(?:hid|si|sm)~([^~/]+)/i);
		if (mPlain) return decodeURIComponent(mPlain[1]);

		return id.replace(/^anime\//i, '').replace(/^info\//i, '').split('/')[0] || id;
	}

	private epFromId(episodeId: string): number {
		const id = episodeId.replace(/^\/+/, '');
		const m = id.match(/~(\d+(?:\.\d+)?)~(\d+(?:\.\d+)?)/);
		if (m) return parseFloat(m[1]);
		const m2 = id.match(/(?:ep|episode)[=/_-]?(\d+(?:\.\d+)?)/i);
		if (m2) return parseFloat(m2[1]);
		const m3 = id.match(/\/(\d+(?:\.\d+)?)(?:\/|$)/);
		return m3 ? parseFloat(m3[1]) : 1;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = (url || '').toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('sanka-en/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private async getJson(path: string): Promise<Json> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		try {
			const res = await fetch(url, {
				headers: {
					...this.headers,
					Accept: 'application/json, text/plain, */*',
					Referer: this.baseUrl + '/',
					Origin: this.baseUrl
				},
				redirect: 'follow'
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const text = await res.text();
			if (/just a moment|cf-browser-verification|challenge-platform/i.test(text)) {
				const html = await this.fetchHtml(path);
				return JSON.parse(html) as Json;
			}
			return JSON.parse(text) as Json;
		} catch (e) {
			const html = await this.fetchHtml(path);
			return JSON.parse(html) as Json;
		}
	}

	private mapListItem(item: Json, prefix = 'hid'): Anime | null {
		if (!item) return null;
		const slug =
			item.animeId ||
			item.id ||
			item.slug ||
			(typeof item.href === 'string' ? item.href.split('/').filter(Boolean).pop() : '') ||
			'';
		if (!slug) return null;

		const title = String(item.title || item.name || slug).trim();
		if (!title) return null;

		const cover = this.absUrl(
			item.poster || item.cover || item.image || item.thumbnail || item.img || ''
		);

		const status = item.status ? String(item.status) : undefined;
		const type = item.type ? String(item.type) : undefined;
		const latestEpisode =
			item.eps || item.episodes || item.episode || item.latestEpisode || item.ep || undefined;

		const id = `/anime/${prefix}~${slug}`;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			status,
			type,
			latestEpisode: latestEpisode != null ? String(latestEpisode) : undefined
		};
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const out: Anime[] = [];
		const seen = new Set<string>();

		const push = (a: Anime | null) => {
			if (!a || seen.has(a.id)) return;
			seen.add(a.id);
			out.push(a);
		};

		try {
			const j = await this.getJson(`/sanka-en/list?type=ongoing&page=${p}`);
			const list: Json[] =
				j?.data?.animeList ||
				j?.data?.list ||
				j?.data ||
				(Array.isArray(j) ? j : []);
			if (Array.isArray(list)) {
				for (const item of list) push(this.mapListItem(item, 'hid'));
			}
		} catch {
			/* continue */
		}

		if (p === 1 && out.length < 24) {
			try {
				const j = await this.getJson('/sanka-id/home');
				const latest: Json[] = j?.data?.latest || j?.data?.today || [];
				if (Array.isArray(latest)) {
					for (const item of latest) push(this.mapListItem(item, 'si'));
				}
			} catch {
				/* ignore */
			}
		}

		if (out.length < 12) {
			try {
				const j = await this.getJson(
					`https://www.sankavollerei.web.id/anime/samehadaku/ongoing?page=${p}`
				);
				const list: Json[] = j?.data?.animeList || j?.data || [];
				if (Array.isArray(list)) {
					for (const item of list) push(this.mapListItem(item, 'sm'));
				}
			} catch {
				/* ignore */
			}
		}

		return out.slice(0, 24);
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const out: Anime[] = [];
		const seen = new Set<string>();

		try {
			const j = await this.getJson(
				`/sanka-en/search?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`
			);
			const list: Json[] =
				j?.data?.list || j?.data?.animeList || j?.data || (Array.isArray(j) ? j : []);
			if (Array.isArray(list)) {
				for (const item of list) {
					const a = this.mapListItem(item, 'hid');
					if (a && !seen.has(a.id)) {
						seen.add(a.id);
						out.push(a);
					}
				}
			}
		} catch {
			/* empty */
		}

		return out.slice(0, 24);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.toApiSlug(animeId);
		const j = await this.getJson(`/sanka-en/info/${encodeURIComponent(slug)}`);
		const d: Json = j?.data || j || {};

		const title = String(d.title || d.name || slug).trim();
		const cover = this.absUrl(d.poster || d.cover || d.image || '');
		const description = String(d.synopsis || d.description || d.desc || '').trim();

		const genres: string[] = Array.isArray(d.genres)
			? d.genres.map((g: any) => (typeof g === 'string' ? g : g?.title || g?.name || '')).filter(Boolean)
			: typeof d.genres === 'string'
				? d.genres.split(/[,|/]/).map((s: string) => s.trim()).filter(Boolean)
				: [];

		const studios = d.studios
			? (Array.isArray(d.studios) ? d.studios : String(d.studios).split(/[,|/]/)).map((s: any) =>
					String(typeof s === 'string' ? s : s?.name || '').trim()
				).filter(Boolean)
			: undefined;

		const producers = d.producers
			? (Array.isArray(d.producers) ? d.producers : String(d.producers).split(/[,|/]/)).map((s: any) =>
					String(typeof s === 'string' ? s : s?.name || '').trim()
				).filter(Boolean)
			: undefined;

		const synonyms =
			d.alt || d.synonyms
				? String(d.alt || d.synonyms)
						.split(/[,;|]/)
						.map((s) => s.trim())
						.filter(Boolean)
				: undefined;

		const episodesRaw: Json[] = Array.isArray(d.episodes) ? d.episodes : [];
		const episodes: AnimeEpisode[] = episodesRaw
			.map((ep) => {
				const num = Number(ep.n ?? ep.ep ?? ep.number ?? ep.episode ?? 0);
				if (!num) return null;
				return {
					id: `/watch/hid~${slug}~${num}~${num}`,
					title: String(ep.title || `Episode ${num}`).trim(),
					number: num
				} as AnimeEpisode;
			})
			.filter(Boolean) as AnimeEpisode[];

		episodes.sort((a, b) => a.number - b.number);

		const totalEpisodes =
			d.eps != null
				? String(d.eps)
				: d.sub != null && d.sub !== '?'
					? String(d.sub)
					: episodes.length
						? String(episodes.length)
						: undefined;

		return {
			id: `/anime/hid~${slug}`,
			title,
			cover,
			sourceId: this.id,
			description,
			genres,
			studios,
			japaneseTitle: d.jtitle || d.japanese || undefined,
			englishTitle: d.etitle || d.english || undefined,
			synonyms,
			sourceMaterial: d.source || undefined,
			duration: d.duration || undefined,
			totalEpisodes,
			season: d.premiered || d.season || undefined,
			producers,
			released: d.aired || d.released || undefined,
			score: d.score != null ? String(d.score) : undefined,
			status: d.status || undefined,
			type: d.type || undefined,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const slug = this.toApiSlug(episodeId);
		const ep = this.epFromId(episodeId);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication/i.test(abs)) return;
			seen.add(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type: forceType || this.detectStreamType(abs),
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		let servers: Array<{ id: string; type: string; name: string }> = [];
		try {
			const sj = await this.getJson(
				`/sanka-en/servers/${encodeURIComponent(slug)}?ep=${ep}`
			);
			const list = sj?.data?.list || sj?.data || [];
			if (Array.isArray(list)) {
				servers = list
					.map((s: Json) => ({
						id: String(s.id || s.server || ''),
						type: String(s.type || 'sub').toLowerCase(),
						name: String(s.name || s.id || 'Server')
					}))
					.filter((s) => s.id);
			}
		} catch {
			/* ignore */
		}

		servers.sort((a, b) => (a.type === 'sub' ? -1 : 1) - (b.type === 'sub' ? -1 : 1));

		const toTry = servers.slice(0, 6);
		if (!toTry.length) {
			toTry.push({ id: 'megaplay', type: 'sub', name: 'HD-1' });
		}

		await Promise.all(
			toTry.map(async (srv) => {
				try {
					const path = `/sanka-en/stream/${encodeURIComponent(slug)}?ep=${ep}&server=${encodeURIComponent(srv.id)}&type=${encodeURIComponent(srv.type || 'sub')}`;
					const st = await this.getJson(path);
					const data = st?.data || st || {};
					const labelBase = `${srv.name}${srv.type ? ` (${srv.type})` : ''}`;

					if (data.url) {
						push(labelBase, data.url);
					}

					if (Array.isArray(data.alts)) {
						for (let i = 0; i < data.alts.length; i++) {
							const alt = data.alts[i];
							if (typeof alt === 'string' && alt) {
								push(`${labelBase} alt${i + 1}`, alt, 'hls');
							}
						}
					}

					if (Array.isArray(data.levels)) {
						for (const lv of data.levels) {
							const lurl = lv?.url || lv?.file;
							if (lurl) {
								push(`${labelBase} ${lv.label || ''}`.trim(), lurl, 'hls');
							}
							if (Array.isArray(lv?.alts)) {
								for (const a of lv.alts) {
									if (typeof a === 'string') push(`${labelBase} ${lv.label || ''}`.trim(), a, 'hls');
								}
							}
						}
					}
				} catch {
					/* skip server */
				}
			})
		);

		try {
			const dj = await this.getJson(
				`/sanka-en/download/${encodeURIComponent(slug)}?ep=${ep}`
			);
			const list = dj?.data?.list || [];
			if (Array.isArray(list)) {
				for (const item of list) {
					const url = item?.url || item?.link || item?.href;
					if (!url) continue;
					const label = String(item.label || item.name || 'Download');
					const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(url);
					push(label, url, isDirect ? 'mp4' : 'download');
				}
			}
		} catch {
			/* ignore */
		}

		push('Sakunime Page', `/watch/hid~${slug}~${ep}~${ep}`, 'embed');

		return streams;
	}
}
