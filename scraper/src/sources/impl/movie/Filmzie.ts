/**
 * Filmzie (filmzie.com) — Legal free AVOD movies
 *
 * Latest  : GET /api/v1/content?limit=24&offset={(page-1)*24}
 * Search  : GET /api/v1/content?keyword={q}&limit=24&offset=…
 * Detail  : GET /content/{sefName} and read its server-rendered APP_STATE
 * Streams : GET /api/v1/video/stream/{mainVideoId}
 *           → HLS (main_720.m3u8) on ahacdn / mediatailor SSAI
 * Cover   : https://img.filmzie.com/cdn/v7/https://d3qxhvuywdalwo.cloudfront.net/{amazonKey}
 * Page    : /content/{sefName}
 *
 * Catalog is mostly MOVIE (indie / documentary / free AVOD). Series rare.
 * No Cloudflare challenge on API; plain fetch is enough (fetchWithCf still ok).
 */

import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://filmzie.com';
const API = `${BASE}/api/v1`;
const SOURCE_ID = 'filmzie';
const SOURCE_NAME = 'Filmzie';
const PAGE_SIZE = 24;
const CF_IMG = 'https://d3qxhvuywdalwo.cloudfront.net';
const IMG_PROXY = 'https://img.filmzie.com/cdn/v7';

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

interface FzImages {
	poster?: { amazonKey?: string; googleKey?: string };
	featured2?: { amazonKey?: string; googleKey?: string };
	[k: string]: any;
}

interface FzItem {
	id: string;
	title: string;
	description?: string;
	duration?: number;
	category?: string[];
	released?: string;
	actors?: string[];
	directors?: string[];
	producers?: string[];
	studio?: string;
	type?: string;
	sefName?: string;
	images?: FzImages;
	mainVideoId?: string;
	videos?: Array<{ id?: string; type?: string }>;
	ratings?: { mpaa?: string; bbfc?: string };
	seasons?: any;
	languages?: string[];
	status?: string;
	comingSoon?: boolean;
}

function posterUrl(images?: FzImages): string | undefined {
	const key =
		images?.poster?.amazonKey ||
		images?.featured2?.amazonKey ||
		'';
	if (!key) return undefined;
	const origin = key.startsWith('http') ? key : `${CF_IMG}/${key.replace(/^\//, '')}`;
	return `${IMG_PROXY}/${origin}?w=500&q=80`;
}

function bannerUrl(images?: FzImages): string | undefined {
	const key = images?.featured2?.amazonKey || images?.poster?.amazonKey || '';
	if (!key) return undefined;
	const origin = key.startsWith('http') ? key : `${CF_IMG}/${key.replace(/^\//, '')}`;
	return `${IMG_PROXY}/${origin}?w=1280&q=80`;
}

function yearFromReleased(released?: string): number | undefined {
	if (!released) return undefined;
	const y = parseInt(String(released).slice(0, 4), 10);
	return y >= 1900 && y <= 2099 ? y : undefined;
}

function mapItem(item: FzItem): MovieTitle | null {
	if (!item?.id || !item.title) return null;
	const sef = item.sefName || item.id;
	const isSeries =
		String(item.type || '').toUpperCase() === 'SERIES' ||
		String(item.type || '').toUpperCase() === 'TV' ||
		!!item.seasons;

	const genres = (item.category || [])
		.map((c) =>
			String(c)
				.replace(/_/g, ' ')
				.replace(/\b\w/g, (ch) => ch.toUpperCase())
		)
		.filter(Boolean);

	const durationMin =
		item.duration && item.duration > 0 ? Math.round(item.duration / 60) : undefined;

	const out: MovieTitle = {
		id: sef,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: item.title.trim(),
		cover: posterUrl(item.images),
		banner: bannerUrl(item.images),
		description: item.description || undefined,
		genres: genres.length ? genres : undefined,
		year: yearFromReleased(item.released),
		duration: isSeries ? undefined : durationMin,
		status: item.comingSoon ? 'upcoming' : isSeries ? 'ongoing' : 'released',
		contentType: isSeries ? 'series' : 'movie'
	};

	if (item.directors?.length) {
		(out as any).director = item.directors.filter(Boolean).join(', ');
	}
	if (item.actors?.length) {
		(out as any).cast = item.actors.filter(Boolean).slice(0, 15);
	}
	if (item.studio) (out as any).studio = item.studio;
	if (item.producers?.filter(Boolean).length) {
		(out as any).producers = item.producers.filter(Boolean).join(', ');
	}
	if (item.ratings?.mpaa) (out as any).ratingLabel = item.ratings.mpaa;
	if (item.mainVideoId) (out as any).mainVideoId = item.mainVideoId;
	(out as any).contentId = item.id;

	return out;
}

async function apiJson(path: string): Promise<any> {
	const url = path.startsWith('http') ? path : `${API}${path.startsWith('/') ? path : `/${path}`}`;
	const res = await fetchWithCf(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'application/json',
			Referer: `${BASE}/home`,
			Origin: BASE
		}
	});
	const text =
		typeof res === 'string' ? res : ((await (res as Response).text?.()) ?? String(res));
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`Filmzie API non-JSON: ${url}`);
	}
}

