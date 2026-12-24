/**
 * OK.ru — New films (Новинки кино)
 * https://ok.ru/video/novinki-kino
 *
 * Latest : /video/novinki-kino only (feature films, duration filter)
 * Search : filter film catalogs by title tokens
 *          + direct /video/{id} when query is a video id / ok.ru URL
 *          (anonymous OK.ru video search returns a default feed and is ignored)
 * Detail : /video/{id}
 * Embed  : https://ok.ru/videoembed/{id}
 * Streams: embed + HLS + progressive MP4
 */

import * as cheerio from 'cheerio';

let fetchWithCf: ((url: string, init?: any) => Promise<string>) | null = null;
try {
	fetchWithCf = require('../../../lib/fetchWithCf').fetchWithCf;
} catch {
	fetchWithCf = null;
}

export interface MovieServer {
	id: string;
	name: string;
	supportsDub?: boolean;
}

export interface MovieStream {
	serverId: string;
	serverName: string;
	type: 'sub' | 'dub' | 'raw';
	quality?: string;
	url: string;
	embedUrl?: string;
}

export interface MovieTitle {
	id: string;
	sourceId: string;
	kind: 'movie';
	title: string;
	contentType?: 'series' | 'movie';
	altTitles?: string[];
	cover?: string;
	banner?: string;
	description?: string;
	genres?: string[];
	year?: number;
	status?: string;
	duration?: number;
	rating?: number;
	totalEpisodes?: number | string;
	episodeBadge?: string;
	servers?: MovieServer[];
	streams?: MovieStream[];
	downloads?: MovieStream[];
	url?: string;
	director?: string;
}

export interface IMovieSource {
	id: string;
	name: string;
	kind: 'movie';
	supportsSearch: boolean;
	supportsLatest: boolean;
	supportsDownload?: boolean;
	latest(page?: number): Promise<MovieTitle[]>;
	search(query: string, page?: number): Promise<MovieTitle[]>;
	detail(id: string): Promise<MovieTitle>;
	streams?(id: string): Promise<MovieStream[]>;
}

const BASE = 'https://ok.ru';
const SOURCE_ID = 'okru';
const TARGET_PER_PAGE = 24;
const MIN_MOVIE_SECONDS = 40 * 60;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const QUALITY_ORDER = ['full', 'hd', 'sd', 'low', 'lowest', 'mobile'];

const FILM_FEEDS = [
	`${BASE}/video/novinki-kino`,
	`${BASE}/video/kino`,
	`${BASE}/video/movies`
];

async function fetchHtml(url: string): Promise<string> {
	const headers = {
		'User-Agent': UA,
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
		'Accept-Language': 'en-US,en;q=0.9,ru;q=0.8,id;q=0.7',
		Referer: BASE + '/video/novinki-kino'
	};

	if (fetchWithCf) {
		try {
			return await fetchWithCf(url, { headers });
		} catch {
			/* fall through */
		}
	}

	const res = await fetch(url, { headers, redirect: 'follow' });
	return await res.text();
}

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return 'https:' + href;
	return BASE + (href.startsWith('/') ? href : '/' + href);
}

function decodeEntities(text: string): string {
	return text
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
		.replace(/\\u0026/g, '&')
		.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
			String.fromCharCode(parseInt(h, 16))
		);
}

function formatDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return '';
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = Math.floor(seconds % 60);
	if (h > 0) {
		return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
	}
	return `${m}:${String(s).padStart(2, '0')}`;
}

function parseDurationText(text: string): number | undefined {
	const t = text.trim();
	if (!t) return undefined;
	if (/^\d+$/.test(t)) {
		const n = parseInt(t, 10);
		return n > 0 ? n : undefined;
	}
	const parts = t.split(':').map((x) => parseInt(x, 10));
	if (parts.some((n) => !Number.isFinite(n))) return undefined;
	if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
	if (parts.length === 2) return parts[0] * 60 + parts[1];
	return undefined;
}

function qualityLabel(name: string): string {
	const map: Record<string, string> = {
		full: '1080p',
		hd: '720p',
		sd: '480p',
		low: '360p',
		lowest: '240p',
		mobile: '144p'
	};
	return map[name.toLowerCase()] || name.toUpperCase();
}

