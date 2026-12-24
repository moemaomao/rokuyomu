/**
 * Gotaku (gotaku.to)
 *
 * Latest  : GET /api/v1/titles?sort=latest&recent=1&limit=24&page={n}
 * Search  : GET /api/v1/titles?q={q}&limit=24&page={n}
 * Detail  : GET /api/v1/titles/{id}
 * Episodes: GET /api/v1/titles/{id}/episodes?k=11  (AES-GCM + zlib)
 * Streams : GET /api/v1/episodes/{epId}/embed?type=hard_sub|dub&k=11
 *           → { data: { url: "https://gotakuplay.nl/embed/..." } }
 *
 * Crypto (client W7 / W$C / e7X):
 *   magic=11 | iv=bytes[1..13) | ct+tag=bytes[13..)
 *   ikm = W7[1] XOR W7[2]
 *   key = HKDF-SHA256(ikm, salt="", info="api-seal|v1")
 *   AES-256-GCM → zlib inflate → JSON
 *
 * ID: series={id}  episode={id}/ep-{n}
 */

import * as https from 'https';
import * as http from 'http';
import { createDecipheriv, hkdfSync } from 'crypto';
import { inflateSync } from 'zlib';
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
const K_PARAM = 11;
const HKDF_INFO = 'api-seal|v1';

const W7_A = Buffer.from([
	138, 150, 29, 231, 50, 108, 150, 106, 113, 0, 101, 251, 82, 37, 191, 183, 248,
	183, 95, 193, 211, 94, 145, 36, 7, 250, 107, 44, 137, 177, 141, 113
]);
const W7_B = Buffer.from([
	127, 154, 56, 42, 246, 151, 1, 38, 225, 170, 171, 141, 214, 29, 49, 237, 156,
	229, 78, 214, 84, 37, 58, 174, 51, 215, 148, 35, 191, 33, 164, 118
]);

type TitleItem = {
	id: string;
	name?: string;
	name_romaji?: string;
	poster_url?: string;
	banner_url?: string;
	synopsis?: string;
	format?: string;
	year?: number;
	score?: number;
	mal_score?: number;
	status?: string;
	season?: string;
	genres?: Array<{ name?: string } | string>;
	episodes?: { latest_sub?: number; latest_dub?: number; total?: number | null };
	alt_names?: string[];
	studios?: Array<{ name?: string } | string>;
	producers?: Array<{ name?: string } | string>;
	aired?: string;
	duration_minutes?: number;
	source?: string;
};

type EpisodeRow = {
	id?: string;
	number?: number;
	name?: string;
	title?: string;
	sub?: boolean;
	dub?: boolean;
};

