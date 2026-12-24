/**
 * KissAnime (kissanime.org.ro)
 *
 * Latest  : /AnimeList/LatestUpdate?page={n}
 *           also /home carousel (.scrollable .items) as supplement
 * Search  : /Search/Anime?keyword={q}  (filter?keyword= redirects here)
 * Detail  : /Anime/{slug}
 * Episode : /Anime/{slug}/Episode-{nnn}?id={id}
 * Streams : var kissServers = { "server-id": { t: "i", v: "<iframe src=...>" } }
 *           + current iframe in page
 *
 * ID format:
 *   anime   : /Anime/{slug}
 *   episode : /Anime/{slug}/Episode-{nnn}?id={id}  (pathname + query kept for id)
 *
 * Uses BaseAnimeSource.fetchHtml → fetchWithCf (CF challenge aware).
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

export class KissAnimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'kissanime';
	name = 'KissAnime';
	baseUrl = 'https://kissanime.org.ro';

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
				const u = new URL(id);
				id = u.pathname + (u.search || '');
			} catch {
				/* ignore */
			}
		}
		if (!id.startsWith('/')) id = `/${id}`;
		const q = id.indexOf('?');
		if (q >= 0) {
			const path = id.slice(0, q).replace(/\/+$/, '') || '/';
			return path + id.slice(q);
		}
		return id.replace(/\/+$/, '') || '/';
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/Anime\/([^/?#]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/\/Episode-.*$/i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('srctemp') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/Episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d{1,4}(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (this.isDownloadHost(u)) return 'download';
		return 'embed';
	}

	private isDownloadHost(url: string, text = ''): boolean {
		const u = `${url} ${text}`.toLowerCase();
		return /gofile|filedon|pixeldrain|mediafire|mega\.nz|mp4upload|rapidvideo|streamtape|dood/i.test(
			u
		);
	}

	private parseListingRow($: cheerio.CheerioAPI, tr: any): Anime | null {
		const $tr = $(tr);
		const $a = $tr.find('a[href*="/Anime/"]').first();
		const href = $a.attr('href') || '';
		if (!href || /\/Episode-/i.test(href)) return null;

		const id = this.cleanId(href);
		if (!/^\/Anime\//i.test(id)) return null;

		const title = $a.text().replace(/\s+/g, ' ').trim();
		if (!title) return null;

		const rowText = $tr.text().replace(/\s+/g, ' ').trim();
		const epMatch = rowText.match(/Episode\s*(\d+(?:\.\d+)?)/i);
		const latestEpisode = epMatch ? parseFloat(epMatch[1]) : undefined;
		const status = /\bCompleted\b/i.test(rowText)
			? 'Completed'
			: /\bOngoing\b/i.test(rowText)
				? 'Ongoing'
				: undefined;

		const cover = this.absUrl(this.imgSrc($tr.find('img').first()));

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			latestEpisode,
			status
		};
	}

	private parseHomeCard($: cheerio.CheerioAPI, a: any): Anime | null {
		const $a = $(a);
		const href = $a.attr('href') || '';
		if (!href || !/\/Anime\//i.test(href)) return null;

		const id = this.cleanId(href);
		if (/\/Episode-/i.test(id)) return null;

		const titleAttr = ($a.attr('title') || '').trim();
		const htmlText = $a
			.clone()
			.children('img, span')
			.remove()
			.end()
			.text()
			.replace(/\s+/g, ' ')
			.trim();
		const spanEp = $a.find('span.textDark, span').first().text().trim();
		const title =
			htmlText.replace(/\s*Episode\s*\d+.*$/i, '').trim() ||
			titleAttr.replace(/\s*Episode\s*\d+.*$/i, '').trim();
		if (!title) return null;

		const cover = this.absUrl(this.imgSrc($a.find('img').first()));
		const latestEpisode = this.parseEpisodeNumber(spanEp || titleAttr, id);

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			latestEpisode: latestEpisode || undefined
		};
	}

	private async fetchCoverForAnime(animeId: string): Promise<string> {
		try {
			const slug = this.slugFromAnimeId(animeId);
			const html = await this.fetchHtml(`/Anime/${slug}`);
			const $ = cheerio.load(html);
			const cover =
				$('meta[property="og:image"]').attr('content') ||
				$('meta[name="twitter:image"]').attr('content') ||
				this.imgSrc($('#rightside img, .rightBox img, img[src*="upload"]').first());
			return cover ? this.absUrl(cover) : '';
		} catch {
			return '';
		}
	}

	private async enrichCovers(items: Anime[], concurrency = 6): Promise<void> {
		const missing = items.filter((i) => !i.cover);
		if (!missing.length) return;

		for (let i = 0; i < missing.length; i += concurrency) {
			const batch = missing.slice(i, i + concurrency);
			await Promise.all(
				batch.map(async (item) => {
					const cover = await this.fetchCoverForAnime(item.id);
					if (cover) item.cover = cover;
				})
			);
		}
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const out: Anime[] = [];
		const seen = new Set<string>();
		const coverMap = new Map<string, string>();
		const epMap = new Map<string, number>();

		const push = (item: Anime | null) => {
			if (!item?.id || seen.has(item.id)) return;
			if (!item.cover && coverMap.has(item.id)) {
				item.cover = coverMap.get(item.id)!;
			}
			if (item.latestEpisode == null && epMap.has(item.id)) {
				item.latestEpisode = epMap.get(item.id);
			}
			seen.add(item.id);
			out.push(item);
		};

		try {
			const homeHtml = await this.fetchHtml('/home');
			const $h = cheerio.load(homeHtml);
			$h('.scrollable .items a[href*="/Anime/"], .scrollable a[href*="/Anime/"]').each(
				(_, a) => {
					const card = this.parseHomeCard($h, a);
					if (!card) return;
					if (card.cover) coverMap.set(card.id, card.cover);
					if (card.latestEpisode != null) epMap.set(card.id, Number(card.latestEpisode));
					if (p === 1) push(card);
				}
			);
		} catch {
			/* continue with listing */
		}

		const path =
			p <= 1 ? '/AnimeList/LatestUpdate' : `/AnimeList/LatestUpdate?page=${p}`;
		try {
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);

			$('table.listing tr').each((_, tr) => {
				const row = this.parseListingRow($, tr);
				if (!row) return;
				if (seen.has(row.id)) {
					const existing = out.find((x) => x.id === row.id);
					if (existing) {
						if (!existing.status && row.status) existing.status = row.status;
						if (existing.latestEpisode == null && row.latestEpisode != null) {
							existing.latestEpisode = row.latestEpisode;
						}
						if (!existing.cover && coverMap.has(row.id)) {
							existing.cover = coverMap.get(row.id)!;
						}
					}
					return;
				}
				push(row);
			});
		} catch {
			/* keep home results */
		}

		const result = out.slice(0, 40);
		await this.enrichCovers(result);
		return result;
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const path =
			page <= 1
				? `/Search/Anime?keyword=${encodeURIComponent(q)}`
				: `/Search/Anime?keyword=${encodeURIComponent(q)}&page=${page}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('table.listing tr').each((_, tr) => {
			const item = this.parseListingRow($, tr);
			if (!item || seen.has(item.id)) return;
			seen.add(item.id);
			out.push(item);
		});

		if (!out.length) {
			const seriesA = $('a.bigChar[href*="/Anime/"], h1 a[href*="/Anime/"]').first();
			const href =
				seriesA.attr('href') ||
				$('a[href*="/Anime/"]').filter((_, el) => !/Episode/i.test($(el).attr('href') || '')).first().attr('href');
			if (href && /\/Anime\//i.test(href) && !/Episode/i.test(href)) {
				const id = this.cleanId(href);
				const title =
					seriesA.text().trim() ||
					$('a.bigChar').first().text().trim() ||
					$('h1, .barTitle').first().text().replace(/\s*information\s*$/i, '').trim();
				const cover = this.absUrl(
					this.imgSrc($('.rightBox img, #rightside img, img[src*="upload"]').first())
				);
				if (title) {
					out.push({
						id,
						title: title.replace(/\s*\(Sub\)\s*$/i, '').trim(),
						cover,
						sourceId: this.id
					});
				}
			}
		}

		await this.enrichCovers(out);
		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		const path = `/Anime/${slug}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const titleRaw =
			$('a.bigChar').first().text().trim() ||
			$('.barTitle').first().text().replace(/\s*information\s*$/i, '').trim() ||
			slug;
		const title = titleRaw.replace(/\s*\((Sub|Dub)\)\s*$/i, '').trim();

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('#rightside img, .rightBox img, img[src*="upload"]').first())
		);

		const description =
			$('.barContent p')
				.filter((_, el) => {
					const prev = $(el).prevAll('p').find('.info').last().text();
					return /summary/i.test(prev) || /summary/i.test($(el).prev().text());
				})
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('.barContent')
				.find('p')
				.last()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content')?.replace(/\s+/g, ' ').trim() ||
			'';

		const meta: Record<string, string> = {};
		$('.barContent p, .barContent div').each((_, el) => {
			const $p = $(el);
			const label = $p.find('span.info').first().text().replace(/:/g, '').trim().toLowerCase();
			if (!label) return;
			const value = $p
				.clone()
				.children('span.info')
				.remove()
				.end()
				.text()
				.replace(/\s+/g, ' ')
				.replace(/^[:\s]+/, '')
				.trim();
			if (!value) return;
			if (/other\s*name|synonym|aka/i.test(label)) meta['synonyms'] = value;
			else if (/genre/i.test(label)) meta['genres'] = value;
			else if (/date\s*aired|aired|released/i.test(label)) meta['released'] = value;
			else if (/status/i.test(label)) meta['status'] = value;
			else if (/view/i.test(label)) meta['views'] = value;
		});

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('a[href*="/Genre/"]').each((_, el) => {
			const g = $(el).text().replace(/\s+/g, ' ').trim();
			if (!g || g.length > 40) return;
			const key = g.toLowerCase();
			if (seenG.has(key)) return;
			seenG.add(key);
			genres.push(g);
		});
		if (!genres.length && meta['genres']) {
			for (const g of meta['genres'].split(/[,;]/)) {
				const t = g.trim();
				if (t && t.length < 40) genres.push(t);
			}
		}

		let status = meta['status'] || undefined;
		if (status) {
			const m = status.match(/\b(ongoing|completed|complete|finished|upcoming)\b/i);
			if (m) status = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (status.length > 40) status = undefined;
		}

		const released = meta['released'] || undefined;
		const yearMatch = (released || '').match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

		const synonyms = meta['synonyms']
			? meta['synonyms']
					.split(/[;|]/)
					.map((s) => s.trim())
					.filter((s) => s && s.length < 120)
			: undefined;

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		$('table.listing tr, .episodeList a[href*="Episode"], a[href*="/Episode-"]').each((_, el) => {
			const $el = $(el);
			const $a = $el.is('a') ? $el : $el.find('a[href*="Episode"]').first();
			const href = $a.attr('href') || '';
			if (!href || !/Episode/i.test(href)) return;

			const id = this.cleanId(href);
			if (seenEp.has(id)) return;
			seenEp.add(id);

			const epTitle = $a.text().replace(/\s+/g, ' ').trim() || id;
			const number = this.parseEpisodeNumber(epTitle, id);
			const date =
				$el.find('td').last().text().replace(/\s+/g, ' ').trim() ||
				$el.find('.date').text().trim() ||
				undefined;

			episodes.push({
				id,
				title: epTitle,
				number: number || episodes.length + 1,
				date: date && date !== epTitle ? date : undefined
			});
		});

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;
		const totalEpisodes =
			episodes.length > 0 ? String(Math.max(...episodes.map((e) => e.number))) : undefined;

		return {
			id: `/Anime/${slug}`,
			title,
			cover,
			sourceId: this.id,
			type: 'Anime',
			status,
			latestEpisode,
			year,
			description,
			genres,
			synonyms,
			released,
			totalEpisodes,
			episodes
		};
	}

	private extractKissServers(html: string): Array<{ label: string; url: string }> {
		const out: Array<{ label: string; url: string }> = [];
		const m = html.match(/var\s+kissServers\s*=\s*(\{[\s\S]*?\});/);
		if (!m?.[1]) return out;

		try {
			const obj = Function(`"use strict"; return (${m[1]});`)() as Record<
				string,
				{ t?: string; v?: string }
			>;
			for (const [key, val] of Object.entries(obj || {})) {
				const raw = val?.v || '';
				if (!raw) continue;
				const src =
					raw.match(/src=["']([^"']+)["']/i)?.[1] ||
					(raw.startsWith('http') ? raw : '');
				if (!src) continue;
				const label = key
					.replace(/-/g, ' ')
					.replace(/\bsub\b/i, '(Sub)')
					.replace(/\bdub\b/i, '(Dub)')
					.replace(/\b\w/g, (c) => c.toUpperCase());
				out.push({ label, url: this.absUrl(src) });
			}
		} catch {
			const re = /["']([^"']+)["']\s*:\s*\{[^}]*?v\s*:\s*["']([^"']*iframe[^"']*)["']/gi;
			let mm: RegExpExecArray | null;
			while ((mm = re.exec(m[1]))) {
				const key = mm[1];
				const raw = mm[2].replace(/\\"/g, '"').replace(/\\'/g, "'");
				const src = raw.match(/src=["']([^"']+)["']/i)?.[1];
				if (!src) continue;
				out.push({
					label: key.replace(/-/g, ' '),
					url: this.absUrl(src)
				});
			}
		}

		return out;
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		let path = this.cleanId(episodeId);
		if (!path.startsWith('/')) path = `/${path}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, type?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord|doubleclick|googlesyndication|facebook|ads\./i.test(abs)) return;
			seen.add(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type: type || this.detectStreamType(abs),
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		const fromMap = this.extractKissServers(html);
		for (const s of fromMap) {
			pushStream(s.label, s.url, 'embed');
		}

		$('#divContentVideo iframe, #player iframe, .player iframe, iframe').each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			pushStream(fromMap.length ? `Current ${i + 1}` : `Server ${i + 1}`, src, 'embed');
		});

		$('a[href*="download"], a[href$=".mp4"], a[href$=".mkv"]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (!href || href === '#') return;
			const label = $(el).text().replace(/\s+/g, ' ').trim() || 'Download';
			pushStream(label, href, this.isDownloadHost(href, label) ? 'download' : undefined);
		});

		return streams;
	}
}
