<script lang="ts">
	import { onMount, tick } from 'svelte';
	import {
		getLibrary,
		syncLibraryFromBookmarks,
		removeLibraryEntry,
		clearLibrary,
		chooseLibraryFolder,
		requestLibraryFolderPermission,
		getLibraryFolderStatus,
		librarySupportsDisk,
		ensureLibraryLoaded,
		isLibraryReady,
		getOfflineChapterIds,
		upsertLibraryEntry,
		type LibraryEntry,
		type LibraryFolderStatus
	} from '$lib/stores/download.svelte';
	import { downloadChapter } from '$lib/utils/downloadManga';
	import { downloadNovelChapterPdf } from '$lib/utils/downloadNovel';
	import {
		FolderOpen,
		RefreshCw,
		Trash2,
		HardDrive,
		BookOpen,
		BookMarked,
		Download,
		Clapperboard,
		Film,
		Play,
		ChevronLeft,
		ChevronRight,
		X
	} from 'lucide-svelte';
	import {
		countOfflineMangaChapters,
		getFirstOfflineChapterHref,
		listAllOfflineMangaChapters,
		listAllOfflineAnimeEpisodes,
		deleteOfflineAnimeEpisode,
		type OfflineAnimeEpisode
	} from '$lib/utils/offlineChapter';
	import { isNovelSource, chapterHref } from '$lib/utils/sourceKinds';
	import { proxyImage } from '$lib/utils/image';
	import { getOfflineCoverObjectUrl } from '$lib/utils/cacheCover';
	import { getHistory } from '$lib/stores/history';
	import {
		getLibraryRoot,
		pickLibraryRoot,
		rebuildLibraryTitleMetadata,
		restoreOfflineAnimeEpisodesFromDisk,
		requestStoredLibraryRoot,
		saveMangaChapterToDisk
	} from '$lib/utils/localFs';
	import {
		getPreferences,
		subscribePreferences,
		type AppPreferences
	} from '$lib/stores/preferences';

	type OfflineAnimeGroup = {
		key: string;
		sourceId: string;
		animeId: string;
		animeTitle: string;
		episodes: OfflineAnimeEpisode[];
		latestEpisode: OfflineAnimeEpisode;
	};

	let items = $state<LibraryEntry[]>([]);
	let selectedDownloadCategory = $state<'comic' | 'novel' | 'anime' | 'movie'>('comic');
	let categoryItems = $derived(
		selectedDownloadCategory === 'anime' || selectedDownloadCategory === 'movie'
			? []
			: items.filter((item) => entryIsNovel(item) === (selectedDownloadCategory === 'novel'))
	);
	let comicDownloadCount = $derived(
		new Set(items.filter((item) => !entryIsNovel(item)).map((item) => item.key)).size
	);
	let novelDownloadCount = $derived(
		new Set(items.filter((item) => entryIsNovel(item)).map((item) => item.key)).size
	);
	let prefs = $state<AppPreferences>(getPreferences());
	let busy = $state(false);
	let offlineMangaCount = $state(0);
	let offlineAnimeEpisodes = $state<OfflineAnimeEpisode[]>([]);
	let offlineMovieEpisodes = $derived(
		offlineAnimeEpisodes.filter((episode) => episode.contentType === 'movie')
	);
	let offlineMovieGroups = $derived.by(() => {
		const groups = new Map<string, Omit<OfflineAnimeGroup, 'latestEpisode'>>();
		for (const episode of offlineMovieEpisodes) {
			const key = `${episode.sourceId}:${episode.animeId}`;
			const group = groups.get(key) || {
				key,
				sourceId: episode.sourceId,
				animeId: episode.animeId,
				animeTitle: episode.animeTitle,
				episodes: []
			};
			group.episodes.push(episode);
			groups.set(key, group);
		}
		return Array.from(groups.values()).map((group) => {
			const episodes = [...group.episodes].sort((a, b) => a.savedAt - b.savedAt);
			return { ...group, episodes, latestEpisode: episodes[episodes.length - 1] };
		});
	});
	let offlineAnimeGroups = $derived.by(() => {
		const groups = new Map<string, Omit<OfflineAnimeGroup, 'latestEpisode'>>();
		for (const episode of offlineAnimeEpisodes) {
			if (episode.contentType === 'movie') continue;
			const normalizedAnimeId = episode.animeId.replace(/^\/+|\/+$/g, '');
			const key = `${episode.sourceId}:${normalizedAnimeId}`;
			let group = groups.get(key);
			if (!group) {
				group = {
					key,
					sourceId: episode.sourceId,
					animeId: episode.animeId,
					animeTitle: episode.animeTitle,
					episodes: []
				};
				groups.set(key, group);
			}
			group.episodes.push(episode);
		}

		return Array.from(groups.values())
			.map((group) => {
				const episodes = group.episodes.sort(
					(left, right) =>
						left.episodeNumber - right.episodeNumber || left.savedAt - right.savedAt
				);
				return { ...group, episodes, latestEpisode: episodes[episodes.length - 1] };
			})
			.sort(
				(left, right) =>
					right.latestEpisode.savedAt - left.latestEpisode.savedAt
			);
	});
	let offlineVideoPlayerSection = $state<HTMLElement | undefined>(undefined);
	let activeOfflineEpisode = $state<OfflineAnimeEpisode | null>(null);
	let activeOfflineVideoUrl = $state('');
	let activeOfflineGroupEpisodes = $derived.by(() => {
		if (!activeOfflineEpisode) return [];
		const groups =
			activeOfflineEpisode.contentType === 'movie' ? offlineMovieGroups : offlineAnimeGroups;
		const group = groups.find((item) =>
			item.episodes.some((episode) => episode.key === activeOfflineEpisode?.key)
		);
		return group?.episodes ?? [];
	});
	let activeOfflineEpisodeIndex = $derived(
		activeOfflineEpisode
			? activeOfflineGroupEpisodes.findIndex(
					(episode) => episode.key === activeOfflineEpisode?.key
				)
			: -1
	);
	let previousOfflineEpisode = $derived(
		activeOfflineEpisodeIndex > 0
			? activeOfflineGroupEpisodes[activeOfflineEpisodeIndex - 1]
			: null
	);
	let nextOfflineEpisode = $derived(
		activeOfflineEpisodeIndex >= 0 &&
			activeOfflineEpisodeIndex < activeOfflineGroupEpisodes.length - 1
			? activeOfflineGroupEpisodes[activeOfflineEpisodeIndex + 1]
			: null
	);
	let removingKeys = $state<Set<string>>(new Set());
	let syncingKey = $state('');
	let syncingBookmarks = $state(false);
	let msg = $state('');
	let diskOk = $state(false);
	let folderStatus = $state<LibraryFolderStatus>('unlinked');
	let offlineHrefs = $state<Record<string, string>>({});
	let coverUrls = $state<Record<string, string>>({});

	let batch = $state<{
		active: boolean;
		title: string;
		current: number;
		total: number;
		chapterLabel: string;
		phase: string;
		errors: number;
		cancelled: boolean;
	}>({
		active: false,
		title: '',
		current: 0,
		total: 0,
		chapterLabel: '',
		phase: '',
		errors: 0,
		cancelled: false
	});

	let warnOpen = $state(false);
	let warnTarget = $state<LibraryEntry | null>(null);

	function entryIsNovel(e: LibraryEntry): boolean {
		if (e.isNovel) return true;
		try {
			return isNovelSource(e.sourceId);
		} catch {
			return false;
		}
	}

	function offlineHref(e: LibraryEntry, chapterId: string, chapterTitle?: string): string {
		try {
			const href = chapterHref(e.sourceId, chapterId, entryIsNovel(e));
			const params = new URLSearchParams({
				manga: e.mangaId,
				title: e.mangaTitle,
				chapterTitle: chapterTitle || chapterId.split('/').filter(Boolean).pop() || 'Chapter'
			});
			return `${href}?${params}`;
		} catch {
			return '#';
		}
	}

	function offlineReadHref(e: LibraryEntry): string | null {
		const ch = e.chapters?.[0];
		if (!ch?.chapterId) return null;
		return offlineHref(e, String(ch.chapterId), ch.chapterTitle);
	}

	async function load() {
		diskOk = librarySupportsDisk();
		folderStatus = await getLibraryFolderStatus();
		if (folderStatus === 'connected') {
			try {
				const root = await getLibraryRoot();
				if (root) {
					const restored = await restoreOfflineAnimeEpisodesFromDisk(root);
					if (restored > 0) {
						msg = `Restored ${restored} offline anime episode(s) from the device folder.`;
					}
				}
			} catch (error) {
				console.error('[download] failed to restore offline anime videos from disk', error);
				msg = 'Could not restore offline anime videos from the device folder.';
			}
		}
		const [mangaCount, animeEpisodes] = await Promise.all([
			countOfflineMangaChapters(),
			listAllOfflineAnimeEpisodes()
		]);
		offlineMangaCount = mangaCount;
		offlineAnimeEpisodes = animeEpisodes;
		if (!isLibraryReady()) {
			items = sortedItems(await ensureLibraryLoaded());
		} else {
			items = sortedItems(getLibrary());
		}
		void loadCovers(items);
		void resolveOfflineHrefs(items);
	}

	async function loadCovers(list: LibraryEntry[]) {
		const pending = list.filter((e) => !coverUrls[e.key]);
		if (!pending.length) return;

		const concurrency = Math.min(16, Math.max(4, pending.length));
		let cursor = 0;
		async function worker() {
			while (cursor < pending.length) {
				const i = cursor++;
				const e = pending[i];
				try {
					const url = await getOfflineCoverObjectUrl(e.mangaId, e.sourceId, {
						title: e.mangaTitle,
						isNovel: entryIsNovel(e)
					});
					if (url) {
						coverUrls = { ...coverUrls, [e.key]: url };
					}
				} catch {
					/* ignore */
				}
			}
		}
		await Promise.all(Array.from({ length: concurrency }, () => worker()));
	}

	async function resolveOfflineHrefs(list: LibraryEntry[]) {
		const next: Record<string, string> = { ...offlineHrefs };
		for (const e of list) {
			const sync = offlineReadHref(e);
			if (sync) next[e.key] = sync;
		}
		offlineHrefs = next;

		const results = await Promise.all(
			list.map(async (e) => {
				try {
					const preferNovel = entryIsNovel(e);
					let href = await getFirstOfflineChapterHref(e.sourceId, e.mangaId, preferNovel);
					if (!href) href = await getFirstOfflineChapterHref(e.sourceId, e.mangaId, !preferNovel);
					if (href) {
						const routePrefix = `${chapterHref(e.sourceId, '', preferNovel).replace(/\/$/, '')}/`;
						const chapterId = decodeURIComponent(href.slice(routePrefix.length));
						const chapter = e.chapters?.find((item) => item.chapterId === chapterId);
						href = offlineHref(e, chapterId, chapter?.chapterTitle);
					}
					return [e.key, href || offlineReadHref(e) || ''] as const;
				} catch {
					return [e.key, offlineReadHref(e) || ''] as const;
				}
			})
		);
		const refined: Record<string, string> = { ...offlineHrefs };
		for (const [k, h] of results) {
			if (h) refined[k] = h;
			else delete refined[k];
		}
		offlineHrefs = refined;
	}

	function coverSrc(e: LibraryEntry): string {
		if (coverUrls[e.key]) return coverUrls[e.key];
		if (e.cover) return proxyImage(e.cover, e.sourceId, 200);
		return '';
	}

	async function handleSync() {
		busy = true;
		syncingBookmarks = true;
		msg = '';
		try {
			const n = await syncLibraryFromBookmarks();
			await load();
			msg =
				n > 0
					? `Synced ${n} title(s) from bookmarks.`
					: 'Already in sync with bookmarks.';
		} catch (e: any) {
			msg = e?.message || 'Sync failed';
		} finally {
			syncingBookmarks = false;
			busy = false;
		}
	}

	async function syncTitleMeta(e: LibraryEntry): Promise<{
		latest: string;
		total: number;
		newCount: number;
		lang: string;
		rebuilt: number;
	}> {
		const detailParams = new URLSearchParams({
			source: e.sourceId,
			id: e.mangaId.replace(/^\/+/, ''),
			offset: '0',
			limit: '1',
			refresh: '1'
		});
		const detailResponse = await fetch(`/api/manga-chapter?${detailParams}`);
		if (!detailResponse.ok) {
			throw new Error(`Failed to refresh series metadata (${detailResponse.status})`);
		}
		const detailResult = (await detailResponse.json()) as {
			series?: {
				id?: string;
				title?: string;
				cover?: string;
				description?: string;
				authors?: string[];
				author?: string;
				artist?: string;
				type?: string;
				genres?: string[];
			};
		};
		const series = detailResult.series;
		if (!series) throw new Error('Series metadata was not returned by the source');

		const chapters = await fetchAllChapters(e.sourceId, e.mangaId);
		const offline = getOfflineChapterIds(e.sourceId, e.mangaId);
		let latest = e.latestChapter || '';
		let maxN = -1;
		let lang = e.lang || defaultLangForSource(e.sourceId, entryIsNovel(e));
		let newCount = 0;
		for (const c of chapters) {
			const m = String(c.title || c.number || '').match(/(\d+(?:\.\d+)?)/);
			const n = m ? parseFloat(m[1]) : Number(c.number) || -1;
			if (n >= maxN) {
				maxN = n;
				latest = m ? m[1] : String(c.number ?? c.title ?? '');
			}
			if (c.lang) lang = String(c.lang);
			const id = c.id;
			const alt = id.startsWith('/') ? id.slice(1) : `/${id}`;
			if (!offline.has(id) && !offline.has(alt)) newCount++;
		}
		const mangaTitle = series.title?.trim() || e.mangaTitle;
		const cover = series.cover?.trim() || e.cover || '';
		const description = series.description || '';
		const author = series.author || series.authors?.[0] || '';
		const artist = series.artist || series.authors?.join(', ') || '';
		const rebuilt = await rebuildLibraryTitleMetadata({
			sourceId: e.sourceId,
			mangaId: series.id || e.mangaId,
			directoryMangaId: e.mangaId,
			mangaTitle,
			directoryTitle: e.mangaTitle,
			isNovel: entryIsNovel(e),
			cover,
			description,
			authors: series.authors,
			author,
			artist,
			type: series.type,
			genres: series.genres
		});
		await upsertLibraryEntry({
			mangaId: e.mangaId,
			mangaTitle,
			cover,
			sourceId: e.sourceId,
			isNovel: entryIsNovel(e),
			latestChapter: latest || undefined,
			lang: lang || undefined
		});
	
		if (cover) {
			try {
				const { cacheLibraryCover } = await import('$lib/utils/cacheCover');
				void cacheLibraryCover({
					mangaId: e.mangaId,
					sourceId: e.sourceId,
					coverUrl: cover,
					title: mangaTitle,
					isNovel: entryIsNovel(e)
				});
			} catch (error) {
				console.warn('[download] refresh cover cache', e.key, error);
			}
		}
		return { latest, total: chapters.length, newCount, lang, rebuilt };
	}

	async function handleSyncOne(e: LibraryEntry) {
		if (busy || batch.active) return;
		busy = true;
		syncingKey = e.key;
		msg = '';
		try {
			const r = await syncTitleMeta(e);
			await load();
			msg =
				`"${e.mangaTitle}": metadata rebuilt in ${r.rebuilt} file(s) · latest Ch. ${r.latest || '-'} · ` +
				(r.newCount > 0
					? `${r.newCount} chapter(s) not offline yet.`
					: `up to date (${r.total} chapter(s)).`);
		} catch (err: any) {
			msg = err?.message || 'Sync failed';
		} finally {
			syncingKey = '';
			busy = false;
		}
	}

	async function handleSyncUpdates() {
		if (busy || batch.active) return;
		const list = items.slice();
		if (!list.length) {
			msg = 'Download list is empty — nothing to sync.';
			return;
		}
		busy = true;
		msg = '';
		batch = {
			active: true,
			title: 'Sync updates',
			current: 0,
			total: list.length,
			chapterLabel: 'Checking titles…',
			phase: 'sync',
			errors: 0,
			cancelled: false
		};
		let updated = 0;
		let withNew = 0;
		let errors = 0;
		try {
			for (let i = 0; i < list.length; i++) {
				if (batch.cancelled) break;
				const e = list[i];
				batch = {
					...batch,
					current: i,
					chapterLabel: `${i + 1} / ${list.length} — ${e.mangaTitle}`,
					phase: 'sync'
				};
				try {
					const r = await syncTitleMeta(e);
					updated++;
					if (r.newCount > 0) withNew++;
				} catch (err) {
					console.warn('[sync updates]', e.key, err);
					errors++;
					batch = { ...batch, errors };
				}
			}
			await load();
			msg = batch.cancelled
				? 'Sync updates cancelled.'
				: `Checked ${updated} title(s)${withNew ? ` · ${withNew} have chapters not offline` : ' · all up to date'}${errors ? ` · ${errors} error(s)` : ''}.`;
		} finally {
			busy = false;
			batch = {
				active: false,
				title: '',
				current: 0,
				total: 0,
				chapterLabel: '',
				phase: '',
				errors: 0,
				cancelled: false
			};
		}
	}

	function sortedItems(list: LibraryEntry[]): LibraryEntry[] {
		return [...list].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
	}

	async function handlePickFolder() {
		busy = true;
		msg = '';
		try {
			const ok = await chooseLibraryFolder();
			msg = ok
				? 'OK — folder linked. Metadata, covers, and offline chapters restored from disk when present.'
				: 'Folder picker cancelled or not supported.';
			folderStatus = await getLibraryFolderStatus();
			if (ok) await load();
		} finally {
			busy = false;
		}
	}

	async function handleGrantFolderAccess() {
		busy = true;
		msg = '';
		try {
			const ok = await requestLibraryFolderPermission();
			msg = ok
				? 'Folder access restored. Downloads can save to the linked folder again.'
				: 'Could not restore access to the linked folder. Choose the folder again to reconnect it.';
			folderStatus = await getLibraryFolderStatus();
			if (ok) await load();
		} finally {
			busy = false;
		}
	}

	async function handleExportOfflineManga() {
		if (busy || batch.active) return;
		if (!offlineMangaCount) {
			msg = 'There are no offline manga chapters to export.';
			return;
		}
		if (!diskOk) {
			msg = 'Folder export requires a desktop browser that supports folder access, such as Chrome or Edge.';
			return;
		}

		busy = true;
		msg = '';
		try {
			const root = (await requestStoredLibraryRoot()) || (await pickLibraryRoot());
			if (!root) {
				msg = 'Folder access was not granted. No offline chapters were changed.';
				return;
			}
			folderStatus = await getLibraryFolderStatus();

			const chapters = await listAllOfflineMangaChapters();
			const total = chapters.length;
			if (!total) {
				offlineMangaCount = 0;
				msg = 'No offline manga chapter images were found to export.';
				return;
			}

			batch = {
				active: true,
				title: 'All offline manga',
				current: 0,
				total,
				chapterLabel: `0 / ${total}`,
				phase: 'export',
				errors: 0,
				cancelled: false
			};

			let completed = 0;
			let errors = 0;
			for (const chapter of chapters) {
				if (batch.cancelled) break;
				const mangaTitle = chapter.mangaTitle || 'Manga';
				const chapterTitle = chapter.chapterTitle || chapter.chapterId || 'Chapter';
				batch = {
					...batch,
					current: completed,
					chapterLabel: `${completed + 1} / ${total} — ${mangaTitle} · ${chapterTitle}`
				};
				try {
					await saveMangaChapterToDisk({
						root,
						mangaTitle,
						chapterTitle,
						pages: chapter.pages,
						meta: {
							source: chapter.sourceId,
							mangaId: chapter.mangaId,
							mangaTitle,
							chapterId: chapter.chapterId,
							chapterTitle,
							savedAt: chapter.savedAt,
							pageCount: chapter.pages.length
						}
					});
				} catch (error) {
					console.error('[offline export] failed to save chapter', chapter.key, error);
					errors++;
					batch = { ...batch, errors };
				} finally {
					completed++;
					batch = {
						...batch,
						current: completed,
						chapterLabel: `${completed} / ${total} — ${mangaTitle} · ${chapterTitle}`
					};
				}
			}

			const saved = completed - errors;
			msg = batch.cancelled
				? `Export cancelled: ${saved} of ${total} chapter(s) copied. Browser offline copies were kept.`
				: `Export finished: ${saved} of ${total} chapter(s) copied to Rokuyomu/Download/Manga.${errors ? ` ${errors} failed; see the console for details.` : ''} Browser offline copies were kept.`;
		} catch (error) {
			console.error('[offline export] failed', error);
			msg = error instanceof Error ? `Export failed: ${error.message}` : 'Export failed.';
		} finally {
			batch = {
				active: false,
				title: '',
				current: 0,
				total: 0,
				chapterLabel: '',
				phase: '',
				errors: 0,
				cancelled: false
			};
			busy = false;
		}
	}

	async function handleRemove(e: LibraryEntry) {
		if (removingKeys.has(e.key)) return;
		removingKeys = new Set(removingKeys).add(e.key);
		msg = '';
		items = items.filter((x) => x.key !== e.key);
		try {
			await removeLibraryEntry(e.mangaId, e.sourceId);
		} catch (error) {
			console.error('[download] failed to remove offline title', e.key, error);
			msg = `Could not delete offline data for "${e.mangaTitle}". Please try again.`;
			await load();
		} finally {
			const next = new Set(removingKeys);
			next.delete(e.key);
			removingKeys = next;
		}
	}

	async function handleClear() {
		if (
			!confirm(
				'Delete all offline chapters and clear the download list? Files on disk are not deleted.'
			)
		)
			return;
		msg = '';
		try {
			await clearLibrary();
			await load();
		} catch (e) {
			console.error('[download] failed to clear offline library', e);
			msg = 'Could not delete all offline data. Please try again.';
		}
	}

	async function playOfflineVideo(episode: OfflineAnimeEpisode) {
		try {
			let file = episode.video;
			if (episode.fileHandle) {
				const fileHandle = episode.fileHandle as FileSystemFileHandle & {
					requestPermission?: (descriptor: { mode: 'read' }) => Promise<PermissionState>;
				};
				if (typeof fileHandle.requestPermission === 'function') {
					const permission = await fileHandle.requestPermission({ mode: 'read' });
					if (permission !== 'granted') {
						throw new Error('Allow read access to the download folder, then try again.');
					}
				}
				file = await episode.fileHandle.getFile();
			}
			if (!file) throw new Error('The saved video file is unavailable.');

			if (activeOfflineVideoUrl) URL.revokeObjectURL(activeOfflineVideoUrl);
			const videoBlob = episode.mimeType
				? file.slice(0, file.size, episode.mimeType)
				: file;
			activeOfflineVideoUrl = URL.createObjectURL(videoBlob);
			activeOfflineEpisode = episode;
			await tick();
			offlineVideoPlayerSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		} catch (error) {
			console.error('[download] failed to play offline video', episode.key, error);
			msg =
				error instanceof Error
					? `Could not open "${offlineVideoTitle(episode)}": ${error.message}`
					: 'Could not open the offline video.';
		}
	}

	function offlineVideoTitle(episode: OfflineAnimeEpisode): string {
		return episode.contentType === 'movie'
			? episode.animeTitle
			: `${episode.animeTitle} · Episode ${episode.episodeNumber}`;
	}

	function closeOfflineVideoPlayer() {
		if (activeOfflineVideoUrl) URL.revokeObjectURL(activeOfflineVideoUrl);
		activeOfflineVideoUrl = '';
		activeOfflineEpisode = null;
	}

	function setDownloadCategory(category: 'comic' | 'novel' | 'anime' | 'movie') {
		const activeCategory = activeOfflineEpisode?.contentType === 'movie' ? 'movie' : 'anime';
		if (activeOfflineEpisode && category !== activeCategory) closeOfflineVideoPlayer();
		selectedDownloadCategory = category;
	}

	async function handleRemoveOfflineGroup(group: OfflineAnimeGroup) {
		try {
			for (const episode of group.episodes) {
				await deleteOfflineAnimeEpisode(episode.sourceId, episode.episodeId);
			}
			if (group.episodes.some((episode) => activeOfflineEpisode?.key === episode.key)) {
				closeOfflineVideoPlayer();
			}
			offlineAnimeEpisodes = offlineAnimeEpisodes.filter(
				(episode) => !group.episodes.some((item) => item.key === episode.key)
			);
		} catch (error) {
			console.error('[download] failed to remove offline video group', group.key, error);
			msg =
				error instanceof Error
					? `Could not remove offline videos for "${group.animeTitle}": ${error.message}`
					: `Could not remove offline videos for "${group.animeTitle}".`;
		}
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
			tr: 'tr'
		};
		return map[l] || '';
	}

	function defaultLangForSource(sourceId: string, isNovel?: boolean): string {
		const s = String(sourceId || '').toLowerCase();
		const idLang = new Set([
			'sakuranovel',
			'meionovel',
			'bacalightnovel',
			'noveltoon',
			'lovelyblossoms',
			'ylnime',
			'samehadaku'
		]);
		if (idLang.has(s)) return 'id';
		const jaLang = new Set(['weloma', 'rawkuma', 'senkuro']);
		if (jaLang.has(s)) return 'ja';
		const koLang = new Set(['asurascans', 'flamecomics', 'reaperscans']);
		if (koLang.has(s)) return 'ko';
		const zhLang = new Set(['manhuaplus', 'mangadex']);
		if (zhLang.has(s)) return 'zh';
		if (isNovel) return 'en';
		return 'en';
	}

	function effectiveLang(e: LibraryEntry): string {
		return (e.lang && String(e.lang).trim()) || defaultLangForSource(e.sourceId, entryIsNovel(e));
	}

	function latestChapterLabel(e: LibraryEntry): string {
		if (e.latestChapter) return String(e.latestChapter);
		let max = 0;
		for (const c of e.chapters || []) {
			const m = String(c.chapterTitle || '').match(/(\d+(?:\.\d+)?)/);
			if (m) max = Math.max(max, parseFloat(m[1]));
		}
		return max > 0 ? String(max) : '';
	}

	function href(e: LibraryEntry) {
		const id = e.mangaId.startsWith('/') ? e.mangaId : `/${e.mangaId}`;
		return `/series/${e.sourceId}${id}`;
	}

	function animeHref(episode: OfflineAnimeEpisode) {
		const id = episode.animeId.startsWith('/') ? episode.animeId : `/${episode.animeId}`;
		return `/anime/series/${episode.sourceId}${id}`;
	}

	function movieHref(episode: OfflineAnimeEpisode) {
		const id = episode.animeId.startsWith('/') ? episode.animeId : `/${episode.animeId}`;
		return `/movie/${episode.sourceId}${id}`;
	}

	function animeCover(episode: OfflineAnimeEpisode): string {
		if (episode.cover) return episode.cover;
		const normalizeId = (id: string) => id.replace(/^\/+|\/+$/g, '');
		return (
			getHistory().find(
				(entry) =>
					entry.contentType === 'anime' &&
					entry.sourceId === episode.sourceId &&
					normalizeId(entry.mangaId) === normalizeId(episode.animeId)
			)?.cover || ''
		);
	}

	function onCoverError(ev: Event) {
		const img = ev.currentTarget as HTMLImageElement;
		const original = img.dataset.original;
		if (!original || img.dataset.fallback === '1') {
			img.style.opacity = '0';
			return;
		}
		img.dataset.fallback = '1';
		img.src = `/api/proxy?url=${encodeURIComponent(original)}&source=${img.dataset.source || ''}`;
	}

	type ChapterRow = { id: string; title: string; number?: number; lang?: string };

	async function fetchAllChapters(source: string, mangaId: string): Promise<ChapterRow[]> {
		const out: ChapterRow[] = [];
		let offset = 0;
		const limit = 50;
		let total = Infinity;
		const id = mangaId.startsWith('/') ? mangaId.slice(1) : mangaId;

		while (offset < total) {
			const params = new URLSearchParams({
				source,
				id,
				offset: String(offset),
				limit: String(limit),
				sort: 'oldest'
			});
			const res = await fetch(`/api/manga-chapter?${params}`);
			if (!res.ok) throw new Error(`Failed to load chapters (${res.status})`);
			const j = (await res.json()) as {
				chapters?: any[];
				total?: number;
				hasMore?: boolean;
			};
			if (typeof j.total === 'number') total = j.total;
			const batchList = Array.isArray(j.chapters) ? j.chapters : [];
			for (const c of batchList) {
				if (c?.id == null) continue;
				out.push({
					id: String(c.id),
					title: String(c.title || `Chapter ${c.number ?? ''}`),
					number: c.number,
					lang: c.lang ? String(c.lang) : undefined
				});
			}
			if (!j.hasMore || batchList.length === 0) break;
			offset += batchList.length;
		}
		return out;
	}

	function cancelBatch() {
		batch = { ...batch, cancelled: true };
	}

	function openBatchWarn(e: LibraryEntry) {
		if (batch.active || busy) return;
		warnTarget = e;
		warnOpen = true;
	}

	function closeBatchWarn() {
		warnOpen = false;
		warnTarget = null;
	}

	async function confirmBatchDownload() {
		const target = warnTarget;
		if (!target || batch.active || busy) return;
		const e: LibraryEntry = target;
		warnOpen = false;
		warnTarget = null;

		const offline = getOfflineChapterIds(e.sourceId, e.mangaId);

		batch = {
			active: true,
			title: e.mangaTitle,
			current: 0,
			total: 0,
			chapterLabel: 'Loading chapter list…',
			phase: 'fetch',
			errors: 0,
			cancelled: false
		};

		try {
			const chapters = await fetchAllChapters(e.sourceId, e.mangaId);
			try {
				let latest = '';
				let maxN = -1;
				let lang = e.lang || defaultLangForSource(e.sourceId, entryIsNovel(e));
				for (const c of chapters) {
					const m = String(c.title || c.number || '').match(/(\d+(?:\.\d+)?)/);
					const n = m ? parseFloat(m[1]) : Number(c.number) || -1;
					if (n >= maxN) {
						maxN = n;
						latest = m ? m[1] : String(c.number ?? c.title ?? '');
					}
					if (c.lang) lang = String(c.lang);
				}
				if (latest || lang) {
					const { upsertLibraryEntry } = await import('$lib/stores/download.svelte');
					await upsertLibraryEntry({
						mangaId: e.mangaId,
						mangaTitle: e.mangaTitle,
						cover: e.cover || '',
						sourceId: e.sourceId,
						isNovel: entryIsNovel(e),
						latestChapter: latest || undefined,
						lang: lang || undefined
					});
				}
			} catch (err) {
				console.warn('[library] latestChapter update', err);
			}
			const pending = chapters.filter((c) => {
				const n = c.id;
				const alt = n.startsWith('/') ? n.slice(1) : `/${n}`;
				return !offline.has(n) && !offline.has(alt);
			});

			if (pending.length === 0) {
				msg = `All ${chapters.length} chapter(s) already offline for "${e.mangaTitle}".`;
				batch = { ...batch, active: false };
				await load();
				return;
			}

			batch = {
				...batch,
				total: pending.length,
				chapterLabel: `0 / ${pending.length}`,
				phase: 'download'
			};

			let errors = 0;
			let completed = 0;
			const concurrency = entryIsNovel(e)
				? Math.min(4, pending.length)
				: Math.min(2, pending.length);
			let cursor = 0;

			async function worker() {
				while (true) {
					if (batch.cancelled) return;
					const i = cursor++;
					if (i >= pending.length) return;
					const ch = pending[i];
					batch = {
						...batch,
						current: completed,
						chapterLabel: `${completed + 1} / ${pending.length} — ${ch.title}`,
						phase: 'download'
					};
					try {
						if (entryIsNovel(e)) {
							await downloadNovelChapterPdf({
								source: e.sourceId,
								chapterId: ch.id,
								chapterTitle: ch.title,
								novelTitle: e.mangaTitle,
								mangaId: e.mangaId,
								cover: e.cover || '',
								batchMode: true,
								onProgress: (p) => {
									batch = { ...batch, phase: p.phase || 'download' };
								}
							});
						} else {
							await downloadChapter({
								source: e.sourceId,
								chapterId: ch.id,
								chapterTitle: ch.title,
								mangaTitle: e.mangaTitle,
								mangaId: e.mangaId,
								cover: e.cover || '',
								offlineOnly: true,
								onProgress: (p) => {
									batch = { ...batch, phase: p.phase || 'download' };
								}
							});
						}
					} catch (err) {
						console.error('[batch download]', ch.id, err);
						errors++;
						batch = { ...batch, errors };
					} finally {
						completed++;
						batch = {
							...batch,
							current: completed,
							chapterLabel: `${completed} / ${pending.length} — ${ch.title}`
						};
					}
				}
			}

			await Promise.all(Array.from({ length: concurrency }, () => worker()));

			const done = batch.cancelled
				? `Batch cancelled for "${e.mangaTitle}" (${batch.current}/${pending.length}).`
				: `Batch done for "${e.mangaTitle}": ${pending.length - errors} ok, ${errors} failed, ${chapters.length - pending.length} skipped.`;
			msg = done;
			await load();
		} catch (err: any) {
			msg = err?.message || 'Batch download failed';
		} finally {
			batch = {
				active: false,
				title: '',
				current: 0,
				total: 0,
				chapterLabel: '',
				phase: '',
				errors: 0,
				cancelled: false
			};
		}
	}

	onMount(() => {
		void load();
		const unsubPrefs = subscribePreferences((p) => {
			prefs = p;
		});
		const onLib = () => {
			void load();
		};
		window.addEventListener('library-changed', onLib);
		const onOfflineAnime = () => {
			void listAllOfflineAnimeEpisodes()
				.then((episodes) => (offlineAnimeEpisodes = episodes))
				.catch((error) => {
					console.error('[download] failed to refresh offline anime videos', error);
					msg = 'Could not refresh offline anime videos.';
				});
		};
		window.addEventListener('offline-anime-episodes-changed', onOfflineAnime);
		const t = setTimeout(() => void load(), 300);
		return () => {
			unsubPrefs();
			window.removeEventListener('library-changed', onLib);
			window.removeEventListener('offline-anime-episodes-changed', onOfflineAnime);
			clearTimeout(t);
			if (activeOfflineVideoUrl) URL.revokeObjectURL(activeOfflineVideoUrl);
		};
	});
