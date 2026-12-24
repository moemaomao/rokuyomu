/**
 * 123MoviesPlay (123moviesplay.one) — Movie & Series
 *
 * Data source: TMDB API (same key the site embeds client-side)
 * Latest     : trending movie/tv day + now_playing (mixed, ~24)
 * Search     : TMDB multi search
 * Detail     : TMDB movie/{id} or tv/{id} (+ credits)
 * Streams    : iframe embeds (vidlink, vidcore, vidfast, vidsrc, 2embed, vsembed)
 *              movie: {base}{tmdbId}
 *              tv:    {base}{tmdbId}/{season}/{episode}
 *
 * Site URL pattern: /movie/{slug}-{encodedId} | /series/{slug}-{encodedId}
 * Encoded ID map: 0m 1i 2 3g 4 7 5l 6b 7u 8 4 9 3
 *
 * Cloudflare may appear → fetchWithCf for site pages; TMDB uses plain fetch.
 */

import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://123moviesplay.one';
const SOURCE_ID = 'movies123play';
const SOURCE_NAME = '123MoviesPlay';
const PAGE_SIZE = 24;

const TMDB = 'https://api.themoviedb.org/3';
const TMDB_KEY = '31eb6ae13f030d2e334cdd978cfc72b7';
const IMG = 'https://image.tmdb.org/t/p';
const IMG_PROXY = 'https://i0.wp.com/image.tmdb.org/t/p';

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const TMDB_ID_ENCODE_MAP: Record<string, string> = {
	'0': 'm',
	'1': 'i',
	'2': '2',
	'3': 'g',
	'4': '7',
	'5': 'l',
	'6': 'b',
	'7': 'u',
	'8': '4',
	'9': '3'
};

const TMDB_ID_DECODE_MAP: Record<string, string> = Object.fromEntries(
	Object.entries(TMDB_ID_ENCODE_MAP).map(([d, c]) => [c, d])
);

type MediaKind = 'movie' | 'tv';

interface ParsedId {
	kind: MediaKind;
	tmdbId: string;
	season?: number;
	episode?: number;
}

const PLAYER_SERVERS: Array<{
	id: string;
	name: string;
	movie: string;
	tv: string;
	tvStyle?: 'slash' | 'dash' | 'query';
	params?: Record<string, string>;
}> = [
	{
		id: '1',
		name: 'Server 1 · VidLink',
		movie: 'https://vidlink.pro/movie/',
		tv: 'https://vidlink.pro/tv/',
		tvStyle: 'slash',
		params: {}
	},
	{
		id: '2',
		name: 'Server 2 · VidFast',
		movie: 'https://vidfast.vc/movie/',
		tv: 'https://vidfast.vc/tv/',
		tvStyle: 'slash',
		params: { autoPlay: 'true', sub: 'en' }
	},
	{
		id: '3',
		name: 'Server 3 · VidCore',
		movie: 'https://vidcore.io/movie/',
		tv: 'https://vidcore.io/tv/',
		tvStyle: 'slash',
		params: { autoPlay: 'true', sub: 'en' }
	},
	{
		id: '4',
		name: 'Server 4 · VidSrc',
		movie: 'https://vidsrc.pm/embed/movie/',
		tv: 'https://vidsrc.pm/embed/tv/',
		tvStyle: 'slash',
		params: {}
	},
	{
		id: '5',
		name: 'Server 5 · 2Embed',
		movie: 'https://www.2embed.cc/embed/',
		tv: 'https://www.2embed.cc/embedtv/',
		tvStyle: 'query',
		params: {}
	},
	{
		id: '6',
		name: 'Server 6 · VSEmbed',
		movie: 'https://vsembed.ru/embed/movie/',
		tv: 'https://vsembed.ru/embed/tv/',
		tvStyle: 'slash',
		params: { autoplay: '1', ds_lang: 'en' }
	}
];

function encodeTmdbId(id: string | number): string {
	const value = String(id ?? '').trim();
	if (!/^\d+$/.test(value)) return value;
	const encoded = [...value].map((d) => TMDB_ID_ENCODE_MAP[d] ?? d).join('');
	return /^\d+$/.test(encoded) ? `x${encoded}` : encoded;
}

function decodeTmdbId(encodedId: string): string {
	let value = String(encodedId ?? '').trim();
	if (!value) return '';
	if (value.startsWith('x') && /^\d+$/.test(value.slice(1))) {
		value = value.slice(1);
	}
	if (/^\d+$/.test(value)) return value;
	const decoded = [...value]
		.map((c) => TMDB_ID_DECODE_MAP[c])
		.join('');
	return /^\d+$/.test(decoded) ? decoded : '';
}