async function fetchContentList(params: Record<string, string | number>): Promise<{
	items: FzItem[];
	total: number;
}> {
	const qs = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) {
		if (v === undefined || v === null || v === '') continue;
		qs.set(k, String(v));
	}
	const data = await apiJson(`/content?${qs.toString()}`);
	const block = data?.data || {};
	const items: FzItem[] = Array.isArray(block.data) ? block.data : [];
	const total = block.paging?.total ?? items.length;
	return { items, total };
}

async function fetchBySefOrId(id: string): Promise<FzItem | null> {
	const raw = String(id || '').trim().replace(/^\/+|\/+$/g, '');
	if (!raw) return null;
	const normalized = raw.toLowerCase();
	const isObjectId = /^[a-f0-9]{24}$/i.test(raw);
	const findExact = (items: FzItem[]) =>
		items.find(
			(item) =>
				item.sefName?.toLowerCase() === normalized ||
				item.id?.toLowerCase() === normalized
		) || null;

	if (isObjectId) {
		const { items } = await fetchContentList({ id: raw, limit: 5 });
		const exact = findExact(items);
		if (exact) return exact;
	}

	const searchTerms = new Set([
		raw,
		raw.replace(/--/g, ' & ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
	]);
	for (const keyword of searchTerms) {
		const { items } = await fetchContentList({ keyword, limit: PAGE_SIZE });
		const exact = findExact(items);
		if (exact) return exact;
	}

	if (isObjectId) return null;

	const html = await fetchWithCf(`${BASE}/content/${encodeURIComponent(raw)}`, {
		headers: {
			'User-Agent': UA,
			Accept: 'text/html,application/xhtml+xml',
			Referer: `${BASE}/home`
		}
	});
	const stateMatch = html.match(
		/window\['APP_STATE'\]\s*=\s*(\{[\s\S]*?\});\s*\/\/\]\]>/
	);
	if (!stateMatch) return null;

	const state = JSON.parse(stateMatch[1]) as {
		contentPage?: { content?: FzItem; seasons?: any };
	};
	const item = state.contentPage?.content;
	if (!item?.id || item.sefName?.toLowerCase() !== normalized) return null;
	const mainVideoId = item.videos?.find((video) => video.type === 'PAID_CONTENT')?.id;
	return {
		...item,
		mainVideoId: item.mainVideoId || mainVideoId,
		seasons: item.seasons || state.contentPage?.seasons
	};
}

function streamsFromPayload(payload: any, videoId: string): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();
	const data = payload?.data || payload || {};
	const source = data.source || {};

	const push = (url: string, name: string, quality?: string) => {
		if (!url || !/^https?:\/\//i.test(url)) return;
		if (seen.has(url)) return;
		seen.add(url);
		streams.push({
			serverId: `hls-${streams.length + 1}`,
			serverName: name,
			type: 'sub',
			quality: quality || '720p',
			url
		});
	};

	if (source.hlsV2) push(String(source.hlsV2), 'HLS · Filmzie', '720p');

	const list = Array.isArray(source.sources) ? source.sources : [];
	for (const s of list) {
		const file = s?.file || s?.src || s?.url;
		if (file) push(String(file), 'HLS · Source', '720p');
	}

	const ssai = source.sourcesSSAI?.hlsSessionUrl;
	if (ssai) push(String(ssai), 'HLS · SSAI', '720p');

	if (!streams.length && videoId) {
	}

	return streams;
}

class FilmzieMovieSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		const offset = (p - 1) * PAGE_SIZE;
		const { items } = await fetchContentList({
			limit: PAGE_SIZE,
			offset,
			comingSoonSupported: 'true'
		});
		const out: MovieTitle[] = [];
		const seen = new Set<string>();
		for (const it of items) {
			const m = mapItem(it);
			if (!m || seen.has(m.id)) continue;
			seen.add(m.id);
			out.push(m);
		}
		return out;
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);
		const offset = (p - 1) * PAGE_SIZE;
		const { items } = await fetchContentList({
			keyword: q,
			limit: PAGE_SIZE,
			offset
		});
		const out: MovieTitle[] = [];
		const seen = new Set<string>();
		for (const it of items) {
			const m = mapItem(it);
			if (!m || seen.has(m.id)) continue;
			seen.add(m.id);
			out.push(m);
		}
		return out;
	}

	async detail(id: string): Promise<MovieTitle> {
		const item = await fetchBySefOrId(id);
		if (!item) {
			return {
				id: String(id),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: String(id)
			};
		}

		const mapped = mapItem(item)!;
		const videoId = item.mainVideoId;

		let streams: MovieStream[] = [];
		if (videoId) {
			try {
				const payload = await apiJson(`/video/stream/${videoId}`);
				streams = streamsFromPayload(payload, videoId);
			} catch (err) {
				console.warn('[Filmzie] stream fetch failed', videoId, err);
			}
		}

		const servers: MovieServer[] = streams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));

		mapped.servers = servers.length ? servers : undefined;
		mapped.streams = streams.length ? streams : undefined;
		(mapped as any).url = `${BASE}/content/${item.sefName || item.id}`;

		return mapped;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const item = await fetchBySefOrId(id);
		if (!item?.mainVideoId) return [];
		try {
			const payload = await apiJson(`/video/stream/${item.mainVideoId}`);
			return streamsFromPayload(payload, item.mainVideoId);
		} catch {
			return [];
		}
	}
}

export const filmzieSource = new FilmzieMovieSource();
export default filmzieSource;
