/**
 * AnimePahe (animepahe.ch)
 *
 * Latest  : /  (Latest Release section)  &  /page/{n}/
 *           also /series/?status=&type=&order=update for fuller list
 * Search  : /?s={q}&post_type=anime   (or /page/{n}/?s=...)
 * Detail  : /series/{slug}/
 * Episode : /{slug}-episode-{n}-english-subbed/   (pathname only)
 * Streams : iframe in #pembed / .player-embed (same as site)
 *           + optional download section if present
 *
 * ID format:
 *   anime   : /series/{slug}
 *   episode : /{slug}-episode-{n}-english-subbed   (pathname)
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

export class AnimePaheSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'animepahe';
	name = 'AnimePahe';
	baseUrl = 'https://animepahe.ch';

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
		const m = id.match(/\/series\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		// fallback: strip episode suffix
		return id
			.replace(/^\//, '')
			.replace(/-episode-\d+(?:\.\d+)?(?:-english-subbed|-english-dubbed|-subbed|-dubbed)?$/i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-original') ||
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
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (this.isDownloadHost(u)) return 'download';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private isDownloadHost(url: string, text = ''): boolean {
		const u = `${url} ${text}`.toLowerCase();
		return /gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|zippyshare|racaty|hxfile|upstream|streamlare|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzhehaver|ouo\.io|ouo\.press|linkvertise|upbolt|kwik/i.test(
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
			[/^japanese$/, 'japanese'],
			[/^english$/, 'english'],
			[/^synonyms?$/, 'synonyms'],
			[/^alt(ernate)?\s*titles?$/, 'synonyms'],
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
			[/^rating$/, 'score'],
			[/^casts?$/, 'casts']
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
			if (!v || v.length > 300) return;
			if (meta[key] && meta[key].length <= v.length && meta[key].length < 40) return;
			meta[key] = v;
		};

		$('.spe span, .infoanime .spe span, .infox .spe span, .anime-info .spe span, .info-content span, .tsinfo .imptdt').each(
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

				const colon = t.match(/^([A-Za-z][A-Za-z\s]{1,24}?)\s*:\s*(.+)$/);
				if (colon) {
					setMeta(colon[1], colon[2]);
					return;
				}

				const parts = t.split(/\s+/);
				if (parts.length >= 2) {
					setMeta(parts[0], parts.slice(1).join(' '));
				}
			}
		);

		$('.info-content b, .infox b, .spe b').each((_, el) => {
			const $b = $(el);
			const label = $b.text().replace(/:/g, '').trim();
			const value = $b.parent().clone().children('b, strong').remove().end().text().replace(/^[:\s]+/, '').trim();
			if (label && value) setMeta(label, value);
		});

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg, .rating').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (st.length > 30) delete meta['status'];
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music|Anime)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 20) delete meta['type'];
		}

		return meta;
	}

	private splitMetaList(value?: string): string[] | undefined {
		const items = value
			?.split(/[,;/|]/)
			.map((item) => item.trim())
			.filter((item) => item && item.length < 80 && !/^[,.\s]*$/.test(item));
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
			'.mgen a',
			'.genres a[href*="/genre/"]',
			'a[href*="/genre/"]',
			'a[href*="/genres/"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').toLowerCase();
				if (href && !/\/genre/i.test(href) && !sel.includes('genre-info') && !sel.includes('genxed') && !sel.includes('mgen')) {
					return;
				}
				const g = $a.text().replace(/\s+/g, ' ').trim();
				if (!g || g.length > 32) return;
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

	private parseCard(
		$: cheerio.CheerioAPI,
		el: any,
		opts: { preferSeriesId?: boolean } = {}
	): Anime | null {
		const $el = $(el);
		const $a =
			$el.find('a.tip, a[itemprop="url"], .bsx > a, a[href*="episode"], a[href*="/series/"]').first()
				.length > 0
				? $el.find('a.tip, a[itemprop="url"], .bsx > a, a[href*="episode"], a[href*="/series/"]').first()
				: $el.find('a').first();

		const href = $a.attr('href') || '';
		if (!href) return null;

		const path = this.cleanId(href);
		if (!path || path === '/') return null;

		let id = path;
		if (opts.preferSeriesId && !/\/series\//i.test(path) && /episode/i.test(path)) {
			id = path;
		}

		const rawTitle =
			$a.attr('title') ||
			$el.find('h2[itemprop="headline"]').first().text().trim() ||
			$el.find('.tt, .ttt .tt').first().text().trim() ||
			$a.text().trim() ||
			'';

		const title = rawTitle
			.replace(/\s+/g, ' ')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s*English\s*(Subbed|Dubbed).*$/i, '')
			.trim();

		const cover = this.absUrl(
			this.imgSrc($el.find('.limit img, .bsx img, img').first())
		);

		const epBadge =
			$el.find('.epx, .ep, span.epx').first().text().trim() ||
			$el.find('.bt .epx').first().text().trim();
		const subBadge = $el.find('.sb, .Sub, .Dub').first().text().trim();
		const latestEpisode = this.parseEpisodeNumber(epBadge || rawTitle, path);

		const type =
			$el.find('.typez, .type').first().text().trim() ||
			undefined;

		if (!title && !rawTitle) return null;

		return {
			id,
			title: title || rawTitle || id,
			cover,
			sourceId: this.id,
			type: type || undefined,
			latestEpisode: latestEpisode || undefined
		};
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const out: Anime[] = [];
		const seen = new Set<string>();

		const push = (item: Anime | null) => {
			if (!item?.id || seen.has(item.id)) return;
			const seriesKey = item.id
				.replace(/-episode-\d+(?:\.\d+)?(?:-english-subbed|-english-dubbed|-subbed|-dubbed)?$/i, '')
				.replace(/\/+$/, '');
			if (seen.has(seriesKey)) return;
			seen.add(item.id);
			seen.add(seriesKey);
			out.push(item);
		};

		if (p === 1) {
			const html = await this.fetchHtml('/');
			const $ = cheerio.load(html);

			$('div.listupd article.bs, .listupd .bs, article.bs').each((_, el) => {
				push(this.parseCard($, el));
			});

			if (out.length < 24) {
				try {
					const html2 = await this.fetchHtml('/series/?status=&type=&order=update');
					const $2 = cheerio.load(html2);
					$2('div.listupd article.bs, .listupd .bs, article.bs, .bs').each((_, el) => {
						if (out.length >= 24) return false;
						push(this.parseCard($2, el, { preferSeriesId: true }));
					});
				} catch {
				}
			}
		} else {
			const path = `/page/${p}/`;
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);

			$('div.listupd article.bs, .listupd .bs, article.bs').each((_, el) => {
				push(this.parseCard($, el));
			});

			if (!out.length) {
				try {
					const html2 = await this.fetchHtml(`/series/page/${p}/?status=&type=&order=update`);
					const $2 = cheerio.load(html2);
					$2('div.listupd article.bs, .listupd .bs, article.bs, .bs').each((_, el) => {
						push(this.parseCard($2, el, { preferSeriesId: true }));
					});
				} catch {
					/* ignore */
				}
			}
		}

		return out.slice(0, 24);
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}&post_type=anime`
				: `/page/${page}/?s=${encodeURIComponent(q)}&post_type=anime`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('article.bs, .listupd .bs, article.animepost, .animepost, article').each((_, el) => {
			const $el = $(el);
			const $a =
				$el.find('a[href*="/series/"], a.tip, a[itemprop="url"], .bsx > a, a[href*="/anime/"]').first();
			const href = $a.attr('href') || '';
			if (!href) return;

			const id = this.cleanId(href);
			if (/episode/i.test(id) && !/\/series\//i.test(id)) {
	
			}
			if (seen.has(id)) return;
			seen.add(id);

			const title =
				$a.attr('title') ||
				$el.find('h2[itemprop="headline"], h2, .tt').first().text().trim() ||
				$a.text().trim();
			const cover = this.absUrl(this.imgSrc($el.find('img').first()));
			const type = $el.find('.typez, .type').first().text().trim() || undefined;
			const status = $el.find('.status, .data .type').first().text().trim() || undefined;

			const cleanTitle = (title || '')
				.replace(/\s+/g, ' ')
				.replace(/\s*Episode\s*\d+.*$/i, '')
				.replace(/\s*English\s*(Subbed|Dubbed).*$/i, '')
				.trim();

			if (!cleanTitle) return;

			out.push({
				id,
				title: cleanTitle,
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
		let path = `/series/${slug}/`;
		let html = '';
		try {
			html = await this.fetchHtml(path);
		} catch {
			path = `/${slug}/`;
			html = await this.fetchHtml(path);
		}

		const $ = cheerio.load(html);
		const seriesLink =
			$('a[href*="/series/"]').first().attr('href') ||
			$('.breadcrumb a[href*="/series/"], .bixbox a[href*="/series/"]').first().attr('href');
		if (seriesLink && /\/series\//i.test(seriesLink) && !/\/series\/[^/]+\/?$/i.test(path)) {
			const seriesPath = this.cleanId(seriesLink);
			html = await this.fetchHtml(seriesPath.endsWith('/') ? seriesPath : `${seriesPath}/`);
			const $$ = cheerio.load(html);
			return this.parseDetails($$, seriesPath);
		}

		return this.parseDetails($, path.startsWith('/series/') ? path : `/series/${slug}`);
	}

	private parseDetails($: cheerio.CheerioAPI, seriesPath: string): AnimeDetails {
		const slug = this.slugFromAnimeId(seriesPath);

		const title =
			$('h1.entry-title, h1[itemprop="name"], h1')
				.first()
				.text()
				.replace(/\s*English\s*(Subbed|Dubbed)\s*$/i, '')
				.replace(/\s+/g, ' ')
				.trim() || slug;

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('meta[property="og:image:secure_url"]').attr('content') ||
				$('meta[name="twitter:image"]').attr('content') ||
				this.imgSrc($('.infoanime img, .thumb img, .poster img, .sertoimg img, article img').first())
		);

		const description =
			$('.entry-content p, .desc .entry-content-single, .infox .desc, .synopsis p, .bixbox .entry-content')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content')?.replace(/\s+/g, ' ').trim() ||
			'';

		const meta = this.extractMeta($);
		const status = meta['status'] || undefined;
		const type = meta['type'] || 'Anime';
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const synonyms = this.splitMetaList(meta['synonyms'] || meta['japanese']);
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

		const altBlock = $('.alter, .alternative, .alttitle, h1 + span, .infox .alter')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();
		const extraSynonyms = this.splitMetaList(altBlock);
		const allSynonyms = [...(synonyms || []), ...(extraSynonyms || [])].filter(
			(v, i, a) => a.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i
		);

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		const pushEp = (id: string, epTitle: string, date?: string) => {
			if (!id || seenEp.has(id)) return;
			seenEp.add(id);
			const number = this.parseEpisodeNumber(epTitle, id) || episodes.length + 1;
			episodes.push({
				id,
				title: epTitle || `Episode ${number}`,
				number,
				date: date || undefined
			});
		};

		$('.eplister ul li, .episodelist ul li, .listeps ul li, .lstepsiode ul li, ul.lcp_catlist li, .eps ul li, .episode-list li').each(
			(_, el) => {
				const $li = $(el);
				const $a = $li.find('a[href*="episode"], a').first();
				const href = $a.attr('href') || '';
				if (!href || !/episode/i.test(href)) return;
				const id = this.cleanId(href);
				const epTitle = $a.text().replace(/\s+/g, ' ').trim() || $li.find('.epl-title, .title').text().trim();
				const date =
					$li.find('.epl-date, .date, time').first().text().replace(/\s+/g, ' ').trim() ||
					undefined;
				pushEp(id, epTitle, date);
			}
		);

		if (!episodes.length) {
			$('.episode-list a[href*="episode"], .side-ep a[href*="episode"], aside a[href*="episode"]').each(
				(_, el) => {
					const $a = $(el);
					const href = $a.attr('href') || '';
					if (!href) return;
					const id = this.cleanId(href);
					const epTitle = $a.text().replace(/\s+/g, ' ').trim();
					pushEp(id, epTitle);
				}
			);
		}

		if (!episodes.length) {
			$('a[href*="episode"]').each((_, el) => {
				const $link = $(el);
				const href = $link.attr('href') || '';
				if (!href || !/episode/i.test(href)) return;
				const id = this.cleanId(href);
				if (seenEp.has(id) || /\/series\//i.test(id)) return;
				const $row = $link.closest('li, div, article');
				const epTitle =
					$row.find('h2, h3, h4, .title').first().text().trim() ||
					$link.text().replace(/\s+/g, ' ').trim() ||
					id;
				const date = $row.find('.date, time').first().text().replace(/\s+/g, ' ').trim();
				pushEp(id, epTitle, date || undefined);
			});
		}

		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;
		const totalEpisodesFinal =
			totalEpisodes ||
			(episodes.length > 0 ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

		return {
			id: `/series/${slug}`,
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
			synonyms: allSynonyms.length ? allSynonyms : undefined,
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
			$a
				.closest('.download-eps, .download, .dl-box, .list-download, .box-download, #download')
				.find('h2, h3, h4')
				.first()
				.text()
		];
		for (const raw of candidates) {
			const t = String(raw || '')
				.replace(/\s+/g, ' ')
				.trim();
			const m = t.match(/\b(MKV|MP4|x265|x264|HEVC)\b/i);
			if (m) return m[1].toUpperCase();
		}
		return '';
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
			if (/chatango|discord\.com|doubleclick|googlesyndication|facebook/i.test(abs)) return;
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
			'#pembed iframe, .player-embed iframe, #embed_holder iframe, .video-content iframe, .playerarea iframe, #player-embed iframe, iframe'
		).each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|google/i.test(src)) return;
			pushStream(`Server ${i + 1}`, src);
		});

		$('.mirror li a, .server ul li a, #server a, .playeroption, [data-nume]').each((_, el) => {
			const $opt = $(el);
			const href = ($opt.attr('href') || $opt.attr('data-src') || '').trim();
			const label =
				$opt.find('span').first().text().replace(/\s+/g, ' ').trim() ||
				$opt.text().replace(/\s+/g, ' ').trim() ||
				'Server';
			if (href && /^https?:\/\//i.test(href)) {
				pushStream(label, href);
			}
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
			'.entry-content'
		].join(', ');

		const hosterRe =
			/gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega\.nz|racaty|hxfile|upstream|solidfiles|userscloud|dbree|anonfiles|mirrored\.to|mp4upload|buzzhehaver|upbolt/i;

		$(downloadSelectors)
			.find('a[href]')
			.each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const hostText = $a.text().replace(/\s+/g, ' ').trim();
				const isHoster =
					this.isDownloadHost(href, hostText) || hosterRe.test(href) || hosterRe.test(hostText);
				const isHls = /\.m3u8(\?|$)/i.test(href) && !isHoster;
				const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href) && !isHoster;

				if (isHls || isDirectVideo) {
					const label = hostText || 'Direct video';
					pushStream(label, href, { forceMp4: isDirectVideo });
					return;
				}

				if (!isHoster) return;
				if (/ouo\.|linkvertise|shrink|bit\.ly/i.test(href) && !hosterRe.test(hostText)) {
					return;
				}

				const quality = this.qualityNear($a);
				const fmt = this.formatNear($a);
				const hostLabel =
					hostText ||
					(href.match(
						/(gofile|filedon|acefile|pixeldrain|mediafire|krakenfiles|mega|mirrored|upbolt)/i
					)?.[1] ?? 'Download');

				const parts = [fmt, quality, hostLabel].filter(Boolean);
				const label = parts.length ? parts.join(' · ') : hostLabel;

				pushStream(label, href, { asDownload: true });
			});

		return streams;
	}
}
