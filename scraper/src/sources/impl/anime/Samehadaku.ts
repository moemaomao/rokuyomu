/**
 * Samehadaku (v2.samehadaku.how)
 *
 * Latest  : /anime-terbaru/  &  /anime-terbaru/page/{n}/
 * Search  : /?s={q}&post_type=anime
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}/
 * Streams : .east_player_option → POST /wp-admin/admin-ajax.php (action=player_ajax)
 *           + Download section (direct MP4 links for offline, RAR/Mediafire di-skip)
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{slug}-episode-{n}   (pathname only)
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

export class SamehadakuSource extends BaseAnimeSource implements IAnimeSource {
	id = 'samehadaku';
	name = 'Samehadaku';
	baseUrl = 'https://v2.samehadaku.how';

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

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/anime\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/-episode-\d+(?:\.\d+)?(?:-sub-indo)?$/i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return ($el.attr('data-src') || $el.attr('data-lazy-src') || $el.attr('src') || '').trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private extractIframeSrc(html: string): string | null {
		const $ = cheerio.load(html);
		const iframe = $('iframe').first().attr('src') || $('iframe').first().attr('data-src') || '';
		if (iframe) return this.absUrl(iframe);

		const m =
			html.match(/<iframe[^>]+src=["']([^"']+)["']/i) ||
			html.match(/src=["'](https?:\/\/[^"']+)["']/i);
		return m?.[1] ? this.absUrl(m[1]) : null;
	}

	private extractPlayerUrl(raw: string): string | null {
		let value = raw;
		try {
			const parsed: unknown = JSON.parse(raw);
			if (typeof parsed === 'string') {
				value = parsed;
			} else if (parsed && typeof parsed === 'object') {
				const response = parsed as Record<string, unknown>;
				const candidate =
					typeof response.iframe === 'string'
						? response.iframe
						: typeof response.url === 'string'
							? response.url
							: '';
				if (candidate) value = candidate;
			}
		} catch {
			// AJAX may return either JSON or iframe markup.
		}

		const trimmed = value.trim();
		if (/<iframe\b/i.test(trimmed)) return this.extractIframeSrc(trimmed);
		return trimmed || null;
	}

	private extractMeta($: cheerio.CheerioAPI): Record<string, string> {
		const meta: Record<string, string> = {};

		$('.spe span, .infoanime .spe span, .infox .spe span').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			const m = t.match(/^([^:]+)\s*:?\s*(.+)$/i);
			if (m) {
				const key = m[1].trim().toLowerCase();
				meta[key] = m[2].trim();
			}
		});

		const knownLabels = [
			'Japanese',
			'English',
			'Synonyms',
			'Status',
			'Type',
			'Source',
			'Duration',
			'Total Episode',
			'Total Episodes',
			'Season',
			'Studio',
			'Producers',
			'Released',
			'Score'
		];

		const $detail = $('.infoanime, .detail, .anime-info, .data, .spe, .infox, article');

		$detail.find('span, div, p, li, td, th').each((_, el) => {
			const $el = $(el);
			const text = $el.text().replace(/\s+/g, ' ').trim();
			if (!text || text.length > 150) return;

			for (const label of knownLabels) {
				const re = new RegExp(`^${label}\\s*:?\\s*(.+)$`, 'i');
				const m = text.match(re);
				if (m && m[1]) {
					const key = label.toLowerCase();
					if (!meta[key]) meta[key] = m[1].trim();
				}
			}
		});

		for (const label of knownLabels) {
			const key = label.toLowerCase();
			if (meta[key]) continue;

			const $label = $detail
				.find('*')
				.filter((_, el) => {
					const t = $(el).text().replace(/\s+/g, ' ').trim();
					return t.toLowerCase() === label.toLowerCase() && $(el).children().length === 0;
				})
				.first();

			if ($label.length) {
				let value =
					$label.next().text().trim() ||
					$label
						.parent()
						.clone()
						.children()
						.remove()
						.end()
						.text()
						.replace(new RegExp(label, 'i'), '')
						.replace(/^[:\s]+/, '')
						.trim();

				if (value && value.length < 120) {
					meta[key] = value;
				}
			}
		}

		return meta;
	}

	private splitMetaList(value?: string): string[] | undefined {
		const items = value
			?.split(/[,;]/)
			.map((item) => item.trim())
			.filter(Boolean);
		return items?.length ? items : undefined;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/anime-terbaru/' : `/anime-terbaru/page/${p}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('div.post-show ul li, .post-show ul li').each((_, el) => {
			const $li = $(el);
			const $a =
				$li.find('h2.entry-title a').first().length > 0
					? $li.find('h2.entry-title a').first()
					: $li.find('a').first();
			const href = $a.attr('href') || '';
			if (!href) return;

			const episodePath = this.cleanId(href);
			const id = episodePath;
			if (!id || seen.has(id)) return;
			seen.add(id);

			const rawTitle = $a.text().trim() || $a.attr('title') || '';
			const title = rawTitle
				.replace(/\s+/g, ' ')
				.replace(/\s*Episode\s*\d+.*$/i, '')
				.trim();
			const cover = this.absUrl(this.imgSrc($li.find('.thumb img, img').first()));
			const epText =
				$li.find('span author, .dtla author').first().text().trim() ||
				$li.find('.dtla span').first().text().trim();
			const latestEpisode = this.parseEpisodeNumber(epText || rawTitle, id);

			out.push({
				id,
				title: title || rawTitle || id,
				cover,
				sourceId: this.id,
				latestEpisode: latestEpisode || undefined
			});
		});

		return out;
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}&post_type=anime`
				: `/?s=${encodeURIComponent(q)}&post_type=anime&paged=${page}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('article.animpost, .animepost, article').each((_, el) => {
			const $el = $(el);
			const $a = $el.find('.animposx > a, .animposx a, a[href*="/anime/"]').first();
			const href = $a.attr('href') || '';
			if (!href || !/\/anime\//i.test(href)) return;

			const id = this.cleanId(href);
			if (!id.startsWith('/anime/') || seen.has(id)) return;
			seen.add(id);

			const title =
				$a.find('.title h2, h2, .data .title').first().text().trim() ||
				$a.attr('title') ||
				$el.find('h2').first().text().trim();
			const cover = this.absUrl(
				this.imgSrc(
					$a.find('img').first().length ? $a.find('img').first() : $el.find('img').first()
				)
			);
			const type =
				$a.find('.type, div.type').first().text().trim() ||
				$el.find('.type').first().text().trim() ||
				undefined;
			const status = $el.find('.data .type, .status').first().text().trim() || undefined;

			if (!title) return;
			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type,
				status
			});
		});

		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		const path = `/anime/${slug}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			$('header.info_episode h1.entry-title, h1.entry-title, h1')
				.first()
				.text()
				.replace(/\s*Sub Indo\s*$/i, '')
				.trim() || slug;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('meta[property="og:image:secure_url"]').attr('content') ||
				$('meta[name="twitter:image"]').attr('content') ||
				$('link[rel="image_src"]').attr('href') ||
				this.imgSrc($('.infoanime img, .thumb img, .poster img, article img').first())
		);

		const description =
			$(
				'.infoanime .infox .desc .entry-content-single, .desc .entry-content-single, .entry-content p, .infox .desc'
			)
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() || $('.infoanime .desc, .infox .desc').first().text().replace(/\s+/g, ' ').trim();

		const meta = this.extractMeta($);
		const status = meta['status'] || undefined;
		const type = meta['type'] || undefined;
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const synonyms = this.splitMetaList(meta['synonyms']);
		const sourceMaterial = meta['source'] || undefined;
		const duration = meta['duration'] || undefined;
		const totalEpisodes = meta['total episodes'] || meta['total episode'] || undefined;
		const season = meta['season'] || undefined;
		const released = meta['released'] || undefined;
		const score = meta['score'] || undefined;
		const yearRaw = released || season || '';
		const yearMatch = yearRaw.match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

		// Genres
		const genres: string[] = [];
		$('.genre-info a, .genres a, .genxed a, a[href*="/genre/"], .infoanime a[href*="genre"], a[rel="tag"]').each(
			(_, el) => {
				const g = $(el).text().trim();
				if (g && g.length < 30 && !genres.includes(g)) genres.push(g);
			}
		);

		// Episodes
		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		$('.lstepsiode.listeps ul li, .listeps ul li, ul.lcp_catlist li, .eps ul li').each((_, el) => {
			const $li = $(el);
			const $a = $li.find('.epsleft .lchx a, .lchx a, a[href*="episode"]').first();
			const href = $a.attr('href') || '';
			if (!href) return;
			const id = this.cleanId(href);
			if (seenEp.has(id)) return;
			seenEp.add(id);

			const epTitle = $a.text().trim() || `Episode ${id}`;
			const number = this.parseEpisodeNumber(epTitle, id);
			const date = $li.find('.date, .epsleft .date').first().text().trim();

			episodes.push({
				id,
				title: epTitle,
				number: number || episodes.length + 1,
				date: date || undefined
			});
		});

		if (!episodes.length) {
			$('a[href*="episode"]').each((_, el) => {
				const $link = $(el);
				const href = $link.attr('href') || '';
				if (!href || !/episode/i.test(href)) return;
				const id = this.cleanId(href);
				if (seenEp.has(id) || id.includes('/anime/')) return;
				const $row = $link.closest('li, div.flex.items-center');
				if (!$row.length) return;
				seenEp.add(id);
				const $titleLink = $row
					.find('h4 a[href*="episode"], h3 a[href*="episode"], .lchx a[href*="episode"]')
					.first();
				const epTitle = $titleLink.text().trim() || $link.text().trim() || id;
				const date =
					$row.find('.date, time').first().text().replace(/\s+/g, ' ').trim() ||
					$row.find('span').last().text().replace(/\s+/g, ' ').trim();
				episodes.push({
					id,
					title: epTitle,
					number: this.parseEpisodeNumber(epTitle, id) || episodes.length + 1,
					date: date || undefined
				});
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;

		return {
			id: `/anime/${slug}`,
			title,
			cover,
			sourceId: this.id,
			type,
			status,
			latestEpisode,
			year,
			description,
			genres,
			studios,
			japaneseTitle: meta['japanese'] || undefined,
			englishTitle: meta['english'] || undefined,
			synonyms,
			sourceMaterial,
			duration,
			totalEpisodes,
			season,
			producers,
			released,
			score,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const html = await this.fetchHtml(path.endsWith('/') ? path : `${path}/`);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceMp4 = false) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			seen.add(abs);

			const type: AnimeStreamType = forceMp4 ? 'mp4' : this.detectStreamType(abs);

			streams.push({
				label: label || 'Server',
				url: abs,
				type,
				headers: { Referer: this.baseUrl }
			});
		};

		// ─────────────────────────────────────────────
		// 1. Player options (Blogspot / Mega / Wibufile / dll) via AJAX
		//    Ini yang muncul di web asli (sedikit & berfungsi)
		// ─────────────────────────────────────────────
		const options = $('.east_player_option, .player-option, li.east_player_option');
		const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');

		const tasks: Promise<void>[] = [];
		options.each((_, el) => {
			const $opt = $(el);
			const nume = $opt.attr('data-nume') || '';
			const post = $opt.attr('data-post') || '';
			const dtype = $opt.attr('data-type') || 'schtml';
			const label =
				$opt.find('span').first().text().trim() ||
				$opt.text().replace(/\s+/g, ' ').trim() ||
				`Server ${nume}`;
			if (!nume || !post) return;

			tasks.push(
				(async () => {
					try {
						const body = new URLSearchParams({
							action: 'player_ajax',
							post,
							nume,
							type: dtype
						});
						const res = await fetch(ajaxUrl, {
							method: 'POST',
							headers: {
								...this.headers,
								'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
								Referer: this.absUrl(path),
								'X-Requested-With': 'XMLHttpRequest'
							},
							body
						});
						if (!res.ok) return;
						const raw = await res.text();
						const src = this.extractPlayerUrl(raw);
						if (src) pushStream(label, src);
					} catch {
						/* ignore single player failure */
					}
				})()
			);
		});

		await Promise.all(tasks);

		// Fallback iframe kalau AJAX gagal total
		if (!streams.length) {
			$('iframe').each((_, el) => {
				const src = $(el).attr('src') || $(el).attr('data-src') || '';
				if (src) pushStream('Default', src);
			});
		}

		// ─────────────────────────────────────────────
		// 2. Download links (sangat ketat)
		//    - Skip RAR / ZIP / archive
		//    - Skip Mediafire landing (bukan direct)
		//    - Hanya ambil yang jelas kualitas + hoster bagus
		// ─────────────────────────────────────────────
		const qualityRe = /(360|480|720|1080)p?/i;
		const goodHostRe =
			/(pixeldrain|krakenfiles|wibufile|gofile|gdrive|drive\.google|mega\.nz|acefile|racaty)/i;

		const downloadSelectors = [
			'.download-eps',
			'.download',
			'.dl-box',
			'.list-download',
			'.mirror',
			'.download-content',
			'.box-download',
			'#download',
			'.downloady',
			'.rld',
			'.download-link',
			'.dlbox'
		].join(', ');

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const abs = this.absUrl(href);
				if (seen.has(abs)) return;

				// Skip archive & Mediafire
				if (/\.(rar|zip|7z)(\?|$)/i.test(href) || /mediafire\.com/i.test(href)) {
					return;
				}

				let label =
					$a.text().replace(/\s+/g, ' ').trim() ||
					$a.attr('title') ||
					$a.closest('li, tr, div, p').text().replace(/\s+/g, ' ').trim() ||
					'Download';

				label = label
					.replace(/\s+/g, ' ')
					.replace(/^(download|dl)\s*/i, '')
					.trim();

				const lower = (label + ' ' + href).toLowerCase();

				const hasQuality = qualityRe.test(lower);
				const hasGoodHost = goodHostRe.test(href);
				const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);

				if (!hasQuality && !hasGoodHost && !isDirectVideo) return;

				const qMatch = lower.match(/(360|480|720|1080)p?/i);
				const quality = qMatch ? qMatch[0].toUpperCase().replace(/P$/, 'p') : '';
				const finalLabel = quality
					? `DL ${quality}`
					: `DL ${label.slice(0, 40) || 'MP4'}`;

				pushStream(finalLabel, href, isDirectVideo);
			});

		// Extra pass: tabel / entry-content (masih ketat)
		$('table a[href], .entry-content a[href]').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || seen.has(this.absUrl(href))) return;

			if (/\.(rar|zip|7z)(\?|$)/i.test(href) || /mediafire\.com/i.test(href)) return;

			const text = $a.text().replace(/\s+/g, ' ').trim().toLowerCase();
			const isQuality = /(360p|480p|720p|1080p)/i.test(text);
			const isDirect = /\.(mp4|mkv)(\?|$)/i.test(href);
			const isGoodHost = goodHostRe.test(href);

			if (isQuality || isDirect || isGoodHost) {
				const qMatch = text.match(/(360|480|720|1080)p?/i);
				const quality = qMatch ? qMatch[0].toUpperCase().replace(/P$/, 'p') : '';
				const label = quality
					? `DL ${quality}`
					: `DL ${$a.text().trim().slice(0, 30) || 'Download'}`;
				pushStream(label, href, isDirect);
			}
		});

		return streams;
	}
}
