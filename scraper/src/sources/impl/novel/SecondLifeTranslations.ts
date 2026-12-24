/**
 * Second Life Translations (secondlifetranslations.com)
 * Path: scraper/src/sources/impl/novel/SecondLifeTranslations.ts
 *
 * WordPress novel site (OceanWP-style).
 *
 * URLs:
 *   /                          → homepage (Latest Releases)
 *   /novels/                   → novel index
 *   /novel/{slug}/             → series page (meta, summary, accordion TOC)
 *   /category/{slug}/          → alternate chapter archive
 *   /{seriesSlug}/{chapterSlug}/ → chapter body
 *
 * Chapter body: .entry-content.clr
 * Obfuscation: <span class="jmbl">…</span> uses letter substitution cipher
 *   clear: a-zA-Z
 *   crypt: rhbndjzvqkiexcwsfpogytumalVUQXWSAZKBJNTLEDGIRHCPFOMY
 *
 * Cloudflare: all fetches go through fetchWithCf (set BYPARR_URL when needed).
 */
import { BaseSource } from '../../BaseSource';
import type { Manga, MangaDetails, Chapter } from '../../types-manga';
import { fetchWithCf } from '../../../lib/fetchWithCf';

const PAGE_SIZE = 24;
const CLEAR = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const CRYPT = 'rhbndjzvqkiexcwsfpogytumalVUQXWSAZKBJNTLEDGIRHCPFOMY';
const DECRYPT: Record<string, string> = {};
const LNC_TABLE: Record<string, string> = {};
for (let i = 0; i < CLEAR.length; i++) {
	DECRYPT[CRYPT[i]] = CLEAR[i];
	LNC_TABLE[CLEAR[i]] = CRYPT[i];
}

function decryptJmbl(s: string): string {
	const a = Array.from(s, (c) => DECRYPT[c] ?? c).join('');
	const b = Array.from(s, (c) => LNC_TABLE[c] ?? c).join('');
	const score = (t: string) => {
		const low = t.toLowerCase();
		let s = 0;
		for (const w of ['the', 'and', 'you', 'that', 'was', 'for', 'with', 'his', 'her', 'please', 'host']) {
			if (low.includes(w)) s += 3;
		}
		if (/[bcdfghjklmnpqrstvwxyz]{5,}/i.test(t)) s -= 2;
		return s;
	};
	return score(a) >= score(b) ? a : b;
}