function parseYearFromTitle(title: string): number | undefined {
	const m = title.match(/\b(20\d{2}|19\d{2})\b/);
	return m ? parseInt(m[1], 10) : undefined;
}

function looksLikeMovie(title: string, durationSec?: number): boolean {
	if (durationSec != null && durationSec < MIN_MOVIE_SECONDS) return false;
	return true;
}

function extractVideoId(query: string): string | null {
	const q = query.trim();
	const urlMatch = q.match(/ok\.ru\/video\/(\d{6,})/i);
	if (urlMatch) return urlMatch[1];
	const embedMatch = q.match(/ok\.ru\/videoembed\/(\d{6,})/i);
	if (embedMatch) return embedMatch[1];
	if (/^\d{6,}$/.test(q)) return q;
	return null;
}

function tokenize(query: string): string[] {
	return query
		.toLowerCase()
		.replace(/[{}[\]()|]/g, ' ')
		.split(/[\s\-_.,:;/+]+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 2 && !['the', 'of', 'and', 'in', 'a', 'an'].includes(t));
}

function matchScore(title: string, tokens: string[]): number {
	const t = title.toLowerCase();
	if (!tokens.length) return 0;
	let score = 0;
	let hits = 0;
	for (const tok of tokens) {
		if (t.includes(tok)) {
			hits += 1;
			score += tok.length;
		}
	}

	const need = Math.max(1, Math.ceil(tokens.length * 0.5));
	if (hits < need) return 0;
	return score + hits * 10;
}

function collectMovieCards(html: string, requireDuration = true): MovieTitle[] {
	const $ = cheerio.load(html);
	const out: MovieTitle[] = [];
	const seen = new Set<string>();

	$('.js-movie-card, .video-card.js-movie-card, div.video-card[data-id]').each(
		(_, el) => {
			const $el = $(el);
			const id =
				$el.attr('data-id') ||
				$el.attr('data-bid') ||
				$el.find('[data-movie-id]').attr('data-movie-id') ||
				'';
			if (!id || seen.has(id)) return;

			const title =
				$el.find('.video-card_n').first().text().trim() ||
				$el.find('a[title]').attr('title') ||
				$el.attr('title') ||
				'';
			if (!title) return;

			let cover =
				$el.find('img').first().attr('src') ||
				$el.find('img').first().attr('data-src') ||
				'';
			const bg = $el.find('[style*="background"]').attr('style') || '';
			const bgm = bg.match(/url\(['"]?([^'")]+)/);
			if (!cover && bgm) cover = bgm[1];

			const durText =
				$el
					.find('.video-card_duration, .duration, .vid-card_duration')
					.first()
					.text()
					.trim() ||
				$el.attr('data-duration') ||
				'';
			const durationSec = parseDurationText(durText);

			if (requireDuration && !looksLikeMovie(title, durationSec)) return;

			seen.add(id);
			out.push({
				id,
				sourceId: SOURCE_ID,
				kind: 'movie',
				contentType: 'movie',
				title: decodeEntities(title),
				cover: cover ? absUrl(decodeEntities(cover)) : undefined,
				year: parseYearFromTitle(title),
				duration: durationSec ? Math.round(durationSec / 60) : undefined,
				episodeBadge: durationSec ? formatDuration(durationSec) : undefined,
				url: `${BASE}/video/${id}`,
				status: 'released'
			});
		}
	);

	return out;
}

interface PlayerMeta {
	title?: string;
	poster?: string;
	duration?: number;
	description?: string;
	videos: Array<{ name: string; url: string }>;
	hls?: string;
}

function parsePlayerMetadata(html: string): PlayerMeta {
	const decoded = decodeEntities(html);
	const result: PlayerMeta = { videos: [] };

	const titleM = decoded.match(/"title"\s*:\s*"((?:\\.|[^"\\])*)"/);
	if (titleM) result.title = decodeEntities(titleM[1].replace(/\\"/g, '"'));

	const posterM = decoded.match(/"poster"\s*:\s*"(https?:[^"]+)"/);
	if (posterM) result.poster = decodeEntities(posterM[1]);

	const durM = decoded.match(/"duration"\s*:\s*"?(\d+)"?/);
	if (durM) result.duration = parseInt(durM[1], 10);

	const videosM = decoded.match(/"videos"\s*:\s*(\[\s*\{[\s\S]*?\}\s*\])/);
	if (videosM) {
		try {
			const cleaned = videosM[1]
				.replace(/\\u0026/g, '&')
				.replace(/\\\//g, '/')
				.replace(/\\"/g, '"');
			const arr = JSON.parse(cleaned) as Array<{ name?: string; url?: string }>;
			for (const v of arr) {
				if (v?.url && v?.name) {
					result.videos.push({ name: v.name, url: decodeEntities(v.url) });
				}
			}
		} catch {
			const re =
				/"name"\s*:\s*"([a-z]+)"\s*,\s*"url"\s*:\s*"(https?:[^"]+)"/gi;
			let m: RegExpExecArray | null;
			while ((m = re.exec(decoded))) {
				result.videos.push({
					name: m[1],
					url: decodeEntities(m[2].replace(/\\u0026/g, '&'))
				});
			}
		}
	}

	const hlsM =
		decoded.match(/"hlsManifestUrl"\s*:\s*"(https?:[^"]+)"/) ||
		decoded.match(/"hlsMasterPlaylistUrl"\s*:\s*"(https?:[^"]+)"/);
	if (hlsM) result.hls = decodeEntities(hlsM[1].replace(/\\u0026/g, '&'));

	const $ = cheerio.load(html);
	result.description =
		$('meta[property="og:description"]').attr('content') ||
		$('meta[name="description"]').attr('content') ||
		undefined;
	if (!result.poster) {
		result.poster = $('meta[property="og:image"]').attr('content') || undefined;
	}
	if (!result.title) {
		result.title =
			$('meta[property="og:title"]').attr('content') ||
			$('title').first().text().trim() ||
			undefined;
	}

	return result;
}

