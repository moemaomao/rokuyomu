/**
 * Oppadrama Source
 * https://v3.oppadrama.cc/
 *
 * Themesia-style drama/series site (WordPress).
 *
 * Latest: section "Update Episode Terbaru" on / and /page/{n}/
 * Search: /?s={query}  (+ /page/{n}/?s={query})
 * Series list: /series/?order=update&page={n}
 * Detail: /{series-slug}/
 * Episode streams: base64 mirror <option> → iframe
 *   - Prefer Origin / hosts with frame-ancestors * (playable in app iframe)
 *   - Icefile only allows *.oppadrama.cc — still returned but ranked last
 * Downloads: icefile download + file hosts
 *
 * Uses fetchWithCf for Cloudflare challenge handling.
 */

import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	IAnimeSource,
} from '../../types-anime';
import type { IMovieSource as MovieRegistrySource, MovieTitle } from '../../types-movie';

const BASE = 'https://v3.oppadrama.cc';
const SOURCE_ID = 'oppadrama';
const TARGET_LATEST = 24;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const RESTRICTED_EMBED_HOSTS = /icefile\.biz\.id/i;
const PREFERRED_EMBED_HOSTS = /embedorigin\.cc|origin\.|filemoon|streamtape|dood|megaup|mp4upload|vidhide|luluvid/i;

async function fetchHtml(url: string): Promise<string> {
	return fetchWithCf(url, {
		headers: {
			'User-Agent': UA,
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
			Referer: BASE + '/',
		},
	});
}

function absoluteUrl(href: string): string {
	if (!href) return '';
	if (href.startsWith('http')) return href;
	if (href.startsWith('//')) return 'https:' + href;
	return BASE + (href.startsWith('/') ? href : '/' + href);
}

