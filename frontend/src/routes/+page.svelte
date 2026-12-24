<script lang="ts">
	import type { PageData } from './$types';
	import { goto, afterNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/stores';
	import { onMount } from 'svelte';
	import { ChevronLeft, ChevronRight, Loader2, ArrowRight } from 'lucide-svelte';
	import BrowseHeader from '$lib/components/BrowseHeader.svelte';
	import { getSourceMeta } from '$lib/utils/sourceMetadata';
	import { isNsfwConfirmed, setNsfwConfirmed } from '$lib/utils/nsfw';
	import { getLastSourceForKind, setImpl, type ContentKind } from '$lib/stores/impl';
	import { browser } from '$app/environment';
	import {
		putSourceCache,
		getSourceCache,
		latestScope
	} from '$lib/utils/sourceJsonCache';
	import coverNotFound from '$lib/assets/cover not found.jpg';
	import {
		getPreferences,
		subscribePreferences,
		type AppPreferences
	} from '$lib/stores/preferences';
	import {
		homepageGridClass,
		shouldHideBadge,
		r18CoverClass
	} from '$lib/utils/preferencesUi';

	type SectionItem = {
		sourceId: string;
		name: string;
		mangas: PageData['mangas'];
		page?: number;
		hasMore?: boolean;
	};

	const { data }: { data: PageData } = $props();

	const pageData = $derived(
		data as PageData & {
			isMulti?: boolean;
			preferredSources?: string[];
			homeLayout?: 'merged' | 'sectioned';
			sections?: SectionItem[];
			animeSources?: Array<{ id: string; name: string }>;
			animeSourcesError?: string | null;
			animeBrowseError?: string | null;
			movieSources?: Array<{ id: string; name: string }>;
			movieSourcesError?: string | null;
			movieBrowseError?: string | null;
			novelSources?: Array<{ id: string; name: string }>;
			novelSourcesError?: string | null;
			novelBrowseError?: string | null;
			mixedFeed?: boolean;
			browseKind?: ContentKind;
		}
	);

	let sources = $derived(pageData.sources);
	let animeSources = $derived(pageData.animeSources ?? []);
	let movieSources = $derived(pageData.movieSources ?? []);
	let novelSources = $derived(pageData.novelSources ?? []);
	let searchQueryOverride = $state<string | null>(null);
	let searchQuery = $derived(searchQueryOverride ?? pageData.searchQuery);
	function sourceWithMeta(id: string) {
		const clean = id.toLowerCase();
		return (
			sources.find((source) => source.id.toLowerCase() === clean) ??
			animeSources.find((source) => source.id.toLowerCase() === clean) ??
			movieSources.find((source) => source.id.toLowerCase() === clean) ??
			novelSources.find((source) => source.id.toLowerCase() === clean) ??
			clean
		);
	}
	let isMultiOverride = $state<boolean | null>(null);
	let isMulti = $derived(isMultiOverride ?? (pageData.isMulti ?? false));
	let preferredSources = $derived(pageData.preferredSources ?? []);
	let homeLayout = $derived(pageData.homeLayout ?? 'merged');

	let mangas = $state<PageData['mangas']>([]);
	let sections = $state<SectionItem[]>([]);
	let currentSource = $state<string | null>(null);
	let browseKind: ContentKind = $derived.by(() => {
		const kind = ($page.url.searchParams.get('kind') || '').toLowerCase();
		if (kind === 'anime' || kind === 'novel' || kind === 'comic' || kind === 'movie') return kind;
		const sourceId = currentSource;
		if (sourceId) {
			if (animeSources.some((source) => source.id.toLowerCase() === sourceId.toLowerCase())) {
				return 'anime';
			}
			if (movieSources.some((source) => source.id.toLowerCase() === sourceId.toLowerCase())) {
				return 'movie';
			}
			return novelSources.some((source) => source.id.toLowerCase() === sourceId.toLowerCase())
				? 'novel'
				: 'comic';
		}
		return pageData.browseKind ?? 'comic';
	});
	let isAnimeBrowse = $derived(browseKind === 'anime');
	let isMovieBrowse = $derived(browseKind === 'movie');
	let isMixedFeed = $derived(pageData.mixedFeed ?? false);
	let currentPage = $state(1);
	let skipNextServerSync = $state(false);
	let restoredStaleCache: {
		sourceId: string;
		page: number;
		data: PageData['mangas'];
	} | null = null;

	$effect(() => {
		const pd = pageData;
		const serverMangas = pd.mangas;
		const serverSections = pd.sections ?? [];
		const serverSource = pd.currentSource;
		const serverPage = pd.currentPage;

		if (skipNextServerSync) {
			skipNextServerSync = false;
			return;
		}
		mangas = serverMangas;
		sections = serverSections;
		currentSource = serverSource;
		currentPage = serverPage;
		searchQueryOverride = null;
		isMultiOverride = null;
	});

	let navGeneration = $state(0);
	let sourceRequestGeneration = 0;
	let activeSourceRequest: AbortController | null = null;

	async function updateBrowseUrl(params: URLSearchParams) {
		const query = params.toString();
		await goto(resolve(query ? `/?${query}` : '/'), {
			invalidateAll: true,
			keepFocus: true,
			noScroll: true
		});
	}

	async function fetchBrowseList(
		params: URLSearchParams,
		signal: AbortSignal
	): Promise<PageData['mangas']> {
		const kind = params.get('kind');
		const endpoint =
			kind === 'anime'
				? '/api/anime/browse'
				: kind === 'movie'
					? '/api/movie/browse'
					: '/api/browse';
		const response = await fetch(`${endpoint}?${params.toString()}`, { signal });
		if (!response.ok) {
			const result: unknown = await response.json().catch(() => null);
			const message =
				result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
					? result.error
					: `Browse request failed (${response.status}).`;
			throw new Error(message);
		}

		const result: unknown = await response.json();
		if (
			!result ||
			typeof result !== 'object' ||
			!('mangas' in result) ||
			!Array.isArray(result.mangas)
		) {
			throw new Error('Browse response did not contain a manga list.');
		}
		return result.mangas as PageData['mangas'];
	}

	function applySourceList(params: URLSearchParams, list: PageData['mangas']) {
		const sourceId = params.get('source') || '';
		const pageNum = Math.max(1, Number(params.get('page') || '1') || 1);
		const q = (params.get('q') || '').trim();

		mangas = list;
		sections = [];
		currentSource = sourceId;
		currentPage = pageNum;
		searchQueryOverride = q;
		selectedLang = params.get('lang') || 'all';
		selectedType = params.get('type') || 'all';
		isMultiOverride = false;
	}

	async function refreshSourceInBackground(
		params: URLSearchParams,
		generation: number,
		controller: AbortController
	) {
		const sourceId = params.get('source') || '';
		const pageNum = Math.max(1, Number(params.get('page') || '1') || 1);
		const q = (params.get('q') || '').trim();
		const lang = params.get('lang') || 'all';
		const type = params.get('type') || 'all';

		try {
			const list = await fetchBrowseList(params, controller.signal);
			if (generation !== sourceRequestGeneration || controller.signal.aborted) return;

			await putSourceCache({
				kind: q ? 'search' : 'latest',
				sourceId,
				scope: sourceCacheScope({ page: pageNum, lang, type, q }, params.get('kind')),
				data: list
			});
			if (generation !== sourceRequestGeneration || controller.signal.aborted) return;
			if (
				currentSource !== sourceId ||
				currentPage !== pageNum ||
				searchQuery !== q ||
				selectedLang !== lang ||
				selectedType !== type ||
				isMulti
			) {
				return;
			}

			applySourceList(params, list);
			restoredStaleCache = null;
			sourceLoadError = '';
		} catch (error) {
			if (controller.signal.aborted || generation !== sourceRequestGeneration) return;
			console.warn('[Browse] background refresh failed:', error);
			sourceLoadError = 'Showing cached results; refresh failed.';
		} finally {
			if (generation === sourceRequestGeneration) activeSourceRequest = null;
		}
	}

	async function tryRestoreFromClientCache(expectedUrl: string, generation: number): Promise<boolean> {
		if (!browser) return false;
		const url = new URL(expectedUrl, "http://local");
		const q = (url.searchParams.get('q') || '').trim();
		const lang = url.searchParams.get('lang') || 'all';
		const type = url.searchParams.get('type') || 'all';
		const sp = url.searchParams.get("sp") || "";
		const targetSource = url.searchParams.get("source") || "";
		const pageNum = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);

		// Single source
		if (targetSource) {
			const hit = await getSourceCache({
				kind: q ? "search" : "latest",
				sourceId: targetSource,
				scope: sourceCacheScope({ page: pageNum, lang, type, q }, url.searchParams.get('kind'))
			});
	
			if (generation !== navGeneration) return false;
			const now = window.location.pathname + window.location.search;
			const want = (url.pathname === "/" ? "/" : url.pathname) + url.search;
			if (now !== want) return false;
			if (hit && Array.isArray(hit.data)) {
				const params = new URLSearchParams(url.searchParams);
				const requestGeneration = ++sourceRequestGeneration;
				activeSourceRequest?.abort();
				activeSourceRequest = null;
				applySourceList(params, hit.data as PageData['mangas']);
				restoredStaleCache = hit.fresh
					? null
					: { sourceId: targetSource, page: pageNum, data: mangas };
				sourceLoadError = '';

				if (!hit.fresh) {
					const controller = new AbortController();
					activeSourceRequest = controller;
					void refreshSourceInBackground(params, requestGeneration, controller);
				}
				return true;
			}
			return false;
		}

		const prefs = preferredSources;
		const sourceCatalog = [...sources, ...animeSources, ...movieSources, ...novelSources];
		const layout = homeLayout;
		const multi = isMulti;
		if (multi && layout === "sectioned" && prefs.length) {
			const spMap: Record<string, number> = {};
			if (sp) {
				for (const part of sp.split(",")) {
					const idx = part.lastIndexOf(":");
					if (idx > 0) {
						const id = part.slice(0, idx);
						const n = Number(part.slice(idx + 1));
						if (id && Number.isFinite(n) && n > 0) spMap[id] = n;
					}
				}
			}
			const nextSections: SectionItem[] = [];
			let allFresh = true;
			for (const sid of prefs) {
				const p = spMap[sid] || 1;
				const hit = await getSourceCache({
					kind: q ? "search" : "latest",
					sourceId: sid,
					scope: sourceCacheScope({ page: p, lang, type, q }, url.searchParams.get('kind'))
				});
				if (generation !== navGeneration) return false;
				if (hit?.fresh && Array.isArray(hit.data) && hit.data.length > 0) {
					const name = sourceCatalog.find((s) => s.id === sid)?.name || sid;
					nextSections.push({
						sourceId: sid,
						name,
						mangas: hit.data as any,
						page: p,
						hasMore: (hit.data as any[]).length >= 20 || p > 1
					});
				} else {
					allFresh = false;
					break;
				}
			}
			if (generation !== navGeneration) return false;
			const now = window.location.pathname + window.location.search;
			const want = (url.pathname === "/" ? "/" : url.pathname) + url.search;
			if (now !== want) return false;
			if (allFresh && nextSections.length === prefs.length) {
				sections = nextSections;
				mangas = [];
				currentSource = null;
				skipNextServerSync = true;
				return true;
			}
		}
		return false;
	}

	afterNavigate(async ({ type, to, from }) => {
		if (!browser) return;
		navGeneration += 1;
		const generation = navGeneration;

		if (type !== "popstate") return;
		if (!to || to.url.pathname !== "/") return;

		if (!to.url.searchParams.get('source')) {
			sourceRequestGeneration += 1;
			activeSourceRequest?.abort();
			activeSourceRequest = null;
			restoredStaleCache = null;
			searchQueryOverride = null;
			isMultiOverride = null;
			mangas = pageData.mangas;
			sections = pageData.sections ?? [];
			currentSource = pageData.currentSource;
			currentPage = pageData.currentPage;
		}

		const expected = to.url.pathname + to.url.search;
		const restored = await tryRestoreFromClientCache(expected, generation);
		if (restored && generation === navGeneration) {
			loading = false;
		}
	});

	let loading = $state(false);
	let sourceLoadError = $state('');
	let isDarkMode = $state(true);
	let jumpPageInput = $state('');
	let sectionJumpInputs = $state<Record<string, string>>({});
	let scrollToSourceId = $state<string | null>(null);

	let showAgeGate = $state(false);
	let nsfwBlocked = $state(false);

	let selectedLang = $state($page.url.searchParams.get('lang') || 'all');
	let selectedType = $state($page.url.searchParams.get('type') || 'all');
	let prefs = $state<AppPreferences>(getPreferences());

	$effect(() => {
		if (!browser) return;
		const src = currentSource;
		const list = mangas;
		const page = currentPage;
		const q = searchQuery || '';
		const lang = selectedLang || 'all';
		const type = selectedType || 'all';
		const isUnchangedStaleCache =
			restoredStaleCache?.sourceId === src &&
			restoredStaleCache.page === page &&
			restoredStaleCache.data === list;
		if (src && Array.isArray(list) && list.length > 0 && !isUnchangedStaleCache) {
			void putSourceCache({
				kind: q ? 'search' : 'latest',
				sourceId: src,
				scope: sourceCacheScope({ page, lang, type, q }),
				data: list
			});
		}
		for (const sec of sections) {
			if (!sec?.sourceId || !sec.mangas?.length) continue;
			void putSourceCache({
				kind: 'latest',
				sourceId: sec.sourceId,
				scope: sourceCacheScope({
					page: sec.page || 1,
					lang,
					type,
					q
				}),
				data: sec.mangas
			});
		}
	});

	$effect(() => {
		selectedLang = $page.url.searchParams.get('lang') || 'all';
		selectedType = $page.url.searchParams.get('type') || 'all';
		jumpPageInput = '';
		loading = false;
	});

	function checkR18Gate() {
		const src = currentSource || '';
		if (src && getSourceMeta(sourceWithMeta(src)).isR18 && !isNsfwConfirmed()) {
			nsfwBlocked = true;
			showAgeGate = true;
		} else {
			nsfwBlocked = false;
			showAgeGate = false;
		}
	}

	function confirmAge() {
		setNsfwConfirmed(true);
		showAgeGate = false;
		nsfwBlocked = false;
	}

	function cancelAgeGate() {
		showAgeGate = false;
		goto('/', { invalidateAll: true });
	}

	onMount(() => {
		const updateTheme = () => {
			isDarkMode = document.documentElement.classList.contains('dark');
		};
		updateTheme();
		checkR18Gate();
		const observer = new MutationObserver(updateTheme);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class']
		});

		try {
			const url = new URL(window.location.href);
			const source = url.searchParams.get('source');
			const hasSource = !!source;
			const needsAnimeKind =
				!url.searchParams.has('kind') &&
				!!source &&
				getLastSourceForKind('anime')?.toLowerCase() === source.toLowerCase();

			if (hasSource && !needsAnimeKind) {
				void tryRestoreFromClientCache(
					url.pathname + url.search,
					navGeneration
				);
			}
		} catch (e) {
			console.warn('[restore source]', e);
		}

		const unsubPrefs = subscribePreferences((p) => {
			prefs = p;
		});

		return () => {
			observer.disconnect();
			unsubPrefs();
			sourceRequestGeneration += 1;
			activeSourceRequest?.abort();
		};
	});

	$effect(() => {
		const _ = currentSource;
		if (typeof window !== 'undefined') checkR18Gate();
	});

	function proxyImage(url: string, sourceId?: string, w = 200): string {
		const src = sourceId || currentSource;
		if (!url || !src) return '';
		let u = String(url).trim();
		if (u.startsWith('//')) u = 'https:' + u;
		if (/wsrv\.nl|images\.weserv\.nl/i.test(u)) return u;

		const params = new URLSearchParams({
			url: u,
			source: src,
			w: String(w)
		});
		return `/api/proxy?${params.toString()}`;
	}

	function onCoverError(e: Event) {
		const img = e.currentTarget as HTMLImageElement;
		const original = img.dataset.original;
		const src = img.dataset.source || currentSource;

		if (!original || !src || img.dataset.fallback === '1') {
			img.src = coverNotFound;
			img.onerror = null;
			return;
		}

		img.dataset.fallback = '1';
		img.src = `/api/proxy?url=${encodeURIComponent(original)}&source=${src}`;
	}

	function seriesHref(manga: PageData['mangas'][number]): string {
		const sourceId = manga.sourceId || '';
		let id = manga.id.startsWith('/') ? manga.id : `/${manga.id}`;
		const isAnimeItem = isAnimeSource(sourceId);
		if (isMovieSource(sourceId)) {
			return `/movie/${sourceId}${id}`;
		}

		if (isAnimeItem) {
			if (sourceId === 'anisail') {
				const slug = id
					.split('/')
					.filter(Boolean)
					.pop()
					?.replace(/-(?:episode|ep|eps?)-?\d+(?:\.\d+)?(?:-sub-indo)?$/i, '')
					.replace(/-\d+(?:\.\d+)?(?:-sub-indo)?$/i, '');
				if (slug) id = `/${slug}`;
			}
			return `/anime/series/${sourceId}${id}`;
		}
		return `/series/${sourceId}${id}${selectedLang !== 'all' ? `?lang=${selectedLang}` : ''}`;
	}

	async function navigate(params: URLSearchParams) {
		const qs = params.toString();
		const targetSource = params.get('source') || '';
		const pageNum = Math.max(1, Number(params.get('page') || '1') || 1);
		const q = (params.get('q') || '').trim();
		const lang = params.get('lang') || selectedLang || 'all';
		const type = params.get('type') || selectedType || 'all';
		const sp = params.get('sp') || '';
		const requestGeneration = ++sourceRequestGeneration;
		activeSourceRequest?.abort();
		activeSourceRequest = null;
		sourceLoadError = '';
		restoredStaleCache = null;

		if (browser && targetSource && !sp) {
			const switchingSource = currentSource !== targetSource;
			loading = true;
			const controller = new AbortController();
			activeSourceRequest = controller;
			const cacheOptions = {
				kind: q ? ('search' as const) : ('latest' as const),
				sourceId: targetSource,
				scope: sourceCacheScope({ page: pageNum, lang, type, q }, params.get('kind'))
			};
			const hit = await getSourceCache<PageData['mangas']>(cacheOptions);
			if (requestGeneration !== sourceRequestGeneration) return;

			if (hit && Array.isArray(hit.data)) {
				applySourceList(params, hit.data);
				restoredStaleCache = hit.fresh
					? null
					: { sourceId: targetSource, page: pageNum, data: hit.data };
				await updateBrowseUrl(params);
				loading = false;

				if (hit.fresh) {
					activeSourceRequest = null;
					return;
				}

				void refreshSourceInBackground(params, requestGeneration, controller);
				return;
			}

			loading = true;
			try {
				const list = await fetchBrowseList(params, controller.signal);
				if (requestGeneration !== sourceRequestGeneration || controller.signal.aborted) {
					return;
				}
				await putSourceCache({
					kind: cacheOptions.kind,
					sourceId: targetSource,
					scope: cacheOptions.scope,
					data: list
				});
				if (requestGeneration !== sourceRequestGeneration || controller.signal.aborted) {
					return;
				}
				applySourceList(params, list);
				restoredStaleCache = null;
				await updateBrowseUrl(params);
			} catch (error) {
				if (!controller.signal.aborted && requestGeneration === sourceRequestGeneration) {
					console.error('[Browse] source load failed:', error);
					if (switchingSource) {
						applySourceList(params, []);
						await updateBrowseUrl(params);
						sourceLoadError =
							error instanceof Error
								? `${error.message} The selected source could not be loaded.`
								: 'Could not load the selected source.';
					} else {
						sourceLoadError =
							error instanceof Error
								? `${error.message} Your previous list is still available.`
								: 'Could not load this source. Your previous list is still available.';
					}
				}
			} finally {
				if (requestGeneration === sourceRequestGeneration) {
					activeSourceRequest = null;
					loading = false;
				}
			}
			return;
		}

		loading = true;
		try {
			if (
				browser &&
				!targetSource &&
				isMulti &&
				homeLayout === 'sectioned' &&
				preferredSources.length
			) {
				const spMap: Record<string, number> = {};
				if (sp) {
					for (const part of sp.split(',')) {
						const idx = part.lastIndexOf(':');
						if (idx > 0) {
							const id = part.slice(0, idx);
							const n = Number(part.slice(idx + 1));
							if (id && Number.isFinite(n) && n > 0) spMap[id] = n;
						}
					}
				}
				const nextSections: SectionItem[] = [];
				let allFresh = true;
				for (const sid of preferredSources) {
					const p = spMap[sid] || 1;
					const hit = await getSourceCache<PageData['mangas']>({
						kind: q ? 'search' : 'latest',
						sourceId: sid,
						scope: sourceCacheScope({ page: p, lang, type, q }, params.get('kind'))
					});
					if (hit?.fresh && Array.isArray(hit.data) && hit.data.length > 0) {
						const sourceCatalog = [...sources, ...animeSources, ...movieSources, ...novelSources];
						const name = sourceCatalog.find((s) => s.id === sid)?.name || sid;
						nextSections.push({
							sourceId: sid,
							name,
							mangas: hit.data,
							page: p,
							hasMore: hit.data.length >= 20 || p > 1
						});
					} else {
						allFresh = false;
						break;
					}
				}
				if (allFresh && nextSections.length === preferredSources.length) {
					sections = nextSections;
					currentSource = null;
					searchQueryOverride = q;
					isMultiOverride = true;
					skipNextServerSync = true;
					await goto(qs ? `/?${qs}` : '/', {
						invalidateAll: false,
						keepFocus: true,
						noScroll: false
					});
					return;
				}
			}

			await goto(qs ? `/?${qs}` : '/', {
				invalidateAll: true,
				keepFocus: true,
				noScroll: false
			});
		} finally {
			loading = false;
		}
	}

	function goToPage(p: number) {
		if (p < 1 || p === currentPage || loading) return;

		const params = new URLSearchParams();
		if (!isMulti && currentSource) {
			params.set('source', currentSource);
		}
		params.set('page', String(p));
		if (searchQuery) params.set('q', searchQuery);
		if (selectedLang !== 'all') params.set('lang', selectedLang);
		if (selectedType !== 'all') params.set('type', selectedType);
		const kind = $page.url.searchParams.get('kind');
		if (kind) params.set('kind', kind);
		navigate(params);
	}

	function buildSpParam(overrideId: string, overridePage: number): string {
		const parts: string[] = [];
		for (const s of sections) {
			const p = s.sourceId === overrideId ? overridePage : (s.page || 1);
			if (p > 1) parts.push(`${s.sourceId}:${p}`);
		}
		return parts.join(',');
	}

	async function goToSectionPage(sourceId: string, p: number) {
		if (p < 1 || loading) return;
		const section = sections.find((s) => s.sourceId === sourceId);
		if (section && p === (section.page || 1)) return;

		const params = new URLSearchParams();
		if (searchQuery) params.set('q', searchQuery);
		if (selectedLang !== 'all') params.set('lang', selectedLang);
		if (selectedType !== 'all') params.set('type', selectedType);
		const kind = isMixedFeed ? sourceKind(sourceId) : $page.url.searchParams.get('kind');
		if (kind && kind !== 'comic') params.set('kind', kind);

		const sp = buildSpParam(sourceId, p);
		if (sp) params.set('sp', sp);

		scrollToSourceId = sourceId;
		await navigate(params);
		requestAnimationFrame(() => {
			const el = document.getElementById('section-' + sourceId);
			if (el) {
				el.scrollIntoView({ behavior: 'smooth', block: 'start' });
			}
			scrollToSourceId = null;
		});
	}

	function handleJumpPage(e: SubmitEvent) {
		e.preventDefault();
		const target = parseInt(jumpPageInput, 10);
		if (!isNaN(target) && target > 0) goToPage(target);
	}

	function handleSectionJump(e: SubmitEvent, sourceId: string) {
		e.preventDefault();
		const raw = sectionJumpInputs[sourceId] || '';
		const target = parseInt(raw, 10);
		if (!isNaN(target) && target > 0) goToSectionPage(sourceId, target);
	}

	function getPaginationRange(current: number) {
		const delta = 2;
		const range: number[] = [];
		for (let i = Math.max(1, current - delta); i <= current + delta; i++) {
			range.push(i);
		}

		const withDots: (number | string)[] = [];
		if (range[0] > 1) {
			withDots.push(1);
			if (range[0] > 2) withDots.push('...');
		}
		withDots.push(...range);
		withDots.push('...');
		return withDots;
	}

	function statusClass(status?: string) {
		const s = (status || '').toLowerCase();
		if (s.includes('ongoing')) return 'badge-status-ongoing';
		if (s.includes('completed') || s.includes('complete')) return 'badge-status-completed';
		if (s.includes('hiatus')) return 'badge-status-hiatus';
		if (s.includes('dropped')) return 'badge-status-dropped';
		return 'badge-status-ongoing';
	}

	function typeBadgeClass(type?: string) {
		const t = (type || 'manga').toLowerCase();
		const map: Record<string, string> = {
			doujinshi: 'badge-type-doujinshi',
			artistcg: 'badge-type-artistcg',
			gamecg: 'badge-type-gamecg',
			imageset: 'badge-type-imageset',
			anime: 'badge-type-anime',
			donghua: 'badge-type-anime',
			series: 'badge-type-series',
			movie: 'badge-type-movie',
			western: 'badge-type-western',
			'non-h': 'badge-type-nonh',
			manhwa: 'badge-type-manhwa',
			manhua: 'badge-type-manhua'
		};
		return map[t] || 'badge-type-manga';
	}

	function isAnimeSource(sourceId: string): boolean {
		return animeSources.some((source) => source.id.toLowerCase() === sourceId.toLowerCase());
	}

	function isMovieSource(sourceId: string): boolean {
		return movieSources.some((source) => source.id.toLowerCase() === sourceId.toLowerCase());
	}

	function isNovelCatalogSource(sourceId: string): boolean {
		return novelSources.some((source) => source.id.toLowerCase() === sourceId.toLowerCase());
	}

	function sourceKind(sourceId: string): ContentKind {
		if (isAnimeSource(sourceId)) return 'anime';
		if (isMovieSource(sourceId)) return 'movie';
		return isNovelCatalogSource(sourceId) ? 'novel' : 'comic';
	}

	function sourceHref(sourceId: string): string {
		const params = new URLSearchParams({ source: sourceId });
		const kind = sourceKind(sourceId);
		if (kind !== 'comic') params.set('kind', kind);
		return `/?${params.toString()}`;
	}

	function sourceCacheScope(
		opts: { page?: number; lang?: string; type?: string; q?: string },
		requestedKind?: string | null
	): string {
		const kind =
			requestedKind === 'anime' ||
			requestedKind === 'novel' ||
			requestedKind === 'comic' ||
			requestedKind === 'movie'
				? requestedKind
				: browseKind;
		const type = isMixedFeed ? `${opts.type || 'all'}:mixed:${kind}` : opts.type;
		return latestScope({ ...opts, type });
	}

	function cardTypeLabel(type?: string, sourceId = ''): string {
		const isAnimeItem = isAnimeSource(sourceId);
		if (!type) return isAnimeItem ? 'anime' : isNovelCatalogSource(sourceId) ? 'novel' : 'manga';
		return isAnimeItem && type.toLowerCase() === 'tv' ? 'anime' : type;
	}

	function listChapterFlag(lang?: string): string {
		const l = String(lang || '')
			.trim()
			.toLowerCase();
		const map: Record<string, string> = {
			en: 'gb',
			'en-us': 'us',
			id: 'id',
			ja: 'jp',
			'ja-ro': 'jp',
			ko: 'kr',
			'ko-ro': 'kr',
			zh: 'cn',
			'zh-hk': 'hk',
			'zh-ro': 'cn',
			fr: 'fr',
			pl: 'pl',
			es: 'es',
			'es-la': 'mx',
			'pt-br': 'br',
			pt: 'pt',
			ru: 'ru',
			vi: 'vn',
			th: 'th',
			ar: 'sa',
			de: 'de',
			it: 'it',
			tr: 'tr',
			uk: 'ua',
			hi: 'in',
			ms: 'my',
			nl: 'nl'
		};
		return map[l] || '';
	}

	function cardLanguageFlag(manga: PageData['mangas'][number]): string {
		if (
			isAnimeSource(manga.sourceId) ||
			isNovelCatalogSource(manga.sourceId) ||
			isMovieSource(manga.sourceId)
		) {
			return getSourceMeta(sourceWithMeta(manga.sourceId)).flag;
		}
		return listChapterFlag(manga.lang);
	}

	function sourceName(id: string) {
		const sourceCatalog = [...sources, ...animeSources, ...movieSources, ...novelSources];
		return sourceCatalog.find((s) => s.id.toLowerCase() === id.toLowerCase())?.name || id;
	}

	let siteUrl = $derived($page.url.origin);
	let pageTitle = $derived(
		isMulti
			? isMixedFeed
				? 'RokuYomu - Preferred Sources'
				: isAnimeBrowse
				? 'RokuYomu - Anime Sources'
				: 'RokuYomu - Manga Source Base'
			: currentSource
				? `${sourceName(currentSource)} — RokuYomu`
				: 'RokuYomu — Baca Manga, Manhwa & Manhua'
	);
	let pageDesc = $derived(
		searchQuery
			? `Hasil pencarian "${searchQuery}" di RokuYomu`
			: isMixedFeed
				? 'Jelajahi update terbaru dari source anime, novel, dan comic pilihanmu.'
				: isAnimeBrowse
				? 'Jelajahi anime terbaru dari berbagai sumber di RokuYomu.'
			: 'Baca manga, manhwa, dan manhua gratis dari banyak sumber di RokuYomu.'
	);
	let pageImage = $derived(`${siteUrl}/rokuyomu.png`);
