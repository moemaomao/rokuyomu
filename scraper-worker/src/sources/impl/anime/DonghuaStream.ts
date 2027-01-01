/**
 * DonghuaStream (donghuastream.org)
 *
 * Latest  : /anime/?status=&type=&order=update&page={n}
 *           (homepage Latest Release used to fill episode badges on page 1)
 * Search  : /?s={q}
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}-.../   (pathname only)
 * Streams : iframe embeds (Dailymotion, Rumble, etc.) + download links
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{episode-slug}   (pathname only)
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

export class DonghuaStreamSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'donghuastream';
	name = 'DonghuaStream';
	baseUrl = 'https://donghuastream.org';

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
		return id.replace(/^\//, '').replace(/-episode-\d+.*$/i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-litespeed-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const src = `${text} ${path}`;

		const bracket = src.match(/\[(\d+(?:\.\d+)?)\]/);
		if (bracket) return parseFloat(bracket[1]);

		const rangeSep = src.match(
			/(?:episode[_-]?)?(\d+(?:\.\d+)?)\s*(?:~|–|—|to|-)\s*(\d+(?:\.\d+)?)/i
		);
		if (rangeSep) {
			const a = parseFloat(rangeSep[1]);
			const b = parseFloat(rangeSep[2]);
			return Math.max(a, b);
		}

		const slugPacked = String(path).match(/episode[_-]?(\d{4,})(?:-|$)/i);
		if (slugPacked) {
			const digits = slugPacked[1];
			if (digits.length % 2 === 0 && digits.length >= 6) {
				const half = digits.length / 2;
				const a = parseFloat(digits.slice(0, half));
				const b = parseFloat(digits.slice(half));
				if (b >= a && b - a < 50) return b;
			}
		}

		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);

		const fromText = src.match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);

		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private formatEpisodeTitle(text: string, path: string, number: number): string {
		const src = `${text} ${path}`;
		const rangeSep = src.match(
			/(?:episode[_-]?)?(\d+(?:\.\d+)?)\s*(?:~|–|—|to|-)\s*(\d+(?:\.\d+)?)/i
		);
		if (rangeSep) {
			const a = rangeSep[1];
			const b = rangeSep[2];
			return a === b ? `Episode ${a}` : `Episode ${a}–${b}`;
		}
		const slugPacked = String(path).match(/episode[_-]?(\d{4,})(?:-|$)/i);
		if (slugPacked) {
			const digits = slugPacked[1];
			if (digits.length % 2 === 0 && digits.length >= 6) {
				const half = digits.length / 2;
				const a = digits.slice(0, half);
				const b = digits.slice(half);
				if (parseFloat(b) >= parseFloat(a) && parseFloat(b) - parseFloat(a) < 50) {
					return `Episode ${a}–${b}`;
				}
			}
		}
		return number > 0 ? `Episode ${number}` : text.slice(0, 60) || path;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (this.isDownloadHost(u)) return 'download';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private isDownloadHost(url: string, text = ''): boolean {
		const u = `${url} ${text}`.toLowerCase();
		return /gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|zippyshare|racaty|hxfile|upstream|streamlare|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzheavier|transfernow|ouo\.io|ouo\.press|linkvertise/i.test(
			u
		);
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^status$/, 'status'],
			[/^type$/, 'type'],
			[/^network$/, 'producers'],
			[/^released?$/, 'released'],
			[/^duration$/, 'duration'],
			[/^season$/, 'season'],
			[/^episodes?$/, 'total episodes'],
			[/^total\s*episodes?$/, 'total episodes'],
			[/^fansub$/, 'fansub'],
			[/^studios?$/, 'studio'],
			[/^producers?$/, 'producers'],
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
			meta[key] = v;
		};

		$('.spe span, .info-content span, .infox span, .data span, .anime-info span, .infoanime span').each(
			(_, el) => {
				const t = $(el).text().replace(/\s+/g, ' ').trim();
				if (!t) return;
				const colon = t.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
				if (colon) setMeta(colon[1], colon[2]);
			}
		);

		$('.info-content, .spe, .infox, .seriestuinf').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			for (const part of t.split(/(?=[A-Z][a-z]+:)/)) {
				const m = part.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
				if (m) setMeta(m[1], m[2]);
			}
		});

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg, .rating').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music)\b/i);
			if (m) meta['type'] = m[1];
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
			'.genxed a',
			'.genre-info a',
			'.genres a[href*="/genres/"]',
			'a[href*="/genres/"]',
			'.seriestugenre a'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const g = $(el).text().replace(/\s+/g, ' ').trim();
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

	private seriesIdFromAnyPath(path: string): string | null {
		const id = this.cleanId(path);
		const anime = id.match(/^\/anime\/([^/]+)/i);
		if (anime?.[1]) return `/anime/${decodeURIComponent(anime[1])}`;

		const ep = id.match(/^\/(.+)-episode[_-]?\d+/i);
		if (ep?.[1]) return `/anime/${decodeURIComponent(ep[1])}`;
		return null;
	}

	private parseListItems($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('.listupd .bsx, .bsx, .listupd article, article.bs').each((_, el) => {
			const $el = $(el);
			const $aSeries = $el.find('a[href*="/anime/"]').first();
			const $aAny = $el.find('a[href]').first();
			const $a = $aSeries.length ? $aSeries : $aAny;
			const href = $a.attr('href') || '';
			if (!href) return;

			const rawPath = this.cleanId(href);
			const seriesId = this.seriesIdFromAnyPath(rawPath);
			if (!seriesId) return;

			if (seen.has(seriesId)) return;
			seen.add(seriesId);

			const rawTitle =
				$a.attr('title') ||
				$el.find('.tt, .title, h2, h3').first().text().trim() ||
				$a.text().trim();
			const title = rawTitle
				.replace(/\s+/g, ' ')
				.replace(/\s*Episode\s*\d+.*$/i, '')
				.replace(/\s*\(.*?Sub.*?\)\s*$/i, '')
				.replace(/\s*Multiple Subtitles?\s*$/i, '')
				.trim();

			const cover = this.absUrl(this.imgSrc($el.find('img').first()));

			const epCandidates = [
				$el.find('.epx').first().text().trim(),
				$el.find('.episode').first().text().trim(),
				$el.find('.limit').first().text().trim(),
				rawTitle
			].filter(Boolean);

			let latestEpisode: number | undefined;
			for (const epText of epCandidates) {
				if (!/(?:ep(?:isode)?|\[\d+\])/i.test(epText) && !/episode[_-]?\d+/i.test(rawPath)) {
					continue;
				}
				const n = this.parseEpisodeNumber(epText, rawPath);
				if (n > 0) {
					latestEpisode = n;
					break;
				}
			}

			const type = $el.find('.typez, .type').first().text().trim() || undefined;
			const status =
				$el.find('.status, .epx').first().text().match(/\b(Ongoing|Completed)\b/i)?.[1] ||
				undefined;

			out.push({
				id: seriesId,
				title: title || rawTitle || seriesId,
				cover,
				sourceId: this.id,
				type: type || undefined,
				status,
				latestEpisode
			});
		});

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = `/anime/?status=&type=&order=update&page=${p}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		let out = this.parseListItems($);

		if (p === 1) {
			try {
				const homeHtml = await this.fetchHtml('/');
				const $home = cheerio.load(homeHtml);
				const homeItems = this.parseListItems($home);

				const byId = new Map<string, number>();
				const byTitle = new Map<string, number>();
				const normalizeTitle = (title: string) =>
					title.toLowerCase().replace(/[^a-z0-9]+/g, '');

				for (const item of homeItems) {
					const episode = Number(item.latestEpisode);
					if (!Number.isFinite(episode) || episode <= 0) continue;
					if (item.id && !byId.has(item.id)) byId.set(item.id, episode);
					const key = normalizeTitle(item.title);
					if (key && !byTitle.has(key)) byTitle.set(key, episode);
				}

				for (const item of out) {
					if (item.latestEpisode != null) continue;
					const episode = byId.get(item.id) ?? byTitle.get(normalizeTitle(item.title));
					if (episode != null) item.latestEpisode = episode;
				}

				if (out.length < 16) {
					const seen = new Set(out.map((x) => x.id));
					for (const item of homeItems) {
						if (seen.has(item.id)) continue;
						seen.add(item.id);
						out.push(item);
					}
				}
			} catch {
				/* ignore */
			}
		}

		return out.slice(0, 30);
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${page}/?s=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseListItems($);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		const path = `/anime/${slug}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			$('h1.entry-title, h1[itemprop="name"], h1')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() || slug;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('meta[name="twitter:image"]').attr('content') ||
				this.imgSrc($('.thumb img, .photo img, .seriestuimg img, .poster img, img.wp-post-image').first())
		);

		const description =
			$('.entry-content p, .desc .entry-content, .seriestucontent p, .summary p')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		const meta = this.extractMeta($);
		const genres = this.extractGenres($);
		const status = meta['status'] || undefined;
		const type = meta['type'] || 'ONA';
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const duration = meta['duration'] || undefined;
		const totalEpisodes = meta['total episodes'] || undefined;
		const season = meta['season'] || undefined;
		const released = meta['released'] || undefined;
		const score = meta['score'] || undefined;
		const yearRaw = released || season || '';
		const yearMatch = yearRaw.match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

		const altRaw =
			$('.alter, .alternative, .seriestualt').first().text().trim() ||
			$('.info-content, .spe')
				.first()
				.text()
				.match(/([^,\n]+,\s*[\u4e00-\u9fff][^\n]+)/)?.[1] ||
			'';
		const synonyms = this.splitMetaList(
			altRaw
				.split(',')
				.map((s) => s.trim())
				.filter((s) => s && s.toLowerCase() !== title.toLowerCase())
				.join(', ')
		);

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();
		const epAnchors =
			$('.eplister li a, .episodelist li a, ul.episodes li a').length > 0
				? $('.eplister li a, .episodelist li a, ul.episodes li a')
				: $('a[href*="episode"]');

		epAnchors.each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href || !/episode/i.test(href)) return;
			const id = this.cleanId(href);
			if (seenEp.has(id) || /\/anime\//i.test(id)) return;

			const eplNum = $a.find('.epl-num').first().text().replace(/\s+/g, ' ').trim();
			const eplTitle = $a.find('.epl-title').first().text().replace(/\s+/g, ' ').trim();
			const eplDate = $a.find('.epl-date').first().text().replace(/\s+/g, ' ').trim();
			const rawText = (eplNum || eplTitle || $a.text()).replace(/\s+/g, ' ').trim() || id;

			if (/^(first|last|next|prev)/i.test(rawText) && rawText.length < 20) return;

			seenEp.add(id);
			const number = this.parseEpisodeNumber(eplNum || rawText, id);
			const title = this.formatEpisodeTitle(eplNum || eplTitle || rawText, id, number);
			const date = eplDate || undefined;

			episodes.push({
				id,
				title,
				number: number || episodes.length + 1,
				date
			});
		});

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
			japaneseTitle: undefined,
			englishTitle: undefined,
			synonyms,
			sourceMaterial: undefined,
			duration,
			totalEpisodes: totalEpisodesFinal,
			season,
			producers,
			released,
			score,
			episodes
		};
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

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;

		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (
			label: string,
			url: string,
			opts: { forceMp4?: boolean; asDownload?: boolean } = {}
		) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|about:blank/i.test(abs)) return;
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
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		$(
			'#pembed iframe, .player-embed iframe, .playerarea iframe, #player-embed iframe, #embed_holder iframe, .video-content iframe, iframe'
		).each((i, el) => {
			const $ifr = $(el);
			const src = (
				$ifr.attr('data-litespeed-src') ||
				$ifr.attr('data-src') ||
				$ifr.attr('src') ||
				''
			).trim();
			if (!src || /about:blank/i.test(src)) return;
			if (/chatango|discord|ads|facebook|googlesyndication/i.test(src)) return;
			const host = (() => {
				try {
					return new URL(this.absUrl(src)).hostname.replace(/^www\./, '');
				} catch {
					return `Server ${i + 1}`;
				}
			})();
			pushStream(host, src);
		});

		$('.mirror, .server, .player-option, #server, .mirrorlist').each((_, el) => {
			const $el = $(el);
			$el.find('a[href], option[value], li[data-url], [data-src]').each((__, opt) => {
				const $opt = $(opt);
				const href =
					$opt.attr('href') ||
					$opt.attr('value') ||
					$opt.attr('data-url') ||
					$opt.attr('data-src') ||
					'';
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				if (!/^https?:\/\//i.test(href) && !href.startsWith('//')) return;
				const label = $opt.text().replace(/\s+/g, ' ').trim() || 'Mirror';
				pushStream(label, href);
			});
		});

		const downloadSelectors = [
			'.download',
			'.dl-box',
			'.list-download',
			'.download-content',
			'.box-download',
			'#download',
			'.entry-content'
		].join(', ');

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const hostText = $a.text().replace(/\s+/g, ' ').trim();
				const isHoster = this.isDownloadHost(href, hostText);
				const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);

				if (isDirectVideo) {
					pushStream(hostText || 'Direct video', href, { forceMp4: true });
					return;
				}
				if (!isHoster && !/download/i.test(hostText)) return;

				const quality = this.qualityNear($a);
				const hostLabel =
					hostText ||
					(href.match(
						/(gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega|mirrored|transfernow)/i
					)?.[1] ?? 'Download');
				const parts = [quality, hostLabel].filter(Boolean);
				pushStream(parts.join(' · ') || hostLabel, href, { asDownload: true });
			});

		return streams;
	}
}
