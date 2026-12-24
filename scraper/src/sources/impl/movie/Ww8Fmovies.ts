/**
 * WW8 Fmovies (ww8-fmovies.com) — Movie & Series
 *
 * Site is a Gatsby SPA: listing/detail data comes from TMDB-compatible API
 * (api.tmdb.org / mirrors), streams are third-party embed players (vidsrc, etc.).
 *
 * Latest  : mix trending movies + trending TV (~24 titles), page via TMDB page
 * Search  : /search/multi
 * Detail  : /movie/{id} or /tv/{id}
 * Episode : /tv/{id}/season/{n} → streams with season+episode embeds
 * Streams : third-party embed URLs (same list as site movie-details / series-details)
 * Downloads: none (embed-only hosts)
 *
 * Homepage target: 24 mixed titles. Episode badge for TV.
 * Use fetchWithCf in case a mirror is CF-protected.
 */

import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieEpisode,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://ww8-fmovies.com';
const SOURCE_ID = 'ww8fmovies';
const SOURCE_NAME = 'WW8 Fmovies';
const PAGE_SIZE = 24;

const TMDB_KEY = '484366b7235bc8db84aba0f9e3b1bec6';
const TMDB_BASES = [
	'https://api.tmdb.org/3',
	'https://db.videasy.net/3',
	'https://jumpfreedom.com/3'
];
const IMG = 'https://image.tmdb.org/t/p';

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const MOVIE_EMBEDS: Array<{ id: string; name: string; url: (id: string) => string }> = [
	{ id: 'vidup', name: 'VidUp', url: (id) => `https://vidup.to/movie/${id}?autoPlay=true` },
	{ id: 'vidfast', name: 'VidFast', url: (id) => `https://vidfast.pro/movie/${id}?autoPlay=true` },
	{ id: 'vidsrc-mov', name: 'Vidsrc.mov', url: (id) => `https://vidsrc.mov/embed/movie/${id}` },
	{ id: 'vidlink', name: 'VidLink', url: (id) => `https://vidlink.pro/movie/${id}?autoplay=true&title=true` },
	{ id: 'vidnest', name: 'VidNest', url: (id) => `https://vidnest.fun/movie/${id}` },
	{ id: 'videasy', name: 'Videasy', url: (id) => `https://player.videasy.net/movie/${id}` },
	{ id: 'vidking', name: 'VidKing', url: (id) => `https://www.vidking.net/embed/movie/${id}` },
	{ id: 'smashy', name: 'SmashyStream', url: (id) => `https://player.smashystream.com/movie/${id}` },
	{ id: 'vidsrc-me', name: 'Vidsrc.me', url: (id) => `https://vidsrc.me/embed/movie?tmdb=${id}` },
	{ id: 'vidsrc-cc', name: 'Vidsrc.cc', url: (id) => `https://vidsrc.cc/v2/embed/movie/${id}` },
	{ id: 'autoembed', name: 'AutoEmbed', url: (id) => `https://test.autoembed.cc/embed/movie/${id}` },
	{ id: 'rivestream', name: 'RiveStream', url: (id) => `https://rivestream.org/embed?type=movie&id=${id}` }
];

