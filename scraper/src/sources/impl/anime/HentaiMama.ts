/**
 * HentaiMama (https://hentaimama.io)
 *
 * Latest  : /recent-episodes/  &  /recent-episodes/page/{n}/
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Detail  : /tvshows/{slug}/
 * Episode : /episodes/{slug}-episode-{n}/
 * Streams : POST /wp-admin/admin-ajax.php
 *           action=get_player_contents  a={postId}
 *           → JSON array of iframe HTML
 *           → resolve each embed (newjav.php / ?dt_embed=*) to real
 *             mp4/hls on javprovider.com / hentaidoge.org
 *
 * ID format:
 *   anime   : /tvshows/{slug}
 *   episode : /episodes/{slug}-episode-{n}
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
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'hentaimama';
	name = 'HentaiMama';
	baseUrl = 'https://hentaimama.io';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private coverUrl(raw: string): string {
		const abs = this.absUrl(raw);
		if (!abs) return '';
		try {
			const imageUrl = new URL(abs);
			if (/^(?:images\.)?weserv\.nl$|^wsrv\.nl$/i.test(imageUrl.hostname)) {
				const original = imageUrl.searchParams.get('url');
				if (original) return this.absUrl(original);
			}
		} catch {
			/* keep the original URL */
		}
		return abs;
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
		const ep = id.match(/\/episodes\/(.+?)-episode-\d+(?:\.\d+)?/i);
		if (ep?.[1]) return decodeURIComponent(ep[1]);
		const tv = id.match(/\/tvshows\/([^/]+)/i);
		if (tv?.[1]) return decodeURIComponent(tv[1]);
		return id.replace(/^\//, '').replace(/-episode-\d+(?:\.\d+)?$/i, '');
	}

	private seriesId(slug: string): string {
		return `/tvshows/${slug.replace(/^\/+|\/+$/g, '')}`;
	}

	private seriesSlugCandidates(slugOrPath: string): string[] {
		const base = this.seriesSlugFromPath(slugOrPath)
			.replace(/^\/+|\/+$/g, '')
			.replace(/^3d-/i, '');
		if (!base) return [];
		const out: string[] = [];
		const push = (s: string) => {
			const t = s.replace(/^\/+|\/+$/g, '').toLowerCase();
			if (t && !out.includes(t)) out.push(t);
		};

		const original = this.seriesSlugFromPath(slugOrPath).replace(/^\/+|\/+$/g, '');
		if (original) push(original);
		push(`3d-${base}`);
		push(base);
		push(`3d-${base.replace(/^3d-/i, '')}`);
		return out;
	}

	private looksLikeSeriesPage($: cheerio.CheerioAPI, slug: string): boolean {
		const title =
			$('h1.dsc-title, h1.entry-title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[property="og:title"]').attr('content') ||
			'';
		if (!title || title.length < 2) return false;
		const body = ($('body').text() || '').slice(0, 1200);
		if (/page not found|not found|error 404|nothing found|no results/i.test(body)) return false;
		if (/^hentaimama$/i.test(title.trim())) return false;
		const hasChrome =
			$('.dsc-poster, .dsc-stats, .dsc-chips, #episodes, .dt-show-episodes, a[href*="/episodes/"]')
				.length > 0;
		if (hasChrome) return true;
		const slugWords = slug.replace(/-/g, ' ').toLowerCase();
		if (title.toLowerCase() === slugWords && !hasChrome) return false;
		return title.length >= 3;
	}

	private async resolveSeriesHtml(
		slugOrPath: string
	): Promise<{ slug: string; html: string; $: cheerio.CheerioAPI }> {
		const candidates = this.seriesSlugCandidates(slugOrPath);
		let lastErr: unknown;

		for (const slug of candidates) {
			const path = `/tvshows/${slug}/`;
			try {
				const html = await this.fetchHtml(path);
				if (
					/just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
						html.slice(0, 1500)
					)
				) {
					lastErr = new Error(`CF challenge on ${path}`);
					continue;
				}
				const $ = cheerio.load(html);
				if (this.looksLikeSeriesPage($, slug)) {
					return { slug, html, $ };
				}
			} catch (e) {
				lastErr = e;
			}
		}

		const bare = candidates.find((c) => !/^3d-/i.test(c)) || candidates[0];
		if (bare) {
			for (const epPath of [
				`/episodes/${bare}-episode-1/`,
				`/episodes/3d-${bare}-episode-1/`,
				`/episodes/${bare}-episode-1`
			]) {
				try {
					const epHtml = await this.fetchHtml(epPath);
					const $ep = cheerio.load(epHtml);
					const seriesHref =
						$ep('a[href*="/tvshows/"]').first().attr('href') ||
						$ep('link[rel="canonical"]').attr('href') ||
						'';
					const fromEp = this.seriesSlugFromPath(seriesHref);
					if (fromEp && !candidates.includes(fromEp)) {
						const path = `/tvshows/${fromEp}/`;
						const html = await this.fetchHtml(path);
						const $ = cheerio.load(html);
						if (this.looksLikeSeriesPage($, fromEp)) {
							return { slug: fromEp, html, $ };
						}
					}
				} catch {
					/* try next */
				}
			}
		}

		throw lastErr instanceof Error
			? lastErr
			: new Error(`HentaiMama: series not found for ${slugOrPath}`);
	}

	private decodeHtmlEntities(s: string): string {
		return s
			.replace(/&amp;/g, '&')
			.replace(/&#038;/g, '&')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/\\\//g, '/')
			.replace(/\\u002F/gi, '/');
	}

	private async resolveEmbedStreams(
		embedUrl: string,
		_referer: string
	): Promise<Array<{ label: string; url: string; type: AnimeStreamType }>> {
		const out: Array<{ label: string; url: string; type: AnimeStreamType }> = [];
		const url = this.absUrl(this.decodeHtmlEntities(embedUrl));
		if (!url || !/^https?:\/\//i.test(url)) return out;

		try {
			const html = await this.fetchHtml(url);
			const normalized = this.decodeHtmlEntities(html);

			const sourcesBlocks: string[] = [];
			const arrayMatch = normalized.match(/sources\s*:\s*(\[[\s\S]*?\])\s*[,}]/i);
			if (arrayMatch) sourcesBlocks.push(arrayMatch[1]);

			const fileRe =
				/(?:file|src)\s*[:=]\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4|mkv|webm)[^"']*)["']/gi;
			const labeledRe =
				/\{\s*["']?file["']?\s*:\s*["'](https?:\/\/[^"']+)["']\s*,\s*["']?(?:type|label)["']?\s*:\s*["']([^"']+)["']/gi;
			const labeledRe2 =
				/\{\s*["']?(?:type|label)["']?\s*:\s*["']([^"']+)["']\s*,\s*["']?file["']?\s*:\s*["'](https?:\/\/[^"']+)["']/gi;

			const seen = new Set<string>();

			const pushUrl = (rawUrl: string, labelHint = '') => {
				const u = this.decodeHtmlEntities(rawUrl).trim();
				if (!u || seen.has(u)) return;
				if (/hentaimama\.io\/wp-content\//i.test(u)) return;
				seen.add(u);
				const type = this.detectStreamType(u);
				const quality =
					labelHint.match(/\b(2160|1440|1080|720|480|360|240)p\b/i)?.[0] ||
					u.match(/\b(2160|1440|1080|720|480|360|240)p\b/i)?.[0] ||
					'';
				const host =
					u.match(/javprovider\.com/i)?.[0] ||
					u.match(/hentaidoge\.org/i)?.[0] ||
					u.match(/https?:\/\/([^/]+)/i)?.[1] ||
					'CDN';
				const label = [host.replace(/\.(com|org)$/i, ''), quality || type.toUpperCase()]
					.filter(Boolean)
					.join(' · ');
				out.push({ label: label || 'Stream', url: u, type });
			};

			if (sourcesBlocks.length) {
				for (const block of sourcesBlocks) {
					try {
						const jsonish = block
							.replace(/(\w+)\s*:/g, '"$1":')
							.replace(/'/g, '"')
							.replace(/,\s*}/g, '}');
						const arr = JSON.parse(jsonish) as Array<Record<string, string>>;
						if (Array.isArray(arr)) {
							for (const item of arr) {
								const file = item.file || item.src || item.url || '';
								const label = item.label || item.type || '';
								if (file) pushUrl(file, label);
							}
						}
					} catch {
						let m: RegExpExecArray | null;
						const re = /["']file["']\s*:\s*["']([^"']+)["']/gi;
						while ((m = re.exec(block))) pushUrl(m[1]);
					}
				}
			}

			let m: RegExpExecArray | null;
			while ((m = labeledRe.exec(normalized))) pushUrl(m[1], m[2]);
			while ((m = labeledRe2.exec(normalized))) pushUrl(m[2], m[1]);
			while ((m = fileRe.exec(normalized))) pushUrl(m[1]);

			const bare =
				normalized.match(
					/https?:\/\/(?:na-\d+\.)?javprovider\.com\/[^\s"'<>\\]+\.(?:mp4|m3u8)[^\s"'<>\\]*/gi
				) || [];
			for (const u of bare) pushUrl(u);
			const bare2 =
				normalized.match(
					/https?:\/\/hentaidoge\.org\/[^\s"'<>\\]+\.(?:mp4|m3u8)[^\s"'<>\\]*/gi
				) || [];
			for (const u of bare2) pushUrl(u);
		} catch {
			/* embed resolve optional */
		}

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const pagesPerRequest = 3;
		const startSitePage = (p - 1) * pagesPerRequest + 1;
		const out: Anime[] = [];
		const seen = new Set<string>();

		for (let i = 0; i < pagesPerRequest && out.length < PER_PAGE; i++) {
			const sitePage = startSitePage + i;
			const path =
				sitePage <= 1 ? '/recent-episodes/' : `/recent-episodes/page/${sitePage}/`;
			let html = '';
			try {
				html = await this.fetchHtml(path);
			} catch {
				break;
			}
			const $ = cheerio.load(html);
			let foundOnPage = 0;

			$('article.item.se.episodes, article.item.episodes, .items article.item').each(
				(_, el) => {
					if (out.length >= PER_PAGE) return false;
					const $el = $(el);
					const $a =
						$el.find('a.dt-ep-cover').first().length > 0
							? $el.find('a.dt-ep-cover').first()
							: $el
									.find('.poster a[href*="/episodes/"], a[href*="/episodes/"]')
									.first();
					const href =
						$a.attr('href') ||
						$el.find('a[href*="/episodes/"]').first().attr('href') ||
						'';
					if (!href || !/\/episodes\//i.test(href)) return;

					const epPath = this.cleanId(href);

					const tvHref =
						$el.find('a[href*="/tvshows/"]').first().attr('href') ||
						$el.find('.data h3 a[href*="/tvshows/"]').attr('href') ||
						'';
					let seriesSlug = tvHref
						? this.seriesSlugFromPath(tvHref)
						: this.seriesSlugFromPath(epPath);

					if (!seriesSlug) return;

					const dedupeKey = seriesSlug.replace(/^3d-/i, '').toLowerCase();
					if (seen.has(dedupeKey)) return;
					seen.add(dedupeKey);
					foundOnPage++;

					const title =
						$el.find('.data h3 a').first().text().replace(/\s+/g, ' ').trim() ||
						$el.find('.season_m .b').first().text().replace(/\s+/g, ' ').trim() ||
						$el
							.find('img')
							.attr('alt')
							?.replace(/\s*Episode\s*\d+.*$/i, '')
							.trim() ||
						seriesSlug.replace(/-/g, ' ');

					if (/^\s*3d\b/i.test(title) && !/^3d-/i.test(seriesSlug)) {
						seriesSlug = `3d-${seriesSlug}`;
					}

					const cover = this.coverUrl(this.imgSrc($el.find('.poster img, img').first()));

					const badgeText =
						$el.find('.dt-ep-badge').first().text().trim() ||
						$el.find('.season_m .c').first().text().trim() ||
						'';
					const latestEpisode =
						this.parseEpisodeNumber(badgeText || title, epPath) || undefined;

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
				}
			);

			if (foundOnPage === 0) break;
		}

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
			if (/\/tvshows\//i.test(id) || /\/episodes\//i.test(id)) {
				seriesSlug = this.seriesSlugFromPath(id);
			} else {
				return;
			}
			if (!seriesSlug) return;
			if (/^\s*3d\b/i.test(title) && !/^3d-/i.test(seriesSlug) && /\/episodes\//i.test(id)) {
				seriesSlug = `3d-${seriesSlug}`;
			}
			const dedupeKey = seriesSlug.replace(/^3d-/i, '').toLowerCase();
			if (seen.has(dedupeKey)) return;
			seen.add(dedupeKey);

			out.push({
				id: this.seriesId(seriesSlug),
				title: title || seriesSlug.replace(/-/g, ' '),
				cover: this.coverUrl(cover),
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
		const inputSlug = this.seriesSlugFromPath(animeId);
		if (!inputSlug) throw new Error(`HentaiMama: invalid series id ${animeId}`);

		const resolved = await this.resolveSeriesHtml(inputSlug);
		const slug = resolved.slug;
		const $ = resolved.$;

		const title =
			$('h1.dsc-title, h1.entry-title, h1').first().text().replace(/\s+/g, ' ').trim() ||
			slug.replace(/-/g, ' ');

		const altTitle = $('.dsc-alt').first().text().replace(/\s+/g, ' ').trim() || undefined;

		const cover = this.coverUrl(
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
				$art
					.find('.data h3, h3, .season_m .c, .season_m span')
					.first()
					.text()
					.replace(/\s+/g, ' ')
					.trim() ||
				$a.text().replace(/\s+/g, ' ').trim() ||
				'Episode';
			const date =
				$art.find('.date, time, .card-tags .tag').first().text().replace(/\s+/g, ' ').trim() ||
				undefined;
			pushEp(href, epTitle, date);
		});

		if (!episodes.length) {
			const bareSlug = slug.replace(/^3d-/i, '');
			$('a[href*="/episodes/"]').each((_, el) => {
				const href = $(el).attr('href') || '';
				if (!href) return;
				if (!href.includes(slug) && !href.includes(bareSlug)) return;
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
			const abs = this.decodeHtmlEntities(this.absUrl(url));
			if (!abs || seen.has(abs)) return;
			if (/hentaimama\.io\/wp-content\//i.test(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|adtng|facebook/i.test(abs)) {
				return;
			}
			seen.add(abs);
			const finalType: AnimeStreamType = asDownload
				? 'download'
				: type || this.detectStreamType(abs);

			const headers: Record<string, string> = {
				Referer: `${this.baseUrl}/`,
				Origin: this.baseUrl
			};

			streams.push({
				label: label || (asDownload ? 'Download' : 'Server'),
				url: abs,
				type: finalType,
				headers
			});
		};

		const bodyClass = $('body').attr('class') || '';
		const postId =
			bodyClass.match(/\bpostid-(\d+)\b/i)?.[1] ||
			$('article[id^="post-"]').attr('id')?.match(/^post-(\d+)$/i)?.[1] ||
			$('#post_report input[name="postid"]').attr('value') ||
			$('[data-id]').first().attr('data-id') ||
			html.match(/a\s*:\s*['"](\d+)['"]/)?.[1] ||
			html.match(/data-id=["'](\d+)["']/)?.[1] ||
			'';

		const embedUrls: string[] = [];

		if (postId) {
			try {
				const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');
				const body = new URLSearchParams({
					action: 'get_player_contents',
					a: postId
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
						let list: string[] = [];
						try {
							const parsed = JSON.parse(raw.replace(/\\\//g, '/'));
							if (Array.isArray(parsed)) list = parsed.map(String);
							else if (typeof parsed === 'string') list = [parsed];
						} catch {
							list = [raw];
						}

						for (const chunk of list) {
							const $chunk = cheerio.load(this.decodeHtmlEntities(chunk));
							const src =
								$chunk('iframe').first().attr('src') ||
								$chunk('iframe').first().attr('data-src') ||
								'';
							if (src) embedUrls.push(src);
						}
					}
				}
			} catch {
				/* ajax optional */
			}
		}

		if (!embedUrls.length) {
			$('iframe').each((_, el) => {
				const src = (
					$(el).attr('src') ||
					$(el).attr('data-src') ||
					$(el).attr('data-lazy-src') ||
					''
				).trim();
				if (src && /dt_embed|newjav\.php|new2\.php/i.test(src)) {
					embedUrls.push(src);
				}
			});
		}

		const resolved = await Promise.all(
			embedUrls.map(async (embed, i) => {
				const items = await this.resolveEmbedStreams(embed, this.absUrl(pagePath));
				return { embed, index: i, items };
			})
		);

		for (const { embed, index, items } of resolved) {
			if (items.length) {
				for (const item of items) {
					push(item.label || `Mirror ${index + 1}`, item.url, item.type);
				}
			} else {
				push(`Embed ${index + 1}`, embed, 'embed');
			}
		}

		streams.sort((a, b) => {
			const rank = (s: AnimeStreamSource) => {
				if (s.type === 'mp4') return 3;
				if (s.type === 'hls') return 2;
				if (s.type === 'embed') return 1;
				return 0;
			};
			const qa = parseInt(a.label.match(/(\d{3,4})p/i)?.[1] || '0', 10);
			const qb = parseInt(b.label.match(/(\d{3,4})p/i)?.[1] || '0', 10);
			return rank(b) - rank(a) || qb - qa;
		});

		return streams;
	}
}

export default HentaiMamaSource;
