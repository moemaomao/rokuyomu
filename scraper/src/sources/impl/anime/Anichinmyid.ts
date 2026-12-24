/**
 * Anichin (anichin.my) — Donghua / Chinese anime subtitle Indonesia
 *
 * Latest  : /  &  /page/{n}/   → section "Rilisan Terbaru" (.bixbox + .listupd .bsx)
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Detail  : /series/{slug}/
 * Episode : /{slug}-episode-{n}-subtitle-indonesia/  (pathname)
 * Streams : #pembed iframe + select.mirror option (base64 iframe HTML)
 *           + download boxes (.soraurlx / .soraddlx / .dlbox)
 *
 * ID format:
 *   series  : /series/{slug}
 *   episode : full pathname
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf (otomatis jika CF challenge)
 *
 * Target homepage: 24 judul (prioritas Rilisan Terbaru, dilengkapi section lain jika kurang)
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

export class AnichinmyidSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'anichinmyid';
	name = 'Anichin my id';
	baseUrl = 'https://anichin.my';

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

	private seriesIdFromHref(href: string): string {
		const path = this.cleanId(href);

		const seriesM = path.match(/^\/series\/([^/]+)/i);
		if (seriesM?.[1]) return `/series/${decodeURIComponent(seriesM[1])}`;

		const epM = path.match(
			/^\/(.+?)-episode-[\d.]+(?:-subtitle-indonesia)?(?:-sub-indo)?$/i
		);
		if (epM?.[1]) return `/series/${epM[1]}`;

		if (path && path !== '/' && !/^\/(page|genre|genres|author|tag|category)\b/i.test(path)) {
			const slug = path.replace(/^\//, '');
			if (slug && !slug.includes('/')) return `/series/${slug}`;
		}
		return '';
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/^\/series\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/^series\//i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-lazy') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const p = String(path || '');
		const fromPath = p.match(/(?:^|[-_/])episode[-_]?(\d+(?:\.\d+)?)(?:\/|$)/i);
		if (fromPath) return parseFloat(fromPath[1]);

		const t = String(text || '');
		const fromText = t.match(/(?:episode|ep)\s*[#.:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);

		const bare = t.match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\[NEW\s*Release\]/gi, '')
			.replace(/Subtitle Indonesia/gi, '')
			.replace(/Sub Indo/gi, '')
			.replace(/\s*[-–|]\s*Anichin.*$/i, '')
			.replace(/^Anichin\s*[-–|]\s*/i, '')
			.replace(/\s*Nonton\s+Donghua.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private seriesTitleFromEpisodeTitle(t: string): string {
		return this.cleanTitle(t)
			.replace(/\s*Episode\s*\d+(?:\.\d+)?.*$/i, '')
			.replace(/\s*Ep\.?\s*\d+(?:\.\d+)?.*$/i, '')
			.trim();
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
			[/^alternative( title)?s?$/, 'synonyms'],
			[/^judul alternatif$/, 'synonyms'],
			[/^nama lain$/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type|tipe$/, 'type'],
			[/^studio$/, 'studio'],
			[/^studios?$/, 'studio'],
			[/^producers?|produser$/, 'producers'],
			[/^network$/, 'network'],
			[/^released?|rilis|dirilis|aired$/, 'released'],
			[/^duration|durasi$/, 'duration'],
			[/^season|musim$/, 'season'],
			[/^episodes?|total episodes?$/, 'total episodes'],
			[/^episode$/, 'total episodes'],
			[/^source$/, 'source'],
			[/^score|rating$/, 'score'],
			[/^country|negara$/, 'country'],
			[/^casts?$/, 'casts']
		];

		for (const [re, key] of map) {
			if (re.test(k)) return key;
		}
		return null;
	}

	private extractMeta($: cheerio.CheerioAPI): Record<string, string> {
		const meta: Record<string, string> = {};

		const setMeta = (label: string, value: string) => {
			const key = this.normalizeMetaKey(label);
			if (!key || !value) return;
			const v = value.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 200) return;
			if (!meta[key]) meta[key] = v;
		};

		$('.spe span, .infox .spe span, .info-content span, .anime-info span').each((_, el) => {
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
			const colon = t.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s]{1,24}?)\s*:\s*(.+)$/);
			if (colon) setMeta(colon[1], colon[2]);
		});

		$('.infox li, .info-content li, .animefull .info span, .bigcontent span').each((_, el) => {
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
			const colon = t.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s]{1,24}?)\s*:\s*(.+)$/);
			if (colon) setMeta(colon[1], colon[2]);
		});

		const alter = $('.alter, .alternative, .alttitle').first().text().replace(/\s+/g, ' ').trim();
		if (alter) setMeta('synonyms', alter);

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.rating strong, .rating-value, .rtg, .score').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (st.length > 40) delete meta['status'];
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Donghua|Anime|Music)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 24) delete meta['type'];
		}

		return meta;
	}

	private splitMetaList(value?: string): string[] | undefined {
		const items = value
			?.split(/[,;/|]/)
			.map((item) => item.trim())
			.filter((item) => item && item.length < 80);
		return items?.length ? items : undefined;
	}

	private extractGenres($: cheerio.CheerioAPI): string[] {
		const genres: string[] = [];
		const seen = new Set<string>();
		const selectors = [
			'.genxed a',
			'.genre-info a',
			'.genres a[href*="/genres/"]',
			'.info-content a[href*="/genres/"]',
			'a[href*="/genres/"]'
		];
		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const g = $(el).text().replace(/\s+/g, ' ').trim();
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

	private parseCards($: cheerio.CheerioAPI, preferLatest = false): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const pushCard = (
			href: string,
			title: string,
			cover: string,
			epText: string,
			typeText?: string
		) => {
			if (!href) return;
			const id = this.seriesIdFromHref(href);
			if (!id || id === '/' || seen.has(id)) return;

			let clean = this.cleanTitle(title);
			if (!clean || clean.length < 2) return;
			if (/episode\s*\d+/i.test(clean) || /\bEp\.?\s*\d+/i.test(clean)) {
				clean = this.seriesTitleFromEpisodeTitle(clean);
			}
			if (!clean) return;

			seen.add(id);
			const n = this.parseEpisodeNumber(epText || title, href);
			out.push({
				id,
				title: clean,
				cover: this.absUrl(cover),
				sourceId: this.id,
				latestEpisode: n > 0 ? n : undefined,
				type: typeText || 'Donghua'
			});
		};

		const scrapeContainer = ($root: cheerio.Cheerio<any>) => {
			$root.find('.bsx, article.bs').each((_, el) => {
				const $el = $(el);
				const $a = $el.find('a[href]').first();
				const href = $a.attr('href') || '';
				const title =
					$el.find('.tt h2, .tt h3, h2, h3').first().text().trim() ||
					$a.attr('title') ||
					$a.text().trim();
				const cover = this.imgSrc($el.find('img').first());
				const epText =
					$el.find('.epx, .ep, .newnime').first().text().trim() ||
					$el.find('.bt').first().text().trim();
				const typeText = $el.find('.typez, .type').first().text().trim();
				pushCard(href, title, cover, epText, typeText || undefined);
			});
		};

		if (preferLatest) {
			$('.bixbox').each((_, box) => {
				const $box = $(box);
				const heading = $box.find('.releases h3, .releases h2, h3, h2').first().text().toLowerCase();
				if (
					/rilisan\s*terbaru|latest\s*(update|release)|update\s*terbaru|episode\s*terbaru/.test(
						heading
					)
				) {
					scrapeContainer($box);
				}
			});
		}

		if (out.length < PER_PAGE_TARGET) {
			$('.listupd, .listupd .bs').each((_, el) => {
				scrapeContainer($(el));
			});
		}

		if (out.length < 6) {
			$('article, .post, .animepost').each((_, el) => {
				const $el = $(el);
				const $a = $el.find('a[href*="anichin"], a[href^="/"]').first();
				const href = $a.attr('href') || '';
				if (!href || /\/(page|genre|genres|schedule|az-lists|author)\b/i.test(href)) return;
				const title =
					$el.find('h2, h3, .title, .tt').first().text().trim() ||
					$a.attr('title') ||
					$a.text().trim();
				const cover = this.imgSrc($el.find('img').first());
				const epText = $el.find('.epx, .ep').first().text().trim();
				pushCard(href, title, cover, epText);
			});
		}

		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const items = this.parseCards($, true);
		return items.slice(0, PER_PAGE_TARGET);
	}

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
		return this.parseCards($, false).slice(0, PER_PAGE_TARGET);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const slug = this.slugFromAnimeId(id);

		// Prefer /series/{slug}/ (anichin.my); fallback bare /{slug}/
		const candidates = [`/series/${slug}/`, `/${slug}/`];
		let html = '';
		let $: cheerio.CheerioAPI = cheerio.load('');
		for (const path of candidates) {
			try {
				html = await this.fetchHtml(path);
				$ = cheerio.load(html);
				const hasDetail =
					$('.infox, .animefull, .eplister, .bigcontent').length > 0 ||
					$('h1.entry-title').length > 0;
				if (hasDetail) break;
			} catch {
				/* try next */
			}
		}

		const rawTitleCandidates = [
			$('h1.entry-title').first().text(),
			$('.infox h1').first().text(),
			$('.info-content h1').first().text(),
			$('.series-title, .entry-header h1').first().text(),
			$('meta[property="og:title"]').attr('content') || '',
			$('h1').first().text()
		]
			.map((t) => this.cleanTitle(t))
			.filter(Boolean);

		const isSiteTitle = (t: string) =>
			/^(anichin|nonton\s+donghua|donghua\s+terbaru)/i.test(t) ||
			/^anichin\s*[-–|]/i.test(t) ||
			t.length < 3;

		const title =
			rawTitleCandidates.find((t) => !isSiteTitle(t)) ||
			slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				$('meta[property="og:image:secure_url"]').attr('content') ||
				this.imgSrc(
					$('.thumbook img, .thumb img, .poster img, .ts-post-image, .infoanime img, .animefull img').first()
				)
		);

		const description =
			$('.entry-content[itemprop="description"], .sinopsis, .desc')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('.info-content .desc, .infox .desc, .entry-content p')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim();

		const meta = this.extractMeta($);
		const genres = this.extractGenres($);
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers'] || meta['network']);
		const synonyms = this.splitMetaList(meta['synonyms']);

		const seriesId = `/series/${slug}`;
		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();

		$('.eplister ul li, .episodelist ul li, ul.eplister li').each((_, el) => {
			const $li = $(el);
			const $a = $li.find('a').first();
			const href = $a.attr('href') || '';
			if (!href) return;
			const epId = this.cleanId(href);
			if (!epId || epId === '/' || seenEp.has(epId)) return;
			seenEp.add(epId);

			const badge = $li.find('.epl-num, .epx, .ep-num').first().text().trim();
			const epTitle =
				$li.find('.epl-title, .epl-sub, .ep-title').first().text().trim() ||
				$a.text().trim() ||
				badge ||
				'Episode';
			const date = $li.find('.epl-date, .newnime, .date').first().text().replace(/\s+/g, ' ').trim();
			const number = this.parseEpisodeNumber(badge || epTitle, href) || episodes.length + 1;

			episodes.push({
				id: epId,
				title: number ? `Episode ${number}` : epTitle,
				number,
				date: date || undefined
			});
		});

		if (!episodes.length) {
			$('a[href*="episode"]').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				if (!href || !/episode/i.test(href)) return;
				const epId = this.cleanId(href);
				if (seenEp.has(epId) || epId.includes('/page/')) return;
				seenEp.add(epId);
				const epTitle = $a.text().replace(/\s+/g, ' ').trim() || epId;
				const number = this.parseEpisodeNumber(epTitle, href) || episodes.length + 1;
				episodes.push({
					id: epId,
					title: `Episode ${number}`,
					number
				});
			});
		}

		episodes.sort((a, b) => a.number - b.number);

		const latestEp =
			episodes.length > 0 ? episodes[episodes.length - 1].number : undefined;
		const totalEpisodes =
			meta['total episodes'] ||
			(episodes.length > 0 ? String(Math.max(...episodes.map((e) => e.number))) : undefined);

		const yearRaw = meta['released'] || meta['season'] || '';
		const yearMatch = yearRaw.match(/(20\d{2}|19\d{2})/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;

		return {
			id: seriesId,
			title,
			cover,
			sourceId: this.id,
			description,
			genres,
			type: meta['type'] || 'Donghua',
			status: meta['status'],
			japaneseTitle: meta['japanese'],
			englishTitle: meta['english'],
			synonyms,
			sourceMaterial: meta['source'],
			duration: meta['duration'],
			totalEpisodes,
			season: meta['season'],
			studios,
			producers,
			released: meta['released'],
			score: meta['score'],
			year,
			latestEpisode: latestEp,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;
		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, forceType?: AnimeStreamType) => {
			const u = (url || '').trim();
			if (!u || seen.has(u)) return;
			if (
				/chatango|discord\.com|googlesyndication|doubleclick|strip\.chat|hpyjmp|ouo\.io|facebook\.com\/plugins/i.test(
					u
				)
			)
				return;
			seen.add(u);
			streams.push({
				label: label || 'Server',
				url: this.absUrl(u),
				type: forceType || this.detectStreamType(u),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		$('#pembed iframe, .player-embed iframe, .player iframe, #embed_holder iframe, .video-content iframe').each(
			(i, el) => {
				const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
				if (src) push(i === 0 ? 'Default' : `Server ${i + 1}`, src);
			}
		);

		$('select.mirror option, select#server option, .mirror option').each((_, el) => {
			const $opt = $(el);
			const label = $opt.text().replace(/\s+/g, ' ').trim() || 'Mirror';
			let val = ($opt.attr('value') || '').trim();
			if (!val || val === '#' || /^0$/.test(val)) return;

			if (/^[A-Za-z0-9+/=]{24,}$/.test(val)) {
				try {
					const decoded = Buffer.from(val, 'base64').toString('utf8');
					const m =
						decoded.match(/src=["']([^"']+)["']/i) ||
						decoded.match(/(https?:\/\/[^\s"'<>]+)/i);
					if (m?.[1]) {
						val = m[1];
					} else {
						const $d = cheerio.load(decoded);
						val =
							$d('iframe').attr('src') ||
							$d('iframe').attr('data-src') ||
							$d('source').attr('src') ||
							'';
					}
				} catch {
					/* not valid base64 */
				}
			}

			if (val && /^https?:\/\//i.test(val)) {
				push(label, val);
			}
		});

		$('video source, video').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (src && !src.startsWith('blob:')) push('Direct', src, 'mp4');
		});

		const downloadRoot = $(
			[
				'.soraurlx',
				'.dlbox',
				'.download',
				'.download-eps',
				'.list-download',
				'.box-download',
				'#download',
				'.mctnx',
				'.rld',
				'.soraddlx',
				'.content-download',
				'.entry-content .download'
			].join(', ')
		);

		downloadRoot.each((_, root) => {
			const $root = $(root);
			const groups = $root.find('.soraurlx, .dlbox, li, tr, p').toArray();
			const $rows = groups.length ? groups : [$root.get(0)!];

			$rows.forEach((row) => {
				const $row = $(row);
				const quality =
					$row.find('strong, b, .quality, .reso').first().text().replace(/\s+/g, ' ').trim() ||
					$row
						.clone()
						.children('a')
						.remove()
						.end()
						.text()
						.replace(/\s+/g, ' ')
						.trim()
						.split(/\s{2,}|\|/)[0]
						?.trim() ||
					'';

				$row.find('a[href]').each((__, a) => {
					const $a = $(a);
					const href = ($a.attr('href') || '').trim();
					if (!href || href === '#' || /^javascript:/i.test(href)) return;
					if (!/^https?:\/\//i.test(href) && !href.startsWith('//')) return;
					if (/anichin\.(my|moe|care|club|cafe|lat|bio|sbs)\/?(vip)?\/?$/i.test(href)) return;
					if (/\/vip\/?$/i.test(href) && /cuman|ribu|subscribe/i.test($a.text())) return;

					const host =
						$a.text().replace(/\s+/g, ' ').trim() ||
						(() => {
							try {
								return new URL(this.absUrl(href)).hostname.replace(/^www\./, '');
							} catch {
								return 'Link';
							}
						})();

					const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
					const isHls = /\.m3u8(\?|$)/i.test(href);
					const label = quality ? `${quality} · ${host}` : host;

					if (isDirect) push(label, href, 'mp4');
					else if (isHls) push(label, href, 'hls');
					else push(label, href, 'download');
				});
			});
		});

		if (!streams.some((s) => s.type === 'download' || s.type === 'mp4')) {
			$('.entry-content a[href], .download a[href], .dlbox a[href], .soraurlx a[href]').each(
				(_, el) => {
					const $a = $(el);
					const href = ($a.attr('href') || '').trim();
					if (!href || href === '#' || /^javascript:/i.test(href)) return;
					if (!/^https?:\/\//i.test(href)) return;
					if (seen.has(href)) return;
					const text = $a.text().replace(/\s+/g, ' ').trim();
					if (
						/vip|subscribe|login|daftar/i.test(text) &&
						!/mirrored|terabox|mediafire|gdrive|gofile/i.test(text)
					)
						return;
					const isDirect = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
					const isHls = /\.m3u8(\?|$)/i.test(href);
					const label = text || 'Download';
					if (isDirect) push(label, href, 'mp4');
					else if (isHls) push(label, href, 'hls');
					else if (
						/(mediafire|zippyshare|gofile|pixeldrain|krakenfiles|mega\.nz|drive\.google|solidfiles|racaty|acefile|hxfile|terabox|mirrored|ouo\.io|shrink|s\.id)/i.test(
							href + text
						)
					) {
						push(label, href, 'download');
					}
				}
			);
		}

		return streams;
	}
}