export class OkRuMovieSource implements IMovieSource {
	meta = { flag: 'ru', lang: 'RU', isR18: false };
	id = SOURCE_ID;
	name = 'OK.ru';
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = true;
	baseUrl = BASE;

	private filmCatalogCache: { at: number; items: MovieTitle[] } | null = null;
	private readonly catalogTtlMs = 5 * 60 * 1000;
	private async loadFilmCatalog(): Promise<MovieTitle[]> {
		const now = Date.now();
		if (
			this.filmCatalogCache &&
			now - this.filmCatalogCache.at < this.catalogTtlMs
		) {
			return this.filmCatalogCache.items;
		}

		const items: MovieTitle[] = [];
		const seen = new Set<string>();

		for (const url of FILM_FEEDS) {
			try {
				const html = await fetchHtml(url);
				for (const it of collectMovieCards(html, true)) {
					if (seen.has(it.id)) continue;
					seen.add(it.id);
					items.push(it);
				}
			} catch (err) {
				console.warn('[okru] catalog feed failed', url, err);
			}
		}

		this.filmCatalogCache = { at: now, items };
		return items;
	}

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, page | 0);
		const html = await fetchHtml(`${BASE}/video/novinki-kino`);
		const all = collectMovieCards(html, true);
		const start = (p - 1) * TARGET_PER_PAGE;
		return all.slice(start, start + TARGET_PER_PAGE);
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = query.trim();
		if (!q) return [];
		const p = Math.max(1, page | 0);

		const directId = extractVideoId(q);
		if (directId) {
			try {
				const item = await this.detail(directId);
				if (item?.title) return [item];
			} catch {
				/* ignore */
			}
		}
	
		const tokens = tokenize(q);
		const catalog = await this.loadFilmCatalog();
		const scored = catalog
			.map((it) => ({ it, score: matchScore(it.title, tokens) }))
			.filter((x) => x.score > 0)
			.sort((a, b) => b.score - a.score)
			.map((x) => x.it);

		if (scored.length) {
			const start = (p - 1) * TARGET_PER_PAGE;
			return scored.slice(start, start + TARGET_PER_PAGE);
		}

		try {
			const url = `${BASE}/video/search?st.mode=Movies&st.qw=${encodeURIComponent(q)}`;
			const html = await fetchHtml(url);
			const cards = collectMovieCards(html, false);
			const matched = cards
				.map((it) => ({ it, score: matchScore(it.title, tokens) }))
				.filter((x) => x.score > 0)
				.sort((a, b) => b.score - a.score)
				.map((x) => x.it);
			if (matched.length) {
				const start = (p - 1) * TARGET_PER_PAGE;
				return matched.slice(start, start + TARGET_PER_PAGE);
			}
		} catch {
			/* ignore */
		}

		return [];
	}

	async detail(id: string): Promise<MovieTitle> {
		const videoId = id
			.replace(/^\/+/, '')
			.replace(/^video\//, '')
			.split(/[/?#]/)[0];
		const pageUrl = `${BASE}/video/${videoId}`;
		const embedUrl = `${BASE}/videoembed/${videoId}`;

		let html = '';
		try {
			html = await fetchHtml(pageUrl);
		} catch {
			html = await fetchHtml(embedUrl);
		}

		const meta = parsePlayerMetadata(html);
		const $ = cheerio.load(html);

		const author =
			$('.vp-layer-info_name, .media-text_cnt a, .user-link').first().text().trim() ||
			undefined;

		const description =
			meta.description ||
			$('.vp-layer-info_text, .media-text_cnt_tx, .video-info')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			undefined;

		const cover =
			meta.poster || $('meta[property="og:image"]').attr('content') || undefined;

		const title =
			meta.title ||
			$('meta[property="og:title"]').attr('content') ||
			$('title').text().split(/[|·•]/)[0].trim() ||
			videoId;

		const durationSec = meta.duration;
		const streams = this.buildStreams(meta, embedUrl);

		return {
			id: videoId,
			sourceId: SOURCE_ID,
			kind: 'movie',
			contentType: 'movie',
			title: decodeEntities(title),
			cover: cover ? absUrl(decodeEntities(cover)) : undefined,
			description: description ? decodeEntities(description) : undefined,
			year: parseYearFromTitle(title),
			duration: durationSec ? Math.round(durationSec / 60) : undefined,
			episodeBadge: durationSec ? formatDuration(durationSec) : undefined,
			status: 'released',
			url: pageUrl,
			director: author,
			streams,
			downloads: streams.filter((s) => s.quality && s.url.includes('okcdn.ru')),
			servers: streams.map((s) => ({
				id: s.serverId,
				name: s.serverName
			}))
		};
	}

	async streams(id: string): Promise<MovieStream[]> {
		const videoId = id
			.replace(/^\/+/, '')
			.replace(/^video\//, '')
			.split(/[/?#]/)[0];
		const embedUrl = `${BASE}/videoembed/${videoId}`;

		let html = '';
		try {
			html = await fetchHtml(embedUrl);
		} catch {
			html = await fetchHtml(`${BASE}/video/${videoId}`);
		}

		return this.buildStreams(parsePlayerMetadata(html), embedUrl);
	}

	private buildStreams(meta: PlayerMeta, embedUrl: string): MovieStream[] {
		const streams: MovieStream[] = [];
		const seen = new Set<string>();

		const push = (
			serverName: string,
			url: string,
			quality?: string,
			isEmbed = false
		) => {
			const u = url.trim();
			if (!u || seen.has(u)) return;
			seen.add(u);
			streams.push({
				serverId: `ok-${streams.length + 1}`,
				serverName,
				type: 'raw',
				quality,
				url: u,
				...(isEmbed ? { embedUrl: u } : {})
			});
		};

		push('OK Embed', embedUrl, undefined, true);
		if (meta.hls) push('HLS', meta.hls, 'auto');

		const sorted = [...meta.videos].sort((a, b) => {
			const ia = QUALITY_ORDER.indexOf(a.name.toLowerCase());
			const ib = QUALITY_ORDER.indexOf(b.name.toLowerCase());
			return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
		});

		for (const v of sorted) {
			push(`OK ${qualityLabel(v.name)}`, v.url, qualityLabel(v.name));
		}

		return streams;
	}
}

export const okruSource = new OkRuMovieSource();
export default okruSource;
