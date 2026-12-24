/**
 * PusatFilm21 (new3.pusatfilm21info.com) — Movie / Series (Next.js)
 *
 * Brand  : PusatFilm21
 * Base   : https://new3.pusatfilm21info.com
 *
 * - Latest (mixed) : homepage /  (sudah campur movie + series)
 * - Pagination     : /movie/page/{n} , /series/page/{n}
 * - Search         : /search?q={q}  (+ &page={n})
 * - Detail movie   : /movie/{slug}
 * - Detail series  : /series/{slug}
 * - Episode        : /series/{slug}/season/{s}/episode/{e}
 * - Streams        :
 *     1) embedUrl spesifik episode/movie (bukan semua embed di payload)
 *     2) Next server action getPlaybackAction(titleId, episodeId|null)
 *     3) Resolve kotakajaib.me/embed/{share}
 *        → GET /embed/{share}/source/{player}?t={token}
 *        → { u: realPlayerUrl }  (streamtape / hydrax / gdriveplayer / …)
 */

import * as cheerio from 'cheerio';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	IMovieSource,
	MovieEpisode,
	MovieServer,
	MovieStream,
	MovieTitle
} from '../../types-movie';

const BASE = 'https://new3.pusatfilm21info.com';
const SOURCE_ID = 'pusatfilm21';
const SOURCE_NAME = 'PusatFilm21';
const PAGE_SIZE = 24;
const EPISODE_COUNT_CACHE_TTL = 30 * 60 * 1000;
const PLAYBACK_ACTION_ID = '60225cb4388cd0763a1a0b5c816602934252d11602';

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const episodeCountCache = new Map<string, { count: number; expiresAt: number }>();


function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function cleanPath(link: string): string {
	let id = (link || '').trim();
	if (id.startsWith('http')) {
		try {
			id = new URL(id).pathname;
		} catch {
			/* ignore */
		}
	}
	id = id.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
	if (!id.startsWith('/')) id = `/${id}`;
	return id;
}

function isTitlePath(path: string): boolean {
	const p = cleanPath(path);
	if (/^\/movie\/[a-z0-9\-]+$/i.test(p)) return true;
	if (/^\/series\/[a-z0-9\-]+$/i.test(p)) return true;
	if (/^\/series\/[a-z0-9\-]+\/season\/\d+\/episode\/\d+$/i.test(p)) return true;
	return false;
}

function parseYear(text: string): number | undefined {
	const m = String(text || '').match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

function normalizeTitle(title: string, year?: number): string {
	let normalized = String(title || '')
		.replace(/\s+/g, ' ')
		.replace(/^Nonton\s+(?:film|serial)\s+/i, '')
		.replace(/\s+Sub\s+Indo\b/gi, '')
		.replace(/\s*\/\s*PUSATFILM21.*$/i, '')
		.trim();

	if (year && !new RegExp(`\\b${year}\\b`).test(normalized)) {
		normalized = `${normalized} (${year})`;
	}

	return normalized;
}

function parseEpisodeCount(text: string): number | undefined {
	const match =
		String(text || '').match(/\b(\d+)\s*(?:eps?|episodes?)\b/i) ||
		String(text || '').match(/\b(?:eps?|episodes?)\s*[:.]?\s*(\d+)\b/i);
	const count = match ? Number(match[1]) : NaN;
	return Number.isInteger(count) && count > 0 ? count : undefined;
}

function parseRating(text: string): number | undefined {
	const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return Number.isFinite(n) && n > 0 && n <= 10 ? n : undefined;
}

function parseDurationText(text: string): number | undefined {
	const t = String(text || '');
	const hm = t.match(/(\d+)\s*j(?:am)?\s*(\d+)?\s*m?/i);
	if (hm) {
		const h = parseInt(hm[1], 10);
		const m = hm[2] ? parseInt(hm[2], 10) : 0;
		return h * 60 + m;
	}
	const onlyM = t.match(/(\d+)\s*m(?:enit)?/i);
	if (onlyM) return parseInt(onlyM[1], 10);
	return undefined;
}

async function fetchHtml(pathOrUrl: string): Promise<string> {
	const url = pathOrUrl.startsWith('http') ? pathOrUrl : absUrl(pathOrUrl);
	return fetchWithCf(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
			Referer: BASE + '/'
		}
	});
}

