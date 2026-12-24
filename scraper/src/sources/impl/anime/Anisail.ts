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
	meta = { flag: 'id', lang: 'ID', isR18: false };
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
		return /gofile|filedon|acefile|pixeldrain|mediafire|mega\.nz|mega\.co|dropbox|kamado|udon|krakenfiles|racaty|hxfile|solidfiles|userscloud|dbree|anonfiles|zippyshare|gofile\.io|pixeldrain\.com|acefile\.co/i.test(
			u
		);
	}

	private isValidExternalDownload(url: string): boolean {
		try {
			const abs = this.absUrl(url);
			const u = new URL(abs);
			const host = u.hostname.replace(/^www\./, '').toLowerCase();
			if (!host) return false;
			if (host === 'anisail.com' || host.endsWith('.anisail.com')) return false;
			if ((u.pathname === '/' || u.pathname === '') && !u.search) return false;
			return this.isDownloadHost(abs, host);
		} catch {
			return false;
		}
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

	private extractMeta($: cheerio.CheerioAPI): Record<string, string> {
		const meta: Record<string, string> = {};
		const set = (rawKey: string, value: string) => {
			const k = rawKey
				.toLowerCase()
				.replace(/[:\s]+$/g, '')
				.replace(/\s+/g, ' ')
				.trim();
			const v = value.replace(/\s+/g, ' ').trim();
			if (!k || !v || v.length > 200) return;

			const map: Array<[RegExp, string]> = [
				[/^japanese$/, 'japanese'],
				[/^english$/, 'english'],
				[/^synonyms?$/, 'synonyms'],
				[/^status$/, 'status'],
				[/^type$|^tipe$/, 'type'],
				[/^source$/, 'source'],
				[/^duration$|^durasi$/, 'duration'],
				[/^total\s*episodes?$|^episodes?$/, 'total episodes'],
				[/^season$|^musim$/, 'season'],
				[/^studios?$/, 'studio'],
				[/^producers?$|^produser$/, 'producers'],
				[/^released?$|^dirilis$|^aired$|^rilis$/, 'released'],
				[/^score$|^rating$/, 'score']
			];
			for (const [re, key] of map) {
				if (re.test(k)) {
					if (!meta[key] || meta[key].length > v.length) meta[key] = v;
					return;
				}
			}
		};

		const scanText = (t: string) => {
			const text = t.replace(/\s+/g, ' ').trim();
			if (!text || text.length > 180) return;
			const colon = text.match(
				/^(Japanese|English|Synonyms|Status|Type|Tipe|Source|Duration|Durasi|Total\s*Episodes?|Episodes?|Season|Musim|Studio|Producers?|Produser|Released?|Dirilis|Aired|Rilis|Score|Rating)\s*:?\s*(.+)$/i
			);
			if (colon) set(colon[1], colon[2]);
		};

		$('.spe span, .infoanime .spe span, .infox .spe span, .anime-info span, .info-content span, .alterego span').each(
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
					if (label && value) set(label, value);
					return;
				}
				scanText($el.text());
			}
		);

		$('.infoanime, .infox, .anime-info, .spe, .detail, .data').find('span, div, p, li').each((_, el) => {
			const $el = $(el);
			if ($el.children().length > 3) return;
			scanText($el.text());
		});

		if (meta['status']) {
			const m = meta['status'].match(
				/\b(ongoing|completed|complete|finished|hiatus|upcoming)\b/i
			);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (meta['status'].length > 40) delete meta['status'];
		}
		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 20) delete meta['type'];
		}
		if (meta['season']) {
			const s = meta['season'];
			const ok =
				/^(winter|spring|summer|fall|autumn)\s+\d{4}$/i.test(s) ||
				/^s(?:eason)?\s*\d+$/i.test(s) ||
				/^\d{4}$/.test(s);
			if (!ok && s.length > 30) delete meta['season'];
		}

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) meta['score'] = score;

		return meta;
	}

	private extractGenres($: cheerio.CheerioAPI): string[] {
		const genres: string[] = [];
		const seen = new Set<string>();
		const add = (g: string) => {
			const v = g.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 28) return;
			if (/^(more|genre|genres|genred|genre\s*:|\d+)$/i.test(v)) return;
			const key = v.toLowerCase();
			if (seen.has(key)) return;
			seen.add(key);
			genres.push(v);
		};

		const selectors = [
			'.infoanime .genre-info a',
			'.infox .genre-info a',
			'.genre-info a',
			'.genxed a',
			'.genres a',
			'.genre a',
			'span.genre a',
			'.info-content a[href*="/genre/"]',
			'a[href*="/genre/"]',
			'a[href*="/genres/"]'
		];
		for (const sel of selectors) {
			$(sel).each((_, el) => add($(el).text()));
			if (genres.length) return genres;
		}

		const genreTextSources = [
			$('.infoanime, .infox, .spe, .anime-info, .detail').text(),
			$('body').text().slice(0, 8000)
		];
		for (const blob of genreTextSources) {
			const m = blob.match(/Genre\s*:?\s*([A-Za-z0-9][A-Za-z0-9\s,/&-]{2,120}?)(?:\n|Status|Type|Tipe|Studio|Score|Episode|Durasi|Duration|$)/i);
			if (!m?.[1]) continue;
			for (const part of m[1].split(/[,|/]/)) add(part);
			if (genres.length) break;
		}

		return genres;
	}

	private cleanDescription(raw: string): string {
		let t = raw.replace(/\s+/g, ' ').trim();
		t = t.split(
			/\b(?:Tipe|Type|Genre|Status|Studio|Produser|Producers|Dirilis|Released|Musim|Season|Skor|Score|Duration|Durasi|Total Episode|Japanese|English|Synonyms|Alternatif|Checking|Download\s*BATCH|Terakhir Nonton)\s*:/i
		)[0];
		t = t.replace(/\s*(Subtitle Indonesia)\s*$/i, '').trim();
		return t.slice(0, 2000);
	}

	// ── Details ─────────────────────────────────────────────────────────────
	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.extractSlug(animeId) || animeId.replace(/^\/+|\/+$/g, '');
		const path = `/anime/${slug}/`;

		const html = await this.fetchHtml(path.endsWith('/') ? path : `${path}/`);
		const $ = cheerio.load(html);

		const title =
			$('h1.entry-title, .infoanime h1, h1').first().text().trim() ||
			$('meta[property="og:title"]').attr('content') ||
			slug;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('meta[name="twitter:image"]').attr('content') ||
				this.imgSrc($('.thumb img, .cover img, .poster img, .infoanime img').first()) ||
				''
		);

		const description = this.cleanDescription(
			$('.infoanime .desc .entry-content-single, .desc .entry-content-single, .sinopsis, .infoanime .desc, .synopsis')
				.first()
				.text() ||
				$('.entry-content p').first().text() ||
				''
		);

		const meta = this.extractMeta($);
		const genres = this.extractGenres($);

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

		const yearRaw = meta['released'] || meta['season'] || '';
		const yearMatch = yearRaw.match(/(20\d{2}|19\d{2})/);
		const totalEpisodes =
			meta['total episodes'] ||
			(episodes.length ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

		return {
			id: path.replace(/\/+$/, '') || `/anime/${slug}`,
			title: this.cleanTitle(title),
			cover,
			sourceId: this.id,
			description,
			genres,
			episodes,
			latestEpisode: episodes[0]?.number,
			status: meta['status'],
			type: meta['type'] || 'Anime',
			studios: meta['studio']
				? meta['studio'].split(/[,;]/).map((s) => s.trim()).filter(Boolean)
				: undefined,
			producers: meta['producers']
				? meta['producers'].split(/[,;]/).map((s) => s.trim()).filter(Boolean)
				: undefined,
			japaneseTitle: meta['japanese'],
			englishTitle: meta['english'],
			synonyms: meta['synonyms']
				? meta['synonyms'].split(/[,;]/).map((s) => s.trim()).filter(Boolean)
				: undefined,
			sourceMaterial: meta['source'],
			duration: meta['duration'],
			totalEpisodes,
			season: meta['season'],
			released: meta['released'],
			score: meta['score'],
			year: yearMatch ? parseInt(yearMatch[1], 10) : undefined
		};
	}

	private parseDownloadPage($: cheerio.CheerioAPI, pageUrl: string): AnimeStreamSource[] {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushDl = (label: string, href: string) => {
			const raw = (href || '').trim();
			if (!raw || raw === '#' || /^javascript:/i.test(raw) || /^mailto:/i.test(raw)) return;
			if (!this.isValidExternalDownload(raw)) return;
			const abs = this.absUrl(raw);
			if (!abs || seen.has(abs)) return;
			seen.add(abs);
			out.push({
				label,
				url: abs,
				type: 'download',
				headers: { Referer: pageUrl }
			});
		};

		const pickHref = ($el: cheerio.Cheerio<any>): string => {
			const direct = (
				$el.attr('href') ||
				$el.attr('data-href') ||
				$el.attr('data-url') ||
				$el.attr('data-link') ||
				$el.attr('data-src') ||
				$el.attr('data-wpel-link') ||
				''
			).trim();
			if (direct && direct !== '#' && !/^javascript:/i.test(direct)) return direct;

			const onclick = ($el.attr('onclick') || '').trim();
			if (onclick) {
				const m =
					onclick.match(/(?:window\.open|location\.href|location\.assign)\s*\(\s*['"]([^'"]+)['"]/i) ||
					onclick.match(/['"](https?:\/\/[^'"]+)['"]/i);
				if (m?.[1]) return m[1].trim();
			}
			return '';
		};

		$('tr, .dl-item, .download-item, li, .row, .list-download li, table tbody tr').each(
			(_, el) => {
				const $row = $(el);
				const rowText = $row.text().replace(/\s+/g, ' ').trim();
				const qualityMatch = rowText.match(/\b(360|480|720|1080|1440|2160)p?\b/i);
				if (!qualityMatch) return;

				const quality = qualityMatch[1].replace(/p$/i, '') + 'p';
				const $links = $row.find('a, [data-href], [data-url], [data-link]');
				if (!$links.length) return;

				$links.each((__, a) => {
					const $a = $(a);
					const href = pickHref($a);
					if (!href) return;
					const host = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
					if (host.length > 30 && !this.isDownloadHost(href, host)) return;
					pushDl(`${quality} · ${host}`, href);
				});
			}
		);

		if (!out.length) {
			$('a, [data-href], [data-url]').each((_, el) => {
				const $a = $(el);
				const href = pickHref($a);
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

		const push = (
			label: string,
			url: string,
			asDownload = false,
			referer = this.baseUrl
		) => {
			const rawUrl = url.trim();
			if (!rawUrl || rawUrl === '#' || /^javascript:/i.test(rawUrl)) return;
			const abs = this.absUrl(rawUrl);
			if (!abs || seen.has(abs)) return;
			seen.add(abs);
			streams.push({
				label: label || (asDownload ? 'Download' : 'Server'),
				url: abs,
				type: asDownload ? 'download' : this.detectStreamType(abs),
				headers: { Referer: referer }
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

		if (streamOptions?.resolveEmbeds) {
			const embeds = streams.filter((stream) => stream.type === 'embed').slice(0, 12);
			await Promise.all(
				embeds.map(async (stream) => {
					try {
						const mediaUrls = await this.resolveEmbedMedia(stream.url);
						for (const mediaUrl of mediaUrls) {
							const mediaType = this.detectStreamType(mediaUrl);
							if (mediaType === 'mp4' || mediaType === 'hls') {
								push(
									`${stream.label} · ${mediaType.toUpperCase()}`,
									mediaUrl,
									false,
									stream.url
								);
							}
						}
					} catch (error) {
						const host = new URL(stream.url).hostname;
						console.warn(
							`[anisail] unable to resolve direct media from ${host}`,
							error instanceof Error ? error.name : 'unknown error'
						);
					}
				})
			);
		}

		const downloadPageUrls = new Set<string>();

		$('a[href*="streaming-download"]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (href) downloadPageUrls.add(this.absUrl(href));
		});

		$('[data-post]').each((_, el) => {
			const post = ($(el).attr('data-post') || '').trim();
			if (/^\d+$/.test(post)) {
				downloadPageUrls.add(this.absUrl(`/streaming-download/?id=${post}`));
			}
		});

		const bodyClass = $('body').attr('class') || '';
		const postCandidates = [
			bodyClass.match(/postid-(\d+)/i)?.[1],
			$('article[id]').attr('id')?.match(/(\d+)/)?.[1],
			$('link[rel="shortlink"]').attr('href')?.match(/[?&]p=(\d+)/i)?.[1],
			html.match(/["']post[_-]?id["']\s*[:=]\s*["']?(\d+)/i)?.[1],
			html.match(/streaming-download\/?\?id=(\d+)/i)?.[1]
		].filter(Boolean) as string[];
		for (const id of postCandidates) {
			downloadPageUrls.add(this.absUrl(`/streaming-download/?id=${id}`));
		}

		$('a[href*="download"], button[onclick*="download"], [data-url*="streaming-download"]').each(
			(_, el) => {
				const href = (
					$(el).attr('href') ||
					$(el).attr('data-url') ||
					$(el).attr('onclick') ||
					''
				).trim();
				const m = href.match(/streaming-download[^"'\\\s]*[?&]id=(\d+)/i);
				if (m?.[1]) {
					downloadPageUrls.add(this.absUrl(`/streaming-download/?id=${m[1]}`));
				}
			}
		);

		for (const dlPage of downloadPageUrls) {
			try {
				const dlHtml = await this.fetchHtml(dlPage);
				if (/just a moment|cf-browser-verification|challenge-platform/i.test(dlHtml)) {
					continue;
				}
				const $dl = cheerio.load(dlHtml);
				for (const item of this.parseDownloadPage($dl, dlPage)) {
					if (seen.has(item.url)) continue;
					seen.add(item.url);
					streams.push(item);
				}
			} catch {
				/* ignore */
			}
		}

		$(
			'.download a, .dlbox a, .list-download a, #download a, .soraddlx a, .entry-content a'
		).each((_, el) => {
			const $a = $(el);
			const href = (
				$a.attr('href') ||
				$a.attr('data-href') ||
				$a.attr('data-url') ||
				$a.attr('data-link') ||
				''
			).trim();
			const host = $a.text().replace(/\s+/g, ' ').trim();
			if (!href || !this.isValidExternalDownload(href)) return;
			const quality =
				$a.closest('tr, li, div').text().match(/\b(360|480|720|1080)p?\b/i)?.[1] || '';
			const q = quality ? `${quality.replace(/p$/i, '')}p · ` : '';
			push(`${q}${host || 'Download'}`, href, true);
		});

		if (!streams.length) {
			const details = failures.length ? ` ${failures.join('; ')}` : '';
			throw new Error(`No playable stream sources found for ${path}.${details}`);
		}

		return streams;
	}
}

export default AnisailSource;