const TV_EMBEDS: Array<{
	id: string;
	name: string;
	url: (id: string, s: number, e: number) => string;
}> = [
	{ id: 'vidup', name: 'VidUp', url: (id, s, e) => `https://vidup.to/tv/${id}/${s}/${e}?autoPlay=true` },
	{ id: 'vidfast', name: 'VidFast', url: (id, s, e) => `https://vidfast.pro/tv/${id}/${s}/${e}?autoPlay=true` },
	{ id: 'vidsrc-mov', name: 'Vidsrc.mov', url: (id, s, e) => `https://vidsrc.mov/embed/tv/${id}/${s}/${e}` },
	{ id: 'vidlink', name: 'VidLink', url: (id, s, e) => `https://vidlink.pro/tv/${id}/${s}/${e}?autoplay=true&title=true` },
	{ id: 'vidnest', name: 'VidNest', url: (id, s, e) => `https://vidnest.fun/tv/${id}/${s}/${e}` },
	{ id: 'videasy', name: 'Videasy', url: (id, s, e) => `https://player.videasy.net/tv/${id}/${s}/${e}` },
	{ id: 'vidking', name: 'VidKing', url: (id, s, e) => `https://www.vidking.net/embed/tv/${id}/${s}/${e}` },
	{ id: 'smashy', name: 'SmashyStream', url: (id, s, e) => `https://player.smashystream.com/tv/${id}/${s}/${e}` },
	{ id: 'vidsrc-me', name: 'Vidsrc.me', url: (id, s, e) => `https://vidsrc.me/embed/tv?tmdb=${id}&season=${s}&episode=${e}` },
	{ id: 'vidsrc-cc', name: 'Vidsrc.cc', url: (id, s, e) => `https://vidsrc.cc/v2/embed/tv/${id}/${s}/${e}` },
	{ id: 'autoembed', name: 'AutoEmbed', url: (id, s, e) => `https://test.autoembed.cc/embed/tv/${id}/${s}/${e}` },
	{
		id: 'rivestream',
		name: 'RiveStream',
		url: (id, s, e) => `https://rivestream.org/embed?type=tv&id=${id}&season=${s}&episode=${e}`
	}
];

function posterUrl(path?: string | null, size = 'w500'): string | undefined {
	if (!path) return undefined;
	if (path.startsWith('http')) return path;
	return `${IMG}/${size}${path}`;
}

function cleanId(id: string): string {
	let s = String(id || '').trim();
	if (!s) return '';
	if (s.startsWith('http')) {
		try {
			s = new URL(s).pathname;
		} catch {
			/* ignore */
		}
	}
	s = s.replace(/^\/+|\/+$/g, '');
	const m = s.match(/^(movie|tv)\/(\d+)(?:\/s(\d+)e(\d+))?$/i);
	if (m) {
		if (m[3] && m[4]) return `tv/${m[2]}/s${m[3]}e${m[4]}`;
		return `${m[1].toLowerCase()}/${m[2]}`;
	}
	if (/^\d+$/.test(s)) return `movie/${s}`;
	return s;
}

function parseId(id: string): {
	kind: 'movie' | 'tv';
	tmdbId: string;
	season?: number;
	episode?: number;
} | null {
	const s = cleanId(id);
	const ep = s.match(/^tv\/(\d+)\/s(\d+)e(\d+)$/i);
	if (ep) {
		return {
			kind: 'tv',
			tmdbId: ep[1],
			season: parseInt(ep[2], 10),
			episode: parseInt(ep[3], 10)
		};
	}
	const m = s.match(/^(movie|tv)\/(\d+)$/i);
	if (m) return { kind: m[1].toLowerCase() as 'movie' | 'tv', tmdbId: m[2] };
	return null;
}