function createSlug(value: string): string {
	return String(value || '')
		.trim()
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/&/g, '-and-')
		.replace(/['"]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

function posterUrl(path: string | null | undefined, size = 'w500'): string | undefined {
	if (!path) return undefined;
	if (path.startsWith('http')) return path;
	return `${IMG_PROXY}/${size}${path}`;
}

function parseId(id: string): ParsedId | null {
	let s = String(id || '').trim();
	if (!s) return null;
	if (s.startsWith('http')) {
		try {
			s = new URL(s).pathname.replace(/^\/+|\/+$/g, '');
		} catch {
			return null;
		}
	}
	s = s.replace(/^\/+|\/+$/g, '');

	const ep = s.match(/^(?:tv|series)\/(\d+)\/s(\d+)e(\d+)$/i);
	if (ep) {
		return {
			kind: 'tv',
			tmdbId: ep[1],
			season: parseInt(ep[2], 10),
			episode: parseInt(ep[3], 10)
		};
	}

	const plain = s.match(/^(movie|tv|series)\/(\d+)$/i);
	if (plain) {
		return {
			kind: plain[1].toLowerCase() === 'movie' ? 'movie' : 'tv',
			tmdbId: plain[2]
		};
	}

	const path = s.match(/^(movie|tv|series)\/(.+)$/i);
	if (path) {
		const kind: MediaKind = path[1].toLowerCase() === 'movie' ? 'movie' : 'tv';
		const rest = path[2];
		const parts = rest.split('-');
		const last = parts[parts.length - 1];
		const decoded = decodeTmdbId(last);
		if (decoded) return { kind, tmdbId: decoded };
		if (/^\d+$/.test(last)) return { kind, tmdbId: last };
	}

	if (/^\d+$/.test(s)) return { kind: 'movie', tmdbId: s };

	return null;
}

function toInternalId(kind: MediaKind, tmdbId: string | number, season?: number, episode?: number): string {
	const base = `${kind}/${tmdbId}`;
	if (kind === 'tv' && season != null && episode != null) {
		return `${base}/s${season}e${episode}`;
	}
	return base;
}

async function tmdbJson(path: string): Promise<any> {
	const sep = path.includes('?') ? '&' : '?';
	const url = `${TMDB}${path}${sep}api_key=${TMDB_KEY}&language=en-US`;
	const res = await fetch(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'application/json'
		}
	});
	if (!res.ok) throw new Error(`TMDB ${res.status}: ${path}`);
	return res.json();
}

function mapTmdbItem(item: any, forceKind?: MediaKind): MovieTitle | null {
	const mediaType = (forceKind || item.media_type || 'movie') as string;
	if (mediaType === 'person') return null;
	const kind: MediaKind = mediaType === 'tv' ? 'tv' : 'movie';
	const tmdbId = String(item.id || '');
	if (!tmdbId) return null;

	const title = (
		item.title ||
		item.name ||
		item.original_title ||
		item.original_name ||
		''
	).trim();
	if (!title) return null;

	const date = item.release_date || item.first_air_date || '';
	const year = date ? parseInt(String(date).slice(0, 4), 10) : undefined;
	const rating =
		Number(item.vote_average) > 0 ? Math.round(Number(item.vote_average) * 10) / 10 : undefined;

	const genres = Array.isArray(item.genre_ids)
		? undefined
		: Array.isArray(item.genres)
			? item.genres.map((g: any) => g.name).filter(Boolean)
			: undefined;

	return {
		id: toInternalId(kind, tmdbId),
		sourceId: SOURCE_ID,
		kind: 'movie',
		title,
		cover: posterUrl(item.poster_path),
		banner: posterUrl(item.backdrop_path, 'w1280'),
		year: Number.isFinite(year as number) ? year : undefined,
		rating,
		status: kind === 'tv' ? 'ongoing' : 'released',
		contentType: kind === 'tv' ? 'series' : 'movie',
		lang: 'en',
		totalEpisodes: kind === 'tv' ? item.number_of_episodes || item.episode_count : undefined,
		description: item.overview || undefined,
		genres
	};
}

async function attachSeriesEpisodeCounts(items: MovieTitle[]): Promise<MovieTitle[]> {
	return Promise.all(
		items.map(async (item) => {
			const tmdbId =
				item.contentType === 'series' && !item.totalEpisodes
					? item.id.match(/^tv\/(\d+)$/)?.[1]
					: undefined;
			if (!tmdbId) return item;

			try {
				const details = await tmdbJson(`/tv/${tmdbId}`);
				const count = Number(details.number_of_episodes);
				return Number.isFinite(count) && count > 0
					? { ...item, totalEpisodes: count }
					: item;
			} catch (error) {
				console.warn(`[${SOURCE_ID}] could not load episode count for tv/${tmdbId}`, error);
				return item;
			}
		})
	);
}

