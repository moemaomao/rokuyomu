/**
 * NekoPoi (nekopoi.care) — AV / Hentai subtitle Indonesia
 *
 * Latest  : /  &  /page/{n}/   → .nk-post-card (Episode Terbaru), dedupe series
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Detail  : /hentai/{slug}/
 * Episode : pathname (contoh: /otonari-no-nie-subtitle-indonesia-episode-1)
 * Streams : #nk-player .nk-player-frame iframe (playmogo embed) + tab labels
 *
 * ID format:
 *   series  : /hentai/{slug}     (judul dengan halaman seri)
 *   single  : /{post-slug}       (JAV / one-shot tanpa /hentai/)
 *   episode : full pathname
 *
 * Fix notes:
 * - Cover dari style background-image di .nk-thumb-crop / .nk-series-poster
 * - Nomor episode HANYA dari "Episode N" / "Ep N" / path -episode-N (bukan kode JAV 289, 770, …)
 * - Skip post info/berita (anniversary, selamat tahun baru, dll.)
 * - Stream labels dari #nk-player-tabs; header Referer untuk embed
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

const NEWS_TITLE_RE =
	/selamat\s+tahun|anniversary|mengucapkan|info\s+terkini|maintenance|domain\s+baru|pengumuman/i;

export class NekoPoiSource extends BaseAnimeSource implements IAnimeSource {
	id = 'nekopoi';
	name = 'NekoPoi';
	baseUrl = 'https://nekopoi.care';
	meta = { flag: 'id', lang: 'ID', isR18: true };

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

	private seriesIdFromHref(href: string, allowSingle = true): string {
		const path = this.cleanId(href);
		const m = path.match(/\/hentai\/([^/]+)/i);
		if (m?.[1]) return `/hentai/${decodeURIComponent(m[1])}`;
		if (!allowSingle) return '';
		if (path && path !== '/') return path;
		return '';
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/hentai\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '');
	}

	private isHentaiSeriesId(id: string): boolean {
		return /\/hentai\//i.test(id);
	}

	private bgImageUrl(style: string | undefined | null): string {
		if (!style) return '';
		const m = String(style).match(/url\((['"]?)([^'")]+)\1\)/i);
		return (m?.[2] || '').trim();
	}

	private isLikelyCoverUrl(url: string): boolean {
		const u = url.toLowerCase();
		if (!u || u.startsWith('data:')) return false;
		if (/favicon|emoji|sprite|logo|icon|avatar|badge|wp-includes|gravatar/i.test(u)) return false;
		if (/wp-content\/uploads/i.test(u)) return true;
		if (/\.(jpe?g|png|webp|avif)(\?|$)/i.test(u)) return true;
		return false;
	}

	private extractCover($el: cheerio.Cheerio<any>): string {
		const styleSelectors = [
			'.nk-series-poster',
			'.nk-thumb-crop',
			'.nk-post-thumb',
			'.nk-episode-card-thumb',
			'.nk-player-series-thumb'
		];
		for (const sel of styleSelectors) {
			const $node = $el.find(sel).first();
			const st = $node.attr('style') || '';
			const u = this.bgImageUrl(st);
			if (u && this.isLikelyCoverUrl(u)) return this.absUrl(u);
			const innerImg = (
				$node.find('img').attr('data-src') ||
				$node.find('img').attr('src') ||
				''
			).trim();
			if (innerImg && this.isLikelyCoverUrl(innerImg)) return this.absUrl(innerImg);
		}

		const rootStyle = $el.attr('style') || '';
		const uRoot = this.bgImageUrl(rootStyle);
		if (uRoot && this.isLikelyCoverUrl(uRoot)) return this.absUrl(uRoot);

		const imgs = $el.find('img').toArray();
		for (let i = 0; i < imgs.length; i++) {
			const attribs = (imgs[i] as any).attribs || {};
			const imgSrc = (
				attribs['data-src'] ||
				attribs['data-lazy-src'] ||
				attribs['data-lazy'] ||
				attribs['src'] ||
				''
			).trim();
			if (imgSrc && this.isLikelyCoverUrl(imgSrc)) return this.absUrl(imgSrc);
		}

		const html = $el.html() || '';
		const re =
			/background-image\s*:\s*url\((['"]?)(https?:\/\/[^'")]*wp-content\/uploads[^'")]+|\/wp-content\/uploads[^'")]+)\1\)/gi;
		const m = re.exec(html);
		if (m?.[2]) return this.absUrl(m[2]);

		return '';
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\[NEW\s*Release\]/gi, '')
			.replace(/\[UNCENSORED\]/gi, '')
			.replace(/Subtitle Indonesia/gi, '')
			.replace(/Indonesian Subbed\/Dubbed Online/gi, '')
			.replace(/^Unduh\s*["']?/i, '')
			.replace(/["']/g, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private seriesTitleFromEpisodeTitle(t: string): string {
		return this.cleanTitle(t)
			.replace(/\s*Episode\s*\d+(?:\.\d+)?\s*$/i, '')
			.replace(/\s*Ep\.?\s*\d+(?:\.\d+)?\s*$/i, '')
			.trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const p = String(path || '');
		const fromPath = p.match(/(?:^|[-_/])episode[-_]?(\d+(?:\.\d+)?)(?:\/|$)/i);
		if (fromPath) return parseFloat(fromPath[1]);

		const t = String(text || '');
		const fromText = t.match(/(?:episode|ep)\s*[#.:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);

		const badge = t.match(/^ep\s*(\d+(?:\.\d+)?)$/i);
		if (badge) return parseFloat(badge[1]);

		return 0;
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

	private isLockedCard($el: cheerio.Cheerio<any>): boolean {
		const blob = `${$el.attr('class') || ''} ${$el.html() || ''} ${$el.text()}`;
		return /paywall|premium|locked|gembok|members?\s*only|\bvip\b|subscription/i.test(blob);
	}

	private isNewsOrNonContent(title: string, href: string): boolean {
		if (NEWS_TITLE_RE.test(title)) return true;
		const path = this.cleanId(href).toLowerCase();
		if (/\/(info|news|announcement|blog)\b/.test(path)) return true;
		if (/selamat|anniversary|mengucapkan|tahun-baru|domain/.test(path)) return true;
		return false;
	}

	private parseLatestCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('.nk-post-card').each((_, el) => {
			const $el = $(el);
			const $seriesA = $el.find('.nk-post-meta a[href*="/hentai/"]').first();
			const $epA = $el.find('h2 a, .nk-post-meta h2 a').first();

			const seriesHref = $seriesA.attr('href') || '';
			const epHref = $epA.attr('href') || '';
			const epText = ($epA.text() || $epA.attr('title') || '').trim();

			if (this.isNewsOrNonContent(epText, epHref || seriesHref)) return;

			let id = '';
			let title = '';
			let latestEpisode: number | undefined;

			if (seriesHref) {
				id = this.seriesIdFromHref(seriesHref, false);
				title = this.cleanTitle($seriesA.text()) || this.seriesTitleFromEpisodeTitle(epText);
				const n = this.parseEpisodeNumber(epText, epHref);
				if (n > 0) latestEpisode = n;
			} else if (epHref) {
				id = this.seriesIdFromHref(epHref, true);
				title = this.cleanTitle(epText);
				const n = this.parseEpisodeNumber(epText, epHref);
				latestEpisode = n > 0 ? n : 1;
			}

			if (!id || seen.has(id)) return;
			if (!title || title.length < 2) return;
			seen.add(id);

			const cover = this.extractCover($el);

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				latestEpisode,
				type: 'Hentai'
			});
		});

		if (out.length === 0) {
			$('a.nk-series-link[href*="/hentai/"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const id = this.seriesIdFromHref(href, false);
				if (!id || seen.has(id)) return;
				const title = this.cleanTitle(
					$a.find('.title').text() || $a.attr('title') || $a.text()
				);
				if (!title || this.isNewsOrNonContent(title, href)) return;
				seen.add(id);
				out.push({
					id,
					title,
					cover: this.extractCover($a),
					sourceId: this.id,
					type: 'Hentai'
				});
			});
		}

		return out;
	}

	// ── Latest ───────────────────────────────────────────────────────────────
	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const collected: Anime[] = [];
		const seen = new Set<string>();

		const startPage = (p - 1) * 2 + 1;
		for (let i = 0; i < 2 && collected.length < PER_PAGE_TARGET; i++) {
			const pageNum = startPage + i;
			const path = pageNum <= 1 ? '/' : `/page/${pageNum}/`;
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);
			for (const item of this.parseLatestCards($)) {
				if (seen.has(item.id)) continue;
				seen.add(item.id);
				collected.push(item);
				if (collected.length >= PER_PAGE_TARGET) break;
			}
		}

		return collected.slice(0, PER_PAGE_TARGET);
	}

	// ── Search ───────────────────────────────────────────────────────────────
	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return this.getLatestAnime(1, opts);
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${page}/?s=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const fromCards = this.parseLatestCards($);
		if (fromCards.length) return fromCards.slice(0, PER_PAGE_TARGET);

		const out: Anime[] = [];
		const seen = new Set<string>();
		$('a[href*="/hentai/"]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const id = this.seriesIdFromHref(href, false);
			if (!id || seen.has(id)) return;
			const title = this.cleanTitle($a.text() || $a.attr('title') || '');
			if (!title || title.length < 2 || this.isNewsOrNonContent(title, href)) return;
			seen.add(id);
			out.push({
				id,
				title,
				cover: this.extractCover($a.parent()),
				sourceId: this.id,
				type: 'Hentai'
			});
		});
		return out.slice(0, PER_PAGE_TARGET);
	}

	// ── Details ──────────────────────────────────────────────────────────────
	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const isSeries = this.isHentaiSeriesId(id);
		const path = isSeries
			? `/hentai/${this.slugFromAnimeId(id)}/`
			: id.endsWith('/')
				? id
				: `${id}/`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		if (!isSeries) {
			return this.detailsFromSinglePost($, id);
		}

		const title =
			this.cleanTitle(
				$('.nk-series-synopsis > b').first().text() ||
					$('.nk-series-info h1, .nk-section-header h1').first().text() ||
					$('h1').first().text()
			) || this.slugFromAnimeId(id).replace(/-/g, ' ');

		const posterStyle = $('.nk-series-poster').first().attr('style') || '';
		const posterBg = this.bgImageUrl(posterStyle);
		const cover =
			(posterBg ? this.absUrl(posterBg) : '') ||
			this.extractCover($('.nk-series-detail').first()) ||
			this.extractCover($('.nk-series-info').first()) ||
			'';

		const synopsis = $('.nk-series-synopsis')
			.clone()
			.find('.nk-latest-episode, .latestheader, .latestepisode, .latestnow, b')
			.remove()
			.end()
			.text()
			.replace(/\s+/g, ' ')
			.trim();

		const meta: Record<string, string> = {};
		$('.nk-series-meta-list li').each((_, el) => {
			const $li = $(el);
			const label = $li.find('b').first().text().replace(/:$/, '').trim().toLowerCase();
			const value = $li
				.clone()
				.find('b')
				.remove()
				.end()
				.text()
				.replace(/^:\s*/, '')
				.replace(/\s+/g, ' ')
				.trim();
			if (label) meta[label] = value;
		});

		const genres = $('.nk-series-meta-list a[href*="/genres/"]')
			.map((_, el) => $(el).text().trim())
			.get()
			.filter(Boolean);

		const japaneseTitle = meta['judul jepang'] || undefined;
		const status = meta['status'] || undefined;
		const type = meta['jenis'] || 'Hentai';
		const released = meta['tayang'] || undefined;
		const producers = (meta['produser'] || '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const duration = meta['durasi'] || undefined;
		const score = meta['skor'] || undefined;
		const totalEpisodes = meta['episode'] || undefined;

		const episodes: AnimeEpisode[] = [];
		$('.nk-episode-grid a.nk-episode-card, a.nk-episode-card').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const epId = this.cleanId(href);
			if (!epId || epId === '/') return;

			const badge = $a.find('.nk-episode-badge').text().trim();
			const date = $a
				.find('.nk-episode-card-date')
				.text()
				.replace(/\s+/g, ' ')
				.trim();
			const number = this.parseEpisodeNumber(badge, href) || episodes.length + 1;

			const ep: AnimeEpisode = {
				id: epId,
				title: number ? `Episode ${number}` : badge || 'Episode',
				number,
				date: date || undefined
			};
			if (this.isLockedCard($a)) {
				(ep as AnimeEpisode & { locked?: boolean }).locked = true;
			}
			episodes.push(ep);
		});

		episodes.sort((a, b) => a.number - b.number);

		const latestEp =
			episodes.length > 0
				? episodes[episodes.length - 1].number
				: this.parseEpisodeNumber($('.latestepisode').text());

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			description: synopsis,
			genres,
			type,
			status,
			japaneseTitle,
			studios: producers.length ? producers : undefined,
			producers: producers.length ? producers : undefined,
			released,
			duration,
			score,
			totalEpisodes,
			latestEpisode: latestEp || undefined,
			episodes
		};
	}

	private detailsFromSinglePost($: cheerio.CheerioAPI, id: string): AnimeDetails {
		const title = this.cleanTitle(
			$('h1').first().text() ||
				$('.entry-title').first().text() ||
				$('.nk-player-series-title').text() ||
				id.replace(/^\//, '').replace(/-/g, ' ')
		);

		const singlePoster =
			this.bgImageUrl($('.nk-player-series-thumb').first().attr('style')) ||
			this.bgImageUrl($('.nk-thumb-crop').first().attr('style')) ||
			'';
		const cover =
			(singlePoster ? this.absUrl(singlePoster) : '') ||
			this.extractCover($('.nk-player-series').first()) ||
			this.extractCover($('article').first()) ||
			'';

		const description = $('.entry-content p, .nk-series-synopsis, article p')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();

		const epNum = this.parseEpisodeNumber(title, id) || 1;

		const episodes: AnimeEpisode[] = [
			{
				id,
				title: `Episode ${epNum}`,
				number: epNum
			}
		];

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			description,
			genres: [],
			type: 'Hentai',
			latestEpisode: epNum,
			totalEpisodes: '1',
			episodes
		};
	}

	// ── Episode streams ──────────────────────────────────────────────────────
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

		const push = (label: string, url: string, referer = `${this.baseUrl}/`) => {
			const u = (url || '').trim();
			if (!u || seen.has(u)) return;
			if (
				/chatango|discord\.com|googlesyndication|doubleclick|strip\.chat|hpyjmp|ouo\.io/i.test(
					u
				)
			)
				return;
			seen.add(u);
			streams.push({
				label: label || 'Server',
				url: this.absUrl(u),
				type: this.detectStreamType(u),
				headers: {
					Referer: referer,
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const tabLabels = new Map<string, string>();
		$('#nk-player-tabs a[href^="#"]').each((_, el) => {
			const href = ($(el).attr('href') || '').replace(/^#/, '');
			const label = $(el).text().replace(/\s+/g, ' ').trim();
			if (href && label) tabLabels.set(href, label);
		});

		$('.nk-player-frame, [id^="nk-stream-"]').each((_, el) => {
			const $frame = $(el);
			const frameId = $frame.attr('id') || '';
			const label =
				tabLabels.get(frameId) ||
				(frameId ? frameId.replace(/nk-stream-/i, 'Server ') : 'Server');
			$frame.find('iframe').each((__, iframe) => {
				const src = ($(iframe).attr('src') || $(iframe).attr('data-src') || '').trim();
				if (src) push(label, src);
			});
		});

		if (!streams.length) {
			$('#nk-player iframe, .nk-player-wrapper iframe').each((i, el) => {
				const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
				if (src) push(`Server ${i + 1}`, src);
			});
		}

		$('video source, video').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (src && !src.startsWith('blob:')) push('Direct', src);
		});

		$('a[href]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (!/\.(mp4|mkv|webm|m3u8)(\?|$)/i.test(href)) return;
			push($(el).text().trim() || 'Direct', href);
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
								push(
									`${stream.label} · ${mediaType.toUpperCase()}`,
									mediaUrl,
									stream.url
								);
							}
						}
					} catch (error) {
						const host = new URL(stream.url).hostname;
						const message = error instanceof Error ? error.message : String(error);
						const failure = /cloudflare|challenge|just a moment|captcha/i.test(message)
							? `${host} is protected by an anti-bot challenge.`
							: `${host} could not be inspected.`;
						resolutionFailures.push(failure);
						console.warn(
							`[nekopoi] unable to resolve direct media from ${host}`,
							error
						);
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

export default NekoPoiSource;
