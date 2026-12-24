/**
 * HentaiPlay (https://hentaiplay.net)
 *
 * Latest  : /  &  /page/{n}/   (also /hentai/episodes/new-release/)
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Series  : /episode-list/{slug}/
 * Episode : /{slug}-episode-{n}/  or  /{slug}-episode-{n}-english/
 * Streams : <video class="fluidplayer"><source src="…mp4">
 *           + optional iframe (Source 2)
 *           + Download tab (MP4 reused as type=download when link is real)
 *
 * ID format (path-safe, no "?"):
 *   anime   : /episode-list/{slug}
 *   episode : /{slug}-episode-{n}[-english]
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

export class HentaiPlaySource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'hentaiplay';
	name = 'HentaiPlay';
	baseUrl = 'https://hentaiplay.net';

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
			$el.attr('data-original') ||
			$el.attr('src') ||
			'';
		const url = String(raw).split(',')[0].trim().split(/\s+/)[0];
		if (!url || /^data:image\//i.test(url)) return '';
		return this.absUrl(url);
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
		const list = s.match(/\/episode-list\/([^/?#]+)/i);
		if (list?.[1]) return decodeURIComponent(list[1]);
		const seriesClass = s.match(/\bseries-([a-z0-9][a-z0-9-]*)/i);
		if (seriesClass?.[1] && !/^\d+$/.test(seriesClass[1])) return seriesClass[1];
		const id = this.cleanId(s);
		const ep = id.match(
			/^\/(.+?)-episode-\d+(?:\.\d+)?(?:-english)?(?:-subbed)?$/i
		);
		if (ep?.[1]) return decodeURIComponent(ep[1]);
		return id.replace(/^\//, '').replace(/-episode-\d+.*$/i, '');
	}

	private seriesId(slug: string): string {
		const s = slug.replace(/^\/+|\/+$/g, '');
		return `/episode-list/${s}`;
	}

	private seriesTitleFromEpisodeTitle(epTitle: string): string {
		return String(epTitle || '')
			.replace(/\s+/g, ' ')
			.replace(/\s*Episode\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s*English(?:\s*Subbed)?\s*$/i, '')
			.replace(/\s*[-|–—]\s*Hentai\s*Play.*$/i, '')
			.trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (/\.m3u8(\?|$)/i.test(u) || /\/hls|mpegurl/i.test(u)) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (
			/gofile|mediafire|pixeldrain|mega\.nz|krakenfiles|racaty|hxfile|download|hentaiplanet/i.test(
				u
			)
		) {
			return 'download';
		}
		return 'embed';
	}

	private isJunkLink(href: string, text = ''): boolean {
		const h = (href || '').toLowerCase();
		const t = (text || '').toLowerCase();
		if (!h || h === '/' || h === '#' || /javascript:/i.test(h)) return true;
		if (/chatango|discord\.com|doubleclick|googlesyndication|facebook|twitter|x\.com/i.test(h))
			return true;
		if (/advert|sponsor|popup/i.test(t)) return true;
		return false;
	}

	private parseListingCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('.loop-content .item.item-post, .item.cf.item-post, article.item-post, .nag .item').each(
			(_, el) => {
				if (out.length >= PER_PAGE) return false;
				const $el = $(el);
				const className = $el.attr('class') || '';

				const $a =
					$el.find('a.clip-link').first().length > 0
						? $el.find('a.clip-link').first()
						: $el.find('.entry-title a, h2 a, h3 a').first();
				const href = $a.attr('href') || $el.find('a[href*="episode"]').first().attr('href') || '';
				if (!href) return;

				const epPath = this.cleanId(href);
				if (/\/hentai\/episodes\//i.test(epPath) && !/episode-\d+/i.test(epPath)) return;
				if (/\/genre\/|\/page\/|\/tag\//i.test(epPath)) return;

				let seriesSlug =
					this.seriesSlugFrom(className) || this.seriesSlugFrom(epPath);
				const seriesHref =
					$el.find('a[href*="/episode-list/"]').first().attr('href') || '';
				if (seriesHref) seriesSlug = this.seriesSlugFrom(seriesHref);

				if (!seriesSlug || seriesSlug.length < 2) return;
				const key = seriesSlug.toLowerCase();
				if (seen.has(key)) return;
				seen.add(key);

				const epTitle =
					$el.find('.entry-title a, h2.entry-title a, h2 a').first().text().replace(/\s+/g, ' ').trim() ||
					$a.attr('title') ||
					$el.find('img').attr('alt') ||
					'';
				const title =
					this.seriesTitleFromEpisodeTitle(epTitle) || seriesSlug.replace(/-/g, ' ');

				const cover =
					this.imgSrc($el.find('.thumb img, .clip img, img').first()) ||
					this.imgSrc($el.find('img').first());

				const latestEpisode =
					this.parseEpisodeNumber(epTitle, epPath) ||
					this.parseEpisodeNumber($el.find('.entry-meta, .stats').text(), epPath) ||
					undefined;

				const yearMatch = $el
					.find('.cattags a[href*="/genre/20"], a[href*="/genre/19"]')
					.first()
					.text()
					.match(/(20\d{2}|19\d{2})/);
				const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

				out.push({
					id: this.seriesId(seriesSlug),
					title,
					cover,
					sourceId: this.id,
					type: 'Hentai',
					...(latestEpisode ? { latestEpisode } : {}),
					...(year ? { year } : {})
				});
			}
		);

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const paths =
			p <= 1
				? ['/hentai/episodes/new-release/', '/', '/hentai/episodes/']
				: [
						`/hentai/episodes/new-release/page/${p}/`,
						`/page/${p}/`,
						`/hentai/episodes/page/${p}/`
					];

		const collected: Anime[] = [];
		const seen = new Set<string>();

		for (const path of paths) {
			if (collected.length >= PER_PAGE) break;
			try {
				const html = await this.fetchHtml(path);
				if (
					/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
						html.slice(0, 1500)
					)
				) {
					console.warn('[hentaiplay] CF challenge on', path);
					continue;
				}
				const $ = cheerio.load(html);
				for (const item of this.parseListingCards($)) {
					const key = item.id.toLowerCase();
					if (seen.has(key)) continue;
					seen.add(key);
					collected.push(item);
					if (collected.length >= PER_PAGE) break;
				}
				if (collected.length >= 8) break;
			} catch (e) {
				console.warn('[hentaiplay] latest failed', path, e);
			}
		}

		return collected.slice(0, PER_PAGE);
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
				? [`/?s=${enc}`, `/search/${enc}/`]
				: [`/page/${page}/?s=${enc}`, `/?s=${enc}&paged=${page}`];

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
				for (const item of this.parseListingCards($)) {
					const key = item.id.toLowerCase();
					if (seen.has(key)) continue;
					seen.add(key);
					collected.push(item);
					if (collected.length >= PER_PAGE) break;
				}
				if (collected.length) break;
			} catch {
				/* next path */
			}
		}

		return collected.slice(0, PER_PAGE);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.seriesSlugFrom(animeId);
		if (!slug) throw new Error(`HentaiPlay: invalid series id ${animeId}`);

		const path = `/episode-list/${slug}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		if (
			/just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 1500))
		) {
			throw new Error('HentaiPlay: Cloudflare challenge on series page');
		}

		// Title
		let title =
			$('h1.entry-title, h1.page-title, .page-title h1, h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('title').text().replace(/\s*[|\-–—]\s*Hentai\s*Play.*$/i, '').trim() ||
			slug.replace(/-/g, ' ');
		title = title
			.replace(/\s*Episodes?\s*$/i, '')
			.replace(/\s*[-|]\s*Hentai\s*Play.*$/i, '')
			.trim();

		const cover =
			$('meta[property="og:image"]').attr('content') ||
			this.imgSrc($('.item.item-post img, .thumb img, .clip img').first()) ||
			this.imgSrc($('img.wp-post-image, img').first()) ||
			'';

		const description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			$('.entry-content p, .page-content p, .series-desc').first().text().replace(/\s+/g, ' ').trim() ||
			'';

		const genres: string[] = [];
		const seenG = new Set<string>();
		let year: number | undefined;
		let released: string | undefined;

		$('.cattags a[href*="/genre/"], a[rel="tag"], .tagcloud a, .entry-summary a[href*="/genre/"]').each(
			(_, el) => {
				const g = $(el).text().replace(/\s+/g, ' ').trim();
				if (!g || g.length > 40) return;
				const ym = g.match(/^(20\d{2}|19\d{2})$/);
				if (ym) {
					year = parseInt(ym[1], 10);
					released = ym[1];
					return;
				}
				if (/^(episodes?|hentai|anime|new|all)$/i.test(g)) return;
				const key = g.toLowerCase();
				if (seenG.has(key)) return;
				seenG.add(key);
				genres.push(g);
			}
		);

		let type = 'Hentai';
		$('.post-categories a, a[rel="category tag"]').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (/uncensored/i.test(t)) type = 'Uncensored';
			else if (/english\s*sub/i.test(t) && type === 'Hentai') type = 'Hentai';
			else if (/^(OVA|ONA|Movie|3D)$/i.test(t)) type = t;
		});

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		const pushEp = (href: string, epTitle: string, thumb?: string, date?: string) => {
			const id = this.cleanId(href);
			if (!id || seenEp.has(id)) return;
			if (!/episode-\d+/i.test(id) && !/episode/i.test(epTitle)) return;
			seenEp.add(id);
			const number = this.parseEpisodeNumber(epTitle, id) || episodes.length + 1;
			episodes.push({
				id,
				title: epTitle || `Episode ${number}`,
				number,
				...(thumb ? { thumbnail: thumb } : {}),
				...(date ? { date } : {})
			});
		};

		$('.loop-content .item.item-post, .item.cf.item-post, .nag .item').each((_, el) => {
			const $el = $(el);
			const $a =
				$el.find('a.clip-link').first().length > 0
					? $el.find('a.clip-link').first()
					: $el.find('.entry-title a, h2 a').first();
			const href = $a.attr('href') || '';
			if (!href) return;
			const epTitle =
				$el.find('.entry-title a, h2 a').first().text().replace(/\s+/g, ' ').trim() ||
				$a.attr('title') ||
				'';
			const thumb = this.imgSrc($el.find('img').first());
			const date =
				$el.find('.entry-date, time, .entry-meta').first().text().replace(/\s+/g, ' ').trim() ||
				undefined;
			pushEp(href, epTitle, thumb, date);
		});

		if (!episodes.length) {
			$(`a[href*="${slug}-episode-"], a[href*="-episode-"]`).each((_, el) => {
				const href = $(el).attr('href') || '';
				if (!href || !href.includes(slug)) return;
				const epTitle = $(el).text().replace(/\s+/g, ' ').trim() || href;
				pushEp(href, epTitle);
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;
		const totalEpisodes = episodes.length
			? String(Math.max(...episodes.map((e) => e.number)))
			: undefined;

		const englishTitle =
			title && /[a-z]/i.test(title) ? title : undefined;

		return {
			id: this.seriesId(slug),
			title: title || slug.replace(/-/g, ' '),
			cover: this.absUrl(cover),
			sourceId: this.id,
			type,
			status: episodes.length ? 'Ongoing' : undefined,
			latestEpisode,
			year,
			description: description || '',
			genres,
			englishTitle,
			totalEpisodes,
			released,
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
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (this.isJunkLink(abs, label)) return;
			if (/^https?:\/\/\/?$/i.test(abs) || abs === 'https://' || abs === 'http://') return;
			seen.add(abs);
			const t = type || this.detectStreamType(abs);
			streams.push({
				label: label || (t === 'download' ? 'Download' : t === 'embed' ? 'Embed' : 'Stream'),
				url: abs,
				type: t,
				headers: {
					Referer: `${this.baseUrl}/`,
					Origin: this.baseUrl
				}
			});
		};

		$('video source[src], video[src], .fluidplayer source[src]').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src) return;
			const type = this.detectStreamType(src);
			push(type === 'mp4' ? 'MP4' : 'Stream', src, type);
			if (type === 'mp4' || type === 'hls') {
				push('Download', src, 'download');
			}
		});

		$('.su-tabs-pane iframe, .vidcontent iframe, iframe[src]').each((i, el) => {
			const src = (
				$(el).attr('src') ||
				$(el).attr('data-src') ||
				$(el).attr('data-lazy-src') ||
				''
			).trim();
			if (!src || src === '//' || src === '/') return;
			const tabTitle =
				$(el).closest('.su-tabs-pane').attr('data-title') ||
				$(el).attr('title') ||
				`Embed ${i + 1}`;
			push(tabTitle, src, 'embed');
		});

		$('.su-tabs-pane[data-title*="ownload"] a, a.download, a.su-button.download, a:contains("Download Hentai")').each(
			(_, el) => {
				const href = ($(el).attr('href') || '').trim();
				const text = $(el).text().replace(/\s+/g, ' ').trim();
				if (!href || this.isJunkLink(href, text)) return;
				if (/^https?:\/\//i.test(href) && !/hentaiplay\.net\/?$/i.test(href)) {
					push(text || 'Download', href, 'download');
				}
			}
		);

		$('.vidcontent a[href], .entry-content a[href]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (!/\.(mp4|m3u8|mkv|webm)(\?|$)/i.test(href)) return;
			push('Direct', href, this.detectStreamType(href));
		});

		streams.sort((a, b) => {
			const rank = (t: AnimeStreamType) =>
				t === 'mp4' ? 0 : t === 'hls' ? 1 : t === 'embed' ? 2 : 3;
			return rank(a.type) - rank(b.type);
		});

		return streams;
	}
}

export default HentaiPlaySource;