export class GotakuSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'gotaku';
	name = 'Gotaku';
	baseUrl = 'https://gotaku.to';

	private aesKey: Buffer | null = null;
	private epMap = new Map<string, Map<number, string>>();

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('/manifest')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private getAesKey(): Buffer {
		if (this.aesKey) return this.aesKey;
		const ikm = Buffer.alloc(32);
		for (let i = 0; i < 32; i++) ikm[i] = W7_A[i] ^ W7_B[i];
		this.aesKey = Buffer.from(
			hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(HKDF_INFO, 'utf8'), 32)
		);
		return this.aesKey;
	}

	private decryptPayload(buf: Buffer): any | null {
		try {
			if (!buf || buf.length < 30 || buf[0] !== K_PARAM) return null;
			const iv = buf.subarray(1, 13);
			const data = buf.subarray(13);
			if (data.length < 16) return null;
			const tag = data.subarray(data.length - 16);
			const ct = data.subarray(0, data.length - 16);
			const decipher = createDecipheriv('aes-256-gcm', this.getAesKey(), iv);
			decipher.setAuthTag(tag);
			const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
			return JSON.parse(inflateSync(pt).toString('utf8'));
		} catch {
			return null;
		}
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

	private fetchBinary(path: string): Promise<Buffer> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		return new Promise((resolve, reject) => {
			const lib = url.startsWith('https') ? https : http;
			const req = lib.get(
				url,
				{
					headers: {
						'User-Agent':
							this.headers?.['User-Agent'] ||
							'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
						Accept: '*/*',
						Referer: `${this.baseUrl}/`,
						Origin: this.baseUrl
					},
					timeout: 30000
				},
				(res) => {
					if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
						this.fetchBinary(res.headers.location).then(resolve, reject);
						return;
					}
					if (res.statusCode && res.statusCode >= 400) {
						reject(new Error(`HTTP ${res.statusCode} ${url}`));
						res.resume();
						return;
					}
					const chunks: Buffer[] = [];
					res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
					res.on('end', () => resolve(Buffer.concat(chunks)));
					res.on('error', reject);
				}
			);
			req.on('error', reject);
			req.on('timeout', () => {
				req.destroy();
				reject(new Error('timeout'));
			});
		});
	}

	private mapTitle(t: TitleItem): Anime | null {
		if (!t?.id) return null;
		const latest =
			t.episodes?.latest_sub || t.episodes?.latest_dub || t.episodes?.total || undefined;
		return {
			id: t.id,
			title: (t.name || t.name_romaji || t.id).trim(),
			cover: t.poster_url || '',
			sourceId: this.id,
			type: t.format,
			...(latest ? { latestEpisode: Number(latest) } : {})
		};
	}

	private async loadEpisodeMap(titleId: string): Promise<Map<number, string>> {
		const cached = this.epMap.get(titleId);
		if (cached && cached.size) return cached;

		const map = new Map<number, string>();
		try {
			const bin = await this.fetchBinary(
				`/api/v1/titles/${encodeURIComponent(titleId)}/episodes?k=${K_PARAM}`
			);
			const parsed = this.decryptPayload(bin);
			const rows: EpisodeRow[] = Array.isArray(parsed)
				? parsed
				: parsed?.data || parsed?.episodes || [];
			for (const row of rows) {
				const n = Number(row.number || 0);
				if (n && row.id) map.set(n, String(row.id));
			}
		} catch {
			/* ignore */
		}
		this.epMap.set(titleId, map);
		return map;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const data = await this.fetchApiJson<{ data?: TitleItem[] }>(
			`/api/v1/titles?sort=latest&recent=1&limit=${PER_PAGE}&page=${p}`
		);
		return (data.data || [])
			.map((t) => this.mapTitle(t))
			.filter((x): x is Anime => !!x);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);
		const data = await this.fetchApiJson<{ data?: TitleItem[] }>(
			`/api/v1/titles?q=${encodeURIComponent(q)}&limit=${PER_PAGE}&page=${p}`
		);
		return (data.data || [])
			.map((t) => this.mapTitle(t))
			.filter((x): x is Anime => !!x);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = String(animeId || '')
			.replace(/^\/+/, '')
			.split('/')[0]
			.split('?')[0];

		const data = await this.fetchApiJson<{ data?: { title?: TitleItem } | TitleItem }>(
			`/api/v1/titles/${encodeURIComponent(id)}`
		);

		const t: TitleItem =
			(data as any)?.data?.title ||
			(data as any)?.data ||
			(data as any)?.title ||
			{};

		if (!t?.id) {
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

		const genres = (t.genres || [])
			.map((g) => (typeof g === 'string' ? g : g?.name || ''))
			.map((s) => s.trim())
			.filter(Boolean);

		const studios = (t.studios || [])
			.map((s) => (typeof s === 'string' ? s : s?.name || ''))
			.map((s) => s.trim())
			.filter(Boolean);

		const producers = (t.producers || [])
			.map((s) => (typeof s === 'string' ? s : s?.name || ''))
			.map((s) => s.trim())
			.filter(Boolean);

		const synonyms = (t.alt_names || []).map((s) => String(s).trim()).filter(Boolean);
		if (t.name_romaji && t.name_romaji !== t.name) synonyms.unshift(t.name_romaji);

		const score =
			t.score != null
				? String(t.score)
				: t.mal_score != null
					? String(t.mal_score)
					: undefined;

		const latestSub = Number(t.episodes?.latest_sub || 0);
		const latestDub = Number(t.episodes?.latest_dub || 0);
		const totalHint = Number(t.episodes?.total || 0);
		const maxEp = Math.max(latestSub, latestDub, totalHint, 0);

		let episodes: AnimeEpisode[] = [];
		try {
			const bin = await this.fetchBinary(
				`/api/v1/titles/${encodeURIComponent(t.id)}/episodes?k=${K_PARAM}`
			);
			const parsed = this.decryptPayload(bin);
			const rows: EpisodeRow[] = Array.isArray(parsed)
				? parsed
				: parsed?.data || parsed?.episodes || [];
			const numMap = new Map<number, string>();
			for (const row of rows) {
				const n = Number(row.number || 0);
				if (!n) continue;
				if (row.id) numMap.set(n, String(row.id));
				episodes.push({
					id: `${t.id}/ep-${n}`,
					title: row.name || row.title || `Episode ${n}`,
					number: n
				});
			}
			episodes.sort((a, b) => a.number - b.number);
			if (numMap.size) this.epMap.set(t.id, numMap);
		} catch {
			/* fall through */
		}

		if (!episodes.length && maxEp > 0) {
			const count = Math.min(maxEp, 2000);
			for (let i = 1; i <= count; i++) {
				episodes.push({ id: `${t.id}/ep-${i}`, title: `Episode ${i}`, number: i });
			}
		}

		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		return {
			id: t.id,
			title: (t.name || t.name_romaji || t.id).trim(),
			cover: t.poster_url || t.banner_url || '',
			sourceId: this.id,
			description: (t.synopsis || '').trim(),
			genres,
			japaneseTitle: t.name_romaji || undefined,
			synonyms: synonyms.length ? synonyms : undefined,
			studios: studios.length ? studios : undefined,
			producers: producers.length ? producers : undefined,
			status: t.status,
			type: t.format,
			score,
			released: t.aired,
			duration: t.duration_minutes ? `${t.duration_minutes} min` : undefined,
			totalEpisodes: totalHint
				? String(totalHint)
				: maxEp
					? String(maxEp)
					: undefined,
			season: t.season,
			sourceMaterial: t.source,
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

		const raw = String(episodeId || '').replace(/^\/+/, '');
		const m = raw.match(/^([^/]+)\/ep-(\d+)/i);
		const titleId = m?.[1] || raw.split('/')[0];
		const epNum = Number(m?.[2] || 1);
		if (!titleId) return out;

		const map = await this.loadEpisodeMap(titleId);
		const epKey = map.get(epNum);
		if (!epKey) return out;

		for (const type of ['hard_sub', 'soft_sub', 'dub'] as const) {
			try {
				const bin = await this.fetchBinary(
					`/api/v1/episodes/${encodeURIComponent(epKey)}/embed?type=${type}&k=${K_PARAM}`
				);
				const parsed = this.decryptPayload(bin);
				if (!parsed) continue;

				const embedUrl =
					parsed?.data?.url ||
					parsed?.url ||
					parsed?.embed ||
					parsed?.embed_url ||
					'';

				if (typeof embedUrl === 'string' && embedUrl.startsWith('http')) {
					if (seen.has(embedUrl)) continue;
					seen.add(embedUrl);

					const label =
						type === 'dub'
							? 'Dub'
							: type === 'soft_sub'
								? 'Soft Sub'
								: 'Hard Sub';

					out.push({
						label,
						url: embedUrl,
						type: this.detectStreamType(embedUrl),
						headers: {
							Referer: 'https://gotakuplay.nl/',
							Origin: 'https://gotakuplay.nl'
						}
					});
				}
			} catch {
				/* type may 404 */
			}
		}

		return out;
	}
}

export default GotakuSource;
