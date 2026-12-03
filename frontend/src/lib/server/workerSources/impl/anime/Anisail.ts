/**
 * Anisail (anisail.com)
 *
 * Latest  : /rilisan-anime-terbaru/  &  /rilisan-anime-terbaru/page/{n}/
 * Search  : /?s={q}
 * Detail  : /anime/{slug}/
 * Episode : /{slug}/  (atau path episode)
 * Download: /streaming-download/?id={n}  (tabel kualitas × hoster)
 *
 * ID format:
 *   anime   : {slug}          (tanpa /anime/)
 *   episode : full pathname   (contoh: /judul-episode-1/)
 *
 * Frontend Worker — tanpa cfCookieJar.
 * Catatan: site sering kena CF.
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType
} from '../../types-anime';

export class AnisailSource extends BaseAnimeSource {
	id = 'anisail';
	name = 'Anisail';
	baseUrl = 'https://anisail.com';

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

	private extractSlug(href: string, episodePath = false): string {
		const path = this.cleanId(href);
		const parts = path.split('/').filter(Boolean);
		const filtered = parts.filter(
			(p) => !['anime', 'episode', 'watch', 'rilisan-anime-terbaru'].includes(p.toLowerCase())
		);
		const slug = filtered.pop() || parts.pop() || '';
		if (!episodePath && parts.includes('anime')) return slug;
		return slug
			.replace(/-(?:episode|ep|eps?)-?\d+(?:\.\d+)?(?:-sub-indo)?$/i, '')
			.replace(/-\d+(?:\.\d+)?(?:-sub-indo)?$/i, '');
	}

	private animeSeriesId(href: string, episodePath = false): string {
		const slug = this.extractSlug(href, episodePath);
		return slug ? `/${slug}` : '';
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private cleanTitle(t: string): string {
		return t
			.replace(/Subtitle Indonesia/gi, '')
			.replace(/Episode\s*\d+/gi, '')
			.replace(/\s+/g, ' ')
			.trim();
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

	private isDownloadHost(url: string, text = ''): boolean {
		const u = `${url} ${text}`.toLowerCase();
		return /gofile|filedon|acefile|pixeldrain|pixel|mediafire|mega|dropbox|kamado|udon|krakenfiles|racaty|hxfile|solidfiles|userscloud|dbree|anonfiles|zippyshare/i.test(
			u
		);
	}

	// ── Latest ──────────────────────────────────────────────────────────────
	async getLatestAnime(
		page: number,
		opts?: { type?: string }
	): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const type = (opts?.type || '').toLowerCase();
		let basePath = '/rilisan-anime-terbaru/';
		if (type === 'donghua' || type === 'chinese') {
			basePath = '/rilisan-donghua-terbaru/';
		} else if (type === 'all' || type === 'semua') {
			basePath = '/';
		}
		const path = p <= 1 ? basePath : `${basePath.replace(/\/$/, '')}/page/${p}/`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		const cards = $(
			'.episode-list .item, .anime-list .item, .post, .bs, .bsx, article, .card, .grid-item, .listupd .bs, .listupd .bsx, .bixbox .bs, .bixbox .bsx'
		);

		cards.each((_, el) => {
			const $el = $(el);
			const $a = $el.find('a').first();
			const href = $a.attr('href') || '';
			if (!href) return;

			const sourcePath = this.cleanId(href);
			const id = this.animeSeriesId(sourcePath, true);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const rawTitle =
				$el.find('.title, .tt, h2, h3, .entry-title').first().text().trim() ||
				$a.attr('title') ||
				$a.text().trim();

			const title = this.cleanTitle(rawTitle);
			if (!title) return;

			const cover = this.absUrl(this.imgSrc($el.find('img').first()));
			const epText = $el.text();
			const episodeText = epText.match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
			const episodePath =
				sourcePath.match(/-(?:episode|ep|eps?)-?(\d+(?:\.\d+)?)(?:-sub-indo)?$/i) ||
				sourcePath.match(/-(\d+(?:\.\d+)?)(?:-sub-indo)?$/i);
			const latestEpisode = Number(episodeText?.[1] || episodePath?.[1]) || undefined;
			let detectedType = 'TV';
			if (/ONA/i.test(epText) || /ONA/i.test(title)) detectedType = 'ONA';
			else if (/Movie|Film/i.test(epText) || /Movie|Film/i.test(title)) detectedType = 'Movie';
			else if (
				/Donghua|Chinese|CN/i.test(epText) ||
				type === 'donghua' ||
				type === 'chinese'
			) {
				detectedType = 'Donghua';
			}

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				latestEpisode,
				type: detectedType
			});
		});

		if (out.length === 0) {
			$('a[href*="episode"], a[href*="/anime/"], a[href*="/donghua/"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const title = this.cleanTitle($a.text().trim() || $a.attr('title') || '');
				if (title.length < 3) return;
				const id = this.animeSeriesId(href, true);
				if (!id || seen.has(id)) return;
				seen.add(id);
				out.push({
					id,
					title,
					cover: '',
					sourceId: this.id,
					type: type === 'donghua' || type === 'chinese' ? 'Donghua' : 'TV'
				});
			});
		}

		return out;
	}

	// ── Search ──────────────────────────────────────────────────────────────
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

		$('.bs, .bsx, .post, article, .search-item, .anime-item, .listupd .bs').each((_, el) => {
			const $el = $(el);
			const $a = $el.find('a').first();
			const href = $a.attr('href') || '';
			if (!href) return;

			const id = this.animeSeriesId(href);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const title = this.cleanTitle(
				$el.find('.tt, .title, h2, h3').first().text().trim() ||
					$a.attr('title') ||
					$a.text().trim()
			);
			if (!title) return;

			const cover = this.absUrl(this.imgSrc($el.find('img').first()));

			out.push({
				id,
				title,
				cover,
				sourceId: this.id
			});
		});

		return out;
	}

	// ── Details ─────────────────────────────────────────────────────────────
	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.extractSlug(animeId) || animeId.replace(/^\/+|\/+$/g, '');
		const path = `/anime/${slug}/`;

		const html = await this.fetchHtml(path.endsWith('/') ? path : `${path}/`);
		const $ = cheerio.load(html);

		const title =
			$('h1.entry-title, h1, .anime-title, .title').first().text().trim() ||
			$('meta[property="og:title"]').attr('content') ||
			slug;

		const cover = this.absUrl(
			this.imgSrc($('.thumb img, .cover img, .poster img').first()) ||
				$('meta[property="og:image"]').attr('content') ||
				''
		);

		const description =
			$('.sinopsis, .entry-content, .desc, .synopsis, .description')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() || '';

		const genres: string[] = [];
		$('.genre a, .genres a, a[href*="/genre/"]').each((_, el) => {
			const g = $(el).text().trim();
			if (g && !genres.includes(g)) genres.push(g);
		});

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		const episodeSelectors = [
			'.eplister ul li a',
			'.eplister li a',
			'.episode-list a',
			'.episodelist a',
			'.list-episode a',
			'.episodelist li a',
			'.ep-list a',
			'.listeps a',
			'.lstepsiode a',
			'.episode a',
			'ul.episodes li a',
			'.episodes-list a',
			'.listupd a[href*="episode"]',
			'a[href*="-episode-"]',
			'a[href*="/episode/"]'
		];

		$(episodeSelectors.join(', ')).each((_, el) => {
			const $link = $(el);
			const href = $link.attr('href') || '';
			if (!href) return;
			const id = this.cleanId(href);
			if (!id || seenEp.has(id) || id.includes('/anime/')) return;
			seenEp.add(id);

			const text = $link.text().trim() || $link.attr('title') || '';
			const number = this.parseEpisodeNumber(text, id) || episodes.length + 1;
			const $row = $link.closest('li');
			const date =
				$row.find('.date, .epldate, time').first().text().replace(/\s+/g, ' ').trim() ||
				$row.find('span').last().text().replace(/\s+/g, ' ').trim();

			episodes.push({
				id,
				title: text || `Episode ${number}`,
				number,
				date: date || undefined
			});
		});

		if (!episodes.length) {
			$('a[href*="episode"]').each((_, el) => {
				const $link = $(el);
				const href = $link.attr('href') || '';
				const id = this.cleanId(href);
				if (!id || seenEp.has(id) || id.includes('/anime/')) return;
				seenEp.add(id);

				const text = $link.text().trim() || $link.attr('title') || '';
				const number = this.parseEpisodeNumber(text, id) || episodes.length + 1;
				episodes.push({
					id,
					title: text || `Episode ${number}`,
					number
				});
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		return {
			id: path.replace(/\/+$/, '') || `/anime/${slug}`,
			title: this.cleanTitle(title),
			cover,
			sourceId: this.id,
			description,
			genres,
			episodes,
			latestEpisode: episodes[0]?.number
		};
	}

	private parseDownloadPage($: cheerio.CheerioAPI, pageUrl: string): AnimeStreamSource[] {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushDl = (label: string, href: string) => {
			const abs = this.absUrl(href);
			if (!abs || seen.has(abs)) return;
			if (/javascript:|#|mailto:/i.test(abs)) return;
			seen.add(abs);
			out.push({
				label,
				url: abs,
				type: 'download',
				headers: { Referer: pageUrl }
			});
		};

		$('tr, .dl-item, .download-item, li, .row, div').each((_, el) => {
			const $row = $(el);
			const rowText = $row.text().replace(/\s+/g, ' ').trim();
			const qualityMatch = rowText.match(/\b(360|480|720|1080|1440|2160)p?\b/i);
			if (!qualityMatch) return;
			const $links = $row.find('a[href]');
			if (!$links.length) return;

			const quality = qualityMatch[1].replace(/p$/i, '') + 'p';

			$links.each((__, a) => {
				const $a = $(a);
				const href = ($a.attr('href') || '').trim();
				if (!href) return;
				const host = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
				if (!this.isDownloadHost(href, host) && host.length > 24) return;
				// skip internal non-download
				if (/streaming-download|\/anime\/|\/episode/i.test(href) && !this.isDownloadHost(href, host)) {
					return;
				}
				pushDl(`${quality} · ${host}`, href);
			});
		});

		// fallback: semua link hoster di halaman
		if (!out.length) {
			$('a[href]').each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				const host = $a.text().replace(/\s+/g, ' ').trim();
				if (!href || !this.isDownloadHost(href, host)) return;
				const quality =
					$a.closest('tr, li, div').text().match(/\b(360|480|720|1080)p?\b/i)?.[1] || '';
				const q = quality ? `${quality.replace(/p$/i, '')}p · ` : '';
				pushDl(`${q}${host || 'Download'}`, href);
			});
		}

		return out;
	}

	// ── Streams ─────────────────────────────────────────────────────────────
	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;
		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, asDownload = false) => {
			const rawUrl = url.trim();
			if (!rawUrl || rawUrl === '#' || /^javascript:/i.test(rawUrl)) return;
			const abs = this.absUrl(rawUrl);
			if (!abs || seen.has(abs)) return;
			seen.add(abs);
			streams.push({
				label: label || (asDownload ? 'Download' : 'Server'),
				url: abs,
				type: asDownload ? 'download' : this.detectStreamType(abs),
				headers: { Referer: this.baseUrl }
			});
		};

		const extractIframe = (content: string): string | null => {
			let markup = content.trim();
			try {
				markup = atob(markup);
			} catch {
				/* not base64 */
			}
			const $response = cheerio.load(markup);
			const iframe =
				$response('iframe').first().attr('src') ||
				$response('iframe').first().attr('data-src') ||
				$response('video').first().attr('src') ||
				$response('source').first().attr('src');
			return iframe || null;
		};

		// 1) mirror option data-em
		$('.mirror option[data-em], select option[data-em], [data-em]').each((_, el) => {
			const $option = $(el);
			const src = extractIframe($option.attr('data-em') || '');
			if (src) {
				const label =
					$option.text().replace(/\s+/g, ' ').trim() ||
					$option.attr('data-label') ||
					'Server';
				push(label, src);
			}
		});

		// 2) player_ajax
		const failures: string[] = [];
		const options = $(
			'.east_player_option, .player-option, li.east_player_option, [data-post][data-nume]'
		);
		const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');
		const tasks: Promise<void>[] = [];

		options.each((_, el) => {
			const $option = $(el);
			const nume = $option.attr('data-nume') || $option.attr('data-server') || '';
			const post = $option.attr('data-post') || $option.attr('data-id') || '';
			const type = $option.attr('data-type') || 'schtml';
			const label =
				$option.find('span').first().text().trim() ||
				$option.text().replace(/\s+/g, ' ').trim() ||
				`Server ${nume || tasks.length + 1}`;

			if (!nume || !post) return;

			tasks.push(
				(async () => {
					try {
						const body = new URLSearchParams({
							action: 'player_ajax',
							post,
							nume,
							type
						});
						const response = await fetch(ajaxUrl, {
							method: 'POST',
							headers: {
								...this.headers,
								'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
								Referer: this.absUrl(pagePath),
								'X-Requested-With': 'XMLHttpRequest'
							},
							body
						});
						if (!response.ok) {
							throw new Error(
								`Player request failed: ${response.status} ${response.statusText}`
							);
						}

						const raw = await response.text();
						let src: string | null = null;
						try {
							const json = JSON.parse(raw) as {
								iframe?: string;
								url?: string;
								embed?: string;
								data?: string;
							};
							src = json.iframe || json.url || json.embed || null;
							if (!src && json.data) src = extractIframe(json.data);
						} catch {
							src = extractIframe(raw);
						}

						if (!src) src = extractIframe(raw);
						if (src) {
							push(label, src);
						} else if (failures.length < 3) {
							failures.push(`${label}: response did not contain a player URL`);
						}
					} catch (error) {
						if (failures.length < 3) {
							const message = error instanceof Error ? error.message : String(error);
							failures.push(`${label}: ${message}`);
						}
					}
				})()
			);
		});

		await Promise.all(tasks);

		if (!streams.length) {
			const defaultPlayer = $('#pembed').attr('data-default') || '';
			const src = defaultPlayer ? extractIframe(defaultPlayer) : null;
			if (src) push('Default server', src);
		}

		if (!streams.length) {
			$(
				'select option, .player-option, .server-list a, .mirror a, [data-player], .east_player_option, .mirror-list a'
			).each((_, el) => {
				const $element = $(el);
				const label =
					$element.text().trim() ||
					$element.attr('data-label') ||
					$element.attr('title') ||
					'Server';
				const value =
					$element.attr('value') ||
					$element.attr('data-url') ||
					$element.attr('href') ||
					$element.attr('data-player') ||
					$element.attr('data-src') ||
					'';
				const src = $element.attr('data-em')
					? extractIframe($element.attr('data-em') || '')
					: value;
				if (src) push(label, src);
			});
		}

		if (!streams.length) {
			$('iframe').each((_, el) => {
				const src = $(el).attr('src') || $(el).attr('data-src') || '';
				if (src) push('Embed', src);
			});
		}

		const downloadPageUrls = new Set<string>();
		$('a[href*="streaming-download"], a[href*="download"]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (!href) return;
			if (/streaming-download/i.test(href)) {
				downloadPageUrls.add(this.absUrl(href));
			}
		});

		if (!downloadPageUrls.size) {
			const bodyClass = $('body').attr('class') || '';
			const postMatch =
				bodyClass.match(/postid-(\d+)/i) ||
				$('article').attr('id')?.match(/(\d+)/) ||
				$('link[rel="shortlink"]').attr('href')?.match(/[?&]p=(\d+)/i);
			if (postMatch?.[1]) {
				downloadPageUrls.add(this.absUrl(`/streaming-download/?id=${postMatch[1]}`));
			}
		}

		for (const dlPage of downloadPageUrls) {
			try {
				const dlHtml = await this.fetchHtml(dlPage);
				const $dl = cheerio.load(dlHtml);
				for (const item of this.parseDownloadPage($dl, dlPage)) {
					if (seen.has(item.url)) continue;
					seen.add(item.url);
					streams.push(item);
				}
			} catch {
			}
		}

		$('.download a[href], .dlbox a[href], .list-download a[href], #download a[href], .entry-content a[href]').each(
			(_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				const host = $a.text().replace(/\s+/g, ' ').trim();
				if (!href || !this.isDownloadHost(href, host)) return;
				const quality =
					$a.closest('tr, li, div').text().match(/\b(360|480|720|1080)p?\b/i)?.[1] || '';
				const q = quality ? `${quality.replace(/p$/i, '')}p · ` : '';
				push(`${q}${host || 'Download'}`, href, true);
			}
		);

		if (!streams.length) {
			const details = failures.length ? ` ${failures.join('; ')}` : '';
			throw new Error(`No playable stream sources found for ${path}.${details}`);
		}

		return streams;
	}
}

export default AnisailSource;
