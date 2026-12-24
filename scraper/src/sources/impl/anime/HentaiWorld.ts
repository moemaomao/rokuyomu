/**
 * HentaiWorld (hentaiworld.tv)
 *
 * Latest  : /new-releases  &  /new-releases?page={n}
 * Search  : /search?q={query}&page={n}
 * Video   : /videos/{slug}
 * Series  : /series/{slug}
 * Stream  : direct MP4  cdn.hentaiworld.tv/videos/{id}/{hash}/video.mp4
 * Cover   : cdn.hentaiworld.tv/.../thumb-*.webp | cover-*.webp | og:image
 *
 * ID format:
 *   series  : /series/{slug}
 *   episode : /videos/{slug}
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

export class HentaiWorldSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'hentaiworld';
	name = 'HentaiWorld';
	baseUrl = 'https://hentaiworld.tv';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}/${url.replace(/^\/+/, '')}`;
	}

	private cleanId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				const u = new URL(id);
				id = u.pathname + u.search;
			} catch {
				/* ignore */
			}
		}
		if (!id.startsWith('/')) id = `/${id}`;
		id = id.split('#')[0];
		return id.replace(/\/+$/, '') || '/';
	}

	private isVideoPath(path: string): boolean {
		return /\/videos\/[^/?#]+/i.test(path);
	}

	private isSeriesPath(path: string): boolean {
		return /\/series\/[^/?#]+/i.test(path);
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		const srcset = ($el.attr('srcset') || '').split(',')[0]?.trim().split(/\s+/)[0] || '';
		return (
			$el.attr('data-src') ||
			$el.attr('data-original') ||
			$el.attr('data-lazy-src') ||
			srcset ||
			$el.attr('src') ||
			''
		).trim();
	}

	private isLikelyCover(url: string): boolean {
		const u = url.toLowerCase();
		if (!u || u.startsWith('data:')) return false;
		if (/favicon|logo|sprite|emoji|avatar|badge|ads?|1x1|pixel|blank|placeholder/i.test(u)) {
			return false;
		}
		if (/cdn\.hentaiworld\.tv|thumb|cover|poster|\.(jpe?g|png|webp)/i.test(u)) return true;
		return false;
	}

	private cleanTitle(raw: string): string {
		let t = String(raw || '')
			.replace(/\s+/g, ' ')
			.replace(/^[>\s#*\-]+/, '')
			.replace(/\s*[|–—-]\s*HentaiWorld.*$/i, '')
			.replace(/\s*Hentai\s*[|–—-]\s*All Episodes.*$/i, '')
			.replace(/\s*Hentai\s*\|\s*HentaiWorld.*$/i, '')
			.replace(/^\s*(UNCENSORED|CENSORED|SUBBED|RAW|HD)\s*/i, '')
			.trim();
		if (/^hentaiworld(\.tv)?$/i.test(t)) return '';
		if (t.length < 2) return '';
		return t;
	}

	private parseEpisodeNumber(text: string, path = ''): number | undefined {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const t = String(text || '');
		const patterns = [
			/\b(?:ep|episode)\s*[#.:]?\s*(\d+(?:\.\d+)?)\b/i,
			/\bpart\s*(\d+)\b/i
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
		if (/gofile|mediafire|pixeldrain|mega\.nz|download/i.test(u)) return 'download';
		return 'embed';
	}


	private extractCoverFrom($ctx: cheerio.Cheerio<any>): string {
		const $img = $ctx.find('img').first();
		const src = this.imgSrc($img);
		if (src && this.isLikelyCover(src)) return this.absUrl(src);
		return src ? this.absUrl(src) : '';
	}

	private extractDetailCover($: cheerio.CheerioAPI): string {
		const og = ($('meta[property="og:image"]').attr('content') || '').trim();
		if (og && this.isLikelyCover(og)) return this.absUrl(og);

		const candidates: string[] = [];
		$('img').each((_, el) => {
			const src = this.imgSrc($(el));
			if (!src) return;
			if (/cdn\.hentaiworld\.tv.*(cover|thumb|poster)/i.test(src)) candidates.unshift(src);
			else if (this.isLikelyCover(src)) candidates.push(src);
		});
		if (candidates.length) return this.absUrl(candidates[0]);
		return og ? this.absUrl(og) : '';
	}

	private parseTsrVideoPayload(html: string): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();
		const re =
			/id:"([a-f0-9-]{36})",slug:"([^"]+)",title:"([^"]*)"[\s\S]{0,500}?coverUrl:"(https:\/\/cdn\.hentaiworld\.tv\/[^"]+)"/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) {
			const slug = m[2];
			const title = this.cleanTitle(
				m[3]
					.replace(/\\"/g, '"')
					.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
			);
			const cover = m[4];
			const href = `/videos/${slug}`;
			const id = this.cleanId(href);
			if (seen.has(id) || !title) continue;
			seen.add(id);
			const ep = this.parseEpisodeNumber(title, href);
			out.push({
				id,
				title,
				cover: cover || '',
				sourceId: this.id,
				type: 'Hentai',
				...(ep != null ? { latestEpisode: ep } : {})
			});
		}

		if (out.length < 8) {
			const reThumb =
				/id:"([a-f0-9-]{36})",slug:"([^"]+)",title:"([^"]*)"[\s\S]{0,500}?thumbUrl:"(https:\/\/cdn\.hentaiworld\.tv\/[^"]+)"/g;
			while ((m = reThumb.exec(html)) !== null) {
				const slug = m[2];
				const title = this.cleanTitle(m[3]);
				const cover = m[4];
				const href = `/videos/${slug}`;
				const id = this.cleanId(href);
				if (seen.has(id) || !title) continue;
				seen.add(id);
				const ep = this.parseEpisodeNumber(title, href);
				out.push({
					id,
					title,
					cover: cover || '',
					sourceId: this.id,
					type: 'Hentai',
					...(ep != null ? { latestEpisode: ep } : {})
				});
			}
		}
		return out;
	}

	private parseListCards($: cheerio.CheerioAPI, html?: string): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const push = (href: string, title: string, cover: string, ep?: number) => {
			const id = this.cleanId(href);
			if (!this.isVideoPath(id) && !this.isSeriesPath(id)) return;
			if (seen.has(id)) return;
			const t = this.cleanTitle(title);
			if (!t || t.length < 2) return;
			if (/skip to content|log in|sign up|watch episode/i.test(t)) return;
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

		if (html) {
			for (const item of this.parseTsrVideoPayload(html)) {
				if (seen.has(item.id)) continue;
				seen.add(item.id);
				out.push(item);
			}
		}

		$('a[href*="/videos/"]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href || /#/.test(href)) return;
			const id = this.cleanId(href);
			if (seen.has(id)) return;
			const $card = $a.closest('article, li, .card, [class*="card"], div');
			const titleRaw =
				$card.find('h2, h3, .title, [class*="title"]').first().text() ||
				$a.attr('title') ||
				$card.find('img').attr('alt') ||
				$a.text() ||
				'';
			let title = this.cleanTitle(titleRaw);
			title = title
				.replace(/^\d{1,2}:\d{2}/, '')
				.replace(/,?\s*\d{1,2}:\d{2}\b.*$/i, '')
				.replace(/\s*Views:.*$/i, '')
				.replace(/\s*Rating:.*$/i, '')
				.trim();
			title = this.cleanTitle(title);
			if (!title) return;
			const cover = this.extractCoverFrom($card.length ? $card : $a);
			const ep = this.parseEpisodeNumber(title, href);
			push(href, title, cover, ep);
		});

		return out;
	}

	private extractMeta($: cheerio.CheerioAPI): {
		japanese?: string;
		description: string;
		genres: string[];
		studios: string[];
		released?: string;
		duration?: string;
		score?: string;
	} {
		const genres: string[] = [];
		const seenG = new Set<string>();
		$('a[href*="/tags/"], a[href*="?tags="], a[href*="/tag/"]').each((_, el) => {
			const g = $(el).text().replace(/^#/, '').replace(/\s+/g, ' ').trim();
			if (!g || g.length > 40) return;
			const key = g.toLowerCase();
			if (seenG.has(key)) return;
			seenG.add(key);
			genres.push(g);
		});

		$('a, span, button').each((_, el) => {
			const t = $(el).text().trim();
			if (/^#[A-Za-z]/.test(t) && t.length < 30) {
				const g = t.replace(/^#/, '');
				const key = g.toLowerCase();
				if (!seenG.has(key)) {
					seenG.add(key);
					genres.push(g);
				}
			}
		});

		const studios: string[] = [];
		$('a[href*="/studios/"], a[href*="/studio/"]').each((_, el) => {
			const s = $(el).text().replace(/\s+/g, ' ').trim();
			if (s && !studios.includes(s)) studios.push(s);
		});

		const bodyHtml = $('body').html() || '';
		const bodyText = bodyHtml
			.replace(/<br\s*\/?\s*>/gi, '\n')
			.replace(/<\/p>/gi, '\n')
			.replace(/<[^>]+>/g, ' ')
			.replace(/[ \t]+/g, ' ');

		let japanese: string | undefined;
		const h1 = $('h1').first();
		const afterH1 = h1.next().text().trim();
		if (afterH1 && /[\u3040-\u30ff\u4e00-\u9faf]/.test(afterH1) && afterH1.length < 80) {
			japanese = afterH1;
		}

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			'';
		description = description.replace(/\s+/g, ' ').trim();

		const released =
			bodyText.match(/Released\s*\n?\s*([A-Za-z]+ \d{1,2},?\s*\d{4})/i)?.[1] ||
			bodyText.match(/Released\s*:\s*([^\n]+)/i)?.[1]?.trim();

		const duration =
			bodyText.match(/Duration\s*\n?\s*(\d{1,2}:\d{2}(?::\d{2})?)/i)?.[1] ||
			bodyText.match(/\b(\d{1,2}:\d{2})\b/)?.[1];

		const score = bodyText.match(/(\d{1,3})\s*%\s*liked/i)?.[1]
			? `${bodyText.match(/(\d{1,3})\s*%\s*liked/i)![1]}%`
			: undefined;

		return {
			japanese,
			description,
			genres,
			studios,
			released,
			duration,
			score
		};
	}

	private extractMp4Sources(html: string): string[] {
		const found = new Set<string>();
		const re = /https?:\/\/cdn\.hentaiworld\.tv\/videos\/[^"'\\\s<>]+\/video\.mp4/gi;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) found.add(m[0]);
		// generic mp4 on cdn
		const re2 = /https?:\/\/cdn\.hentaiworld\.tv\/[^"'\\\s<>]+\.mp4/gi;
		while ((m = re2.exec(html)) !== null) found.add(m[0]);
		return Array.from(found);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/new-releases' : `/new-releases?page=${p}`;

		try {
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);
			const items = this.parseListCards($, html);
			return items.slice(0, PER_PAGE_TARGET);
		} catch (e) {
			console.warn('[hentaiworld] latest failed', path, e);
			return [];
		}
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return this.getLatestAnime(1, opts);

		const page = Math.max(1, Number(opts?.page) || 1);
		const enc = encodeURIComponent(q);
		const path =
			page <= 1 ? `/search?q=${enc}` : `/search?q=${enc}&page=${page}`;

		try {
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);
			return this.parseListCards($, html).slice(0, PER_PAGE_TARGET);
		} catch (e) {
			console.warn('[hentaiworld] search failed', path, e);
			return [];
		}
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const html = await this.fetchHtml(id);
		const $ = cheerio.load(html);

		let title =
			this.cleanTitle($('h1').first().text()) ||
			this.cleanTitle($('meta[property="og:title"]').attr('content') || '') ||
			this.cleanTitle($('title').text());

		const $seriesLink = $('a[href*="/series/"]').first();
		const seriesHref = $seriesLink.attr('href') || '';
		const seriesLinkTitle = this.cleanTitle($seriesLink.text());
		if (!title && seriesLinkTitle) title = seriesLinkTitle;

		const meta = this.extractMeta($);
		if (!title && meta.japanese) title = meta.japanese;
		if (!title) title = id;

		let cover = this.extractDetailCover($);

		let episodes: AnimeEpisode[] = [];
		let seriesId = this.isSeriesPath(id) ? id : '';
		if (seriesHref) seriesId = this.cleanId(seriesHref);

		if (seriesId && this.isSeriesPath(seriesId) && seriesId !== id) {
			try {
				const seriesHtml = await this.fetchHtml(seriesId);
				const $s = cheerio.load(seriesHtml);
				const seriesTitle = this.cleanTitle($s('h1').first().text());
				if (seriesTitle) title = seriesTitle;
				const seriesCover = this.extractDetailCover($s);
				if (seriesCover) cover = seriesCover;
				const seriesMeta = this.extractMeta($s);
				if (seriesMeta.description) meta.description = seriesMeta.description;
				if (seriesMeta.genres.length) meta.genres = seriesMeta.genres;
				if (seriesMeta.studios.length) meta.studios = seriesMeta.studios;
				if (seriesMeta.japanese) meta.japanese = seriesMeta.japanese;

				$s('a[href*="/videos/"]').each((_, el) => {
					const $a = $s(el);
					const href = $a.attr('href') || '';
					const epId = this.cleanId(href);
					if (!this.isVideoPath(epId)) return;
					if (episodes.some((e) => e.id === epId)) return;
					let epTitle = this.cleanTitle(
						$a.attr('title') ||
							$a.find('[class*="title"], h2, h3').first().text() ||
							$a.text()
					);
					epTitle = epTitle
						.replace(/^\d{1,2}:\d{2}/, '')
						.replace(/,?\s*\d{1,2}:\d{2}\b.*$/i, '')
						.replace(/\s*Views:.*$/i, '')
						.trim();
					epTitle = this.cleanTitle(epTitle);
					const num = this.parseEpisodeNumber(epTitle, href) ?? episodes.length + 1;
					if (!epTitle || /watch episode|prev|next/i.test(epTitle)) {
						epTitle = `Episode ${num}`;
					}
					episodes.push({
						id: epId,
						title: epTitle,
						number: num
					});
				});
			} catch (e) {
				console.warn('[hentaiworld] series fetch failed', seriesId, e);
			}
		}

		if (episodes.length === 0) {
			$('a[href*="/videos/"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const epId = this.cleanId(href);
				if (!this.isVideoPath(epId)) return;
				if (episodes.some((e) => e.id === epId)) return;
				let epTitle = this.cleanTitle($a.attr('title') || $a.text());
				epTitle = epTitle
					.replace(/^\d{1,2}:\d{2}/, '')
					.replace(/,?\s*\d{1,2}:\d{2}\b.*$/i, '')
					.replace(/\s*Views:.*$/i, '')
					.trim();
				const num = this.parseEpisodeNumber(epTitle, href) ?? episodes.length + 1;
				if (!epTitle || /watch episode|prev|next|now playing/i.test(epTitle)) {
					epTitle = `Episode ${num}`;
				}
				episodes.push({ id: epId, title: epTitle, number: num });
			});
		}

		if (episodes.length === 0) {
			const num = this.parseEpisodeNumber(title, id) ?? 1;
			episodes = [
				{
					id: this.isVideoPath(id) ? id : id,
					title: title.includes('Episode') ? title : `Episode ${num}`,
					number: num
				}
			];
		}

		episodes.sort((a, b) => a.number - b.number);

		const parsedEp = this.parseEpisodeNumber(title, id);
		return {
			id: seriesId || id,
			title: title || id,
			cover,
			sourceId: this.id,
			type: 'Hentai',
			status: 'Completed',
			description: meta.description || title,
			genres: meta.genres,
			studios: meta.studios.length ? meta.studios : undefined,
			japaneseTitle: meta.japanese,
			released: meta.released,
			duration: meta.duration,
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
		const html = await this.fetchHtml(id);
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

		const files = this.extractMp4Sources(html);
		for (let i = 0; i < files.length; i++) {
			const label = files.length === 1 ? 'HD' : `HD ${i + 1}`;
			add(label, files[i], 'mp4');
			add(`Download ${label}`, files[i], 'download');
		}

		const m3u8Re = /https?:\/\/[^"'\\\s<>]+\.m3u8[^"'\\\s<>]*/gi;
		let m: RegExpExecArray | null;
		while ((m = m3u8Re.exec(html)) !== null) {
			add('HLS', m[0], 'hls');
		}

		const $ = cheerio.load(html);
		$('iframe[src]').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src) return;
			if (/ads?\.|doubleclick|gtm|googletag/i.test(src)) return;
			add('Embed', src, 'embed');
		});

		streams.sort((a, b) => {
			const rank = (t: AnimeStreamType) =>
				t === 'hls' ? 0 : t === 'mp4' ? 1 : t === 'embed' ? 2 : 3;
			return rank(a.type) - rank(b.type);
		});

		return streams;
	}
}

export default HentaiWorldSource;
