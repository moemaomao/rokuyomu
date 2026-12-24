/**
 * momon:GA (momon-ga.la) — JP adult doujin / magazine galleries
 *
 * WordPress theme `momonGA`. Each post is a single gallery (images on the post page).
 *
 * - Homepage / latest : /fanzine/  (+ /fanzine/page/{n}/)
 * - Also accepts      : /magazine/mo{id}/ detail URLs
 * - Search            : /?s={query}  ·  /page/{n}/?s={query}
 * - Detail + pages    : /fanzine/mo{id}/ or /magazine/mo{id}/
 * - Single-chapter model (chapter id === manga id path)
 *
 * Uses fetchWithCf via BaseSource.fetchHtml
 */

import * as cheerio from 'cheerio';
import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';
import { fetchWithCf } from '../../../lib/fetchWithCf';

const PER_PAGE = 24;

export class MomongaSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: true };
	id = 'momonga';
	name = 'momon:GA';
	baseUrl = 'https://momon-ga.la';

	private readonly DEFAULT_LANG = 'ja';

	protected override async fetchHtml(path: string): Promise<string> {
		const url = path.startsWith('http')
			? path
			: `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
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
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('src') ||
			''
		).trim();
	}

	/** Normalize to /fanzine/mo123 or /magazine/mo123 */
	private cleanId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				const u = new URL(id);
				id = u.pathname;
			} catch {
				/* ignore */
			}
		}
		id = id.split('?')[0].split('#')[0].replace(/\/+$/, '');
		const m = id.match(/\/(fanzine|magazine)\/(mo\d+)/i);
		if (m) return `/${m[1].toLowerCase()}/${m[2].toLowerCase()}`;
		const bare = id.match(/(mo\d+)/i);
		if (bare) return `/fanzine/${bare[1].toLowerCase()}`;
		if (!id.startsWith('/')) id = `/${id}`;
		return id || '/';
	}

	/** Numeric gallery id from path (mo4414550 → 4414550) */
	private galleryNumericId(mangaId: string): string {
		const m = String(mangaId).match(/mo(\d+)/i);
		return m ? m[1] : '';
	}

	private statusFromTitle(title: string): string {
		const t = title || '';
		if (/\[進行中\]|進行中/.test(t)) return 'Ongoing';
		if (/完結|completed/i.test(t)) return 'Completed';
		return 'Completed';
	}

	private parseMangaCards($: cheerio.CheerioAPI, limit = PER_PAGE): Manga[] {
		const out: Manga[] = [];
		const seen = new Set<string>();

		$('a[href*="/fanzine/mo"], a[href*="/magazine/mo"]').each((_, el) => {
			if (out.length >= limit) return;

			const $a = $(el);
			const href = $a.attr('href') || '';
			if (!/\/(fanzine|magazine)\/mo\d+/i.test(href)) return;

			const id = this.cleanId(href);
			if (!id || seen.has(id)) return;

			// Prefer cards that have a cover image (skip bare text links in sidebars)
			const $img = $a.find('img').first();
			if (!$img.length) return;

			seen.add(id);

			let title =
				$a.find('span').first().text().trim() ||
				$img.attr('alt') ||
				$a.attr('title') ||
				'';
			// Strip leading like-count prefix "37+" that sometimes lands in text
			title = title
				.replace(/^\d+\+\s*/, '')
				.replace(/\s+/g, ' ')
				.trim();
			if (!title || title.length < 1) return;

			const cover = this.absUrl(this.imgSrc($img));
			const status = this.statusFromTitle(title);

			// Page-count badge not on list; use 1 chapter model → latestChapter = 1
			// If title has (11-18) style range, ignore for badge
			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type: 'manga',
				status,
				latestChapter: 1,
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
		// Main chronological stream = 同人誌 listing
		const path = p <= 1 ? '/fanzine/' : `/fanzine/page/${p}/`;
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
		const enc = encodeURIComponent(q);
		const path =
			page <= 1 ? `/?s=${enc}` : `/page/${page}/?s=${enc}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseMangaCards($, PER_PAGE);
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		const id = this.cleanId(mangaId);
		if (!/\/(fanzine|magazine)\/mo\d+/i.test(id)) {
			throw new Error(`Manga not found: ${mangaId}`);
		}

		const html = await this.fetchHtml(id);
		const $ = cheerio.load(html);

		const pageTitle = ($('title').text() || '').toLowerCase();
		if (
			!html ||
			html.length < 500 ||
			/404|not found|見つかりません/i.test(pageTitle)
		) {
			throw new Error(`Manga not found: ${id}`);
		}

		let title =
			$('h1').first().text().trim() ||
			$('title').text().split('-')[0]?.trim() ||
			'';
		title = title.replace(/\s+/g, ' ').trim();
		if (!title) title = id;

		const numericId = this.galleryNumericId(id);

		// Cover = first gallery image
		let cover = '';
		if (numericId) {
			const $first = $(`img[src*="galleries/${numericId}/"]`).first();
			cover = this.absUrl(this.imgSrc($first));
		}
		if (!cover) {
			cover =
				this.absUrl($('meta[property="og:image"]').attr('content') || '') ||
				this.absUrl(this.imgSrc($('img').first()));
		}

		const description =
			($('meta[name="description"]').attr('content') || '')
				.replace(/\s+/g, ' ')
				.trim() || '';

		// Metadata tables: パロディ / サークル / 作者 / キャラクター / 内容
		const authors: string[] = [];
		const genres: string[] = [];
		const seenAuthor = new Set<string>();
		const seenGenre = new Set<string>();

		const pushAuthor = (name: string) => {
			const n = name.trim();
			if (!n || seenAuthor.has(n)) return;
			seenAuthor.add(n);
			authors.push(n);
		};
		const pushGenre = (name: string) => {
			const n = name.trim();
			if (!n || n.length > 40 || seenGenre.has(n)) return;
			seenGenre.add(n);
			genres.push(n);
		};

		$('.post-tag-table').each((_, el) => {
			const $row = $(el);
			const label = $row.find('.post-tag-title').first().text().trim();
			const names = $row
				.find('.post-tags a, a[rel="tag"]')
				.map((_, a) => $(a).text().trim())
				.get()
				.filter(Boolean);

			if (/作者|artist|author|cartoonist/i.test(label)) {
				for (const n of names) pushAuthor(n);
			} else if (/サークル|group|circle/i.test(label)) {
				// Circle often treated as author/group
				for (const n of names) pushAuthor(n);
			} else {
				// パロディ / キャラクター / 内容 → genres
				for (const n of names) pushGenre(n);
			}
		});

		// Fallback: cartoonist / group / tag links anywhere in main area
		if (authors.length === 0) {
			$('a[href*="/cartoonist/"]').each((_, el) => {
				pushAuthor($(el).text().trim());
			});
			$('a[href*="/group/"]').each((_, el) => {
				pushAuthor($(el).text().trim());
			});
		}

		const status = this.statusFromTitle(title);

		// Single-chapter gallery: one chapter, pages loaded in getChapterPages
		const pageCount = numericId
			? $(`img[src*="galleries/${numericId}/"]`).length
			: 0;

		const chapters: Chapter[] = [
			{
				id,
				title: pageCount > 0 ? `${pageCount} pages` : 'Read',
				number: 1,
				lang: this.DEFAULT_LANG
			}
		];

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: 'manga',
			status,
			latestChapter: 1,
			lang: this.DEFAULT_LANG,
			description,
			authors,
			genres,
			chapters
		};
	}

	/**
	 * Chapter id is the same path as the manga (/fanzine/mo… or /magazine/mo…).
	 */
	async resolveMangaIdFromChapter(chapterId: string): Promise<string | null> {
		const id = this.cleanId(chapterId);
		if (/\/(fanzine|magazine)\/mo\d+/i.test(id)) return id;
		return null;
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		const id = this.cleanId(chapterId);
		const numericId = this.galleryNumericId(id);
		if (!numericId) return [];

		const html = await this.fetchHtml(id);
		const $ = cheerio.load(html);

		const pages: string[] = [];
		const seen = new Set<string>();

		// Only images belonging to this gallery id (skip related posts)
		$(`img[src*="galleries/${numericId}/"], img[data-src*="galleries/${numericId}/"]`).each(
			(_, el) => {
				const src = this.absUrl(this.imgSrc($(el)));
				if (!src || seen.has(src)) return;
				if (/logo|icon|avatar|banner|ads?|pixel|favicon/i.test(src)) return;
				seen.add(src);
				pages.push(src);
			}
		);

		// Sort by trailing /N.webp page number when possible
		pages.sort((a, b) => {
			const na = parseInt(a.match(/\/(\d+)\.(webp|jpg|jpeg|png)/i)?.[1] || '0', 10);
			const nb = parseInt(b.match(/\/(\d+)\.(webp|jpg|jpeg|png)/i)?.[1] || '0', 10);
			return na - nb;
		});

		return pages;
	}
}
