import { browser } from '$app/environment';
import { isNovelSource } from '$lib/utils/sourceKinds';

const STORAGE_KEY = 'mikoroku_impl';
const MODE_KEY = 'mikoroku_browse_mode';
const COOKIE_SOURCE = 'last_source';
const COOKIE_MODE = 'browse_mode';
const LAST_KIND_KEY = 'mikoroku_last_kind';
const COOKIE_LAST_KIND = 'last_kind';

const LAST_COMIC_KEY = 'mikoroku_last_comic';
const LAST_NOVEL_KEY = 'mikoroku_last_novel';
const LAST_ANIME_KEY = 'mikoroku_last_anime';
const LAST_MOVIE_KEY = 'mikoroku_last_movie';
const COOKIE_LAST_COMIC = 'last_source_comic';
const COOKIE_LAST_NOVEL = 'last_source_novel';
const COOKIE_LAST_ANIME = 'last_source_anime';
const COOKIE_LAST_MOVIE = 'last_source_movie';

export type ContentKind = 'comic' | 'novel' | 'anime' | 'movie';

function writeCookie(name: string, value: string, maxAge = 31536000) {
	if (!browser) return;
	document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax`;
}

function clearCookie(name: string) {
	if (!browser) return;
	document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
}

export function getImpl(): string | null {
	if (!browser) return null;
	return localStorage.getItem(STORAGE_KEY);
}

export function getLastSourceForKind(kind: ContentKind): string | null {
	if (!browser) return null;
	const key =
		kind === 'novel'
			? LAST_NOVEL_KEY
			: kind === 'anime'
				? LAST_ANIME_KEY
				: kind === 'movie'
					? LAST_MOVIE_KEY
					: LAST_COMIC_KEY;
	return localStorage.getItem(key);
}

export function getLastKind(): ContentKind | null {
	if (!browser) return null;
	const storedKind = localStorage.getItem(LAST_KIND_KEY);
	if (storedKind === 'comic' || storedKind === 'novel' || storedKind === 'anime' || storedKind === 'movie') {
		return storedKind;
	}

	const current = getImpl();
	if (!current) return null;
	if (current === getLastSourceForKind('anime')) return 'anime';
	if (current === getLastSourceForKind('movie')) return 'movie';
	return isNovelSource(current) ? 'novel' : 'comic';
}

function saveLastKind(kind: ContentKind) {
	localStorage.setItem(LAST_KIND_KEY, kind);
	writeCookie(COOKIE_LAST_KIND, kind);
}

export function setImpl(implId: string, kind?: ContentKind): void {
	if (!browser) return;
	const id = String(implId || '').trim();
	if (!id) return;

	const resolvedKind =
		kind ?? (id === getLastSourceForKind('anime') ? 'anime' : isNovelSource(id) ? 'novel' : 'comic');
	localStorage.setItem(STORAGE_KEY, id);
	localStorage.setItem(MODE_KEY, 'single');
	writeCookie(COOKIE_SOURCE, id);
	writeCookie(COOKIE_MODE, 'single');
	saveLastKind(resolvedKind);

	if (resolvedKind === 'anime') {
		localStorage.setItem(LAST_ANIME_KEY, id);
		writeCookie(COOKIE_LAST_ANIME, id);
	} else if (resolvedKind === 'novel') {
		localStorage.setItem(LAST_NOVEL_KEY, id);
		writeCookie(COOKIE_LAST_NOVEL, id);
	} else if (resolvedKind === 'movie') {
		localStorage.setItem(LAST_MOVIE_KEY, id);
		writeCookie(COOKIE_LAST_MOVIE, id);
	} else {
		localStorage.setItem(LAST_COMIC_KEY, id);
		writeCookie(COOKIE_LAST_COMIC, id);
	}
}

export function setMultiMode(kind?: ContentKind): void {
	if (!browser) return;
	localStorage.setItem(MODE_KEY, 'multi');
	writeCookie(COOKIE_MODE, 'multi');
	if (kind) saveLastKind(kind);
}

export function isMultiMode(): boolean {
	if (!browser) return false;
	return localStorage.getItem(MODE_KEY) === 'multi';
}

export function clearImpl(): void {
	if (!browser) return;
	localStorage.removeItem(STORAGE_KEY);
	clearCookie(COOKIE_SOURCE);
}

export function parseLastSourceFromCookie(cookieHeader: string | null): string | null {
	if (!cookieHeader) return null;
	const modeMatch = cookieHeader.match(/(?:^|;\s*)browse_mode=([^;]*)/);
	const mode = modeMatch ? decodeURIComponent(modeMatch[1].trim()) : '';
	if (mode === 'multi') return null;
	const match = cookieHeader.match(/(?:^|;\s*)last_source=([^;]*)/);
	if (!match) return null;
	try {
		const id = decodeURIComponent(match[1].trim());
		return id || null;
	} catch {
		return null;
	}
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
	if (!cookieHeader) return null;
	const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
	if (!match) return null;
	try {
		return decodeURIComponent(match[1].trim()) || null;
	} catch {
		return null;
	}
}

export function parseLastKindFromCookie(cookieHeader: string | null): ContentKind | null {
	const kind = parseCookieValue(cookieHeader, COOKIE_LAST_KIND);
	return kind === 'comic' || kind === 'novel' || kind === 'anime' || kind === 'movie' ? kind : null;
}

export function parseLastAnimeSourceFromCookie(cookieHeader: string | null): string | null {
	return parseCookieValue(cookieHeader, COOKIE_LAST_ANIME);
}

export function parseLastMovieSourceFromCookie(cookieHeader: string | null): string | null {
	if (parseCookieValue(cookieHeader, COOKIE_MODE) === 'multi') return null;
	return parseCookieValue(cookieHeader, COOKIE_LAST_MOVIE);
}
