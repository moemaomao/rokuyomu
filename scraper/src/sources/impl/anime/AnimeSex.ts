/**
 * AnimeSex (https://animesex.club)
 *
 * Latest  : /  &  /page/{n}/
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Series  : /anime/{slug}/
 * Episode : /video/{slug}/
 * Streams : fluidplayer / <source src="…mp4"> inside iframe srcdoc + page body
 *
 * ID format (path-safe):
 *   anime   : /anime/{slug}
 *   episode : /video/{episode-slug}
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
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

const PER_PAGE = 24;

export class AnimeSexSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'animesex';
	name = 'AnimeSex';
	baseUrl = 'https://animesex.club';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '').split('?')[0] || '/';
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		const raw =
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-main-thumb') ||
			$el.attr('src') ||
			'';
		const url = String(raw).split(',')[0].trim().split(/\s+/)[0];
		if (!url || /^data:image\//i.test(url)) return '';
		return this.absUrl(url);
	}

	private decodeHtmlEntities(s: string): string {
		return s
			.replace(/&amp;/g, '&')
			.replace(/&#038;/g, '&')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
			.replace(/\\\//g, '/');
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#.:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private seriesSlugFrom(pathOrClass: string): string {
		const s = String(pathOrClass || '');
		const anime = s.match(/\/anime\/([^/?#]+)/i);
		if (anime?.[1] && !/^(2d-hentai|3d-hentai)$/i.test(anime[1])) {
			return decodeURIComponent(anime[1]);
		}
		const cat = s.match(/\bcategory-([a-z0-9][a-z0-9_-]*)/i);
		if (cat?.[1] && !/^(uncategorized|video)$/i.test(cat[1])) {
			return cat[1];
		}
		const id = this.cleanId(s);
		const ep = id.match(/^\/video\/(.+?)-episode-\d+(?:\.\d+)?$/i);
		if (ep?.[1]) return decodeURIComponent(ep[1]);
		const vid = id.match(/^\/video\/([^/]+)/i);
		if (vid?.[1]) {
			return decodeURIComponent(vid[1]).replace(/-episode-\d+(?:\.\d+)?$/i, '');
		}
		return id.replace(/^\//, '').replace(/-episode-\d+.*$/i, '');
	}

	private seriesId(slug: string): string {
		return `/anime/${slug.replace(/^\/+|\/+$/g, '')}`;
	}

	private seriesTitleFromEpisodeTitle(epTitle: string): string {
		return String(epTitle || '')
			.replace(/\s+/g, ' ')
			.replace(/\s*Episode\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s*[-|–—]\s*Anime\s*Sex.*$/i, '')
			.trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (/\.m3u8(\?|$)/i.test(u) || /\/hls|mpegurl/i.test(u)) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private isJunkUrl(url: string): boolean {
		const u = (url || '').toLowerCase();
		if (!u || u === '/' || u === '#' || /^javascript:/i.test(u)) return true;
		if (/xhcdn\.com|thumb-v\d|googlesyndication|doubleclick|magsrv|juicyads|facebook|twitter/i.test(u))
			return true;
		if (/^https?:\/\/\/?$/i.test(u)) return true;
		return false;
	}

	private parseListingCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('article.thumb-block, article.loop-video, .videos-list article').each((_, el) => {
			if (out.length >= PER_PAGE) return false;
			const $el = $(el);
			const className = $el.attr('class') || '';

			const $a = $el.find('a[href*="/video/"]').first();
			const href = $a.attr('href') || '';
			if (!href || !/\/video\//i.test(href)) return;

			const epPath = this.cleanId(href);
			const seriesSlug = this.seriesSlugFrom(className) || this.seriesSlugFrom(epPath);
			if (!seriesSlug || seriesSlug.length < 2) return;

			const key = seriesSlug.toLowerCase();
			if (seen.has(key)) return;
			seen.add(key);

			const epTitle =
				($a.attr('title') || '').trim() ||
				$el.find('.entry-header span, .entry-header').first().text().replace(/\s+/g, ' ').trim() ||
				$el.find('img').attr('alt') ||
				'';

			const title =
				this.seriesTitleFromEpisodeTitle(epTitle) || seriesSlug.replace(/-/g, ' ');

			const cover =
				$el.attr('data-main-thumb') ||
				this.imgSrc($el.find('img.video-main-thumb, .post-thumbnail img, img').first());

			const latestEpisode =
				this.parseEpisodeNumber(epTitle, epPath) || undefined;

			out.push({
				id: this.seriesId(seriesSlug),
				title,
				cover: this.absUrl(cover),
				sourceId: this.id,
				type: 'Hentai',
				...(latestEpisode ? { latestEpisode } : {})
			});
		});

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;

		const html = await this.fetchHtml(path);
		if (
			/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
				html.slice(0, 1500)
			)
		) {
			throw new Error('AnimeSex: Cloudflare challenge on listing');
		}

		const $ = cheerio.load(html);
		return this.parseListingCards($).slice(0, PER_PAGE);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return this.getLatestAnime(1, opts);

		const page = Math.max(1, Number(opts?.page) || 1);
		const enc = encodeURIComponent(q);
		const path = page <= 1 ? `/?s=${enc}` : `/page/${page}/?s=${enc}`;

		const html = await this.fetchHtml(path);
		if (
			/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))
		) {
			throw new Error('AnimeSex: Cloudflare challenge on search');
		}

		const $ = cheerio.load(html);
		const items = this.parseListingCards($);
		if (items.length) return items.slice(0, PER_PAGE);

		const out: Anime[] = [];
		const seen = new Set<string>();
		$('a[href*="/video/"]').each((_, el) => {
			if (out.length >= PER_PAGE) return false;
			const href = $(el).attr('href') || '';
			const slug = this.seriesSlugFrom(href);
			if (!slug || seen.has(slug)) return;
			seen.add(slug);
			const title =
				this.seriesTitleFromEpisodeTitle(
					($(el).attr('title') || $(el).text()).replace(/\s+/g, ' ').trim()
				) || slug.replace(/-/g, ' ');
			out.push({
				id: this.seriesId(slug),
				title,
				cover: '',
				sourceId: this.id,
				type: 'Hentai'
			});
		});
		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.seriesSlugFrom(animeId);
		if (!slug) throw new Error(`AnimeSex: invalid series id ${animeId}`);

		const path = `/anime/${slug}/`;
		const html = await this.fetchHtml(path);
		if (
			/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))
		) {
			throw new Error('AnimeSex: Cloudflare challenge on series page');
		}
		const $ = cheerio.load(html);

		let title =
			$('h1.page-title, h1.entry-title, .page-title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('title')
				.text()
				.replace(/\s*[|\-–—]\s*Anime\s*Sex.*$/i, '')
				.replace(/\s*Archives\s*$/i, '')
				.trim() ||
			slug.replace(/-/g, ' ');
	
		title = title
			.replace(/^\s*Category\s*:\s*/i, '')
			.replace(/^\s*Tag\s*:\s*/i, '')
			.replace(/^\s*Genre\s*:\s*/i, '')
			.replace(/\s*Archives\s*$/i, '')
			.replace(/\s*[-|–—]\s*Anime\s*Sex.*$/i, '')
			.trim();

		const cover =
			$('meta[property="og:image"]').attr('content') ||
			$('article.thumb-block').first().attr('data-main-thumb') ||
			this.imgSrc($('article.thumb-block img, img.video-main-thumb').first()) ||
			'';

		const description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			$('.term-description, .category-description, .entry-content p')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			'';

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('a[href*="/tag/"], a[href*="/genres/"], a[rel="tag"]').each((_, el) => {
			const g = $(el).text().replace(/\s+/g, ' ').trim();
			if (!g || g.length > 40) return;
			if (/^(uncensored|2d|3d|hentai|all)$/i.test(g)) return;
			const key = g.toLowerCase();
			if (seenG.has(key)) return;
			seenG.add(key);
			genres.push(g);
		});

		$('article.thumb-block').first().each((_, el) => {
			const cls = $(el).attr('class') || '';
			for (const m of cls.matchAll(/\btag-([a-z0-9_-]+)/gi)) {
				const g = m[1].replace(/-/g, ' ');
				if (!g || seenG.has(g.toLowerCase())) continue;
				if (/^(video|format)$/i.test(g)) continue;
				seenG.add(g.toLowerCase());
				genres.push(g.replace(/\b\w/g, (c) => c.toUpperCase()));
			}
		});

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		const pushEp = (href: string, epTitle: string, thumb?: string) => {
			const id = this.cleanId(href);
			if (!id || !/\/video\//i.test(id) || seenEp.has(id)) return;
			const epSlug = id.replace(/^\/video\//, '');
			const belongs =
				epSlug.startsWith(slug) ||
				epSlug.includes(slug) ||
				this.seriesSlugFrom(id) === slug;
			if (!belongs && episodes.length > 0) return;
			seenEp.add(id);
			const number = this.parseEpisodeNumber(epTitle, id) || episodes.length + 1;
			episodes.push({
				id,
				title: epTitle || `Episode ${number}`,
				number,
				...(thumb ? { thumbnail: thumb } : {})
			});
		};

		$('article.thumb-block, article.loop-video').each((_, el) => {
			const $el = $(el);
			const cls = $el.attr('class') || '';
			const cardSlug = this.seriesSlugFrom(cls);
			if (cardSlug && cardSlug !== slug) return;
			const $a = $el.find('a[href*="/video/"]').first();
			const href = $a.attr('href') || '';
			if (!href) return;
			const epTitle =
				($a.attr('title') || '').trim() ||
				$el.find('.entry-header span, .entry-header').first().text().replace(/\s+/g, ' ').trim() ||
				'';
			const thumb =
				$el.attr('data-main-thumb') ||
				this.imgSrc($el.find('img').first());
			pushEp(href, epTitle, thumb);
		});

		if (!episodes.length) {
			$(`a[href*="/video/${slug}"]`).each((_, el) => {
				const href = $(el).attr('href') || '';
				const epTitle =
					($(el).attr('title') || $(el).text()).replace(/\s+/g, ' ').trim() || href;
				pushEp(href, epTitle);
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;
		const totalEpisodes = episodes.length
			? String(Math.max(...episodes.map((e) => e.number), episodes.length))
			: undefined;

		return {
			id: this.seriesId(slug),
			title: title || slug.replace(/-/g, ' '),
			cover: this.absUrl(cover),
			sourceId: this.id,
			type: 'Hentai',
			status: episodes.length ? 'Ongoing' : undefined,
			latestEpisode,
			description: description || '',
			genres,
			totalEpisodes,
			episodes
		};
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const id = this.cleanId(episodeId);
		const pagePath = id.endsWith('/') ? id : `${id}/`;
		const html = await this.fetchHtml(pagePath);
		if (
			/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))
		) {
			throw new Error('AnimeSex: Cloudflare challenge on episode page');
		}

		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			let u = this.decodeHtmlEntities(url).trim();
			u = this.absUrl(u);
			if (!u || seen.has(u) || this.isJunkUrl(u)) return;
			seen.add(u);
			const t = type || this.detectStreamType(u);
			streams.push({
				label: label || (t === 'download' ? 'Download' : t === 'mp4' ? 'MP4' : 'Stream'),
				url: u,
				type: t,
				headers: {
					Referer: `${this.baseUrl}/`,
					Origin: this.baseUrl
				}
			});
		};

		$('iframe[srcdoc]').each((i, el) => {
			const raw = $(el).attr('srcdoc') || '';
			const decoded = this.decodeHtmlEntities(raw);
			const $doc = cheerio.load(decoded);
			$doc('source[src], video[src]').each((_, s) => {
				const src = $doc(s).attr('src') || '';
				if (src) {
					const t = this.detectStreamType(src);
					push(t === 'mp4' ? 'MP4' : `Source ${i + 1}`, src, t);
					if (t === 'mp4' || t === 'hls') push('Download', src, 'download');
				}
			});
			const media = decoded.match(
				/https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8)[^\s"'<>\\]*/gi
			);
			if (media) {
				for (const m of media) {
					if (this.isJunkUrl(m)) continue;
					const t = this.detectStreamType(m);
					push(t === 'mp4' ? 'MP4' : 'Stream', m, t);
					if (t === 'mp4') push('Download', m, 'download');
				}
			}
		});

		$('video source[src], video[src], source[src]').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src) return;
			const t = this.detectStreamType(src);
			push(t === 'mp4' ? 'MP4' : 'Stream', src, t);
			if (t === 'mp4' || t === 'hls') push('Download', src, 'download');
		});

		const bodyMedia =
			html.match(
				/https?:\/\/(?:povblowjob\.net|[^"'<>\s]+)\.[^\s"'<>\\]*\.(?:mp4|m3u8)[^\s"'<>\\]*/gi
			) ||
			html.match(/https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8)[^\s"'<>\\]*/gi) ||
			[];
		for (const raw of bodyMedia) {
			const u = this.decodeHtmlEntities(raw).replace(/&quot;$/i, '');
			if (this.isJunkUrl(u)) continue;
			const t = this.detectStreamType(u);
			push(t === 'mp4' ? 'MP4' : 'Stream', u, t);
			if (t === 'mp4') push('Download', u, 'download');
		}

		$('iframe[src]').each((i, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src || src === '//' || this.isJunkUrl(src)) return;
			if (/animesex\.club/i.test(src)) return;
			push(`Embed ${i + 1}`, src, 'embed');
		});

		streams.sort((a, b) => {
			const rank = (t: AnimeStreamType) =>
				t === 'mp4' ? 0 : t === 'hls' ? 1 : t === 'embed' ? 2 : 3;
			return rank(a.type) - rank(b.type);
		});

		return streams;
	}
}

export default AnimeSexSource;
