/**
 * Aniwave.cx — Watch anime HD (sub/dub)
 *
 * Mirrors: aniwave.cx · aniwave.bz · aniwave.biz
 *
 * Latest  : GET /api-proxy/home/recently-updated?lang=all&limit=24
 * Search  : GET /api/search?q={query}
 * Detail  : GET /api-proxy/info/{anilistId}
 * Servers : POST /api/p  (protobuf: animeId, ep, "sub"|"dub")
 * Embed   : https://strm.cx/stream/anilist/{id}/{ep}/{sub|dub}?autoplay=1
 *
 * ID format:
 *   series  : {anilistId}                 e.g. 172192
 *   episode : {anilistId}/ep-{n}          e.g. 172192/ep-1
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
const DEFAULT_BASE = 'https://aniwave.cx';
const STREAM_HOST = 'https://strm.cx';

function encodeVarint(n: number): Uint8Array {
	const out: number[] = [];
	let v = n >>> 0;
	while (v > 0x7f) {
		out.push((v & 0x7f) | 0x80);
		v >>>= 7;
	}
	out.push(v);
	return Uint8Array.from(out);
}

function buildPlayerRequest(animeId: number, ep: number, kind: string): Uint8Array {
	const parts: number[] = [];
	const push = (bytes: Uint8Array | number[]) => {
		for (const b of bytes) parts.push(b);
	};
	push([0x08]);
	push(encodeVarint(animeId));
	push([0x10]);
	push(encodeVarint(ep));
	const kindB = new TextEncoder().encode(kind);
	push([0x1a, kindB.length]);
	push(kindB);
	return Uint8Array.from(parts);
}

function extractUrlsFromProtobuf(buf: Uint8Array): string[] {
	const text = new TextDecoder('latin1').decode(buf);
	const urls: string[] = [];
	const re = /https?:\/\/[^\x00-\x1f"'<>\s]+/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		urls.push(m[0].replace(/[\\]+$/, ''));
	}
	return urls;
}

function pickTitle(t: any): string {
	if (!t) return '';
	if (typeof t === 'string') return t.trim();
	return (
		(t.english || t.romaji || t.native || t.userPreferred || '')
			.toString()
			.trim()
	);
}

export class AniwaveCxSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'aniwavecx';
	name = 'Aniwave.cx';
	baseUrl = DEFAULT_BASE;

	constructor() {
		super();
		this.headers = {
			...this.headers,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
			Accept: 'application/json, text/plain, */*',
			'Accept-Language': 'en-US,en;q=0.9'
		};
	}

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(input: string): string {
		const s = String(input || '').trim();
		if (/^\d+$/.test(s)) return s;
		const m = s.match(/(?:^|\/)(\d+)(?:\/|$)/);
		if (m) return m[1];
		const tail = s.match(/-(\d+)$/);
		if (tail) return tail[1];
		return s.replace(/^\//, '');
	}

	private episodeParts(episodeId: string): { animeId: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(\d+)\/ep-(\d+(?:\.\d+)?)/i);
		if (m) return { animeId: m[1], ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { animeId: this.cleanId(s), ep: m2?.[1] || '' };
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private mapItem(it: any): Anime | null {
		const id = String(it?.id ?? '').trim();
		if (!id) return null;
		const title =
			pickTitle(it.title) ||
			pickTitle(it.name) ||
			`Anime ${id}`;
		const cover = this.absUrl(
			it.poster ||
				it.banner ||
				it.coverImage?.large ||
				it.coverImage?.medium ||
				''
		);
		const latest =
			Number(it.episode ?? it.subCount ?? it.episodes) || undefined;
		const format = (it.format || 'Anime').toString().replace(/_/g, ' ');
		const statusRaw = (it.status || '').toString();
		let status: string | undefined;
		if (/RELEASING|CURRENT|AIRING/i.test(statusRaw)) status = 'Ongoing';
		else if (/FINISHED|COMPLETED/i.test(statusRaw)) status = 'Completed';
		else if (statusRaw) status = statusRaw;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: format || 'Anime',
			status,
			latestEpisode: latest && latest > 0 ? latest : undefined,
			year: it.year || it.startDate?.year || undefined
		};
	}

	private async fetchJsonPath<T = any>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const html = await this.fetchHtml(url);
		try {
			return JSON.parse(html) as T;
		} catch {
			return {} as T;
		}
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const limit = Math.min(48, PER_PAGE * p);
		const data = await this.fetchJsonPath<{
			status?: string;
			items?: any[];
		}>(`/api-proxy/home/recently-updated?lang=all&limit=${limit}`);

		const items = Array.isArray(data?.items) ? data.items : [];
		const mapped = items.map((it) => this.mapItem(it)).filter(Boolean) as Anime[];
		const start = (p - 1) * PER_PAGE;
		return mapped.slice(start, start + PER_PAGE);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const data = await this.fetchJsonPath<{
			status?: string;
			results?: any[];
		}>(`/api/search?q=${encodeURIComponent(q)}`);

		const results = Array.isArray(data?.results) ? data.results : [];
		const mapped = results.map((it) => this.mapItem(it)).filter(Boolean) as Anime[];
		const p = Math.max(1, Number(opts?.page) || 1);
		const start = (p - 1) * PER_PAGE;
		return mapped.slice(start, start + PER_PAGE);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const data = await this.fetchJsonPath<{ status?: string; data?: any }>(
			`/api-proxy/info/${id}`
		);
		const d = data?.data || {};
		const title =
			pickTitle(d.title) ||
			`Anime ${id}`;
		const cover = this.absUrl(d.poster || d.banner || '');
		const description = (d.synopsis || d.description || '')
			.toString()
			.replace(/\s+/g, ' ')
			.trim();

		const genres: string[] = Array.isArray(d.genres)
			? d.genres.map((g: any) => String(g).trim()).filter(Boolean)
			: [];
		const studios: string[] = Array.isArray(d.studios)
			? d.studios
					.map((s: any) => (typeof s === 'string' ? s : s?.name || ''))
					.filter(Boolean)
			: [];

		let status: string | undefined;
		const st = (d.status || '').toString();
		if (/RELEASING|CURRENT|AIRING/i.test(st)) status = 'Ongoing';
		else if (/FINISHED|COMPLETED/i.test(st)) status = 'Completed';
		else if (st) status = st;

		const episodes: AnimeEpisode[] = [];
		const epList = Array.isArray(d.episodes) ? d.episodes : [];
		for (const ep of epList) {
			const num = Number(ep.episodeNumber ?? ep.number ?? ep.ep);
			if (!Number.isFinite(num) || num <= 0) continue;
			episodes.push({
				id: `${id}/ep-${num}`,
				title: (ep.title || `Episode ${num}`).toString().trim(),
				number: num,
				date: ep.airDate || undefined,
				thumbnail: ep.thumbnail ? this.absUrl(ep.thumbnail) : undefined
			});
		}
		episodes.sort((a, b) => b.number - a.number);

		const totalEpisodes =
			d.episodes != null && !Array.isArray(d.episodes)
				? String(d.episodes)
				: episodes.length
					? String(Math.max(...episodes.map((e) => e.number)))
					: undefined;

		const score =
			d.rating != null
				? String(d.rating)
				: d.averageScore != null
					? String(Number(d.averageScore) / (d.averageScore > 10 ? 10 : 1))
					: undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: (d.format || 'Anime').toString().replace(/_/g, ' '),
			status,
			latestEpisode: episodes[0]?.number,
			description,
			genres,
			studios: studios.length ? studios : undefined,
			totalEpisodes,
			season: d.season || undefined,
			released: d.year ? String(d.year) : undefined,
			score,
			episodes,
			japaneseTitle: d.title?.native || undefined,
			englishTitle: d.title?.english || undefined
		};
	}

	private async fetchPlayerServers(
		animeId: number,
		ep: number,
		kind: 'sub' | 'dub'
	): Promise<{ label: string; url: string }[]> {
		const body = buildPlayerRequest(animeId, ep, kind);
		const url = `${this.baseUrl}/api/p`;
		try {
			const requestBuffer = new ArrayBuffer(body.byteLength);
			new Uint8Array(requestBuffer).set(body);
			const res = await fetch(url, {
				method: 'POST',
				headers: {
					...this.headers,
					'Content-Type': 'application/x-protobuf',
					Accept: '*/*',
					Referer: `${this.baseUrl}/`
				},
				body: requestBuffer
			});
			if (!res.ok) return [];
			const buf = new Uint8Array(await res.arrayBuffer());
			const urls = extractUrlsFromProtobuf(buf);
			const out: { label: string; url: string }[] = [];
			const seen = new Set<string>();
			for (const u of urls) {
				if (!/^https?:\/\//i.test(u) || seen.has(u)) continue;
				seen.add(u);
				out.push({
					label: `${kind.toUpperCase()} · Stream`,
					url: u
				});
			}
			const canonical = `${STREAM_HOST}/stream/anilist/${animeId}/${ep}/${kind}?color=5a2e98&autoplay=1`;
			if (!seen.has(canonical)) {
				out.push({
					label: `${kind.toUpperCase()} · Vidstream`,
					url: canonical
				});
			}
			return out;
		} catch {
			return [
				{
					label: `${kind.toUpperCase()} · Vidstream`,
					url: `${STREAM_HOST}/stream/anilist/${animeId}/${ep}/${kind}?color=5a2e98&autoplay=1`
				}
			];
		}
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { animeId, ep } = this.episodeParts(episodeId);
		const aid = parseInt(animeId, 10);
		const epn = parseFloat(ep);
		if (!Number.isFinite(aid) || !Number.isFinite(epn) || epn <= 0) return [];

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
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const [subServers, dubServers] = await Promise.all([
			this.fetchPlayerServers(aid, Math.floor(epn), 'sub'),
			this.fetchPlayerServers(aid, Math.floor(epn), 'dub')
		]);

		for (const s of subServers) push(s.label, s.url);
		for (const s of dubServers) push(s.label, s.url);

		return streams;
	}
}

export default AniwaveCxSource;
