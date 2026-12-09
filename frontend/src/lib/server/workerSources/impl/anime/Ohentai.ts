/**
 * Ohentai (ohentai.org)
 *
 * Latest  : /  &  /?sort=publish_time&p={n}  (juga /index.php?...)
 * Search  : /search.php?search={q}&p={n}  (+ fallback tagsearch)
 * Detail  : /detail.php?vid={base64}
 * Series  : /sery_video.php?seryid={base64}
 * Streams : JWPlayer sources:[{"file":"..."}] + host tabs (iframe embeds)
 *           + Download link bila ada
 *
 * ID format:
 *   series  : /sery_video.php?seryid={id}
 *   episode : /detail.php?vid={id}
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

export class OhentaiSource extends BaseAnimeSource implements IAnimeSource {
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
		return id.replace(/\/+$/, '') || '/';
	}

	private isDetailPath(path: string): boolean {
		return /detail\.php\?vid=/i.test(path);
	}

	private isSeriesPath(path: string): boolean {
		return /sery_video\.php\?seryid=/i.test(path);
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
		if (/favicon|logo|sprite|emoji|avatar|badge|ads?|1x1|pixel|blank/i.test(u)) return false;
		if (/video_data|thumb|cover|episode|screenshot|\.(jpe?g|png|webp)/i.test(u)) return true;
		return false;
	}

	private extractCover($card: cheerio.Cheerio<any>): string {
		const $img = $card.find('img').first();
		const src = this.imgSrc($img);
		if (src && this.isLikelyCover(src)) return this.absUrl(src);
		return src ? this.absUrl(src) : '';
	}

	private cleanTitle(raw: string): string {
		return String(raw || '')
			.replace(/\s+/g, ' ')
			.replace(/\s*[|–—-]\s*Ohentai\.org.*$/i, '')
			.replace(/^\s*(SUBBED|RAW|HD|UNCENSORED)\s*/i, '')
			.trim();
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

	private parseListCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const push = (href: string, title: string, cover: string, ep?: number) => {
			const id = this.cleanId(href);
			if (!this.isDetailPath(id) && !this.isSeriesPath(id)) return;
			if (seen.has(id)) return;
			seen.add(id);
			const t = this.cleanTitle(title);
			if (!t || t.length < 2) return;
			if (/stripchat|live cams|sponsored|ai slut/i.test(t)) return;

			out.push({
				id,
				title: t,
				cover,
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
			const title =
				$card.find('.videotitle, .video-title, .title').first().text() ||
				$a.attr('title') ||
				$a.text() ||
				$card.find('img').attr('alt') ||
				'';
			const cover = this.extractCover($card);
			const ep = this.parseEpisodeNumber(title, href);
			push(href, title, cover, ep);
		});

		if (out.length < 6) {
			$('a[href*="detail.php?vid="]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const $card = $a.closest('div, li, article, .item, .col');
				const title =
					$card.find('.videotitle, .title').first().text() ||
					$a.attr('title') ||
					$a.text() ||
					'';
				push(href, title, this.extractCover($card.length ? $card : $a), this.parseEpisodeNumber(title, href));
			});
		}

		return out;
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

		const japanese =
			$('body')
				.text()
				.match(/Japanese\s*Name\s*:\s*([^\n]+)/i)?.[1]
				?.trim() || undefined;

		const descMatch = $('body')
			.text()
			.match(/Description\s*:\s*([\s\S]{10,800}?)(?:Show Video|More to See|Publish:|$)/i);
		let description = (descMatch?.[1] || '').replace(/\s+/g, ' ').trim();
		if (!description || description === 'None') {
			description =
				$('meta[property="og:description"]').attr('content') ||
				$('meta[name="description"]').attr('content') ||
				'';
		}

		const released = $('body')
			.text()
			.match(/Publish\s*:\s*(\d{4}-\d{2}-\d{2}[^\n]*)/i)?.[1]
			?.trim();

		const like = $('body')
			.text()
			.match(/Like!\s*\(\s*([\d,]+)\s*\)/i)?.[1]
			?.replace(/,/g, '');

		return {
			japanese,
			description: description.trim(),
			genres,
			released,
			score: like
		};
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const paths =
			p <= 1
				? ['/', '/?sort=publish_time', '/index.php?sort=publish_time']
				: [
						`/?sort=publish_time&p=${p}`,
						`/index.php?sort=publish_time&p=${p}`,
						`/?p=${p}`
					];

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
		const html = await this.fetchHtml(id.startsWith('http') ? id : id);
		const $ = cheerio.load(html);

		let title =
			this.cleanTitle($('h1').first().text()) ||
			this.cleanTitle($('meta[property="og:title"]').attr('content') || '') ||
			this.cleanTitle($('title').text());

		const seriesHref =
			$('a[href*="sery_video.php?seryid="]').first().attr('href') ||
			$('a[href*="sery_video.php"]').first().attr('href') ||
			'';

		const meta = this.extractMeta($);
		if (meta.japanese && !title) title = meta.japanese;

		const cover =
			this.absUrl($('meta[property="og:image"]').attr('content') || '') ||
			this.extractCover($.root()) ||
			this.absUrl(this.imgSrc($('img').first()));

		let episodes: AnimeEpisode[] = [];
		let seriesId = this.isSeriesPath(id) ? id : '';

		if (seriesHref) {
			seriesId = this.cleanId(seriesHref);
		}

		if (seriesId && this.isSeriesPath(seriesId)) {
			try {
				const seriesHtml = await this.fetchHtml(seriesId);
				const $s = cheerio.load(seriesHtml);
				const seriesTitle =
					this.cleanTitle($s('h1').first().text()) ||
					this.cleanTitle($s('title').text());
				if (seriesTitle) title = seriesTitle;

				$s('a[href*="detail.php?vid="]').each((_, el) => {
					const $a = $s(el);
					const href = $a.attr('href') || '';
					const epId = this.cleanId(href);
					if (!this.isDetailPath(epId)) return;
					if (episodes.some((e) => e.id === epId)) return;
					const epTitle = this.cleanTitle($a.text() || $a.attr('title') || '');
					const num = this.parseEpisodeNumber(epTitle, href) ?? episodes.length + 1;
					episodes.push({
						id: epId,
						title: epTitle || `Episode ${num}`,
						number: num,
						thumbnail: cover || undefined
					});
				});

				if (episodes.length === 0) {
					for (const item of this.parseListCards($s)) {
						if (!this.isDetailPath(item.id)) continue;
						if (episodes.some((e) => e.id === item.id)) continue;
						const num =
							typeof item.latestEpisode === 'number'
								? item.latestEpisode
								: this.parseEpisodeNumber(item.title) ?? episodes.length + 1;
						episodes.push({
							id: item.id,
							title: item.title,
							number: num,
							thumbnail: item.cover || cover || undefined
						});
					}
				}
			} catch (e) {
				console.warn('[ohentai] series fetch failed', seriesId, e);
			}
		}

		if (episodes.length === 0) {
			const num = this.parseEpisodeNumber(title, id) ?? 1;
			episodes = [
				{
					id: this.isDetailPath(id) ? id : id,
					title: title || id,
					number: num,
					thumbnail: cover || undefined
				}
			];
		}

		episodes.sort((a, b) => a.number - b.number);

		const parsedEp = this.parseEpisodeNumber(title);
		const details: AnimeDetails = {
			id: seriesId || id,
			title: title || id,
			cover,
			sourceId: this.id,
			type: 'Hentai',
			status: 'Completed',
			description: meta.description || title,
			genres: meta.genres,
			japaneseTitle: meta.japanese,
			released: meta.released,
			score: meta.score,
			totalEpisodes: String(episodes.length),
			...(parsedEp != null ? { latestEpisode: parsedEp } : {}),
			episodes
		};

		return details;
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const id = this.cleanId(episodeId);
		const html = await this.fetchHtml(id);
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
			const href =
				$el.attr('data-src') ||
				$el.attr('data-url') ||
				$el.attr('href') ||
				'';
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
