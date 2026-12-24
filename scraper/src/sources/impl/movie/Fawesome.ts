/**
 * Fawesome TV (fawesome.tv) — Free AVOD movies & TV
 *
 * Backend : https://rapi.ifood.tv (Future Today / ifood.tv IPTV API)
 * Auth    : appId=7 siteId=1285 auth-token=1216525 version=sv6.0
 *           (Android TV / Movies by Fawesome credentials)
 *
 * Latest  : Home rows "New Arrivals" + "Fawesome This Week" + "Best Movies"
 *           recipes.php?searchType=mixedcontent&keys={rowId}&startIndex=
 * Search  : recipes.php?searchType=search&keys={q}&max-results=24
 * Detail  : lookup by node_id via in-memory cache (filled by latest/search)
 *           fallback: scan home rows — NEVER use search(keys=nodeId) (API ignores
 *           numeric ids and returns a fixed default list → same film every time)
 * Streams : item.video_url (HLS) + item.video_flv_url (MP4)
 *           Many titles are Widevine DRM (drm=1); non-DRM play as plain HLS.
 *
 * Web page: /fawesome-topics/{node_id}-{slug}
 * Cover   : CloudFront d8mvsutu6vcns.cloudfront.net
 */

import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://fawesome.tv';
const API = 'https://rapi.ifood.tv';
const SOURCE_ID = 'fawesome';
const SOURCE_NAME = 'Fawesome';
const PAGE_SIZE = 24;

const APP_ID = '7';
const SITE_ID = '1285';
const AUTH_TOKEN = '1216525';
const API_VERSION = 'sv6.0';
const DEVICE_ID = 'rokuyomu-web-01';

const HOME_ROWS = [
	{ name: 'New Arrivals', keys: '9760' },
	{ name: 'Fawesome This Week', keys: '42401' },
	{ name: 'Best Movies & TV Shows', keys: '8395' },
	{ name: 'Action', keys: '8398' }
];

const UA = 'okhttp/4.9.0';
const itemCache = new Map<string, FaItem>();

interface FaItem {
	id?: string;
	node_id?: number | string;
	title?: string;
	description?: string;
	video_url?: string;
	video_flv_url?: string;
	video_format?: string;
	drm?: number | string;
	runtime?: number | string;
	release_year?: number | string;
	content_genre?: string;
	actors?: string | string[];
	cast?: string | string[];
	directors?: string | string[];
	series_name?: string;
	season?: number | string | null;
	episode?: number | string | null;
	episode_title?: string;
	age_appropriate_rating?: string;
	popularity_rating?: number;
	picture?: string;
	main_picture?: string;
	bg_image_portrait?: string;
	bg_image_landscape?: string;
	hero_image?: string;
	path_alias?: string;
	url?: string;
	actiontype?: string;
	feed_type?: string;
	type?: string;
	item_type?: string;
	cc_path?: string;
	trailer_url?: string;
	[k: string]: any;
}

function qs(extra: Record<string, string | number | undefined> = {}): string {
	const params: Record<string, string> = {
		appId: APP_ID,
		'auth-token': AUTH_TOKEN,
		version: API_VERSION,
		siteId: SITE_ID,
		country: 'US',
		deviceId: DEVICE_ID
	};
	for (const [k, v] of Object.entries(extra)) {
		if (v === undefined || v === null || v === '') continue;
		params[k] = String(v);
	}
	return new URLSearchParams(params).toString();
}

async function apiJson(
	path: string,
	extra: Record<string, string | number | undefined> = {}
): Promise<any> {
	let finalUrl: string;
	if (path.startsWith('http')) {
		finalUrl = path.includes('auth-token=')
			? path
			: `${path}${path.includes('?') ? '&' : '?'}${qs(extra)}`;
	} else {
		const basePath = path.startsWith('/') ? path : `/${path}`;
		finalUrl = `${API}${basePath}${basePath.includes('?') ? '&' : '?'}${qs(extra)}`;
	}

	const res = await fetchWithCf(finalUrl, {
		headers: {
			'User-Agent': UA,
			Accept: 'application/json, */*',
			Referer: `${BASE}/`
		}
	});
	const text =
		typeof res === 'string'
			? res
			: ((await (res as Response).text?.()) ?? String(res));
	try {
		return JSON.parse(text);
	} catch {
		throw new Error(`Fawesome non-JSON: ${finalUrl.slice(0, 120)}`);
	}
}

function asList(raw: any): FaItem[] {
	if (!raw) return [];
	if (Array.isArray(raw)) return raw;
	if (Array.isArray(raw.results)) return raw.results;
	if (raw.feed && Array.isArray(raw.feed.items)) return raw.feed.items;
	if (Array.isArray(raw.items)) return raw.items;
	return [];
}

