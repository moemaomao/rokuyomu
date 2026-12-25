/**
 * Ohentai (ohentai.org)
 *
 * Latest  : /  &  /?sort=publish_time&p={n}
 * Search  : /search.php?search={q}&p={n}  (+ fallback tagsearch)
 * Detail  : /detail.php?vid={base64}   → internal id: /detail/{base64}
 * Series  : /sery_video.php?seryid={base64} → internal id: /series/{base64}
 * Streams : JWPlayer sources:[{"file":"..."}] + iframe hosts + download
 *
 * IMPORTANT: never put "?" in IDs. Frontend route /anime/series/[source]/[...id]
 * treats "?" as the page query string and drops the rest (vid/seryid lost).
 * We store path-safe IDs and map them back to real site paths on fetch.
 *
 * Fix 2026-12:
 * - Path-safe IDs (/detail/xxx, /series/yyy)
 * - Series link no longer picks sidebar "Random Hentai"
 * - Cover / title / episodes on series pages more reliable
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

const PER_PAGE_TARGET = 24;

const BAD_SERIES_TEXT =
	/random\s*hentai|all\s*series|view\s*all|more\s*series|tags?|discord|partner|sponsored|create\s*your|ai\s*slut|stripchat|live\s*cams/i;

export class OhentaiSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'ohentai';
	name = 'Ohentai';
	baseUrl = 'https://ohentai.org';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}/${url.replace(/^\/+/, '')}`;
	}

	private cleanId(link: string): string {
		let raw = (link || '').trim();
		if (!raw) return '/';

		if (raw.startsWith('http')) {
			try {
				const u = new URL(raw);
				raw = u.pathname + u.search;
			} catch {
				/* ignore */
			}
		}
		if (!raw.startsWith('/')) raw = `/${raw}`;

		const internalDetail = raw.match(/^\/detail\/([^/?#]+)/i);
		if (internalDetail) return `/detail/${decodeURIComponent(internalDetail[1])}`;

		const internalSeries = raw.match(/^\/series\/([^/?#]+)/i);
		if (internalSeries) return `/series/${decodeURIComponent(internalSeries[1])}`;

		const vid = raw.match(/[?&]vid=([^&#]+)/i)?.[1] || raw.match(/detail\.php\/vid\/([^/?#]+)/i)?.[1];
		if (vid || /detail\.php/i.test(raw)) {
			const v = vid || '';
			if (v) return `/detail/${decodeURIComponent(v)}`;
		}

		const sery =
			raw.match(/[?&]seryid=([^&#]+)/i)?.[1] ||
			raw.match(/sery_video\.php\/seryid\/([^/?#]+)/i)?.[1];
		if (sery || /sery_video\.php/i.test(raw)) {
			const s = sery || '';
			if (s) return `/series/${decodeURIComponent(s)}`;
		}

		return raw.replace(/\/+$/, '') || '/';
	}

	private toSitePath(id: string): string {
		const c = this.cleanId(id);
		const d = c.match(/^\/detail\/(.+)$/i);
		if (d) return `/detail.php?vid=${encodeURIComponent(d[1])}`;
		const s = c.match(/^\/series\/(.+)$/i);
		if (s) return `/sery_video.php?seryid=${encodeURIComponent(s[1])}`;
		if (/detail\.php\?vid=/i.test(c) || /sery_video\.php\?seryid=/i.test(c)) return c;
		return c;
	}

	private isDetailPath(path: string): boolean {
		const c = this.cleanId(path);
		return /^\/detail\//i.test(c) || /detail\.php\?vid=/i.test(path);
	}

	private isSeriesPath(path: string): boolean {
		const c = this.cleanId(path);
		return /^\/series\//i.test(c) || /sery_video\.php\?seryid=/i.test(path);
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-original') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private isLikelyCover(url: string): boolean {
		const u = url.toLowerCase();
		if (!u || u.startsWith('data:')) return false;
		if (/favicon|logo|sprite|emoji|avatar|badge|ads?|1x1|pixel|blank|placeholder/i.test(u))
			return false;
		if (/video_data|thumb|cover|episode|screenshot|\.(jpe?g|png|webp)/i.test(u)) return true;
		return false;
	}

	private extractCover($card: cheerio.Cheerio<any>): string {
		const $img = $card.find('img').first();
		const src = this.imgSrc($img);
		if (!src) return '';
		return this.absUrl(src);
	}

	private cleanTitle(raw: string): string {
		let t = String(raw || '')
			.replace(/\s+/g, ' ')
			.replace(/^[>\s#*\-]+/, '')
			.replace(/\s*[|–—-]\s*Ohentai\.org.*$/i, '')
			.replace(/\s*Hentai Video Stream\s*\|\s*Watch.*$/i, '')
			.replace(/\s*\|\s*Watch in 720p,?\s*1080p at Ohentai\.org.*$/i, '')
			.replace(/^\s*(SUBBED|RAW|HD|UNCENSORED)\s*/i, '')
			.trim();
		if (/watch hentai video in (720p,?\s*)?1080p hd/i.test(t)) return '';
		if (/^hentai video stream(?:\s*\|.*)?$/i.test(t)) return '';
		if (/^ohentai(\.org)?$/i.test(t)) return '';
		if (/^(description|synopsis|status|type|provider)\s*:?\s*$/i.test(t)) return '';
		if (BAD_SERIES_TEXT.test(t) && t.length < 40) return '';
		if (t.length < 2) return '';
		return t;
	}

	private titleFromDocumentTitle(raw: string): string {
		const t = String(raw || '').replace(/^[>\s#]+/, '').trim();
		const m = t.match(
			/^(.+?)\s*(?:Hentai Video Stream\s*\|\s*)?Watch in 720p,?\s*1080p at Ohentai\.org\s*$/i
		);
		if (m) return this.cleanTitle(m[1]);
		const m2 = t.match(/^(.+?)\s*[|–—-]\s*Ohentai\.org/i);
		if (m2) return this.cleanTitle(m2[1]);
		const m3 = t.match(/^Watch\s+(.+?)\s+Hentai Video/i);
		if (m3) return this.cleanTitle(m3[1]);
		return this.cleanTitle(t);
	}

	private extractPageTitle($: cheerio.CheerioAPI): string {
		const h1s: string[] = [];
		$('h1').each((_, el) => {
			const t = this.cleanTitle($(el).text());
			if (t) h1s.push(t);
		});
		if (h1s.length) return h1s[0];

		for (const sel of ['h2', 'h3', '.videotitle', '.video-title', '#title', '.title']) {
			const t = this.cleanTitle($(sel).first().text());
			if (t) return t;
		}

		const seriesText = this.cleanTitle(
			$('a[href*="sery_video.php?seryid="], a[href*="sery_video.php"]')
				.filter((_, el) => {
					const txt = $(el).text().replace(/\s+/g, ' ').trim();
					return txt.length > 2 && !BAD_SERIES_TEXT.test(txt);
				})
				.first()
				.text()
		);
		if (seriesText) return seriesText;

		const fromDoc =
			this.titleFromDocumentTitle($('title').text()) ||
			this.titleFromDocumentTitle($('meta[property="og:title"]').attr('content') || '');
		if (fromDoc) return fromDoc;

		const bodyHtml = $('body').html() || '';
		const bodyText = bodyHtml
			.replace(/<br\s*\/?\s*>/gi, '\n')
			.replace(/<[^>]+>/g, ' ')
			.replace(/[ \t]+/g, ' ');
		const jp = bodyText.match(/Japanese\s*Name\s*:\s*([^\n]+)/i)?.[1];
		const jpClean = this.cleanTitle(jp || '');
		if (jpClean) return jpClean;

		return '';
	}

	private parseEpisodeNumber(text: string, path = ''): number | undefined {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const t = String(text || '');
		const patterns = [
			/\b(?:ep|episode)\s*[#.:]?\s*(\d+(?:\.\d+)?)\b/i,
			/\bpart\s*(\d+)\b/i,
			/\bv(?:ol(?:ume)?)?\.?\s*(\d+)\b/i
		];
		for (const re of patterns) {
			const m = t.match(re);
			if (m) return parseFloat(m[1]);
		}
		return undefined;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (/\.m3u8(\?|$)/i.test(u) || /\/hls|mpegurl/i.test(u)) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/gofile|mediafire|pixeldrain|mega\.nz|krakenfiles|racaty|hxfile|download/i.test(u)) {
			return 'download';
		}
		return 'embed';
	}

	private extractDetailCover($: cheerio.CheerioAPI): string {
		const bad =
			/discord|cdn\.discordapp|favicon|logo|sprite|emoji|avatar|badge|ads?|1x1|pixel|blank|placeholder|ai.?slut|logivanta|opps/i;

		const og = ($('meta[property="og:image"]').attr('content') || '').trim();
		if (og && !bad.test(og) && this.isLikelyCover(og)) return this.absUrl(og);

		const candidates: string[] = [];
		$('img').each((_, el) => {
			const src = this.imgSrc($(el));
			if (!src || bad.test(src)) return;
			if (/video_data\/.*cover/i.test(src) || /\/cover\.(jpe?g|png|webp)/i.test(src)) {
				candidates.unshift(src);
			} else if (/video_data\//i.test(src)) {
				candidates.push(src);
			} else if (this.isLikelyCover(src)) {
				candidates.push(src);
			}
		});
		if (candidates.length) return this.absUrl(candidates[0]);

		if (og && /ohentai\.org/i.test(og) && !bad.test(og)) return this.absUrl(og);
		return '';
	}

	private extractMeta($: cheerio.CheerioAPI): {
		japanese?: string;
		description: string;
		genres: string[];
		released?: string;
		score?: string;
	} {
		const genres: string[] = [];
		const seen = new Set<string>();
		$('a[href*="tagsearch.php"], .tag a, .tags a, a[href*="tag="]').each((_, el) => {
			const g = $(el).text().replace(/\s+/g, ' ').trim();
			if (!g || g.length > 40) return;
			if (/^(tags?|all|view|more|\d+)$/i.test(g)) return;
			const key = g.toLowerCase();
			if (seen.has(key)) return;
			seen.add(key);
			genres.push(g);
		});

		const bodyHtml = $('body').html() || '';
		const bodyText = bodyHtml
			.replace(/<br\s*\/?\s*>/gi, '\n')
			.replace(/<\/p>/gi, '\n')
			.replace(/<\/div>/gi, '\n')
			.replace(/<[^>]+>/g, ' ')
			.replace(/[ \t]+/g, ' ');

		const jpMatch = bodyText.match(/Japanese\s*Name\s*:\s*([^\n]+)/i);
		let japanese = jpMatch?.[1]?.replace(/\s+/g, ' ').trim();
		if (japanese && /^(none|n\/?a|-)$/i.test(japanese)) japanese = undefined;
		if (japanese && /^description\s*:/i.test(japanese)) japanese = undefined;

		const descMatch = bodyText.match(
			/Description\s*:\s*([\s\S]*?)(?:\n\s*Show Video Detail|\n\s*More to See|\n\s*Create your AI|\n\s*Like!|$)/i
		);
		let description = (descMatch?.[1] || '').replace(/\s+/g, ' ').trim();
		if (!description || /^none$/i.test(description)) description = '';
		description = description
			.replace(/Create your AI Slut.*$/i, '')
			.replace(/Create your own AI sexmate.*$/i, '')
			.replace(/Show Video Detail.*$/i, '')
			.replace(/Up Next:.*$/i, '')
			.trim();

		const released = bodyText.match(/Publish\s*:\s*(\d{4}-\d{2}-\d{2}[^\n]*)/i)?.[1]?.trim();
		const like = bodyText.match(/Like!\s*\(\s*([\d,]+)\s*\)/i)?.[1]?.replace(/,/g, '');

		return {
			japanese,
			description,
			genres,
			released,
			score: like
		};
	}

	private findMatchingSeriesHref(
		$: cheerio.CheerioAPI,
		episodeTitle: string
	): { href: string; text: string } | null {
		const ep = (episodeTitle || '').toLowerCase().replace(/\s+/g, ' ').trim();
		const candidates: Array<{ href: string; text: string; score: number }> = [];

		$('a[href*="sery_video.php"]').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href) return;
			const text = this.cleanTitle($a.text() || $a.attr('title') || '');
			if (!text || BAD_SERIES_TEXT.test(text)) return;
			if (/random|allseries|viewall/i.test(href)) return;

			const tl = text.toLowerCase();
			let score = 0;
			if (ep && (ep.startsWith(tl) || ep.includes(tl))) score = 100 + Math.min(tl.length, 40);
			else score = 10 + Math.min(tl.length, 20);

			const inSidebar = $a.closest('aside, .sidebar, #sidebar, nav, .menu').length > 0;
			if (inSidebar) score -= 30;

			candidates.push({ href, text, score });
		});

		let best: (typeof candidates)[number] | null = null;
		for (const candidate of candidates) {
			if (!best || candidate.score > best.score) best = candidate;
		}

		if (best && ep && best.score < 50) return null;
		if (best && best.score >= 10) return { href: best.href, text: best.text };
		return null;
	}

	private parseListCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const push = (href: string, title: string, cover: string, ep?: number) => {
			const id = this.cleanId(href);
			if (!this.isDetailPath(id) && !this.isSeriesPath(id)) return;
			if (seen.has(id)) return;
			const t = this.cleanTitle(title);
			if (!t || t.length < 2) return;
			if (/stripchat|live cams|sponsored|ai slut|watch hentai video/i.test(t)) return;
			seen.add(id);
			out.push({
				id,
				title: t,
				cover: cover || '',
				sourceId: this.id,
				type: 'Hentai',
				...(ep != null ? { latestEpisode: ep } : {})
			});
		};

		$('.videobrick, .videobrickwrap .videobrick, .video-brick, .brick').each((_, el) => {
			const $card = $(el);
			const $a = $card.find('a[href*="detail.php"], a[href*="sery_video.php"]').first();
			const href = $a.attr('href') || $card.find('a').first().attr('href') || '';
			if (!href) return;
			const titleRaw =
				$card.find('.videotitle, .video-title, .title').first().text() ||
				$a.attr('title') ||
				$card.find('img').attr('alt') ||
				$a.text() ||
				'';
			const title = this.cleanTitle(titleRaw);
			if (!title) return;
			push(href, title, this.extractCover($card), this.parseEpisodeNumber(title, href));
		});

		if (out.length < 6) {
			$('a[href*="detail.php?vid="], a[href*="detail.php"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const $card = $a.closest('div, li, article, .item, .col');
				const titleRaw =
					$card.find('.videotitle, .title').first().text() ||
					$a.attr('title') ||
					$card.find('img').attr('alt') ||
					$a.text() ||
					'';
				push(
					href,
					titleRaw,
					this.extractCover($card.length ? $card : $a),
					this.parseEpisodeNumber(titleRaw, href)
				);
			});
		}

		return out;
	}

	private parseSeriesEpisodes($s: cheerio.CheerioAPI, seriesTitle: string): AnimeEpisode[] {
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		const addEp = (epId: string, epTitle: string, num?: number) => {
			const id = this.cleanId(epId);
			if (!this.isDetailPath(id) || seen.has(id)) return;
			seen.add(id);
			const n = num ?? this.parseEpisodeNumber(epTitle) ?? episodes.length + 1;
			episodes.push({
				id,
				title: epTitle || `Episode ${n}`,
				number: n
			});
		};

		$s('.videobrick, .videobrickwrap .videobrick, .video-brick, .brick').each((_, el) => {
			const $card = $s(el);
			const $a = $card.find('a[href*="detail.php"]').first();
			const href = $a.attr('href') || '';
			if (!href) return;
			const epTitle = this.cleanTitle(
				$card.find('.videotitle, .video-title, .title').first().text() ||
					$a.attr('title') ||
					$a.text() ||
					''
			);
			if (!epTitle) return;
			addEp(href, epTitle);
		});

		if (episodes.length === 0) {
			$s('a[href*="detail.php"]').each((_, el) => {
				const $a = $s(el);
				const href = $a.attr('href') || '';
				const epTitle = this.cleanTitle($a.text() || $a.attr('title') || '');
				if (!epTitle || BAD_SERIES_TEXT.test(epTitle)) return;
				if (seriesTitle) {
					const st = seriesTitle.toLowerCase();
					const et = epTitle.toLowerCase();
					if (
						!et.includes(st.slice(0, Math.min(st.length, 12))) &&
						!/\b(?:ep|episode)\s*\d+/i.test(epTitle)
					) {
						return;
					}
				}
				addEp(href, epTitle);
			});
		}

		if (episodes.length === 0) {
			for (const item of this.parseListCards($s)) {
				if (!this.isDetailPath(item.id)) continue;
				const num =
					typeof item.latestEpisode === 'number'
						? item.latestEpisode
						: this.parseEpisodeNumber(item.title) ?? episodes.length + 1;
				addEp(item.id, item.title, num);
			}
		}

		episodes.sort((a, b) => a.number - b.number);
		return episodes;
	}

	private extractJwSources(html: string): string[] {
		const found = new Set<string>();
		const re1 = /sources\s*:\s*\[\s*\{\s*"file"\s*:\s*"([^"]+)"/gi;
		let m: RegExpExecArray | null;
		while ((m = re1.exec(html)) !== null) {
			const u = m[1].replace(/\\u0026/g, '&').replace(/\\+/g, '');
			if (u) found.add(this.absUrl(u));
		}
		const re2 = /["']file["']\s*:\s*["'](https?:[^"']+)["']/gi;
		while ((m = re2.exec(html)) !== null) {
			found.add(this.absUrl(m[1]));
		}
		const re3 = /https?:\/\/[^"'\\\s<>]+\.(?:mp4|m3u8)(?:\?[^"'\\\s<>]*)?/gi;
		while ((m = re3.exec(html)) !== null) {
			if (!/preview|thumb|sample/i.test(m[0])) found.add(m[0]);
		}
		return Array.from(found);
	}

	private async fetchSite(idOrPath: string): Promise<string> {
		const path = this.toSitePath(idOrPath);
		return this.fetchHtml(path);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const paths =
			p <= 1
				? ['/', '/?sort=publish_time', '/index.php?sort=publish_time']
				: [`/?sort=publish_time&p=${p}`, `/index.php?sort=publish_time&p=${p}`, `/?p=${p}`];

		const collected: Anime[] = [];
		const seen = new Set<string>();

		for (const path of paths) {
			if (collected.length >= PER_PAGE_TARGET) break;
			try {
				const html = await this.fetchHtml(path);
				if (
					/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
						html.slice(0, 1500)
					)
				) {
					console.warn('[ohentai] CF challenge on', path);
					continue;
				}
				const $ = cheerio.load(html);
				for (const item of this.parseListCards($)) {
					if (seen.has(item.id)) continue;
					seen.add(item.id);
					collected.push(item);
					if (collected.length >= PER_PAGE_TARGET) break;
				}
				if (collected.length >= 8) break;
			} catch (e) {
				console.warn('[ohentai] latest failed', path, e);
			}
		}

		return collected.slice(0, PER_PAGE_TARGET);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return this.getLatestAnime(1, opts);

		const page = Math.max(1, Number(opts?.page) || 1);
		const enc = encodeURIComponent(q);
		const paths =
			page <= 1
				? [
						`/search.php?search=${enc}`,
						`/search.php?q=${enc}`,
						`/tagsearch.php?tag=${enc}&sort=publish_time`
					]
				: [
						`/search.php?search=${enc}&p=${page}`,
						`/search.php?q=${enc}&p=${page}`,
						`/tagsearch.php?tag=${enc}&sort=publish_time&p=${page}`
					];

		const collected: Anime[] = [];
		const seen = new Set<string>();

		for (const path of paths) {
			try {
				const html = await this.fetchHtml(path);
				if (
					/just a moment|cf-browser-verification|challenge-platform/i.test(
						html.slice(0, 1500)
					)
				) {
					continue;
				}
				const $ = cheerio.load(html);
				for (const item of this.parseListCards($)) {
					if (seen.has(item.id)) continue;
					seen.add(item.id);
					collected.push(item);
					if (collected.length >= PER_PAGE_TARGET) break;
				}
				if (collected.length) break;
			} catch {
				/* next */
			}
		}

		return collected.slice(0, PER_PAGE_TARGET);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const html = await this.fetchSite(id);
		const $ = cheerio.load(html);

		const bodyTextEarly = ($('body').text() || '').slice(0, 500);
		if (/opps!?|video is missed|video not found|removed/i.test(bodyTextEarly)) {
			console.warn('[ohentai] missing video page for', id);
		}

		let title = this.extractPageTitle($);
		const pageTitleWasGeneric = !title;

		const meta = this.extractMeta($);
		if (!title && meta.japanese) title = meta.japanese;

		let cover = this.extractDetailCover($);
		let episodes: AnimeEpisode[] = [];
		let seriesId = '';
		let seriesLinkTitle = '';

		if (this.isSeriesPath(id)) {
			seriesId = id;
			const seriesTitle =
				this.cleanTitle($('h1').first().text()) ||
				this.titleFromDocumentTitle($('title').text()) ||
				this.titleFromDocumentTitle($('meta[property="og:title"]').attr('content') || '') ||
				title;
			if (seriesTitle) title = seriesTitle;
			const seriesCover = this.extractDetailCover($);
			if (seriesCover) cover = seriesCover;
			episodes = this.parseSeriesEpisodes($, title);
		} else {
			const matched = this.findMatchingSeriesHref($, title);
			if (matched) {
				seriesId = this.cleanId(matched.href);
				seriesLinkTitle = matched.text;
			}

			if (seriesId && this.isSeriesPath(seriesId)) {
				try {
					const seriesHtml = await this.fetchSite(seriesId);
					const $s = cheerio.load(seriesHtml);
					const seriesTitle =
						this.cleanTitle($s('h1').first().text()) ||
						this.titleFromDocumentTitle($s('title').text()) ||
						this.titleFromDocumentTitle(
							$s('meta[property="og:title"]').attr('content') || ''
						) ||
						seriesLinkTitle;
					if (seriesTitle) title = seriesTitle;
					const seriesCover = this.extractDetailCover($s);
					if (seriesCover) cover = seriesCover;
					episodes = this.parseSeriesEpisodes($s, title);
				} catch (e) {
					console.warn('[ohentai] series fetch failed', seriesId, e);
					seriesId = '';
				}
			}
		}

		if (episodes.length === 0) {
			const num = this.parseEpisodeNumber(title, id) ?? 1;
			episodes = [
				{
					id: this.isDetailPath(id) ? id : id,
					title: title || seriesLinkTitle || id,
					number: num
				}
			];
		}

		if (pageTitleWasGeneric || !title) {
			try {
				const listingItem = (await this.getLatestAnime(1)).find(
					(item) => this.cleanId(item.id) === id
				);
				if (listingItem) {
					if (!title || pageTitleWasGeneric) title = listingItem.title;
					cover = listingItem.cover || cover;
				}
			} catch (e) {
				console.warn('[ohentai] listing metadata fallback failed', id, e);
			}
		}

		if (!title) title = seriesLinkTitle || id;
		episodes.sort((a, b) => a.number - b.number);

		const parsedEp = this.parseEpisodeNumber(title);
		const finalId = seriesId && episodes.length > 1 ? seriesId : id;

		return {
			id: finalId,
			title: title || id,
			cover,
			sourceId: this.id,
			type: 'Hentai',
			status: 'Completed',
			description: meta.description || '',
			genres: meta.genres,
			japaneseTitle: meta.japanese,
			released: meta.released,
			score: meta.score,
			totalEpisodes: String(episodes.length),
			...(parsedEp != null ? { latestEpisode: parsedEp } : {}),
			episodes
		};
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const id = this.cleanId(episodeId);
		const html = await this.fetchSite(id);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const add = (label: string, url: string, type?: AnimeStreamType) => {
			const u = this.absUrl(url);
			if (!u || seen.has(u)) return;
			if (/javascript:|void\(0\)|#$/i.test(u)) return;
			seen.add(u);
			const t = type || this.detectStreamType(u);
			streams.push({
				label,
				url: u,
				type: t,
				headers: {
					Referer: this.baseUrl + '/',
					Origin: this.baseUrl
				}
			});
		};

		const files = this.extractJwSources(html);
		for (let i = 0; i < files.length; i++) {
			const label = files.length === 1 ? 'Stream' : `Stream ${i + 1}`;
			add(label, files[i]);
			if (this.detectStreamType(files[i]) === 'mp4') {
				add(`Download ${label}`, files[i], 'download');
			}
		}

		$('iframe[src]').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src) return;
			if (/ads?\.|doubleclick|popads|traffic|banner/i.test(src)) return;
			const label =
				$(el).attr('title') ||
				$(el).closest('[data-host], .host, .tab').find('a, span, button').first().text().trim() ||
				'Embed';
			add(label || 'Embed', src, 'embed');
		});

		$('a[href*="http"], button[data-src], [data-url]').each((_, el) => {
			const $el = $(el);
			const text = $el.text().replace(/\s+/g, ' ').trim();
			if (!/host|snowcore|openload|streamtape|mp4upload|dood|beta|mirror/i.test(text)) return;
			const href = $el.attr('data-src') || $el.attr('data-url') || $el.attr('href') || '';
			if (href && /^https?:/i.test(href)) add(text || 'Host', href, 'embed');
		});

		$('a[href*="download"], a:contains("Download")').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (href && /^https?:/i.test(href) && !/javascript/i.test(href)) {
				add('Download', href, 'download');
			}
		});

		streams.sort((a, b) => {
			const rank = (t: AnimeStreamType) =>
				t === 'hls' ? 0 : t === 'mp4' ? 1 : t === 'embed' ? 2 : 3;
			return rank(a.type) - rank(b.type);
		});

		return streams;
	}
}

export default OhentaiSource;