</script>

<svelte:head>
	<title>Download | Rokuyomu</title>
	<style>
		.episode-number-scroll {
			scrollbar-width: thin;
			scrollbar-color: rgba(161, 161, 170, 0.55) transparent;
		}

		.episode-number-scroll::-webkit-scrollbar {
			height: 3px;
		}

		.episode-number-scroll::-webkit-scrollbar-track {
			background: transparent;
		}

		.episode-number-scroll::-webkit-scrollbar-thumb {
			border-radius: 999px;
			background: rgba(161, 161, 170, 0.55);
		}

		.badge-stick {
			display: inline-flex;
			align-items: center;
			padding: 0.08rem 0.28rem;
			font-size: 0.5rem;
			font-weight: 700;
			letter-spacing: 0.02em;
			text-transform: uppercase;
			line-height: 1.1;
			border: 1px solid transparent;
			box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
			max-width: 48%;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		@media (max-width: 640px) {
			.badge-stick {
				padding: 0.05rem 0.2rem;
				font-size: 0.42rem;
				letter-spacing: 0.01em;
				max-width: 42%;
				box-shadow: 0 1px 1px rgba(0, 0, 0, 0.2);
			}
			.badge-source {
				max-width: 50%;
			}
			.badge-offline {
				max-width: 55%;
			}
		}
		@media (min-width: 641px) {
			.badge-stick {
				padding: 0.12rem 0.35rem;
				font-size: 0.55rem;
				max-width: 55%;
			}
		}
		.badge-stick-tl {
			border-radius: 0 0 0.25rem 0;
		}
		.badge-stick-bl {
			border-radius: 0 0.25rem 0 0;
		}
		.badge-stick-br {
			border-radius: 0.25rem 0 0 0;
		}
		.badge-type-manga {
			background: rgba(201, 23, 20, 0.78);
			border-color: rgba(248, 113, 113, 0.35);
			color: #fef2f2;
		}
		.badge-type-novel {
			background: rgba(234, 179, 8, 0.82);
			border-color: rgba(250, 204, 21, 0.4);
			color: #1c1917;
		}
		.badge-type-anime {
			background: rgba(16, 185, 129, 0.82);
			border-color: rgba(52, 211, 153, 0.4);
			color: #ecfdf5;
		}
		.badge-source {
			background: rgba(147, 51, 234, 0.78);
			border-color: rgba(192, 132, 252, 0.35);
			color: #faf5ff;
		}
		.badge-offline {
			background: rgba(0, 0, 0, 0.82);
			border-color: rgba(63, 63, 70, 0.5);
			color: #fafafa;
		}
		.badge-stick-ch {
			border-radius: 0 0.25rem 0.25rem 0;
			margin-top: 1px;
		}
		.badge-chapter {
			background: rgba(234, 179, 8, 0.82);
			border-color: rgba(250, 204, 21, 0.4);
			color: #1c1917;
			font-weight: 800;
		}
	</style>
</svelte:head>

<div class="mx-auto max-w-6xl p-4 md:p-6">
	<div
		class="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800"
	>
		<div>
			<h1 class="flex items-center gap-2 text-xl font-bold text-zinc-900 md:text-2xl dark:text-zinc-100">
				<Download class="h-6 w-6 text-violet-500" />
				Download
			</h1>
			<p class="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
				Offline library · files on your disk
			</p>
		</div>
		<div class="flex flex-wrap gap-2">
			{#if diskOk && folderStatus !== 'unlinked'}
				<button
					type="button"
					onclick={handlePickFolder}
					disabled={busy || batch.active}
					class="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800"
					title="Choose / change the folder used for downloads"
				>
					<FolderOpen class="h-4 w-4" />
					{folderStatus === 'connected' ? 'Change folder' : 'Choose folder'}
				</button>
			{/if}
			<button
				type="button"
				onclick={handleSyncUpdates}
				disabled={busy || batch.active || !items.length}
				class="flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-sm text-sky-700 transition hover:bg-sky-500/20 disabled:opacity-50 dark:border-sky-600/50 dark:bg-sky-600/15 dark:text-sky-200 dark:hover:bg-sky-600/30"
				title="Check all titles for newer chapters and sort by latest update"
			>
				<RefreshCw class="h-4 w-4 {batch.active && batch.phase === 'sync' ? 'animate-spin' : ''}" />
				Sync Updates
			</button>
			<button
				type="button"
				onclick={handleExportOfflineManga}
				disabled={busy || batch.active || offlineMangaCount === 0 || !diskOk}
				class="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-50 dark:border-emerald-600/50 dark:bg-emerald-600/15 dark:text-emerald-200 dark:hover:bg-emerald-600/30"
				title="Copy manga chapters from browser offline storage to the linked folder"
			>
				<FolderOpen class="h-4 w-4" />
				Export offline manga
			</button>
			<button
				type="button"
				onclick={handleSync}
				disabled={busy || batch.active}
				class="flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-sm text-violet-700 transition hover:bg-violet-500/20 disabled:opacity-50 dark:border-violet-600/50 dark:bg-violet-600/15 dark:text-violet-200 dark:hover:bg-violet-600/30"
				title="Import bookmark titles into library (metadata only)"
			>
				<RefreshCw class="h-4 w-4 {syncingBookmarks ? 'animate-spin' : ''}" />
				Sync Bookmarks
			</button>
			{#if items.length}
				<button
					type="button"
					onclick={handleClear}
					disabled={batch.active || removingKeys.size > 0}
					class="flex items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-50 px-3 py-1.5 text-sm text-red-600 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-500/30 dark:bg-transparent dark:text-red-400 dark:hover:bg-red-500/10"
				>
					<Trash2 class="h-4 w-4" />
					Clear
				</button>
			{/if}
		</div>
	</div>

	{#if batch.active}
		<div
			class="mb-4 rounded-xl border border-violet-300/50 bg-violet-50 p-3 dark:border-violet-600/40 dark:bg-violet-950/40"
		>
			<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
				<div class="min-w-0">
					<p class="truncate text-sm font-semibold text-violet-900 dark:text-violet-100">
						{batch.phase === 'export' ? 'Export offline manga' : 'Batch download'} · {batch.title}
					</p>
					<p class="mt-0.5 truncate text-xs text-violet-700/80 dark:text-violet-300/80">
						{batch.chapterLabel}
						{#if batch.phase}
							<span class="opacity-70"> · {batch.phase}</span>
						{/if}
						{#if batch.errors}
							<span class="text-red-600 dark:text-red-400"> · {batch.errors} error(s)</span>
						{/if}
					</p>
				</div>
				<button
					type="button"
					onclick={cancelBatch}
					class="shrink-0 rounded-lg border border-violet-400/40 px-2.5 py-1 text-xs font-medium text-violet-800 hover:bg-violet-200/50 dark:text-violet-200 dark:hover:bg-violet-900/50"
				>
					Cancel
				</button>
			</div>
			<div class="h-2 overflow-hidden rounded-full bg-violet-200/80 dark:bg-violet-900/80">
				<div
					class="h-full rounded-full bg-violet-500 transition-all duration-300 dark:bg-violet-400"
					style="width: {batch.total ? Math.min(100, Math.round(((batch.current + 0.25) / batch.total) * 100)) : 5}%"
				></div>
			</div>
			<p class="mt-1.5 text-[10px] text-violet-600 dark:text-violet-400">
				Keep this tab open. Already offline chapters are skipped. Batch runs in parallel (faster).
			</p>
		</div>
	{/if}

	{#if msg}
		<p
			class="mb-4 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300"
		>
			{msg}
		</p>
	{/if}

	<div
		class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<p class="text-zinc-600 dark:text-zinc-400">
			<strong class="text-zinc-800 dark:text-zinc-200">Device folder:</strong>
			{#if folderStatus === 'connected'}
				connected — offline chapters are also saved in the app.
			{:else if folderStatus === 'permission-needed'}
				permission needed — grant access to save files there.
			{:else if folderStatus === 'unsupported'}
				not supported by this browser — offline app storage is still available.
			{:else}
				not connected — chapters can still be saved for offline reading in the app.
			{/if}
		</p>
		{#if folderStatus === 'unlinked'}
			<button
				type="button"
				onclick={handlePickFolder}
				disabled={busy || batch.active}
				class="rounded-md px-2 py-1 font-semibold text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/40"
			>
				Connect folder
			</button>
		{:else if folderStatus === 'permission-needed'}
			<button
				type="button"
				onclick={handleGrantFolderAccess}
				disabled={busy || batch.active}
				class="rounded-md px-2 py-1 font-semibold text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/40"
			>
				Grant access
			</button>
		{/if}
	</div>

	<div
		class="mb-6 flex items-start gap-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/30 dark:text-zinc-400"
	>
		<HardDrive class="mt-0.5 h-4 w-4 shrink-0 text-violet-500 dark:text-violet-400" />
		<div>
			<p class="font-medium text-zinc-800 dark:text-zinc-300">How it works</p>
			<ul class="mt-1 list-inside list-disc space-y-0.5">
				<li>
					Chrome/Edge: pick a parent folder once — the app creates
					<code
						class="rounded bg-zinc-200/80 px-1 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-300"
						>Rokuyomu/Download/Manga|Novel|Anime/…</code
					>
					and
					<code
						class="rounded bg-zinc-200/80 px-1 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-300"
						>Rokuyomu/Bookmark/</code
					>
					(JSON + covers) automatically.
				</li>
				<li>Manga chapters save as image folders; novels save PDF/EPUB (+ .txt for offline restore). Removing a title deletes its offline chapters from the app, but files on disk stay. Pick the folder again to re-import.</li>
				<li>
					Anime episodes are listed below and saved in the selected folder under
					<code>Download/Anime/</code>. Their list is restored from disk metadata when the folder is
					connected.
				</li>
				<li>
					<strong>Download</strong> batch-downloads remaining chapters;
					<strong>Sync</strong> (per card or Sync Updates) refreshes latest chapter and sorts by
					newest update.
				</li>
				<li>
					<strong>Export offline manga</strong> copies manga chapters already stored in this
					browser to the selected folder; it does not remove the browser copies.
				</li>
				<li>
					Browsers without folder access cannot save directly into a device folder: manga downloads
					fall back to ZIP / single files. Auto-downloads remain in the app's offline browser storage.
				</li>
			</ul>
		</div>
	</div>

	{#if (selectedDownloadCategory === 'anime' || selectedDownloadCategory === 'movie') && activeOfflineEpisode && activeOfflineVideoUrl}
		<section
			bind:this={offlineVideoPlayerSection}
			class="mx-[-1rem] mb-6 scroll-mt-24 border-y border-zinc-200 bg-white p-0 dark:border-zinc-800 dark:bg-zinc-900/40 md:mx-0 md:rounded-xl md:border md:p-3"
		>
			<div class="mb-2 flex items-center justify-between gap-3 px-3 pt-3 md:px-0 md:pt-0">
				<div class="min-w-0">
					<p class="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
						{offlineVideoTitle(activeOfflineEpisode)}
					</p>
					<p class="truncate text-xs text-zinc-500 dark:text-zinc-400">
						{activeOfflineEpisode.contentType === 'movie'
							? activeOfflineEpisode.animeTitle
							: activeOfflineEpisode.episodeTitle}
						· {activeOfflineEpisode.streamLabel}
					</p>
				</div>
				<button
					type="button"
					onclick={closeOfflineVideoPlayer}
					class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
					aria-label="Close offline video player"
					title="Close player"
				>
					<X class="h-4 w-4" />
				</button>
			</div>
			<!-- svelte-ignore a11y_media_has_caption -->
			<video
				src={activeOfflineVideoUrl}
				controls
				autoplay
				playsinline
				class="aspect-video w-full rounded-none bg-black md:rounded-lg"
				aria-label={offlineVideoTitle(activeOfflineEpisode)}
			></video>
			{#if activeOfflineGroupEpisodes.length > 1}
				<div class="flex flex-wrap items-center gap-2 px-3 py-3 md:px-0">
					<button
						type="button"
						onclick={() => previousOfflineEpisode && void playOfflineVideo(previousOfflineEpisode)}
						disabled={!previousOfflineEpisode}
						class="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-300 px-2 text-xs text-zinc-700 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-200"
					>
						<ChevronLeft class="h-4 w-4" /> Prev
					</button>
					<div class="episode-number-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
						{#each activeOfflineGroupEpisodes as episode (episode.key)}
							<button
								type="button"
								onclick={() => void playOfflineVideo(episode)}
								class="h-8 min-w-8 rounded-md border px-1.5 text-xs font-semibold {activeOfflineEpisode?.key ===
								episode.key
									? 'border-violet-500 bg-violet-600 text-white'
									: 'border-zinc-300 dark:border-zinc-700'}"
								aria-label={`Play ${offlineVideoTitle(episode)}`}
							>
								{episode.episodeNumber}
							</button>
						{/each}
					</div>
					<button
						type="button"
						onclick={() => nextOfflineEpisode && void playOfflineVideo(nextOfflineEpisode)}
						disabled={!nextOfflineEpisode}
						class="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-300 px-2 text-xs text-zinc-700 disabled:cursor-not-allowed disabled:opacity-35 dark:border-zinc-700 dark:text-zinc-200"
					>
						Next <ChevronRight class="h-4 w-4" />
					</button>
				</div>
			{/if}
		</section>
	{/if}

	<div
		class="mx-auto mb-5 grid w-full max-w-2xl grid-cols-2 gap-1 rounded-xl border border-zinc-200 bg-zinc-100 p-1 sm:grid-cols-4 dark:border-zinc-700 dark:bg-zinc-900"
		role="group"
		aria-label="Filter downloads by category"
	>
		<button
			type="button"
			onclick={() => setDownloadCategory('comic')}
			aria-pressed={selectedDownloadCategory === 'comic'}
			class="flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-2 text-sm font-semibold whitespace-nowrap transition sm:gap-2 sm:px-3 {selectedDownloadCategory ===
			'comic'
				? 'bg-violet-600 text-white shadow'
				: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
		>
			<BookMarked class="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
			<span class="min-w-0 truncate">Comic</span>
			<span
				class="shrink-0 rounded-full px-1 py-0.5 text-[10px] leading-none sm:px-1.5 {selectedDownloadCategory ===
				'comic'
					? 'bg-white/20 text-white'
					: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}"
				>{comicDownloadCount}</span
			>
		</button>
		<button
			type="button"
			onclick={() => setDownloadCategory('novel')}
			aria-pressed={selectedDownloadCategory === 'novel'}
			class="flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-2 text-sm font-semibold whitespace-nowrap transition sm:gap-2 sm:px-3 {selectedDownloadCategory ===
			'novel'
				? 'bg-amber-600 text-white shadow'
				: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
		>
			<BookOpen class="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
			<span class="min-w-0 truncate">Novel</span>
			<span
				class="shrink-0 rounded-full px-1 py-0.5 text-[10px] leading-none sm:px-1.5 {selectedDownloadCategory ===
				'novel'
					? 'bg-white/20 text-white'
					: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}"
				>{novelDownloadCount}</span
			>
		</button>
		<button
			type="button"
			onclick={() => setDownloadCategory('anime')}
			aria-pressed={selectedDownloadCategory === 'anime'}
			class="flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-2 text-sm font-semibold whitespace-nowrap transition sm:gap-2 sm:px-3 {selectedDownloadCategory ===
			'anime'
				? 'bg-sky-600 text-white shadow'
				: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
		>
			<Clapperboard class="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
			<span class="min-w-0 truncate">Anime</span>
			<span
				class="shrink-0 rounded-full px-1 py-0.5 text-[10px] leading-none sm:px-1.5 {selectedDownloadCategory ===
				'anime'
					? 'bg-white/20 text-white'
					: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}"
				>{offlineAnimeGroups.length}</span
			>
		</button>
		<button
			type="button"
			onclick={() => setDownloadCategory('movie')}
			aria-pressed={selectedDownloadCategory === 'movie'}
			class="flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-2 text-sm font-semibold whitespace-nowrap transition sm:gap-2 sm:px-3 {selectedDownloadCategory ===
			'movie'
				? 'bg-emerald-600 text-white shadow'
				: 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'}"
		>
			<Film class="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
			<span class="min-w-0 truncate">Movie</span>
			<span
				class="shrink-0 rounded-full px-1 py-0.5 text-[10px] leading-none sm:px-1.5 {selectedDownloadCategory ===
				'movie'
					? 'bg-white/20 text-white'
					: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}"
				>{offlineMovieGroups.length}</span
			>
		</button>
	</div>

	{#if selectedDownloadCategory === 'movie'}
		{#if offlineMovieGroups.length === 0}
			<div class="py-16 text-center text-sm text-zinc-500">No offline Movie downloads yet.</div>
		{:else}
			<div class="grid grid-cols-3 gap-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
				{#each offlineMovieGroups as group (group.key)}
					<article
						class="group relative flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/10 dark:shadow-none dark:hover:border-zinc-700"
					>
						<a
							href={movieHref(group.latestEpisode)}
							aria-label="Open {group.animeTitle}"
							class="relative aspect-[3/4] w-full overflow-hidden bg-zinc-100 dark:bg-zinc-800"
						>
							{#if group.latestEpisode.cover}
								<img
									src={group.latestEpisode.cover}
									alt={group.animeTitle}
									class="h-full w-full object-cover transition duration-300 group-hover:scale-105"
								/>
							{:else}
								<div class="flex h-full w-full items-center justify-center">
									<Clapperboard class="h-8 w-8 text-zinc-300 dark:text-zinc-700" />
								</div>
							{/if}
							<span class="badge-stick badge-stick-tl badge-source absolute top-0 left-0 z-20">
								{group.sourceId}
							</span>
						</a>
						<div class="p-3">
							<p class="line-clamp-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">{group.animeTitle}</p>
							<p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{group.episodes.length} file</p>
							<div class="mt-3 flex items-center justify-center gap-2">
								<button
									type="button"
									onclick={() => void playOfflineVideo(group.latestEpisode)}
									class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-emerald-500/10 text-emerald-700 transition hover:bg-emerald-500 hover:text-white dark:text-emerald-400"
									title="Play downloaded movie"
									aria-label="Play {group.animeTitle}"
								>
									<Play class="h-4 w-4" />
								</button>
								<button
									type="button"
									onclick={() => void handleRemoveOfflineGroup(group)}
									class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-red-50 text-red-600 transition hover:bg-red-500 hover:text-white dark:bg-red-500/10 dark:text-red-400"
									title="Delete downloaded movie files"
									aria-label="Delete all offline files for {group.animeTitle}"
								>
									<Trash2 class="h-4 w-4" />
								</button>
							</div>
						</div>
					</article>
				{/each}
			</div>
		{/if}
	{/if}

	{#if selectedDownloadCategory === 'anime' && offlineAnimeGroups.length > 0}
		<div class="mb-6">
			<div class="grid grid-cols-3 gap-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
				{#each offlineAnimeGroups as group (group.key)}
					{@const episode = group.latestEpisode}
					{@const cover = animeCover(episode)}
					{@const language = defaultLangForSource(group.sourceId)}
					{@const flag = listChapterFlag(language)}
					<article
						class="group relative flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/10 dark:shadow-none dark:hover:border-zinc-700"
					>
						<a
							href={animeHref(episode)}
							class="relative aspect-[3/4] w-full overflow-hidden bg-zinc-100 dark:bg-zinc-800"
						>
							{#if cover}
								<img
									src={proxyImage(cover, episode.sourceId, 200)}
									data-original={cover}
									data-source={episode.sourceId}
									alt={episode.animeTitle}
									class="h-full w-full object-cover transition duration-300 group-hover:scale-105"
									loading="lazy"
									onerror={onCoverError}
								/>
							{:else}
								<div class="flex h-full w-full items-center justify-center">
									<Clapperboard class="h-8 w-8 text-zinc-300 dark:text-zinc-700" />
								</div>
							{/if}
							<span class="badge-stick badge-stick-tl badge-source absolute top-0 left-0 z-20">
								{episode.sourceId}
							</span>
							<span
								class="badge-stick badge-stick-ch badge-chapter absolute top-[12px] left-0 z-20 flex max-w-[55%] items-center gap-0.5 sm:top-[17px] sm:max-w-[60%]"
							>
								{#if flag}
									<span
										class="fi fi-{flag} shrink-0 text-[8px] leading-none sm:text-[9px]"
										title={language}
									></span>
								{/if}
								<span>EP. {episode.episodeNumber}</span>
							</span>
							<span class="badge-stick badge-stick-bl badge-type-anime absolute bottom-0 left-0 z-20">
								ANIME
							</span>
							<span class="badge-stick badge-stick-br badge-offline absolute right-0 bottom-0 z-20">
								{group.episodes.length} EP offline
							</span>
						</a>
						<div class="flex flex-1 flex-col justify-between p-3">
							<div class="min-w-0">
								<a
									href={animeHref(episode)}
									class="line-clamp-2 text-xs font-semibold text-zinc-800 hover:text-violet-700 dark:text-zinc-100 dark:hover:text-violet-200"
								>
									{episode.animeTitle}
								</a>
								<p
									class="mt-1 truncate text-[10px] text-zinc-500 dark:text-zinc-400"
									title={episode.episodeTitle}
								>
									{episode.episodeTitle || `Episode ${episode.episodeNumber}`}
								</p>
								<p
									class="truncate text-[10px] text-zinc-400 dark:text-zinc-500"
									title={episode.streamLabel}
								>
									{episode.streamLabel} · {episode.fileName || episode.mimeType}
								</p>
							</div>
							<div class="mt-3 flex items-center justify-center gap-2">
								<button
									type="button"
									onclick={() => void playOfflineVideo(episode)}
									class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-emerald-500/10 text-emerald-700 transition hover:bg-emerald-500 hover:text-white dark:text-emerald-400"
									title="Play latest downloaded episode"
									aria-label="Play {episode.animeTitle} episode {episode.episodeNumber}"
								>
									<Play class="h-4 w-4" />
								</button>
								<button
									type="button"
									onclick={() => void handleRemoveOfflineGroup(group)}
									class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-red-50 text-red-600 transition hover:bg-red-500 hover:text-white dark:bg-red-500/10 dark:text-red-400"
									title="Delete all offline episodes"
									aria-label="Delete all offline {group.animeTitle} episodes"
								>
									<Trash2 class="h-4 w-4" />
								</button>
							</div>
						</div>
					</article>
				{/each}
			</div>
		</div>
	{/if}

	{#if selectedDownloadCategory === 'anime'}
		{#if offlineAnimeGroups.length === 0}
			<div
				class="flex flex-col items-center justify-center py-16 text-center text-zinc-500 dark:text-zinc-500"
			>
				<Clapperboard class="mb-3 h-12 w-12 opacity-40" />
				<p class="text-base font-medium text-zinc-700 dark:text-zinc-400">
					No offline anime videos yet.
				</p>
			</div>
		{/if}
	{:else if selectedDownloadCategory === 'comic' && categoryItems.length === 0 && offlineMangaCount > 0}
		<div class="col-span-full rounded-xl border border-zinc-200 p-6 text-center dark:border-zinc-800">
			<p class="text-sm font-medium text-zinc-800 dark:text-zinc-200">
				{offlineMangaCount} offline manga chapter(s) are ready to export.
			</p>
			<p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
				Use <strong>Export offline manga</strong> above to copy them to your computer.
			</p>
		</div>
	{:else if categoryItems.length === 0 && selectedDownloadCategory !== 'movie'}
		<div
			class="flex flex-col items-center justify-center py-16 text-center text-zinc-500 dark:text-zinc-500"
		>
			<BookOpen class="mb-3 h-12 w-12 opacity-40" />
			<p class="text-base font-medium text-zinc-700 dark:text-zinc-400">
				No offline {selectedDownloadCategory} downloads yet.
			</p>
		</div>
	{:else}
		<div class="grid grid-cols-3 gap-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
			{#each categoryItems as e (e.key)}
				<div
					class="group relative flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/10 dark:shadow-none dark:hover:border-zinc-700"
				>
					<a
						href={href(e)}
						class="relative aspect-[3/4] w-full overflow-hidden bg-zinc-100 dark:bg-zinc-800"
					>
						{#if coverSrc(e)}
							<img
								src={coverSrc(e)}
								data-original={e.cover}
								data-source={e.sourceId}
								alt={e.mangaTitle}
								class="h-full w-full object-cover transition duration-300 group-hover:scale-105"
								loading="lazy"
								onerror={onCoverError}
							/>
						{:else}
							<div class="flex h-full w-full items-center justify-center">
								<BookOpen class="h-8 w-8 text-zinc-300 dark:text-zinc-700" />
							</div>
						{/if}

						<span class="badge-stick badge-stick-tl badge-source absolute top-0 left-0 z-20">
							{e.sourceId}
						</span>

						{#if !prefs.hideBadges.chapter && latestChapterLabel(e)}
							<span
								class="badge-stick badge-stick-ch badge-chapter absolute top-[12px] left-0 z-20 flex max-w-[55%] items-center gap-0.5 sm:top-[17px] sm:max-w-[60%]"
							>
								{#if listChapterFlag(effectiveLang(e))}
									<span
										class="fi fi-{listChapterFlag(effectiveLang(e))} shrink-0 text-[8px] leading-none sm:text-[9px]"
										title={effectiveLang(e)}
									></span>
								{/if}
								<span>Ch. {latestChapterLabel(e)}</span>
							</span>
						{/if}

						<span
							class="badge-stick badge-stick-bl absolute bottom-0 left-0 z-20 {entryIsNovel(e)
								? 'badge-type-novel'
								: 'badge-type-manga'}"
						>
							{entryIsNovel(e) ? 'NOVEL' : 'MANGA'}
						</span>

						{#if e.chapters?.length}
							<span class="badge-stick badge-stick-br badge-offline absolute right-0 bottom-0 z-20">
								{e.chapters.length} ch offline
							</span>
						{/if}
					</a>
					<div class="flex flex-1 flex-col justify-between p-3">
						<a
							href={href(e)}
							class="line-clamp-2 text-xs font-semibold text-zinc-800 hover:text-violet-700 dark:text-zinc-100 dark:hover:text-violet-200"
						>
							{e.mangaTitle}
						</a>
						{#if e.localPath}
							<p
								class="mt-1 truncate text-[10px] text-zinc-400 dark:text-zinc-500"
								title={e.localPath}
							>
								{e.localPath}
							</p>
						{/if}
						<div class="mt-3 flex items-center justify-center gap-2">
							{#if offlineHrefs[e.key] || offlineReadHref(e)}
								<a
									href={offlineHrefs[e.key] || offlineReadHref(e) || '#'}
									class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-sky-500/10 text-sky-700 transition hover:bg-sky-500 hover:text-white dark:text-sky-400"
									title="Read offline"
									aria-label="Read offline"
								>
									<BookOpen class="h-4 w-4" />
								</a>
							{/if}
							<button
								type="button"
								onclick={() => openBatchWarn(e)}
								disabled={batch.active || busy}
								class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-emerald-500/10 text-emerald-700 transition hover:bg-emerald-500 hover:text-white disabled:opacity-50 dark:text-emerald-400"
								title="Download all remaining chapters"
								aria-label="Download all"
							>
								<Download class="h-4 w-4" />
							</button>
							<button
								type="button"
								onclick={() => handleSyncOne(e)}
								disabled={batch.active || busy}
								class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-sky-500/10 text-sky-700 transition hover:bg-sky-500 hover:text-white disabled:opacity-50 dark:text-sky-400"
								title="Check for new chapters and rebuild metadata (this title only)"
								aria-label="Check for new chapters and rebuild metadata"
							>
								<RefreshCw class="h-4 w-4 {syncingKey === e.key ? 'animate-spin' : ''}" />
							</button>
							<button
								type="button"
								onclick={() => handleRemove(e)}
								disabled={batch.active || busy || removingKeys.has(e.key)}
								class="flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-red-50 text-red-600 transition hover:bg-red-500 hover:text-white disabled:opacity-50 dark:bg-red-500/10 dark:text-red-400"
								title={
									removingKeys.has(e.key)
										? 'Removing offline data…'
										: 'Remove from downloads'
								}
								aria-label="Remove"
							>
								<Trash2 class="h-4 w-4" />
							</button>
						</div>
					</div>
				</div>
			{/each}
		</div>
	{/if}

	<!-- Modern batch warning modal -->
	{#if warnOpen && warnTarget}
		<div
			class="fixed inset-0 z-50 flex items-center justify-center p-4"
			role="dialog"
			aria-modal="true"
			aria-labelledby="batch-warn-title"
		>
			<button
				type="button"
				class="absolute inset-0 bg-black/50 backdrop-blur-sm"
				aria-label="Close"
				onclick={closeBatchWarn}
			></button>
			<div
				class="relative z-10 w-full max-w-md overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
			>
				<div class="border-b border-zinc-100 bg-gradient-to-r from-violet-500/10 to-emerald-500/10 px-5 py-4 dark:border-zinc-800">
					<div class="flex items-start gap-3">
						<div
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
						>
							<Download class="h-5 w-5" />
						</div>
						<div class="min-w-0">
							<h2 id="batch-warn-title" class="text-base font-bold text-zinc-900 dark:text-zinc-50">
								Batch download
							</h2>
							<p class="mt-0.5 line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400">
								{warnTarget.mangaTitle}
							</p>
						</div>
					</div>
				</div>
				<div class="space-y-3 px-5 py-4 text-sm text-zinc-600 dark:text-zinc-300">
					<p>
						This will download <strong class="text-zinc-900 dark:text-zinc-100">all chapters</strong>
						for this title. Chapters already offline will be skipped.
					</p>
					<ul class="space-y-2 rounded-xl border border-amber-200/80 bg-amber-50/80 p-3 text-xs text-amber-900 dark:border-amber-700/40 dark:bg-amber-950/40 dark:text-amber-100">
						<li class="flex gap-2">
							<span class="mt-0.5 shrink-0">⚠</span>
							<span>Large titles can take a long time and use a lot of disk space.</span>
						</li>
						<li class="flex gap-2">
							<span class="mt-0.5 shrink-0">⚠</span>
							<span>Keep this tab open until the progress bar finishes.</span>
						</li>
						<li class="flex gap-2">
							<span class="mt-0.5 shrink-0">⚠</span>
							<span>Chrome / Edge recommended for saving folders on disk.</span>
						</li>
					</ul>
				</div>
				<div class="flex gap-2 border-t border-zinc-100 px-5 py-4 dark:border-zinc-800">
					<button
						type="button"
						onclick={closeBatchWarn}
						class="flex-1 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
					>
						Cancel
					</button>
					<button
						type="button"
						onclick={() => confirmBatchDownload()}
						class="flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-500"
					>
						<Download class="h-4 w-4" />
						Start download
					</button>
				</div>
			</div>
		</div>
	{/if}

</div>