function nodeId(item: FaItem): string {
	const n = item.node_id ?? item.id;
	return n != null ? String(n) : '';
}

function isPlayable(item: FaItem): boolean {
	const at = String(item.actiontype || item.feed_type || item.type || '').toLowerCase();
	if (at === 'video' || at === 'post') return true;
	if (item.video_url || item.video_flv_url) return true;
	return false;
}

function isSeriesItem(item: FaItem): boolean {
	if (item.series_name) return true;
	if (item.season != null && item.season !== '' && item.episode != null && item.episode !== '') {
		return true;
	}
	const t = String(item.item_type || item.type || '').toLowerCase();
	return t === 'tvshow' || t === 'series' || t === 'episode';
}

function parsePeople(v: string | string[] | null | undefined): string[] {
	if (!v) return [];
	if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
	return String(v)
		.split(/[,|;]/)
		.map((s) => s.trim())
		.filter(Boolean);
}

function parseGenres(g?: string): string[] {
	if (!g) return [];
	return String(g)
		.split(/[,|/]/)
		.map((s) => s.trim())
		.filter(Boolean)
		.filter((s, i, a) => a.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i);
}

function parseYear(item: FaItem): number | undefined {
	const y = parseInt(String(item.release_year || ''), 10);
	if (y >= 1900 && y <= 2099) return y;
	return undefined;
}

function parseDurationMin(item: FaItem): number | undefined {
	const r = parseInt(String(item.runtime || ''), 10);
	if (!r || r <= 0) return undefined;
	return Math.round(r / 60);
}

function coverOf(item: FaItem): string | undefined {
	const u =
		item.bg_image_portrait ||
		item.main_picture ||
		item.picture ||
		item.hero_image ||
		item.bg_image_landscape ||
		'';
	return u && /^https?:\/\//i.test(u) ? u : undefined;
}