async function tmdbGet<T = any>(path: string): Promise<T> {
	const qs = path.includes('?') ? '&' : '?';
	const suffix = path.includes('api_key=') ? path : `${path}${qs}api_key=${TMDB_KEY}`;
	let lastErr: unknown;

	for (const base of TMDB_BASES) {
		const url = `${base}${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
		try {
			const res = await fetchWithCf(url, {
				headers: {
					'User-Agent': UA,
					Accept: 'application/json',
					Referer: `${BASE}/`
				}
			});
			const text =
				typeof res === 'string' ? res : await (res as Response).text?.() ?? String(res);
			const data = JSON.parse(text);
			if (data && (data.status_code === 7 || data.success === false)) {
				throw new Error(data.status_message || 'TMDB error');
			}
			return data as T;
		} catch (e) {
			lastErr = e;
			console.warn(`[Ww8Fmovies] API ${base} failed, trying next…`, e);
		}
	}
	throw lastErr || new Error('All TMDB bases failed');
}

function mapResult(item: any): MovieTitle | null {
	if (!item) return null;
	const media = (item.media_type || (item.title ? 'movie' : 'tv')) as string;
	if (media !== 'movie' && media !== 'tv') return null;
	if (item.adult) return null;

	const tmdbId = String(item.id);
	const isTv = media === 'tv';
	const title = (isTv ? item.name || item.original_name : item.title || item.original_title) || '';
	if (!title) return null;

	const yearStr = isTv ? item.first_air_date : item.release_date;
	const year = yearStr ? parseInt(String(yearStr).slice(0, 4), 10) : undefined;
	const rating =
		typeof item.vote_average === 'number' && item.vote_average > 0
			? Math.round(item.vote_average * 10) / 10
			: undefined;

	const out: MovieTitle = {
		id: isTv ? `tv/${tmdbId}` : `movie/${tmdbId}`,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: String(title).trim(),
		cover: posterUrl(item.poster_path),
		year: year && year >= 1900 && year <= 2099 ? year : undefined,
		rating,
		lang: 'en',
		totalEpisodes: isTv ? item.number_of_episodes || item.episode_count : undefined,
		status: isTv ? 'ongoing' : 'released'
	};

	if (isTv) {
		out.contentType = 'series';
		out.episodeBadge = 'SERIE';
	} else {
		out.contentType = 'movie';
	}

	return out;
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
				const details = await tmdbGet<any>(`/tv/${tmdbId}?language=en-US`);
				const count = Number(details.number_of_episodes);
				return Number.isFinite(count) && count > 0
					? { ...item, totalEpisodes: count, episodeBadge: `Eps ${count}` }
					: item;
			} catch (error) {
				console.warn(`[Ww8Fmovies] could not load episode count for tv/${tmdbId}`, error);
				return item;
			}
		})
	);
}

function movieStreams(tmdbId: string): MovieStream[] {
	return MOVIE_EMBEDS.map((e) => {
		const url = e.url(tmdbId);
		return {
			serverId: e.id,
			serverName: e.name,
			type: 'sub' as const,
			url,
			embedUrl: url
		};
	});
}

function tvStreams(tmdbId: string, season: number, episode: number): MovieStream[] {
	return TV_EMBEDS.map((e) => {
		const url = e.url(tmdbId, season, episode);
		return {
			serverId: e.id,
			serverName: e.name,
			type: 'sub' as const,
			url,
			embedUrl: url
		};
	});
}

class Ww8FmoviesSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		const [movies, tv] = await Promise.all([
			tmdbGet<{ results?: any[] }>(`/trending/movie/day?page=${p}`),
			tmdbGet<{ results?: any[] }>(`/trending/tv/day?page=${p}`)
		]);

		const merged: MovieTitle[] = [];
		const seen = new Set<string>();
		const mList = movies.results || [];
		const tList = tv.results || [];
		const max = Math.max(mList.length, tList.length);

		for (let i = 0; i < max && merged.length < PAGE_SIZE; i++) {
			if (i < mList.length) {
				const item = mapResult({ ...mList[i], media_type: 'movie' });
				if (item && !seen.has(item.id)) {
					seen.add(item.id);
					merged.push(item);
				}
			}
			if (merged.length >= PAGE_SIZE) break;
			if (i < tList.length) {
				const item = mapResult({ ...tList[i], media_type: 'tv' });
				if (item && !seen.has(item.id)) {
					seen.add(item.id);
					merged.push(item);
				}
			}
		}

		return attachSeriesEpisodeCounts(merged.slice(0, PAGE_SIZE));
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);
		const data = await tmdbGet<{ results?: any[] }>(
			`/search/multi?query=${encodeURIComponent(q)}&page=${p}&include_adult=false`
		);
		const out: MovieTitle[] = [];
		const seen = new Set<string>();
		for (const r of data.results || []) {
			const item = mapResult(r);
			if (!item || seen.has(item.id)) continue;
			seen.add(item.id);
			out.push(item);
			if (out.length >= PAGE_SIZE) break;
		}
		return attachSeriesEpisodeCounts(out);
	}

	async detail(id: string): Promise<MovieTitle> {
		const parsed = parseId(id);
		if (!parsed) {
			return {
				id: String(id),
				sourceId: SOURCE_ID,
				kind: 'movie',
				title: String(id),
				lang: 'en'
			};
		}

		if (parsed.kind === 'tv' && parsed.season != null && parsed.episode != null) {
			const show = await tmdbGet<any>(`/tv/${parsed.tmdbId}?language=en-US`);
			const streams = tvStreams(parsed.tmdbId, parsed.season, parsed.episode);
			const servers: MovieServer[] = streams.map((s) => ({
				id: s.serverId,
				name: s.serverName,
				supportsDub: false
			}));
			const title = show.name || show.original_name || `TV ${parsed.tmdbId}`;
			return {
				id: cleanId(id),
				sourceId: SOURCE_ID,
				kind: 'movie',
				contentType: 'series',
				lang: 'en',
				title: `${title} S${parsed.season}E${parsed.episode}`,
				cover: posterUrl(show.poster_path),
				description: show.overview || undefined,
				year: show.first_air_date
					? parseInt(String(show.first_air_date).slice(0, 4), 10)
					: undefined,
				status: 'ongoing',
				episodeBadge: `S${parsed.season}E${parsed.episode}`,
				servers,
				streams
			};
		}

		if (parsed.kind === 'movie') {
			const data = await tmdbGet<any>(
				`/movie/${parsed.tmdbId}?language=en-US&append_to_response=credits`
			);
			const streams = movieStreams(parsed.tmdbId);
			const servers: MovieServer[] = streams.map((s) => ({
				id: s.serverId,
				name: s.serverName,
				supportsDub: false
			}));
			const genres = (data.genres || []).map((g: any) => g.name).filter(Boolean);
			const year = data.release_date
				? parseInt(String(data.release_date).slice(0, 4), 10)
				: undefined;
			const item: MovieTitle = {
				id: `movie/${parsed.tmdbId}`,
				sourceId: SOURCE_ID,
				kind: 'movie',
				contentType: 'movie',
				lang: 'en',
				title: data.title || data.original_title || `Movie ${parsed.tmdbId}`,
				cover: posterUrl(data.poster_path),
				banner: posterUrl(data.backdrop_path, 'w780'),
				description: data.overview || undefined,
				genres: genres.length ? genres : undefined,
				year: year && year >= 1900 && year <= 2099 ? year : undefined,
				status: 'released',
				duration: data.runtime || undefined,
				rating:
					typeof data.vote_average === 'number' && data.vote_average > 0
						? Math.round(data.vote_average * 10) / 10
						: undefined,
				servers,
				streams
			};
			if (data.original_title && data.original_title !== item.title) {
				item.altTitles = [data.original_title];
			}
			if (data.production_companies?.length) {
				(item as any).studio = data.production_companies
					.map((c: any) => c.name)
					.filter(Boolean)
					.join(', ');
			}
			const crew = data.credits?.crew || [];
			const directors = crew
				.filter((c: any) => c.job === 'Director')
				.map((c: any) => c.name)
				.filter(Boolean);
			if (directors.length) (item as any).director = directors.join(', ');
			const cast = (data.credits?.cast || [])
				.slice(0, 20)
				.map((c: any) => c.name)
				.filter(Boolean);
			if (cast.length) (item as any).cast = cast;
			(item as any).url = `${BASE}/movie-details/?id=${parsed.tmdbId}`;
			return item;
		}

		const data = await tmdbGet<any>(
			`/tv/${parsed.tmdbId}?language=en-US&append_to_response=credits`
		);
		const episodes: MovieEpisode[] = [];
		const seasons = data.seasons || [];
		for (const season of seasons) {
			const sn = season.season_number;
			if (sn == null || sn < 1) continue;
			if (episodes.length > 400) break;
			try {
				const seasonData = await tmdbGet<any>(`/tv/${parsed.tmdbId}/season/${sn}`);
				for (const ep of seasonData.episodes || []) {
					const en = ep.episode_number;
					if (en == null) continue;
					episodes.push({
						id: `tv/${parsed.tmdbId}/s${sn}e${en}`,
						title: ep.name || `Episode ${en}`,
						number: en,
						season: sn,
						episodeId: `tv/${parsed.tmdbId}/s${sn}e${en}`
					});
				}
			} catch (e) {
				console.warn(`[Ww8Fmovies] season ${sn} failed:`, e);
			}
		}

		const genres = (data.genres || []).map((g: any) => g.name).filter(Boolean);
		const year = data.first_air_date
			? parseInt(String(data.first_air_date).slice(0, 4), 10)
			: undefined;

		let streams: MovieStream[] | undefined;
		if (episodes.length) {
			const first = episodes[0];
			streams = tvStreams(parsed.tmdbId, first.season || 1, first.number || 1);
		}

		const item: MovieTitle = {
			id: `tv/${parsed.tmdbId}`,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: 'series',
			lang: 'en',
			title: data.name || data.original_name || `TV ${parsed.tmdbId}`,
			cover: posterUrl(data.poster_path),
			banner: posterUrl(data.backdrop_path, 'w780'),
			description: data.overview || undefined,
			genres: genres.length ? genres : undefined,
			year: year && year >= 1900 && year <= 2099 ? year : undefined,
			status: data.status || 'ongoing',
			rating:
				typeof data.vote_average === 'number' && data.vote_average > 0
					? Math.round(data.vote_average * 10) / 10
					: undefined,
			streams
		};

		if (data.original_name && data.original_name !== item.title) {
			item.altTitles = [data.original_name];
		}
		if (data.networks?.length) {
			(item as any).network = data.networks.map((n: any) => n.name).filter(Boolean).join(', ');
		}
		if (data.production_companies?.length) {
			(item as any).studio = data.production_companies
				.map((c: any) => c.name)
				.filter(Boolean)
				.join(', ');
		}
		const cast = (data.credits?.cast || [])
			.slice(0, 20)
			.map((c: any) => c.name)
			.filter(Boolean);
		if (cast.length) (item as any).cast = cast;

		if (episodes.length) {
			(item as any).episodes = episodes;
			(item as any).totalEpisodes = episodes.length;
			item.episodeBadge = `Eps ${episodes.length}`;
			item.servers = (streams || []).map((s) => ({
				id: s.serverId,
				name: s.serverName,
				supportsDub: false
			}));
		} else {
			item.episodeBadge = 'SERIE';
		}

		(item as any).url = `${BASE}/series-details/?id=${parsed.tmdbId}`;
		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const parsed = parseId(id);
		if (!parsed) return [];

		if (parsed.kind === 'movie') {
			return movieStreams(parsed.tmdbId);
		}

		if (parsed.season != null && parsed.episode != null) {
			return tvStreams(parsed.tmdbId, parsed.season, parsed.episode);
		}

		try {
			const seasonData = await tmdbGet<any>(`/tv/${parsed.tmdbId}/season/1`);
			const ep = (seasonData.episodes || [])[0];
			const en = ep?.episode_number ?? 1;
			return tvStreams(parsed.tmdbId, 1, en);
		} catch {
			return tvStreams(parsed.tmdbId, 1, 1);
		}
	}
}

export const ww8fmoviesSource = new Ww8FmoviesSource();
export default ww8fmoviesSource;
