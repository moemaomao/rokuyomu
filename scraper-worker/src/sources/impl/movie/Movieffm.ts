/**
 * Movieffm / mvffm.net — 電影線上看 (Traditional Chinese)
 *
 * Movie + Series. Logic aligned with working Movieffmanime source.
 *
 * Theme: WordPress DooPlay + Vue player (#dooplay_player)
 *
 * Latest  : /movies/?orderby=modified + /tvshows|drama/?orderby=modified
 *           mix ~12 movies + ~12 series, target 24
 * Search  : /xssearch?q={q}&f=_all  or  /?s={q}
 * Detail  : /drama/{id}/  or  /movies/{id}/
 * Streams : Vue videourls on detail page
 *           [[{name:"01",url:"base64-m3u8"}, ...], ...]
 *           Decode base64 → direct HLS (.m3u8)
 *
 * ID format:
 *   movie/series : {numericId}           e.g. 409229
 *   episode      : {id}/ep-{n}           e.g. 409229/ep-1
 *
 * Lang: zh-TW  |  CF: fetchWithCf
 */

import * as cheerio from 'cheerio';
import { fetchWithCf } from '../../../fetchWithCf';
import type {
	IMovieSource,
	MovieEpisode,
	MovieStream,
	MovieTitle
} from '../../../sources/types-movie';

const BASE = 'https://www.mvffm.net';
const SOURCE_ID = 'movieffm';
const SOURCE_NAME = 'Movieffm';
const PAGE_SIZE = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HEADERS: Record<string, string> = {
	'User-Agent': UA,
	Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
	'Accept-Language': 'zh-TW,zh;q=0.9,zh-CN;q=0.8,en;q=0.7',
	Referer: BASE + '/'
};

interface VueEpisode {
	name: string;
	url: string;
}

type VueSourceList = VueEpisode[];

/* ───────── helpers ───────── */

function absUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return `https:${href}`;
	return `${BASE}${href.startsWith('/') ? '' : '/'}${href}`;
}

