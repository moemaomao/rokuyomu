/**
 * Mangaraw UK (mangaraw.co.uk) — Japanese manga raw (API-driven SPA)
 *
 * Site is a Vite SPA; data comes from https://api.mangarw.com
 *
 * - Homepage / latest : GET /api/v1/home/updated?limit=24
 * - Pagination        : GET /api/v1/browse/?sort=latest&page={n}&limit=24
 * - Search            : GET /api/v1/search/?keyword={q}
 * - Detail            : GET /api/v1/manga/{id}
 * - Chapters          : GET /api/v1/manga/{id}/chapters
 * - Chapter pages     : GET /api/v1/chapter/{id}  → content[] (selfhosted / hotlink / external)
 *
 * Uses fetchWithCf via BaseSource / direct import for API JSON.
 */

import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';
import { fetchWithCf } from '../../../lib/fetchWithCf';

const PER_PAGE = 24;
const API_BASE = 'https://api.mangarw.com';

type ApiListItem = {
	id: number | string;
	title?: string;
	image?: string;
	status?: string;
	updatedAt?: string;
	latestChapter?: { id?: number | string; title?: string } | null;
};

type ApiMangaDetail = {
	id: number | string;
	title?: string;
	alternative?: string;
	description?: string;
	image?: string;
	status?: string;
	isAdult?: boolean;
	createdAt?: string;
	updatedAt?: string;
	genres?: Array<{ id?: number; name?: string } | string>;
	tags?: Array<{ id?: number; name?: string } | string>;
	views?: number;
	bookmarkCount?: number;
	chapterCount?: number;
	authors?: Array<{ name?: string } | string>;
	artists?: Array<{ name?: string } | string>;
	author?: string;
	artist?: string;
};

type ApiChapterListItem = {
	id: number | string;
	title?: string;
	index?: number;
	createdAt?: string;
	isLocked?: boolean;
	locked?: boolean;
	isPremium?: boolean;
	isPaid?: boolean;
	isFree?: boolean;
	premium?: boolean;
	paid?: boolean;
};

type ApiChapterContent =
	| { type: 'selfhosted'; data: { from: number; to: number; url: string } }
	| { type: 'hotlink'; data: string[] }
	| { type: 'external'; data: string[] }
	| { type: string; data: unknown };

type ApiChapterDetail = {
	id: number | string;
	title?: string;
	mangaId?: number | string;
	manga?: { id?: number | string; title?: string; image?: string };
	storageUrl?: string;
	content?: ApiChapterContent[];
	isLocked?: boolean;
	locked?: boolean;
};

