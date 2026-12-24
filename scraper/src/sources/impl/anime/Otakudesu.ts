/**
 * Otakudesu (otakudesu.show)
 *
 * Latest  : /ongoing-anime/  &  /ongoing-anime/page/{n}/
 *           (+ homepage #venkonten .detpost sebagai fallback page 1)
 * Search  : /?s={q}&post_type=anime
 * Detail  : /anime/{slug}/
 * Episode : /episode/{slug}/
 * Streams : iframe (#pembed / .player-embed) + mirror AJAX (nonce)
 *           + download links (.download / .dlbox)
 *           + resolve desustream embed → direct mp4/hls when possible
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /episode/{slug}
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
 *
 * Note: otakudesu.blog → 301 → otakudesu.show (Dec 2026)
 *       desustream.net sets X-Frame-Options: SAMEORIGIN → iframe blocked
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { applyCfSessionHeaders, getCfSession } from '../../../lib/cfCookieJar';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

export class OtakudesuSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'otakudesu';
	name = 'Otakudesu';
	baseUrl = 'https://otakudesu.show';

	private readonly targetPerPage = 24;

	protected headers: Record<string, string> = {
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
		'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
		Cookie: 'sg=1'
	};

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

	private animeSeriesId(href: string): string {
		const path = this.cleanId(href);
		const m = path.match(/\/anime\/([^/]+)/i);
		if (m?.[1]) return `/anime/${decodeURIComponent(m[1])}`;
		return path;
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/anime\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-srcset')?.split(/\s/)[0] ||
			$el.attr('srcset')?.split(/\s/)[0] ||
			$el.attr('src') ||
			''
		).trim();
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
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('playlist')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return t
			.replace(/\s*Subtitle\s*Indonesia.*$/i, '')
			.replace(/\s*Sub\s*Indo.*$/i, '')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private isFrameBlockedHost(url: string): boolean {
		try {
			const h = new URL(url).hostname.toLowerCase();
			return (
				h.includes('desustream') ||
				h.includes('desu-stream') ||
				h.includes('desudrive') ||
				h === 'vanfem.com' ||
				h.endsWith('.vanfem.com')
			);
		} catch {
			return false;
		}
	}

	private parseCard($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);

		const $a =
			$el.is('a') && /\/anime\//i.test($el.attr('href') || '')
				? $el
				: $el.find('a[href*="/anime/"]').first().length
					? $el.find('a[href*="/anime/"]').first()
					: $el.find('h2 a, .jdlflm a, a').first();

		const href = ($a.attr('href') || '').trim();
		if (!href || !/\/anime\//i.test(href)) return null;

		const id = this.animeSeriesId(href);

		const title = this.cleanTitle(
			$el.find('.jdlflm, h2 a, h2, .title, .tt').first().text().trim() ||
				$a.attr('title') ||
				$a.text().trim() ||
				$el.find('img').attr('alt') ||
				''
		);
		if (!title || title.length < 2) return null;

		const cover = this.absUrl(this.imgSrc($el.find('.thumb img, img').first()));

		const epBadgeRaw =
			$el.find('.epz, .epztipe, .ep, .episode, .epx, .lastep, .numepisode').first().text() ||
			'';
		const epNum = this.parseEpisodeNumber(epBadgeRaw, href);
		const latestEpisode = epNum || (/\d/.test(epBadgeRaw) ? epBadgeRaw.trim() : undefined);

		const typeText =
			$el.find('.epztipe, .typez, .type').first().text().replace(/\s+/g, ' ').trim() || undefined;
		const typeClean =
			typeText && !/episode|ep\s*\d/i.test(typeText) ? typeText.slice(0, 20) : undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: typeClean,
			latestEpisode: latestEpisode || undefined
		};
	}

	private collectCards($: cheerio.CheerioAPI, limit = this.targetPerPage): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.venz .detpost',
			'.rseries .detpost',
			'#venkonten .detpost',
			'.detpost',
			'#venkonten ul li',
			'.venser ul li',
			'article.bs',
			'article a[href*="/anime/"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				if (out.length >= limit) return;
				const card = this.parseCard($, el);
				if (!card || seen.has(card.id)) return;
				seen.add(card.id);
				out.push(card);
			});
			if (out.length >= limit) break;
		}

		if (out.length < 8) {
			$('a[href*="/anime/"]').each((_, el) => {
				if (out.length >= limit) return;
				const card = this.parseCard($, el);
				if (!card || seen.has(card.id)) return;
				seen.add(card.id);
				out.push(card);
			});
		}

		return out.slice(0, limit);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/ongoing-anime/' : `/ongoing-anime/page/${p}/`;

		let html = await this.fetchHtml(path);
		let cards = this.collectCards(cheerio.load(html), this.targetPerPage);
		if (p <= 1 && cards.length < 8) {
			const homeHtml = await this.fetchHtml('/');
			const homeCards = this.collectCards(cheerio.load(homeHtml), this.targetPerPage);
			if (homeCards.length > cards.length) cards = homeCards;
		}

		return cards;
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = (query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const params = new URLSearchParams({ s: q, post_type: 'anime' });

		const path =
			p <= 1 ? `/?${params.toString()}` : `/page/${p}/?${params.toString()}`;

		const html = await this.fetchHtml(path);
		return this.collectCards(cheerio.load(html), this.targetPerPage);
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^japanese$|^judul\s*jepang$|^japan$/, 'japanese'],
			[/^english$|^judul\s*inggris$/, 'english'],
			[/^judul$/, 'title'],
			[/^synonyms?$|^judul\s*lain$|^alt/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type$|^tipe$/, 'type'],
			[/^source$|^sumber$/, 'source'],
			[/^duration$|^durasi$/, 'duration'],
			[/^total\s*episode|^episodes?$/, 'total episodes'],
			[/^season$|^musim$/, 'season'],
			[/^studio/, 'studio'],
			[/^producer|^produser/, 'producers'],
			[/^released?$|^rilis$|^aired$|^tanggal\s*rilis/, 'released'],
			[/^score$|^skor$|^rating$/, 'score']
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
			if (!key || key === 'title') return;
			const v = value.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 200) return;
			meta[key] = v;
		};

		$('.infozingle p, .infozingle span, .spe span, .info-content p').each((_, el) => {
			const full = $(el).text().replace(/\s+/g, ' ').trim();
			if (!full.includes(':')) return;
			const idx = full.indexOf(':');
			setMeta(full.slice(0, idx), full.slice(idx + 1));
		});

		const spe = $('.spe').first().text().replace(/\s+/g, ' ');
		for (const key of [
			'Status',
			'Studio',
			'Producer',
			'Type',
			'Duration',
			'Score',
			'Skor',
			'Total Episode',
			'Released',
			'Japanese'
		]) {
			const re = new RegExp(
				`${key}\\s*:\\s*([^:]+?)(?=\\s+(?:Status|Studio|Producer|Type|Duration|Score|Skor|Total|Released|Japanese|Season|Genre)\\s*:|$)`,
				'i'
			);
			const m = spe.match(re);
			if (m) setMeta(key, m[1]);
		}

		if (meta['status']) {
			const st = meta['status'];
			if (/ongoing|airing|currently/i.test(st)) meta['status'] = 'Ongoing';
			else if (/completed|complete|finish/i.test(st)) meta['status'] = 'Completed';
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
			.map((s) => s.trim())
			.filter((s) => s && s.length < 60);
		return items?.length ? items : undefined;
	}

	private extractGenres($: cheerio.CheerioAPI): string[] {
		const genres: string[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.infozingle a[href*="/genres/"]',
			'.infozingle a[href*="/genre/"]',
			'a[href*="/genres/"]',
			'a[href*="/genre/"]',
			'.genxed a',
			'.genre-info a'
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

	private parseEpisodeList($: cheerio.CheerioAPI): AnimeEpisode[] {
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		const pushEp = (href: string, text: string, date?: string) => {
			const id = this.cleanId(href);
			if (!id || seen.has(id)) return;
			if (!/\/episode\//i.test(id) && !/episode/i.test(id)) return;
			seen.add(id);

			const number = this.parseEpisodeNumber(text, id);
			const title =
				text.replace(/\s+/g, ' ').trim() ||
				(number ? `Episode ${number}` : id.split('/').pop() || 'Episode');

			episodes.push({
				id,
				title,
				number: number || episodes.length + 1,
				date: date || undefined
			});
		};

		const selectors = [
			'.episodelist ul li a',
			'#venkonten .episodelist ul li a',
			'.venser .episodelist ul li a',
			'div.episodelist ul li a',
			'.eplister ul li a',
			'.eplister li a',
			'#episode_list a',
			'.listeps a'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const $li = $a.closest('li');
				const text =
					$li.find('.epl-title, .epl-num').text().trim() ||
					$a.text().replace(/\s+/g, ' ').trim();
				const date = $li.find('.epl-date, span.zee').first().text().trim() || undefined;
				pushEp(href, text, date);
			});
			if (episodes.length) break;
		}

		if (!episodes.length) {
			$('a[href*="/episode/"]').each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href) return;
				pushEp(href, $a.text());
			});
		}

		episodes.sort((a, b) => (a.number || 0) - (b.number || 0));
		return episodes;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const path = this.cleanId(animeId);
		const pagePath = path.includes('/anime/')
			? path.endsWith('/')
				? path
				: `${path}/`
			: `/anime/${this.slugFromAnimeId(path)}/`;

		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);

		const title = this.cleanTitle(
			$('h1.jdlrx, h1, .jdlrx').first().text().trim() ||
				$('title')
					.text()
					.replace(/\s*[-–|].*otaku.*$/i, '')
					.trim()
		);

		const cover = this.absUrl(
			this.imgSrc(
				$(
					'.fotoanime img, .infozingle img, .thumb img, .bixbox .thumb img, img.attachment-post-thumbnail'
				).first()
			)
		);

		const description = (
			$('.sinopc').text() ||
			$('.entry-content[itemprop="description"]').text() ||
			$('.sinopsys').text() ||
			''
		)
			.replace(/\s+/g, ' ')
			.trim();

		const genres = this.extractGenres($);
		const meta = this.extractMeta($);

		const japaneseTitle = meta['japanese'];
		const englishTitle = meta['english'];
		const synonyms = this.splitMetaList(meta['synonyms']);
		const sourceMaterial = meta['source'];
		const duration = meta['duration'];
		const totalEpisodes = meta['total episodes'];
		const season = meta['season'];
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const released = meta['released'];
		const score = meta['score'];
		const status = meta['status'];
		const type = meta['type'];

		let year: number | undefined;
		const y = (released || '').match(/\b(19|20)\d{2}\b/);
		if (y) year = parseInt(y[0], 10);

		const episodes = this.parseEpisodeList($);
		const totalEpisodesFinal =
			totalEpisodes || (episodes.length ? String(episodes.length) : undefined);

		return {
			id: this.animeSeriesId(pagePath),
			title: title || this.slugFromAnimeId(pagePath),
			cover,
			sourceId: this.id,
			type,
			status,
			year,
			description: description || '',
			genres,
			studios,
			japaneseTitle,
			englishTitle,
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

	private extractPlayerUrl(raw: string): string | null {
		const candidates = [raw.trim()];
		const seen = new Set<string>();

		while (candidates.length) {
			const value = candidates.shift()?.trim() || '';
			if (!value || seen.has(value)) continue;
			seen.add(value);

			try {
				const parsed: unknown = JSON.parse(value);
				if (typeof parsed === 'string') candidates.push(parsed);
				else if (parsed && typeof parsed === 'object') {
					const obj = parsed as Record<string, unknown>;
					for (const key of ['iframe', 'url', 'embed', 'data', 'player', 'src', 'file']) {
						if (typeof obj[key] === 'string') candidates.push(obj[key] as string);
					}
					if (Array.isArray(obj['sources'])) {
						for (const s of obj['sources'] as Array<Record<string, string>>) {
							if (s?.file) candidates.push(s.file);
							if (s?.src) candidates.push(s.src);
						}
					}
				}
			} catch {
				/* not JSON */
			}

			if (/^[a-z\d+/]+=*$/i.test(value) && value.length > 32) {
				try {
					const decoded = Buffer.from(value, 'base64').toString('utf8');
					if (/<(?:iframe|video|source)\b|https?:\/\//i.test(decoded)) {
						candidates.push(decoded);
					}
				} catch {
					/* ignore */
				}
			}

			if (/^https?:\/\//i.test(value) || value.startsWith('//')) {
				return this.absUrl(value);
			}

			const $m = cheerio.load(value);
			const playerUrl =
				$m('iframe').first().attr('src') ||
				$m('iframe').first().attr('data-src') ||
				$m('video').first().attr('src') ||
				$m('source').first().attr('src') ||
				'';
			if (playerUrl) return this.absUrl(playerUrl);
		}

		return null;
	}

	private async resolveEmbedToDirect(embedUrl: string): Promise<string | null> {
		try {
			const saved = { ...this.headers };
			this.headers = {
				...this.headers,
				Referer: this.baseUrl + '/',
				Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
			};
			let html = '';
			try {
				html = await this.fetchHtml(embedUrl);
			} finally {
				this.headers = saved;
			}
			if (!html || html.length < 200) return null;

			const sourceM = html.match(/<source[^>]+src=["']([^"']+)["']/i);
			if (sourceM?.[1] && /^https?:\/\//i.test(sourceM[1])) return sourceM[1];

			const videoM = html.match(/<video[^>]+src=["']([^"']+)["']/i);
			if (videoM?.[1] && /^https?:\/\//i.test(videoM[1])) return videoM[1];

			const fileM =
				html.match(/["']file["']\s*:\s*["'](https?:\/\/[^"']+)["']/i) ||
				html.match(/["']src["']\s*:\s*["'](https?:\/\/[^"']+\.(?:mp4|m3u8)[^"']*)["']/i) ||
				html.match(/(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i) ||
				html.match(/(https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*)/i);
			if (fileM?.[1]) return fileM[1];

			const iframeM = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
			if (iframeM?.[1]) {
				const nested = this.absUrl(iframeM[1]);
				if (nested && !this.isFrameBlockedHost(nested) && nested !== embedUrl) {
					return nested;
				}
	
				if (nested && nested !== embedUrl && this.isFrameBlockedHost(nested)) {
					return this.resolveEmbedToDirect(nested);
				}
			}
		} catch {
			/* ignore */
		}
		return null;
	}

	private collectMirrorOptions($: cheerio.CheerioAPI): Array<{
		id: string;
		label: string;
	}> {
		const out: Array<{ id: string; label: string }> = [];
		const seen = new Set<string>();

		const selectors = [
			'.mirrorstream li a',
			'ul.mirrorstream li a',
			'#server ul li a',
			'.server ul li a',
			'ul.mirror li a',
			'.mirror li a',
			'[data-content][data-nume]',
			'[data-id][data-nume]',
			'li[data-content] a',
			'.call-ajax a'
		].join(', ');

		$(selectors).each((_, el) => {
			const $a = $(el);
			const content = (
				$a.attr('data-content') ||
				$a.attr('data-id') ||
				$a.closest('[data-content]').attr('data-content') ||
				$a.closest('[data-id]').attr('data-id') ||
				''
			).trim();
			if (!content || seen.has(content)) return;
			seen.add(content);

			const label =
				$a.text().replace(/\s+/g, ' ').trim() ||
				$a.attr('title') ||
				`Server ${out.length + 1}`;

			out.push({ id: content, label });
		});

		return out;
	}

	private extractNonce($: cheerio.CheerioAPI, html: string): string | undefined {
		const fromInput = $('input#nonce, input[name=nonce], #nonce').attr('value')?.trim();
		if (fromInput) return fromInput;

		const m1 = html.match(/nonce["'\s:=]+([a-f0-9]{8,})/i);
		if (m1) return m1[1];

		const m2 = html.match(/"nonce"\s*:\s*"([^"]+)"/);
		if (m2) return m2[1];

		return undefined;
	}

	private async resolveMirrorAjax(
		content: string,
		nonce: string | undefined,
		refererPath: string
	): Promise<string | null> {
		const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');

		const actions = [
			'aa1208d27f29ca340c92c66d1926f13f',
			'2a3505c93b0035d3f455df82bf976b84',
			'player_ajax'
		];

		for (const action of actions) {
			const body = new URLSearchParams({ action, id: content });
			if (nonce) body.set('nonce', nonce);
			body.set('content', content);

			const baseHeaders: Record<string, string> = {
				...this.headers,
				'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
				Accept: '*/*',
				Referer: this.absUrl(refererPath),
				Origin: this.baseUrl,
				'X-Requested-With': 'XMLHttpRequest'
			};

			const headers = applyCfSessionHeaders(ajaxUrl, baseHeaders);
			const session = getCfSession(ajaxUrl);
			if (session?.userAgent) headers['User-Agent'] = session.userAgent;

			try {
				const res = await fetch(ajaxUrl, {
					method: 'POST',
					headers,
					body,
					redirect: 'follow'
				});
				if (!res.ok) continue;
				const raw = await res.text();
				if (!raw || /just a moment|cf-browser-verification|challenge-platform/i.test(raw)) {
					continue;
				}
				const url = this.extractPlayerUrl(raw);
				if (url) return url;
			} catch {
				/* next action */
			}
		}

		return null;
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;
		const epPath = pagePath.includes('/episode/')
			? pagePath
			: `/episode/${pagePath.replace(/^\//, '')}`;

		const html = await this.fetchHtml(epPath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (
				/chatango|discord\.com|doubleclick|googlesyndication|facebook\.com\/plugins/i.test(
					abs
				)
			) {
				return;
			}
			seen.add(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type: forceType || this.detectStreamType(abs),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const iframeSrcs: string[] = [];
		$(
			'#pembed iframe, #lightsVideo iframe, .player-embed iframe, .responsive-embed iframe, #embed_holder iframe, .video-content iframe, iframe'
		).each((_, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|google/i.test(src)) return;
			iframeSrcs.push(src);
		});

		for (let i = 0; i < iframeSrcs.length; i++) {
			const src = iframeSrcs[i];
			const abs = this.absUrl(src);
			const label = `Embed ${i + 1}`;

			if (this.isFrameBlockedHost(abs)) {
				const direct = await this.resolveEmbedToDirect(abs);
				if (direct) {
					pushStream(label, direct);
				}
				continue;
			}

			pushStream(label, abs);
		}

		const nonce = this.extractNonce($, html);
		const mirrors = this.collectMirrorOptions($);
		if (mirrors.length) {
			const results = await Promise.all(
				mirrors.slice(0, 12).map(async (m) => {
					const src = await this.resolveMirrorAjax(m.id, nonce, epPath);
					return src ? { label: m.label, src } : null;
				})
			);
			for (const r of results) {
				if (!r) continue;
				const abs = this.absUrl(r.src);
				if (this.isFrameBlockedHost(abs)) {
					const direct = await this.resolveEmbedToDirect(abs);
					if (direct) pushStream(r.label, direct);
					continue;
				}
				pushStream(r.label, r.src);
			}
		}

		const dlSelectors = [
			'.download ul li a',
			'.download-eps a',
			'.download a',
			'.dlbox a',
			'.downloadbox a',
			'#download a',
			'.batchlink a',
			'.list-download a'
		].join(', ');

		$(dlSelectors).each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || href === '#' || /^javascript:/i.test(href)) return;

			const label = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
			const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
			const isHls = /\.m3u8(\?|$)/i.test(href);

			if (isDirect) pushStream(label, href, 'mp4');
			else if (isHls) pushStream(label, href, 'hls');
			else pushStream(label.startsWith('DL') ? label : `DL ${label}`, href, 'download');
		});

		streams.sort((a, b) => {
			const score = (t: string) =>
				t === 'hls' ? 0 : t === 'mp4' ? 1 : t === 'embed' ? 2 : 3;
			return score(a.type) - score(b.type);
		});

		return streams;
	}
}

export default OtakudesuSource;
