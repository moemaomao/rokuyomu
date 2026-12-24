/**
 * Anoboy (anoboy.be)
 *
 * Latest  : /  &  /page/{n}/   (section latest update — a.abch-episode)
 * Search  : /?s={q}
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}-subtitle-indonesia/
 * Streams : select.mirror option[value] = base64(<iframe src="…">)  → embed (blogger, dll)
 *           + section download (Gofile / Pixeldrain / Mp4upload / Mirror / GDrive)
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{slug}-episode-{n}-subtitle-indonesia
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

export class AnoboySource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'anoboy';
	name = 'Anoboy';
	baseUrl = 'https://anoboy.be';

	protected headers: Record<string, string> = {
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
		'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
	};

	protected async fetchHtml(path: string): Promise<string> {
		const html = await super.fetchHtml(path);
		const head = html.slice(0, 2000);
		if (
			/just a moment|cf-browser-verification|challenge-platform|attention required|stackprotect/i.test(
				head
			)
		) {
			throw new Error(
				`Anoboy CF/challenge on ${path}. Set CF_COOKIE_anoboy.be=cf_clearance=...; __cf_bm=... and CF_UA_anoboy.be=<matching UA>, or enable Byparr.`
			);
		}
		return html;
	}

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
		const ep = id.match(
			/^\/(.+?)-episode-\d+(?:\.\d+)?(?:-subtitle-indonesia)?$/i
		);
		if (ep?.[1]) return decodeURIComponent(ep[1]);
		return id.replace(/^\//, '');
	}

	private seriesIdFromHref(href: string): string {
		const path = this.cleanId(href);
		const anime = path.match(/\/anime\/([^/]+)/i);
		if (anime?.[1]) return `/anime/${decodeURIComponent(anime[1])}`;

		const ep = path.match(
			/^\/(.+?)-episode-\d+(?:\.\d+)?(?:-subtitle-indonesia)?$/i
		);
		if (ep?.[1]) return `/anime/${decodeURIComponent(ep[1])}`;

		return path;
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-litespeed-src') ||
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

	private isDownloadHost(url: string, text = ''): boolean {
		const u = `${url} ${text}`.toLowerCase();
		return /gofile\.io|mediafire|pixeldrain|mega\.nz|krakenfiles|racaty|hxfile|mirrored\.to|mp4upload|acefile|zippyshare|anonfiles|buzzheavier|solidfiles|dbree|upstream|workupload|send\.cm|desiupload|filelions|streamwish|voe\.sx|yourupload|ok\.ru|drive\.google|docs\.google|acefile\.co|pixeldrain\.com/i.test(
			u
		);
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (/\.m3u8(\?|$)/i.test(u) || /\/hls\b/i.test(u)) return 'hls';
		if (this.isDownloadHost(u)) return 'download';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private titleFromSlug(slug: string): string {
		return decodeURIComponent(slug || '')
			.replace(/-/g, ' ')
			.replace(/\b\w/g, (c) => c.toUpperCase())
			.trim();
	}

	private stripEpisodeSuffix(title: string): string {
		return title
			.replace(/\s*episode\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s*UP\s+\w+,.*/i, '')
			.replace(/\s*subtitle\s*indonesia.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private splitList(value?: string): string[] | undefined {
		if (!value) return undefined;
		const items = value
			.split(/[,;/|·•]/)
			.map((s) => s.trim())
			.filter((s) => s && s.length < 80);
		return items.length ? items : undefined;
	}

	private parseLatestCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('a.abch-episode, a.abch-card.abch-episode').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href) return;

			const seriesId = this.seriesIdFromHref(href);
			if (!seriesId.startsWith('/anime/') || seen.has(seriesId)) return;
			seen.add(seriesId);

			const rawTitle =
				($a.attr('title') || '').trim() ||
				$a.find('h3').first().text().replace(/\s+/g, ' ').trim() ||
				$a.text().replace(/\s+/g, ' ').trim();

			const title =
				this.stripEpisodeSuffix(rawTitle) ||
				this.titleFromSlug(seriesId.replace(/^\/anime\//, ''));

			const cover = this.absUrl(this.imgSrc($a.find('img').first()));
			const epNum = this.parseEpisodeNumber(rawTitle, this.cleanId(href));

			out.push({
				id: seriesId,
				title,
				cover,
				sourceId: this.id,
				type: 'Anime',
				latestEpisode: epNum || undefined
			});
		});

		return out;
	}

	private parseSeriesCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('a.abch-series, a.abch-card.abch-series, a.abch-card[href*="/anime/"]').each(
			(_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || /episode/i.test(href)) return;

				const id = this.seriesIdFromHref(href);
				if (!id.startsWith('/anime/') || seen.has(id)) return;
				seen.add(id);

				const title =
					($a.attr('title') || '').trim() ||
					$a.find('h3').first().text().replace(/\s+/g, ' ').trim() ||
					$a.text().replace(/\s+/g, ' ').trim() ||
					this.titleFromSlug(id.replace(/^\/anime\//, ''));

				const cover = this.absUrl(this.imgSrc($a.find('img').first()));

				out.push({
					id,
					title,
					cover,
					sourceId: this.id,
					type: 'Anime'
				});
			}
		);

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p === 1 ? '/' : `/page/${p}/`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		let list = this.parseLatestCards($);

		if (p === 1 && list.length < PER_PAGE_TARGET) {
			try {
				const html2 = await this.fetchHtml('/page/2/');
				const $2 = cheerio.load(html2);
				const more = this.parseLatestCards($2);
				const seen = new Set(list.map((x) => x.id));
				for (const item of more) {
					if (seen.has(item.id)) continue;
					seen.add(item.id);
					list.push(item);
					if (list.length >= PER_PAGE_TARGET) break;
				}
			} catch (e) {
				console.warn('[anoboy] pad page2 failed', e);
			}
		}

		return list.slice(0, PER_PAGE_TARGET);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const encoded = encodeURIComponent(q);
		const path =
			p <= 1 ? `/?s=${encoded}` : `/page/${p}/?s=${encoded}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		let list = this.parseSeriesCards($);
		if (!list.length) {
			const seen = new Set<string>();
			$('a[href*="/anime/"]').each((_, el) => {
				const href = ($(el).attr('href') || '').trim();
				if (!href || /episode/i.test(href)) return;
				const id = this.seriesIdFromHref(href);
				if (!id.startsWith('/anime/') || seen.has(id)) return;
				seen.add(id);
				const title =
					($(el).attr('title') || '').trim() ||
					$(el).text().replace(/\s+/g, ' ').trim() ||
					this.titleFromSlug(id.replace(/^\/anime\//, ''));
				const cover = this.absUrl(
					this.imgSrc($(el).find('img').first()) ||
						this.imgSrc($(el).closest('article, div').find('img').first())
				);
				list.push({ id, title, cover, sourceId: this.id, type: 'Anime' });
			});
		}

		return list.slice(0, PER_PAGE_TARGET);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		if (!slug) throw new Error('Invalid Anoboy id');

		const path = `/anime/${slug}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const $info = $('.abseries-information, .abep-information').first();

		const title =
			$info.find('header h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('meta[property="og:title"]').attr('content')?.replace(/\s*[-|].*$/, '').trim() ||
			this.titleFromSlug(slug);

		const altLine = $info.find('header + p, p').first().text().replace(/\s+/g, ' ').trim();
		let synonyms: string[] | undefined;
		let japaneseTitle: string | undefined;
		let englishTitle: string | undefined;
		if (altLine) {
			const parts = altLine.split(/[·•]/).map((s) => s.trim()).filter(Boolean);
			const alts = parts
				.flatMap((p) => p.split(/,/))
				.map((s) => s.replace(/<[^>]+>/g, '').trim())
				.filter((s) => s && s.toLowerCase() !== title.toLowerCase());
			const cleaned = altLine
				.replace(new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[·•]?\\s*`, 'i'), '')
				.split(/,/)
				.map((s) => s.trim())
				.filter((s) => s && s.toLowerCase() !== title.toLowerCase());
			const altList = (cleaned.length ? cleaned : alts).filter(Boolean);
			if (altList.length) {
				synonyms = altList;
				const jp = altList.find((s) => /[\u3040-\u30ff\u3400-\u9fff]/.test(s));
				if (jp) japaneseTitle = jp;
				englishTitle = altList.find((s) => s !== jp);
			}
		}

		const meta: Record<string, string> = {};
		$info.find('table tr').each((_, tr) => {
			const $tr = $(tr);
			const key = $tr.find('th').first().text().replace(/\s+/g, ' ').trim().toLowerCase();
			const val = $tr.find('td').first().text().replace(/\s+/g, ' ').trim();
			if (key && val) meta[key] = val;
		});

		const genres: string[] = [];
		const genreSeen = new Set<string>();
		$info.find('a[href*="/genres/"]').each((_, el) => {
			const t = $(el).text().replace(/\s+/g, ' ').trim();
			if (t && !genreSeen.has(t.toLowerCase())) {
				genreSeen.add(t.toLowerCase());
				genres.push(t);
			}
		});
		if (!genres.length && meta['genre']) {
			for (const g of meta['genre'].split(/,/)) {
				const t = g.trim();
				if (t && !genreSeen.has(t.toLowerCase())) {
					genreSeen.add(t.toLowerCase());
					genres.push(t);
				}
			}
		}

		const studios = this.splitList(
			meta['studio'] ||
				$info.find('a[href*="/studio/"]').first().text().replace(/\s+/g, ' ').trim()
		);
		const producers = this.splitList(meta['producer'] || meta['producers'] || meta['production']);
		const status = meta['status'] || undefined;
		const duration = meta['durasi'] || meta['duration'] || meta['runtime'] || undefined;
		const score = meta['score'] || meta['rating'] || undefined;
		const released = meta['released'] || meta['rilis'] || meta['release'] || undefined;
		const season = meta['season'] || undefined;
		const type = meta['type'] || meta['tipe'] || 'Anime';
		const sourceMaterial = meta['source'] || undefined;
		const totalEpisodesMeta =
			meta['total episode'] || meta['total episodes'] || meta['episodes'] || undefined;

		const yearMatch = `${released || ''} ${season || ''} ${title}`.match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

		const cover =
			this.absUrl(
				$('meta[property="og:image"]').attr('content') ||
					$('meta[name="twitter:image"]').attr('content') ||
					this.imgSrc($('.abseries-page img, .abch-art img, article img').first())
			) || '';

		const description =
			$('meta[property="og:description"]').attr('content')?.replace(/\s+/g, ' ').trim() ||
			$('meta[name="description"]').attr('content')?.replace(/\s+/g, ' ').trim() ||
			$info.find('p').eq(1).text().replace(/\s+/g, ' ').trim() ||
			'';

		const episodes: AnimeEpisode[] = [];
		const epSeen = new Set<string>();
		const numberSeen = new Set<number>();

		$('a.abch-episode, a.abch-card.abch-episode, a[href*="-episode-"]').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || !/episode/i.test(href)) return;

			const id = this.cleanId(href);
			const seriesFromEp = this.seriesIdFromHref(href);
			if (seriesFromEp !== `/anime/${slug}` && !id.includes(slug)) return;
			if (epSeen.has(id)) return;

			const epTitle =
				($a.attr('title') || '').trim() ||
				$a.find('h3').first().text().replace(/\s+/g, ' ').trim() ||
				$a.text().replace(/\s+/g, ' ').trim();

			const number = this.parseEpisodeNumber(epTitle, id);
			if (!number || numberSeen.has(number)) {
				if (!number) return;
			}
			if (numberSeen.has(number)) return;

			epSeen.add(id);
			numberSeen.add(number);

			const date =
				$a.find('.abch-time').first().text().replace(/\s+/g, ' ').trim() || undefined;

			const thumb = this.absUrl(this.imgSrc($a.find('img').first())) || undefined;

			episodes.push({
				id,
				title: epTitle.includes(String(number)) ? this.cleanEpTitle(epTitle, number) : `Episode ${number}`,
				number,
				date,
				thumbnail: thumb
			});
		});

		episodes.sort((a, b) => a.number - b.number);

		const latestEpisode = episodes.length
			? episodes[episodes.length - 1].number
			: undefined;
		const totalEpisodes =
			totalEpisodesMeta ||
			(episodes.length ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

		return {
			id: `/anime/${slug}`,
			title,
			cover,
			sourceId: this.id,
			type,
			status,
			description,
			genres,
			studios,
			producers,
			japaneseTitle,
			englishTitle,
			synonyms,
			sourceMaterial,
			duration,
			totalEpisodes,
			season,
			released,
			year,
			score,
			episodes,
			latestEpisode
		};
	}

	private cleanEpTitle(raw: string, number: number): string {
		const t = raw
			.replace(/\s*UP\s+\w+,.*/i, '')
			.replace(/\s*subtitle\s*indonesia/i, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!t || t.length > 100) return `Episode ${number}`;
		return t;
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;

		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const defaultHeaders = (): Record<string, string> => ({
			Referer: this.baseUrl + '/',
			Origin: this.baseUrl,
			'User-Agent': this.headers['User-Agent']
		});

		const push = (
			label: string,
			url: string,
			forceType?: AnimeStreamType,
			extraHeaders?: Record<string, string>
		) => {
			let u = (url || '').trim();
			if (!u) return;
			if (u.startsWith('//')) u = 'https:' + u;
			if (!/^https?:\/\//i.test(u)) u = this.absUrl(u);
			if (!u || seen.has(u)) return;
			if (/chatango|discord|facebook|twitter|googlesyndication|doubleclick|analytics|histats|push-sdk/i.test(u)) {
				return;
			}
			seen.add(u);

			const type = forceType || this.detectStreamType(u);
			streams.push({
				label:
					label ||
					(type === 'embed'
						? 'Server'
						: type === 'download'
							? 'Download'
							: type === 'hls'
								? 'HLS'
								: 'Stream'),
				url: u,
				type,
				headers: {
					...defaultHeaders(),
					...(extraHeaders || {})
				}
			});
		};

		const extractIframeSrc = (raw: string): string | null => {
			const t = (raw || '').trim();
			if (!t) return null;
			if (/^https?:\/\//i.test(t)) return t;
			// base64 iframe html
			try {
				const decoded = Buffer.from(t, 'base64').toString('utf8');
				const m =
					decoded.match(/src=["']([^"']+)["']/i) ||
					decoded.match(/src=([^\s>]+)/i);
				if (m?.[1]) return m[1].replace(/&amp;/g, '&');
			} catch {
				/* ignore */
			}

			const m2 = t.match(/src=["']([^"']+)["']/i);
			if (m2?.[1]) return m2[1].replace(/&amp;/g, '&');
			return null;
		};

		$('select.mirror option[value], select[name="mirror"] option[value]').each((_, el) => {
			const $opt = $(el);
			const val = ($opt.attr('value') || '').trim();
			if (!val) return;
			const label = $opt.text().replace(/\s+/g, ' ').trim() || 'Server';
			const src = extractIframeSrc(val);
			if (src) push(label, src, 'embed');
		});

		$('#pembed iframe, .player-embed iframe, iframe').each((_, el) => {
			const $ifr = $(el);
			const src = (
				$ifr.attr('data-litespeed-src') ||
				$ifr.attr('data-src') ||
				$ifr.attr('data-lazy-src') ||
				$ifr.attr('src') ||
				''
			).trim();
			if (!src || src === 'about:blank' || src.startsWith('javascript:')) return;
			push('Player Embed', src, 'embed');
		});

		const raw = $.html() || html;
		const m3u8 = raw.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*/gi) || [];
		for (const m of m3u8) {
			const clean = m.replace(/\\u002F/g, '/').replace(/\\+/g, '');
			if (this.isDownloadHost(clean)) continue;
			push('Direct HLS', clean, 'hls');
		}
		const mp4 = raw.match(/https?:\/\/[^\s"'<>\\]+?\.(mp4|mkv|webm)(\?[^\s"'<>\\]*)?/gi) || [];
		for (const m of mp4) {
			const clean = m.replace(/\\u002F/g, '/');
			if (/preview|thumb|sprite|sample/i.test(clean)) continue;
			if (this.isDownloadHost(clean)) {
				push('Mirror', clean, 'download');
				continue;
			}
			push('Direct MP4', clean, 'mp4');
		}

		const downloadRoot = $(
			'.abep-download, .abep-download-row, .download, .dl-box, .list-download, #download, .box-download'
		);

		downloadRoot.find('a[href]').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || href === '#' || /^javascript:/i.test(href)) return;

			const hostText = $a.text().replace(/\s+/g, ' ').trim();
			const quality =
				$a
					.closest('.abep-download-row, tr, li, div')
					.find('strong, b, .quality, th')
					.first()
					.text()
					.replace(/\s+/g, ' ')
					.trim() || '';

			const isHls = /\.m3u8(\?|$)/i.test(href) && !this.isDownloadHost(href, hostText);
			const isDirect =
				/\.(mp4|mkv|webm)(\?|$)/i.test(href) && !this.isDownloadHost(href, hostText);
			const isHoster = this.isDownloadHost(href, hostText);

			const labelBase = [quality, hostText || 'Download'].filter(Boolean).join(' · ');

			if (isHls) {
				push(labelBase || 'HLS Download', href, 'hls');
			} else if (isDirect) {
				push(labelBase || 'Direct Download', href, 'mp4');
			} else if (isHoster) {
				push(labelBase || hostText || 'Download', href, 'download');
			}
		});

		streams.sort((a, b) => {
			const order = (t: AnimeStreamType) =>
				t === 'embed' ? 0 : t === 'hls' ? 1 : t === 'mp4' ? 2 : 3;
			return order(a.type) - order(b.type);
		});

		if (!streams.length) {
			throw new Error(
				`No streams found for ${path} (empty player, CF blocked, or page structure changed)`
			);
		}

		return streams;
	}
}