export class MangarawUkSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: false };
	id = 'mangarawuk';
	name = 'Mangaraw UK';
	baseUrl = 'https://mangaraw.co.uk';

	private readonly DEFAULT_LANG = 'ja';

	protected override async fetchHtml(path: string): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl,
				'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
			}
		});
	}

	private async fetchApiJson<T>(apiPath: string): Promise<T> {
		const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
		const url = `${API_BASE}${path}`;
		const res = await fetchWithCf(url, {
			headers: {
				...this.headers,
				Accept: 'application/json',
				Referer: this.baseUrl,
				Origin: this.baseUrl,
				'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
			}
		});

		const text = typeof res === 'string' ? res : String(res);
		try {
			return JSON.parse(text) as T;
		} catch {
			throw new Error(`Invalid JSON from ${url}`);
		}
	}

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private mangaId(raw: string | number): string {
		const s = String(raw ?? '').trim();
		if (!s) return '';
		if (/^\d+$/.test(s)) return s;
		const m = s.match(/\/manga\/(\d+)/i) || s.match(/(\d+)/);
		return m ? m[1] : s.replace(/^\/+/, '');
	}

	private chapterId(raw: string | number): string {
		const s = String(raw ?? '').trim();
		if (!s) return '';
		if (/^\d+$/.test(s)) return s;
		const m =
			s.match(/\/chapter\/(\d+)/i) ||
			s.match(/[?&]id=(\d+)/i) ||
			s.match(/(\d+)/);
		return m ? m[1] : s.replace(/^\/+/, '');
	}

	private statusFromText(text: string): string {
		const t = (text || '').toLowerCase();
		if (/完結|completed|complete|finished/.test(t)) return 'Completed';
		if (/cancelled|canceled|dropped|axed/.test(t)) return 'Cancelled';
		if (/hiatus|休載/.test(t)) return 'Hiatus';
		if (/進行中|ongoing|serializing|連載/.test(t)) return 'Ongoing';
		return 'Ongoing';
	}

	private parseChapterNumber(text: string, fallbackIndex?: number): number {
		const s = String(text || '');
		const m =
			s.match(/第\s*(\d+(?:\.\d+)?)\s*話/) ||
			s.match(/chapter[\s_-]*(\d+(?:\.\d+)?)/i) ||
			s.match(/\bch\.?\s*(\d+(?:\.\d+)?)/i) ||
			s.match(/(\d+(?:\.\d+)?)/);
		if (m) return parseFloat(m[1]);
		if (fallbackIndex != null && Number.isFinite(fallbackIndex)) return Number(fallbackIndex);
		return 0;
	}

	private cleanChapterTitle(rawTitle: string, number: number): string {
		let t = String(rawTitle || '').replace(/\s+/g, ' ').trim();
		t = t.replace(/^.*?第\s*(\d+(?:\.\d+)?)\s*話.*$/u, '第$1話');
		if (/第\s*\d+(?:\.\d+)?\s*話/.test(t)) {
			const m = t.match(/第\s*(\d+(?:\.\d+)?)\s*話/);
			return m ? `第${m[1]}話` : t;
		}
		if (number > 0) return `第${number}話`;
		return t || (number > 0 ? `第${number}話` : 'Chapter');
	}

	private isChapterLocked(ch: ApiChapterListItem | ApiChapterDetail | Record<string, unknown>): boolean {
		const o = ch as Record<string, unknown>;
		if (o.isLocked === true || o.locked === true) return true;
		if (o.isPremium === true || o.premium === true) return true;
		if (o.isPaid === true || o.paid === true) return true;
		if (o.isFree === false) return true;
		return false;
	}

	private mapListItem(item: ApiListItem): Manga | null {
		const id = this.mangaId(item.id);
		if (!id) return null;
		const title = String(item.title || '').replace(/\s+/g, ' ').trim();
		if (!title) return null;

		let latestChapter: string | number | undefined;
		const lcTitle = item.latestChapter?.title || '';
		const n = this.parseChapterNumber(lcTitle);
		if (n > 0) latestChapter = n;

		return {
			id,
			title,
			cover: this.absUrl(String(item.image || '')),
			sourceId: this.id,
			type: 'manga',
			status: this.statusFromText(String(item.status || 'ongoing')),
			latestChapter,
			lang: this.DEFAULT_LANG
		};
	}

	private buildPagesFromContent(
		content: ApiChapterContent[] | undefined,
		storageUrl?: string
	): string[] {
		if (!Array.isArray(content) || content.length === 0) return [];

		const base = (storageUrl || '').replace(/\/+$/, '');
		const pages: string[] = [];
		const seen = new Set<string>();

		const push = (src: string) => {
			if (!src) return;
			let abs = src;
			if (!/^https?:\/\//i.test(abs)) {
				if (abs.startsWith('//')) abs = `https:${abs}`;
				else if (base) abs = `${base}${abs.startsWith('/') ? '' : '/'}${abs}`;
				else abs = this.absUrl(abs);
			}
			if (seen.has(abs)) return;
			if (/logo|icon|avatar|banner|ads?|pixel|1x1|spacer|favicon/i.test(abs)) return;
			seen.add(abs);
			pages.push(abs);
		};

		for (const block of content) {
			if (!block || typeof block !== 'object') continue;
			const type = String((block as { type?: string }).type || '');
			const data = (block as { data?: unknown }).data;

			if (type === 'selfhosted' && data && typeof data === 'object') {
				const d = data as { from?: number; to?: number; url?: string };
				const template = String(d.url || '');
				const from = Number(d.from ?? 0);
				const to = Number(d.to ?? from);
				if (!template) continue;
				const start = Number.isFinite(from) ? from : 0;
				const end = Number.isFinite(to) ? to : start;
				for (let i = start; i <= end; i++) {
					push(template.replace('{page}', String(i)));
				}
				continue;
			}

			if ((type === 'hotlink' || type === 'external') && Array.isArray(data)) {
				for (const u of data) push(String(u || ''));
				continue;
			}

			if (Array.isArray(data)) {
				for (const u of data) {
					if (typeof u === 'string') push(u);
				}
			}
		}

		return pages;
	}

	async getLatestManga(
		page: number,
		_opts?: { lang?: string; type?: string }
	): Promise<Manga[]> {
		const p = Math.max(1, Number(page) || 1);
		const path =
			p <= 1
				? `/api/v1/home/updated?limit=${PER_PAGE}`
				: `/api/v1/browse/?sort=latest&page=${p}&limit=${PER_PAGE}`;

		const json = await this.fetchApiJson<{ data?: ApiListItem[] }>(path);
		const list = Array.isArray(json?.data) ? json.data : [];
		const out: Manga[] = [];
		const seen = new Set<string>();

		for (const item of list) {
			if (out.length >= PER_PAGE) break;
			const m = this.mapListItem(item);
			if (!m || seen.has(m.id)) continue;
			seen.add(m.id);
			out.push(m);
		}

		return out;
	}

	async searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		if (q.length < 2) return [];

		const page = Math.max(1, Number(opts?.page) || 1);
		const path = `/api/v1/search/?keyword=${encodeURIComponent(q)}`;
		const json = await this.fetchApiJson<{ data?: ApiListItem[] }>(path);
		const list = Array.isArray(json?.data) ? json.data : [];

		if (page > 1) {
			return [];
		}

		const out: Manga[] = [];
		const seen = new Set<string>();
		for (const item of list) {
			if (out.length >= PER_PAGE) break;
			const m = this.mapListItem(item);
			if (!m || seen.has(m.id)) continue;
			seen.add(m.id);
			out.push(m);
		}
		return out;
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		const id = this.mangaId(mangaId);
		if (!id) throw new Error(`Manga not found: ${mangaId}`);

		const detailPath = `/api/v1/manga/${id}`;
		const chaptersPath = `/api/v1/manga/${id}/chapters`;

		const [detailJson, chaptersJson] = await Promise.all([
			this.fetchApiJson<{ data?: ApiMangaDetail }>(detailPath),
			this.fetchApiJson<{ data?: ApiChapterListItem[] }>(chaptersPath)
		]);

		const data = detailJson?.data;
		if (!data || data.id == null) {
			throw new Error(`Manga not found: ${id}`);
		}

		const title = String(data.title || '').replace(/\s+/g, ' ').trim() || id;
		const alternative = String(data.alternative || '').replace(/\s+/g, ' ').trim();
		const cover = this.absUrl(String(data.image || ''));
		const status = this.statusFromText(String(data.status || 'ongoing'));

		let description = String(data.description || '').replace(/\s+/g, ' ').trim();
		const metaBits: string[] = [];
		if (alternative) metaBits.push(`Alt: ${alternative}`);
		if (data.createdAt) {
			const release = String(data.createdAt).slice(0, 10);
			if (release) metaBits.push(`Release: ${release}`);
		}
		if (data.updatedAt) {
			const updated = String(data.updatedAt).slice(0, 10);
			if (updated) metaBits.push(`Updated: ${updated}`);
		}
		if (metaBits.length) {
			description = description
				? `${metaBits.join(' · ')}\n\n${description}`
				: metaBits.join(' · ');
		}

		const genres: string[] = [];
		const seenGenre = new Set<string>();
		const pushGenre = (name: string) => {
			const g = name.trim();
			if (!g || g.length > 40 || seenGenre.has(g)) return;
			seenGenre.add(g);
			genres.push(g);
		};
		for (const g of data.genres || []) {
			if (typeof g === 'string') pushGenre(g);
			else if (g && typeof g === 'object') pushGenre(String(g.name || ''));
		}

		for (const t of data.tags || []) {
			if (typeof t === 'string') pushGenre(t);
			else if (t && typeof t === 'object') pushGenre(String(t.name || ''));
		}

		const authors: string[] = [];
		const pushAuthor = (name: string) => {
			const a = name.trim();
			if (a && !authors.includes(a)) authors.push(a);
		};
		if (data.author) pushAuthor(String(data.author));
		if (data.artist) pushAuthor(String(data.artist));
		for (const a of data.authors || []) {
			if (typeof a === 'string') pushAuthor(a);
			else if (a && typeof a === 'object') pushAuthor(String(a.name || ''));
		}
		for (const a of data.artists || []) {
			if (typeof a === 'string') pushAuthor(a);
			else if (a && typeof a === 'object') pushAuthor(String(a.name || ''));
		}
		if (authors.length === 0 && alternative) {
		}

		const chapters: Chapter[] = [];
		const seenCh = new Set<string>();
		const rawChapters = Array.isArray(chaptersJson?.data) ? chaptersJson.data : [];

		for (const ch of rawChapters) {
			const chId = this.chapterId(ch.id);
			if (!chId || seenCh.has(chId)) continue;
			seenCh.add(chId);

			const indexNum =
				ch.index != null && Number.isFinite(Number(ch.index))
					? Number(ch.index)
					: undefined;
			const number =
				this.parseChapterNumber(String(ch.title || ''), indexNum) ||
				(indexNum ?? 0);
			if (number <= 0 && !ch.title) continue;

			const locked = this.isChapterLocked(ch);
			const cleanTitle = this.cleanChapterTitle(String(ch.title || ''), number);

			const entry: Chapter = {
				id: chId,
				title: cleanTitle,
				number: number || chapters.length + 1,
				date: ch.createdAt ? String(ch.createdAt).slice(0, 10) : undefined,
				lang: this.DEFAULT_LANG
			};
			if (locked) {
				entry.isLocked = true;
			}
			chapters.push(entry);
		}

		chapters.sort((a, b) => b.number - a.number);

		const latestChapter = chapters.length > 0 ? chapters[0].number : undefined;

		return {
			id,
			title,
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
		try {
			const id = this.chapterId(chapterId);
			if (!id) return null;
			const json = await this.fetchApiJson<{ data?: ApiChapterDetail }>(
				`/api/v1/chapter/${id}`
			);
			const mid = json?.data?.mangaId ?? json?.data?.manga?.id;
			if (mid == null) return null;
			return this.mangaId(mid) || null;
		} catch {
			return null;
		}
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		const id = this.chapterId(chapterId);
		if (!id) return [];

		const json = await this.fetchApiJson<{ data?: ApiChapterDetail }>(
			`/api/v1/chapter/${id}`
		);
		const data = json?.data;
		if (!data) return [];

		if (this.isChapterLocked(data) && (!data.content || data.content.length === 0)) {
			return [];
		}

		return this.buildPagesFromContent(data.content, data.storageUrl);
	}
}