function isValidEmbed(url: string): boolean {
	if (!url || !/^https?:\/\//i.test(url)) return false;
	if (/XXXXXX|about:blank|javascript:/i.test(url)) return false;
	if (/\.(jpe?g|png|gif|webp|svg|ico)(\?|$)/i.test(url)) return false;
	if (/google|doubleclick|facebook|twitter|adservice|analytics/i.test(url)) return false;
	if (/youtube\.com|youtu\.be|youtube-nocookie/i.test(url)) return false;
	if (/pusatfilm21info\.com/i.test(url)) return false;
	return true;
}

function isPlayableEmbed(url: string): boolean {
	if (!isValidEmbed(url)) return false;
	if (/vikingfile\.com\/f\//i.test(url)) return false;
	if (/kotakajaib\.me\/file\//i.test(url)) return false;
	return true;
}

function unescapePayload(s: string): string {
	return s
		.replace(/\\u0026/g, '&')
		.replace(/\\\//g, '/')
		.replace(/\\"/g, '"')
		.replace(/\\n/g, '\n');
}

function parseListCards($: cheerio.CheerioAPI, limit = PAGE_SIZE): MovieTitle[] {
	const out: MovieTitle[] = [];
	const seen = new Set<string>();

	$('a[href*="/movie/"], a[href*="/series/"]').each((_, el) => {
		if (out.length >= limit) return;
		const $a = $(el);
		const href = $a.attr('href') || '';
		if (!href || /\/page\/|\/season\//i.test(href)) return;

		const m = href.match(/\/(movie|series)\/([a-z0-9\-]+)/i);
		if (!m) return;

		const kind = m[1].toLowerCase() as 'movie' | 'series';
		const slug = m[2];
		const id = `/${kind}/${slug}`;
		if (seen.has(id)) return;
		seen.add(id);

		const $img = $a.find('img').first();
		let title = ($img.attr('alt') || '').trim();
		if (!title) {
			const raw = $a.text().replace(/\s+/g, ' ').trim();
			title = raw
				.replace(/^(Film|Serial)\s*/i, '')
				.replace(/^(cam|hd|web-dl|bluray|ts|sd)\s*/i, '')
				.replace(/★\s*[\d.]+/g, '')
				.trim();
		}
		if (!title || title.length < 2) {
			title = slug.replace(/-/g, ' ').replace(/\b\d{4}\b/, '').trim();
		}

		const cover = absUrl(
			$img.attr('src') ||
				$img.attr('data-src') ||
				($img.attr('srcset') || '').split(',')[0]?.trim().split(/\s+/)[0] ||
				''
		);

		const ctx = ($a.parent().text() || $a.text() || '').replace(/\s+/g, ' ');
		const year = parseYear(title) || parseYear(ctx);
		title = normalizeTitle(title, year);
		const rating = parseRating(ctx.match(/★\s*([\d.]+)/)?.[1] || '');
		const totalEpisodes = kind === 'series' ? parseEpisodeCount(ctx) : undefined;

		out.push({
			id,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			contentType: kind === 'series' ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			year,
			rating,
			totalEpisodes,
			episodeBadge: totalEpisodes ? `Eps ${totalEpisodes}` : undefined
		});
	});

	return out.slice(0, limit);
}

function interleaveMerge(
	a: MovieTitle[],
	b: MovieTitle[],
	limit = PAGE_SIZE
): MovieTitle[] {
	const seen = new Set<string>();
	const out: MovieTitle[] = [];
	let i = 0;
	let j = 0;
	while (out.length < limit && (i < a.length || j < b.length)) {
		if (i < a.length) {
			const item = a[i++];
			if (!seen.has(item.id)) {
				seen.add(item.id);
				out.push(item);
			}
		}
		if (out.length >= limit) break;
		if (j < b.length) {
			const item = b[j++];
			if (!seen.has(item.id)) {
				seen.add(item.id);
				out.push(item);
			}
		}
	}
	return out;
}

function extractTitleId(html: string): string {
	const m1 = html.match(/\/api\/download\?titleId=(\d+)/);
	if (m1) return m1[1];
	const m2 = html.match(/"titleId"\s*:\s*(\d+)/);
	if (m2) return m2[1];
	const m3 = html.match(/titleId[=:](\d+)/);
	return m3?.[1] || '';
}

function extractWatchIds(html: string): { titleId: string; episodeId: string | null } {
	const raw = unescapePayload(html);
	const watch = raw.match(
		/"watch"\s*:\s*\{\s*"titleId"\s*:\s*(\d+)\s*,\s*"episodeId"\s*:\s*(\d+|null)/
	);
	if (watch) {
		return {
			titleId: watch[1],
			episodeId: watch[2] === 'null' ? null : watch[2]
		};
	}
	return { titleId: extractTitleId(html), episodeId: null };
}

type ParsedEp = {
	id: string;
	numericId: string;
	season: number;
	number: number;
	name: string;
	embedUrl?: string;
};

function parseSeasonEpisodes(html: string, seriesSlug: string): ParsedEp[] {
	const raw = unescapePayload(html);
	const out: ParsedEp[] = [];
	const seen = new Set<string>();

	const seasonRe =
		/"number"\s*:\s*(\d+)\s*,\s*"name"\s*:\s*"([^"]*)"\s*,\s*"posterPath"\s*:\s*"([^"]*)"\s*,\s*"episodes"\s*:\s*\[/g;
	let sm: RegExpExecArray | null;
	while ((sm = seasonRe.exec(raw))) {
		const seasonNum = parseInt(sm[1], 10);
		const start = sm.index + sm[0].length;
		let depth = 1;
		let i = start;
		for (; i < raw.length && depth > 0; i++) {
			const ch = raw[i];
			if (ch === '[') depth++;
			else if (ch === ']') depth--;
		}
		const block = raw.slice(start, i - 1);

		const simpleRe =
			/"id"\s*:\s*(\d+)\s*,\s*"number"\s*:\s*(\d+)\s*,\s*"name"\s*:\s*"([^"]*)"/g;
		let em: RegExpExecArray | null;
		while ((em = simpleRe.exec(block))) {
			const numericId = em[1];
			const epNum = parseInt(em[2], 10);
			const name = em[3];
			const slice = block.slice(em.index, em.index + 900);
			const embedMatch = slice.match(/"embedUrl"\s*:\s*"([^"]+)"/);
			const embedUrl = embedMatch
				? embedMatch[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/')
				: undefined;

			const pathId = `/series/${seriesSlug}/season/${seasonNum}/episode/${epNum}`;
			if (seen.has(pathId)) continue;
			seen.add(pathId);

			out.push({
				id: pathId,
				numericId,
				season: seasonNum,
				number: epNum,
				name,
				embedUrl: embedUrl && isValidEmbed(embedUrl) ? embedUrl : undefined
			});
		}
	}

	if (out.length === 0) {
		const $ = cheerio.load(html);
		$('a[href*="/season/"][href*="/episode/"]').each((_, el) => {
			const href = $(el).attr('href') || '';
			const mm = href.match(/\/series\/([a-z0-9\-]+)\/season\/(\d+)\/episode\/(\d+)/i);
			if (!mm) return;
			if (seriesSlug && mm[1] !== seriesSlug) return;
			const season = parseInt(mm[2], 10);
			const epNum = parseInt(mm[3], 10);
			const pathId = cleanPath(href);
			if (seen.has(pathId)) return;
			seen.add(pathId);

			const $img = $(el).find('img').first();
			const name =
				($img.attr('alt') || '').trim() ||
				`S${String(season).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`;

			out.push({
				id: pathId,
				numericId: '',
				season,
				number: epNum,
				name
			});
		});
	}

	out.sort((a, b) => (a.season !== b.season ? a.season - b.season : a.number - b.number));
	return out;
}

function parseEpisodesFromHtml(html: string, seriesSlug: string): MovieEpisode[] {
	return parseSeasonEpisodes(html, seriesSlug).map((ep) => {
		const item: MovieEpisode = {
			id: ep.id,
			title: ep.name || `Episode ${ep.number}`,
			number: ep.number,
			season: ep.season
		};
		if (ep.numericId) (item as any).episodeId = ep.numericId;
		if (ep.embedUrl) (item as any).embedUrl = ep.embedUrl;
		return item;
	});
}

function extractCurrentEmbedUrl(
	html: string,
	pagePath: string,
	episodeId: string | null
): string {
	const raw = unescapePayload(html);

	if (episodeId) {
		const re = new RegExp(
			`"id"\\s*:\\s*${episodeId}\\s*,[\\s\\S]{0,800}?"embedUrl"\\s*:\\s*"([^"]+)"`
		);
		const m = raw.match(re);
		if (m) {
			const url = m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
			if (isValidEmbed(url)) return url;
		}
	}

	const pathMatch = pagePath.match(
		/\/series\/([a-z0-9\-]+)\/season\/(\d+)\/episode\/(\d+)/i
	);
	if (pathMatch) {
		const seriesSlug = pathMatch[1];
		const season = parseInt(pathMatch[2], 10);
		const epNum = parseInt(pathMatch[3], 10);
		const eps = parseSeasonEpisodes(html, seriesSlug);
		const hit = eps.find((e) => e.season === season && e.number === epNum);
		if (hit?.embedUrl && isValidEmbed(hit.embedUrl)) return hit.embedUrl;
	}

	if (pagePath.startsWith('/movie/')) {
		const nearWatch = raw.match(
			/"embedUrl"\s*:\s*"([^"]+)"[\s\S]{0,200}"(?:gate|watch)"/
		);
		if (nearWatch) {
			const url = nearWatch[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
			if (isValidEmbed(url)) return url;
		}
		const any = raw.match(/"embedUrl"\s*:\s*"([^"]+)"/);
		if (any) {
			const url = any[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
			if (isValidEmbed(url)) return url;
		}
	}

	const $ = cheerio.load(html);
	const iframeSrc = (
		$('iframe').first().attr('src') ||
		$('iframe').first().attr('data-src') ||
		''
	).trim();
	if (iframeSrc && isValidEmbed(iframeSrc)) return iframeSrc;

	return '';
}

async function enrichSeriesEpisodeCounts(items: MovieTitle[]): Promise<MovieTitle[]> {
	const pending = items.filter(
		(item) => item.contentType === 'series' && !item.totalEpisodes
	);
	let nextIndex = 0;

	await Promise.all(
		Array.from({ length: Math.min(4, pending.length) }, async () => {
			while (nextIndex < pending.length) {
				const item = pending[nextIndex++];
				const path = cleanPath(item.id);
				const cached = episodeCountCache.get(path);
				let count = cached && cached.expiresAt > Date.now() ? cached.count : undefined;

				if (count === undefined) {
					try {
						const html = await fetchHtml(path);
						const slug = path.replace(/^\/series\//, '');
						count = parseSeasonEpisodes(html, slug).length || undefined;
						if (count) {
							episodeCountCache.set(path, {
								count,
								expiresAt: Date.now() + EPISODE_COUNT_CACHE_TTL
							});
						}
					} catch (error) {
						console.warn(
							`[PusatFilm21] could not load episode count for ${path}:`,
							error
						);
					}
				}

				if (count) {
					item.totalEpisodes = count;
					item.episodeBadge = `Eps ${count}`;
				}
			}
		})
	);

	return items;
}

async function fetchPlaybackEmbed(
	pagePath: string,
	titleId: string,
	episodeId: string | null
): Promise<string> {
	if (!titleId) return '';

	const url = absUrl(pagePath);
	const body = JSON.stringify([
		Number(titleId) || titleId,
		episodeId ? Number(episodeId) || episodeId : null
	]);

	try {
		const res = await fetchWithCf(url, {
			method: 'POST',
			headers: {
				'User-Agent': UA,
				Accept: 'text/x-component',
				'Content-Type': 'text/plain;charset=UTF-8',
				'Next-Action': PLAYBACK_ACTION_ID,
				Origin: BASE,
				Referer: url
			},
			body
		});

		const text = typeof res === 'string' ? res : String(res ?? '');
		const un = unescapePayload(text);
		if (/"ok"\s*:\s*false/.test(un)) return '';
		const m = un.match(/"embedUrl"\s*:\s*"([^"]+)"/);
		if (m) {
			const embed = m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
			if (isValidEmbed(embed)) return embed;
		}
	} catch {
		/* ignore */
	}
	return '';
}

async function resolveKotakajaibSources(
	embedUrl: string
): Promise<Array<{ name: string; url: string }>> {
	if (!/kotakajaib\.me\/embed\//i.test(embedUrl)) return [];

	try {
		const html = await fetchWithCf(embedUrl, {
			headers: {
				'User-Agent': UA,
				Accept: 'text/html,application/xhtml+xml',
				Referer: BASE + '/'
			}
		});
		const page = typeof html === 'string' ? html : String(html ?? '');
		const $ = cheerio.load(page);
		const $kp = $('#kp');
		const share = $kp.attr('data-share') || '';
		const token = $kp.attr('data-token') || '';
		const first = ($kp.attr('data-first') || '').trim();

		if (!share || !token) return [];

		const playerIds: string[] = [];
		const seenP = new Set<string>();
		if (first && !seenP.has(first)) {
			seenP.add(first);
			playerIds.push(first);
		}
		$('[data-p]').each((_, el) => {
			const id = ($(el).attr('data-p') || '').trim();
			if (!id || seenP.has(id)) return;
			if ($(el).attr('data-label') !== undefined) return;
			seenP.add(id);
			playerIds.push(id);
		});

		const priority = [
			'hydrax',
			'gdriveplayer',
			'streamtape-1080',
			'streamtape-720',
			'streamtape-360',
			'streamtape',
			'vikingfile-1080',
			'vikingfile-720',
			'vikingfile-360'
		];
		playerIds.sort((a, b) => {
			const ia = priority.indexOf(a);
			const ib = priority.indexOf(b);
			return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
		});

		const results = await Promise.all(
			playerIds.slice(0, 8).map(async (pid) => {
				try {
					const apiUrl = `https://kotakajaib.me/embed/${encodeURIComponent(
						share
					)}/source/${encodeURIComponent(pid)}?t=${encodeURIComponent(token)}`;
					const res = await fetchWithCf(apiUrl, {
						headers: {
							'User-Agent': UA,
							Accept: 'application/json',
							Referer: embedUrl
						}
					});
					const text = typeof res === 'string' ? res : String(res ?? '');
					let data: any;
					try {
						data = JSON.parse(text);
					} catch {
						return null;
					}
					let u = String(data?.u || '').trim();
					if (u.startsWith('//')) u = `https:${u}`;
					if (!isPlayableEmbed(u)) return null;

					const label = pid
						.replace(/-/g, ' ')
						.replace(/\b\w/g, (c) => c.toUpperCase());
					return { name: label, url: u };
				} catch {
					return null;
				}
			})
		);

		const out: Array<{ name: string; url: string }> = [];
		const seenU = new Set<string>();
		for (const r of results) {
			if (!r || seenU.has(r.url)) continue;
			seenU.add(r.url);
			out.push(r);
		}
		return out;
	} catch {
		return [];
	}
}

async function resolveStreams(
	html: string,
	pagePath: string,
	titleId: string,
	episodeId: string | null
): Promise<MovieStream[]> {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	const push = (embedUrl: string, name: string) => {
		if (!embedUrl || !isPlayableEmbed(embedUrl) || seen.has(embedUrl)) return;
		seen.add(embedUrl);
		streams.push({
			serverId: `p${streams.length + 1}`,
			serverName: name,
			type: 'sub',
			url: embedUrl,
			embedUrl
		});
	};

	let wrapper =
		extractCurrentEmbedUrl(html, pagePath, episodeId) ||
		(titleId ? await fetchPlaybackEmbed(pagePath, titleId, episodeId) : '');

	if (wrapper && /kotakajaib\.me\/embed\//i.test(wrapper)) {
		const resolved = await resolveKotakajaibSources(wrapper);
		for (const r of resolved) {
			push(r.url, r.name);
		}
	
	} else if (wrapper) {
		push(wrapper, 'Server 1');
	}

	if (streams.length === 0 && titleId) {
		const again = await fetchPlaybackEmbed(pagePath, titleId, episodeId);
		if (again && /kotakajaib\.me\/embed\//i.test(again)) {
			const resolved = await resolveKotakajaibSources(again);
			for (const r of resolved) {
				push(r.url, r.name);
			}
		} else if (again) {
			push(again, 'Server 1');
		}
	}

	return streams;
}

export class PusatFilm21Source implements IMovieSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);

		if (p <= 1) {
			const html = await fetchHtml('/');
			const items = parseListCards(cheerio.load(html), PAGE_SIZE);
			if (items.length >= Math.min(12, PAGE_SIZE)) {
				return enrichSeriesEpisodeCounts(items.slice(0, PAGE_SIZE));
			}
		}

		const moviePath = p <= 1 ? '/movie?sort=latest' : `/movie/page/${p}`;
		const seriesPath = p <= 1 ? '/series?sort=latest' : `/series/page/${p}`;

		const [movieHtml, seriesHtml] = await Promise.all([
			fetchHtml(moviePath).catch(() => ''),
			fetchHtml(seriesPath).catch(() => '')
		]);

		const movies = movieHtml ? parseListCards(cheerio.load(movieHtml), PAGE_SIZE) : [];
		const series = seriesHtml
			? parseListCards(cheerio.load(seriesHtml), PAGE_SIZE).map((it) => ({
					...it,
					contentType: 'series' as const
				}))
			: [];

		return enrichSeriesEpisodeCounts(interleaveMerge(movies, series, PAGE_SIZE));
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(page) || 1);
		const enc = encodeURIComponent(q);
		const path = p <= 1 ? `/search?q=${enc}` : `/search?q=${enc}&page=${p}`;
		const html = await fetchHtml(path);
		return enrichSeriesEpisodeCounts(parseListCards(cheerio.load(html), PAGE_SIZE));
	}

	async detail(id: string): Promise<MovieTitle> {
		const path = cleanPath(id);
		if (!isTitlePath(path)) {
			throw new Error(`Invalid id: ${id}`);
		}

		const html = await fetchHtml(path);
		const $ = cheerio.load(html);

		const pageTitle = ($('title').text() || '').toLowerCase();
		if (!html || html.length < 400 || /not found|tidak ditemukan|404/i.test(pageTitle)) {
			throw new Error(`Title not found: ${path}`);
		}

		const isEpisode = /\/season\/\d+\/episode\/\d+/i.test(path);
		const isSeries = path.startsWith('/series/') && !isEpisode;

		let title =
			$('meta[property="og:title"]').attr('content') ||
			$('script[type="application/ld+json"]')
				.map((_, el) => $(el).html() || '')
				.get()
				.join(' ')
				.match(/"name"\s*:\s*"([^"]+)"/)?.[1] ||
			$('h1').first().text().trim() ||
			$('title').text().split('/')[0]?.trim() ||
			path;

		const nowPlaying = unescapePayload(html).match(
			/"nowPlayingTitle"\s*:\s*"([^"]+)"/
		)?.[1];
		if (isEpisode && nowPlaying) title = nowPlaying;

		const cover =
			absUrl($('meta[property="og:image"]').attr('content') || '') ||
			absUrl($('img[src*="image.tmdb.org"]').first().attr('src') || '');

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			'';
		description = description.replace(/\s+/g, ' ').trim();
		const year = parseYear(title) || parseYear(description);
		title = normalizeTitle(title, year);

		const genres: string[] = [];
		$('script[type="application/ld+json"]').each((_, el) => {
			try {
				const data = JSON.parse($(el).html() || 'null');
				const g = data?.genre;
				if (Array.isArray(g)) {
					for (const name of g) {
						if (typeof name === 'string' && !genres.includes(name)) genres.push(name);
					}
				}
			} catch {
				/* ignore */
			}
		});

		const ratingText =
			$('[class*="rating"], [class*="vote"]').first().text() ||
			unescapePayload(html).match(/★\s*([\d.]+)/)?.[1] ||
			'';
		const rating = parseRating(ratingText);
		const quality =
			$('[class*="quality"]').first().text().replace(/\s+/g, ' ').trim() ||
			unescapePayload(html).match(/text-quality-([a-z0-9-]+)/i)?.[1]?.toUpperCase() ||
			undefined;

		const duration =
			parseDurationText(
				$('body').text().match(/(\d+\s*j(?:am)?\s*\d*\s*m?)/i)?.[1] || ''
			) || undefined;

		const { titleId, episodeId: watchEpisodeId } = extractWatchIds(html);

		let episodes: MovieEpisode[] | undefined;
		if (isSeries || isEpisode) {
			const seriesSlug = path.replace(/^\/series\//, '').split('/')[0];
			const eps = parseEpisodesFromHtml(html, seriesSlug);
			if (eps.length) episodes = eps;
		}

		let streams: MovieStream[] | undefined;
		let servers: MovieServer[] | undefined;
		if (!isSeries) {
			const episodeId = isEpisode ? watchEpisodeId : null;
			const resolved = await resolveStreams(html, path, titleId, episodeId);
			if (resolved.length) {
				streams = resolved;
				servers = resolved.map((s) => ({
					id: s.serverId,
					name: s.serverName || s.serverId,
					supportsDub: false
				}));
			}
		}

		const item: MovieTitle = {
			id: path,
			sourceId: SOURCE_ID,
			lang: 'id',
			kind: 'movie',
			contentType: isSeries || isEpisode ? 'series' : 'movie',
			title,
			cover: cover || undefined,
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating,
			duration,
			status: isSeries || isEpisode ? 'Ongoing' : 'Released',
			totalEpisodes: episodes?.length || undefined,
			episodes,
			episodeBadge: episodes?.length
				? `Eps ${episodes.length}`
				: quality || undefined,
			servers,
			streams
		};

		if (quality) (item as any).quality = quality;
		(item as any).url = absUrl(path);
		if (titleId) (item as any).postId = titleId;
		if (titleId) (item as any).titleId = titleId;

		return item;
	}

	async streams(id: string): Promise<MovieStream[]> {
		const path = cleanPath(id);
		const html = await fetchHtml(path);
		const { titleId, episodeId } = extractWatchIds(html);
		let epId = episodeId;
		if (!epId && /\/episode\//i.test(path)) {
			const seriesSlug = path.replace(/^\/series\//, '').split('/')[0];
			const mm = path.match(/\/season\/(\d+)\/episode\/(\d+)/i);
			if (mm) {
				const eps = parseSeasonEpisodes(html, seriesSlug);
				const hit = eps.find(
					(e) => e.season === parseInt(mm[1], 10) && e.number === parseInt(mm[2], 10)
				);
				if (hit?.numericId) epId = hit.numericId;
			}
		}
		return resolveStreams(html, path, titleId, epId);
	}
}

export const pusatfilm21Source = new PusatFilm21Source();
export default pusatfilm21Source;
