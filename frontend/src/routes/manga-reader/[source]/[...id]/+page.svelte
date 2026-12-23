<script lang="ts">
	import type { PageData } from './$types';
	import { onMount, tick, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { goto, invalidateAll } from '$app/navigation';
	import { ChevronsUp, Download, Settings, BookOpen, ChevronDown, Trash2, WifiOff } from 'lucide-svelte';
	import { saveReading } from '$lib/stores/history';
	import { getReadSets, markChapterRead } from '$lib/utils/readChapters';
	import { startBackgroundMangaDownload } from '$lib/stores/backgroundChapterDownloads';
	import { autoDownloadMangaChapter } from '$lib/utils/autoDownloadOnRead';
	import { descrambleSoraBlob, descrambleSoraUrl, parseSoraScrambleTag, SORA_SOURCES } from '$lib/utils/soraDescramble';
	import {
		getOfflineMangaChapter,
		hasOfflineMangaChapter,
		listOfflineMangaChapters,
		deleteOfflineChapter,
		mangaPagesToObjectUrls,
		type OfflineMangaPage
	} from '$lib/utils/offlineChapter';
	import { getOfflineChapterIds, ensureLibraryLoaded, removeChapterFromLibrary } from '$lib/stores/download.svelte';
	import { getPreferences, setPreferences, subscribePreferences } from '$lib/stores/preferences';
	import DownloadFolderOnboarding from '$lib/components/DownloadFolderOnboarding.svelte';
	import DiskPermissionOverlay from '$lib/components/DiskPermissionOverlay.svelte';
	import ReaderSettingsPanel from '$lib/components/ReaderSettingsPanel.svelte';

	const { data }: { data: PageData } = $props();
	let {
		pages: rawPages,
		source,
		chapterId,
		mangaInfo,
		chapters,
		currentChapter,
		prevChapter,
		nextChapter
	} = $derived(data);

	let pages = $state<string[]>([]);
	let soraObjectUrls = $state<Record<string, string>>({});
	let soraImageErrors = $state<Record<string, string>>({});
	let offlineMode = $state(false);
	let offlineObjectUrls = $state<string[]>([]);
	let offlinePageBlobs = $state<OfflineMangaPage[]>([]);
	let readChapterIds = $state(new Set<string>());
	let readChapterNumbers = $state(new Set<number>());

	function normChapterId(id: unknown): string {
		return String(id ?? '')
			.replace(/^\/+/, '')
			.replace(/\/+$/, '');
	}

	function chapterIdMatches(a: string, b: string): boolean {
		if (!a || !b) return false;
		if (a === b) return true;
		return a.endsWith(b) || b.endsWith(a);
	}

	function refreshReadChapters() {
		const mangaId = String(mangaInfo?.id || '');
		if (!source || !mangaId) {
			readChapterIds = new Set();
			readChapterNumbers = new Set();
			return;
		}
		const sets = getReadSets(source, mangaId);
		readChapterIds = sets.ids;
		readChapterNumbers = sets.nums;
	}

	function isReadChapter(chapter: { id?: string | number; number?: number } | null): boolean {
		if (!chapter) return false;
		const chapterKey = normChapterId(chapter.id);
		if (chapterKey && [...readChapterIds].some((readId) => chapterIdMatches(normChapterId(readId), chapterKey))) {
			return true;
		}
		const number = Number(chapter.number);
		return Number.isFinite(number) && number > 0 && readChapterNumbers.has(number);
	}

	function revokeOfflineUrls() {
		const prev = untrack(() => offlineObjectUrls);
		for (const u of prev) {
			try {
				URL.revokeObjectURL(u);
			} catch {
				/* ignore */
			}
		}
		offlineObjectUrls = [];
	}

	$effect(() => {
		if (!browser) return;
		const src = String(source || '');
		const cid = String(chapterId ?? '');
		const incoming = rawPages ?? [];
		const norm = normChapterId(cid);

		if (untrack(() => pendingChapterId) && !chapterIdMatches(norm, untrack(() => pendingChapterId) || '')) {
			return;
		}

		offlinePageBlobs = [];
		let cancelled = false;
		const already = untrack(() => offlineMode && pages.length > 0);
		if (!already) {
			chapterLoading = true;
		}

		(async () => {
			try {
				if (src && cid) {
					const row = await getOfflineMangaChapter(src, cid, {
						mangaTitle: String(mangaInfo?.title || ''),
						mangaId: String(mangaInfo?.id || ''),
						chapterTitle: String(currentChapter?.title || ''),
						allowDisk: true
					});
					if (cancelled) return;
					if (row?.pages?.length) {
						const total = Math.min(row.pages.length, 40);
						const hasSoraTags =
							SORA_SOURCES.has(src) && incoming.slice(0, total).some((url) => !!parseSoraScrambleTag(url));
						if (hasSoraTags) {
							untrack(() => revokeOfflineUrls());
							offlinePageBlobs = row.pages.slice(0, total);
							pages = incoming.slice(0, total);
							offlineMode = true;
							chapterLoading = false;
							pendingChapterId = null;
							currentPageIndex = 0;
							imgEpoch += 1;
							requestAnimationFrame(() => {
								try {
									window.scrollTo({
										top: 0,
										left: 0,
										behavior: 'instant' as ScrollBehavior
									});
								} catch {
									window.scrollTo(0, 0);
								}
							});
							return;
						}

						const BATCH = 3;
						untrack(() => revokeOfflineUrls());
						offlinePageBlobs = [];
						const urls: string[] = [];
						for (let i = 0; i < total; i++) {
							if (cancelled) return;
							let imageUrl: string;
							try {
								const meta = SORA_SOURCES.has(src) ? parseSoraScrambleTag(incoming[i] || '') : null;
								imageUrl = meta
									? await descrambleSoraBlob(row.pages[i].blob, meta)
									: URL.createObjectURL(row.pages[i].blob);
							} catch (e) {
								console.error('[reader] offline Sora descramble failed', i, e);
								try {
									imageUrl = URL.createObjectURL(row.pages[i].blob);
								} catch (objectUrlError) {
									console.warn('[reader] objectURL', i, objectUrlError);
									break;
								}
							}
							if (cancelled) {
								URL.revokeObjectURL(imageUrl);
								for (const url of urls) URL.revokeObjectURL(url);
								return;
							}
							urls.push(imageUrl);
							if (i === Math.min(BATCH, total) - 1 || i === total - 1) {
								offlineObjectUrls = urls.slice();
								pages = urls.slice();
								offlineMode = true;
								chapterLoading = false;
								pendingChapterId = null;
								if (i === Math.min(BATCH, total) - 1) {
									currentPageIndex = 0;
									imgEpoch += 1;
									requestAnimationFrame(() => {
										try {
											window.scrollTo({
												top: 0,
												left: 0,
												behavior: 'instant' as ScrollBehavior
											});
										} catch {
											try {
												window.scrollTo(0, 0);
											} catch {
												/* ignore */
											}
										}
									});
								}
							}
							if (i < total - 1 && (i + 1) % BATCH === 0) {
								await new Promise((r) => setTimeout(r, 32));
							}
						}
						imgEpoch += 1;
						return;
					}
				}
			} catch (e) {
				console.warn('[reader] offline lookup', e);
			}
			if (cancelled) return;
			if (untrack(() => offlineMode && pages.length > 0) && !incoming?.length) {
				chapterLoading = false;
				return;
			}
			untrack(() => revokeOfflineUrls());
			offlineMode = false;
			pages = incoming;
			chapterLoading = false;
			pendingChapterId = null;
			currentPageIndex = 0;
			imgEpoch += 1;
			requestAnimationFrame(() => {
				try {
					window.scrollTo({
						top: 0,
						left: 0,
						behavior: 'instant' as ScrollBehavior
					});
				} catch {
					try {
						window.scrollTo(0, 0);
					} catch {
						/* ignore */
					}
				}
			});
		})();

		return () => {
			cancelled = true;
		};
	});

	type SoraImageTarget = {
		url: string;
		index: number;
		source: string;
		preloadDepth: number;
		adaptiveLoading: boolean;
	};

	function observeSoraImage(node: HTMLElement, initialTarget: SoraImageTarget) {
		let target = { ...initialTarget };
		let observer: IntersectionObserver | undefined;
		let cleanupFallback: (() => void) | undefined;
		let objectUrl: string | undefined;
		let cancelled = false;
		let generation = 0;
		let started = false;

		const stopObserving = () => {
			observer?.disconnect();
			observer = undefined;
			cleanupFallback?.();
			cleanupFallback = undefined;
		};

		const removeObjectUrl = () => {
			if (!objectUrl) return;
			URL.revokeObjectURL(objectUrl);
			const current = untrack(() => soraObjectUrls);
			if (current[target.url] === objectUrl) {
				const next = { ...current };
				delete next[target.url];
				soraObjectUrls = next;
			}
			objectUrl = undefined;
		};

		const preloadMargin = () => {
			let depth = target.preloadDepth;
			if (target.adaptiveLoading && typeof navigator !== 'undefined') {
				const connection = (
					navigator as Navigator & {
						connection?: { saveData?: boolean; effectiveType?: string };
					}
				).connection;
				if (connection?.saveData || /(^|-)2g/i.test(connection?.effectiveType || '')) depth = 0;
			}
			return Math.round(depth * (window.innerHeight || 0));
		};

		const load = async () => {
			if (started) return;
			started = true;
			stopObserving();

			const request = { ...target };
			const requestGeneration = ++generation;
			const meta = SORA_SOURCES.has(request.source) ? parseSoraScrambleTag(request.url) : null;
			const offlinePage = offlinePageBlobs[request.index];
			if (!meta && !offlinePage) return;
			const errors = { ...untrack(() => soraImageErrors) };
			delete errors[request.url];
			soraImageErrors = errors;

			try {
				let result: string;
				if (meta && offlinePage && !offlinePage.descrambled) {
					result = await descrambleSoraBlob(offlinePage.blob, meta);
				} else if (offlinePage) {
					result = URL.createObjectURL(offlinePage.blob);
				} else if (meta) {
					result = await descrambleSoraUrl(request.url, meta);
				} else {
					return;
				}

				if (
					cancelled ||
					requestGeneration !== generation ||
					request.url !== target.url ||
					request.index !== target.index
				) {
					URL.revokeObjectURL(result);
					return;
				}

				objectUrl = result;
				soraObjectUrls = {
					...untrack(() => soraObjectUrls),
					[request.url]: result
				};
				const errors = { ...untrack(() => soraImageErrors) };
				delete errors[request.url];
				soraImageErrors = errors;
			} catch (error) {
				if (!cancelled && requestGeneration === generation) {
					console.error('[reader] Sora descramble failed', request.url, error);
					soraImageErrors = {
						...untrack(() => soraImageErrors),
						[request.url]: 'Image could not be loaded'
					};
				}
			}
		};

		const observe = () => {
			const meta = SORA_SOURCES.has(target.source) ? parseSoraScrambleTag(target.url) : null;
			if (!meta && !offlinePageBlobs[target.index]) return;

			if (typeof IntersectionObserver === 'undefined') {
				const checkVisibility = () => {
					const rect = node.getBoundingClientRect();
					const margin = preloadMargin();
					if (rect.bottom > -margin && rect.top < window.innerHeight + margin) void load();
				};
				cleanupFallback = () => {
					window.removeEventListener('scroll', checkVisibility);
					window.removeEventListener('resize', checkVisibility);
				};
				window.addEventListener('scroll', checkVisibility, { passive: true });
				window.addEventListener('resize', checkVisibility, { passive: true });
				checkVisibility();
				return;
			}

			observer = new IntersectionObserver(
				(entries) => {
					if (entries.some((entry) => entry.isIntersecting)) void load();
				},
				{ rootMargin: `${preloadMargin()}px 0px` }
			);
			observer.observe(node);
		};

		observe();

		return {
			update(nextTarget: SoraImageTarget) {
				const sameImage =
					nextTarget.url === target.url && nextTarget.index === target.index && nextTarget.source === target.source;
				if (
					sameImage &&
					nextTarget.preloadDepth === target.preloadDepth &&
					nextTarget.adaptiveLoading === target.adaptiveLoading
				) {
					return;
				}
				if (sameImage) {
					target = { ...nextTarget };
					if (!started) {
						stopObserving();
						observe();
					}
					return;
				}
				cancelled = true;
				generation++;
				stopObserving();
				removeObjectUrl();
				cancelled = false;
				started = false;
				target = { ...nextTarget };
				observe();
			},
			destroy() {
				cancelled = true;
				generation++;
				stopObserving();
				removeObjectUrl();
			}
		};
	}

	// ── Reader state ─────────────────────────────────────────────────────────
	let currentPageIndex = $state(0);
	let currentMode = $state<'webtoon' | 'page' | 'ltr'>('webtoon');
	let readerSettings = $state({
		chapterFlow: 'standard' as 'standard' | 'infinite',
		pageDisplay: 'vertical' as 'vertical' | 'page',
		imageFit: 'width' as 'width' | 'height' | 'original',
		pageGap: 0,
		autoScroll: false,
		autoScrollSpeed: 1,
		continueNext: false,
		background: 'default' as 'default' | 'black' | 'charcoal' | 'paper',
		brightness: 100,
		preloadDepth: 0,
		adaptiveLoading: true,
		fontFamily: 'serif',
		fontSize: 18,
		lineHeight: 1.7,
		maxWidth: 720
	});
	let showReaderSettings = $state(false);
	let readerSettingsReady = $state(false);
	let infiniteNextChapter = $state<{
		id: string;
		title?: string;
		number?: number;
	} | null>(null);
	let infiniteExhausted = $state(false);
	let infiniteBoundaries = $state<{ start: number; title: string }[]>([]);
	let infiniteLoading = $state(false);
	let infiniteLoadError = $state('');
	let continueCountdown = $state(0);
	let continueTimer: ReturnType<typeof setInterval> | null = null;
	let infiniteObserver: IntersectionObserver | null = null;
	let autoScrollTimer: ReturnType<typeof setInterval> | null = null;
	let showControls = $state(true);
	let scrollProgress = $state(0);
	let scrollSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let scrollTrackingArmed = false;
	let lastScrollY = $state(0);

	let showChapterList = $state(false);
	let chapterListContainer = $state<HTMLDivElement | null>(null);
	let chapterListElement = $state<HTMLDivElement | null>(null);
	let showPageList = $state(false);
	let pageListContainer = $state<HTMLDivElement | null>(null);
	let dataSaver = $state(false);
	let autoDownloadOnRead = $state(getPreferences().autoDownloadOnRead);
	let imageQuality = $state(600);
	let imgEpoch = $state(0);
	let chapterLoading = $state(true);
	let pendingChapterId = $state<string | null>(null);

	onMount(() =>
		subscribePreferences((preferences) => {
			autoDownloadOnRead = preferences.autoDownloadOnRead;
		})
	);

	$effect(() => {
		if (!showChapterList) return;
		const activeChapterId = normChapterId(chapterId);
		void tick().then(() => {
			if (!showChapterList || !chapterListElement) return;
			const activeChapter = [...chapterListElement.querySelectorAll<HTMLElement>('[data-chapter-id]')].find(
				(element) => element.dataset.chapterId === activeChapterId
			);
			activeChapter?.scrollIntoView({ block: 'nearest' });
		});
	});

	function handlePointerDown(e: PointerEvent) {
		if (
			showChapterList &&
			chapterListContainer &&
			e.target instanceof Node &&
			!chapterListContainer.contains(e.target)
		) {
			showChapterList = false;
		}
		if (
			showPageList &&
			pageListContainer &&
			e.target instanceof Node &&
			!pageListContainer.contains(e.target)
		) {
			showPageList = false;
		}
	}

	// ── Theme ──────────────────────────────────────────────────
	let isDarkMode = $state(true);

	function syncTheme() {
		if (!browser) return;
		const saved = localStorage.getItem('darkMode');
		if (saved !== null) {
			isDarkMode = saved === 'true';
		} else {
			isDarkMode = !document.documentElement.classList.contains('light');
		}
	}

	// ── Download ─────────────────────────────────────────────────────────────
	let isDownloading = $state(false);
	let downloadText = $state('Preparing download...');
	let downloadPercent = $state(0);
	let isOfflineChapter = $state(false);
	let downloadingChapterId = $state('');
	let offlineChapterIds = $state(new Set<string>());

	// ── Helpers ──────────────────────────────────────────────────────────────
	function normalizeReaderImageUrl(url: string): string {
		if (!url) return '';
		let u = url.trim();
		if (u.startsWith('blob:') || u.startsWith('data:')) return u;
		if (u.startsWith('//')) u = `https:${u}`;
		else if (u.startsWith('/')) u = `https://weloma.net${u}`;
		return u;
	}

	function proxyImage(url: string, forDownload = false): string {
		const u = normalizeReaderImageUrl(url);
		if (!u || u.startsWith('blob:') || u.startsWith('data:')) return u;

		let filename = 'image.jpg';
		try {
			const path = new URL(u).pathname;
			const last = path.split('/').pop() || '';
			if (last) filename = decodeURIComponent(last);
		} catch {}

		filename = filename.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'image.jpg';
		if (!/\.[a-zA-Z0-9]{2,5}$/.test(filename)) filename += '.jpg';

		let proxy = `/api/proxy?url=${encodeURIComponent(u)}&source=${source}&filename=${encodeURIComponent(filename)}`;

		if (forDownload) return proxy;

		if (dataSaver && !/ihlv1\.xyz/i.test(u)) {
			proxy += `&w=${imageQuality}`;
		}
		return proxy;
	}

	function needsSoraDescramble(url: string, sourceId = String(source || '')): boolean {
		return SORA_SOURCES.has(sourceId) && !!parseSoraScrambleTag(url);
	}

	function readerImageSrc(url: string, index: number): string {
		if (soraObjectUrls[url]) return soraObjectUrls[url];
		if (needsSoraDescramble(url) || offlinePageBlobs[index]) return '';

		const directUrl = normalizeReaderImageUrl(url);
		if (dataSaver && !/ihlv1\.xyz/i.test(directUrl)) {
			return proxyImage(directUrl);
		}
		return directUrl;
	}

	function getEffectivePreloadDepth(): number {
		if (readerSettings.adaptiveLoading && typeof navigator !== 'undefined') {
			const connection = (
				navigator as Navigator & {
					connection?: { saveData?: boolean; effectiveType?: string };
				}
			).connection;
			if (connection?.saveData || /(^|-)2g/i.test(connection?.effectiveType || '')) return 0;
		}
		return readerSettings.preloadDepth;
	}

	function handleReaderImageError(event: Event, url: string, index: number) {
		const image = event.currentTarget as HTMLImageElement;
		if (
			needsSoraDescramble(url) ||
			offlinePageBlobs[index] ||
			image.dataset.proxyFallback === 'true' ||
			image.currentSrc.includes('/api/proxy?') ||
			!/^https?:\/\//i.test(normalizeReaderImageUrl(url))
		) {
			return;
		}

		image.dataset.proxyFallback = 'true';
		image.src = proxyImage(url);
	}

	function measureMangaProgress(): number {
		if (!browser) return 0;
		const total = pages?.length || 0;

		if (currentMode !== 'webtoon') {
			if (total <= 1) return total === 1 ? 100 : 0;
			const idx = Math.max(0, Math.min(currentPageIndex, total - 1));
			if (idx >= total - 1) return 100;
			return Math.min(99, Math.round(((idx + 1) / total) * 100));
		}

		const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
		const viewport = window.innerHeight || 1;
		const docH = Math.max(document.documentElement.scrollHeight || 0, document.body?.scrollHeight || 0, 0);
		const maxScroll = docH - viewport;
		if (maxScroll < 80) return 0;
		if (scrollTop >= maxScroll - 64) return 100;
		return Math.min(100, Math.max(0, Math.round((scrollTop / maxScroll) * 100)));
	}

	function persistMangaProgress(force = false) {
		if (!browser) return;
		const mid = mangaInfo?.id;
		const cid = chapterId;
		const src = source;
		if (!mid || !cid || !src) return;
		if (!force && scrollProgress <= 0) return;
		const title = currentChapter?.title || `Chapter ${currentChapter?.number || 0}`;
		const num = currentChapter?.number || 0;
		try {
			void saveReading({
				mangaId: mid,
				mangaSlug: mangaInfo?.slug || '',
				mangaTitle: mangaInfo?.title || '',
				cover: mangaInfo?.cover || '',
				chapterId: cid,
				chapterTitle: title,
				chapterNumber: num,
				sourceId: src,
				scrollProgress: Math.min(100, Math.max(0, Math.round(scrollProgress)))
			});
		} catch (e) {
			console.warn('[reader] save progress', e);
		}
	}

	function onReadingProgress() {
		const pct = measureMangaProgress();
		if (pct > scrollProgress) {
			scrollProgress = pct;
			scrollTrackingArmed = true;
			if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
			scrollSaveTimer = setTimeout(() => persistMangaProgress(), 300);
		}
	}

	function flushMangaProgress() {
		if (scrollSaveTimer) {
			clearTimeout(scrollSaveTimer);
			scrollSaveTimer = null;
		}
		if (scrollTrackingArmed && scrollProgress > 0) {
			persistMangaProgress(true);
		}
	}

	function handleScroll() {
		const y = window.scrollY;
		if (y > lastScrollY && y > 80) {
			showControls = false;
			showChapterList = false;
		} else {
			showControls = true;
		}
		lastScrollY = y;
		updateVisiblePage();
		onReadingProgress();
	}

	function updateVisiblePage() {
		if (currentMode !== 'webtoon') return;
		const pageElements = document.querySelectorAll<HTMLElement>('#reader [data-reader-page-index]');
		if (!pageElements.length) return;

		const viewportCenter = window.innerHeight / 2;
		let closestIndex = 0;
		let closestDistance = Infinity;
		for (const element of pageElements) {
			const rect = element.getBoundingClientRect();
			const distance =
				viewportCenter < rect.top
					? rect.top - viewportCenter
					: viewportCenter > rect.bottom
						? viewportCenter - rect.bottom
						: 0;
			if (distance < closestDistance) {
				closestDistance = distance;
				closestIndex = Number(element.dataset.readerPageIndex);
			}
			if (distance === 0) break;
		}
		if (Number.isFinite(closestIndex)) currentPageIndex = closestIndex;
	}

	function handleMouseMove() {
		showControls = true;
	}

	function prevPage() {
		if (currentPageIndex > 0) currentPageIndex--;
	}

	function nextPage() {
		if (currentPageIndex < pages.length - 1) {
			currentPageIndex++;
			return;
		}
		if (readerSettings.chapterFlow === 'infinite') {
			const previousLength = pages.length;
			void loadNextInfiniteChapter().then(() => {
				if (pages.length > previousLength) currentPageIndex = previousLength;
			});
		} else if (readerSettings.continueNext && nextChapter) {
			scheduleNextChapter();
		}
	}

	function goToPage(index: number) {
		if (!Number.isInteger(index) || index < 0 || index >= pages.length) return;
		currentPageIndex = index;
		if (currentMode === 'webtoon') {
			document
				.querySelector<HTMLElement>(`#reader [data-reader-page-index="${index}"]`)
				?.scrollIntoView({ behavior: 'smooth', block: 'center' });
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			showChapterList = false;
			showPageList = false;
			showReaderSettings = false;
		}
		if (currentMode !== 'webtoon') {
			if (e.key === 'ArrowLeft') currentMode === 'ltr' ? prevPage() : nextPage();
			if (e.key === 'ArrowRight') currentMode === 'ltr' ? nextPage() : prevPage();
		}
	}

	function toggleDataSaver() {
		dataSaver = !dataSaver;
		setPreferences({ mangaDataSaver: dataSaver });
		imgEpoch++;
		currentPageIndex = 0;
		if (currentMode === 'webtoon') window.scrollTo(0, 0);
	}

	function setImageQuality(value: number) {
		imageQuality = value;
		localStorage.setItem('imageQuality', String(imageQuality));
		if (dataSaver) {
			imgEpoch++;
			currentPageIndex = 0;
			if (currentMode === 'webtoon') window.scrollTo(0, 0);
		}
	}

	function findFollowingChapter(chapter: { id?: string } | null | undefined) {
		if (!chapter?.id) return null;
		const index = chapters.findIndex((item) => chapterIdMatches(normChapterId(item.id), normChapterId(chapter.id)));
		return index >= 0 ? (chapters[index + 1] ?? null) : null;
	}

	async function loadNextInfiniteChapter() {
		if (infiniteLoading || !readerSettingsReady || readerSettings.chapterFlow !== 'infinite') return;
		const target = infiniteExhausted ? null : (infiniteNextChapter ?? nextChapter);
		const targetId = normChapterId(target?.id);
		if (!targetId || !target) return;

		infiniteLoading = true;
		infiniteLoadError = '';
		try {
			const fetchedPages: string[] = [];
			let start = 0;
			let hasMore = true;
			while (hasMore) {
				const params = new URLSearchParams({
					source: String(source),
					chapterId: `/${targetId}`,
					start: String(start),
					count: '60'
				});
				const response = await fetch(`/api/pages?${params.toString()}`);
				if (!response.ok) throw new Error(`Failed to load chapter (${response.status})`);
				const result = (await response.json()) as {
					pages?: string[];
					hasMore?: boolean;
				};
				const batch = Array.isArray(result.pages) ? result.pages : [];
				if (!batch.length) break;
				fetchedPages.push(...batch);
				start += batch.length;
				hasMore = Boolean(result.hasMore);
			}
			if (!fetchedPages.length) throw new Error('No pages found for the next chapter');

			infiniteBoundaries = [
				...infiniteBoundaries,
				{
					start: pages.length,
					title: String(target.title || `Chapter ${target.number ?? ''}`).trim()
				}
			];
			pages = [...pages, ...fetchedPages];
			infiniteNextChapter = findFollowingChapter(target);
			infiniteExhausted = !infiniteNextChapter;
		} catch (error) {
			console.error('[reader] infinite chapter load failed', targetId, error);
			infiniteLoadError = error instanceof Error ? error.message : 'Failed to load next chapter';
		} finally {
			infiniteLoading = false;
		}
	}

	function scheduleNextChapter() {
		if (!nextChapter || continueCountdown > 0) return;
		continueCountdown = 5;
		continueTimer = setInterval(() => {
			continueCountdown -= 1;
			if (continueCountdown <= 0) {
				if (continueTimer) clearInterval(continueTimer);
				continueTimer = null;
				void goToChapter(nextChapter);
			}
		}, 1000);
	}

	function observeInfiniteEnd(node: HTMLElement) {
		infiniteObserver?.disconnect();
		if (typeof IntersectionObserver === 'undefined') {
			const check = () => {
				const visible = node.getBoundingClientRect().top <= window.innerHeight;
				if (!visible) {
					if (continueTimer) clearInterval(continueTimer);
					continueTimer = null;
					continueCountdown = 0;
				} else if (readerSettings.chapterFlow === 'infinite') {
					void loadNextInfiniteChapter();
				} else if (readerSettings.continueNext) {
					scheduleNextChapter();
				}
			};
			window.addEventListener('scroll', check, { passive: true });
			window.addEventListener('resize', check, { passive: true });
			return {
				destroy() {
					window.removeEventListener('scroll', check);
					window.removeEventListener('resize', check);
				}
			};
		}
		infiniteObserver = new IntersectionObserver((entries) => {
			const visible = entries.some((entry) => entry.isIntersecting);
			if (!visible) {
				if (continueTimer) clearInterval(continueTimer);
				continueTimer = null;
				continueCountdown = 0;
				return;
			}
			if (readerSettings.chapterFlow === 'infinite') {
				void loadNextInfiniteChapter();
			} else if (readerSettings.continueNext && nextChapter && continueCountdown === 0) {
				scheduleNextChapter();
			}
		});
		infiniteObserver.observe(node);
		return {
			destroy() {
				infiniteObserver?.disconnect();
				infiniteObserver = null;
				if (continueTimer) clearInterval(continueTimer);
				continueTimer = null;
			}
		};
	}

	function scrollToTop() {
		window.scrollTo({ top: 0, behavior: 'smooth' });
	}

	function jumpToTopInstant() {
		try {
			window.scrollTo({
				top: 0,
				left: 0,
				behavior: 'instant' as ScrollBehavior
			});
		} catch {
			try {
				window.scrollTo(0, 0);
			} catch {
				/* ignore */
			}
		}
	}

	async function goToChapter(target: unknown) {
		flushMangaProgress();
		showChapterList = false;
		if (!target) return;
		let rawId =
			typeof target === 'object' && target !== null
				? (target as { id?: string; slug?: string }).id || (target as { slug?: string }).slug
				: target;
		if (!rawId) return;
		const cleanId = normChapterId(rawId);
		if (!cleanId) return;
		if (chapterIdMatches(cleanId, normChapterId(chapterId)) && pages.length > 0) return;

		// Mark pending — keep current pages visible until new chapter is ready
		// (do NOT scrollTo top or pages=[] here; that causes the "scroll up then change" flash)
		pendingChapterId = cleanId;
		chapterLoading = true;

		try {
			const targetChapter = chapters.find((ch) => chapterIdMatches(normChapterId(ch.id), cleanId));
			const row = await getOfflineMangaChapter(String(source), cleanId, {
				mangaTitle: String(mangaInfo?.title || ''),
				mangaId: String(mangaInfo?.id || ''),
				chapterTitle: String(targetChapter?.title || ''),
				allowDisk: true
			});
			if (row?.pages?.length) {
				revokeOfflineUrls();
				const total = Math.min(row.pages.length, 40);
				const BATCH = 3;
				const urls: string[] = [];
				for (let i = 0; i < total; i++) {
					try {
						urls.push(URL.createObjectURL(row.pages[i].blob));
					} catch {
						break;
					}
					if (i === Math.min(BATCH, total) - 1 || i === total - 1) {
						offlineObjectUrls = urls.slice();
						pages = urls.slice();
						offlineMode = true;
						chapterLoading = false;
						currentPageIndex = 0;
						imgEpoch += 1;
						jumpToTopInstant();
					}
					if (i < total - 1 && (i + 1) % BATCH === 0) {
						await new Promise((r) => setTimeout(r, 32));
					}
				}
				try {
					await goto(`/manga-reader/${source}/${cleanId}`, {
						replaceState: true,
						invalidateAll: false,
						noScroll: true
					});
				} catch (e) {
					console.warn('[reader] offline goto', e);
				}
				pendingChapterId = null;
				requestAnimationFrame(() => jumpToTopInstant());
				return;
			}
		} catch (e) {
			console.warn('[reader] offline prefetch', e);
		}

		try {
			await goto(`/manga-reader/${source}/${cleanId}`, {
				replaceState: true,
				invalidateAll: true,
				noScroll: true
			});
		} catch (e) {
			console.error('[reader] goToChapter failed', e);
			pendingChapterId = null;
			chapterLoading = false;
		}

		const asked = cleanId;
		setTimeout(() => {
			if (pendingChapterId === asked) {
				pendingChapterId = null;
				chapterLoading = false;
				pages = rawPages ?? [];
				currentPageIndex = 0;
				jumpToTopInstant();
			}
		}, 12000);
	}

	function isChapterOffline(id: unknown): boolean {
		const chapterId = normChapterId(id);
		return Boolean(
			chapterId && [...offlineChapterIds].some((offlineId) => chapterIdMatches(normChapterId(offlineId), chapterId))
		);
	}

	async function refreshOfflineStatus() {
		if (!browser || !source || !chapterId) {
			isOfflineChapter = false;
			offlineChapterIds = new Set();
			return;
		}
		const cid = String(chapterId ?? '');
		try {
			if (mangaInfo?.id) {
				await ensureLibraryLoaded();
				const ids = getOfflineChapterIds(source, String(mangaInfo.id));
				const savedChapters = await listOfflineMangaChapters(source, String(mangaInfo.id));
				offlineChapterIds = new Set([...ids, ...savedChapters.map((chapter) => chapter.chapterId)]);
				const alt = cid.startsWith('/') ? cid.slice(1) : `/${cid}`;
				isOfflineChapter =
					[...offlineChapterIds].some((id) => chapterIdMatches(normChapterId(id), normChapterId(cid))) ||
					ids.has(cid) ||
					ids.has(alt);
				if (!isOfflineChapter && (await hasOfflineMangaChapter(String(source), cid))) {
					isOfflineChapter = true;
					offlineChapterIds = new Set([...offlineChapterIds, cid]);
				}
				return;
			}
			isOfflineChapter = await hasOfflineMangaChapter(String(source), cid);
			offlineChapterIds = isOfflineChapter ? new Set([cid]) : new Set();
		} catch {
			isOfflineChapter = false;
		}
	}

	$effect(() => {
		chapterId;
		mangaInfo;
		source;
		if (browser) void refreshOfflineStatus();
	});

	$effect(() => {
		if (!browser) return;
		refreshReadChapters();
		const onReadChaptersChanged = () => refreshReadChapters();
		window.addEventListener('read-chapters-changed', onReadChaptersChanged);
		const onLibrary = () => void refreshOfflineStatus();
		window.addEventListener('library-changed', onLibrary);
		return () => {
			window.removeEventListener('read-chapters-changed', onReadChaptersChanged);
			window.removeEventListener('library-changed', onLibrary);
		};
	});

	async function removeOfflineChapter(chapter: { id?: string | number }) {
		const targetChapterId = String(chapter?.id ?? '');
		if (!targetChapterId || !source) return;
		try {
			await deleteOfflineChapter(String(source), targetChapterId, false);
			await removeChapterFromLibrary(
				String(source),
				String((mangaInfo as { id?: string } | null)?.id || ''),
				targetChapterId
			);
			await refreshOfflineStatus();
			offlineChapterIds = new Set([...offlineChapterIds].filter((id) => id !== targetChapterId));
		} catch (error) {
			console.error('[remove offline manga chapter]', error);
		}
	}

	async function handleDownload(chapter: { id?: string | number; title?: string } | null = null) {
		const targetChapterId = String(chapter?.id ?? chapterId ?? '');
		if (isDownloading || !targetChapterId || !source) return;
		isDownloading = true;
		downloadingChapterId = targetChapterId;
		downloadPercent = 0;
		downloadText = 'Preparing download…';

		try {
			startBackgroundMangaDownload({
				source: String(source),
				chapterId: targetChapterId,
				pageUrls:
					chapterIdMatches(normChapterId(targetChapterId), normChapterId(chapterId)) && pages?.length
						? [...pages]
						: undefined,
				useReaderDom:
					chapterIdMatches(normChapterId(targetChapterId), normChapterId(chapterId)) &&
					!SORA_SOURCES.has(String(source)),
				concurrency: 6,
				chapterTitle:
					chapter?.title ||
					(chapterIdMatches(normChapterId(targetChapterId), normChapterId(chapterId))
						? (currentChapter as { title?: string } | null)?.title
						: undefined) ||
					targetChapterId,
				mangaTitle: (mangaInfo as { title?: string } | null)?.title || 'Manga',
				mangaId: (mangaInfo as { id?: string } | null)?.id ? String((mangaInfo as { id?: string }).id) : undefined,
				synopsis: (mangaInfo as { description?: string } | null)?.description,
				genres: (mangaInfo as { genres?: string[] } | null)?.genres,
				author: (mangaInfo as { author?: string } | null)?.author,
				artist: (mangaInfo as { artist?: string } | null)?.artist,
				type: (mangaInfo as { type?: string } | null)?.type,
				cover: (mangaInfo as { cover?: string } | null)?.cover || '',
				onProgress: (p) => {
					if (p.phase === 'pages') {
						downloadText = p.message || 'Fetching pages…';
						downloadPercent = 5;
					} else if (p.phase === 'images') {
						downloadText = p.message || `Downloading ${p.current}/${p.total}`;
						downloadPercent = p.total > 0 ? Math.round((p.current / p.total) * 90) : 10;
					} else if (p.phase === 'zip' || p.phase === 'disk') {
						downloadText = p.message || 'Saving…';
						downloadPercent = 95;
					} else if (p.phase === 'done') {
						downloadText = p.message || 'Saved for offline reading';
						downloadPercent = 100;
						isDownloading = false;
					} else if (p.phase === 'error') {
						downloadText = p.message || 'Failed';
						isDownloading = false;
					}
				}
			});
			offlineChapterIds = new Set([...offlineChapterIds, targetChapterId]);
			if (chapterIdMatches(normChapterId(targetChapterId), normChapterId(chapterId))) {
				await refreshOfflineStatus();
			}
			downloadPercent = 100;
			if (!downloadText || downloadText.startsWith('Downloading')) {
				downloadText = isOfflineChapter ? 'Saved for offline reading' : 'Done!';
			}
		} catch (err: any) {
			downloadText = 'Failed: ' + (err?.message || 'unknown');
			isDownloading = false;
		}
	}

	onMount(() => {
		if (typeof window !== 'undefined') {
			const u = new URL(window.location.href);
			if (u.searchParams.has('server')) {
				u.searchParams.delete('server');
				const clean = u.pathname + (u.search ? u.search : '') + u.hash;
				history.replaceState(history.state, '', clean);
			}
		}
		syncTheme();
		const obs = new MutationObserver(syncTheme);
		obs.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class']
		});

		const preferences = getPreferences();
		currentMode = preferences.mangaReaderMode;
		readerSettings.pageDisplay = currentMode === 'webtoon' ? 'vertical' : 'page';
		dataSaver = preferences.mangaDataSaver;
		imageQuality = parseInt(localStorage.getItem('imageQuality') || '600', 10);
		const savedSettings = localStorage.getItem('mangaReaderSettings');
		try {
			const saved = JSON.parse(savedSettings || '{}') as Partial<typeof readerSettings>;
			if (saved.chapterFlow === 'standard' || saved.chapterFlow === 'infinite') {
				readerSettings.chapterFlow = saved.chapterFlow;
			}
			if (saved.pageDisplay === 'vertical' || saved.pageDisplay === 'page') {
				readerSettings.pageDisplay = saved.pageDisplay;
			}
			if (saved.imageFit === 'width' || saved.imageFit === 'height' || saved.imageFit === 'original') {
				readerSettings.imageFit = saved.imageFit;
			}
			if (Number.isFinite(saved.pageGap)) readerSettings.pageGap = Math.max(0, Math.min(40, Number(saved.pageGap)));
			if (typeof saved.autoScroll === 'boolean') readerSettings.autoScroll = saved.autoScroll;
			if (Number.isFinite(saved.autoScrollSpeed)) {
				readerSettings.autoScrollSpeed = Math.max(
					0.1,
					Math.min(3, Number(saved.autoScrollSpeed)),
				);
			}
			if (typeof saved.continueNext === 'boolean') readerSettings.continueNext = saved.continueNext;
			if (
				saved.background === 'default' ||
				saved.background === 'black' ||
				saved.background === 'charcoal' ||
				saved.background === 'paper'
			) {
				readerSettings.background = saved.background;
			}
			if (Number.isFinite(saved.brightness))
				readerSettings.brightness = Math.max(50, Math.min(100, Number(saved.brightness)));
			if (Number.isFinite(saved.preloadDepth))
				readerSettings.preloadDepth = Math.max(0, Math.min(5, Number(saved.preloadDepth)));
			if (typeof saved.adaptiveLoading === 'boolean') readerSettings.adaptiveLoading = saved.adaptiveLoading;
		} catch (error) {
			console.warn('[reader] failed to load reader settings', error);
		}
		readerSettingsReady = true;

		return () => obs.disconnect();
	});

	$effect(() => {
		if (!browser || !readerSettingsReady) return;
		localStorage.setItem('mangaReaderSettings', JSON.stringify(readerSettings));
	});

	$effect(() => {
		const mode = currentMode;
		if (!browser || !readerSettingsReady) return;
		readerSettings.pageDisplay = mode === 'webtoon' ? 'vertical' : 'page';
		if (getPreferences().mangaReaderMode !== mode) {
			setPreferences({ mangaReaderMode: mode });
		}
	});

	$effect(() => {
		const enabled = readerSettings.autoScroll;
		const speed = readerSettings.autoScrollSpeed;
		const mode = currentMode;
		if (!enabled) {
			if (autoScrollTimer) clearInterval(autoScrollTimer);
			autoScrollTimer = null;
			return;
		}
		const interval = mode === 'webtoon' ? 50 : Math.max(400, 3000 / speed);
		autoScrollTimer = setInterval(() => {
			if (mode === 'webtoon') {
				window.scrollBy(0, 10 * speed);
			} else if (currentPageIndex < pages.length - 1) {
				nextPage();
			} else {
				nextPage();
			}
		}, interval);
		return () => {
			if (autoScrollTimer) clearInterval(autoScrollTimer);
			autoScrollTimer = null;
		};
	});

	$effect(() => {
		const shouldContinue = readerSettings.continueNext;
		if (!shouldContinue && continueTimer) {
			clearInterval(continueTimer);
			continueTimer = null;
			continueCountdown = 0;
		}
	});

	$effect(() => {
		const currentId = chapterId;
		const following = nextChapter;
		if (!currentId) return;
		infiniteNextChapter = following ?? null;
		infiniteExhausted = false;
		infiniteBoundaries = [];
		infiniteLoadError = '';
		continueCountdown = 0;
		if (continueTimer) clearInterval(continueTimer);
		continueTimer = null;
	});

	$effect(() => {
		if (!browser) return;
		const mid = mangaInfo?.id;
		const cid = chapterId;
		const src = source;
		if (!mid || !cid) return;
		const title = currentChapter?.title || `Chapter ${currentChapter?.number || 0}`;
		const num = currentChapter?.number || 0;
		markChapterRead(src, mid, cid, num);
		scrollProgress = 0;
		scrollTrackingArmed = false;
		saveReading({
			mangaId: mid,
			mangaSlug: mangaInfo?.slug || '',
			mangaTitle: mangaInfo?.title || '',
			cover: mangaInfo?.cover || '',
			chapterId: cid,
			chapterTitle: title,
			chapterNumber: num,
			sourceId: src,
			scrollProgress: 0
		});
	});

	$effect(() => {
		const _mode = currentMode;
		const _idx = currentPageIndex;
		const _len = pages?.length || 0;
		if (_mode !== 'webtoon' && _len > 0) {
			onReadingProgress();
		}
	});

	$effect(() => {
		if (!browser) return;
		const onVis = () => {
			if (document.visibilityState === 'hidden') flushMangaProgress();
		};
		window.addEventListener('beforeunload', flushMangaProgress);
		document.addEventListener('visibilitychange', onVis);
		return () => {
			flushMangaProgress();
			window.removeEventListener('beforeunload', flushMangaProgress);
			document.removeEventListener('visibilitychange', onVis);
		};
	});

	let pageTitle = $derived(
		mangaInfo?.title ? `${mangaInfo.title} - ${currentChapter?.title || 'Chapter'} | RokuYomu` : 'Reader | RokuYomu'
	);
	let pageDesc = $derived(
		mangaInfo?.title
			? `Baca ${mangaInfo.title}${currentChapter?.title ? ` — ${currentChapter.title}` : ''} di RokuYomu`
			: 'Baca chapter manga di RokuYomu'
	);
	let pageImage = $derived(
		mangaInfo?.cover && /^https?:\/\//i.test(String(mangaInfo.cover).trim()) ? String(mangaInfo.cover).trim() : ''
	);

	$effect(() => {
		if (!browser || offlineMode) return;
		if (infiniteBoundaries.length > 0) return;
		if (!autoDownloadOnRead) return;
		const src = String(source || '');
		const cid = String(chapterId ?? '');
		const list = pages;
		if (!src || !cid || !Array.isArray(list) || list.length === 0) return;
		if (list.some((u) => String(u).startsWith('blob:'))) return;

		const chTitle =
			(currentChapter && typeof currentChapter === 'object' && 'title' in currentChapter
				? String((currentChapter as { title?: string }).title || '')
				: '') || 'Chapter';
		void autoDownloadMangaChapter({
			source: src,
			chapterId: cid,
			chapterTitle: chTitle,
			mangaTitle: (mangaInfo as { title?: string } | null)?.title || 'Manga',
			mangaId: (mangaInfo as { id?: string } | null)?.id || '',
			synopsis: (mangaInfo as { description?: string } | null)?.description,
			genres: (mangaInfo as { genres?: string[] } | null)?.genres,
			author: (mangaInfo as { author?: string } | null)?.author,
			artist: (mangaInfo as { artist?: string } | null)?.artist,
			type: (mangaInfo as { type?: string } | null)?.type,
			cover: (mangaInfo as { cover?: string } | null)?.cover || '',
			pageUrls: list.filter(Boolean)
		}).then(() => refreshOfflineStatus());
	});
