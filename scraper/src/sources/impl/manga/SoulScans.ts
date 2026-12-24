/**
 * Soul Scans ID adapter (v1 / img API)
 *
 * List/Latest : GET /api/comic/home-sections?sections=latest_projects&projectLimit=
 * Search      : GET /api/search?q=&page=&limit=
 * Detail      : GET /api/series/comic/{slug}
 *               → units[] (semua chapter sekaligus)
 * Pages       : GET /api/series/comic/{slug}/chapter/{chapterSlug}
 *               → chapter.pages[].image_url
 *
 * ID format:
 *   manga   : "/comic/{slug}"
 *   chapter : "/comic/{slug}/chapter/{chapterSlug}"
 *
 * Bahasa default: Indonesian
 * Source list diambil dari section "Latest Project"
 */

import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';

export class SoulScansSource extends BaseSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'soulscans';
	name = 'Soul Scans';
	baseUrl = 'https://v1.soulscans.org';

	private readonly apiBase = 'https://img.soulscans.org';
	private readonly PER_PAGE = 24;
	private readonly DEFAULT_LANG = 'id';

	// ── HTTP ─────────────────────────────────────────────────────────────────

	private async apiGet<T = any>(
		path: string,
		params?: Record<string, string | number | boolean | undefined | null>
	): Promise<T> {
		const url = new URL(
			path.startsWith('http') ? path : `${this.apiBase}${path}`
		);

		if (params) {
			for (const [key, val] of Object.entries(params)) {
				if (val === undefined || val === null || val === '') continue;
				url.searchParams.set(key, String(val));
			}
		}

		const headers: Record<string, string> = {
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
			Accept: 'application/json, text/plain, */*',
			'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
			Origin: this.baseUrl,
			Referer: `${this.baseUrl}/`,
			'Cache-Control': 'no-cache'
		};

		const maxAttempts = 3;
		let lastErr: unknown;

		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				const res = await fetch(url.toString(), { headers });
				const text = await res.text();
				const trimmed = text.trim();

				if (
					trimmed.startsWith('<') ||
					trimmed.toLowerCase().includes('<!doctype')
				) {
					console.error(
						`[soulscans] HTML response attempt=${attempt}`,
						url.pathname,
						trimmed.slice(0, 120)
					);
					lastErr = new Error('SoulScans blocked: response is HTML, not JSON');
					await new Promise((r) => setTimeout(r, 400 * attempt));
					continue;
				}

				if (!res.ok) {
					console.error(
						`[soulscans] HTTP ${res.status} ${url.pathname}`,
						trimmed.slice(0, 300)
					);
					if (res.status === 429 || res.status === 503) {
						lastErr = new Error(`SoulScans HTTP ${res.status}`);
						await new Promise((r) => setTimeout(r, 600 * attempt));
						continue;
					}
					throw new Error(`SoulScans HTTP ${res.status}`);
				}

				try {
					return JSON.parse(trimmed) as T;
				} catch {
					console.error('[soulscans] invalid JSON', trimmed.slice(0, 200));
					throw new Error('SoulScans invalid JSON');
				}
			} catch (e) {
				lastErr = e;
				if (attempt < maxAttempts) {
					await new Promise((r) => setTimeout(r, 400 * attempt));
					continue;
				}
			}
		}

		throw lastErr instanceof Error
			? lastErr
			: new Error('SoulScans request failed');
	}

	// ── Helpers ──────────────────────────────────────────────────────────────

	private toMangaId(slug: string): string {
		const s = String(slug || '')
			.replace(/^\/+|\/+$/g, '')
			.replace(/^comic\//i, '');
		return `/comic/${s}`;
	}

	private extractSlug(mangaId: string): string {
		const parts = String(mangaId)
			.replace(/^\/+/, '')
			.split('/')
			.filter(Boolean);
		if (parts[0]?.toLowerCase() === 'comic' && parts[1]) return parts[1];
		return parts[0] || '';
	}

	private toChapterId(seriesSlug: string, chapterSlug: string): string {
		return `/comic/${seriesSlug}/chapter/${chapterSlug}`;
	}

	private extractChapterParts(chapterId: string): {
		seriesSlug: string;
		chapterSlug: string;
	} {
		const s = String(chapterId).replace(/^\/+/, '');
		const m = s.match(/^comic\/([^/]+)\/chapter\/(.+)$/i);
		if (m) return { seriesSlug: m[1], chapterSlug: m[2] };
		const parts = s.split('/').filter(Boolean);
		return {
			seriesSlug: parts[0] === 'comic' ? parts[1] || '' : parts[0] || '',
			chapterSlug: parts[parts.length - 1] || ''
		};
	}

	private mapStatus(status?: string | null): string {
		const s = String(status || '').toUpperCase();
		if (s === 'COMPLETED' || s === 'COMPLETE' || s === 'SELESAI')
			return 'Completed';
		if (s === 'HIATUS') return 'Hiatus';
		if (s === 'CANCELLED' || s === 'DROPPED') return 'Cancelled';
		return 'Ongoing';
	}

	private mapType(subtype?: string | null): string {
		const t = String(subtype || '').toUpperCase();
		if (t === 'MANHWA') return 'manhwa';
		if (t === 'MANHUA') return 'manhua';
		if (t === 'MANGA') return 'manga';
		return 'manhua';
	}

	private formatDate(iso?: string | null): string {
		if (!iso) return '';
		try {
			return new Date(iso).toISOString().slice(0, 10);
		} catch {
			return String(iso).slice(0, 10);
		}
	}

	private parseChapterNumber(raw: unknown): number {
		const n = parseFloat(String(raw ?? ''));
		return Number.isFinite(n) ? n : NaN;
	}

	/** 130.00 → "130" | 12.50 → "12.5" */
	private formatChapterNum(n: number): string {
		if (Number.isInteger(n)) return String(n);
		return String(n)
			.replace(/\.0+$/, '')
			.replace(/(\.\d*?)0+$/, '$1');
	}

	/**
	 * true kalau title layak ditampilkan.
	 * false untuk slug jelek ala admin: "130_infinite_evolution"
	 */
	private isCleanChapterTitle(title: string, num: number): boolean {
		if (!title) return false;
		const t = title.trim();

		// mirip slug / filename
		if (/[_/\\]/.test(t)) return false;
		if (/^\d+[_.-]/.test(t)) return false;
		if (t.length > 60) return false;

		// "Chapter 12" / "Ch.12" / murni angka → OK
		if (/^(chapter|chap|ch\.?)\s*\d+/i.test(t)) return true;
		if (/^\d+(\.\d+)?$/.test(t)) return true;

		// title khusus (Prologue, Extra, dll) → biarkan
		const hasLetter = /[a-zA-Z\u00C0-\u024F]/.test(t);
		if (hasLetter && !t.toLowerCase().includes(String(Math.floor(num)))) {
			return true;
		}

		return false;
	}

	private mapListFromProject(item: any): Manga | null {
		const slug = item?.series_slug || item?.slug;
		const title = String(item?.series_title || item?.title || '').trim();
		if (!slug || !title) return null;

		const chs = Array.isArray(item?.chapters) ? item.chapters : [];
		const latestRaw = chs[0]?.number;
		const latestNum = this.parseChapterNumber(latestRaw);
		const latestChapter = Number.isFinite(latestNum)
			? this.formatChapterNum(latestNum)
			: latestRaw != null
				? String(latestRaw).replace(/\.00$/, '')
				: undefined;

		return {
			id: this.toMangaId(slug),
			sourceId: this.id,
			title,
			cover: item?.poster_image_url || '',
			type: this.mapType(item?.series_comic_type || item?.comic_subtype),
			status: this.mapStatus(item?.series_status || item?.status),
			latestChapter,
			lang: this.DEFAULT_LANG
		} as Manga & { lang?: string };
	}

	private mapListFromSearch(item: any): Manga | null {
		const slug = item?.slug;
		const title = String(item?.title || '').trim();
		if (!slug || !title) return null;

		return {
			id: this.toMangaId(slug),
			sourceId: this.id,
			title,
			cover: item?.poster_image_url || '',
			type: this.mapType(item?.comic_subtype),
			status: this.mapStatus(item?.comic_status || item?.series_status),
			lang: this.DEFAULT_LANG
		} as Manga & { lang?: string };
	}

	// ── Catalog ──────────────────────────────────────────────────────────────

	async getLatestManga(
		page: number,
		_opts?: { lang?: string; type?: string }
	): Promise<Manga[]> {
		const p = Math.max(1, Number(page) || 1);
		const fetchLimit = Math.min(200, p * this.PER_PAGE + this.PER_PAGE);

		try {
			const data = await this.apiGet<{
				latest_projects?: any[];
			}>('/api/comic/home-sections', {
				sections: 'latest_projects',
				projectLimit: fetchLimit
			});

			const rows = Array.isArray(data?.latest_projects)
				? data.latest_projects
				: [];
			const seen = new Set<string>();
			const list: Manga[] = [];

			for (const it of rows) {
				const m = this.mapListFromProject(it);
				if (!m || seen.has(m.id)) continue;
				seen.add(m.id);
				list.push(m);
			}

			const start = (p - 1) * this.PER_PAGE;
			const pageList = list.slice(start, start + this.PER_PAGE);

			console.log(
				`[soulscans] latest (projects) page=${p} → ${pageList.length} (pool=${list.length})`
			);
			return pageList;
		} catch (e) {
			console.error('[soulscans] getLatestManga', e);
			return [];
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
			const data = await this.apiGet<{
				data?: any[];
				page?: number;
				total?: number;
			}>('/api/search', {
				q,
				page,
				limit: this.PER_PAGE
			});

			const rows = Array.isArray(data?.data) ? data.data : [];
			const list = rows
				.map((it) => this.mapListFromSearch(it))
				.filter(Boolean) as Manga[];

			console.log(`[soulscans] search "${q}" page=${page} → ${list.length}`);
			return list;
		} catch (e) {
			console.error('[soulscans] searchManga', e);
			return [];
		}
	}

	// ── Details ──────────────────────────────────────────────────────────────

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		const slug = this.extractSlug(mangaId);
		if (!slug) throw new Error(`Invalid soulscans id: ${mangaId}`);

		const data = await this.apiGet<any>(
			`/api/series/comic/${encodeURIComponent(slug)}`
		);
		if (!data?.id && !data?.slug) {
			throw new Error(`Manga not found: ${slug}`);
		}

		const title = String(data.title || slug).trim();
		const cover = data.poster_image_url || '';
		const status = this.mapStatus(data.comic_status || data.series_status);
		const type = this.mapType(data.comic_subtype);
		const synopsis = String(data.synopsis || '')
			.replace(/\s+/g, ' ')
			.trim();

		const authors: string[] = [];
		for (const name of [data.author_name, data.artist_name]) {
			const n = String(name || '').trim();
			if (n && n !== '-' && !authors.includes(n)) authors.push(n);
		}

		const genres: string[] = [];
		for (const g of data.genres || []) {
			const name = String(g?.name || g || '').trim();
			if (name && name.length < 40 && !genres.includes(name)) genres.push(name);
		}

		const alt =
			typeof data.alternative_titles === 'string'
				? data.alternative_titles.trim()
				: Array.isArray(data.alternative_titles)
					? data.alternative_titles.filter(Boolean).join(' · ')
					: '';

		// Chapters: semua ada di units[]
		const chapters: Chapter[] = [];
		const seen = new Set<string>();
		const units = Array.isArray(data.units) ? data.units : [];

		for (const u of units) {
			const chSlug = String(u?.slug || '').trim();
			if (!chSlug || seen.has(chSlug)) continue;
			seen.add(chSlug);

			const number = this.parseChapterNumber(u?.number ?? u?.sort_number);
			const num = Number.isFinite(number) ? number : chapters.length + 1;

			// Title API sering slug jelek → fallback "Chapter {n}"
			const rawTitle = String(u?.title || '').trim();
			const chTitle = this.isCleanChapterTitle(rawTitle, num)
				? rawTitle
				: `Chapter ${this.formatChapterNum(num)}`;

			chapters.push({
				id: this.toChapterId(slug, chSlug),
				title: chTitle,
				number: num,
				date: this.formatDate(u?.created_at)
			});
		}

		chapters.sort((a, b) => (b.number || 0) - (a.number || 0));
		const latestChapter =
			chapters[0]?.number != null
				? this.formatChapterNum(chapters[0].number)
				: undefined;

		const rating =
			data.rating_average != null && !Number.isNaN(Number(data.rating_average))
				? Number(data.rating_average).toFixed(1)
				: null;

		const metaLines = [
			alt && `Alternative: ${alt}`,
			rating && Number(rating) > 0 && `Rating: ${rating}`,
			authors[0] && `Author: ${authors.join(' · ')}`,
			`Language: Indonesian`,
			data.release_year && `Year: ${data.release_year}`,
			`Type: ${type}`
		].filter(Boolean);

		const description = [...metaLines, synopsis].filter(Boolean).join('\n');

		console.log(`[soulscans] details ${slug} → ch=${chapters.length}`);

		return {
			id: this.toMangaId(slug),
			sourceId: this.id,
			title,
			cover,
			type,
			status,
			description,
			authors,
			genres,
			chapters,
			latestChapter
		};
	}

	// ── Pages ────────────────────────────────────────────────────────────────

	async getChapterPages(chapterId: string): Promise<string[]> {
		const { seriesSlug, chapterSlug } = this.extractChapterParts(chapterId);
		if (!seriesSlug || !chapterSlug) {
			console.error('[soulscans] getChapterPages bad id:', chapterId);
			return [];
		}

		try {
			const data = await this.apiGet<{
				chapter?: {
					pages?: Array<{ image_url?: string; page_number?: number }>;
				};
			}>(
				`/api/series/comic/${encodeURIComponent(seriesSlug)}/chapter/${encodeURIComponent(chapterSlug)}`
			);

			const pages = Array.isArray(data?.chapter?.pages)
				? data.chapter.pages
				: [];

			const urls = pages
				.slice()
				.sort(
					(a, b) =>
						(Number(a.page_number) || 0) - (Number(b.page_number) || 0)
				)
				.map((p) => String(p.image_url || '').trim())
				.filter((u) => /^https?:\/\//i.test(u));

			console.log(
				`[soulscans] ${urls.length} pages → ${seriesSlug}/${chapterSlug}`
			);
			return urls;
		} catch (e) {
			console.error(
				'[soulscans] getChapterPages failed',
				seriesSlug,
				chapterSlug,
				e
			);
			return [];
		}
	}
}