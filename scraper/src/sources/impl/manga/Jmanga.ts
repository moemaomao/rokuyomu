/**
 * JManga (jmanga.gripe) — Japanese raw manga
 * Homepage latest: /latest-updated/ (24 titles)
 * Search: /?q=
 * Series: /read/{slug}-raw/
 * Chapter: /read/{slug}/ja/chapter-{n}-raw/
 */

import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';
import * as cheerio from 'cheerio';
import { fetchWithCf } from '../../../lib/fetchWithCf';

export class JmangaSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: false };
	id = 'jmanga';
	name = 'JManga';
	baseUrl = 'https://jmanga.gripe';

	private readonly PER_PAGE = 24;
	private readonly LIST_LANG = 'ja';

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
		try {
			id = decodeURIComponent(id);
		} catch {
			/* ignore */
		}
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '') || '/';
	}

	private seriesSlugFromPath(path: string): string {
		const id = this.cleanId(path);
		const m = id.match(/^\/read\/([^/]+?)(?:-raw)?(?:\/|$)/i);
		if (!m) return '';
		return m[1].replace(/-raw$/i, '');
	}

	private normalizeTitle(raw: string): string {
		if (!raw) return '';
		return raw
			.trim()
			.replace(/\s+/g, ' ')
			.replace(/\s*[-|]\s*(jmanga|raw manga).*$/i, '')
			.replace(/\s+raw$/i, '')
			.trim();
	}

	private extractCover($el: cheerio.Cheerio<any>): string {
		const img =
			$el.find('img.manga-poster-img').attr('data-src') ||
			$el.find('img.manga-poster-img').attr('src') ||
			$el.find('img[data-src]').attr('data-src') ||
			$el.find('img').attr('src') ||
			'';
		return this.absUrl((img || '').split('?')[0]);
	}

	private parseChapterNumber(text: string, dataNumber?: string): number {
		if (dataNumber != null && String(dataNumber).trim() !== '') {
			const n = parseFloat(String(dataNumber));
			if (Number.isFinite(n)) return n;
		}
		const m =
			String(text).match(
				/(?:第|chap(?:ter)?|ch\.?|episode|ep\.?|話)\s*(\d+(?:\.\d+)?)/i
			) || String(text).match(/(\d+(?:\.\d+)?)/);
		return m ? parseFloat(m[1]) : 0;
	}

	private cleanChapterTitle(number: number): string {
		return `Chapter ${number}`;
	}

	private buildChapterId(seriesSlug: string, number: number | string): string {
		const n = String(number).replace(/^chapter-/i, '');
		return `/read/${seriesSlug}/ja/chapter-${n}-raw`;
	}

	private parseCards($: cheerio.CheerioAPI): Manga[] {
		const mangas: Manga[] = [];
		const seen = new Set<string>();

		$('.item.flw-item, .item.item-spc.flw-item, .flw-item').each((_, el) => {
			const $el = $(el);
			const a =
				$el.find('a.manga-poster').first() ||
				$el.find('h3.manga-name a').first() ||
				$el.find('a[href*="/read/"]').first();

			const href = a.attr('href') || '';
			if (!href || !/\/read\//i.test(href)) return;
			if (/\/chapter-/i.test(href)) return;

			const id = this.cleanId(href);
			if (seen.has(id)) return;
			seen.add(id);

			const rawTitle =
				$el.find('h3.manga-name a').attr('title') ||
				$el.find('h3.manga-name a').text() ||
				$el.find('.manga-name').text() ||
				a.attr('title') ||
				a.find('img').attr('alt') ||
				'';
			const title = this.normalizeTitle(rawTitle);
			if (!title) return;

			let latestChapter: number | undefined;
			$el.find('.fd-list .chapter a, .fdl-item .chapter a, a[href*="/chapter-"]').each(
				(_, ca) => {
					const t = $(ca).text().replace(/\s+/g, ' ').trim();
					const n = this.parseChapterNumber(t);
					if (n && (!latestChapter || n > latestChapter)) latestChapter = n;
				}
			);

			mangas.push({
				id,
				title,
				cover: this.extractCover($el),
				sourceId: this.id,
				type: 'manga',
				status: 'Ongoing',
				lang: this.LIST_LANG,
				latestChapter
			});
		});

		if (mangas.length === 0) {
			$('a[href*="/read/"]').each((_, el) => {
				const href = $(el).attr('href') || '';
				const id = this.cleanId(href);
				if (!/\/read\/[^/]+-raw\/?$/i.test(id) || seen.has(id)) return;
				if (/\/chapter-/i.test(id)) return;
				seen.add(id);

				const title = this.normalizeTitle(
					(($(el).attr('title') || $(el).text()) as string).trim()
				);
				if (title) {
					mangas.push({
						id,
						title,
						cover: '',
						sourceId: this.id,
						type: 'manga',
						status: 'Ongoing',
						lang: this.LIST_LANG
					});
				}
			});
		}

		return mangas;
	}

	protected async fetchHtml(path: string): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl
			}
		});
	}

	async getLatestManga(
		page: number,
		_opts?: { lang?: string; type?: string }
	): Promise<Manga[]> {
		try {
			const p = Math.max(1, Number(page) || 1);
			const path = p <= 1 ? '/latest-updated/' : `/latest-updated/?p=${p}`;

			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);
			const list = this.parseCards($).slice(0, this.PER_PAGE);
			console.log(`[jmanga] latest page=${p} → ${list.length}`);
			return list;
		} catch (e) {
			console.error('[jmanga] getLatestManga', e);
			try {
				const html = await this.fetchHtml('/home/');
				const $ = cheerio.load(html);
				return this.parseCards($).slice(0, this.PER_PAGE);
			} catch {
				return [];
			}
		}
	}

	async searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]> {
		const q = (query || '').trim();
		const page = Math.max(1, opts?.page || 1);
		if (!q) return this.getLatestManga(page, opts);

		try {
			const path =
				page <= 1
					? `/?q=${encodeURIComponent(q)}`
					: `/?q=${encodeURIComponent(q)}&p=${page}`;
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);
			const list = this.parseCards($).slice(0, this.PER_PAGE);
			console.log(`[jmanga] search "${q}" page=${page} → ${list.length}`);
			return list;
		} catch (e) {
			console.error('[jmanga] searchManga', e);
			return [];
		}
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		let path = this.cleanId(mangaId);

		if (/\/chapter-/i.test(path)) {
			const slug = this.seriesSlugFromPath(path);
			path = slug ? `/read/${slug}-raw` : path;
		}

		if (!path.startsWith('/read/')) {
			const slug = path.replace(/^\/+/, '').replace(/-raw\/?$/, '');
			path = `/read/${slug}-raw`;
		}
		if (!/-raw$/i.test(path.replace(/\/+$/, ''))) {
			path = path.replace(/\/+$/, '') + '-raw';
		}
		if (!path.endsWith('/')) path += '/';

		const seriesSlug = this.seriesSlugFromPath(path);
		const seriesId = `/read/${seriesSlug}-raw`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		let title =
			$('.anisc-detail h2.manga-name, h2.manga-name, .manga-name').first().text().trim() ||
			$('meta[property="og:title"]').attr('content') ||
			$('h1').first().text().trim() ||
			seriesSlug;
		title = this.normalizeTitle(title);

		let cover =
			$('.ani_detail-stage img[data-src], .manga-poster img[data-src], img.manga-poster-img')
				.first()
				.attr('data-src') ||
			$('.ani_detail-stage img, .manga-poster img').first().attr('src') ||
			$('meta[property="og:image"]').attr('content') ||
			'';
		cover = this.absUrl((cover || '').split('?')[0]);

		let description =
			$('.description, .description-more, .anisc-detail .description, .sort-desc .description')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[name="description"]').attr('content') ||
			'';

		let status = 'Ongoing';
		let type = 'manga';
		const authors: string[] = [];
		const artists: string[] = [];
		const altTitles: string[] = [];
		let release = '';

		$('.anisc-info .item, .anisc-info-wrap .item').each((_, el) => {
			const $item = $(el);
			const head = ($item.find('.item-head').text() || '')
				.replace(/:/g, '')
				.trim()
				.toLowerCase();
			const nameText = $item.find('.name').text().trim();
			const linkTexts = $item
				.find('a')
				.map((_, a) => $(a).text().trim())
				.get()
				.filter(Boolean);

			if (/地位|status|状態/.test(head)) {
				const val = (nameText || linkTexts.join(' ')).toLowerCase();
				if (/complete|完|end|finish|完結/.test(val)) status = 'Completed';
				else if (val) status = nameText || linkTexts[0] || status;
			} else if (/タイプ|type|種類/.test(head)) {
				if (nameText || linkTexts[0]) type = nameText || linkTexts[0];
			} else if (/著者|author|作者|原作/.test(head)) {
				(linkTexts.length ? linkTexts : nameText ? [nameText] : []).forEach((t) => {
					if (t && !authors.includes(t)) authors.push(t);
				});
			} else if (/artist|作画|イラスト|絵/.test(head)) {
				(linkTexts.length ? linkTexts : nameText ? [nameText] : []).forEach((t) => {
					if (t && !artists.includes(t)) artists.push(t);
				});
			} else if (/別名|alt|alternative|other name|別名タイトル/.test(head)) {
				(linkTexts.length ? linkTexts : nameText ? [nameText] : []).forEach((t) => {
					if (t && !altTitles.includes(t)) altTitles.push(t);
				});
			} else if (/release|公開|発行|year|年/.test(head)) {
				release = nameText || linkTexts[0] || '';
			}
		});

		const allAuthors = [...new Set([...authors, ...artists])];

		const genres: string[] = [];
		$('.genres a, .anisc-detail .genres a, a[href*="/genres/"]').each((_, a) => {
			const t = $(a).text().trim();
			if (t && !genres.includes(t) && t.length < 40) genres.push(t);
		});

		const metaLines: string[] = [];
		if (altTitles.length) metaLines.push(`Alternative: ${altTitles.join(', ')}`);
		if (artists.length && artists.some((a) => !authors.includes(a))) {
			metaLines.push(`Artist: ${artists.join(', ')}`);
		}
		if (release) metaLines.push(`Release: ${release}`);
		if (type && type.toLowerCase() !== 'manga') metaLines.push(`Type: ${type}`);
		if (metaLines.length) {
			description = `${metaLines.join('\n')}\n\n${description}`.trim();
		}

		// Chapters: ONLY from #ja-chaps (never related-manga blocks)
		const chapters: Chapter[] = [];
		const seen = new Set<string>();

		const $list =
			$('#ja-chaps li.chapter-item, #ja-chaps li.reading-item').length > 0
				? $('#ja-chaps li.chapter-item, #ja-chaps li.reading-item')
				: $('#chapters-list ul.lang-chapters#ja-chaps li, #chapters-list #ja-chaps li');

		$list.each((_, el) => {
			const $li = $(el);
			const $a = $li.find('a.item-link, a[href*="/chapter-"]').first();
			const href = $a.attr('href') || '';
			if (!href || !/\/chapter-/i.test(href)) return;

			const hrefId = this.cleanId(href);
			const hrefSlug = this.seriesSlugFromPath(hrefId);

			if (seriesSlug && hrefSlug && hrefSlug !== seriesSlug) return;

			const dataNumber = $li.attr('data-number') || $a.attr('data-number') || '';
			const rawLabel =
				$a.find('.name strong').text().trim() ||
				$a.find('.name').text().trim() ||
				$a.attr('title') ||
				$a.text().replace(/\s+/g, ' ').trim();

			const number =
				this.parseChapterNumber(rawLabel, dataNumber) || chapters.length + 1;

			const id = this.buildChapterId(seriesSlug || hrefSlug, number);
			if (seen.has(id)) return;
			seen.add(id);

			const date =
				$li.find('time').attr('datetime')?.slice(0, 10) ||
				$li.find('.chapter-date, .date, .time').text().trim() ||
				undefined;

			chapters.push({
				id,
				title: this.cleanChapterTitle(number),
				number,
				date: date || undefined,
				lang: this.LIST_LANG
			});
		});

		chapters.sort((a, b) => (b.number || 0) - (a.number || 0));

		return {
			id: seriesId,
			sourceId: this.id,
			title,
			cover,
			description,
			authors: allAuthors,
			genres,
			status,
			type: 'manga',
			lang: this.LIST_LANG,
			chapters,
			latestChapter: chapters.length ? chapters[0].number : undefined
		};
	}

	private collectImages($: cheerio.CheerioAPI): string[] {
		const images: string[] = [];
		const seen = new Set<string>();

		$(
			'img.image-vertical, img.lazyload[data-src], .container-reader-chapter img, #chapter-images img, .reading-content img, #vertical-content img'
		).each((_, img) => {
			const src =
				$(img).attr('data-src') ||
				$(img).attr('data-original') ||
				$(img).attr('data-lazy-src') ||
				$(img).attr('src') ||
				'';
			if (!src || src.startsWith('data:')) return;
			const url = this.absUrl(src.split('?')[0]);
			if (
				!url ||
				seen.has(url) ||
				/logo|icon|avatar|spinner|placeholder|ads|banner|bullion|gif;base64/i.test(url)
			) {
				return;
			}

			if (
				!/freeimgmg|view47|\/files\/|\.(jpe?g|png|webp|gif)(\?|$)/i.test(url) &&
				!/sv\d+\./i.test(url)
			) {
				return;
			}
			seen.add(url);
			images.push(url);
		});

		return images;
	}

	private expandSequentialPages(images: string[], html: string): string[] {
		if (images.length !== 1) return images;

		const maxMatch = html.match(/let\s+manga\s*=\s*\{[\s\S]*?max\s*:\s*(\d+)/);
		const max = maxMatch ? parseInt(maxMatch[1], 10) : 0;
		if (!max || max <= 1) return images;

		const base = images[0];
		const m = base.match(/^(https?:\/\/.+\/)(\d+)(\.(?:jpe?g|png|webp|gif))?$/i);
		if (!m) return images;

		const prefix = m[1];
		const ext = m[3] || '';
		const out: string[] = [];
		for (let i = 1; i <= max; i++) {
			out.push(`${prefix}${i}${ext}`);
		}
		return out;
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		let path = this.cleanId(chapterId);
		if (!path.endsWith('/')) path += '/';

		try {
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);

			let images = this.collectImages($);

			if (images.length <= 1) {
				const chapterNum =
					path.match(/chapter-([\d.]+)/i)?.[1] ||
					$('script')
						.text()
						.match(/name:\s*'([\d.]+)'/)?.[1] ||
					'';

				const seriesSlug = this.seriesSlugFromPath(path);
				let chapterDataId = '';

				$('#ja-chaps li.chapter-item, #ja-chaps li.reading-item, li.chapter-item').each(
					(_, el) => {
						if (chapterDataId) return;
						const $li = $(el);
						const num = $li.attr('data-number') || '';
						const href = $li.find('a').attr('href') || '';
						const hrefSlug = this.seriesSlugFromPath(href);
						if (seriesSlug && hrefSlug && hrefSlug !== seriesSlug) return;
						if (
							(chapterNum && num === chapterNum) ||
							(chapterNum && href.includes(`chapter-${chapterNum}`))
						) {
							chapterDataId = $li.attr('data-id') || '';
						}
					}
				);

				if (chapterDataId) {
					try {
						const json = await this.fetchJson<{ status?: number; html?: string }>(
							`/json/chapter?mode=vertical&id=${chapterDataId}`
						);
						if (json?.html) {
							const $json = cheerio.load(json.html);
							const fromJson = this.collectImages($json);
							if (fromJson.length > images.length) {
								images = fromJson;
							}
						}
					} catch (e) {
						console.warn('[jmanga] chapter data-id json failed', e);
					}
				}
			}

			images = this.expandSequentialPages(images, html);

			console.log(`[jmanga] ${images.length} pages → ${path}`);
			return images;
		} catch (e) {
			console.error('[jmanga] getChapterPages failed', path, e);
			return [];
		}
	}
}

export default JmangaSource;
