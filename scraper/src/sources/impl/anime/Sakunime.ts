/**
 * Sakunime (sakunime.com)
 *
 * Homepage / Latest : /  (section acard / latest update)
 * Search            : /?s={q}  atau  /anime/?q={q}
 * Detail            : /anime/{id}          contoh: /anime/hid~one-piece-21
 * Episode list      : di halaman detail   (.tp-eplist a[href*="/watch/"])
 * Stream            : /watch/{id}~{ep}~{ep}
 *                     Player = iframe / HLS proxy internal (/sanka-en/hls?...)
 *
 * ID format:
 *   anime   : /anime/{slug}          (slug = hid~one-piece-21 | sm~... | si~...)
 *   episode : /watch/{slug}~{n}~{n}
 *
 * Catatan:
 * - Situs heavily client-rendered + ad-gate. Cheerio sering hanya dapat SSR shell.
 * - fetchWithCf dipakai agar cookie CF / challenge ter-handle.
 * - Stream utama dikembalikan sebagai embed (halaman watch) agar iframe sama
 *   dengan yang dipakai web aslinya. Jika iframe player ditemukan, dipakai.
 * - Download link (jika ada) diambil mirip Samehadaku.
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

export class SakunimeSource extends BaseAnimeSource implements IAnimeSource {
	id = 'sakunime';
	name = 'Sakunime';
	baseUrl = 'https://sakunime.com';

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
        
		return id
			.replace(/^\/watch\//i, '')
			.replace(/~\d+(?:\.\d+)?~\d+(?:\.\d+)?$/i, '')
			.replace(/^\//, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			$el.attr('data-original') ||
			''
		).trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/~(\d+(?:\.\d+)?)~(\d+(?:\.\d+)?)/);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep|eps)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('sanka-en/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^japanese$|^judul\s*jepang$|^native$/, 'japanese'],
			[/^english$|^judul\s*inggris$/, 'english'],
			[/^synonyms?$|^nama\s*lain$|^alt(\s*title)?$/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type$|^tipe$/, 'type'],
			[/^source$/, 'source'],
			[/^duration$|^durasi$/, 'duration'],
			[/^total\s*episodes?$|^episodes?$|^episode$/, 'total episodes'],
			[/^season$/, 'season'],
			[/^studios?$|^studio$/, 'studio'],
			[/^producers?$|^produser$/, 'producers'],
			[/^released?$|^tayang$|^aired$|^rilis$/, 'released'],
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
			if (!key) return;
			const v = value.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 220) return;
			if (meta[key] && meta[key].length <= v.length && meta[key].length < 40) return;
			meta[key] = v;
		};

		$('aside, [class*="info"], .info-panel, .meta-panel').find('div, li, span, p').each((_, el) => {
			const $el = $(el);
			const t = $el.text().replace(/\s+/g, ' ').trim();
			if (!t || t.length > 120) return;

			const colon = t.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s]{1,20}?)\s*[:：]\s*(.+)$/);
			if (colon) {
				setMeta(colon[1], colon[2]);
				return;
			}

			const spaced = t.match(/^(SKOR|STATUS|TIPE|EPISODE|DURASI|TAYANG|STUDIO|PRODUCER|PRODUSER)\s+(.+)$/i);
			if (spaced) {
				setMeta(spaced[1], spaced[2]);
			}
		});

		$('.spe span, .infox span, .data-info span, [class*="meta"] span').each((_, el) => {
			const $el = $(el);
			const $b = $el.find('b, strong').first();
			if ($b.length) {
				const label = $b.text().replace(/:/g, '').trim();
				const value = $el.clone().children('b, strong').remove().end().text().replace(/^[:\s]+/, '').trim();
				if (label && value) setMeta(label, value);
				return;
			}
			const t = $el.text().replace(/\s+/g, ' ').trim();
			const m = t.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
			if (m) setMeta(m[1], m[2]);
		});

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg, [class*="skor"]').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (st.length > 30) delete meta['status'];
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music)\b/i);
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
			'a[href*="/anime/genre/"]',
			'a[href*="/genre/"]',
			'.genre a',
			'.genres a',
			'[class*="genre"] a',
			'.genxed a'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const $a = $(el);
				const g = $a.text().replace(/\s+/g, ' ').trim();
				if (!g || g.length > 28) return;
				if (/^(more|genre|genres|\d+|lihat|all)$/i.test(g)) return;
				const key = g.toLowerCase();
				if (seen.has(key)) return;
				seen.add(key);
				genres.push(g);
			});
			if (genres.length) break;
		}

		return genres;
	}

	private parseAnimeCards($: cheerio.CheerioAPI, limit = 24): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();
		const candidates = $('a.acard, .acard a[href*="/anime/"], a[href*="/anime/"][class*="card"], .grid-slot a[href*="/anime/"], a[href*="/anime/"]').toArray();

		for (const el of candidates) {
			if (out.length >= limit) break;
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href || !/\/anime\/[^/]+/i.test(href)) continue;
			if (/\/anime\/?(ongoing|completed|genre|jadwal)?\/?$/i.test(href.replace(/\/+$/, ''))) continue;

			const id = this.cleanId(href);
			if (!id.startsWith('/anime/') || seen.has(id)) continue;
			seen.add(id);

			const rawText = $a.text().replace(/\s+/g, ' ').trim();
			let title =
				$a.find('[class*="title"], h2, h3, .name').first().text().trim() ||
				$a.attr('title') ||
				rawText
					.replace(/^ANIME\s*/i, '')
					.replace(/\d+[,\d]*\s*(rb|jt)?\s*/gi, '')
					.replace(/Eps?\s*\??\/?\??\s*/gi, '')
					.replace(/\b(Ongoing|Completed|Server\s*\d+|Sub\s*Indo|Sub\s*Eng)\b/gi, '')
					.replace(/\s+/g, ' ')
					.trim();

			if (!title || title.length < 2) continue;

			const cover = this.absUrl(
				this.imgSrc(
					$a.find('img').first().length ? $a.find('img').first() : $a.closest('.acard, [class*="card"]').find('img').first()
				)
			);

			const statusMatch = rawText.match(/\b(Ongoing|Completed)\b/i);
			const epMatch = rawText.match(/Eps?\s*(\d+(?:\/\d+|\?\?)?)/i) || rawText.match(/(\d+)\/(?:\d+|\?\?)/);
			const latestEpisode = epMatch ? this.parseEpisodeNumber(epMatch[1]) : undefined;

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				status: statusMatch ? statusMatch[1] : undefined,
				latestEpisode: latestEpisode || undefined
			});
		}

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/anime/?page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const items = this.parseAnimeCards($, 24);

		if (items.length < 12 && p === 1) {
			$('[class*="latest"], [class*="update"], [class*="release"], [class*="terbaru"]').each((_, sec) => {
				const more = this.parseAnimeCards(cheerio.load($.html(sec)), 24 - items.length);
				for (const m of more) {
					if (!items.find((x) => x.id === m.id)) items.push(m);
				}
			});
		}

		return items.slice(0, 24);
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const paths = [
			page <= 1 ? `/?s=${encodeURIComponent(q)}` : `/?s=${encodeURIComponent(q)}&page=${page}`,
			page <= 1 ? `/anime/?q=${encodeURIComponent(q)}` : `/anime/?q=${encodeURIComponent(q)}&page=${page}`,
			`/anime/?search=${encodeURIComponent(q)}&page=${page}`
		];

		for (const path of paths) {
			try {
				const html = await this.fetchHtml(path);
				const $ = cheerio.load(html);
				const items = this.parseAnimeCards($, 24);
				if (items.length) return items;
			} catch {
			}
		}

		return [];
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		const path = `/anime/${slug}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			$('h1').first().text().replace(/\s*Sub Indo\s*$/i, '').trim() ||
			$('meta[property="og:title"]').attr('content')?.replace(/\s*[—|].*$/, '').trim() ||
			slug;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('meta[name="twitter:image"]').attr('content') ||
				this.imgSrc($('.poster img, [class*="cover"] img, [class*="thumb"] img, img').first())
		);

		const description =
			$('[class*="sinopsis"], [class*="synopsis"], [class*="desc"], .entry-content, meta[name="description"]')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		const meta = this.extractMeta($);
		const genres = this.extractGenres($);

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
		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		$('.tp-eplist a[href*="/watch/"], a[href*="/watch/"]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href) return;
			const id = this.cleanId(href);
			if (!id.includes('/watch/') || seenEp.has(id)) return;
			seenEp.add(id);

			const num = this.parseEpisodeNumber($a.text() || '', id);
			if (!num) return;

			episodes.push({
				id,
				title: $a.text().replace(/\s+/g, ' ').trim() || `Episode ${num}`,
				number: num
			});
		});

		episodes.sort((a, b) => a.number - b.number);

		return {
			id: this.cleanId(path),
			title,
			cover,
			sourceId: this.id,
			description,
			genres,
			studios,
			japaneseTitle,
			englishTitle,
			synonyms,
			sourceMaterial,
			duration,
			totalEpisodes: totalEpisodes || (episodes.length ? String(episodes.length) : undefined),
			season,
			producers,
			released,
			score,
			status,
			type,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.startsWith('/watch/') ? path : `/watch/${path.replace(/^\//, '')}`;
		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|facebook|ads\./i.test(abs)) return;
			seen.add(abs);

			const type: AnimeStreamType = forceType || this.detectStreamType(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type,
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		$('iframe').each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|google/i.test(src)) return;
			pushStream(`Player ${i + 1}`, src, 'embed');
		});

		$('video source, video, [data-src*="m3u8"], [data-src*=".mp4"]').each((_, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (src) pushStream('Direct', src);
		});

		const hlsMatches = html.match(/https?:\/\/[^"'\\\s]+(?:m3u8|sanka-en\/hls)[^"'\\\s]*/gi) || [];
		for (const u of hlsMatches) {
			pushStream('HLS', u, 'hls');
		}

		$('[data-url], [data-embed], [data-src][class*="server"], .server button, .server a').each((_, el) => {
			const $el = $(el);
			const url =
				$el.attr('data-url') ||
				$el.attr('data-embed') ||
				$el.attr('data-src') ||
				$el.attr('href') ||
				'';
			if (!url || url === '#' || /^javascript:/i.test(url)) return;
			const label = $el.text().replace(/\s+/g, ' ').trim() || 'Server';
			pushStream(label, url);
		});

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
			'[class*="download"]'
		].join(', ');

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
				const isHls = /\.m3u8(\?|$)/i.test(href);
				if (!isDirectVideo && !isHls) return;
				const label = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
				pushStream(label, href, isDirectVideo ? 'mp4' : 'hls');
			});

		if (!streams.length) {
			pushStream('Sakunime Player', this.absUrl(pagePath), 'embed');
		} else {
			pushStream('Sakunime Page', this.absUrl(pagePath), 'embed');
		}

		return streams;
	}
}