function slugify(title: string): string {
	return String(title || '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 80);
}

function cacheItems(items: FaItem[]): void {
	for (const it of items) {
		const id = nodeId(it);
		if (!id) continue;
		if (!isPlayable(it)) continue;
		const prev = itemCache.get(id);
		if (prev && prev.video_url && !it.video_url) continue;
		itemCache.set(id, it);
	}
}

function buildStreams(item: FaItem): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();
	const drm = Number(item.drm) === 1;

	const push = (url: string | undefined, name: string, quality?: string) => {
		if (!url || !/^https?:\/\//i.test(url)) return;
		if (seen.has(url)) return;
		seen.add(url);
		const isHls = /\.m3u8(\?|$)/i.test(url) || /\/stream/i.test(url);
		streams.push({
			serverId: `fa-${streams.length + 1}`,
			serverName: drm ? `${name} (DRM)` : name,
			type: 'sub',
			quality: quality || (isHls ? 'HLS' : 'MP4'),
			url
		});
	};

	push(item.video_url, drm ? 'HLS · Fawesome' : 'HLS · Fawesome', '720p');
	push(item.video_flv_url, 'MP4 · Fawesome', 'HD');
	if (item.trailer_url) push(item.trailer_url, 'Trailer', 'Trailer');

	return streams;
}

function mapItem(item: FaItem): MovieTitle | null {
	const id = nodeId(item);
	if (!id || !item.title) return null;
	if (!isPlayable(item) && !item.video_url && !item.video_flv_url) {
		if (String(item.actiontype || '').toLowerCase() === 'category') return null;
		if (String(item.type || '').toLowerCase() === 'listoflist') return null;
	}

	const series = isSeriesItem(item);
	const genres = parseGenres(item.content_genre);
	const actors = parsePeople(item.actors || item.cast);
	const directors = parsePeople(item.directors);

	const out: MovieTitle = {
		id,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: String(item.title).trim(),
		cover: coverOf(item),
		banner: item.hero_image || item.bg_image_landscape || undefined,
		description: item.description || undefined,
		genres: genres.length ? genres : undefined,
		year: parseYear(item),
		duration: series ? undefined : parseDurationMin(item),
		status: series ? 'ongoing' : 'released',
		contentType: series ? 'series' : 'movie',
		rating: item.popularity_rating ? Number(item.popularity_rating) / 10 : undefined
	};

	if (actors.length) (out as any).cast = actors.slice(0, 15);
	if (directors.length) (out as any).director = directors.join(', ');
	if (item.age_appropriate_rating) (out as any).ratingLabel = item.age_appropriate_rating;
	if (item.series_name) (out as any).seriesName = item.series_name;

	if (series) {
		const s = item.season != null ? Number(item.season) : undefined;
		const e = item.episode != null ? Number(item.episode) : undefined;
		if (s && e) {
			out.episodeBadge = `S${s}E${e}`;
		} else {
			out.episodeBadge = 'SERIE';
		}
	}

	const drm = Number(item.drm) === 1;
	(out as any).drm = drm;
	(out as any).nodeId = id;
	(out as any).url = `${BASE}/fawesome-topics/${id}-${slugify(item.title)}`;

	const streams = buildStreams(item);
	if (streams.length) {
		out.streams = streams;
		out.servers = streams.map((s) => ({
			id: s.serverId,
			name: s.serverName,
			supportsDub: false
		}));
	}

	return out;
}

async function fetchMixedRow(keys: string, startIndex = 0, max = 24): Promise<FaItem[]> {
	const data = await apiJson('/recipes.php', {
		searchType: 'mixedcontent',
		keys,
		startIndex,
		'max-results': max
	});
	const items = asList(data).filter(isPlayable);
	cacheItems(items);
	return items;
}

async function fetchSearch(query: string, max = 24): Promise<FaItem[]> {
	const data = await apiJson('/recipes.php', {
		searchType: 'search',
		keys: query,
		'max-results': max
	});
	const items = asList(data);
	cacheItems(items.filter(isPlayable));
	return items;
}

async function fetchByNodeId(id: string): Promise<FaItem | null> {
	const nid = String(id || '').replace(/[^\d]/g, '');
	if (!nid) return null;

	const cached = itemCache.get(nid);
	if (cached) return cached;

	for (const row of HOME_ROWS) {
		for (let start = 0; start < 120; start += PAGE_SIZE) {
			try {
				const items = await fetchMixedRow(row.keys, start, PAGE_SIZE);
				if (itemCache.has(nid)) return itemCache.get(nid)!;
				if (items.length < PAGE_SIZE) break;
			} catch {
				break;
			}
		}
	}

	return null;
}

function normalizeId(id: string): string {
	return String(id || '')
		.trim()
		.replace(/^.*fawesome-topics\//, '')
		.replace(/-.*$/, '')
		.replace(/[^\d]/g, '');
}

class FawesomeMovieSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		const startIndex = (p - 1) * PAGE_SIZE;
		const out: MovieTitle[] = [];
		const seen = new Set<string>();
		const rows =
			p === 1 ? HOME_ROWS.slice(0, 3) : [HOME_ROWS[(p - 1) % HOME_ROWS.length]];

		for (const r of rows) {
			if (out.length >= PAGE_SIZE) break;
			try {
				const items = await fetchMixedRow(
					r.keys,
					p === 1 ? 0 : startIndex,
					PAGE_SIZE
				);
				for (const it of items) {
					const m = mapItem(it);
					if (!m || seen.has(m.id)) continue;
					seen.add(m.id);
					out.push(m);
					if (out.length >= PAGE_SIZE) break;
				}
			} catch (err) {
				console.warn('[Fawesome] row failed', r.name, err);
			}
		}

		return out.slice(0, PAGE_SIZE);
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		if (/^\d{5,}$/.test(q)) {
			const item = await fetchByNodeId(q);
			const m = item ? mapItem(item) : null;
			return m ? [m] : [];
		}
		const p = Math.max(1, page | 0);
		const max = Math.min(100, p * PAGE_SIZE);
		const items = await fetchSearch(q, max);
		const out: MovieTitle[] = [];
		const seen = new Set<string>();
		for (const it of items) {
			const m = mapItem(it);
			if (!m || seen.has(m.id)) continue;
			seen.add(m.id);
			out.push(m);
		}
		const start = (p - 1) * PAGE_SIZE;
		return out.slice(start, start + PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const rawId = normalizeId(id);
		const item = await fetchByNodeId(rawId || id);
		if (!item) {
			return {
				id: rawId || String(id),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: String(id)
			};
		}

		const mapped = mapItem(item);
		if (!mapped) {
			return {
				id: nodeId(item) || String(id),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: item.title || String(id)
			};
		}

		if (!mapped.streams?.length) {
			const streams = buildStreams(item);
			mapped.streams = streams.length ? streams : undefined;
			mapped.servers = streams.map((s) => ({
				id: s.serverId,
				name: s.serverName,
				supportsDub: false
			}));
		}

		return mapped;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const rawId = normalizeId(id);
		const item = await fetchByNodeId(rawId || id);
		if (!item) return [];
		return buildStreams(item);
	}
}

export const fawesomeSource = new FawesomeMovieSource();
export default fawesomeSource;
