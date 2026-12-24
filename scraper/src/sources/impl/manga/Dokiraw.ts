/**
 * Dokiraw (dokiraw.net) — Japanese manga raw
 *
 * - Homepage / latest : /?page={n}  (.recentCard, ~36/page → take 24)
 * - Search            : /search/manga?keyword={q}&status=-1&sort=0&page={n}
 * - Detail            : /manga/{slug}
 * - Chapters          : /manga/{slug}/chapter-{n}
 * - Images            : CDN (fujinavi.site), often data-original / direct src
 *
 * Uses fetchWithCf via BaseSource.fetchHtml
 */

import * as cheerio from 'cheerio';
import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';
import { fetchWithCf } from '../../../lib/fetchWithCf';

const PER_PAGE = 24;

export class DokirawSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: false };
	id = 'dokiraw';
	name = 'Dokiraw';
	baseUrl = 'https://dokiraw.net';

	private readonly DEFAULT_LANG = 'ja';

	protected override async fetchHtml(path: string): Promise<string> {
		const toUrl = (raw: string): string => {
			if (/^https?:\/\//i.test(raw)) return raw;
			return `${this.baseUrl}${raw.startsWith('/') ? '' : '/'}${raw}`;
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

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-original') ||
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private cleanMangaId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		id = id.split('?')[0].split('#')[0].replace(/\/+$/, '');
		id = id.replace(/\/chapter-[\d.]+$/i, '');
		const m = id.match(/\/manga\/[^/]+/i);
		if (m) return m[0];
		if (id.startsWith('/manga/')) return id;
		if (!id.startsWith('/')) id = `/manga/${id}`;
		return id;
	}

	private cleanChapterId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		id = id.split('?')[0].split('#')[0].replace(/\/+$/, '');
		const m = id.match(/\/manga\/[^/]+\/chapter-[\d.]+/i);
		if (m) return m[0];
		if (!id.startsWith('/')) id = `/${id}`;
		return id;
	}

	private parseChapterNumber(text: string): number {
		const s = String(text || '');
		const fromPath = s.match(/chapter-(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const m =
			s.match(/第\s*(\d+(?:\.\d+)?)\s*話/) ||
			s.match(/chapter[\s_-]*(\d+(?:\.\d+)?)/i) ||
			s.match(/\bch\.?\s*(\d+(?:\.\d+)?)/i);
		return m ? parseFloat(m[1]) : 0;
	}

	private statusFromText(text: string): string {
		const t = (text || '').toLowerCase();
		if (/完結|completed|complete|finished/.test(t)) return 'Completed';
		if (/hiatus|休載/.test(t)) return 'Hiatus';
		if (/連載|ongoing|serializing|進行/.test(t)) return 'Ongoing';
		return 'Ongoing';
	}

	private cleanChapterTitle(raw: string, number: number): string {
		const s = String(raw || '').replace(/\s+/g, ' ').trim();
		if (/最初に読む|最新の章を読む/.test(s)) {
			return number > 0 ? `第${number}話` : s;
		}
		const m = s.match(/第\s*(\d+(?:\.\d+)?)\s*話/);
		if (m) return `第${m[1]}話`;
		if (number > 0) return `第${number}話`;
		return s || 'Chapter';
	}

	private parseRecentCards($: cheerio.CheerioAPI, limit = PER_PAGE): Manga[] {
		const out: Manga[] = [];
		const seen = new Set<string>();

		$('.recentCard').each((_, el) => {
			if (out.length >= limit) return;
			const $card = $(el);

			const $main = $card
				.find('a[href*="/manga/"]')
				.filter((_, a) => !/\/chapter-/i.test($(a).attr('href') || ''))
				.first();
			const href = $main.attr('href') || '';
			if (!href) return;

			const id = this.cleanMangaId(href);
			if (!id || seen.has(id)) return;
			seen.add(id);

			let title = (
				$main.attr('title') ||
				$main.find('p').first().text() ||
				$main.find('img').attr('alt') ||
				''
			)
				.replace(/\s+/g, ' ')
				.trim();
			if (!title) return;

			const cover = this.absUrl(this.imgSrc($main.find('img').first()));

			let latestChapter: string | number | undefined;
			const $ch = $card.find('a[href*="/chapter-"]').first();
			const chText = ($ch.attr('title') || $ch.text() || '').trim();
			const n =
				this.parseChapterNumber(chText) ||
				this.parseChapterNumber($ch.attr('href') || '');
			if (n > 0) latestChapter = n;

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type: 'manga',
				status: 'Ongoing',
				latestChapter,
				lang: this.DEFAULT_LANG
			});
		});

		return out;
	}

	private parseSearchGrid($: cheerio.CheerioAPI, limit = PER_PAGE): Manga[] {
		const out: Manga[] = [];
		const seen = new Set<string>();

		$('a[href*="/manga/"]').each((_, el) => {
			if (out.length >= limit) return;
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!href || /\/chapter-/i.test(href)) return;
			if (!$a.find('img').length) return;

			const id = this.cleanMangaId(href);
			if (!id || seen.has(id)) return;
			seen.add(id);

			let title = (
				$a.attr('title') ||
				$a.find('img').attr('alt') ||
				$a.text() ||
				''
			)
				.replace(/\s+/g, ' ')
				.trim();
			title = title.replace(/第\s*\d+(?:\.\d+)?\s*話.*$/u, '').trim();
			if (!title) return;

			const cover = this.absUrl(this.imgSrc($a.find('img').first()));
			const n = this.parseChapterNumber($a.text());
			const latestChapter = n > 0 ? n : undefined;

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type: 'manga',
				status: 'Ongoing',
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
		const path = p <= 1 ? '/' : `/?page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseRecentCards($, PER_PAGE);
	}

	async searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);
		const path = `/search/manga?keyword=${encodeURIComponent(q)}&status=-1&sort=0&page=${page}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const fromGrid = this.parseSearchGrid($, PER_PAGE);
		return fromGrid;
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		const id = this.cleanMangaId(mangaId);
		if (!id.startsWith('/manga/')) {
			throw new Error(`Manga not found: ${mangaId}`);
		}

		const html = await this.fetchHtml(id);
		const $ = cheerio.load(html);

		const pageTitle = ($('title').text() || '').toLowerCase();
		if (!html || html.length < 500 || /404|not found/.test(pageTitle)) {
			throw new Error(`Manga not found: ${id}`);
		}

		let title =
			$('h1').first().text().trim() ||
			$('title').text().split('–')[0]?.split('-')[0]?.trim() ||
			'';
		title = title.replace(/\s+/g, ' ').trim();

		const altCandidate = $('h1')
			.first()
			.parent()
			.find('p.break-words, p.text-lightgray')
			.first()
			.text()
			.trim();
		let description =
			$('meta[name="description"]').attr('content') ||
			$('meta[property="og:description"]').attr('content') ||
			'';
		description = description.replace(/\s+/g, ' ').trim();
		if (altCandidate && !/著者|状態|ブックマーク/.test(altCandidate)) {
			if (altCandidate.length < 80 && altCandidate !== title) {
				description = description
					? `Alt: ${altCandidate}\n\n${description}`
					: `Alt: ${altCandidate}`;
			}
		}

		const cover =
			this.absUrl(
				this.imgSrc(
					$('img[src*="covers/"], img[data-original*="covers/"]').first()
				)
			) ||
			this.absUrl($('meta[property="og:image"]').attr('content') || '') ||
			this.absUrl(this.imgSrc($('img').first()));

		const genres: string[] = [];
		const seenGenre = new Set<string>();
		$('a[href*="genre="]').each((_, el) => {
			const name = $(el).text().trim();
			if (name && name.length < 40 && !seenGenre.has(name)) {
				seenGenre.add(name);
				genres.push(name);
			}
		});

		const bodyText = $('body').text();
		const statusMatch = bodyText.match(/状態\s*[:：]?\s*(連載中|完結|休載)/);
		const status = this.statusFromText(
			statusMatch?.[1] || bodyText.match(/連載中|完結|Ongoing|Completed/i)?.[0] || ''
		);

		const authors: string[] = [];
		const authorBlock = bodyText.match(/著者\s*[:：]\s*([^\n状態]{1,40})/);
		if (authorBlock) {
			const a = authorBlock[1].replace(/状態.*$/, '').trim();
			if (a && !/更新中|不明|unknown|n\/?a/i.test(a)) {
				authors.push(a);
			}
		}

		const chapters: Chapter[] = [];
		const seenCh = new Set<string>();

		$('a[href*="/chapter-"]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!/\/manga\/[^/]+\/chapter-[\d.]+/i.test(href)) return;

			const chId = this.cleanChapterId(href);
			if (!chId || seenCh.has(chId)) return;

			const rawText = ($a.attr('title') || $a.text() || '').replace(/\s+/g, ' ').trim();
			const number =
				this.parseChapterNumber(href) || this.parseChapterNumber(rawText);
			if (number <= 0) return;

			seenCh.add(chId);

			const dateMatch = rawText.match(
				/(\d+\s*年前|\d+\s*ヶ月前|\d+\s*週間前|\d+\s*日前|\d+\s*時間前|\d{4}[-年/]\d{1,2}[-月/]\d{1,2})/
			);

			chapters.push({
				id: chId,
				title: this.cleanChapterTitle(rawText, number),
				number,
				date: dateMatch?.[1],
				lang: this.DEFAULT_LANG
			});
		});

		chapters.sort((a, b) => b.number - a.number);

		const latestChapter = chapters.length > 0 ? chapters[0].number : undefined;

		return {
			id,
			title: title || id,
			cover,
			sourceId: this.id,
			type: 'manga',
			status,
			latestChapter,
			lang: this.DEFAULT_LANG,
			description,
			authors,
			genres,
			chapters
		};
	}

	async resolveMangaIdFromChapter(chapterId: string): Promise<string | null> {
		const id = this.cleanChapterId(chapterId);
		const mangaId = this.cleanMangaId(id);
		if (mangaId.startsWith('/manga/')) return mangaId;
		return null;
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		const path = this.cleanChapterId(chapterId);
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
				/logo|icon|avatar|banner|ads?|pixel|1x1|spacer|favicon|first\.webp/i.test(abs)
			) {
				return;
			}
			seen.add(abs);
			pages.push(abs);
		};

		$('img').each((_, el) => {
			const src = this.imgSrc($(el));
			const lower = src.toLowerCase();
			if (
				lower.includes('fujinavi.site') ||
				lower.includes('chapter_') ||
				lower.includes('chapter-') ||
				lower.includes('chapter/') ||
				lower.includes('covers/')
			) {
				push(src);
			}
		});

		if (pages.length < 2) {
			$('img[src*="http"], img[data-original*="http"], img[data-src*="http"]').each(
				(_, el) => {
					const src = this.imgSrc($(el));
					if (/\.(webp|jpg|jpeg|png)(\?|$)/i.test(src)) push(src);
				}
			);
		}

		pages.sort((a, b) => {
			const ma = a.match(/\/(\d+)\.(?:webp|jpg|jpeg|png)/i);
			const mb = b.match(/\/(\d+)\.(?:webp|jpg|jpeg|png)/i);
			const na = ma ? parseInt(ma[1], 10) : 0;
			const nb = mb ? parseInt(mb[1], 10) : 0;
			return na - nb;
		});

		return pages;
	}
}
