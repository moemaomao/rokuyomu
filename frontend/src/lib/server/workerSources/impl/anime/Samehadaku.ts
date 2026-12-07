/**
 * Samehadaku (v2.samehadaku.how)
 *
 * Latest  : /anime-terbaru/  &  /anime-terbaru/page/{n}/
 * Search  : /?s={q}&post_type=anime
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}/
 * Streams : player options (data-post/data-nume) → POST /wp-admin/admin-ajax.php
 *           action=player_ajax
 *           + Download section (direct MP4 only)
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{slug}-episode-{n}   (pathname only)
 *
 * Frontend Worker version — TANPA cfCookieJar (itu hanya di scraper Node).
 * AJAX pakai header biasa + Referer halaman episode.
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

	private isPublicMediaUrl(url: URL): boolean {
		const host = url.hostname.toLowerCase().replace(/\.$/, '');
		return (
			(url.protocol === 'http:' || url.protocol === 'https:') &&
			!url.username &&
			!url.password &&
			host !== 'localhost' &&
			!host.endsWith('.localhost') &&
			!host.endsWith('.local') &&
			!host.endsWith('.internal') &&
			!host.includes(':') &&
			!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
		);
	}

	private extractDirectMediaUrls(markup: string, baseUrl: string): string[] {
		const normalized = markup
			.replace(/\\u0026/gi, '&')
			.replace(/\\x26/gi, '&')
			.replace(/\\\//g, '/')
			.replace(/&amp;/gi, '&');
		const found = new Set<string>();
		const add = (raw: string) => {
			try {
				const url = new URL(raw.trim().replace(/[),;]+$/, ''), baseUrl);
				if (!this.isPublicMediaUrl(url) || this.detectStreamType(url.href) === 'embed') return;
				found.add(url.href);
			} catch {
				/* ignore malformed media URLs */
			}
		};

		const $ = cheerio.load(normalized);
		$('video, source, [data-file], [data-src], [data-url]').each((_, el) => {
			const $el = $(el);
			for (const attr of ['src', 'data-src', 'data-file', 'data-url', 'file']) {
				const value = $el.attr(attr);
				if (value) add(value);
			}
		});

		const patterns = [
			/(?:file|src|source|url)\s*[:=]\s*["']([^"']+)["']/gi,
			/https?:\/\/[^"'`\s<>]+/gi
		];
		for (const pattern of patterns) {
			const matcher = new RegExp(pattern.source, pattern.flags);
			let match: RegExpExecArray | null;
			while ((match = matcher.exec(normalized)) !== null) {
				add(match[1] || match[0]);
			}
		}

		return Array.from(found).slice(0, 8);
	}

	private async resolveEmbedMedia(embedUrl: string): Promise<string[]> {
		const url = new URL(embedUrl);
		if (!this.isPublicMediaUrl(url)) return [];
		if (this.detectStreamType(url.href) !== 'embed') return [url.href];

		const markup = await this.fetchHtml(url.href);
		return this.extractDirectMediaUrls(markup, url.href);
	}

	private extractPlayerUrl(raw: string): string | null {
		const candidates = [raw.trim()];
		const seen = new Set<string>();

		while (candidates.length) {
			const value = candidates.shift()?.trim() || '';
			if (!value || seen.has(value)) continue;
			seen.add(value);

			try {
				const parsed: unknown = JSON.parse(value);
				if (typeof parsed === 'string') {
					candidates.push(parsed);
				} else if (parsed && typeof parsed === 'object') {
					const response = parsed as Record<string, unknown>;
					for (const key of ['iframe', 'url', 'embed', 'data', 'player', 'src']) {
						if (typeof response[key] === 'string') candidates.push(response[key]);
					}
				}
			} catch {
				/* not JSON */
			}

			if (/^[a-z\d+/]+=*$/i.test(value) && value.length > 32) {
				try {
					const decoded =
						typeof atob === 'function'
							? atob(value)
							: typeof Buffer !== 'undefined'
								? Buffer.from(value, 'base64').toString('utf8')
								: '';
					if (decoded && /<(?:iframe|video|source)\b|https?:\/\//i.test(decoded)) {
						candidates.push(decoded);
					}
				} catch {
					/* not base64 */
				}
			}

			if (/^https?:\/\//i.test(value) || value.startsWith('//')) {
				return this.absUrl(value);
			}

			const $markup = cheerio.load(value);
			const playerUrl =
				$markup('iframe').first().attr('src') ||
				$markup('iframe').first().attr('data-src') ||
				$markup('video').first().attr('src') ||
				$markup('video source').first().attr('src') ||
				$markup('source').first().attr('src') ||
				'';
			if (playerUrl) return this.absUrl(playerUrl);

			const dataEm = $markup('[data-em]').first().attr('data-em');
			if (dataEm) candidates.push(dataEm);
		}

		return null;
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^japanese$/, 'japanese'],
			[/^english$/, 'english'],
			[/^synonyms?$/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type$/, 'type'],
			[/^source$/, 'source'],
			[/^duration$/, 'duration'],
			[/^total\s*episodes?$/, 'total episodes'],
			[/^episodes?$/, 'total episodes'],
			[/^season$/, 'season'],
			[/^studios?$/, 'studio'],
			[/^producers?$/, 'producers'],
			[/^released?$/, 'released'],
			[/^aired$/, 'released'],
			[/^score$/, 'score'],
			[/^rating$/, 'score']
		];
		for (const [re, key] of map) {
			if (re.test(k)) return key;
		}
		return null;
	}

	private extractMeta($: cheerio.CheerioAPI): Record<string, string> {
		const meta: Record<string, string> = {};

		const setMeta = (rawKey: string, value: string) => {
			const key = this.normalizeMetaKey(rawKey);
			if (!key) return;
			const v = value.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 200) return;
			if (meta[key] && meta[key].length <= v.length && meta[key].length < 40) return;
			meta[key] = v;
		};

		$('.spe span, .infoanime .spe span, .infox .spe span, .anime-info .spe span').each(
			(_, el) => {
				const $el = $(el);
				const $b = $el.find('b, strong').first();
				if ($b.length) {
					const label = $b.text().replace(/:/g, '').trim();
					const value = $el
						.clone()
						.children('b, strong')
						.remove()
						.end()
						.text()
						.replace(/^[:\s]+/, '')
						.trim();
					if (label && value) setMeta(label, value);
					return;
				}

				const t = $el.text().replace(/\s+/g, ' ').trim();
				if (!t) return;

				const colon = t.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
				if (colon) {
					setMeta(colon[1], colon[2]);
					return;
				}

				const parts = t.split(/\s+/);
				if (parts[0]?.toLowerCase() === 'total' && /^episode/i.test(parts[1] || '')) {
					setMeta('total episodes', parts.slice(2).join(' '));
					return;
				}
				if (parts.length >= 2) {
					setMeta(parts[0], parts.slice(1).join(' '));
				}
			}
		);

		$('.infoanime .infox span, .infox .spe span, .data-info span').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			const m = t.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
			if (m) setMeta(m[1], m[2]);
		});

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['season']) {
			const s = meta['season'];
			const ok =
				/^(winter|spring|summer|fall|autumn)\s+\d{4}$/i.test(s) ||
				/^s(?:eason)?\s*\d+$/i.test(s) ||
				/^\d{4}$/.test(s);
			if (!ok) delete meta['season'];
		}

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (st.length > 30) delete meta['status'];
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|ONA|Music)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 20) delete meta['type'];
		}

		return meta;
	}

	private splitMetaList(value?: string): string[] | undefined {
		const items = value
			?.split(/[,;/|]/)
			.map((item) => item.trim())
			.filter((item) => item && item.length < 60);
		return items?.length ? items : undefined;
	}

	private extractGenres($: cheerio.CheerioAPI): string[] {
		const genres: string[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.infoanime .genre-info a',
			'.infox .genre-info a',
			'.genre-info a',
			'.genxed a',
			'.genres a[href*="/genre/"]',
			'a[href*="/genre/"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').toLowerCase();
				if (href && !/\/genre\//i.test(href) && !sel.includes('genre-info') && !sel.includes('genxed')) {
					return;
				}
				const g = $a.text().replace(/\s+/g, ' ').trim();
				if (!g || g.length > 28) return;
				if (/^(more|genre|genres|\d+)$/i.test(g)) return;
				const key = g.toLowerCase();
				if (seen.has(key)) return;
				seen.add(key);
				genres.push(g);
			});
			if (genres.length) break;
		}

		return genres;
	}

	private collectPlayerOptions($: cheerio.CheerioAPI): Array<{
		nume: string;
		post: string;
		dtype: string;
		label: string;
	}> {
		const out: Array<{ nume: string; post: string; dtype: string; label: string }> = [];
		const seen = new Set<string>();

		const selectors = [
			'.east_player_option',
			'li.east_player_option',
			'.player-option',
			'.mirror li',
			'.server ul li',
			'#server ul li',
			'.playeroption',
			'[data-nume][data-post]',
			'li[data-nume]',
			'div[data-nume][data-post]',
			'a[data-nume][data-post]',
			'button[data-nume][data-post]'
		].join(', ');

		$(selectors).each((_, el) => {
			const $opt = $(el);
			const nume = ($opt.attr('data-nume') || '').trim();
			const post = ($opt.attr('data-post') || '').trim();
			const dtype = ($opt.attr('data-type') || 'schtml').trim();
			if (!nume || !post) return;

			const key = `${post}:${nume}:${dtype}`;
			if (seen.has(key)) return;
			seen.add(key);

			const label =
				$opt.find('span').first().text().replace(/\s+/g, ' ').trim() ||
				$opt.text().replace(/\s+/g, ' ').trim() ||
				`Server ${nume}`;

			out.push({ nume, post, dtype, label });
		});

		return out;
	}

	private async resolvePlayerAjax(
		post: string,
		nume: string,
		dtype: string,
		refererPath: string
	): Promise<string | null> {
		const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');
		const body = new URLSearchParams({
			action: 'player_ajax',
			post,
			nume,
			type: dtype
		});

		const headers: Record<string, string> = {
			...this.headers,
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			Accept: '*/*',
			Referer: this.absUrl(refererPath),
			Origin: this.baseUrl,
			'X-Requested-With': 'XMLHttpRequest'
		};

		try {
			const res = await fetch(ajaxUrl, {
				method: 'POST',
				headers,
				body,
				redirect: 'follow'
			});
			if (!res.ok) return null;
			const raw = await res.text();
			if (!raw || /just a moment|cf-browser-verification|challenge-platform/i.test(raw)) {
				return null;
			}
			return this.extractPlayerUrl(raw);
		} catch {
			return null;
		}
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
				.trim() ||
			$('.infoanime .desc, .infox .desc').first().text().replace(/\s+/g, ' ').trim();

		const meta = this.extractMeta($);
		const status = meta['status'] || undefined;
		const type = meta['type'] || 'Anime';
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const synonyms = this.splitMetaList(meta['synonyms']);
		const sourceMaterial = meta['source'] || undefined;
		const duration = meta['duration'] || undefined;
		const totalEpisodes = meta['total episodes'] || undefined;
		const season = meta['season'] || undefined;
		const released = meta['released'] || undefined;
		const score = meta['score'] || undefined;
		const yearRaw = released || season || '';
		const yearMatch = yearRaw.match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
		const genres = this.extractGenres($);

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		$('.lstepsiode.listeps ul li, .listeps ul li, ul.lcp_catlist li, .eps ul li').each(
			(_, el) => {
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
			}
		);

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
		const totalEpisodesFinal =
			totalEpisodes ||
			(episodes.length > 0 ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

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
			totalEpisodes: totalEpisodesFinal,
			season,
			producers,
			released,
			score,
			episodes
		};
	}

	private isDownloadHost(url: string, text = ''): boolean {
		const u = `${url} ${text}`.toLowerCase();
		return /gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|zippyshare|racaty|hxfile|upstream|streamlare|solidfiles|userscloud|dbree|anonfiles|ouo\.io|ouo\.press|linkvertise|ouo/i.test(
			u
		);
	}

	private qualityNear($a: cheerio.Cheerio<any>): string {
		const rowText = $a
			.closest('li, tr, div, p')
			.text()
			.replace(/\s+/g, ' ')
			.trim();
		const m =
			rowText.match(/\b(360p|480p|720p|1080p|1440p|2160p|4k|mp4hd|fullhd|hd)\b/i) ||
			rowText.match(/\b(mkv|mp4|x265|x264)\b/i);
		return m ? m[1].toUpperCase() : '';
	}

	private formatNear($a: cheerio.Cheerio<any>): string {
		const candidates = [
			$a.closest('ul, table, ol').prevAll('h2, h3, h4, p, div, b, strong').first().text(),
			$a.closest('ul, table, ol').parent().children('h2, h3, h4, b, strong, p').first().text(),
			$a.closest('li, tr').parent().prev().text(),
			$a.closest('.download-eps, .download, .dl-box, .list-download, .box-download, #download').find('h2, h3, h4').first().text()
		];
		for (const raw of candidates) {
			const t = String(raw || '').replace(/\s+/g, ' ').trim();
			const m = t.match(/\b(MKV|MP4|x265|x264|HEVC)\b/i);
			if (m) return m[1].toUpperCase();
		}
		return '';
	}

	async getEpisodeStreams(
		episodeId: string,
		streamOptions?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;

		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (
			label: string,
			url: string,
			opts: { forceMp4?: boolean; asDownload?: boolean; referer?: string } = {}
		) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication/i.test(abs)) return;
			seen.add(abs);

			const type: AnimeStreamType = opts.asDownload
				? 'download'
				: opts.forceMp4
					? 'mp4'
					: this.detectStreamType(abs);

			streams.push({
				label: label || (opts.asDownload ? 'Download' : 'Server'),
				url: abs,
				type,
				headers: { Referer: opts.referer || this.baseUrl + '/' }
			});
		};

		const options = this.collectPlayerOptions($);
		if (options.length) {
			const results = await Promise.all(
				options.map(async (opt) => {
					const src = await this.resolvePlayerAjax(opt.post, opt.nume, opt.dtype, pagePath);
					return src ? { label: opt.label, src } : null;
				})
			);
			for (const r of results) {
				if (r) pushStream(r.label, r.src);
			}
		}

		if (!streams.some((s) => s.type !== 'download')) {
			$(
				'#pembed iframe, .player-embed iframe, .playerarea iframe, #player-embed iframe, #embed_holder iframe, .video-content iframe, iframe'
			).each((i, el) => {
				const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
				if (!src) return;
				if (/chatango|discord|ads|facebook/i.test(src)) return;
				pushStream(`Default ${i + 1}`, src);
			});
		}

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
			'.dlbox',
			'.entry-content'
		].join(', ');

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
				const isHls = /\.m3u8(\?|$)/i.test(href);
				if (isDirectVideo || isHls) {
					const label = $a.text().replace(/\s+/g, ' ').trim() || 'Direct video';
					pushStream(label, href, { forceMp4: isDirectVideo });
				}
			});

		const hosterRe =
			/gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles/i;

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				if (/\.(mp4|mkv|webm|m3u8)(\?|$)/i.test(href)) return;

				const hostText = $a.text().replace(/\s+/g, ' ').trim();
				if (!this.isDownloadHost(href, hostText) && !hosterRe.test(href) && !hosterRe.test(hostText)) {
					return;
				}

				if (/ouo\.|linkvertise|shrink|bit\.ly/i.test(href) && !hosterRe.test(hostText)) {
					return;
				}

				const quality = this.qualityNear($a);
				const fmt = this.formatNear($a);
				const hostLabel =
					hostText ||
					(href.match(
						/(gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega)/i
					)?.[1] ?? 'Download');

				const parts = [fmt, quality, hostLabel].filter(Boolean);
				const label = parts.length ? parts.join(' · ') : hostLabel;

				pushStream(label, href, { asDownload: true });
			});

		if (streamOptions?.resolveEmbeds) {
			const embeds = streams.filter((stream) => stream.type === 'embed').slice(0, 12);
			const resolutionFailures: string[] = [];
			await Promise.all(
				embeds.map(async (stream) => {
					try {
						const mediaUrls = await this.resolveEmbedMedia(stream.url);
						for (const mediaUrl of mediaUrls) {
							const mediaType = this.detectStreamType(mediaUrl);
							if (mediaType === 'mp4' || mediaType === 'hls') {
								pushStream(`${stream.label} · ${mediaType.toUpperCase()}`, mediaUrl, {
									forceMp4: mediaType === 'mp4',
									referer: stream.url
								});
							}
						}
					} catch (error) {
						const host = new URL(stream.url).hostname;
						const message = error instanceof Error ? error.message : String(error);
						const failure = /cloudflare|challenge|just a moment|captcha/i.test(message)
							? `${host} is protected by an anti-bot challenge.`
							: `${host} could not be inspected.`;
						resolutionFailures.push(failure);
						console.warn(`[samehadaku] unable to resolve direct media from ${host}`, error);
					}
				})
			);
			if (
				!streams.some((stream) => stream.type === 'mp4' || stream.type === 'hls') &&
				resolutionFailures.length
			) {
				throw new Error(
					`No direct video stream was found. ${resolutionFailures[0]} The embed host must allow server-side access or provide an authorized direct stream URL.`
				);
			}
		}

		return streams;
	}
}

export default SamehadakuSource;