function cleanId(input: string): string {
	let s = String(input || '').trim();
	s = s.replace(/^https?:\/\/[^/]+/i, '');
	s = s.replace(/^\//, '').replace(/\/$/, '');
	s = s.replace(/^(?:drama|movies|tvshows|series)\//i, '');
	s = s.replace(/\/ep-\d+(?:\.\d+)?$/i, '');
	s = s.replace(/\/$/, '');
	return s;
}

function episodeParts(episodeId: string): { id: string; ep: string } {
	const s = String(episodeId || '').replace(/^\//, '');
	const m = s.match(/^(.+?)\/ep-(\d+(?:\.\d+)?)$/i);
	if (m) return { id: cleanId(m[1]), ep: m[2] };
	const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
	return { id: cleanId(s), ep: m2?.[1] || '1' };
}

function imgSrc($el: cheerio.Cheerio<any>): string {
	const img = $el.find('img').first().length ? $el.find('img').first() : $el;
	const src =
		img.attr('data-src') ||
		img.attr('data-lazy-src') ||
		img.attr('data-original') ||
		img.attr('src') ||
		'';
	if (!src || src.startsWith('data:')) return '';
	return absUrl(src);
}

function parseYear(text: string): number | undefined {
	const m = String(text || '').match(/\b((?:19|20)\d{2})\b/);
	return m ? parseInt(m[1], 10) : undefined;
}

function parseRating(text: string): number | undefined {
	const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	return n > 0 && n <= 10 ? n : undefined;
}

function parseLatestBadge(text: string): number | undefined {
	const t = (text || '').replace(/\s+/g, ' ').trim();
	const m =
		t.match(/(?:更新至|更新第|第)\s*0*(\d+(?:\.\d+)?)\s*集/i) ||
		t.match(/全\s*0*(\d+(?:\.\d+)?)\s*集/i) ||
		t.match(/(?:ep(?:isode)?)[.\s:#-]*(\d+(?:\.\d+)?)/i);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	if (!Number.isFinite(n) || n <= 0 || n > 2000) return undefined;
	return n;
}

function b64Url(raw: string): string {
	try {
		const s = String(raw || '').trim();
		if (!s) return '';
		if (/^https?:\/\//i.test(s)) return s;
		let decoded = Buffer.from(s, 'base64').toString('utf8').trim();
		if (/%3A%2F%2F|https?%3A/i.test(decoded)) {
			try {
				decoded = decodeURIComponent(decoded);
			} catch {
				/* keep */
			}
		}
		if (/^https?:\/\//i.test(decoded)) return decoded;
		return '';
	} catch {
		return '';
	}
}

function extractNumericPostId(html: string): string {
	const m =
		html.match(/postid\s*:\s*(\d+)/) ||
		html.match(/["']postid["']\s*:\s*(\d+)/) ||
		html.match(/watch\s*:\s*\{\s*key\s*:\s*(\d+)/) ||
		html.match(/pkey\s*:\s*["'](\d+)/) ||
		html.match(/data-post=["'](\d+)["']/) ||
		html.match(/id=["']post-(\d+)["']/) ||
		html.match(/class=["'][^"']*postid-(\d+)/);
	return m?.[1] || '';
}

function nameToEp(name: string): number | undefined {
	const t = String(name || '').trim();
	const m =
		t.match(/^0*(\d+(?:\.\d+)?)$/) ||
		t.match(/第\s*0*(\d+(?:\.\d+)?)\s*集/) ||
		t.match(/(?:ep|e)[.\s#-]*(\d+(?:\.\d+)?)/i);
	if (!m) return undefined;
	const n = parseFloat(m[1]);
	if (!Number.isFinite(n) || n <= 0 || n > 2000) return undefined;
	return n;
}

function isYoutubeOrTrailer(url: string): boolean {
	return /youtube\.com|youtu\.be|youtube-nocookie|trailer|preview|teaser/i.test(
		url || ''
	);
}

function parseVueVideourls(html: string): VueSourceList[] {
	const m = html.match(/videourls\s*:\s*(\[\[)/);
	if (!m || m.index == null) {
		const m2 = html.match(/videourls\s*:\s*/);
		if (!m2 || m2.index == null) return [];
		const start = html.indexOf('[', m2.index + m2[0].length - 1);
		if (start < 0) return [];
		let depth = 0;
		let end = -1;
		for (let i = start; i < html.length; i++) {
			if (html[i] === '[') depth++;
			else if (html[i] === ']') {
				depth--;
				if (depth === 0) {
					end = i + 1;
					break;
				}
			}
		}
		if (end < 0) return [];
		try {
			const data = JSON.parse(html.slice(start, end));
			if (!Array.isArray(data) || !data.length) return [];
			if (Array.isArray(data[0])) {
				return data.filter((s) => Array.isArray(s)) as VueSourceList[];
			}

			if (typeof data[0] === 'object' && data[0] && 'url' in data[0]) {
				const byEp = new Map<number, VueEpisode[]>();
				for (let i = 0; i < data.length; i++) {
					const item = data[i] as any;
					const epRaw = Number(item.ep);
					const ep = Number.isFinite(epRaw) && epRaw > 0 ? epRaw : 0;
					const entry: VueEpisode = {
						name: String(
							item.qname || item.name || item.source || (ep > 0 ? ep : i + 1)
						).trim(),
						url: String(item.url || '')
					};
					const list = byEp.get(ep) || [];
					list.push(entry);
					byEp.set(ep, list);
				}
				const keys = [...byEp.keys()].filter((k) => k > 0);
				if (!keys.length) return [byEp.get(0) || []];
				const flat: VueEpisode[] = [];
				for (const ep of keys.sort((a, b) => a - b)) {
					for (const it of byEp.get(ep) || []) {
						flat.push({ name: String(ep), url: it.url });
					}
				}
				return [flat];
			}
			return [];
		} catch {
			return [];
		}
	}

	const start = m.index + m[0].length - 2;
	let depth = 0;
	let end = -1;
	for (let i = start; i < html.length; i++) {
		const c = html[i];
		if (c === '[') depth++;
		else if (c === ']') {
			depth--;
			if (depth === 0) {
				end = i + 1;
				break;
			}
		}
	}
	if (end < 0) return [];

	try {
		const data = JSON.parse(html.slice(start, end));
		if (!Array.isArray(data)) return [];
		return data.filter((src) => Array.isArray(src)) as VueSourceList[];
	} catch {
		return [];
	}
}

function episodesFromVue(sources: VueSourceList[], seriesId: string): MovieEpisode[] {
	if (!sources.length) return [];
	const seen = new Set<number>();
	const episodes: MovieEpisode[] = [];

	for (const src of sources) {
		for (const item of src) {
			const n = nameToEp(item.name);
			if (n == null || n <= 0 || seen.has(n)) continue;
			seen.add(n);
			episodes.push({
				id: `${seriesId}/ep-${n}`,
				title: `第${n}集`,
				number: n,
				episodeId: `${seriesId}/ep-${n}`
			});
		}
	}

	if (!episodes.length) {
		const hasUrl = sources.some((s) => s.some((it) => !!it.url));
		if (hasUrl) {
			episodes.push({
				id: `${seriesId}/ep-1`,
				title: 'Full',
				number: 1,
				episodeId: `${seriesId}/ep-1`
			});
		}
	}

	episodes.sort((a, b) => (b.number || 0) - (a.number || 0));
	return episodes;
}

function fillEpisodeRange(
	episodes: MovieEpisode[],
	seriesId: string,
	maxEp: number
): MovieEpisode[] {
	if (!maxEp || maxEp < 1 || maxEp > 500) return episodes;
	const have = new Set(episodes.map((e) => e.number).filter((n): n is number => n != null));
	const currentMax = have.size ? Math.max(...have) : 0;
	const target = Math.max(maxEp, currentMax);
	for (let i = 1; i <= target; i++) {
		if (have.has(i)) continue;
		episodes.push({
			id: `${seriesId}/ep-${i}`,
			title: `第${i}集`,
			number: i,
			episodeId: `${seriesId}/ep-${i}`
		});
	}
	episodes.sort((a, b) => (b.number || 0) - (a.number || 0));
	return episodes;
}

function streamsFromVue(sources: VueSourceList[], epn: number): MovieStream[] {
	const streams: MovieStream[] = [];
	const seen = new Set<string>();

	let hasNumericEps = false;
	for (const src of sources) {
		for (const item of src) {
			if (nameToEp(item.name) != null) {
				hasNumericEps = true;
				break;
			}
		}
		if (hasNumericEps) break;
	}

	sources.forEach((src, si) => {
		for (const item of src) {
			const n = nameToEp(item.name);
			if (hasNumericEps) {
				if (n == null || n !== epn) continue;
			}
			const url = b64Url(item.url);
			if (!url || seen.has(url) || isYoutubeOrTrailer(url)) continue;
			seen.add(url);

			const isHls = /\.m3u8|\/hls|playlist/i.test(url);
			const label = hasNumericEps
				? `源${si + 1} · 第${epn}集`
				: String(item.name || `源${si + 1}`).slice(0, 40);

			streams.push({
				serverId: `src${si + 1}-${streams.length}`,
				serverName: label,
				type: 'raw',
				quality: 'auto',
				url,
				embedUrl: url,
				...(isHls
					? {
							headers: {
								Referer: BASE + '/',
								'User-Agent': UA
							}
						}
					: {})
			} as MovieStream);
		}
	});

	// Prefer HLS first
	streams.sort((a, b) => {
		const score = (u: string) =>
			/\.m3u8/i.test(u) ? 0 : /\.mp4/i.test(u) ? 1 : 2;
		return score(a.url || '') - score(b.url || '');
	});

	return streams;
}

async function fetchHtml(path: string): Promise<string> {
	const url = path.startsWith('http') ? path : `${BASE}${path}`;
	return fetchWithCf(url, { headers: { ...HEADERS, Referer: BASE + '/' } });
}

function parseCard(
	$el: cheerio.Cheerio<any>,
	seen: Set<string>,
	forceType?: 'movie' | 'series'
): MovieTitle | null {
	const $a = $el
		.find('a[href*="/drama/"], a[href*="/movies/"], a[href*="/tvshows/"]')
		.first().length
		? $el.find('a[href*="/drama/"], a[href*="/movies/"], a[href*="/tvshows/"]').first()
		: $el.find('a').first();
	const href = ($a.attr('href') || '').trim();
	if (!href) return null;

	const idM = href.match(/\/(?:drama|movies|tvshows|series)\/([^/?#]+)/i);
	if (!idM) return null;
	let id = cleanId(idM[1]);
	const postAttr =
		$el.attr('id') ||
		$el.find('[id^="post-"]').first().attr('id') ||
		$el.closest('article').attr('id') ||
		'';
	const postNum = postAttr.match(/post-(\d+)/i)?.[1];
	if (postNum) id = postNum;
	const dataPost =
		$el.attr('data-id') ||
		$el.attr('data-post') ||
		$el.find('[data-post]').first().attr('data-post') ||
		'';
	if (/^\d+$/.test(dataPost)) id = dataPost;
	if (!id || seen.has(id)) return null;
	seen.add(id);

	const title =
		$el
			.find('h2, h3, h4, .title, .entry-title, .movie-title, .data h3')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim() ||
		$a.attr('title') ||
		$a.text().replace(/\s+/g, ' ').trim() ||
		id;
	if (!title) return null;

	const cover = imgSrc($el);

	const badgeText = $el
		.find('.status, .episode, .ep, .badge, .ribbon, .quality, .update, .pic-text')
		.first()
		.text();
	const latest =
		parseLatestBadge(badgeText) ?? parseLatestBadge($el.text().slice(0, 120));

	const year = parseYear($el.text().slice(0, 200));
	const rating = parseRating(
		$el.find('.rating, .imdb, .score, .stars').first().text() || ''
	);

	let contentType: 'movie' | 'series' =
		forceType ||
		(/\/(?:drama|tvshows|series)\//i.test(href) ? 'series' : 'movie');

	if (
		!forceType &&
		/共\s*\d+\s*季|第\s*\d+\s*集|更新至|全\s*\d+\s*集|電視劇|连续剧/i.test(
			badgeText + $el.text().slice(0, 120)
		)
	) {
		contentType = 'series';
	}

	const item: MovieTitle = {
		id,
		sourceId: SOURCE_ID,
		kind: 'movie',
		title,
		cover: cover || undefined,
		year,
		rating,
		contentType
	};

	if (contentType === 'series') {
		if (latest != null) {
			item.totalEpisodes = latest;
			item.episodeBadge = `EP.${latest}`;
		} else {
			item.episodeBadge = 'SERIES';
		}
	}

	return item;
}

function parseCards(
	$: cheerio.CheerioAPI,
	limit = PAGE_SIZE,
	forceType?: 'movie' | 'series'
): MovieTitle[] {
	const out: MovieTitle[] = [];
	const seen = new Set<string>();

	const selectors = [
		'article',
		'.post',
		'.item',
		'.video-item',
		'.ml-item',
		'.movie-item',
		'.module-item',
		'.TPostMv',
		'li.video',
		'.row .col-md-2',
		'.row .col-sm-3',
		'.row .col-6'
	];

	for (const sel of selectors) {
		$(sel).each((_, el) => {
			if (out.length >= limit) return;
			const item = parseCard($(el), seen, forceType);
			if (item) out.push(item);
		});
		if (out.length >= limit) break;
	}

	if (out.length < 6) {
		$('a[href*="/drama/"], a[href*="/movies/"], a[href*="/tvshows/"]').each((_, el) => {
			if (out.length >= limit) return;
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			const idM = href.match(/\/(?:drama|movies|tvshows)\/([^/?#]+)/i);
			if (!idM) return;
			const id = cleanId(idM[1]);
			if (!id || seen.has(id)) return;
			seen.add(id);
			const title =
				$a.attr('title') || $a.text().replace(/\s+/g, ' ').trim() || id;
			const cover = imgSrc($a.closest('article, .item, .post, li, div'));
			const isSeries =
				forceType
					? forceType === 'series'
					: /\/(?:drama|tvshows)\//i.test(href);
			const item: MovieTitle = {
				id,
				sourceId: SOURCE_ID,
				kind: 'movie',
				title,
				cover: cover || undefined,
				contentType: isSeries ? 'series' : 'movie'
			};
			if (isSeries) item.episodeBadge = 'SERIES';
			out.push(item);
		});
	}

	return out.slice(0, limit);
}

/* ───────── source ───────── */

export class MovieffmMovieSource implements IMovieSource {
	id = SOURCE_ID;
	name = SOURCE_NAME;
	kind = 'movie' as const;
	supportsSearch = true;
	supportsLatest = true;
	supportsDownload = false;

	meta = { flag: 'tw', lang: 'ZH', isR18: false };

	private async enrichSeriesBadges(items: MovieTitle[]): Promise<MovieTitle[]> {
		const targets = items.filter(
			(item) => item.contentType === 'series' && !item.totalEpisodes
		);
		await Promise.all(
			targets.map(async (item) => {
				try {
					const detail = await this.detail(item.id);
					if (detail.totalEpisodes != null) {
						item.totalEpisodes = detail.totalEpisodes;
						item.episodeBadge = `EP.${detail.totalEpisodes}`;
					}
				} catch {
					// Keep the generic SERIES badge as a fallback.
				}
			})
		);
		return items;
	}

	async latest(page = 1): Promise<MovieTitle[]> {
		const p = Math.max(1, Number(page) || 1);
		const half = Math.ceil(PAGE_SIZE / 2);
		const seen = new Set<string>();
		const movies: MovieTitle[] = [];
		const series: MovieTitle[] = [];

		const moviePaths =
			p <= 1
				? ['/movies/?orderby=modified', '/movies/?orderby=date', '/movies/']
				: [`/movies/page/${p}/`, `/movies/?paged=${p}`];

		const seriesPaths =
			p <= 1
				? [
						'/tvshows/?orderby=modified',
						'/drama/?orderby=modified',
						'/tvshows/?orderby=date',
						'/drama/?orderby=date',
						'/tvshows/',
						'/drama/'
					]
				: [
						`/tvshows/page/${p}/`,
						`/drama/page/${p}/`,
						`/tvshows/?paged=${p}`,
						`/drama/?paged=${p}`
					];

		for (const path of moviePaths) {
			try {
				const html = await fetchHtml(path);
				if (!html || html.length < 2000) continue;
				if (/Attention Required|Just a moment/i.test(html)) continue;
				const cards = parseCards(cheerio.load(html), half + 4, 'movie');
				for (const c of cards) {
					if (seen.has(c.id)) continue;
					seen.add(c.id);
					c.contentType = 'movie';
					delete (c as any).episodeBadge;
					delete (c as any).totalEpisodes;
					movies.push(c);
					if (movies.length >= half) break;
				}
				if (movies.length >= half) break;
			} catch {
				/* next */
			}
		}

		for (const path of seriesPaths) {
			try {
				const html = await fetchHtml(path);
				if (!html || html.length < 2000) continue;
				if (/Attention Required|Just a moment/i.test(html)) continue;
				const cards = parseCards(cheerio.load(html), half + 4, 'series');
				for (const c of cards) {
					if (seen.has(c.id)) continue;
					seen.add(c.id);
					c.contentType = 'series';
					if (!c.episodeBadge) c.episodeBadge = 'SERIES';
					series.push(c);
					if (series.length >= half) break;
				}
				if (series.length >= half) break;
			} catch {
				/* next */
			}
		}

		const mixed: MovieTitle[] = [];
		const max = Math.max(movies.length, series.length);
		for (let i = 0; i < max && mixed.length < PAGE_SIZE; i++) {
			if (i < movies.length) mixed.push(movies[i]);
			if (i < series.length && mixed.length < PAGE_SIZE) mixed.push(series[i]);
		}
		return this.enrichSeriesBadges(mixed);
	}

	async search(query: string, page = 1): Promise<MovieTitle[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(page) || 1);

		const paths = [
			`/xssearch?q=${encodeURIComponent(q)}&f=_all${p > 1 ? `&p=${p}` : ''}`,
			`/?s=${encodeURIComponent(q)}${p > 1 ? `&paged=${p}` : ''}`
		];

		for (const path of paths) {
			try {
				const html = await fetchHtml(path);
				if (!html || html.length < 1000) continue;
				const cards = parseCards(cheerio.load(html), PAGE_SIZE);
				if (cards.length) return this.enrichSeriesBadges(cards);
			} catch {
				/* next */
			}
		}
		return [];
	}

	async detail(id: string): Promise<MovieTitle> {
		const clean = cleanId(id);
		const isEp = /\/ep-\d+/i.test(String(id));
		const { id: seriesId, ep } = isEp ? episodeParts(id) : { id: clean, ep: '' };

		const candidates = [
			`${BASE}/drama/${seriesId}/`,
			`${BASE}/movies/${seriesId}/`,
			`${BASE}/tvshows/${seriesId}/`,
			`${BASE}/drama/${encodeURIComponent(seriesId)}/`
		];

		let html = '';
		for (const url of candidates) {
			try {
				html = await fetchHtml(url);
				if (
					html &&
					html.length > 2000 &&
					!/Attention Required|Just a moment|you have been blocked/i.test(html)
				) {
					break;
				}
				html = '';
			} catch {
				/* next */
			}
		}

		const $ = cheerio.load(html || '');

		const title =
			$('h1, .entry-title, .movie-title, .title-detail, .module-info-heading h1, .hl-dc-title')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('title').text().split(/[-|–|｜]/)[0].trim() ||
			seriesId;

		const cover = imgSrc(
			$(
				'.poster img, .movie-poster img, .thumb img, .module-item-pic img, .hl-dc-pic img, img.wp-post-image'
			).first()
		);

		const description = (
			$(
				'.entry-content p, .movie-description, .description, .plot, #info, .synopsys, .wp-content p, .content p'
			)
				.first()
				.text() ||
			$('meta[name="description"]').attr('content') ||
			''
		)
			.replace(/<[^>]+>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 2000);

		let status: string | undefined;
		let year: number | undefined;
		let rating: number | undefined;
		const genres: string[] = [];
		let contentType: 'movie' | 'series' = 'movie';

		$('.module-info-item, .hl-datas, .info-item, .movie-meta, .meta, li, .custom_fields, .data').each(
			(_, el) => {
				const t = $(el).text().replace(/\s+/g, ' ').trim();
				if (!status) {
					const sm = t.match(/狀態[：:]\s*([^\s/]+)/);
					if (sm) {
						status = sm[1];
						if (/完結|完结|已完結/i.test(status)) status = 'Completed';
						else if (/更新|連載|连载/i.test(status)) status = 'Ongoing';
					}
				}
				if (!year) year = parseYear(t);
				if (!rating) {
					const sc = t.match(/(?:評分|评分|IMDb|Rating)[：:\s]*(\d+(?:\.\d+)?)/i);
					if (sc) rating = parseFloat(sc[1]);
				}
				if (/電視劇|连续剧|TV\s*Show|Serie/i.test(t)) contentType = 'series';
			}
		);

		$('a[href*="/genre/"], a[href*="/genres/"], a[href*="genres="], a[href*="/tvtype/"], a[href*="/category/"]').each(
			(_, a) => {
				const g = $(a).text().replace(/\s+/g, ' ').trim();
				if (g && g.length < 20 && !genres.includes(g)) genres.push(g);
			}
		);


		const numericId = extractNumericPostId(html || '');
		if (numericId && numericId !== seriesId) {
			try {
				const htmlNum = await fetchHtml(`/drama/${numericId}/`);
				if (htmlNum && htmlNum.length > 2000 && parseVueVideourls(htmlNum).length) {
					html = htmlNum;
				} else {
					const htmlNum2 = await fetchHtml(`/movies/${numericId}/`);
					if (htmlNum2 && htmlNum2.length > 2000 && parseVueVideourls(htmlNum2).length) {
						html = htmlNum2;
					}
				}
			} catch {
				/* keep original html */
			}
		}

		const vueSources = parseVueVideourls(html || '');

		let episodes = episodesFromVue(vueSources, seriesId);
		const bodySlice = $('body').text().replace(/\s+/g, ' ').slice(0, 4000);
		let totalFromText = 0;
		const seasonTotals: number[] = [];
		$('.se-c .title').each((_, el) => {
			const text = $(el).text().replace(/\s+/g, ' ').trim();
			const m =
				text.match(/全\s*(\d{1,3})\s*集/) ||
				text.match(/(?:更新至|更新第)\s*0*(\d{1,3})\s*集/);
			if (m) seasonTotals.push(parseInt(m[1], 10));
		});
		if (seasonTotals.length) {
			totalFromText = seasonTotals.reduce((sum, n) => sum + n, 0);
		} else {
			const totalM =
				bodySlice.match(/全\s*(\d{1,3})\s*集/) ||
				bodySlice.match(/(?:更新至|更新第)\s*0*(\d{1,3})\s*集/) ||
				bodySlice.match(/共\s*(\d{1,3})\s*集/);
			totalFromText = totalM ? parseInt(totalM[1], 10) : 0;
		}

		if (totalFromText > 0) {
			episodes = episodes.filter((episode) => (episode.number || 0) <= totalFromText);
			episodes = fillEpisodeRange(episodes, seriesId, totalFromText);
		}

		if (/\/drama\/|\/tvshows\//i.test(html || '')) contentType = 'series';
		else if (/\/movies\//i.test(html || '')) contentType = 'movie';
		else if (episodes.length > 1) contentType = 'series';

		const maxEp = episodes.length
			? Math.max(...episodes.map((e) => e.number || 0))
			: undefined;

		const item: MovieTitle = {
			id: seriesId,
			sourceId: SOURCE_ID,
			kind: 'movie',
			title,
			cover: cover || undefined,
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			year,
			rating,
			status,
			contentType,
			totalEpisodes: maxEp,
			episodeBadge:
				contentType === 'series' && maxEp ? `EP.${maxEp}` : undefined
		};

		if (episodes.length) {
			(item as any).episodes = episodes;
		}

		if (isEp && ep) {
			const epn = parseFloat(ep) || 1;
			const streams = streamsFromVue(vueSources, epn);
			if (streams.length) {
				(item as any).streams = streams;
				(item as any).servers = streams.map((s) => ({
					id: s.serverId,
					name: s.serverName
				}));
			}
		} else if (contentType === 'movie' && vueSources.length) {
			const epn = episodes[0]?.number || 1;
			const streams = streamsFromVue(vueSources, epn);
			if (streams.length) {
				(item as any).streams = streams;
				(item as any).servers = streams.map((s) => ({
					id: s.serverId,
					name: s.serverName
				}));
			}
		}

		return item;
	}


	async streams(id: string): Promise<MovieStream[]> {
		const { id: seriesId, ep } = episodeParts(id);
		const epn = parseFloat(ep) || 1;

		const tryPaths = [
			`/drama/${seriesId}/`,
			`/movies/${seriesId}/`,
			`/tvshows/${seriesId}/`
		];

		const load = async (path: string): Promise<string> => {
			try {
				const html = await fetchHtml(path);
				if (!html || html.length < 500) return '';
				if (/Attention Required|Just a moment|you have been blocked/i.test(html)) {
					return '';
				}
				return html;
			} catch {
				return '';
			}
		};

		let html = '';
		for (const path of tryPaths) {
			html = await load(path);
			if (html) break;
		}
		if (!html) return [];

		let sources = parseVueVideourls(html);
		const postId = extractNumericPostId(html);
		if ((!sources.length || !/^\d+$/.test(seriesId)) && postId && postId !== seriesId) {
			for (const path of [`/drama/${postId}/`, `/movies/${postId}/`, `/tvshows/${postId}/`]) {
				const html2 = await load(path);
				if (!html2) continue;
				const s2 = parseVueVideourls(html2);
				if (s2.length) {
					html = html2;
					sources = s2;
					break;
				}
			}
		}

		if (!sources.length) {
			const m = html.match(/videourl\s*:\s*['"]([A-Za-z0-9+/=]+)['"]/);
			if (m) {
				const url = b64Url(m[1]);
				if (url && !isYoutubeOrTrailer(url)) {
					return [
						{
							serverId: 'src1',
							serverName: '源1',
							type: 'raw',
							quality: 'auto',
							url,
							embedUrl: url,
							headers: { Referer: BASE + '/', 'User-Agent': UA }
						}
					];
				}
			}
			return [];
		}

		let targetEp = epn;
		if (!/\/ep-\d+/i.test(String(id))) {
			const all = episodesFromVue(sources, seriesId);
			if (all.length) targetEp = all[0].number || 1;
		}

		let streams = streamsFromVue(sources, targetEp);

		if (!streams.length) {
			const best = sources.reduce((a, b) => (b.length > a.length ? b : a), sources[0]);
			const idx = Math.round(targetEp) - 1;
			if (idx >= 0 && idx < best.length) {
				const url = b64Url(best[idx].url);
				if (url && !isYoutubeOrTrailer(url)) {
					streams = [
						{
							serverId: 'src-idx',
							serverName: `源 · 第${targetEp}集`,
							type: 'raw',
							quality: 'auto',
							url,
							embedUrl: url,
							headers: { Referer: BASE + '/', 'User-Agent': UA }
						}
					];
					sources.forEach((src, si) => {
						if (src === best) return;
						if (idx >= src.length) return;
						const u = b64Url(src[idx].url);
						if (!u || isYoutubeOrTrailer(u) || streams.some((s) => s.url === u)) return;
						streams.push({
							serverId: `src${si}-idx`,
							serverName: `源${si + 1} · 第${targetEp}集`,
							type: 'raw',
							quality: 'auto',
							url: u,
							embedUrl: u,
							headers: { Referer: BASE + '/', 'User-Agent': UA }
						});
					});
				}
			}
		}

		return streams;
	}

}

export const movieffmSource = new MovieffmMovieSource();
export default movieffmSource;
