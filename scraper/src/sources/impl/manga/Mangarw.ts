/**
 * Mangarw (mangarw.com) — Japanese manga raw
 *
 * - Homepage / latest : section 最新更新 + /browse?sort=latest (24 items)
 * - Pagination        : /browse?sort=latest&page={n}
 * - Search            : /browse?q={query}&page={n}
 * - Detail            : /manga/{slug}/{id}
 * - Chapters          : /read?id={chapterId}  → direct image CDN
 * - Uses fetchWithCf via BaseSource.fetchHtml
 */

import * as cheerio from 'cheerio';
import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';
import { fetchWithCf } from '../../../lib/fetchWithCf';

const PER_PAGE = 24;

export class MangarwSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: false };
	id = 'mangarw';
	name = 'Mangarw';
	baseUrl = 'https://mangarw.com';

	private readonly DEFAULT_LANG = 'ja';

	protected override async fetchHtml(path: string): Promise<string> {
		const toUrl = (raw: string): string => {
			if (/^https?:\/\//i.test(raw)) {
				try {
					const u = new URL(raw);
					u.pathname = u.pathname
						.split('/')
						.map((seg) => {
							if (!seg) return seg;
							try {
								return encodeURIComponent(decodeURIComponent(seg));
							} catch {
								return encodeURIComponent(seg);
							}
						})
						.join('/');
					return u.toString();
				} catch {
					return raw;
				}
			}

			const [pathname, query = ''] = raw.split('?');
			const parts = pathname.split('/');
			const encoded = parts
				.map((seg, i) => {
					if (i === 0 && seg === '') return '';
					if (!seg) return seg;
					try {
						return encodeURIComponent(decodeURIComponent(seg));
					} catch {
						return encodeURIComponent(seg);
					}
				})
				.join('/');
			const base = `${this.baseUrl}${encoded.startsWith('/') ? encoded : `/${encoded}`}`;
			return query ? `${base}?${query}` : base;
		};
		const url = toUrl(path);
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl,
				'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
			}
		});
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
				const u = new URL(id);
				const qid = u.searchParams.get('id');
				if (qid && /\/read\/?$/i.test(u.pathname)) {
					return `/read/${qid}`;
				}
				id = u.pathname + (u.search || '');
			} catch {
				/* ignore */
			}
		}

		const readPath = id.match(/^\/?read\/(\d+)\/?$/i);
		if (readPath) return `/read/${readPath[1]}`;

		const readQuery = id.match(/read\?id=(\d+)/i) || id.match(/[?&]id=(\d+)/i);
		if (readQuery) return `/read/${readQuery[1]}`;

		if (/^\d+$/.test(id)) return `/read/${id}`;

		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '').split('?')[0].split('#')[0] || '/';
	}

	private chapterFetchPath(chapterId: string): string {
		const id = this.cleanId(chapterId);
		const m = id.match(/^\/read\/(\d+)$/);
		if (m) return `/read?id=${m[1]}`;
		const n = id.match(/(\d+)/);
		return n ? `/read?id=${n[1]}` : id;
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private parseChapterNumber(text: string): number {
		const s = String(text || '');
		const m =
			s.match(/第\s*(\d+(?:\.\d+)?)\s*話/) ||
			s.match(/chapter[\s_-]*(\d+(?:\.\d+)?)/i) ||
			s.match(/\bch\.?\s*(\d+(?:\.\d+)?)/i) ||
			s.match(/(\d+(?:\.\d+)?)/);
		return m ? parseFloat(m[1]) : 0;
	}

	private statusFromText(text: string): string {
		const t = (text || '').toLowerCase();
		if (/完結|completed|complete|finished/.test(t)) return 'Completed';
		if (/hiatus|休載/.test(t)) return 'Hiatus';
		if (/進行中|ongoing|serializing|連載/.test(t)) return 'Ongoing';
		return 'Ongoing';
	}

	private parseMangaCards($: cheerio.CheerioAPI, limit = PER_PAGE): Manga[] {
		const out: Manga[] = [];
		const seen = new Set<string>();

		// Card structure on mangarw.com:
		// <li>
		//   <a href="/manga/...">  ← cover + status badge
		//   <div class="mt-2.5">
		//     <a> title (h3)
		//     <a href="/read?id=..."> 第XX話 + date   ← latest chapter
		//
		$('li').each((_, li) => {
			if (out.length >= limit) return;

			const $li = $(li);
			const $a = $li.find('a[href*="/manga/"]').first();
			const href = $a.attr('href') || '';
			if (!href || !/\/manga\/[^/]+\/\d+/.test(href)) return;

			let id = this.cleanId(href);
			if (!id.startsWith('/manga/')) {
				id = id.startsWith('manga/') ? `/${id}` : `/manga/${id.replace(/^\//, '')}`;
			}
			if (seen.has(id)) return;
			seen.add(id);

			// Title: prefer title attr on cover link, then h3
			let title = ($a.attr('title') || '').trim();
			if (!title || title.length < 2) {
				title =
					$li.find('h3').first().text().trim() ||
					$a.find('h3, h4, .title, [class*="title"]').first().text().trim() ||
					'';
			}
			title = title
				.replace(/\s*Raw\s*(Free)?$/i, '')
				.replace(/\s+/g, ' ')
				.trim();
			if (!title || title.length < 2) return;

			// Cover (lazy-loaded via data-src)
			const $img = $a.find('img').first();
			const cover = this.absUrl(this.imgSrc($img));

			// Latest chapter: sibling <a href="/read?id=..."> containing 第XX話
			let latestChapter: string | number | undefined;
			const $chLink = $li.find('a[href*="read?id="]').first();
			const badgeText =
				$chLink.find('span.truncate, span.font-medium').first().text().trim() ||
				$chLink.text().trim() ||
				'';
			const n = this.parseChapterNumber(badgeText);
			if (n > 0) latestChapter = n;

			// Status from emerald badge on cover
			const statusText =
				$li
					.find(
						'span.bg-emerald-500\\/90, span[class*="emerald"], .absolute.top-2 span'
					)
					.first()
					.text()
					.trim() || '';
			const status = this.statusFromText(statusText || '進行中');

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type: 'manga',
				status,
				latestChapter,
				lang: this.DEFAULT_LANG
			});
		});

		return out;
	}

	async getLatestManga(
		page: number,
		_opts?: { lang?: string; type?: string }
	): Promise<Manga[]> {
		const p = Math.max(1, Number(page) || 1);
		const path =
			p <= 1
				? '/browse?sort=latest'
				: `/browse?sort=latest&page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseMangaCards($, PER_PAGE);
	}

	async searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page <= 1
				? `/browse?q=${encodeURIComponent(q)}`
				: `/browse?q=${encodeURIComponent(q)}&page=${page}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseMangaCards($, PER_PAGE);
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		let raw = String(mangaId || '').trim();
		if (raw.startsWith('http')) {
			try {
				const u = new URL(raw);
				raw = u.pathname + (u.search || '');
			} catch {
				/* ignore */
			}
		}
		raw = raw.replace(/^\/+/, '');
		if (!raw.startsWith('manga/')) {
			raw = `manga/${raw}`;
		}
		const path = `/${raw}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const pageTitle = ($('title').text() || '').toLowerCase();
		if (
			!html ||
			html.length < 500 ||
			/404|not found|error/i.test(pageTitle) ||
			!$('h1').length
		) {
			throw new Error(`Manga not found: ${path}`);
		}

		let title =
			$('h1').first().text().trim() ||
			$('title').text().split('|')[0]?.trim() ||
			'';
		title = title
			.replace(/\s*Raw\s*(Free)?$/i, '')
			.replace(/【.*?】/g, '')
			.replace(/\s+/g, ' ')
			.trim();

		const cover =
			this.absUrl($('meta[property="og:image"]').attr('content') || '') ||
			this.absUrl(this.imgSrc($('img[src*="cover"], img[data-src*="cover"]').first())) ||
			this.absUrl(this.imgSrc($('img').first()));

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			'';
		description = description.replace(/\s+/g, ' ').trim();

		// Genres: only the manga's own badges (flex-wrap near title), NOT the sidebar filter
		const genres: string[] = [];
		const seenGenre = new Set<string>();
		$('div.flex.flex-wrap.gap-2 a[href*="genres="], div.flex.flex-wrap a[href*="genres="]').each(
			(_, el) => {
				const name = $(el).text().trim();
				if (name && name.length < 30 && !seenGenre.has(name)) {
					seenGenre.add(name);
					genres.push(name);
				}
			}
		);
		// Fallback: ld+json genre if present
		if (genres.length === 0) {
			try {
				const ld = $('script[type="application/ld+json"]').first().html();
				if (ld) {
					const data = JSON.parse(ld) as {
						'@graph'?: Array<{ genre?: string[] }>;
						genre?: string[];
					};
					const list =
						data['@graph']?.find((g) => Array.isArray(g.genre))?.genre ||
						data.genre ||
						[];
					for (const g of list) {
						const name = String(g).trim();
						if (name && !seenGenre.has(name)) {
							seenGenre.add(name);
							genres.push(name);
						}
					}
				}
			} catch {
				/* ignore */
			}
		}

		const statusText =
			$('[class*="status"], .status').first().text().trim() ||
			$('body').text().match(/進行中|完結|Ongoing|Completed/i)?.[0] ||
			'';
		const status = this.statusFromText(statusText);

		const chapters: Chapter[] = [];
		const seenCh = new Set<string>();

		$('a[href*="read?id="]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href.includes('read?id=')) return;

			const numMatch = href.match(/[?&]id=(\d+)/i) || href.match(/\/read\/(\d+)/i);
			const numId = numMatch?.[1];
			if (!numId) return;
			const chId = numId;
			if (seenCh.has(chId)) return;
			seenCh.add(chId);

			const titleText = (
				$a.attr('title') ||
				$a.find('h4, .chapter-title, [class*="title"]').first().text() ||
				$a.text()
			)
				.replace(/\s+/g, ' ')
				.trim();

			// Skip "read now" CTA without chapter number
			if (/今すぐ|read now|続きを読む/i.test(titleText) && !/第\s*\d+/.test(titleText)) {
				return;
			}

			const number =
				this.parseChapterNumber(titleText) ||
				this.parseChapterNumber(
					$a.find('span').first().text() ||
						$a.parent().attr('data-chapter-title') ||
						''
				);

			const dateText =
				$a
					.find('span')
					.filter((_, s) => /\d{4}/.test($(s).text()))
					.last()
					.text()
					.trim() || undefined;

			if (number <= 0 && !titleText) return;

			chapters.push({
				id: chId,
				title: titleText || `第${number}話`,
				number: number || chapters.length + 1,
				date: dateText,
				lang: this.DEFAULT_LANG
			});
		});

		chapters.sort((a, b) => b.number - a.number);

		const latestChapter = chapters.length > 0 ? chapters[0].number : undefined;

		return {
			id: path,
			title: title || path,
			cover,
			sourceId: this.id,
			type: 'manga',
			status,
			latestChapter,
			lang: this.DEFAULT_LANG,
			description,
			authors: [],
			genres,
			chapters
		};
	}

	/**
	 * Resolve manga series id from a chapter id (e.g. "457980" or "/457980").
	 * Required so the reader can load the full chapter list → next/prev + read markers.
	 */
	async resolveMangaIdFromChapter(chapterId: string): Promise<string | null> {
		try {
			const path = this.chapterFetchPath(chapterId);
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);

			// Breadcrumb / title link: <a href="/manga/{slug}/{id}">
			const href =
				$('a[href*="/manga/"]').filter((_, el) => {
					const h = $(el).attr('href') || '';
					return /\/manga\/[^/]+\/\d+/.test(h);
				}).first().attr('href') || '';

			if (!href) return null;

			let id = this.cleanId(href);
			if (!id.startsWith('/manga/')) {
				id = id.startsWith('manga/') ? `/${id}` : `/manga/${id.replace(/^\//, '')}`;
			}
			return id;
		} catch {
			return null;
		}
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		const path = this.chapterFetchPath(chapterId);
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const pages: string[] = [];
		const seen = new Set<string>();

		const push = (src: string) => {
			if (!src) return;
			const abs = this.absUrl(src);
			if (
				!abs ||
				seen.has(abs) ||
				/logo|icon|avatar|banner|ads?|pixel|1x1|spacer|favicon/i.test(abs)
			) {
				return;
			}
			seen.add(abs);
			pages.push(abs);
		};

		$('img.page-img, img[class*="page"], .page-img img, .reader img, #reader img').each(
			(_, el) => {
				push(this.imgSrc($(el)));
			}
		);

		if (pages.length < 2) {
			$('img').each((_, el) => {
				const src = this.imgSrc($(el));
				if (/storage\.mangabuzz|mangabuzz|cdn\.mangaraw|library\//i.test(src)) {
					push(src);
				}
			});
		}

		if (pages.length < 2) {
			$('img[src*="http"], img[data-src*="http"]').each((_, el) => {
				const src = this.imgSrc($(el));
				if (/\.(webp|jpg|jpeg|png)(\?|$)/i.test(src)) {
					push(src);
				}
			});
		}

		return pages;
	}
}

