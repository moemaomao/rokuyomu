/**
 * Cineby.movie — Movie & Series
 *
 * Site: https://cineby.movie
 *
 * Catalogue (SSR cards):
 *   Home     : /  (New Movies + New Series rails)
 *   Explore  : /explore/movies | /explore/series
 *   Search   : /search?q=
 *   Detail   : /title/{internalId}-{slug}?dp={dp}
 *   Play     : /play/{internalId}?dp=…  → 302 → /watch-tmdb/{tmdbId}?type=movie|tv&se=&ep=
 *
 * APIs:
 *   GET /x/info?id={internalId}
 *   GET /x/cards?ids=…&dp=…
 *   GET /x/season?id={internalId}&se={season}
 *
 * Streams: iframe embeds from data-embeds on /watch-tmdb/{tmdbId}
 *   (vidgold, moonflix, vidbolt, vidrift, vidly, vumeto, playapi1, …)
 *
 * Cloudflare may appear → use fetchWithCf when needed.
 */

import * as cheerio from 'cheerio';
import { isTag, type Element } from 'domhandler';
import { fetchWithCf } from '../../../fetchWithCf';
import type {
	IMovieSource,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../../sources/types-movie';

const BASE = 'https://cineby.movie';
const SOURCE_ID = 'cinebymovie';
const SOURCE_NAME = 'Cinebymovie';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const FALLBACK_EMBEDS: Array<{ n: number; m: string; t: string; tag: string }> = [
	{
		n: 2,
		m: 'https://player.vidgold.net/embed/movie/{tmdb}',
		t: 'https://player.vidgold.net/embed/tv/{tmdb}/{se}/{ep}',
		tag: 'No pop-ups'
	},
	{
		n: 4,
		m: 'https://vidbolt.xyz/movie/{tmdb}?theme=E50914&autoPlay=true',
		t: 'https://vidbolt.xyz/tv/{tmdb}/{se}/{ep}?theme=E50914&autoPlay=true',
		tag: 'No pop-ups'
	},
	{
		n: 5,
		m: 'https://embed.vidrift.net/embed/movie/{tmdb}?brandColor=e50914',
		t: 'https://embed.vidrift.net/embed/tv/{tmdb}/{se}/{ep}?brandColor=e50914',
		tag: 'No pop-ups'
	},
	{
		n: 6,
		m: 'https://vidly.pro/movie/{tmdb}?color=e50914',
		t: 'https://vidly.pro/tv/{tmdb}/{se}/{ep}?color=e50914',
		tag: 'Backup'
	},
	{
		n: 7,
		m: 'https://vumeto.xyz/embed/movie/{tmdb}',
		t: 'https://vumeto.xyz/embed/tv/{tmdb}/{se}/{ep}',
		tag: 'No pop-ups'
	},
	{
		n: 8,
		m: 'https://playapi1.pages.dev/embed/movie/{tmdb}',
		t: 'https://playapi1.pages.dev/embed/tv/{tmdb}/{se}/{ep}',
		tag: 'Backup'
	},
	{
		n: 3,
		m: 'https://player.moonflix.website/movie/{tmdb}',
		t: 'https://player.moonflix.website/tv/{tmdb}/{se}/{ep}',
		tag: 'Hindi · Multi-audio'
	}
];

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

async function loadHtml(url: string): Promise<cheerio.CheerioAPI> {
	const html = await fetchWithCf(url, {
		headers: {
			Referer: `${BASE}/`,
			'User-Agent': UA,
			'Accept-Language': 'en-US,en;q=0.9',
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
		}
	});
	return cheerio.load(html);
}

async function fetchJson<T = any>(url: string): Promise<T | null> {
	try {
		const raw = await fetchWithCf(url, {
			headers: {
				Referer: `${BASE}/`,
				'User-Agent': UA,
				Accept: 'application/json'
			}
		});
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

function parseId(id: string): {
	internalId: string;
	season?: number;
	episode?: number;
	typeHint?: 'movie' | 'tv';
} {
	let s = String(id || '').trim();
	if (s.startsWith('http')) {
		try {
			s = new URL(s).pathname;
		} catch {
			/* ignore */
		}
	}
	s = s.replace(/^\/+|\/+$/g, '');

	const titleM = s.match(/^(?:title|play)\/(\d+)/);
	if (titleM) s = titleM[1] + s.slice(titleM[0].length).replace(/^[^/]*/, '');

	const typeM = s.match(/^(movie|tv)\/(\d+)(?:\/(\d+)(?:\/(\d+))?)?/);
	if (typeM) {
		return {
			typeHint: typeM[1] as 'movie' | 'tv',
			internalId: typeM[2],
			season: typeM[3] ? parseInt(typeM[3], 10) : undefined,
			episode: typeM[4] ? parseInt(typeM[4], 10) : undefined
		};
	}

	const epM = s.match(/^(\d+)(?:\/s?(\d+)\/e?(\d+))?$/i);
	if (epM) {
		return {
			internalId: epM[1],
			season: epM[2] ? parseInt(epM[2], 10) : undefined,
			episode: epM[3] ? parseInt(epM[3], 10) : undefined
		};
	}

	const bare = s.match(/(\d{6,})/);
	return { internalId: bare ? bare[1] : s };
}

function parseDurationMinutes(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/(\d+)\s*h(?:ours?)?\s*(\d+)?\s*m/i);
	if (hm) return parseInt(hm[1], 10) * 60 + (hm[2] ? parseInt(hm[2], 10) : 0);
	const m = t.match(/(\d+)\s*(?:min|menit|m)\b/i);
	if (m) return parseInt(m[1], 10);
	const n = parseInt(t, 10);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseCard($: cheerio.CheerioAPI, el: Element): MovieTitle | null {
	const root = $(el);
	const link = root.is('a') ? root : root.find('a.js-card, a[href*="/title/"]').first();
	const href = link.attr('href') || root.attr('href') || '';
	const internalId =
		link.attr('data-id') ||
		root.attr('data-id') ||
		(href.match(/\/title\/(\d+)/) || [])[1] ||
		'';
	if (!internalId) return null;

	const title =
		link.attr('data-title') ||
		root.attr('data-title') ||
		link.attr('aria-label')?.replace(/\s*\(\d{4}\)\s*$/, '').trim() ||
		link.find('.c-title, .card-title').text().trim() ||
		'';
	if (!title || title.length < 2) return null;

	const type = (link.attr('data-type') || root.attr('data-type') || 'movie') as 'movie' | 'tv';
	const yearRaw = link.attr('data-year') || root.attr('data-year') || '';
	const year = yearRaw ? parseInt(yearRaw, 10) : undefined;
	const ratingRaw = link.attr('data-rating') || root.attr('data-rating') || '';
	const rating = ratingRaw ? parseFloat(ratingRaw) : undefined;
	const poster =
		link.attr('data-poster') ||
		root.attr('data-poster') ||
		link.find('img').attr('src') ||
		'';
	const genresRaw = link.attr('data-genres') || root.attr('data-genres') || '';
	const genres = genresRaw
		? genresRaw.split(/[|,]/).map((g) => g.trim()).filter(Boolean)
		: undefined;

	const dp =
		(href.match(/[?&]dp=([^&]+)/) || [])[1] ||
		(link.attr('data-play') || '').match(/[?&]dp=([^&]+)/)?.[1] ||
		'';

	const item: MovieTitle = {
		id: `${type}/${internalId}`,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title: title.replace(/\s+/g, ' ').trim(),
		cover: poster || undefined,
		year: Number.isFinite(year as number) ? year : undefined,
		rating: Number.isFinite(rating as number) && (rating as number) > 0 ? rating : undefined,
		genres,
		status: type === 'tv' ? 'ongoing' : 'released',
		contentType: type === 'tv' ? 'series' : 'movie'
	};

	if (dp) (item as any).dp = decodeURIComponent(dp);
	return item;
}

function collectCards($: cheerio.CheerioAPI, limit = PAGE_SIZE, section?: string): MovieTitle[] {
	const results: MovieTitle[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	if (section) {
		$('h2, h3, .section-title, .row-title').each((_, h) => {
			if (results.length >= limit) return;
			const text = $(h).text().replace(/\s+/g, ' ').trim().toLowerCase();
			if (!text.includes(section.toLowerCase())) return;
			const scope =
				$(h).closest('section, .row, .rail, .shelf, .container').first().length
					? $(h).closest('section, .row, .rail, .shelf, .container')
					: $(h).parent();
			scope.find('a.js-card, a.c-img, a[href*="/title/"]').each((_, el) => {
				if (isTag(el) && results.length < limit) push(el);
			});
		});
	}

	if (results.length < limit) {
		$('a.js-card, a.c-img.js-card, a[data-id][data-title]').each((_, el) => {
			if (isTag(el) && results.length < limit) push(el);
		});
	}

	return results.slice(0, limit);
}

function fillTemplate(
	tpl: string,
	tmdbId: string,
	season?: number,
	episode?: number
): string {
	return tpl
		.replace(/\{tmdb\}/g, tmdbId)
		.replace(/\{se\}/g, String(season || 1))
		.replace(/\{ep\}/g, String(episode || 1));
}

function streamsFromEmbeds(
	embeds: Array<{ n?: number; m?: string; t?: string; tag?: string }>,
	type: 'movie' | 'tv',
	tmdbId: string,
	season?: number,
	episode?: number
): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();
	const list = embeds?.length ? embeds : FALLBACK_EMBEDS;

	for (const e of list) {
		const tpl = type === 'tv' ? e.t || e.m : e.m || e.t;
		if (!tpl || !tpl.includes('{tmdb}')) continue;
		const url = fillTemplate(tpl, tmdbId, season, episode);
		if (seen.has(url)) continue;
		seen.add(url);
		const n = e.n ?? streams.length + 1;
		const tag = e.tag ? ` · ${e.tag}` : '';
		streams.push({
			serverId: String(n),
			serverName: `Server ${n}${tag}`,
			type: 'sub',
			url,
			embedUrl: url
		});
	}
	return streams;
}

async function resolveTmdb(
	internalId: string,
	dp?: string
): Promise<{ tmdbId: string; type: 'movie' | 'tv'; title?: string; year?: string; runtime?: number } | null> {
	const qs = new URLSearchParams({ ids: internalId });
	if (dp) qs.set('dp', dp);
	const cards = await fetchJson<{ cards?: any[] }>(`${BASE}/x/cards?${qs}`);
	const c = cards?.cards?.[0];
	if (c?.tm) {
		return {
			tmdbId: String(c.tm),
			type: c.type === 'tv' ? 'tv' : 'movie',
			title: c.title,
			year: c.year ? String(c.year) : undefined,
			runtime: c.runtime ? Number(c.runtime) : undefined
		};
	}

	try {
		const playUrl = `${BASE}/play/${internalId}${dp ? `?dp=${encodeURIComponent(dp)}` : ''}`;
		const html = await fetchWithCf(playUrl, {
			headers: { 'User-Agent': UA, Referer: `${BASE}/` },
			redirect: 'follow'
		} as any);
		const $ = cheerio.load(html);
		const tmdbId =
			$('#player-config').attr('data-tmdbid') ||
			(html.match(/\/watch-tmdb\/(\d+)/) || [])[1] ||
			'';
		const type = ($('#player-config').attr('data-type') ||
			$('#player-config').attr('data-istv') === '1' ? 'tv' : 'movie') as 'movie' | 'tv';
		if (tmdbId) {
			return {
				tmdbId,
				type: type === 'tv' ? 'tv' : 'movie',
				title: $('#player-config').attr('data-title') || undefined,
				year: $('#player-config').attr('data-year') || undefined
			};
		}
	} catch {
		/* ignore */
	}
	return null;
}

async function loadWatchEmbeds(
	tmdbId: string,
	type: 'movie' | 'tv',
	season?: number,
	episode?: number
): Promise<Array<{ n?: number; m?: string; t?: string; tag?: string }>> {
	const params = new URLSearchParams({ type });
	if (type === 'tv') {
		params.set('se', String(season || 1));
		params.set('ep', String(episode || 1));
	}
	const url = `${BASE}/watch-tmdb/${tmdbId}?${params}`;
	const $ = await loadHtml(url);
	const raw = $('#player-config').attr('data-embeds') || $('[data-embeds]').attr('data-embeds') || '';
	if (!raw) return FALLBACK_EMBEDS;
	try {
		const decoded = raw
			.replace(/&quot;/g, '"')
			.replace(/&amp;/g, '&')
			.replace(/&#39;/g, "'");
		const arr = JSON.parse(decoded);
		return Array.isArray(arr) && arr.length ? arr : FALLBACK_EMBEDS;
	} catch {
		return FALLBACK_EMBEDS;
	}
}

export class CinebyMovieSource implements IMovieSource {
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

		if (p === 1) {
			const $ = await loadHtml(`${BASE}/`);
			const movies = collectCards($, Math.ceil(PAGE_SIZE / 2) + 2, 'new movies');
			const series = collectCards($, Math.ceil(PAGE_SIZE / 2) + 2, 'new series');

			let m = movies;
			let s = series;
			if (m.length < 4 || s.length < 4) {
				const all = collectCards($, 80);
				m = all.filter((x) => x.contentType === 'movie');
				s = all.filter((x) => x.contentType === 'series');
			}

			const seen = new Set<string>();
			const merged: MovieTitle[] = [];
			const maxLen = Math.max(m.length, s.length);
			for (let i = 0; i < maxLen && merged.length < PAGE_SIZE; i++) {
				if (i < s.length && !seen.has(s[i].id)) {
					seen.add(s[i].id);
					merged.push(s[i]);
				}
				if (merged.length >= PAGE_SIZE) break;
				if (i < m.length && !seen.has(m[i].id)) {
					seen.add(m[i].id);
					merged.push(m[i]);
				}
			}
			if (merged.length) return merged;
		}

		const [movies$, series$] = await Promise.all([
			loadHtml(`${BASE}/explore/movies${p > 1 ? `?page=${p}` : ''}`),
			loadHtml(`${BASE}/explore/series${p > 1 ? `?page=${p}` : ''}`)
		]);
		const movies = collectCards(movies$, Math.ceil(PAGE_SIZE / 2) + 4);
		const series = collectCards(series$, Math.ceil(PAGE_SIZE / 2) + 4);

		const seen = new Set<string>();
		const merged: MovieTitle[] = [];
		const maxLen = Math.max(movies.length, series.length);
		for (let i = 0; i < maxLen && merged.length < PAGE_SIZE; i++) {
			if (i < series.length && !seen.has(series[i].id)) {
				seen.add(series[i].id);
				merged.push(series[i]);
			}
			if (merged.length >= PAGE_SIZE) break;
			if (i < movies.length && !seen.has(movies[i].id)) {
				seen.add(movies[i].id);
				merged.push(movies[i]);
			}
		}
		return merged;
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);
		const url = `${BASE}/search?q=${encodeURIComponent(q)}${p > 1 ? `&page=${p}` : ''}`;
		const $ = await loadHtml(url);
		return collectCards($, PAGE_SIZE);
	}

	async detail(id: string): Promise<MovieTitle> {
		const parsed = parseId(id);
		const internalId = parsed.internalId;
		if (!internalId) throw new Error(`Invalid Cineby.movie id: ${id}`);

		let $: cheerio.CheerioAPI | null = null;
		let dp = '';
		try {
			if (String(id).includes('/title/')) {
				$ = await loadHtml(absUrl(String(id)));
			} else {
				const probe = await loadHtml(`${BASE}/title/${internalId}`);
				if (probe('a.js-card, .tp-name, [data-title]').length || probe('title').text()) {
					$ = probe;
				}
			}
		} catch {
			/* ignore */
		}

		if ($) {
			const playHref = $('a.btn-play, a[href*="/play/"]').first().attr('href') || '';
			dp = (playHref.match(/[?&]dp=([^&]+)/) || [])[1] || '';
			if (dp) dp = decodeURIComponent(dp);
		}

		const info = await fetchJson<Record<string, any>>(`${BASE}/x/info?id=${encodeURIComponent(internalId)}`);
		const resolved = await resolveTmdb(internalId, dp || undefined);

		const type: 'movie' | 'tv' =
			parsed.typeHint ||
			(info?.type === 'tv' || resolved?.type === 'tv' ? 'tv' : 'movie');

		const title =
			resolved?.title ||
			($?.('[data-title]').attr('data-title') ||
				$?.('.tp-name, h1').first().text().trim() ||
				'') ||
			info?.title ||
			`Title ${internalId}`;

		const year =
			(resolved?.year ? parseInt(String(resolved.year), 10) : undefined) ||
			(info?.year ? parseInt(String(info.year), 10) : undefined);

		const rating =
			typeof info?.rating === 'number'
				? info.rating
				: info?.rating
					? parseFloat(String(info.rating))
					: undefined;

		const duration =
			resolved?.runtime ||
			parseDurationMinutes(String(info?.length || info?.runtime || ''));

		const description = info?.overview || undefined;

		const cards = await fetchJson<{ cards?: any[] }>(
			`${BASE}/x/cards?ids=${encodeURIComponent(internalId)}${dp ? `&dp=${encodeURIComponent(dp)}` : ''}`
		);
		const card = cards?.cards?.[0];
		const cover = card?.poster || card?.logo || undefined;
		const banner = card?.backdrop || undefined;
		const genres: string[] | undefined = Array.isArray(card?.genres)
			? card.genres.map(String)
			: undefined;

		// Streams + servers
		const tmdbId = resolved?.tmdbId || (card?.tm ? String(card.tm) : '');
		const season = parsed.season ?? 1;
		const episode = parsed.episode ?? 1;
		let streamList: MovieStream[] = [];
		if (tmdbId) {
			const embeds = await loadWatchEmbeds(tmdbId, type, season, episode);
			streamList = streamsFromEmbeds(embeds, type, tmdbId, season, episode);
		}

		const servers: MovieServer[] = [];
		const seenSrv = new Set<string>();
		for (const s of streamList) {
			if (seenSrv.has(s.serverId)) continue;
			seenSrv.add(s.serverId);
			servers.push({ id: s.serverId, name: s.serverName });
		}

		let episodes: MovieTitle['episodes'];
		if (type === 'tv') {
			const seasonData = await fetchJson<{ episodes?: any[] }>(
				`${BASE}/x/season?id=${encodeURIComponent(internalId)}&se=${season}`
			);
			const eps: NonNullable<MovieTitle['episodes']> = [];
			for (const ep of seasonData?.episodes || []) {
				const num = Number(ep.ep || ep.episode_number || ep.number) || 0;
				if (!num) continue;
				eps.push({
					id: `tv/${internalId}/${season}/${num}`,
					title: ep.name ? `S${season}E${num} · ${ep.name}` : `S${season}E${num}`,
					number: num,
					season
				});
			}
			if (eps.length) episodes = eps;
			else {
				episodes = [
					{
						id: `tv/${internalId}/1/1`,
						title: 'S1E1',
						number: 1,
						season: 1
					}
				];
			}
		}

		const item: MovieTitle = {
			id: `${type}/${internalId}`,
			sourceId: SOURCE_ID,
			kind: 'movie',
			title: String(title).replace(/\s+/g, ' ').trim(),
			cover,
			banner,
			year: Number.isFinite(year as number) ? year : undefined,
			rating: Number.isFinite(rating as number) ? rating : undefined,
			duration: type === 'tv' ? undefined : duration,
			status: type === 'tv' ? 'ongoing' : 'released',
			contentType: type === 'tv' ? 'series' : 'movie',
			description,
			genres,
			servers,
			streams: streamList,
			episodes,
			totalEpisodes: episodes?.length
		};

		if (dp) (item as any).dp = dp;
		if (tmdbId) (item as any).tmdbId = tmdbId;
		if (info?.cert) (item as any).certification = info.cert;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const parsed = parseId(id);
		const internalId = parsed.internalId;
		if (!internalId) return [];

		const resolved = await resolveTmdb(internalId);
		if (!resolved?.tmdbId) return [];

		const type = parsed.typeHint || resolved.type;
		const season = parsed.season ?? 1;
		const episode = parsed.episode ?? 1;
		const embeds = await loadWatchEmbeds(resolved.tmdbId, type, season, episode);
		return streamsFromEmbeds(embeds, type, resolved.tmdbId, season, episode);
	}
}

export default CinebyMovieSource;
export const cinebyMovieSource = new CinebyMovieSource();