function buildPlayerUrl(
	server: (typeof PLAYER_SERVERS)[number],
	kind: MediaKind,
	tmdbId: string,
	season = 1,
	episode = 1
): string {
	let base: string;

	if (kind === 'tv') {
		if (server.tvStyle === 'query') {
			base = `${server.tv}${tmdbId}&s=${season}&e=${episode}`;
		} else if (server.tvStyle === 'dash') {
			base = `${server.tv}${tmdbId}/${season}-${episode}`;
		} else {
			base = `${server.tv}${tmdbId}/${season}/${episode}`;
		}
	} else {
		base = `${server.movie}${tmdbId}`;
	}

	const params = server.params || {};
	if (!Object.keys(params).length) return base;

	try {
		const u = new URL(base);
		for (const [k, v] of Object.entries(params)) {
			u.searchParams.set(k, v);
		}
		return u.toString();
	} catch {
		const qs = Object.entries(params)
			.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
			.join('&');
		return `${base}${base.includes('?') || base.includes('&s=') ? '&' : '?'}${qs}`;
	}
}

function streamsFor(kind: MediaKind, tmdbId: string, season?: number, episode?: number): MovieStream[] {
	const s = season ?? 1;
	const e = episode ?? 1;
	return PLAYER_SERVERS.map((server) => ({
		serverId: server.id,
		serverName: server.name,
		type: 'sub' as const,
		url: buildPlayerUrl(server, kind, tmdbId, s, e),
		embedUrl: buildPlayerUrl(server, kind, tmdbId, s, e)
	}));
}

function serversFor(): MovieServer[] {
	return PLAYER_SERVERS.map((s) => ({
		id: s.id,
		name: s.name,
		supportsDub: false
	}));
}

export class Movies123PlaySource implements IMovieSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	baseUrl = BASE;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		try {
			if (p === 1) {
				const [trendMovies, trendTv, nowPlaying] = await Promise.all([
					tmdbJson('/trending/movie/day'),
					tmdbJson('/trending/tv/day'),
					tmdbJson('/movie/now_playing?page=1')
				]);
				const merged: MovieTitle[] = [];
				const seen = new Set<string>();
				const push = (item: any, kind?: MediaKind) => {
					const mapped = mapTmdbItem(item, kind);
					if (!mapped || seen.has(mapped.id)) return;
					seen.add(mapped.id);
					merged.push(mapped);
				};
				const movies = nowPlaying.results || trendMovies.results || [];
				const series = trendTv.results || [];
				const max = Math.max(movies.length, series.length);
				for (let i = 0; i < max && merged.length < PAGE_SIZE; i++) {
					if (movies[i]) push(movies[i], 'movie');
					if (series[i] && merged.length < PAGE_SIZE) push(series[i], 'tv');
				}
				return attachSeriesEpisodeCounts(merged.slice(0, PAGE_SIZE));
			}