function decodeEntities(s: string): string {
	return (s || '')
		.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
		.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#8217;/g, "'")
		.replace(/&#8216;/g, "'")
		.replace(/&#8220;/g, '"')
		.replace(/&#8221;/g, '"')
		.replace(/&#8211;/g, '–')
		.replace(/&#8230;/g, '…')
		.replace(/&nbsp;/g, ' ');
}

function stripHtml(html: string): string {
	return decodeEntities(
		html
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/p>/gi, '\n\n')
			.replace(/<[^>]+>/g, '')
			.replace(/\n{3,}/g, '\n\n')
			.trim()
	);
}

function cleanTitle(raw: string): string {
	return decodeEntities(raw || '')
		.replace(/\s+/g, ' ')
		.replace(/\s*(?:[–—|]|-)\s*Second\s*Life\s*Translations?\s*$/i, '')
		.trim();
}

function parseChapterNumber(title: string, slug = ''): number {
	const fromSlug = slug.match(/(?:chapter|ch)[-_]?(\d+)(?:[-_.](\d+))?/i);
	if (fromSlug) {
		const major = parseInt(fromSlug[1], 10);
		if (fromSlug[2]) return parseFloat(`${major}.${fromSlug[2]}`);
		return major;
	}
	const m = title.match(
		/(?:chapter|chap|ch\.?|episode|ep\.?)\s*(\d+)(?:[.,](\d+))?/i
	);
	if (m) {
		if (m[2]) return parseFloat(`${m[1]}.${m[2]}`);
		return parseInt(m[1], 10);
	}

	const dotted = title.match(/^(\d+)\.(\d+)\b/);
	if (dotted) return parseFloat(`${dotted[1]}.${dotted[2]}`);
	const plain = title.match(/^(\d+)\b/);
	if (plain) return parseInt(plain[1], 10);
	if (/prologue/i.test(title) || /prologue/i.test(slug)) return 0;
	if (/epilogue|extra|finale/i.test(title)) {
		const n = title.match(/(\d+(?:\.\d+)?)/);
		return n ? 9000 + parseFloat(n[1]) : 9999;
	}
	const n = title.match(/\b(\d+(?:\.\d+)?)\b/);
	return n ? parseFloat(n[1]) : 0;
}

function cleanChapterTitle(raw: string, number: number): string {
	const t = cleanTitle(raw);
	if (/prologue/i.test(t)) return 'Prologue';
	if (/epilogue/i.test(t) && !/\d/.test(t)) return 'Epilogue';
	if (/^extra\b/i.test(t) || /\bextra\s*\d/i.test(t)) {
		const n = t.match(/(\d+(?:\.\d+)?)/);
		return n ? `Extra ${n[1]}` : 'Extra';
	}
	if (Number.isFinite(number) && number > 0) {
		const str =
			Math.abs(number - Math.floor(number)) > 1e-9
				? String(number)
				: String(Math.floor(number));
		return `Chapter ${str}`;
	}
	return t.replace(/\s*[–—:|:]\s*.+$/, '').trim() || t;
}

function pathFromHref(href: string): string {
	try {
		const u = new URL(href, 'https://secondlifetranslations.com');
		let p = u.pathname.replace(/\/+$/, '') || '/';
		if (!p.startsWith('/')) p = `/${p}`;
		return p;
	} catch {
		let p = (href || '').split('?')[0].split('#')[0];
		if (!p.startsWith('/')) p = `/${p}`;
		return p.replace(/\/+$/, '') || '/';
	}
}

function normalizeChapterId(id: string): string {
	return pathFromHref(id);
}

function absUrl(src: string, base = 'https://secondlifetranslations.com'): string {
	if (!src) return '';
	if (src.startsWith('//')) return 'https:' + src;
	if (src.startsWith('http')) return src;
	if (src.startsWith('/')) return base + src;
	return `${base}/${src}`;
}

function metaContent(html: string, prop: string): string {
	const re = new RegExp(
		`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`,
		'i'
	);
	const re2 = new RegExp(
		`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`,
		'i'
	);
	return decodeEntities(html.match(re)?.[1] || html.match(re2)?.[1] || '');
}

function decryptChapterHtml(raw: string): string {
	let html = raw || '';
	html = html.replace(
		/<[^>]+style=["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|position\s*:\s*absolute[^"']*(?:-999|left\s*:\s*-))[^"']*["'][^>]*>[\s\S]*?<\/[^>]+>/gi,
		''
	);
	html = html.replace(
		/<span[^>]*class=["'][^"']*jmbl[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi,
		(_, inner: string) => {
			const text = stripHtml(inner) || inner.replace(/<[^>]+>/g, '');
			return decryptJmbl(text);
		}
	);
	
	html = html.replace(/class=["'][^"']*jmbl[^"']*["']/gi, '');
	html = html.replace(
		/<[^>]*class=["'][^"']*jmbl-disclaimer[^"']*["'][^>]*>[\s\S]*?<\/[^>]+>/gi,
		''
	);
	return html.trim();
}

const SKIP_PATHS = new Set([
	'novels',
	'novel',
	'category',
	'tag',
	'author',
	'page',
	'wp-admin',
	'wp-content',
	'wp-json',
	'feed',
	'comments',
	'login',
	'register',
	'shop',
	'donate',
	'discord',
	'about',
	'contact',
	'support'
]);

export class SecondLifeTranslationsSource extends BaseSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
	id = 'secondlifetranslations';
	name = 'Second Life Translations';
	baseUrl = 'https://secondlifetranslations.com';

	protected headers: Record<string, string> = {
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
		Accept:
			'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
		'Accept-Language': 'en-US,en;q=0.9',
		Referer: 'https://secondlifetranslations.com/',
		Origin: 'https://secondlifetranslations.com'
	};

	private async fetchPage(path: string): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const body = await fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl
			}
		});
		const head = (body || '').slice(0, 2500);
		if (
			/just a moment|checking your browser|request is being verified|cf-browser-verification/i.test(
				head
			)
		) {
			throw new Error(
				`Cloudflare challenge on ${url} — set BYPARR_URL and restart scraper`
			);
		}
		return body;
	}

	private parseListing(html: string): Manga[] {
		const out: Manga[] = [];
		const seen = new Set<string>();

		const novelRe =
			/<a[^>]+href=["'](?:https?:\/\/(?:www\.)?secondlifetranslations\.com)?\/novel\/([a-z0-9][a-z0-9-]*)\/?["'][^>]*>([\s\S]*?)<\/a>/gi;
		let m: RegExpExecArray | null;
		while ((m = novelRe.exec(html)) !== null) {
			const slug = (m[1] || '').toLowerCase();
			if (!slug || SKIP_PATHS.has(slug)) continue;
			const id = `/novel/${slug}`;
			if (seen.has(id)) continue;
			seen.add(id);

			const inner = m[2] || '';
			const img =
				inner.match(
					/<img[^>]+(?:src|data-src|data-lazy-src|data-safe-src)=["']([^"']+)["']/i
				)?.[1] || '';
			const alt = inner.match(/<img[^>]+alt=["']([^"']+)["']/i)?.[1] || '';
			let titleText = cleanTitle(alt);
			if (!titleText || titleText.length < 4) {
				titleText = cleanTitle(stripHtml(inner).split('\n')[0] || '');
			}
	
			if (
				!titleText ||
				titleText.length < 4 ||
				(/^\[?[A-Za-z0-9]{1,12}\]?$/.test(titleText) && !/\s/.test(titleText))
			) {
				titleText = slug
					.split('-')
					.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
					.join(' ');
			}

			let latestChapter: number | undefined;
			const around = html.slice(
				Math.max(0, m.index - 100),
				Math.min(html.length, m.index + (m[0]?.length || 0) + 600)
			);
			const chM =
				around.match(/Chapter\s*(\d+(?:\.\d+)?)/i) ||
				around.match(/\b(\d+\.\d+)\s*:/) ||
				around.match(/\bCh\.?\s*(\d+)/i);
			if (chM) latestChapter = parseFloat(chM[1]);

			out.push({
				id,
				title: titleText,
				cover: absUrl(img),
				sourceId: this.id,
				type: 'novel',
				lang: 'en',
				status: 'Ongoing',
				...(latestChapter != null ? { latestChapter } : {})
			});
		}

		return out;
	}

	async resolveMangaIdFromChapter(chapterId: string): Promise<string | null> {
		const path = normalizeChapterId(chapterId);
		const slug = this.seriesSlugFromChapterPath(path);
		if (!slug) return null;
		return `/novel/${slug}`;
	}

	async getLatestManga(page = 1): Promise<Manga[]> {
		const pageNum = Math.max(1, page);
		const seen = new Set<string>();
		const out: Manga[] = [];

		const paths =
			pageNum <= 1
				? ['/', '/novels/']
				: [`/novels/page/${pageNum}/`, `/novels/?page=${pageNum}`];

		for (const path of paths) {
			try {
				const html = await this.fetchPage(path);
				for (const item of this.parseListing(html)) {
					if (seen.has(item.id)) continue;
					seen.add(item.id);
					out.push(item);
				}
				if (out.length >= PAGE_SIZE) break;
			} catch (e) {
				console.error(`[SecondLifeTranslations] list ${path} failed`, e);
			}
		}

		const slice = out.slice(0, PAGE_SIZE);
		await Promise.all(
			slice.map(async (item) => {
				const weakTitle =
					!item.title ||
					item.title.length < 5 ||
					(/^\[?[A-Za-z0-9]{1,16}\]?$/.test(item.title) && !/\s/.test(item.title));
				if (!weakTitle && item.cover && item.latestChapter != null) return;
				try {
					const pageHtml = await this.fetchPage(item.id + '/');
					const ogImg = metaContent(pageHtml, 'og:image');
					const ogTitle = metaContent(pageHtml, 'og:title');
					if (ogImg) item.cover = absUrl(ogImg);
					if (ogTitle) item.title = cleanTitle(ogTitle);
					if (/Translation\s*Status\s*:\s*Completed/i.test(pageHtml)) {
						item.status = 'Completed';
					}
					if (item.latestChapter == null) {
						const total = pageHtml.match(/Total\s*Chapters?\s*:\s*(\d+)/i);
						if (total) item.latestChapter = parseInt(total[1], 10);
						else {
							const lastCh = [
								...pageHtml.matchAll(/Chapter\s*(\d+(?:\.\d+)?)/gi)
							]
								.map((x) => parseFloat(x[1]))
								.filter((n) => n > 0);
							if (lastCh.length) item.latestChapter = Math.max(...lastCh);
						}
					}
				} catch {
					/* ignore */
				}
			})
		);

		return slice;
	}

	async searchManga(query: string, opts?: { page?: number }): Promise<Manga[]> {
		const page = opts?.page ?? 1;
		const q = query.trim();
		if (!q) return [];

		const seen = new Set<string>();
		const out: Manga[] = [];

		const paths = [
			`/?s=${encodeURIComponent(q)}`,
			`/novels/?s=${encodeURIComponent(q)}`
		];

		for (const path of paths) {
			try {
				const html = await this.fetchPage(path);
				for (const item of this.parseListing(html)) {
					if (seen.has(item.id)) continue;
					seen.add(item.id);
					out.push(item);
				}
			} catch (e) {
				console.error('[SecondLifeTranslations] search failed', e);
			}
		}

		if (out.length === 0) {
			try {
				const html = await this.fetchPage(`/novels/`);
				const all = this.parseListing(html);
				const ql = q.toLowerCase();
				for (const item of all) {
					if (
						item.title.toLowerCase().includes(ql) ||
						item.id.toLowerCase().includes(ql)
					) {
						if (seen.has(item.id)) continue;
						seen.add(item.id);
						out.push(item);
					}
				}
			} catch {
				/* ignore */
			}
		}

		const start = (Math.max(1, page) - 1) * PAGE_SIZE;
		return out.slice(start, start + PAGE_SIZE);
	}

	private parseSeriesMeta(html: string): {
		description: string;
		authors: string[];
		genres: string[];
		status: string;
		altTitles: string[];
	} {
		const authors: string[] = [];
		const genres: string[] = [];
		const altTitles: string[] = [];
		let status = 'Ongoing';
		let description = '';
		let block = '';
		const ncStart = html.search(
			/<div[^>]+class=["'][^"']*\bnovelcontent\b[^"']*["'][^>]*>/i
		);
		if (ncStart >= 0) {
			const openTag = html.slice(ncStart).match(
				/<div[^>]+class=["'][^"']*\bnovelcontent\b[^"']*["'][^>]*>/i
			)![0];
			let i = ncStart + openTag.length;
			let depth = 1;
			while (i < html.length && depth > 0) {
				const nextOpen = html.indexOf('<div', i);
				const nextClose = html.indexOf('</div>', i);
				if (nextClose < 0) break;
				if (nextOpen >= 0 && nextOpen < nextClose) {
					depth++;
					i = nextOpen + 4;
				} else {
					depth--;
					if (depth === 0) {
						block = html.slice(ncStart + openTag.length, nextClose);
						break;
					}
					i = nextClose + 6;
				}
			}
		}

		const plain = stripHtml(block || html).replace(/\r/g, '');
		const st =
			plain.match(/Translation\s*Status\s*:\s*([^\n]+)/i) ||
			plain.match(/\bStatus\s*:\s*(Ongoing|Completed|Hiatus|Dropped)/i);
		if (st) {
			const s = st[1].trim().toLowerCase();
			if (/complete/.test(s)) status = 'Completed';
			else if (/hiatus/.test(s)) status = 'Hiatus';
			else if (/drop/.test(s)) status = 'Dropped';
			else status = 'Ongoing';
		}

		const au =
			plain.match(/\bAuthor\s*:\s*([^\n]+)/i) ||
			html.match(
				/<strong[^>]*>\s*Author\s*:\s*<\/strong>\s*([^<\n]+)/i
			);
		if (au) {
			const name = cleanTitle(au[1].split(/\n/)[0]);
			if (name && name.length < 80) authors.push(name);
		}

		const raw =
			plain.match(/Raw\s*Title(?:\s*&\s*Source)?\s*:\s*([^\n]+)/i) ||
			plain.match(/Other\s*Name[s]?\s*:\s*([^\n]+)/i) ||
			plain.match(/Alternative\s*Title[s]?\s*:\s*([^\n]+)/i);
		if (raw) {
			const t = cleanTitle(raw[1].split(/\n/)[0]);
			if (t && t.length < 200) altTitles.push(t);
		}

		const ge = plain.match(
			/\bGenres?\s*:\s*([^\n]+?)(?=\n\s*(?:Other\s*Links|Summary|Tags|Author|Release|Total\s*Chapters)|$)/i
		);
		if (ge) {
			const rawG = ge[1]
				.replace(/\s+/g, ' ')
				.trim();
			let bits = rawG.split(/[,|/·•]+/).map((x) => cleanTitle(x)).filter(Boolean);
			if (bits.length === 1 && /\s/.test(bits[0])) {
				bits = bits[0]
					.split(/(?=[A-Z][a-z])/)
					.map((x) => cleanTitle(x))
					.filter((x) => x.length > 1);
				if (bits.length <= 1) {
					bits = rawG.split(/\s+/).map((x) => cleanTitle(x)).filter((x) => x.length > 2);
				}
			}
			for (const g of bits) {
				if (g.length > 1 && g.length < 40 && !genres.includes(g)) genres.push(g);
			}
		}

		for (const tm of html.matchAll(
			/href=["'][^"']*\/(?:tag|genre)\/[^"']+["'][^>]*>([^<]+)</gi
		)) {
			const g = cleanTitle(tm[1]);
			if (g && g.length > 1 && g.length < 40 && !genres.includes(g)) genres.push(g);
		}

		const sumIdx = plain.search(/\bSummary\b/i);
		if (sumIdx >= 0) {
			let after = plain.slice(sumIdx).replace(/^\s*Summary\s*/i, '');
			after = after.split(
				/\n\s*(?:Chapters?\s*$|Chapter\s+\d|sansukini|Translator|Comment\s*Policy|Leave a Reply|Related)/i
			)[0];
			description = after
				.split('\n')
				.map((l) => l.trim())
				.filter((l) => {
					if (!l) return false;
					if (
						/^(Translation\s*Status|Raw\s*Title|Release\s*Schedule|Author|Total\s*Chapters|Genres?|Other\s*Links|Tags)\s*:/i.test(
							l
						)
					) {
						return false;
					}
					return true;
				})
				.join('\n\n')
				.trim()
				.slice(0, 3000);
		}

		if (!description || description.length < 40) {
			const htmlSum = html.match(
				/(?:Summary|Synopsis)[\s\S]{0,80}?(?:<\/h[1-6]>|<\/strong>|<br\s*\/?>)\s*([\s\S]{50,4000}?)(?=<h[1-6]|class=["'][^"']*accordion|Chapter\s+List|sansukini|Comment\s*Policy)/i
			);
			if (htmlSum) {
				description = stripHtml(htmlSum[1])
					.split('\n')
					.map((l) => l.trim())
					.filter(
						(l) =>
							l &&
							!/^(Translation\s*Status|Raw\s*Title|Release\s*Schedule|Author|Total\s*Chapters|Genres?|Other\s*Links)\s*:/i.test(
								l
							)
					)
					.join('\n\n')
					.slice(0, 3000);
			}
		}

		if (!description) {
			const og = metaContent(html, 'og:description');
			if (og && !/^Translation\s*Status/i.test(og)) {
				description = og.slice(0, 2000);
			}
		}

		return { description, authors, genres, status, altTitles };
	}

	async getMangaDetails(mangaId: string): Promise<MangaDetails> {
		const slug = mangaId
			.replace(/^\/+/, '')
			.replace(/\/+$/, '')
			.replace(/^novel\//, '')
			.split('/')
			.filter(Boolean)[0];
		if (!slug) throw new Error(`Invalid manga id: ${mangaId}`);

		const path = `/novel/${slug}/`;
		const html = await this.fetchPage(path);

		const title =
			cleanTitle(metaContent(html, 'og:title')) ||
			cleanTitle(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') ||
			slug;

		const cover = absUrl(metaContent(html, 'og:image'));

		const meta = this.parseSeriesMeta(html);
		const description = meta.description;
		const authors = meta.authors;
		const genres = meta.genres;
		const status = meta.status;

		let finalDesc = description;
		if (meta.altTitles.length && !description.includes(meta.altTitles[0])) {
			finalDesc = description;
		}

		let chapters = this.parseChaptersFromSeriesHtml(html, slug);
		if (chapters.length < 3) {
			try {
				const catHtml = await this.fetchPage(`/category/${slug}/`);
				const more = this.parseChaptersFromCategoryHtml(catHtml, slug);
				if (more.length > chapters.length) chapters = more;
			} catch {
				/* optional */
			}
		}
		chapters = this.finalizeChapters(chapters);

		const latestNum = chapters.length ? chapters[0].number : undefined;

		return {
			id: `/novel/${slug}`,
			title,
			cover,
			sourceId: this.id,
			description: finalDesc,
			authors,
			status,
			genres,
			chapters,
			type: 'novel',
			lang: 'en',
			...(latestNum != null ? { latestChapter: latestNum } : {})
		};
	}

	private finalizeChapters(raw: Chapter[]): Chapter[] {
		const list = [...raw];
		list.sort((a, b) => {
			if (a.number !== b.number) return a.number - b.number;
			return a.id.localeCompare(b.id);
		});

		let seq = 0;
		for (const ch of list) {
			if (!ch.number || ch.number <= 0) {
				seq += 1;
				ch.number = seq;
			} else {
				seq = Math.max(seq, Math.floor(ch.number));
			}
			ch.id = normalizeChapterId(ch.id);
			ch.title = cleanChapterTitle(ch.title, ch.number);
			if (ch.isLocked == null) ch.isLocked = false;
		}
	
		list.sort((a, b) => {
			if (b.number !== a.number) return b.number - a.number;
			return a.id.localeCompare(b.id);
		});
		return list;
	}

	private parseChaptersFromSeriesHtml(html: string, seriesSlug: string): Chapter[] {
		const out: Chapter[] = [];
		const seen = new Set<string>();

		const linkRe =
			/<a[^>]+href=["'](https?:\/\/(?:www\.)?secondlifetranslations\.com\/[^"']+|\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
		let m: RegExpExecArray | null;
		while ((m = linkRe.exec(html)) !== null) {
			const path = normalizeChapterId(m[1] || '');
			const text = cleanTitle(stripHtml(m[2] || ''));
			if (!path || path === `/novel/${seriesSlug}`) continue;
			const isChapter =
				/chapter|extra|prologue|epilogue|finale/i.test(path + ' ' + text) ||
				new RegExp(`/${seriesSlug}/`, 'i').test(path);
			if (!isChapter) continue;
			if (/\/novel\//i.test(path) && !/chapter/i.test(path)) continue;
			if (seen.has(path)) continue;
			seen.add(path);

			const num = parseChapterNumber(text, path.split('/').pop() || '');
			out.push({
				id: path,
				title: text || `Chapter ${num}`,
				number: num,
				isLocked: false
			});
		}

		return this.finalizeChapters(out);
	}

	private parseChaptersFromCategoryHtml(html: string, seriesSlug: string): Chapter[] {
		const out: Chapter[] = [];
		const seen = new Set<string>();

		const artRe =
			/<a[^>]+href=["'](https?:\/\/(?:www\.)?secondlifetranslations\.com\/[^"']+|\/[^"']+)["'][^>]*>\s*([^<]{2,150})\s*<\/a>/gi;
		let m: RegExpExecArray | null;
		while ((m = artRe.exec(html)) !== null) {
			const path = normalizeChapterId(m[1] || '');
			const text = cleanTitle(m[2] || '');
			if (!path || seen.has(path)) continue;
			if (
				!new RegExp(seriesSlug, 'i').test(path) &&
				!/chapter|extra|prologue|epilogue/i.test(text)
			) {
				continue;
			}
			if (/\/novel\//i.test(path) && !/chapter/i.test(path)) continue;
			seen.add(path);
			const num = parseChapterNumber(text, path.split('/').pop() || '');
			out.push({
				id: path,
				title: text || `Chapter ${num}`,
				number: num,
				isLocked: false
			});
		}

		return this.finalizeChapters(out);
	}

	private async loadSeriesChapters(seriesSlug: string): Promise<Chapter[]> {
		try {
			const html = await this.fetchPage(`/novel/${seriesSlug}/`);
			let chs = this.parseChaptersFromSeriesHtml(html, seriesSlug);
			if (chs.length < 3) {
				const catHtml = await this.fetchPage(`/category/${seriesSlug}/`);
				const more = this.parseChaptersFromCategoryHtml(catHtml, seriesSlug);
				if (more.length > chs.length) chs = more;
			}
			return chs;
		} catch {
			return [];
		}
	}

	private seriesSlugFromChapterPath(path: string): string | null {
		const parts = path.replace(/^\/+/, '').split('/').filter(Boolean);
		if (parts.length >= 1) {
			const first = parts[0].toLowerCase();
			if (!SKIP_PATHS.has(first) && first !== 'novel' && first !== 'category') {
				return first;
			}
		}
		return null;
	}

	async getChapterPages(_chapterId: string): Promise<string[]> {
		return [];
	}

	private extractChapterBody(html: string): string {
		const startRe =
			/<div[^>]+class=["'][^"']*\bentry-content\b[^"']*["'][^>]*>/i;
		const start = html.search(startRe);
		if (start >= 0) {
			const openTag = html.slice(start).match(startRe)![0];
			let i = start + openTag.length;
			let depth = 1;
			while (i < html.length && depth > 0) {
				const nextOpen = html.indexOf('<div', i);
				const nextClose = html.indexOf('</div>', i);
				if (nextClose < 0) break;
				if (nextOpen >= 0 && nextOpen < nextClose) {
					depth++;
					i = nextOpen + 4;
				} else {
					depth--;
					if (depth === 0) {
						return html.slice(start + openTag.length, nextClose);
					}
					i = nextClose + 6;
				}
			}
		}

		const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
		const scope = articleMatch?.[1] || html;
		const paras: string[] = [];
		const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
		let pm: RegExpExecArray | null;
		while ((pm = pRe.exec(scope)) !== null) {
			const inner = pm[1] || '';
			const text = stripHtml(inner);
			if (text.length < 20) continue;
			if (
				/^(previous|next|share|advertisements?|related posts?|leave a reply|you may also)/i.test(
					text
				)
			) {
				continue;
			}
			paras.push(`<p>${inner}</p>`);
		}
		if (paras.length >= 3) return paras.join('\n');
		return '';
	}

	private cleanChapterBody(raw: string): string {
		let html = raw || '';
		html = html.replace(/<script[\s\S]*?<\/script>/gi, '');
		html = html.replace(/<style[\s\S]*?<\/style>/gi, '');
		html = html.replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
		html = html.replace(/<iframe[\s\S]*?<\/iframe>/gi, '');
		// nested ad/share blocks (repeat for nesting)
		for (let n = 0; n < 4; n++) {
			html = html.replace(
				/<div[^>]+class=["'][^"']*(?:adsbygoogle|code-block|sharedaddy|jp-relatedposts|ad-container|\bads\b|advertisement|wpcnt|sd-content)[^"']*["'][^>]*>[\s\S]*?<\/div>/gi,
				''
			);
		}
		html = html.replace(/<p[^>]*>\s*Advertisements?\s*<\/p>/gi, '');
		html = html.replace(/<h[1-6][^>]*>\s*Advertisements?\s*<\/h[1-6]>/gi, '');
		html = html.replace(
			/(?:<hr[^>]*>\s*)?(?:<div[^>]+class=["'][^"']*(?:sharedaddy|jp-|support)[^"']*["'][\s\S]*)$/i,
			''
		);
		return html.trim();
	}

	async getChapterContent(chapterId: string): Promise<{
		title: string;
		content: string;
		prevChapterId?: string | null;
		nextChapterId?: string | null;
	}> {
		const path = normalizeChapterId(chapterId);
		const html = await this.fetchPage(path.endsWith('/') ? path : `${path}/`);

		const rawTitle =
			cleanTitle(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') ||
			cleanTitle(metaContent(html, 'og:title')) ||
			'Chapter';
		const num = parseChapterNumber(rawTitle, path.split('/').pop() || '');
		const title = cleanChapterTitle(rawTitle, num);

		let body = this.extractChapterBody(html);
		body = this.cleanChapterBody(body);

		if (!body.trim() || stripHtml(body).length < 80) {
			throw new Error('Chapter body is empty or truncated');
		}

		if (
			/members?\s+only|login\s+to\s+read|premium|subscribe\s+to\s+unlock/i.test(body) &&
			stripHtml(body).length < 200
		) {
			throw new Error('Chapter is locked / members-only on Second Life Translations');
		}

		const content = `<div class="slt-chapter">${decryptChapterHtml(body)}</div>`;

		let prevChapterId: string | null = null;
		let nextChapterId: string | null = null;

		const seriesSlug = this.seriesSlugFromChapterPath(path);
		if (seriesSlug) {
			try {
				const chs = await this.loadSeriesChapters(seriesSlug);
				const idx = chs.findIndex(
					(c) =>
						normalizeChapterId(c.id) === path ||
						normalizeChapterId(c.id) === path.replace(/\/+$/, '')
				);
				if (idx >= 0) {
					prevChapterId = chs[idx + 1]?.id ?? null;
					nextChapterId = chs[idx - 1]?.id ?? null;
				}
			} catch {
				/* DOM nav fallback */
			}
		}

		if (!prevChapterId || !nextChapterId) {
			const navRe =
				/<a[^>]+href=["']([^"']+)["'][^>]*rel=["'](prev|next)["'][^>]*>/gi;
			let nm: RegExpExecArray | null;
			while ((nm = navRe.exec(html)) !== null) {
				const id = normalizeChapterId(nm[1]);
				if (nm[2] === 'prev' && !prevChapterId) prevChapterId = id;
				if (nm[2] === 'next' && !nextChapterId) nextChapterId = id;
			}
			if (!prevChapterId) {
				const p = html.match(
					/<a[^>]+href=["']([^"']+)["'][^>]*>\s*(?:«|Previous|Prev)\s*</i
				);
				if (p) prevChapterId = normalizeChapterId(p[1]);
			}
			if (!nextChapterId) {
				const n = html.match(
					/<a[^>]+href=["']([^"']+)["'][^>]*>\s*(?:Next|»)\s*</i
				);
				if (n) nextChapterId = normalizeChapterId(n[1]);
			}
		}

		const novelId = seriesSlug ? `/novel/${seriesSlug}` : null;

		return {
			title,
			content,
			prevChapterId,
			nextChapterId,
			novelId,
			novelInfo: novelId ? { id: novelId } : null
		} as {
			title: string;
			content: string;
			prevChapterId?: string | null;
			nextChapterId?: string | null;
			novelId?: string | null;
			novelInfo?: { id: string } | null;
		};
	}
}

export default SecondLifeTranslationsSource;