function decodeHtmlEntities(text: string): string {
	return text
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&apos;/g, "'")
		.replace(/&#8217;/g, "'")
		.replace(/&#8220;/g, '"')
		.replace(/&#8221;/g, '"');
}

function slugFromUrl(href: string): string {
	try {
		const u = new URL(absoluteUrl(href));
		const parts = u.pathname.split('/').filter(Boolean);
		return parts[parts.length - 1] || '';
	} catch {
		return '';
	}
}

function seriesIdFromSlug(slug: string): string {
	return slug
		.replace(/-episode-\d+(?:-.*)?$/i, '')
		.replace(/\/+$/, '')
		.trim();
}

function parseEpisodeNumber(text: string): number | undefined {
	const m =
		text.match(/(?:Ep(?:isode)?\.?\s*|E)(\d+)/i) ||
		text.match(/\b(\d+)\s*(?:END)?$/i);
	if (!m) return undefined;
	const n = parseInt(m[1], 10);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseYear(text: string): number | undefined {
	const m = text.match(/\b(19|20)\d{2}\b/);
	return m ? parseInt(m[0], 10) : undefined;
}

function cleanTitle(raw: string): string {
	return decodeHtmlEntities(raw)
		.replace(/\s*Episode\s+\d+.*$/i, '')
		.replace(/\s+Sub\s*Indo.*$/i, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function extractIframeSrc(htmlFragment: string): string | undefined {
	const m =
		htmlFragment.match(/src=["']([^"']+)["']/i) ||
		htmlFragment.match(/SRC=["']([^"']+)["']/i);
	return m?.[1]?.trim();
}

function decodeMirrorOption(value: string): string | undefined {
	if (!value) return undefined;
	try {
		const decoded = Buffer.from(value, 'base64').toString('utf8');
		return extractIframeSrc(decoded) || undefined;
	} catch {
		return undefined;
	}
}

function normalizeCover(src: string | undefined): string {
	if (!src) return '';
	let url = absoluteUrl(src.trim());
	if (!url) return '';

	try {
		const u = new URL(url);
		if (/\.wp\.com$/i.test(u.hostname) || /i\d\.wp\.com/i.test(u.hostname)) {
			u.search = '';
			url = u.toString();
		}
	} catch {
		// keep as-is
	}

	return url;
}

function extractCover($: cheerio.CheerioAPI): string {
	const candidates: string[] = [];

	const push = (v?: string) => {
		if (v && v.trim()) candidates.push(v.trim());
	};

	push($('.thumbook .thumb img').first().attr('src'));
	push($('.thumbook img').first().attr('src'));
	push($('.bigcontent .thumb img').first().attr('src'));
	push($('.ime img').first().attr('src'));
	push($('.thumb img').first().attr('src'));

	$('.thumbook img, .bigcontent img, .ime img, .thumb img').each((_, el) => {
		const $img = $(el);
		push($img.attr('data-src'));
		push($img.attr('data-lazy-src'));
		push($img.attr('data-original'));
		push($img.attr('src'));
	});

	push($('meta[property="og:image"]').attr('content'));
	push($('meta[name="twitter:image"]').attr('content'));
	$('script[type="application/ld+json"]').each((_, el) => {
		try {
			const data = JSON.parse($(el).html() || '');
			const img = data?.image || data?.thumbnailUrl;
			if (typeof img === 'string') push(img);
			else if (Array.isArray(img) && img[0]) push(String(img[0]));
			else if (img?.url) push(String(img.url));
		} catch {
			// ignore
		}
	});

	const ranked = candidates
		.map(normalizeCover)
		.filter(Boolean)
		.sort((a, b) => {
			const score = (u: string) => {
				let s = 0;
				if (/wp-content\/uploads/i.test(u)) s += 5;
				if (/i\d\.wp\.com/i.test(u)) s += 3;
				if (/resize=/i.test(u)) s -= 1;
				if (/avatar|emoji|logo|icon/i.test(u)) s -= 10;
				return s;
			};
			return score(b) - score(a);
		});

	return ranked[0] || '';
}

function parseCard($: cheerio.CheerioAPI, el: Element): Anime | null {
	const root = $(el);
	const anchor = root.is('a.tip')
		? root
		: root.find('a.tip, a[itemprop="url"]').first();
	if (!anchor.length) return null;

	const href = anchor.attr('href') || '';
	if (!href || /\/(genre|country|network|cast|director|series\/?\?)/i.test(href)) {
		return null;
	}

	const rawSlug = slugFromUrl(href);
	if (!rawSlug || rawSlug === 'page' || rawSlug === 'series') return null;

	const isEpisode = /episode-\d+/i.test(rawSlug);
	const id = isEpisode ? seriesIdFromSlug(rawSlug) : rawSlug;
	if (!id) return null;

	const title =
		cleanTitle(
			anchor.find('.tt').clone().children().remove().end().text() ||
				anchor.find('.tt').first().text() ||
				anchor.attr('title') ||
				anchor.find('h2').text() ||
				''
		) || cleanTitle(id.replace(/-/g, ' '));

	if (!title) return null;

	const img = anchor.find('img').first();
	const cover = normalizeCover(
		img.attr('src') ||
			img.attr('data-src') ||
			img.attr('data-lazy-src') ||
			img.attr('data-original') ||
			''
	);

	const epx = anchor.find('.epx').first().text().trim();
	const typez = anchor.find('.typez').first().text().trim();
	const statusText =
		anchor.find('.status').first().text().trim() ||
		(/ongoing/i.test(epx)
			? 'Ongoing'
			: /completed|end/i.test(epx)
				? 'Completed'
				: undefined);

	const latestEpisode =
		parseEpisodeNumber(epx) ??
		(isEpisode ? parseEpisodeNumber(rawSlug) : undefined);

	const year = parseYear(title) || parseYear(anchor.attr('title') || '');

	return {
		id,
		title,
		cover,
		sourceId: SOURCE_ID,
		type: typez || undefined,
		status: statusText || undefined,
		latestEpisode,
		year,
	};
}

function collectCards(
	$: cheerio.CheerioAPI,
	opts?: { preferLatestSection?: boolean }
): Anime[] {
	const results: Anime[] = [];
	const seen = new Set<string>();

	const push = (el: Element) => {
		const item = parseCard($, el);
		if (!item || seen.has(item.id)) return;
		seen.add(item.id);
		results.push(item);
	};

	if (opts?.preferLatestSection) {
		let scoped: cheerio.Cheerio<Element> | null = null;
		$('.bixbox, .releases, h3, h1').each((_, el) => {
			if (scoped) return;
			const t = $(el).text();
			if (/Update Episode Terbaru|Latest Update|Terbaru/i.test(t) && t.length < 80) {
				const box = $(el).closest('.bixbox');
				scoped = (box.length ? box : $(el).parent()) as cheerio.Cheerio<Element>;
			}
		});

		if (scoped) {
			scoped.find('article.bs, .bsx').each((_, el) => push(el));
		}
	}

	if (results.length === 0) {
		$('article.bs, .listupd .bsx, .bsx').each((_, el) => push(el));
	}

	return results;
}

function listLatestUrl(page: number): string {
	const p = Math.max(1, page | 0);
	return p <= 1 ? `${BASE}/` : `${BASE}/page/${p}/`;
}

function searchUrl(query: string, page: number): string {
	const q = encodeURIComponent(query.trim());
	const p = Math.max(1, page | 0);
	return p <= 1 ? `${BASE}/?s=${q}` : `${BASE}/page/${p}/?s=${q}`;
}

function seriesListUrl(page: number): string {
	const p = Math.max(1, page | 0);
	const base = `${BASE}/series/?status=&type=&order=update`;
	return p <= 1 ? base : `${BASE}/series/page/${p}/?status=&type=&order=update`;
}

function parseInfoSpans($: cheerio.CheerioAPI): Record<string, string> {
	const info: Record<string, string> = {};
	$('.info-content .spe span, .infox .spe span, .bigcontent .spe span').each((_, el) => {
		const raw = $(el).text().replace(/\s+/g, ' ').trim();
		const m = raw.match(/^([^:]+):\s*(.+)$/);
		if (m) {
			const key = m[1].trim().toLowerCase();
			info[key] = m[2].trim();
		}
	});
	return info;
}

function getInfo(
	info: Record<string, string>,
	...keys: string[]
): string | undefined {
	for (const k of keys) {
		const v = info[k.toLowerCase()];
		if (v) return v;
	}
	return undefined;
}

function embedPriority(url: string): number {
	if (PREFERRED_EMBED_HOSTS.test(url)) return 0;
	if (RESTRICTED_EMBED_HOSTS.test(url)) return 100;
	return 50;
}

export class OppadramaSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = SOURCE_ID;
	name = 'Oppadrama';
	baseUrl = BASE;

	async getLatestAnime(
		page = 1,
		_opts?: { type?: string }
	): Promise<Anime[]> {
		const p = Math.max(1, page | 0);
		const html = await fetchHtml(listLatestUrl(p));
		const $ = cheerio.load(html);
		let items = collectCards($, { preferLatestSection: true });

		if (items.length < TARGET_LATEST && items.length > 0) {
			try {
				const html2 = await fetchHtml(listLatestUrl(p + 1));
				const $2 = cheerio.load(html2);
				const more = collectCards($2, { preferLatestSection: true });
				const seen = new Set(items.map((i) => i.id));
				for (const m of more) {
					if (seen.has(m.id)) continue;
					seen.add(m.id);
					items.push(m);
					if (items.length >= TARGET_LATEST) break;
				}
			} catch {
				// ignore pad failure
			}
		}

		if (items.length === 0) {
			const listHtml = await fetchHtml(seriesListUrl(p));
			const $list = cheerio.load(listHtml);
			items = collectCards($list);
		}

		return items.slice(0, TARGET_LATEST);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = query.trim();
		if (!q) return [];
		const page = Math.max(1, opts?.page ?? 1);
		const html = await fetchHtml(searchUrl(q, page));
		const $ = cheerio.load(html);
		return collectCards($).slice(0, TARGET_LATEST);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = animeId
			.replace(/^\/+|\/+$/g, '')
			.replace(/-episode-\d+(?:-.*)?$/i, '');
		const url = `${BASE}/${slug}/`;
		const html = await fetchHtml(url);
		const $ = cheerio.load(html);

		const title =
			cleanTitle(
				$('h1.entry-title, h1[itemprop="headline"], h1').first().text() ||
					$('title').text().split(/[|«‹\-–]/)[0] ||
					slug
			) || slug;

		const cover = extractCover($);

		const info = parseInfoSpans($);

		const status =
			getInfo(info, 'status') ||
			$('.status').first().text().trim() ||
			undefined;

		const type =
			getInfo(info, 'tipe', 'type') ||
			$('.typez').first().text().trim() ||
			undefined;

		const released =
			getInfo(info, 'dirilis', 'released', 'rilis', 'release') || undefined;

		const duration = getInfo(info, 'durasi', 'duration') || undefined;

		const country = getInfo(info, 'negara', 'country');
		const network = getInfo(info, 'network');
		const director = getInfo(info, 'sutradara', 'director');
		const artists = getInfo(info, 'artis', 'cast', 'pemeran');
		const totalEpisodes =
			getInfo(info, 'episode', 'episodes', 'total episode') || undefined;

		const year =
			parseYear(released || '') ||
			parseYear(title) ||
			parseYear($('meta[property="article:published_time"]').attr('content') || '');

		const genres: string[] = [];
		$('.genxed a, .info-content .genxed a, a[rel="tag"][href*="/genre/"]').each(
			(_, el) => {
				const g = $(el).text().trim();
				if (g && g.length < 40 && !genres.includes(g)) genres.push(g);
			}
		);

		const altRaw =
			$('.alter, .alternative, .seriestualt').first().text().trim() ||
			getInfo(
				info,
				'judul lain',
				'alternative',
				'alternatif',
				'other name',
				'synonyms'
			);
		const synonyms = altRaw
			? altRaw
					.split(/[,;/|]/)
					.map((s) => decodeHtmlEntities(s.trim()))
					.filter(Boolean)
			: undefined;

		let description =
			$('.entry-content[itemprop="description"]').text() ||
			$('.entry-content .desc').text() ||
			$('[itemprop="description"]').first().text() ||
			$('meta[name="description"]').attr('content') ||
			'';
		description = decodeHtmlEntities(description.replace(/\s+/g, ' ').trim());

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.rating strong, .rating-prc .rtp .rtb span').first().text().trim() ||
			undefined;

		const studios = network
			? network
					.split(/[,/]/)
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;
		const producers = studios;

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		$('.eplister ul li a, .episodelist ul li a, .eplister a').each((_, el) => {
			const a = $(el);
			const href = a.attr('href') || '';
			if (!href) return;
			const epSlug = slugFromUrl(href);
			if (!epSlug || seenEp.has(epSlug)) return;
			seenEp.add(epSlug);

			const numText =
				a.find('.epl-num').text().trim() ||
				a.find('.epl-title').text() ||
				epSlug;
			const number =
				parseEpisodeNumber(numText) ||
				parseEpisodeNumber(epSlug) ||
				episodes.length + 1;

			const epTitle =
				decodeHtmlEntities(a.find('.epl-title').text().trim()) ||
				`Episode ${number}`;
			const date = a.find('.epl-date').text().trim() || undefined;

			episodes.push({
				id: epSlug,
				title: epTitle,
				number,
				date,
			});
		});

		episodes.sort((a, b) => a.number - b.number);

		const latestEpisode =
			episodes.length > 0
				? episodes[episodes.length - 1].number
				: parseEpisodeNumber(totalEpisodes || '');

		return {
			id: slug,
			title,
			cover,
			sourceId: SOURCE_ID,
			type,
			status,
			latestEpisode,
			year,
			description,
			genres,
			studios,
			producers,
			synonyms,
			duration,
			totalEpisodes,
			released,
			score,
			episodes,
			...(country ? { country } : {}),
			...(director ? { director } : {}),
			...(artists ? { cast: artists } : {}),
			...(network ? { network } : {}),
		} as AnimeDetails;
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const slug = episodeId.replace(/^\/+|\/+$/g, '');
		const url = `${BASE}/${slug}/`;
		const html = await fetchHtml(url);
		const $ = cheerio.load(html);

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (
			label: string,
			streamUrl: string,
			type: AnimeStreamSource['type']
		) => {
			let u = streamUrl.trim();
			if (!u || seen.has(u)) return;
			if (/embedorigin\.cc/i.test(u)) {
				u = u.replace(/\/+$/, '');
			}
			seen.add(u);
			streams.push({ label, url: absoluteUrl(u) || u, type });
		};

		$('select.mirror option[value], select[name="mirror"] option[value]').each(
			(_, el) => {
				const val = ($(el).attr('value') || '').trim();
				const name = $(el).text().trim() || 'Server';
				if (!val || name.toLowerCase().includes('pilih')) return;
				const src = decodeMirrorOption(val);
				if (src) {
					const restricted = RESTRICTED_EMBED_HOSTS.test(src);
					const label = restricted ? `${name} (open in new tab)` : name;
					push(label, src, 'embed');
				}
			}
		);

		$('#pembed iframe, .player-embed iframe, iframe').each((_, el) => {
			const src = $(el).attr('src') || $(el).attr('data-src') || '';
			if (!src || /youtube\.com|youtu\.be/i.test(src)) return;
			const restricted = RESTRICTED_EMBED_HOSTS.test(src);
			push(restricted ? 'Default (open in new tab)' : 'Default', src, 'embed');
		});

		const downloadHosts =
			/icefile|workers\.dev|googleapis|googleusercontent|mediafire|zippyshare|gofile|pixeldrain|krakenfiles|mega\.nz|drive\.google/i;

		$('a[href]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			const text = $(el).text().replace(/\s+/g, ' ').trim();
			if (!href.startsWith('http')) return;
			if (
				/oppadrama\.cc|t\.me|telegram|menujupenta|facebook|twitter|instagram/i.test(
					href
				)
			) {
				return;
			}

			const isDownloadLabel = /download|mkv|mp4|480p|720p|1080p|360p|batch/i.test(
				text
			);
			const isDownloadHost = downloadHosts.test(href);

			if (isDownloadLabel || isDownloadHost) {
				const label =
					text && text.length < 60 && !/^https?:/i.test(text)
						? `Download · ${text}`
						: 'Download';
				if (/exe\.io|ouo\.io|bit\.ly|cutt\.ly/i.test(href) && !isDownloadHost) {
					return;
				}
				push(label, href, 'download');
			}
		});

		for (const s of [...streams]) {
			if (s.type === 'embed' && /icefile\.biz\.id\/embed\//i.test(s.url)) {
				const dl = s.url.replace(/\/embed\//, '/download/');
				push('Download · Icefile', dl, 'download');
			}
		}

		streams.sort((a, b) => {
			const typeOrder = (t: string) => (t === 'embed' ? 0 : t === 'download' ? 1 : 2);
			const d = typeOrder(a.type) - typeOrder(b.type);
			if (d !== 0) return d;
			if (a.type === 'embed') return embedPriority(a.url) - embedPriority(b.url);
			return 0;
		});

		return streams;
	}
}

export const oppadramaSource = new OppadramaSource();
export default oppadramaSource;

function asMovieTitle(item: Anime | AnimeDetails): MovieTitle {
	const details = 'episodes' in item ? item : undefined;
	const episodeCount =
		details?.totalEpisodes || details?.episodes?.length || item.latestEpisode;
	const rating = details?.score ? Number.parseFloat(details.score) : undefined;

	return {
		id: item.id,
		sourceId: item.sourceId,
		kind: 'movie',
		contentType: 'series',
		lang: 'id',
		title: item.title,
		cover: item.cover || '',
		description: details?.description,
		genres: details?.genres,
		year: item.year,
		status: item.status,
		rating: rating != null && Number.isFinite(rating) ? rating : undefined,
		totalEpisodes: episodeCount,
		episodeBadge:
			item.latestEpisode == null ? undefined : String(item.latestEpisode),
		episodes: details?.episodes?.map(({ id, title, number }) => ({
			id,
			title,
			number,
		})),
	};
}

export const oppadramaMovieSource: MovieRegistrySource = {
	id: oppadramaSource.id,
	name: oppadramaSource.name,
	kind: 'movie',
	meta: oppadramaSource.meta,
	supportsSearch: true,
	supportsLatest: true,
	supportsDownload: true,
	async latest(page = 1) {
		return (await oppadramaSource.getLatestAnime(page)).map(asMovieTitle);
	},
	async search(query, page = 1) {
		return (await oppadramaSource.searchAnime(query, { page })).map(asMovieTitle);
	},
	async detail(id) {
		return asMovieTitle(await oppadramaSource.getAnimeDetails(id));
	},
	async streams(id) {
		const streams = await oppadramaSource.getEpisodeStreams(id);
		return streams.map((stream, index) => ({
			serverId:
				stream.type === 'download' ? `dl-${index + 1}` : `oppa-${index + 1}`,
			serverName: stream.label,
			type: 'sub' as const,
			url: stream.url,
			...(stream.type === 'embed' ? { embedUrl: stream.url } : {}),
		}));
	},
};