			const data = await tmdbJson(`/movie/now_playing?page=${p}`);
			return (data.results || [])
				.map((it: any) => mapTmdbItem(it, 'movie'))
				.filter(Boolean)
				.slice(0, PAGE_SIZE) as MovieTitle[];
		} catch {
			return [];
		}
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);
		try {
			const data = await tmdbJson(
				`/search/multi?query=${encodeURIComponent(q)}&page=${p}&include_adult=false`
			);
			const results: MovieTitle[] = [];
			const seen = new Set<string>();
			for (const item of data.results || []) {
				const mapped = mapTmdbItem(item);
				if (!mapped || seen.has(mapped.id)) continue;
				seen.add(mapped.id);
				results.push(mapped);
				if (results.length >= PAGE_SIZE) break;
			}
			return attachSeriesEpisodeCounts(results);
		} catch {
			return [];
		}
	}

	async detail(id: string): Promise<MovieTitle> {
		const parsed = parseId(id);
		if (!parsed) {
			return {
				id: String(id || ''),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: String(id || ''),
				lang: 'en'
			};
		}

		const { kind, tmdbId } = parsed;
		const path =
			kind === 'tv'
				? `/tv/${tmdbId}?append_to_response=credits,external_ids`
				: `/movie/${tmdbId}?append_to_response=credits,external_ids`;

		let data: any;
		try {
			data = await tmdbJson(path);
		} catch {
			return {
				id: toInternalId(kind, tmdbId),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: tmdbId,
				lang: 'en',
				contentType: kind === 'tv' ? 'series' : 'movie'
			};
		}

		const title = (
			data.title ||
			data.name ||
			data.original_title ||
			data.original_name ||
			tmdbId
		).trim();

		const date = data.release_date || data.first_air_date || '';
		const year = date ? parseInt(String(date).slice(0, 4), 10) : undefined;
		const rating =
			Number(data.vote_average) > 0 ? Math.round(Number(data.vote_average) * 10) / 10 : undefined;
		const duration =
			kind === 'movie' && data.runtime
				? Number(data.runtime)
				: kind === 'tv' && Array.isArray(data.episode_run_time) && data.episode_run_time[0]
					? Number(data.episode_run_time[0])
					: undefined;

		const genres = Array.isArray(data.genres)
			? data.genres.map((g: any) => g.name).filter(Boolean)
			: undefined;

		const cast = Array.isArray(data.credits?.cast)
			? data.credits.cast
					.slice(0, 12)
					.map((c: any) => c.name)
					.filter(Boolean)
					.join(', ')
			: undefined;

		const directors = Array.isArray(data.credits?.crew)
			? data.credits.crew
					.filter((c: any) => c.job === 'Director' || c.job === 'Creator')
					.map((c: any) => c.name)
					.filter(Boolean)
			: Array.isArray(data.created_by)
				? data.created_by.map((c: any) => c.name).filter(Boolean)
				: [];

		const country =
			Array.isArray(data.production_countries) && data.production_countries[0]
				? data.production_countries[0].name
				: undefined;

		const imdbId = data.external_ids?.imdb_id || data.imdb_id;
		const imdbUrl = imdbId ? `https://www.imdb.com/title/${imdbId}/` : undefined;

		const season = parsed.season ?? 1;
		const episode = parsed.episode ?? 1;
		const streams = streamsFor(kind, tmdbId, kind === 'tv' ? season : undefined, kind === 'tv' ? episode : undefined);
		const servers = serversFor();

		let episodes: MovieTitle['episodes'];
		if (kind === 'tv') {
			const seasonsCount = Number(data.number_of_seasons) || 0;
			const eps: NonNullable<MovieTitle['episodes']> = [];
			try {
				const seasonNum = parsed.season ?? (seasonsCount > 0 ? 1 : 1);
				const seasonData = await tmdbJson(`/tv/${tmdbId}/season/${seasonNum}`);
				for (const ep of seasonData.episodes || []) {
					const num = Number(ep.episode_number) || 0;
					if (!num) continue;
					eps.push({
						id: toInternalId(kind, tmdbId, seasonNum, num),
						title: ep.name ? `S${seasonNum}E${num} · ${ep.name}` : `S${seasonNum}E${num}`,
						number: num,
						season: seasonNum
					});
				}
			} catch {
				/* ignore */
			}
			if (eps.length) episodes = eps;
		}

		const item: MovieTitle = {
			id: toInternalId(kind, tmdbId, kind === 'tv' ? season : undefined, kind === 'tv' ? episode : undefined),
			sourceId: SOURCE_ID,
			kind: 'movie',
			title,
			cover: posterUrl(data.poster_path),
			banner: posterUrl(data.backdrop_path, 'w1280'),
			year: Number.isFinite(year as number) ? year : undefined,
			rating,
			duration: kind === 'tv' && !parsed.episode ? undefined : duration,
			status: kind === 'tv' ? (data.status || 'ongoing') : 'released',
			contentType: kind === 'tv' ? 'series' : 'movie',
			lang: 'en',
			description: data.overview || undefined,
			genres,
			servers,
			streams,
			episodes,
			totalEpisodes: kind === 'tv' ? data.number_of_episodes : undefined
		};

		if (cast) (item as any).cast = cast;
		if (directors.length) (item as any).director = directors.join(', ');
		if (country) (item as any).country = country;
		if (imdbUrl) (item as any).imdbUrl = imdbUrl;
		if (data.tagline) (item as any).tagline = data.tagline;

		(item as any).sitePath =
			`/${kind === 'tv' ? 'series' : 'movie'}/${createSlug(title)}-${encodeTmdbId(tmdbId)}`;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const parsed = parseId(id);
		if (!parsed) return [];
		return streamsFor(
			parsed.kind,
			parsed.tmdbId,
			parsed.season ?? 1,
			parsed.episode ?? 1
		);
	}
}

export default Movies123PlaySource;
export const movies123playSource = new Movies123PlaySource();