</script>

<svelte:head>
	<title>{pageTitle}</title>
	<meta name="description" content={pageDesc} />

	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="RokuYomu" />
	<meta property="og:title" content={pageTitle} />
	<meta property="og:description" content={pageDesc} />
	<meta property="og:url" content={$page.url.href} />
	<meta property="og:image" content={pageImage} />

	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={pageTitle} />
	<meta name="twitter:description" content={pageDesc} />
	<meta name="twitter:image" content={pageImage} />

	<link rel="canonical" href={$page.url.href} />

<style>
		.badge-stick {
			display: inline-flex;
			align-items: center;
			gap: 0.1rem;
			padding: 0.12rem 0.3rem;
			font-size: 0.48rem;
			font-weight: 700;
			letter-spacing: 0.02em;
			text-transform: uppercase;
			line-height: 1.1;
			border: 1px solid transparent;
			backdrop-filter: none;
			-webkit-backdrop-filter: none;
			box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
		}

		@media (min-width: 640px) {
			.badge-stick {
				font-size: 0.55rem;
				padding: 0.18rem 0.4rem;
				gap: 0.12rem;
			}
		}

		.badge-stick-tl {
			border-radius: 0 0 0.3rem 0;
		}

		.badge-stick-tr {
			border-radius: 0 0 0 0.3rem;
		}

		.badge-stick-ch {
			border-radius: 0 0.3rem 0.3rem 0;
			margin-top: 1px;
		}

		.badge-stick-bl {
			border-radius: 0 0.3rem 0 0;
		}

		.badge-stick-br {
			border-radius: 0.3rem 0 0 0;
		}

		.badge-status-ongoing {
			background: rgba(22, 163, 74, 0.78);
			border-color: rgba(74, 222, 128, 0.35);
			color: #ecfdf5;
		}
		.badge-status-completed {
			background: rgba(37, 99, 235, 0.78);
			border-color: rgba(96, 165, 250, 0.35);
			color: #eff6ff;
		}
		.badge-status-hiatus {
			background: rgba(234, 88, 12, 0.78);
			border-color: rgba(251, 146, 60, 0.35);
			color: #fff7ed;
		}
		.badge-status-dropped {
			background: rgba(185, 28, 28, 0.78);
			border-color: rgba(248, 113, 113, 0.35);
			color: #fef2f2;
		}

		.badge-chapter {
			background: rgba(234, 179, 8, 0.82);
			border-color: rgba(250, 204, 21, 0.4);
			color: #1c1917;
			font-weight: 800;
		}

		.badge-type-manga {
			background: rgba(201, 23, 20, 0.78);
			border-color: rgba(248, 113, 113, 0.35);
			color: #fef2f2;
		}
		.badge-type-manhwa {
			background: rgba(25, 118, 210, 0.78);
			border-color: rgba(96, 165, 250, 0.35);
			color: #eff6ff;
		}
		.badge-type-manhua {
			background: rgba(46, 125, 50, 0.78);
			border-color: rgba(74, 222, 128, 0.35);
			color: #ecfdf5;
		}
		.badge-type-doujinshi {
			background: rgba(139, 30, 66, 0.8);
			border-color: rgba(244, 114, 182, 0.35);
			color: #fdf2f8;
		}
		.badge-type-artistcg,
		.badge-type-gamecg {
			background: rgba(0, 150, 136, 0.78);
			border-color: rgba(45, 212, 191, 0.35);
			color: #f0fdfa;
		}
		.badge-type-imageset {
			background: rgba(97, 97, 97, 0.8);
			border-color: rgba(161, 161, 170, 0.35);
			color: #f4f4f5;
		}
		.badge-type-anime {
			background: rgba(123, 31, 162, 0.78);
			border-color: rgba(192, 132, 252, 0.35);
			color: #faf5ff;
		}
		.badge-type-series {
			background: rgba(8, 145, 178, 0.82);
			border-color: rgba(103, 232, 249, 0.4);
			color: #ecfeff;
		}
		.badge-type-movie {
			background: rgba(67, 56, 202, 0.82);
			border-color: rgba(165, 180, 252, 0.4);
			color: #eef2ff;
		}
		.badge-type-western {
			background: rgba(93, 64, 55, 0.82);
			border-color: rgba(168, 137, 122, 0.35);
			color: #fafaf9;
		}
		.badge-type-nonh {
			background: rgba(69, 90, 100, 0.8);
			border-color: rgba(148, 163, 184, 0.35);
			color: #f8fafc;
		}

		.badge-source {
			background: rgba(147, 51, 234, 0.78);
			border-color: rgba(192, 132, 252, 0.35);
			color: #faf5ff;
			max-width: 55%;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.badge-backup {
			background: rgba(245, 158, 11, 0.85);
			border-color: rgba(251, 191, 36, 0.4);
			color: #1c1917;
			font-weight: 800;
		}
	</style>
</svelte:head>
<div class="mx-auto w-full max-w-none px-2 py-3 sm:px-3 sm:py-4 lg:px-4">
	<!-- HEADER / FILTER -->
	<BrowseHeader
		{sources}
		{animeSources}
		animeSourcesError={pageData.animeSourcesError ?? ''}
		{movieSources}
		{novelSources}
		currentSource={currentSource ?? ''}
		contentKind={browseKind}
		{searchQuery}
		onBrowseNavigate={navigate}
		bind:loading
		bind:selectedLang
		bind:selectedType
	/>
	{#if sourceLoadError || (pageData.animeBrowseError && mangas.length === 0)}
		<p class="mb-3 text-sm text-amber-600 dark:text-amber-300" role="alert">
			{sourceLoadError || pageData.animeBrowseError}
		</p>
	{/if}

	{#if showAgeGate}
		<div
			class="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
			role="dialog"
			aria-modal="true"
			aria-labelledby="age-gate-title"
		>
			<div class="w-full max-w-sm rounded-2xl border border-zinc-700 bg-zinc-900 p-6 shadow-2xl">
				<div class="mb-4 flex items-center justify-center">
					<span class="rounded-lg bg-red-600 px-3 py-1 text-sm font-bold tracking-wide text-white">R18</span>
				</div>
				<h2 id="age-gate-title" class="mb-2 text-center text-lg font-bold text-white">
					You must be 18+ to see it
				</h2>
				<p class="mb-6 text-center text-sm text-zinc-400">
					This source contains adult / NSFW content.
					<br />
					By continuing you confirm that you are at least 18 years old.
				</p>
				<div class="flex flex-col gap-2 sm:flex-row">
					<button
						type="button"
						onclick={cancelAgeGate}
						class="flex-1 rounded-xl border border-zinc-600 bg-zinc-800 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-700 active:scale-[0.98]"
					>
						Go back
					</button>
					<button
						type="button"
						onclick={confirmAge}
						class="flex-1 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-red-500 active:scale-[0.98]"
					>
						I am 18+
					</button>
				</div>
			</div>
		</div>
	{/if}

	{#if nsfwBlocked}
		<div class="flex min-h-[50vh] w-full flex-col items-center justify-center gap-3 py-20 text-center">
			<span class="rounded-lg bg-red-600 px-3 py-1 text-sm font-bold text-white">R18</span>
			<p class="text-sm font-medium {isDarkMode ? 'text-zinc-300' : 'text-zinc-600'}">
				Content is hidden until you confirm you are 18 or older.
			</p>
		</div>
	{:else if isMulti && homeLayout === 'sectioned'}
		<!-- Multi-source indicator (sectioned) -->
		<div
			class="mb-3 flex flex-wrap items-center gap-1.5 text-[11px] sm:text-xs
				{isDarkMode ? 'text-zinc-400' : 'text-zinc-500'}"
		>
			<span class="font-medium">Sectioned</span>
			<span class="opacity-50">·</span>
			{#each preferredSources as sid}
				<span
					class="rounded-full border px-2 py-0.5 font-medium
						{isDarkMode
						? 'border-zinc-700 bg-zinc-900 text-zinc-300'
						: 'border-zinc-300 bg-white text-zinc-700 shadow-sm'}"
				>
					{sourceName(sid)}
				</span>
			{/each}
			<a href="/source-preferences" class="ml-1 font-medium text-red-500 hover:underline">
				Edit
			</a>
		</div>

		{#if loading}
			<div class="flex min-h-[50vh] w-full items-center justify-center py-20">
				<div class="flex flex-col items-center gap-3">
					<Loader2 class="h-10 w-10 animate-spin text-red-500" />
					<span class="text-sm font-medium {isDarkMode ? 'text-zinc-400' : 'text-zinc-600'}">
						{isMixedFeed
							? 'Loading preferred sources...'
							: isAnimeBrowse
								? 'Loading anime...'
								: 'Loading manga...'}
					</span>
				</div>
			</div>
		{:else if sections.length === 0}
			<div class="py-16 text-center {isDarkMode ? 'text-zinc-500' : 'text-zinc-400'}">
				<p>
					{isMixedFeed
						? 'No titles found from your preferred sources.'
						: isAnimeBrowse
						? isMulti
							? 'No anime found from your preferred sources.'
							: currentSource
								? 'No anime found matching the selected filters.'
								: 'Select an anime source to browse its latest releases.'
						: 'No manga found matching the selected filters.'}
				</p>
				<p class="mt-2 text-sm">
					Please <a href="/source-preferences" class="text-red-500 hover:underline">update your preferred sources</a>
					or select a specific source from the dropdown.
				</p>
			</div>
		{:else}
			{#each sections as section (section.sourceId)}
				{@const secPage = section.page || 1}
				{@const secHasMore = section.hasMore || secPage > 1}
				<div class="mb-10 scroll-mt-20" id="section-{section.sourceId}">
					<div class="mb-3 flex items-center gap-0">
						<div class="h-px flex-1 {isDarkMode ? 'bg-zinc-800' : 'bg-zinc-300'}"></div>
						<a
							href={sourceHref(section.sourceId)}
							onclick={(event) => {
								if (
									event.button !== 0 ||
									event.metaKey ||
									event.ctrlKey ||
									event.shiftKey ||
									event.altKey
								) {
									return;
								}
								event.preventDefault();
								const kind = sourceKind(section.sourceId);
								setImpl(section.sourceId, kind);
								const params = new URLSearchParams();
								params.set('source', section.sourceId);
								if (kind !== 'comic') params.set('kind', kind);
								void navigate(params);
							}}
							class="mx-3 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-[12px] font-semibold transition-colors sm:text-[13px]
								{isDarkMode
								? 'border-zinc-700 bg-zinc-900 text-white hover:border-red-600/50'
								: 'border-zinc-300 bg-white text-zinc-800 shadow-sm hover:border-red-400'}"
						>
							{section.name}
						</a>
						<div class="h-px flex-1 {isDarkMode ? 'bg-zinc-800' : 'bg-zinc-300'}"></div>
					</div>

					{#if section.mangas.length === 0}
						<p class="py-6 text-center text-sm {isDarkMode ? 'text-zinc-500' : 'text-zinc-400'}">
							No titles from this source.
						</p>
					{:else}
						<div
							class={homepageGridClass(prefs.gridSize)}
						>
							{#each section.mangas as manga, i (`${manga.sourceId ?? 'x'}:${manga.id}:${i}`)}
								<a
									href={seriesHref(manga)}
									class="group block"
								>
									<div
										class="relative overflow-hidden rounded-md bg-zinc-900 ring-1 ring-black/5 dark:ring-white/5"
									>
										<div class="relative aspect-[3/4] w-full overflow-hidden">
											{#if manga.cover}
												<img
													src={proxyImage(manga.cover, manga.sourceId)}
													data-original={manga.cover}
													data-source={manga.sourceId}
													alt={manga.title}
													loading="lazy"
													decoding="async"
													onerror={onCoverError}
													class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 {r18CoverClass(manga.sourceId || currentSource || '', prefs)}"
												/>
											{:else}
												<img
													src={coverNotFound}
													alt="Cover not found"
													class="h-full w-full object-cover"
												/>
											{/if}

											{#if (manga as { fromBackup?: boolean }).fromBackup}
												<span class="badge-stick badge-stick-tr badge-backup absolute top-0 right-0 z-20">
													Backup
												</span>
											{/if}

											{#if !shouldHideBadge('status', prefs)}
												<span class="badge-stick badge-stick-tl absolute top-0 left-0 z-20 {statusClass(manga.status)}">
												{#if isMovieSource(manga.sourceId)}
													{manga.status || 'RELEASED'}{(manga as any).year ? ` · ${(manga as any).year}` : ''}
												{:else}
													{manga.status || 'ONGOING'}
												{/if}
											</span>
											{/if}

											{#if !(isMovieSource(manga.sourceId) && manga.type !== 'anime' && manga.type !== 'series') && !shouldHideBadge('chapter', prefs) && (manga.latestChapter || (manga as any).chapter)}
												<span class="badge-stick badge-stick-ch badge-chapter absolute top-[14px] left-0 z-20 sm:top-[17px]">
													{#if cardLanguageFlag(manga)}
														<span
															class="fi fi-{cardLanguageFlag(manga)} text-[8px] leading-none sm:text-[9px]"
														></span>
													{/if}
													<span>
														{isAnimeSource(manga.sourceId) || manga.type === 'anime' || manga.type === 'series'
															? 'Ep.'
															: 'Ch.'}
														{manga.latestChapter || (manga as any).chapter}
													</span>
												</span>
											{/if}

											{#if !shouldHideBadge('type', prefs)}
												<span class="badge-stick badge-stick-bl absolute bottom-0 left-0 z-20 {typeBadgeClass(cardTypeLabel(manga.type, manga.sourceId))}">
												{cardTypeLabel(manga.type, manga.sourceId)}
											</span>
											{/if}

											<div
												class="absolute inset-x-0 bottom-0 z-10 max-h-14 bg-gradient-to-t from-black/80 via-black/50 to-transparent px-1 pt-4 pb-12 transition-all duration-300 group-hover:max-h-full group-hover:from-black/90 group-hover:via-black/70 group-hover:pt-8 group-hover:pb-5 group-active:max-h-full group-active:from-black/90 group-active:via-black/70 group-active:pt-8 group-active:pb-5"
											>
												<h3
													class="line-clamp-2 text-center text-[10px] font-semibold leading-tight text-white drop-shadow-sm transition-all duration-300 group-hover:line-clamp-none group-active:line-clamp-none sm:text-[11px]"
												>
													{manga.title}
												</h3>
											</div>
										</div>
									</div>
								</a>
							{/each}
						</div>
					{/if}

					<!-- Per-source pagination -->
					{#if secHasMore || section.mangas.length > 0}
						<div
							class="mt-4 flex flex-wrap items-center justify-center gap-2 sm:gap-3"
						>
							<button
								onclick={() => goToSectionPage(section.sourceId, secPage - 1)}
								disabled={secPage <= 1 || loading}
								aria-label="Previous page for {section.name}"
								class="flex h-8 w-8 items-center justify-center rounded-lg border transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40
									{isDarkMode
									? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
									: 'border-zinc-200 bg-white text-zinc-700 shadow-sm hover:bg-zinc-50'}"
							>
								<ChevronLeft class="h-3.5 w-3.5" />
							</button>

							{#each getPaginationRange(secPage) as item}
								{#if item === '...'}
									<span class="px-1 text-xs font-semibold {isDarkMode ? 'text-zinc-600' : 'text-zinc-400'}">•••</span>
								{:else}
									<button
										onclick={() => goToSectionPage(section.sourceId, Number(item))}
										disabled={loading}
										class="h-8 min-w-[32px] rounded-lg px-2 text-xs font-semibold transition active:scale-95
											{secPage === item
											? 'pagination-active bg-violet-600 text-white shadow-md shadow-violet-600/30'
											: isDarkMode
												? 'border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
												: 'border border-zinc-200 bg-white text-zinc-700 shadow-sm hover:bg-zinc-50'}"
									>
										{item}
									</button>
								{/if}
							{/each}

							<button
								onclick={() => goToSectionPage(section.sourceId, secPage + 1)}
								disabled={loading || !(section.hasMore)}
								aria-label="Next page for {section.name}"
								class="flex h-8 w-8 items-center justify-center rounded-lg border transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40
									{isDarkMode
									? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
									: 'border-zinc-200 bg-white text-zinc-700 shadow-sm hover:bg-zinc-50'}"
							>
								<ChevronRight class="h-3.5 w-3.5" />
							</button>

							<form
								onsubmit={(e) => handleSectionJump(e, section.sourceId)}
								class="ml-1 flex items-center gap-1.5"
							>
								<span class="text-[10px] font-medium {isDarkMode ? 'text-zinc-500' : 'text-zinc-400'}">Page</span>
								<input
									type="number"
									min="1"
									placeholder={String(secPage)}
									value={sectionJumpInputs[section.sourceId] ?? ''}
									oninput={(e) => {
										sectionJumpInputs = {
											...sectionJumpInputs,
											[section.sourceId]: (e.currentTarget as HTMLInputElement).value
										};
									}}
									class="h-8 w-12 rounded-lg border px-1.5 text-center text-[11px] font-semibold transition-all focus:outline-none focus:ring-1 focus:ring-violet-500
										[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none
										{isDarkMode
										? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder:text-zinc-600'
										: 'border-zinc-200 bg-white text-zinc-800 shadow-sm placeholder:text-zinc-400'}"
								/>
								<button
									type="submit"
									disabled={loading}
									aria-label="Go to page"
									class="pagination-active flex h-8 w-8 items-center justify-center rounded-lg bg-violet-600 text-white transition hover:bg-violet-500 active:scale-95 disabled:opacity-40"
								>
									<ArrowRight class="h-3.5 w-3.5" />
								</button>
							</form>
						</div>
					{/if}
				</div>
			{/each}
		{/if}
	{:else}
		<!-- Multi-source indicator (merged / single) -->
		{#if isMulti}
			<div
				class="mb-3 flex flex-wrap items-center gap-1.5 text-[11px] sm:text-xs
					{isDarkMode ? 'text-zinc-400' : 'text-zinc-500'}"
			>
				<span class="font-medium">Multi-source</span>
				<span class="opacity-50">·</span>
				{#each preferredSources as sid}
					<span
						class="rounded-full border px-2 py-0.5 font-medium
							{isDarkMode
							? 'border-zinc-700 bg-zinc-900 text-zinc-300'
							: 'border-zinc-300 bg-white text-zinc-700 shadow-sm'}"
					>
						{sourceName(sid)}
					</span>
				{/each}
				<a href="/source-preferences" class="ml-1 font-medium text-red-500 hover:underline">
					Edit
				</a>
			</div>
		{/if}

		<!-- Sub-Header -->
		<div class="mb-3 flex items-center gap-0">
			<div class="h-px flex-1 {isDarkMode ? 'bg-zinc-800' : 'bg-zinc-300'}"></div>
			<span
				class="mx-3 inline-flex items-center rounded-full border px-3.5 py-1 text-[12px] font-semibold transition-colors sm:text-[13px]
					{isDarkMode
					? 'border-zinc-700 bg-zinc-900 text-white'
					: 'border-zinc-300 bg-white text-zinc-800 shadow-sm'}"
			>
				{isMixedFeed
					? 'Latest Preferred Sources'
					: isAnimeBrowse
						? 'Latest Anime'
						: isMovieBrowse
							? 'Latest Movie'
							: 'Latest Manga'}
			</span>
			<div class="h-px flex-1 {isDarkMode ? 'bg-zinc-800' : 'bg-zinc-300'}"></div>
		</div>

		<!-- Content -->
		{#if loading}
			<div
				class={homepageGridClass(prefs.gridSize)}
				aria-label={
					isMixedFeed
						? 'Loading preferred source cards'
						: isAnimeBrowse
							? 'Loading anime cards'
							: isMovieBrowse
								? 'Loading movie cards'
								: 'Loading manga cards'
				}
				aria-busy="true"
			>
				{#each Array.from({ length: 24 }) as _, i (i)}
					<div
						class="overflow-hidden rounded-md ring-1 ring-black/5 dark:ring-white/5"
						aria-hidden="true"
					>
						<div class="relative aspect-[3/4] w-full animate-pulse bg-zinc-200 dark:bg-zinc-800">
							<div
								class="absolute inset-x-3 bottom-4 h-3 rounded bg-zinc-300/80 dark:bg-zinc-700"
							></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if mangas.length === 0}
			<div class="py-16 text-center {isDarkMode ? 'text-zinc-500' : 'text-zinc-400'}">
				<p>
					{isMixedFeed
						? 'No titles found from your preferred sources.'
						: isAnimeBrowse
						? isMulti
							? 'No anime found from your preferred sources.'
							: currentSource
								? 'No anime found matching the selected filters.'
								: 'Select an anime source to browse its latest releases.'
						: 'No manga found matching the selected filters.'}
				</p>
				{#if isMulti}
					<p class="mt-2 text-sm">
						Please <a href="/source-preferences" class="text-red-500 hover:underline">update your preferred sources</a>
						or select a specific source from the dropdown.
					</p>
				{/if}
			</div>
		{:else}
			{#key `${isMulti ? 'multi-' + preferredSources.join(',') : currentSource}-${currentPage}-${searchQuery}`}
				<div
					class={homepageGridClass(prefs.gridSize)}
				>
					{#each mangas as manga, i (`${manga.sourceId ?? 'x'}:${manga.id}:${i}`)}
						<a
							href={seriesHref(manga)}
							class="group block"
						>
							<div
								class="relative overflow-hidden rounded-md bg-zinc-900 ring-1 ring-black/5 dark:ring-white/5"
							>
								<div class="relative aspect-[3/4] w-full overflow-hidden">
									{#if manga.cover}
										<img
											src={proxyImage(manga.cover, manga.sourceId)}
											data-original={manga.cover}
											data-source={manga.sourceId}
											alt={manga.title}
											loading="lazy"
											decoding="async"
											onerror={onCoverError}
											class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 {r18CoverClass(manga.sourceId || currentSource || '', prefs)}"
										/>
									{:else}
										<img
											src={coverNotFound}
											alt="Cover not found"
											class="h-full w-full object-cover"
										/>
									{/if}

									{#if (manga as { fromBackup?: boolean }).fromBackup}
										<span class="badge-stick badge-stick-tr badge-backup absolute top-0 right-0 z-20">
											Backup
										</span>
									{/if}

									{#if !shouldHideBadge('status', prefs)}
										<span class="badge-stick badge-stick-tl absolute top-0 left-0 z-20 {statusClass(manga.status)}">
										{#if isMovieSource(manga.sourceId)}
											{manga.status || 'RELEASED'}{(manga as any).year ? ` · ${(manga as any).year}` : ''}
										{:else}
											{manga.status || 'ONGOING'}
										{/if}
									</span>
									{/if}

									{#if !(isMovieSource(manga.sourceId) && manga.type !== 'anime' && manga.type !== 'series') && !shouldHideBadge('chapter', prefs) && (manga.latestChapter || (manga as any).chapter)}
										<span class="badge-stick badge-stick-ch badge-chapter absolute top-[14px] left-0 z-20 sm:top-[17px]">
											{#if cardLanguageFlag(manga)}
												<span
													class="fi fi-{cardLanguageFlag(manga)} text-[8px] leading-none sm:text-[9px]"
												></span>
											{/if}
											<span>
												{isAnimeSource(manga.sourceId) || manga.type === 'anime' || manga.type === 'series'
													? 'Ep.'
													: 'Ch.'}
												{manga.latestChapter || (manga as any).chapter}
											</span>
										</span>
									{/if}

									{#if !shouldHideBadge('type', prefs)}
										<span class="badge-stick badge-stick-bl absolute bottom-0 left-0 z-20 {typeBadgeClass(cardTypeLabel(manga.type, manga.sourceId))}">
										{cardTypeLabel(manga.type, manga.sourceId)}
									</span>
									{/if}

									{#if isMulti && manga.sourceId && !shouldHideBadge('source', prefs)}
										<span class="badge-stick badge-stick-br badge-source absolute bottom-0 right-0 z-20">
											{manga.sourceId}
										</span>
									{/if}

									<div
										class="absolute inset-x-0 bottom-0 z-10 max-h-14 bg-gradient-to-t from-black/80 via-black/50 to-transparent px-1 pt-4 pb-12 transition-all duration-300 group-hover:max-h-full group-hover:from-black/90 group-hover:via-black/70 group-hover:pt-8 group-hover:pb-5 group-active:max-h-full group-active:from-black/90 group-active:via-black/70 group-active:pt-8 group-active:pb-5"
									>
										<h3
											class="line-clamp-2 text-center text-[10px] font-semibold leading-tight text-white drop-shadow-sm transition-all duration-300 group-hover:line-clamp-none group-active:line-clamp-none sm:text-[11px]"
										>
											{manga.title}
										</h3>
									</div>
								</div>
							</div>
						</a>
					{/each}
				</div>
			{/key}

			<!-- PAGINATION -->
			<div
				class="mt-8 flex flex-col items-center justify-center gap-4 border-t pt-6
					{isDarkMode ? 'border-zinc-800/80' : 'border-zinc-200'}"
			>
				<div class="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
					<div class="flex items-center gap-1 sm:gap-1.5">
						<button
							onclick={() => goToPage(currentPage - 1)}
							disabled={currentPage <= 1 || loading}
							aria-label="Previous Page"
							class="flex h-9 w-9 items-center justify-center rounded-xl border transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40
								{isDarkMode
								? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
								: 'border-zinc-200 bg-white text-zinc-700 shadow-sm hover:bg-zinc-50'}"
						>
							<ChevronLeft class="h-4 w-4" />
						</button>

						{#each getPaginationRange(currentPage) as item}
							{#if item === '...'}
								<span
									class="px-1.5 text-xs font-semibold {isDarkMode ? 'text-zinc-600' : 'text-zinc-400'}"
								>
									•••
								</span>
							{:else}
								<button
									onclick={() => goToPage(Number(item))}
									disabled={loading}
									class="h-9 min-w-[36px] rounded-xl px-2.5 text-xs font-semibold transition active:scale-95
										{currentPage === item
										? 'pagination-active bg-violet-600 text-white shadow-md shadow-violet-600/30'
										: isDarkMode
											? 'border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
											: 'border border-zinc-200 bg-white text-zinc-700 shadow-sm hover:bg-zinc-50'}"
								>
									{item}
								</button>
							{/if}
						{/each}

						<button
							onclick={() => goToPage(currentPage + 1)}
							disabled={loading}
							aria-label="Next Page"
							class="flex h-9 w-9 items-center justify-center rounded-xl border transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40
								{isDarkMode
								? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800'
								: 'border-zinc-200 bg-white text-zinc-700 shadow-sm hover:bg-zinc-50'}"
						>
							<ChevronRight class="h-4 w-4" />
						</button>
					</div>

					<div class="hidden h-5 w-px bg-zinc-700/50 sm:block"></div>

					<form onsubmit={handleJumpPage} class="flex items-center gap-2">
						<span class="text-xs font-medium {isDarkMode ? 'text-zinc-400' : 'text-zinc-500'}">
							Page
						</span>
						<input
							type="number"
							min="1"
							placeholder={String(currentPage)}
							bind:value={jumpPageInput}
							class="h-9 w-14 rounded-xl border px-2 text-center text-xs font-semibold transition-all focus:outline-none focus:ring-1 focus:ring-violet-500
								[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none
								{isDarkMode
								? 'border-zinc-800 bg-zinc-900 text-zinc-100 placeholder:text-zinc-600'
								: 'border-zinc-200 bg-white text-zinc-800 shadow-sm placeholder:text-zinc-400'}"
						/>
						<button
							type="submit"
							disabled={loading || !jumpPageInput}
							aria-label="Go to page"
							class="pagination-active flex h-9 w-9 items-center justify-center rounded-xl bg-violet-600 text-white transition hover:bg-violet-500 active:scale-95 disabled:opacity-40"
						>
							<ArrowRight class="h-4 w-4" />
						</button>
					</form>
				</div>
			</div>
		{/if}
	{/if}
</div>