</script>

<svelte:window onkeydown={handleKeydown} onpointerdown={handlePointerDown} onscroll={handleScroll} />

<svelte:head>
	<title>{pageTitle}</title>
	<meta name="description" content={pageDesc} />

	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="RokuYomu" />
	<meta property="og:title" content={pageTitle} />
	<meta property="og:description" content={pageDesc} />
	{#if pageImage}
		<meta property="og:image" content={pageImage} />
	{/if}

	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={pageTitle} />
	<meta name="twitter:description" content={pageDesc} />
	{#if pageImage}
		<meta name="twitter:image" content={pageImage} />
	{/if}
</svelte:head>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="relative flex min-h-screen flex-col font-['Kodchasan',sans-serif]
		{readerSettings.background === 'paper' ||
		(readerSettings.background === 'default' && !isDarkMode)
			? 'text-zinc-900'
			: 'text-zinc-100'}"
	style:background-color={readerSettings.background === 'default'
		? isDarkMode
			? '#000000'
			: '#f1f5f9'
		: readerSettings.background === 'paper'
			? '#f3e8d0'
			: readerSettings.background === 'charcoal'
				? '#292929'
				: '#000000'}
	onmousemove={handleMouseMove}
>
	<DownloadFolderOnboarding />
	<DiskPermissionOverlay chapterKey={String(chapterId ?? '')} />
	<!-- Title bar -->
	<div
		class="relative z-10 px-4 py-3 text-center"
	>
		<p
			class="m-0 text-[1.02em] font-medium opacity-85
				{isDarkMode ? 'text-zinc-200' : 'text-zinc-700'}"
		>
			{#if mangaInfo?.title}{mangaInfo.title}{/if}
			{#if currentChapter?.title}
				{' '}{currentChapter.title}
			{:else}
				Loading chapter...
			{/if}
		</p>
	</div>

	<!-- Reader -->
	<main
		id="reader"
		class="relative mx-auto w-full max-w-[900px] flex-1 pb-20"
	>
		{#if chapterLoading}
			<div
				class="flex min-h-[50vh] flex-col items-center justify-center gap-3 py-16 text-center
					{isDarkMode ? 'text-zinc-500' : 'text-zinc-400'}"
			>
				<div class="reader-spinner h-9 w-9 animate-spin rounded-full border-2 border-t-transparent"></div>
				<p class="text-sm">Loading chapter…</p>
			</div>
		{:else if !pages?.length}
			<div
				class="py-16 text-center
					{isDarkMode ? 'text-zinc-500' : 'text-zinc-400'}"
			>
				Images not available
			</div>
		{:else if currentMode === 'webtoon'}
			{#each pages as pageUrl, i (imgEpoch + '-' + i)}
				{#if infiniteBoundaries.some((boundary) => boundary.start === i)}
					<div class="border-y border-current/10 px-4 py-4 text-center text-sm font-medium opacity-75">
						{infiniteBoundaries.find((boundary) => boundary.start === i)?.title}
					</div>
				{/if}
				<div
					class="w-full leading-none"
					data-reader-page-index={i}
					use:observeSoraImage={{
						url: pageUrl,
						index: i,
						source: String(source || ''),
						preloadDepth: readerSettings.preloadDepth,
						adaptiveLoading: readerSettings.adaptiveLoading
					}}
					style:margin-bottom="{readerSettings.pageGap}px"
				>
					{#if (needsSoraDescramble(pageUrl) || offlinePageBlobs[i]) && !soraObjectUrls[pageUrl]}
						<div
							class="flex aspect-[2/3] w-full flex-col items-center justify-center gap-2
								{isDarkMode ? 'bg-zinc-900 text-zinc-500' : 'bg-zinc-100 text-zinc-400'}"
						>
							{#if soraImageErrors[pageUrl]}
								<p class="text-sm">{soraImageErrors[pageUrl]}</p>
							{:else}
								<div class="reader-spinner h-7 w-7 animate-spin rounded-full border-2 border-t-transparent"></div>
								<p class="text-sm">Loading image…</p>
							{/if}
						</div>
					{:else}
						<img
							src={readerImageSrc(pageUrl, i)}
							alt="Page {i + 1}"
							class="block {readerSettings.imageFit === 'width'
								? 'w-full'
								: readerSettings.imageFit === 'height'
									? 'mx-auto h-[90vh] w-auto max-w-full object-contain'
									: 'mx-auto h-auto w-auto max-w-full'}"
							loading={i <= getEffectivePreloadDepth() ? 'eager' : 'lazy'}
							decoding="async"
							style:filter="brightness({readerSettings.brightness}%)"
							referrerpolicy="no-referrer"
							onerror={(event) => handleReaderImageError(event, pageUrl, i)}
						/>
					{/if}
				</div>
			{/each}
			<div use:observeInfiniteEnd class="px-4 py-4 text-center text-sm opacity-65">
				{#if infiniteLoading}
					Loading next chapter…
				{:else if infiniteLoadError}
					<span>{infiniteLoadError}</span>
					<button class="ml-2 underline" onclick={() => void loadNextInfiniteChapter()}>Retry</button>
				{:else if continueCountdown > 0}
					Opening next chapter in {continueCountdown}…
				{/if}
			</div>
		{:else}
			<div class="flex h-[calc(100vh-140px)] w-full items-center justify-center">
				{#key imgEpoch + '-' + currentPageIndex}
					{@const pageUrl = pages[currentPageIndex]}
					<div
						class="flex h-full w-full items-center justify-center"
						use:observeSoraImage={{
							url: pageUrl,
							index: currentPageIndex,
							source: String(source || ''),
							preloadDepth: readerSettings.preloadDepth,
							adaptiveLoading: readerSettings.adaptiveLoading
						}}
					>
						{#if (needsSoraDescramble(pageUrl) || offlinePageBlobs[currentPageIndex]) && !soraObjectUrls[pageUrl]}
							<div
								class="flex h-full w-full flex-col items-center justify-center gap-2
									{isDarkMode ? 'bg-zinc-900 text-zinc-500' : 'bg-zinc-100 text-zinc-400'}"
							>
								{#if soraImageErrors[pageUrl]}
									<p class="text-sm">{soraImageErrors[pageUrl]}</p>
								{:else}
									<div class="reader-spinner h-7 w-7 animate-spin rounded-full border-2 border-t-transparent"></div>
									<p class="text-sm">Loading image…</p>
								{/if}
							</div>
						{:else}
							<img
								src={readerImageSrc(pageUrl, currentPageIndex)}
								alt="Page {currentPageIndex + 1}"
								class={readerSettings.imageFit === 'width'
									? 'max-h-full w-full object-contain'
									: readerSettings.imageFit === 'height'
										? 'h-full max-w-full object-contain'
										: 'h-auto w-auto max-h-full max-w-full object-contain'}
								loading="eager"
								decoding="async"
								fetchpriority="high"
								style:filter="brightness({readerSettings.brightness}%)"
								referrerpolicy="no-referrer"
								onerror={(event) => handleReaderImageError(event, pageUrl, currentPageIndex)}
							/>
						{/if}
					</div>
				{/key}
			</div>
			<button
				onclick={() => (currentMode === 'ltr' ? prevPage() : nextPage())}
				disabled={currentMode === 'ltr' ? currentPageIndex === 0 : currentPageIndex >= pages.length - 1}
				class="absolute top-1/2 left-2 z-[200] -translate-y-1/2 border-0 bg-transparent text-[34px] disabled:opacity-20
					{isDarkMode ? 'text-white/80' : 'text-zinc-800/80'}"
			>
				‹
			</button>
			<button
				onclick={() => (currentMode === 'ltr' ? nextPage() : prevPage())}
				disabled={currentMode === 'ltr' ? currentPageIndex >= pages.length - 1 : currentPageIndex === 0}
				class="absolute top-1/2 right-2 z-[200] -translate-y-1/2 border-0 bg-transparent text-[34px] disabled:opacity-20
					{isDarkMode ? 'text-white/80' : 'text-zinc-800/80'}"
			>
				›
			</button>
		{/if}
		{#if currentMode !== 'webtoon' && (continueCountdown > 0 || infiniteLoading || infiniteLoadError)}
			<div
				class="fixed bottom-20 left-1/2 z-[400] -translate-x-1/2 rounded-xl bg-black/80 px-4 py-2 text-center text-sm text-white shadow-xl"
			>
				{#if infiniteLoading}
					Loading next chapter…
				{:else if infiniteLoadError}
					<span>{infiniteLoadError}</span>
					<button class="ml-2 underline" onclick={() => void loadNextInfiniteChapter()}>Retry</button>
				{:else}
					Opening next chapter in {continueCountdown}…
				{/if}
			</div>
		{/if}
	</main>

	<div
		class="fixed right-0 bottom-0 left-0 z-[100] flex justify-center gap-2 border-t px-2 py-3 sm:gap-[18px] sm:px-5
			{isDarkMode ? 'border-white/5' : 'border-transparent'}"
	>
		<button
			onclick={() => prevChapter && !chapterLoading && goToChapter(prevChapter)}
			disabled={!prevChapter || chapterLoading}
			aria-label="Previous chapter"
			title="Previous chapter"
			class="flex h-10 min-w-[64px] shrink-0 items-center justify-center gap-1 rounded-[15px] border px-2 text-[0.92em] backdrop-blur-md transition disabled:cursor-not-allowed disabled:opacity-30 sm:min-w-[90px] sm:px-[15px]
				{isDarkMode ? 'reader-nav-btn reader-nav-btn-dark' : 'reader-nav-btn reader-nav-btn-light'}"
		>
			<svg
				viewBox="0 0 24 24"
				width="20"
				height="20"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<path d="M13 5l-7 7 7 7" />
				<path d="M19 5l-7 7 7 7" opacity="0.6" />
			</svg>
		</button>

		<div class="relative pointer-events-auto" bind:this={chapterListContainer}>
			<button
				type="button"
				class="flex h-10 min-w-[72px] max-w-[min(42vw,13rem)] items-center justify-center gap-1 rounded-[15px] border px-2 text-[0.82em] transition
					{isDarkMode ? 'reader-nav-btn reader-nav-btn-dark' : 'reader-nav-btn reader-nav-btn-light'}"
				aria-label="Open chapter list"
				aria-expanded={showChapterList}
				aria-controls="manga-chapter-list"
				onclick={() => {
					showChapterList = !showChapterList;
				}}
			>
				<BookOpen class="h-4 w-4 shrink-0" />
				<span class="min-w-0 truncate">
					{currentChapter?.title || `Chapter ${currentChapter?.number ?? ''}`}
				</span>
				<ChevronDown class="h-3.5 w-3.5 shrink-0 transition {showChapterList ? 'rotate-180' : ''}" />
			</button>
			{#if showChapterList}
				<div
					id="manga-chapter-list"
					bind:this={chapterListElement}
					class="absolute bottom-[calc(100%+0.75rem)] left-1/2 z-[120] max-h-[50vh] w-[min(17rem,calc(100vw-7rem))] -translate-x-1/2 overflow-y-auto rounded-xl border shadow-xl sm:max-h-[60vh] sm:w-[min(22rem,calc(100vw-1rem))]
						{isDarkMode ? 'border-white/10 bg-zinc-900/95 text-zinc-100' : 'border-zinc-200 bg-white/95 text-zinc-800'}"
				>
					<div
						class="sticky top-0 border-b px-2 py-1.5 text-xs font-semibold backdrop-blur sm:px-3 sm:py-2
							{isDarkMode ? 'border-white/10 bg-zinc-900/95' : 'border-zinc-200 bg-white/95'}"
					>
						Chapter list
					</div>
					{#each [...(chapters || [])].reverse() as chapter, i (`${chapter.id ?? chapter.title ?? i}`)}
						<div
							class="relative flex items-center overflow-hidden border-b px-2 last:border-b-0 transition
								{isDarkMode
								? isReadChapter(chapter)
									? 'border-white/5 bg-white/[0.035] text-zinc-500'
									: 'border-white/5'
								: isReadChapter(chapter)
									? 'border-zinc-100 bg-zinc-50 text-zinc-400'
									: 'border-zinc-100'}"
						>
							{#if downloadingChapterId === String(chapter.id ?? '')}
								<div class="absolute inset-x-0 top-0 z-10 h-1 overflow-hidden bg-zinc-800/80">
									<div
										class="h-full bg-emerald-500 transition-all duration-300 ease-out"
										style="width: {downloadPercent}%"
									></div>
								</div>
							{/if}
							<button
								type="button"
								class="min-w-0 flex-1 truncate py-2 pr-2 text-left text-sm transition sm:py-2.5
									{isReadChapter(chapter) ? 'opacity-60' : isDarkMode ? 'hover:bg-white/10' : 'hover:bg-zinc-100'}
									{chapterIdMatches(normChapterId(chapter.id), normChapterId(chapterId)) ||
								chapterIdMatches(normChapterId(chapter.id), normChapterId(currentChapter?.id))
									? 'reader-chapter-active font-medium'
									: ''}"
								data-chapter-id={normChapterId(chapter.id)}
								aria-current={chapterIdMatches(normChapterId(chapter.id), normChapterId(chapterId))
									? 'page'
									: undefined}
								onclick={() => goToChapter(chapter)}
							>
								{chapter.title}
							</button>
							{#if isChapterOffline(chapter.id)}
								<span
									class="flex h-7 w-7 shrink-0 items-center justify-center text-emerald-500 sm:h-8 sm:w-8"
									role="status"
									title="Chapter available offline"
									aria-label="Chapter available offline"
								>
									<WifiOff class="h-4 w-4" />
								</span>
							{/if}
							<button
								type="button"
								class="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition sm:h-8 sm:w-8
									{isChapterOffline(chapter.id)
									? 'text-violet-500'
									: isDarkMode
										? 'text-zinc-400 hover:bg-white/10 hover:text-emerald-400'
										: 'text-zinc-500 hover:bg-zinc-100 hover:text-emerald-600'}"
								aria-label="{isChapterOffline(chapter.id)
									? 'Hapus chapter offline'
									: 'Unduh chapter'}: {chapter.title || 'Chapter'}"
								title={downloadingChapterId === String(chapter.id ?? '')
									? downloadText
									: isChapterOffline(chapter.id)
										? 'Hapus chapter offline'
										: 'Unduh chapter'}
								disabled={isDownloading || !chapter.id}
								onclick={() => isChapterOffline(chapter.id) ? removeOfflineChapter(chapter) : handleDownload(chapter)}
							>
								{#if downloadingChapterId === String(chapter.id ?? '')}
									<span class="text-[9px] font-semibold tabular-nums">{downloadPercent}%</span>
								{:else if isChapterOffline(chapter.id)}
									<Trash2 class="h-4 w-4 text-red-500" />
								{:else}
									<Download class="h-4 w-4" />
								{/if}
							</button>
						</div>
					{:else}
						<p class="px-3 py-4 text-center text-xs opacity-60">No chapters available</p>
					{/each}
				</div>
			{/if}
		</div>

		{#if pages.length > 0}
			<div class="relative shrink-0" bind:this={pageListContainer}>
				<button
					type="button"
					class="flex h-10 min-w-[82px] items-center justify-center gap-1.5 rounded-[15px] border px-2 text-xs font-semibold tabular-nums shadow-lg backdrop-blur-md transition
						{isDarkMode
						? 'reader-nav-btn reader-nav-btn-dark'
						: 'reader-nav-btn reader-nav-btn-light'}"
					aria-label="Jump to page"
					aria-haspopup="listbox"
					aria-expanded={showPageList}
					aria-controls="manga-page-list"
					title="Jump to page"
					onclick={() => (showPageList = !showPageList)}
				>
					<span>{Math.min(currentPageIndex, pages.length - 1) + 1}/{pages.length}</span>
					<ChevronDown class="h-3.5 w-3.5 opacity-70 transition {showPageList ? 'rotate-180' : ''}" />
				</button>
				{#if showPageList}
					<div
						id="manga-page-list"
						class="absolute bottom-[calc(100%+0.65rem)] left-1/2 z-[130] w-40 -translate-x-1/2 overflow-hidden rounded-2xl border p-1.5 shadow-2xl backdrop-blur-xl
							{isDarkMode
							? 'border-white/10 bg-zinc-900/95 text-zinc-100'
							: 'border-zinc-200 bg-white/95 text-zinc-800'}"
					>
						<div class="px-2.5 py-2 text-[10px] font-bold uppercase tracking-[0.16em] opacity-50">
							Pages
						</div>
						<div role="listbox" aria-label="Pages" class="max-h-64 overflow-y-auto">
							{#each pages as _, index}
								<button
									type="button"
									role="option"
									aria-selected={currentPageIndex === index}
									class="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs transition
										{currentPageIndex === index
										? 'bg-violet-500/20 font-semibold text-violet-500'
										: isDarkMode
											? 'text-zinc-300 hover:bg-white/10'
											: 'text-zinc-700 hover:bg-zinc-100'}"
									onclick={() => {
										goToPage(index);
										showPageList = false;
									}}
								>
									<span>Page {index + 1}</span>
									<span class="tabular-nums opacity-60">{index + 1}/{pages.length}</span>
								</button>
							{/each}
						</div>
					</div>
				{/if}
			</div>
		{/if}

		<button
			onclick={() => nextChapter && !chapterLoading && goToChapter(nextChapter)}
			disabled={!nextChapter || chapterLoading}
			aria-label="Next chapter"
			title="Next chapter"
			class="flex h-10 min-w-[64px] shrink-0 items-center justify-center gap-1 rounded-[15px] border px-2 text-[0.92em] backdrop-blur-md transition disabled:cursor-not-allowed disabled:opacity-30 sm:min-w-[90px] sm:px-[15px]
				{isDarkMode ? 'reader-nav-btn reader-nav-btn-dark' : 'reader-nav-btn reader-nav-btn-light'}"
		>
			<svg
				viewBox="0 0 24 24"
				width="20"
				height="20"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<path d="M11 5l7 7-7 7" />
				<path d="M5 5l7 7-7 7" opacity="0.6" />
			</svg>
		</button>
	</div>

	<div class="fixed right-[15px] bottom-[78px] z-[320] flex flex-col items-center gap-2.5">
		<button
			onclick={scrollToTop}
			class="flex h-10 w-10 items-center justify-center rounded-full border-0 bg-[rgba(0,150,255,0.15)] text-[18px] text-[#4da6ff] backdrop-blur-md transition hover:scale-108 hover:bg-[rgba(0,150,255,0.25)]"
			title="Scroll to top"
		>
			<ChevronsUp class="h-5 w-5" />
		</button>

		<div class="relative z-[330]">
			<button
				onclick={() => {
					showReaderSettings = true;
					showChapterList = false;
				}}
				class="reader-gear flex h-[42px] w-[42px] items-center justify-center rounded-full border-0 bg-transparent text-[21px] transition hover:rotate-90"
				title="Settings"
			>
				<Settings class="h-6 w-6" strokeWidth={2} />
			</button>

		</div>

		<ReaderSettingsPanel
			bind:open={showReaderSettings}
			bind:settings={readerSettings}
			bind:mangaMode={currentMode}
			{dataSaver}
			{imageQuality}
			kind="manga"
			isDark={isDarkMode}
			onToggleDataSaver={toggleDataSaver}
			onImageQualityChange={setImageQuality}
			onClose={() => (showReaderSettings = false)}
		/>
	</div>
</div>

<style>
	.reader-nav-btn {
		background-color: color-mix(in srgb, var(--accent, #9333ea) 85%, transparent) !important;
		border-color: color-mix(in srgb, var(--accent, #9333ea) 40%, transparent) !important;
		color: #fff !important;
	}
	.reader-nav-btn:hover:not(:disabled) {
		background-color: var(--accent, #9333ea) !important;
		filter: brightness(1.05);
	}
	.reader-nav-btn-dark {
		background-color: color-mix(in srgb, var(--accent, #9333ea) 50%, transparent) !important;
		border-color: rgba(255, 255, 255, 0.15) !important;
		color: rgba(255, 255, 255, 0.9) !important;
	}
	.reader-nav-btn-dark:hover:not(:disabled) {
		background-color: color-mix(in srgb, var(--accent, #9333ea) 70%, transparent) !important;
	}
	.reader-gear {
		color: var(--accent, #a855f7) !important;
	}
	.reader-chapter-active {
		background-color: color-mix(in srgb, var(--accent, #a855f7) 25%, transparent) !important;
	}
	.reader-spinner {
		border-color: var(--accent, #8b5cf6);
		border-top-color: transparent;
	}
</style>
