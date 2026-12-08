/**
 * HentaiMama (https://hentaimama.io)
 *
 * Latest  : /recent-episodes/  &  /recent-episodes/page/{n}/
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Detail  : /tvshows/{slug}/
 * Episode : /episodes/{slug}-episode-{n}/
 * Streams : POST /wp-admin/admin-ajax.php
 *           action=get_player_contents  a={postId}
 *           → JSON array of iframe HTML (same embeds as site)
 * Download : direct mp4/m3u8 if present in page or player response
 *
 * ID format:
 *   anime   : /tvshows/{slug}
 *   episode : /episodes/{slug}-episode-{n}
 *
 * Homepage shows ~24 titles from latest update section (unique by series).
 * Episode badge (EP N) is parsed from .dt-ep-badge / title.
 * Meta: studio, producers (studio), alt title, released/aired, genres, score, status, type.
 *
 * CF: uses BaseAnimeSource.fetchHtml → fetchWithCf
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

export class HentaiMamaSource extends BaseAnimeSource implements IAnimeSource {
	id = 'hentaimama';
	name = 'HentaiMama';
	baseUrl = 'https://hentaimama.io';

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
		const source =
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-original') ||
			$el.attr('data-srcset') ||
			$el.attr('srcset') ||
			$el.attr('src') ||
			'';
		const url = source.split(',')[0].trim().split(/\s+/)[0];
		return /^data:image\//i.test(url) ? '' : url;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromBadge = String(text).match(/\bEP\s*(\d+(?:\.\d+)?)\b/i);
		if (fromBadge) return parseFloat(fromBadge[1]);
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private seriesSlugFromPath(path: string): string {
		const id = this.cleanId(path);
		const ep = id.match(/\/episodes\/(.+?)-episode-\d+/i);
		if (ep?.[1]) return decodeURIComponent(ep[1]);
		const tv = id.match(/\/tvshows\/([^/]+)/i);
		if (tv?.[1]) return decodeURIComponent(tv[1]);
		return id.replace(/^\//, '').replace(/-episode-\d+(?:\.\d+)?$/i, '');
	}

	private seriesId(slug: string): string {
		return `/tvshows/${slug}`;
	}

	private episodeId(slug: string, ep: number | string): string {
		return `/episodes/${slug}-episode-${ep}`;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/recent-episodes/' : `/recent-episodes/page/${p}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('article.item.se.episodes, article.item.episodes, .items article.item').each((_, el) => {
			const $el = $(el);
			const $a =
				$el.find('a.dt-ep-cover').first().length > 0
					? $el.find('a.dt-ep-cover').first()
					: $el.find('.poster a[href*="/episodes/"], a[href*="/episodes/"]').first();
			const href = $a.attr('href') || $el.find('a[href*="/episodes/"]').first().attr('href') || '';
			if (!href || !/\/episodes\//i.test(href)) return;

			const epPath = this.cleanId(href);
			const seriesSlug = this.seriesSlugFromPath(epPath);
			if (!seriesSlug || seen.has(seriesSlug)) return;
			seen.add(seriesSlug);

			const title =
				$el.find('.data h3 a').first().text().replace(/\s+/g, ' ').trim() ||
				$el.find('.season_m .b').first().text().replace(/\s+/g, ' ').trim() ||
				$el.find('img').attr('alt')?.replace(/\s*Episode\s*\d+.*$/i, '').trim() ||
				seriesSlug.replace(/-/g, ' ');

			const cover = this.absUrl(
				this.imgSrc($el.find('.poster img, img').first())
			);

			const badgeText =
				$el.find('.dt-ep-badge').first().text().trim() ||
				$el.find('.season_m .c').first().text().trim() ||
				'';
			const latestEpisode = this.parseEpisodeNumber(badgeText || title, epPath) || undefined;

			const scoreText = $el.find('.rating').first().text().replace(/[^\d.]/g, '').trim();
			const yearTag = $el.find('.card-tags .tag').first().text().trim();
			const yearMatch = yearTag.match(/(20\d{2}|19\d{2})/);

			out.push({
				id: this.seriesId(seriesSlug),
				title: title || seriesSlug,
				cover,
				sourceId: this.id,
				type: 'Hentai',
				latestEpisode,
				year: yearMatch ? parseInt(yearMatch[1], 10) : undefined
			});

			if (out.length >= PER_PAGE) return false;
		});

		return out;
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${page}/?s=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		const pushItem = (
			href: string,
			title: string,
			cover: string,
			latestEpisode?: number
		) => {
			const id = this.cleanId(href);
			let seriesSlug = '';
			if (/\/tvshows\//i.test(id)) {
				seriesSlug = this.seriesSlugFromPath(id);
			} else if (/\/episodes\//i.test(id)) {
				seriesSlug = this.seriesSlugFromPath(id);
			} else {
				return;
			}
			if (!seriesSlug || seen.has(seriesSlug)) return;
			seen.add(seriesSlug);

			out.push({
				id: this.seriesId(seriesSlug),
				title: title || seriesSlug.replace(/-/g, ' '),
				cover: this.absUrl(cover),
				sourceId: this.id,
				type: 'Hentai',
				latestEpisode
			});
		};

		$('div.result-item article, article.result-item, .search-page article, article.item').each(
			(_, el) => {
				const $el = $(el);
				const $a =
					$el.find('a[href*="/tvshows/"]').first().length > 0
						? $el.find('a[href*="/tvshows/"]').first()
						: $el.find('a[href*="/episodes/"]').first();
				const href = $a.attr('href') || '';
				if (!href) return;
				const title =
					$el.find('.title a, .details .title a, h3 a, .data h3 a').first().text().trim() ||
					$a.attr('title') ||
					$a.text().trim();
				const cover = this.imgSrc($el.find('img').first());
				const badge = $el.find('.dt-ep-badge, .season_m .c').first().text().trim();
				const ep = badge ? this.parseEpisodeNumber(badge, href) : undefined;
				pushItem(href, title, cover, ep || undefined);
			}
		);

		if (!out.length) {
			$('a[href*="/tvshows/"], a[href*="/episodes/"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				if (!href) return;
				const title = $a.text().replace(/\s+/g, ' ').trim();
				const $card = $a.closest('article, .item, .result-item');
				const cover = this.imgSrc($card.find('img').first());
				pushItem(href, title, cover);
			});
		}

		return out.slice(0, PER_PAGE);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.seriesSlugFromPath(animeId);
		if (!slug) throw new Error(`HentaiMama: invalid series id ${animeId}`);

		const path = `/tvshows/${slug}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			$('h1.dsc-title, h1.entry-title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			slug.replace(/-/g, ' ');

		const altTitle = $('.dsc-alt').first().text().replace(/\s+/g, ' ').trim() || undefined;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.dsc-poster img, .poster img').first())
		);

		const description =
			$('.wp-content p, .entry-content p, .dsc-body .content, .sbox .wp-content')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			'';

		const stats: Record<string, string> = {};
		$('.dsc-stats .dsc-stat').each((_, el) => {
			const label = $(el).find('span').first().text().replace(/\s+/g, ' ').trim().toLowerCase();
			const value = $(el).find('b').first().text().replace(/\s+/g, ' ').trim();
			if (label && value) stats[label] = value;
		});

		const score = (stats['score'] || '').replace(/[^\d.]/g, '') || undefined;
		const totalEpisodes = stats['episodes'] || undefined;
		const released = stats['aired'] || stats['released'] || undefined;
		const studioText = stats['studio'] || '';
		const studios = studioText
			? studioText
					.split(/[,;/|]/)
					.map((s) => s.trim())
					.filter(Boolean)
			: undefined;

		const studioLinks: string[] = [];
		$('.dsc-stats a[href*="/studio/"], a[href*="/studio/"]').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (t && !studioLinks.includes(t)) studioLinks.push(t);
		});
		const finalStudios = studios?.length ? studios : studioLinks.length ? studioLinks : undefined;

		let status: string | undefined;
		let type: string | undefined = 'Hentai';
		$('.dsc-chips .dsc-chip').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (/airing|ongoing|completed|complete|finished|upcoming/i.test(t)) {
				status = /completed|complete|finished/i.test(t)
					? 'Completed'
					: /upcoming/i.test(t)
						? 'Upcoming'
						: 'Ongoing';
			} else if (/^(TV|OVA|ONA|Movie|Special|Hentai|3D)$/i.test(t)) {
				type = t;
			}
		});

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('.dsc-genres a[href*="/genre/"], a[href*="/genre/"]').each((_, el) => {
			const g = $(el).text().replace(/\s+/g, ' ').trim();
			if (!g || g.length > 40) return;
			const key = g.toLowerCase();
			if (seenG.has(key)) return;
			seenG.add(key);
			genres.push(g);
		});

		const yearMatch = (released || '').match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		const pushEp = (href: string, epTitle: string, date?: string) => {
			const id = this.cleanId(href);
			if (!id || seenEp.has(id) || !/\/episodes\//i.test(id)) return;
			seenEp.add(id);
			const number = this.parseEpisodeNumber(epTitle || id, id) || episodes.length + 1;
			episodes.push({
				id,
				title: epTitle || `Episode ${number}`,
				number,
				date: date || undefined
			});
		};

		$(
			'#episodes article, .dt-show-episodes article, .sbox.dt-show-episodes article, div#episodes article, .items article'
		).each((_, el) => {
			const $art = $(el);
			const $a =
				$art.find('a[href*="/episodes/"]').first().length > 0
					? $art.find('a[href*="/episodes/"]').first()
					: $art.find('.poster a, a').first();
			const href = $a.attr('href') || '';
			if (!href) return;
			const epTitle =
				$art.find('.data h3, h3, .season_m .c, .season_m span').first().text().replace(/\s+/g, ' ').trim() ||
				$a.text().replace(/\s+/g, ' ').trim() ||
				`Episode`;
			const date =
				$art.find('.date, time, .card-tags .tag').first().text().replace(/\s+/g, ' ').trim() ||
				undefined;
			pushEp(href, epTitle, date);
		});

		if (!episodes.length) {
			$('a[href*="/episodes/"]').each((_, el) => {
				const href = $(el).attr('href') || '';
				if (!href || !href.includes(slug)) return;
				const epTitle = $(el).text().replace(/\s+/g, ' ').trim() || href;
				pushEp(href, epTitle);
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;
		const totalEpisodesFinal =
			totalEpisodes ||
			(episodes.length ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

		const synonyms: string[] = [];
		if (altTitle && altTitle.toLowerCase() !== title.toLowerCase()) {
			synonyms.push(altTitle);
		}

		return {
			id: this.seriesId(slug),
			title,
			cover,
			sourceId: this.id,
			type,
			status,
			latestEpisode,
			year,
			description,
			genres,
			studios: finalStudios,
			producers: finalStudios,
			synonyms: synonyms.length ? synonyms : undefined,
			englishTitle: altTitle && /[a-z]/i.test(altTitle) ? altTitle : undefined,
			japaneseTitle: undefined,
			totalEpisodes: totalEpisodesFinal,
			released,
			score,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;
		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (
			label: string,
			url: string,
			type?: AnimeStreamType,
			asDownload = false
		) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|adtng|facebook/i.test(abs)) {
				return;
			}
			seen.add(abs);
			const finalType: AnimeStreamType = asDownload
				? 'download'
				: type || this.detectStreamType(abs);
			streams.push({
				label: label || (asDownload ? 'Download' : 'Server'),
				url: abs,
				type: finalType,
				headers: {
					Referer: `${this.baseUrl}/`,
					Origin: this.baseUrl
				}
			});
		};

		const bodyClass = $('body').attr('class') || '';
		const postId =
			$('#post_report input[name="postid"]').attr('value') ||
			$('#post_report input').eq(4).attr('value') ||
			$('input[name="post_id"], input#post_id').attr('value') ||
			$('[data-postid]').first().attr('data-postid') ||
			bodyClass.match(/\bpostid-(\d+)\b/i)?.[1] ||
			$('article[id^="post-"]').attr('id')?.match(/^post-(\d+)$/i)?.[1] ||
			'';

		const postIdMatch =
			html.match(/a\s*:\s*['"](\d+)['"]/) ||
			html.match(/data-id=["'](\d+)["']/) ||
			html.match(/post-(\d+)/) ||
			html.match(/"postid"\s*:\s*"?(\d+)"?/i);
		const resolvedPostId = postId || postIdMatch?.[1] || '';

		if (resolvedPostId) {
			try {
				const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');
				const body = new URLSearchParams({
					action: 'get_player_contents',
					a: resolvedPostId
				});
				const res = await fetch(ajaxUrl, {
					method: 'POST',
					headers: {
						...this.headers,
						'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
						Accept: '*/*',
						Referer: this.absUrl(pagePath),
						Origin: this.baseUrl,
						'X-Requested-With': 'XMLHttpRequest'
					},
					body,
					redirect: 'follow'
				});
				if (res.ok) {
					const raw = await res.text();
					if (raw && !/just a moment|cf-browser-verification|challenge-platform/i.test(raw)) {
						const getPlayerMarkup = (value: unknown): string[] => {
							if (typeof value === 'string') {
								try {
									const nested = JSON.parse(value);
									if (nested !== value) return getPlayerMarkup(nested);
								} catch {
									return [value];
								}
								return [value];
							}
							if (Array.isArray(value)) {
								return value.flatMap(getPlayerMarkup);
							}
							if (value && typeof value === 'object') {
								const payload = value as Record<string, unknown>;
								return [
									'data',
									'html',
									'content',
									'contents',
									'player',
									'players',
									'embed',
									'iframe',
									'url',
									'src',
									'file',
									'sources'
								]
									.flatMap((key) =>
										payload[key] === undefined ? [] : getPlayerMarkup(payload[key])
									);
							}
							return [];
						};

						let list: string[] = [];
						try {
							const cleaned = raw.replace(/\\\//g, '/');
							list = getPlayerMarkup(JSON.parse(cleaned));
						} catch {
							list = [raw];
						}

						list.forEach((chunk, i) => {
							const $chunk = cheerio.load(chunk);
							const src =
								$chunk('iframe').first().attr('src') ||
								$chunk('iframe').first().attr('data-src') ||
								$chunk('iframe').first().attr('data-lazy-src') ||
								$chunk('iframe').first().attr('data-url') ||
								$chunk('video source').first().attr('src') ||
								$chunk('video').first().attr('src') ||
								'';
							if (src) {
								push(`Mirror ${i + 1}`, src);
							} else {
								const normalizedChunk = String(chunk)
									.replace(/\\u002F/gi, '/')
									.replace(/\\\//g, '/')
									.replace(/&amp;/g, '&');
								const urlMatch = normalizedChunk.match(
									/(?:src|file|url|embed)\s*[:=]\s*["']?(https?:\/\/[^\s"'<>]+)/i
								) || normalizedChunk.match(/https?:\/\/[^\s"'<>]+/i);
								if (urlMatch) push(`Mirror ${i + 1}`, urlMatch[1] || urlMatch[0]);
							}
						});
					} else {
						console.warn(`[hentaimama] player request failed: ${res.status} ${res.statusText}`);
					}
				}
			} catch (error) {
				console.warn('[hentaimama] player request failed:', error);
			}
		}

		if (!streams.some((s) => s.type === 'embed' || s.type === 'hls' || s.type === 'mp4')) {
			$(
				'#pembed iframe, .player-embed iframe, .playerarea iframe, #player-embed iframe, #embed_holder iframe, .video-content iframe, iframe'
			).each((i, el) => {
				const src = (
					$(el).attr('src') ||
					$(el).attr('data-src') ||
					$(el).attr('data-lazy-src') ||
					$(el).attr('data-url') ||
					$(el).attr('data-embed') ||
					''
				).trim();
				if (!src) return;
				push(`Default ${i + 1}`, src);
			});
		}

		$('[data-src], [data-url], [data-embed], [data-player], [data-video]').each((i, el) => {
			const $el = $(el);
			const src =
				$el.attr('data-src') ||
				$el.attr('data-url') ||
				$el.attr('data-embed') ||
				$el.attr('data-player') ||
				$el.attr('data-video') ||
				'';
			if (/^https?:\/\//i.test(src)) push(`Player ${i + 1}`, src);
		});

		const rawHtml = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
		const directStreams =
			rawHtml.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*/gi) ||
			[];
		directStreams.forEach((url, i) => push(`HLS ${i + 1}`, url, 'hls'));
		const directVideos =
			rawHtml.match(/https?:\/\/[^\s"'<>\\]+?\.(?:mp4|mkv|webm)(?:\?[^\s"'<>\\]*)?/gi) ||
			[];
		directVideos.forEach((url, i) => push(`Video ${i + 1}`, url, 'mp4'));

		$('a[href]').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || href === '#' || /^javascript:/i.test(href)) return;
			if (/\.(mp4|mkv|webm)(\?|$)/i.test(href)) {
				const label = $a.text().replace(/\s+/g, ' ').trim() || 'Direct MP4';
				push(label, href, 'mp4');
			} else if (/\.m3u8(\?|$)/i.test(href)) {
				push('HLS', href, 'hls');
			}
		});

		const hosterRe =
			/gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles/i;
		$('.download a[href], .dl-box a[href], .list-download a[href], #download a[href], a[href]').each(
			(_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				if (/\.(mp4|mkv|webm|m3u8)(\?|$)/i.test(href)) return;
				const hostText = $a.text().replace(/\s+/g, ' ').trim();
				if (!hosterRe.test(href) && !hosterRe.test(hostText)) return;
				const label = hostText || 'Download';
				push(label, href, 'download', true);
			}
		);

		return streams;
	}
}

export default HentaiMamaSource;
