<script lang="ts">
	import type { PageData } from './$types';
	import Hls from 'hls.js';
	import { onMount, tick } from 'svelte';
	import { SvelteMap, SvelteURLSearchParams } from 'svelte/reactivity';
	import {
		ArrowDownWideNarrow,
		Bookmark,
		Bell,
		BellOff,
		BadgeCheck,
		BookOpen,
		Building2,
		CalendarDays,
		CalendarRange,
		Check,
		ChevronDown,
		ChevronLeft,
		ChevronRight,
		Clapperboard,
		Clock3,
		ExternalLink,
		Factory,
		Languages,
		LayoutGrid,
		ListVideo,
		List,
		Loader2,
		Rows3,
		Share2,
		Star,
		Download,
		FolderOpen,
		HardDrive,
		Trash2,
		X,
		WifiOff
	} from 'lucide-svelte';
	import {
		toggleBookmark,
		isBookmarked,
		normalizeMangaId
	} from '$lib/stores/bookmark.svelte';
	import { toggleNotification, isNotified } from '$lib/stores/notification.svelte';
	import { saveReading } from '$lib/stores/history';
	import {
		getReadSets,
		markChapterRead
	} from '$lib/utils/readChapters';
	import {
		getLibraryDir,
		getLibraryFolderStatus,
		getLibraryRoot,
		pickLibraryRoot,
		requestStoredLibraryRoot,
		sanitizePathSegment,
		saveAnimeMetaToDisk,
		saveCoverToDisk
	} from '$lib/utils/localFs';
	import { fetchCoverBlob } from '$lib/utils/cacheCover';
	import { downloadEpisodeToDisk, isLikelyVideoFile } from '$lib/utils/offlineEpisode';
	import coverNotFound from '$lib/assets/cover not found.jpg';
	import type { AnimeEpisode, AnimeStreamSource } from '$lib/server/sources/types-anime';
	import {
		deleteOfflineAnimeEpisode,
		getOfflineAnimeEpisode,
		listOfflineAnimeEpisodes,
		saveOfflineAnimeEpisode,
		type OfflineAnimeEpisode
	} from '$lib/utils/offlineChapter';

	const { data }: { data: PageData } = $props();
	const EPISODE_LOAD_STEP = 30;
	const VIEW_KEY = 'mikoroku-anime-episode-view';

	let selectedEpisode = $state<AnimeEpisode | null>(null);
	let streams = $state<AnimeStreamSource[]>([]);
	let activeStream = $state<AnimeStreamSource | null>(null);
	let streamDropdownOpen = $state(false);
	let streamDropdownElement = $state<HTMLDivElement>();
	let streamDropdownTrigger = $state<HTMLButtonElement>();
	let downloadDropdownOpen = $state(false);
	let downloadDropdownElement = $state<HTMLDivElement>();
	let downloadDropdownTrigger = $state<HTMLButtonElement>();
	let activeDownload = $state<AnimeStreamSource | null>(null);
	let streamsLoading = $state(false);
	let streamsError = $state('');
	let offlinePlaybackWarning = $state('');
	let videoPlaybackError = $state('');
	let videoEl = $state<HTMLVideoElement | null>(null);
	let hlsInstance: Hls | null = null;
	let streamRequest = 0;
	const failedStreamUrls = new Set<string>();

	const playableStreams = $derived(streams.filter((s) => s.type !== 'download'));
	const downloadStreams = $derived(streams.filter((s) => s.type === 'download'));
	let bookmarked = $state(false);
	let notified = $state(false);
	let readEpisodeIds = $state<Set<string>>(new Set());
	let shareCopied = $state(false);
	let shareError = $state('');
	let sortNewest = $state(true);
	let visibleEpisodeCount = $state(EPISODE_LOAD_STEP);
	let viewMode = $state<'grid-text' | 'grid-thumb' | 'list'>('grid-text');
	let showAllGenres = $state(false);
	let showMobileSynopsis = $state(false);
	let activeEpisodeTab = $state<'episodes' | 'offline'>('episodes');
	let offlineEpisodes = $state<OfflineAnimeEpisode[]>([]);
	let downloadingEpisodes = $state<Set<string>>(new Set());
	let downloadProgress = new SvelteMap<string, number>();
	let episodeDownloadError = $state('');
	let downloadSelectionEpisode = $state<AnimeEpisode | null>(null);
	let downloadSelectionStreams = $state<AnimeStreamSource[]>([]);
	let downloadSelectionLoading = $state(false);
	let downloadSelectionError = $state('');
	let downloadSelectionRequest = 0;
	let permissionPromptEpisode = $state<AnimeEpisode | null>(null);
	let permissionPromptStream = $state<AnimeStreamSource | null>(null);
	let permissionPromptStatus = $state<'unlinked' | 'permission-needed'>('unlinked');
	let permissionPromptBusy = $state(false);
	let permissionPromptMessage = $state('');
	let offlineObjectUrl = '';
	let scrollBeforePlayer: number | null = null;

	const sortedEpisodes = $derived(
		[...data.anime.episodes].sort((left, right) =>
			sortNewest ? right.number - left.number : left.number - right.number
		)
	);
	const episodesForTab = $derived(
		activeEpisodeTab === 'offline'
			? [...offlineEpisodes]
					.sort((left, right) =>
						sortNewest
							? right.episodeNumber - left.episodeNumber
							: left.episodeNumber - right.episodeNumber
					)
					.map((episode) => ({
						id: episode.episodeId,
						title: episode.episodeTitle,
						number: episode.episodeNumber,
						lang: undefined,
						date: episode.date,
						thumbnail: undefined
					}))
			: sortedEpisodes
	);
	const visibleEpisodes = $derived(episodesForTab.slice(0, visibleEpisodeCount));
	const remainingEpisodes = $derived(Math.max(0, episodesForTab.length - visibleEpisodeCount));
	const visibleGenres = $derived(showAllGenres ? data.anime.genres : data.anime.genres.slice(0, 8));
	const firstEpisode = $derived(
		[...data.anime.episodes].sort((left, right) => left.number - right.number)[0] || null
	);
	const latestEpisode = $derived(
		[...data.anime.episodes].sort((left, right) => right.number - left.number)[0] || null
	);
	const orderedEpisodes = $derived(
		[...data.anime.episodes].sort((left, right) => left.number - right.number)
	);
	const selectedEpisodeIndex = $derived(
		selectedEpisode
			? orderedEpisodes.findIndex((episode) => episode.id === selectedEpisode?.id)
			: -1
	);
	const previousEpisode = $derived(
		selectedEpisodeIndex > 0 ? orderedEpisodes[selectedEpisodeIndex - 1] : null
	);
	const nextEpisode = $derived(
		selectedEpisodeIndex >= 0 && selectedEpisodeIndex < orderedEpisodes.length - 1
			? orderedEpisodes[selectedEpisodeIndex + 1]
			: null
	);
	const selectedEpisodeHeading = $derived.by(() => {
		if (!selectedEpisode) return null;

		const episodeTitle = selectedEpisode.title?.trim() || '';
		const hasGenericEpisodeTitle =
			/^(?:(?:ep(?:isode)?\.?\s*#?\s*)?\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*[-:]?\s*ep(?:isode)?\.?\s*#?\s*\d+(?:\.\d+)?)$/i.test(
				episodeTitle
			);
		if (data.source.toLowerCase() === 'samehadaku' || hasGenericEpisodeTitle || !episodeTitle) {
			return `${data.anime.title} - Episode ${selectedEpisode.number}`;
		}
		return episodeTitle;
	});

	function setViewMode(mode: typeof viewMode) {
		viewMode = mode;
		try {
			localStorage.setItem(VIEW_KEY, mode);
		} catch (error) {
			console.warn('[anime view mode] unable to save preference', error);
		}
	}

	onMount(() => {
		try {
			const savedView = localStorage.getItem(VIEW_KEY);
			if (savedView === 'grid-text' || savedView === 'grid-thumb' || savedView === 'list') {
				viewMode = savedView;
			}
		} catch (error) {
			console.warn('[anime view mode] unable to load preference', error);
		}

		bookmarked = isBookmarked(data.anime.id, data.source);
		notified = isNotified(data.anime.id, data.source);
		refreshReadEpisodes();
		void refreshOfflineEpisodes();
		const episodeToResume = new URLSearchParams(window.location.search).get('episode');
		if (episodeToResume) {
			const episode = data.anime.episodes.find((item) => item.id === episodeToResume);
			if (episode) void selectEpisode(episode);
		}

		const updateActions = () => {
			bookmarked = isBookmarked(data.anime.id, data.source);
			notified = isNotified(data.anime.id, data.source);
		};
		window.addEventListener('bookmarks-changed', updateActions);
		window.addEventListener('notifications-changed', updateActions);
		const updateOfflineEpisodes = () => void refreshOfflineEpisodes();
		const updateReadEpisodes = () => refreshReadEpisodes();
		window.addEventListener('offline-anime-episodes-changed', updateOfflineEpisodes);
		window.addEventListener('read-chapters-changed', updateReadEpisodes);
		return () => {
			window.removeEventListener('bookmarks-changed', updateActions);
			window.removeEventListener('notifications-changed', updateActions);
			window.removeEventListener('offline-anime-episodes-changed', updateOfflineEpisodes);
			window.removeEventListener('read-chapters-changed', updateReadEpisodes);
			if (offlineObjectUrl) URL.revokeObjectURL(offlineObjectUrl);
			destroyHls();
		};
	});

	function refreshReadEpisodes() {
		const sets = getReadSets(data.source, data.anime.id);
		readEpisodeIds = sets.ids;
	}

	function isEpisodeRead(episode: AnimeEpisode): boolean {
		return readEpisodeIds.has(String(episode.id));
	}

	function loadMoreEpisodes() {
		visibleEpisodeCount = Math.min(
			episodesForTab.length,
			visibleEpisodeCount + EPISODE_LOAD_STEP
		);
	}

	function formatEpisodeDate(date: string): string {
		const isoDate = date.match(/^\d{4}-\d{2}-\d{2}/);
		return isoDate?.[0] ?? date;
	}

	function showAllEpisodes() {
		visibleEpisodeCount = episodesForTab.length;
	}

	async function refreshOfflineEpisodes() {
			try {
				offlineEpisodes = await listOfflineAnimeEpisodes(data.source, data.anime.id);
			} catch (error) {
				console.error('[offline anime episodes]', data.source, error);
				episodeDownloadError = 'Unable to access offline episode storage.';
			}
	}

	function episodeIsOffline(episode: AnimeEpisode): boolean {
		const normalizedId = normalizeMangaId(episode.id);
		return offlineEpisodes.some(
			(savedEpisode) => normalizeMangaId(savedEpisode.episodeId) === normalizedId
		);
	}

	function markEpisodeDownloading(episodeId: string, downloading: boolean) {
		const next = new Set(downloadingEpisodes);
		if (downloading) next.add(episodeId);
		else next.delete(episodeId);
		downloadingEpisodes = next;
	}

	function toStreamProxy(url: string, referer?: string): string {
		if (/^(blob:|data:)/i.test(url) || /^\/api\/stream-proxy(?:\?|$)/i.test(url)) return url;
		const params = new URLSearchParams({ url });
		if (referer) params.set('referer', referer);
		return `/api/stream-proxy?${params.toString()}`;
	}

	function destroyHls() {
		if (!hlsInstance) return;
		hlsInstance.destroy();
		hlsInstance = null;
	}

	function clearVideoSource() {
		destroyHls();
		if (!videoEl) return;
		videoEl.removeAttribute('src');
		videoEl.load();
	}

	async function waitForVideoEl(timeoutMs = 2000): Promise<HTMLVideoElement | null> {
		const start = Date.now();
		while (!videoEl && Date.now() - start < timeoutMs) {
			await tick();
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		}
		return videoEl;
	}

	function isHlsStream(stream: AnimeStreamSource | null): boolean {
		return !!stream && (stream.type === 'hls' || /\.m3u8(?:[?#]|$)/i.test(stream.url));
	}

	async function attachActiveStream() {
		destroyHls();
		videoPlaybackError = '';
		const stream = activeStream;
		if (!stream || stream.type === 'embed') return;
		const el = videoEl ?? (await waitForVideoEl());
		if (!el || activeStream !== stream) return;

		const playUrl =
			stream.type === 'hls' || stream.type === 'mp4'
				? toStreamProxy(
						stream.url,
						stream.headers?.Referer || stream.headers?.referer || undefined
					)
				: stream.url;

		el.removeAttribute('src');
		el.load();
		if (isHlsStream(stream)) {
			if (Hls.isSupported()) {
				const instance = new Hls({
					enableWorker: true,
					maxBufferLength: 30
				});
				hlsInstance = instance;
				instance.on(Hls.Events.ERROR, (_event, error) => {
					if (!error.fatal || hlsInstance !== instance) return;
					console.error('[hls]', error);
					destroyHls();
					void handleVideoError();
				});
				instance.loadSource(playUrl);
				instance.attachMedia(el);
				return;
			}
			if (el.canPlayType('application/vnd.apple.mpegurl')) {
				el.src = playUrl;
				return;
			}
			videoPlaybackError = 'This stream could not be played. Try another server.';
			return;
		}

		el.src = playUrl;
	}

	function getOfflineVideoFormat(stream: AnimeStreamSource) {
		if (stream.type === 'hls' || /\.m3u8(?:[?#]|$)/i.test(stream.url)) {
			return { extension: 'ts', mimeType: 'video/mp2t' };
		}

		let candidate = stream.url;
		for (let depth = 0; depth < 4; depth++) {
			try {
				const parsed = new URL(candidate, 'https://rokuyomu.invalid');
				const nestedUrl =
					parsed.searchParams.get('url') ||
					parsed.searchParams.get('file') ||
					parsed.searchParams.get('src');
				if (nestedUrl) {
					candidate = nestedUrl;
					continue;
				}

				const fileName = parsed.searchParams.get('filename') || parsed.pathname;
				const extension = fileName.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
				if (extension === 'webm') return { extension, mimeType: 'video/webm' };
				if (extension === 'mkv') return { extension, mimeType: 'video/x-matroska' };
				if (extension === 'ts') return { extension, mimeType: 'video/mp2t' };
				break;
			} catch {
				break;
			}
		}

		const contentType =
			stream.headers?.['Content-Type'] || stream.headers?.['content-type'] || '';
		if (contentType.toLowerCase().includes('webm')) {
			return { extension: 'webm', mimeType: 'video/webm' };
		}
		if (contentType.toLowerCase().includes('matroska')) {
			return { extension: 'mkv', mimeType: 'video/x-matroska' };
		}

		return { extension: 'mp4', mimeType: 'video/mp4' };
	}

	async function loadEpisodeStreams(episode: AnimeEpisode): Promise<AnimeStreamSource[]> {
		const params = new SvelteURLSearchParams({ source: data.source, id: episode.id });
		const response = await fetch(
			data.movieMode ? `/api/movie/streams?${params}` : `/api/anime/episode-streams?${params}`
		);
		const result = (await response.json()) as {
			streams?: AnimeStreamSource[];
			error?: string;
		};
		if (!response.ok) {
			throw new Error(result.error || `Unable to load episode streams (${response.status}).`);
		}
		return Array.isArray(result.streams) ? result.streams : [];
	}

	function closeDownloadSelection() {
		downloadSelectionRequest++;
		downloadSelectionEpisode = null;
		downloadSelectionStreams = [];
		downloadSelectionLoading = false;
		downloadSelectionError = '';
	}

	function episodeLanguageFlag(lang?: string): string {
		const flags: Record<string, string> = {
			en: 'gb',
			es: 'es',
			ja: 'jp'
		};
		return flags[String(lang || '').trim().toLowerCase()] || '';
	}

	async function openDownloadSelection(episode: AnimeEpisode, event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		if (
			downloadSelectionLoading ||
			downloadingEpisodes.has(episode.id) ||
			episodeIsOffline(episode)
		) {
			return;
		}

		episodeDownloadError = '';
		downloadSelectionEpisode = episode;
		downloadSelectionStreams = [];
		downloadSelectionError = '';
		downloadSelectionLoading = true;
		const request = ++downloadSelectionRequest;
		try {
			const params = new URLSearchParams({
				source: data.source,
				id: episode.id,
				resolveEmbeds: '1'
			});
			const response = await fetch(
				data.movieMode ? `/api/movie/streams?${params}` : `/api/anime/episode-streams?${params}`
			);
			const result = (await response.json()) as {
				streams?: AnimeStreamSource[];
				error?: string;
			};
			if (!response.ok) {
				throw new Error(result.error || 'Could not load episode streams.');
			}
			const options = (result.streams || []).filter(
				(stream) => stream.type === 'mp4' || stream.type === 'hls'
			);
			if (!options.length) {
				throw new Error('No direct MP4 or HLS stream could be found in the available embeds.');
			}
			if (request !== downloadSelectionRequest) return;
			downloadSelectionStreams = options;
		} catch (error) {
			if (request !== downloadSelectionRequest) return;
			console.error('[anime download options]', data.source, episode.id, error);
			downloadSelectionError =
				error instanceof Error ? error.message : 'Unable to load video quality options.';
		} finally {
			if (request === downloadSelectionRequest) downloadSelectionLoading = false;
		}
	}

	function selectDownloadStream(stream: AnimeStreamSource) {
		const episode = downloadSelectionEpisode;
		closeDownloadSelection();
		if (episode) void downloadEpisode(episode, stream);
	}

	function dismissVideoFolderPermission() {
		if (permissionPromptBusy) return;
		permissionPromptEpisode = null;
		permissionPromptStream = null;
		permissionPromptMessage = '';
	}

	async function downloadEpisode(episode: AnimeEpisode, stream: AnimeStreamSource) {
		if (downloadingEpisodes.has(episode.id) || episodeIsOffline(episode)) return;

		episodeDownloadError = '';
		try {
			const rootHandle = await getLibraryRoot();
			if (!rootHandle) {
				const folderStatus = await getLibraryFolderStatus();
				if (folderStatus === 'unsupported') {
					throw new Error('This browser does not support saving videos to a folder.');
				}
				permissionPromptStatus =
					folderStatus === 'permission-needed' ? 'permission-needed' : 'unlinked';
				permissionPromptMessage = '';
				permissionPromptEpisode = episode;
				permissionPromptStream = stream;
				return;
			}
			await saveEpisodeToDisk(episode, rootHandle, stream);
		} catch (error) {
			console.error('[download anime episode]', data.source, episode.id, error);
			episodeDownloadError =
				error instanceof Error
					? error.message
					: 'Unable to save this episode offline. The stream may block downloads.';
		}
	}

	async function grantVideoDownloadFolder() {
		if (permissionPromptBusy) return;
		permissionPromptBusy = true;
		permissionPromptMessage = '';
		try {
			const rootHandle =
				permissionPromptStatus === 'permission-needed'
					? await requestStoredLibraryRoot()
					: await pickLibraryRoot();
			if (!rootHandle) {
				permissionPromptMessage =
					permissionPromptStatus === 'permission-needed'
						? 'Permission was not granted. Tap Grant access to try again.'
						: 'Folder not selected. Choose a folder to continue.';
				return;
			}

			const episode = permissionPromptEpisode;
			const stream = permissionPromptStream;
			permissionPromptEpisode = null;
			permissionPromptStream = null;
			if (!episode || !stream) throw new Error('Choose a video quality before downloading.');
			await saveEpisodeToDisk(episode, rootHandle, stream);
		} catch (error) {
			console.error('[anime download folder permission]', error);
			permissionPromptMessage = 'Could not open folder permission. Try again.';
		} finally {
			permissionPromptBusy = false;
		}
	}

	async function saveEpisodeToDisk(
		episode: AnimeEpisode,
		rootHandle: FileSystemDirectoryHandle,
		stream: AnimeStreamSource
	) {
		markEpisodeDownloading(episode.id, true);
		try {
			const sourceReferers: Record<string, string> = {
				anisail: 'https://anisail.com/',
				samehadaku: 'https://v2.samehadaku.how/'
			};
			const referer =
				stream.headers?.Referer || stream.headers?.referer || sourceReferers[data.source];
			const libraryDir = await getLibraryDir(rootHandle);
			if (!libraryDir) {
				throw new Error('Unable to access the library download folder.');
			}
			const animeRootDir = await libraryDir.getDirectoryHandle('Anime', { create: true });
			const animeDir = await animeRootDir.getDirectoryHandle(
				sanitizePathSegment(data.anime.title),
				{ create: true }
			);
			const format = getOfflineVideoFormat(stream);
			const fileName = `Episode ${episode.number}.${format.extension}`;
			const mimeType = format.mimeType;
			const fileHandle = await downloadEpisodeToDisk({
				streamUrl: toStreamProxy(stream.url, referer),
				targetDirHandle: animeDir,
				fileName,
				concurrency: data.source === 'hentaihaven' ? 2 : 4,
				onProgress: ({ percent }) => {
					downloadProgress.set(episode.id, percent);
				}
			});

			const savedAt = Date.now();
			if (data.anime.cover) {
				const coverBlob = await fetchCoverBlob(data.anime.cover, data.source);
				if (coverBlob) {
					await saveCoverToDisk({
						root: rootHandle,
						kind: 'Anime',
						title: data.anime.title,
						coverBlob
					});
				}
			}
			await saveAnimeMetaToDisk({
				directory: animeDir,
				anime: {
					sourceId: data.source,
					animeId: data.anime.id,
					animeTitle: data.anime.title,
					coverUrl: data.anime.cover || '',
					synopsis: data.anime.description || '',
					genres: data.anime.genres || [],
					status: data.anime.status,
					type: data.anime.type,
					year: data.anime.year,
					latestEpisode: data.anime.latestEpisode,
					updatedAt: data.anime.updatedAt
				},
				episodes: [
					...offlineEpisodes
						.filter((savedEpisode) => savedEpisode.episodeId !== episode.id)
						.map((savedEpisode) => ({
							episodeId: savedEpisode.episodeId,
							episodeTitle: savedEpisode.episodeTitle,
							episodeNumber: savedEpisode.episodeNumber,
							date: savedEpisode.date,
							streamLabel: savedEpisode.streamLabel,
							mimeType: savedEpisode.mimeType,
							fileName: savedEpisode.fileName || '',
							savedAt: savedEpisode.savedAt
						})),
					{
						episodeId: episode.id,
						episodeTitle: episode.title || `Episode ${episode.number}`,
						episodeNumber: episode.number,
						date: episode.date,
						streamLabel: stream.label,
						mimeType,
						fileName,
						savedAt
					}
				]
			});
			await saveOfflineAnimeEpisode({
				sourceId: data.source,
				animeId: data.anime.id,
				episodeId: episode.id,
				animeTitle: data.anime.title,
				contentType: 'movie',
				cover: data.anime.cover || '',
				episodeTitle: episode.title || `Episode ${episode.number}`,
				episodeNumber: episode.number,
				date: episode.date,
				streamLabel: stream.label,
				mimeType,
				fileHandle,
				targetDirHandle: animeDir,
				fileName
			});
			await refreshOfflineEpisodes();
		} catch (error) {
			console.error('[download anime episode]', data.source, episode.id, error);
			episodeDownloadError =
				error instanceof Error
					? error.message
					: 'Unable to save this episode offline. The stream may block downloads.';
		} finally {
			markEpisodeDownloading(episode.id, false);
			downloadProgress.delete(episode.id);
		}
	}

	async function removeOfflineEpisode(episode: AnimeEpisode, event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		try {
			await deleteOfflineAnimeEpisode(data.source, episode.id);
			await refreshOfflineEpisodes();
		} catch (error) {
			console.error('[remove offline anime episode]', data.source, episode.id, error);
			episodeDownloadError = 'Unable to remove the offline episode.';
		}
	}

	function proxyImage(url: string, width?: number, height?: number): string {
		if (!url) return '';
		let imageUrl = String(url).trim();
		if (imageUrl.startsWith('//')) imageUrl = `https:${imageUrl}`;
		if (/wsrv\.nl|images\.weserv\.nl/i.test(imageUrl)) return imageUrl;

		const params = new URLSearchParams({ url: imageUrl, source: data.source });
		if (data.source !== 'samehadaku') {
			if (width) params.set('w', String(width));
			if (height) params.set('h', String(height));
		}
		return `/api/proxy?${params}`;
	}

	function onCoverError(event: Event) {
		const image = event.currentTarget as HTMLImageElement;
		const original = image.dataset.original;
		const source = image.dataset.source || data.source;
		if (!original || image.dataset.fallback === '1') {
			image.src = coverNotFound;
			image.onerror = null;
			return;
		}
		image.dataset.fallback = '1';
		const params = new URLSearchParams({ url: original, source });
		image.src = `/api/proxy?${params}`;
	}

	function episodeThumbnail(episode: AnimeEpisode): string {
		const image = episode.thumbnail?.trim() || data.anime.cover;
		return image ? proxyImage(image) : coverNotFound;
	}

	function onEpisodeThumbnailError(event: Event) {
		const image = event.currentTarget as HTMLImageElement;
		if (image.dataset.original && image.dataset.fallback !== '1' && data.anime.cover) {
			image.dataset.fallback = '1';
			image.src = proxyImage(data.anime.cover);
			return;
		}
		image.src = coverNotFound;
		image.onerror = null;
	}

	async function selectEpisode(episode: AnimeEpisode) {
		if (!selectedEpisode) scrollBeforePlayer = window.scrollY;
		failedStreamUrls.clear();
		clearVideoSource();
		if (!isEpisodeRead(episode)) {
			markChapterRead(data.source, data.anime.id, episode.id);
			refreshReadEpisodes();
		}
		selectedEpisode = episode;
		void saveReading({
			mangaId: data.anime.id,
			mangaSlug: data.anime.id,
			mangaTitle: data.anime.title,
			cover: data.anime.cover || '',
			chapterId: episode.id,
			chapterTitle: episode.title || `Episode ${episode.number}`,
			chapterNumber: episode.number,
			sourceId: data.source,
			contentType: 'anime'
		}).catch((error) => {
			console.error('[anime history]', data.source, episode.id, error);
		});
		streams = [];
		activeStream = null;
		activeDownload = null;
		streamDropdownOpen = false;
		downloadDropdownOpen = false;
		streamsError = '';
		offlinePlaybackWarning = '';
		videoPlaybackError = '';
		streamsLoading = true;
		const request = ++streamRequest;
		if (offlineObjectUrl) {
			URL.revokeObjectURL(offlineObjectUrl);
			offlineObjectUrl = '';
		}

		await tick();
		document.getElementById('anime-player')?.scrollIntoView({
			behavior: 'smooth',
			block: window.matchMedia('(max-width: 767px)').matches ? 'start' : 'center'
		});

		try {
			let offlineEpisode: OfflineAnimeEpisode | null = null;
			try {
				offlineEpisode = await getOfflineAnimeEpisode(data.source, episode.id);
			} catch (error) {
				console.warn('[offline anime episode]', data.source, episode.id, error);
				offlinePlaybackWarning = 'Could not check the saved copy. Trying online sources.';
			}
			if (offlineEpisode) {
				let file: Blob | undefined;
				try {
					file = offlineEpisode.fileHandle
						? await offlineEpisode.fileHandle.getFile()
						: offlineEpisode.video;
				} catch (error) {
					console.warn('[offline anime episode file]', data.source, episode.id, error);
				}
				let validVideo = false;
				if (file) {
					try {
						validVideo = await isLikelyVideoFile(
							file,
							offlineEpisode.fileName || '',
							offlineEpisode.mimeType
						);
					} catch (error) {
						console.warn('[validate offline anime episode]', data.source, episode.id, error);
					}
				}
				if (validVideo && file) {
					if (request !== streamRequest) return;
					const videoBlob = offlineEpisode.mimeType
						? file.slice(0, file.size, offlineEpisode.mimeType)
						: file;
					offlineObjectUrl = URL.createObjectURL(videoBlob);
					const offlineStream: AnimeStreamSource = {
						label: 'Offline',
						url: offlineObjectUrl,
						type: 'mp4'
					};
					streams = [offlineStream];
					activeStream = offlineStream;
					if (request !== streamRequest) return;
					streamsLoading = false;
					await tick();
					if (request !== streamRequest) return;
					await attachActiveStream();
					return;
				}
				offlinePlaybackWarning =
					'The saved offline copy is invalid or unavailable. It was kept; remove it from Offline to download again. Trying online sources.';
			}

			const availableStreams = await loadEpisodeStreams(episode);
			if (request !== streamRequest) return;
			streams = availableStreams;
			const playable = streams.filter((s) => s.type !== 'download');
			const downloads = streams.filter((s) => s.type === 'download');
			activeStream = playable[0] || null;
			activeDownload = downloads[0] || null;
			if (request !== streamRequest) return;
			streamsLoading = false;
			await tick();
			if (request !== streamRequest) return;
			await attachActiveStream();
			if (request !== streamRequest) return;
			if (!playable.length && !downloads.length) {
				streamsError = 'No streams were found for this episode.';
			}
		} catch (error) {
			if (request !== streamRequest) return;
			console.error(`[Anime Episode] ${data.source}${episode.id} failed:`, error);
			streamsError = error instanceof Error ? error.message : 'Unable to load episode streams.';
		} finally {
			if (request === streamRequest) streamsLoading = false;
		}
	}

	async function handleVideoError() {
		if (!activeStream) return;
		if (!offlineObjectUrl || activeStream.url !== offlineObjectUrl) {
			failedStreamUrls.add(activeStream.url);
			const fallback = streams.find(
				(stream) =>
					stream.type !== 'download' && !failedStreamUrls.has(stream.url)
			);
			if (fallback) {
				activeStream = fallback;
				videoPlaybackError = '';
				await tick();
				if (activeStream === fallback) await attachActiveStream();
				return;
			}
			videoPlaybackError = 'This stream could not be played. Try another server.';
			return;
		}

		const episode = selectedEpisode;
		if (!episode) return;
		const failedOfflineUrl = offlineObjectUrl;
		const request = ++streamRequest;
		streamsLoading = true;
		streamsError = '';
		videoPlaybackError = '';
		offlinePlaybackWarning =
			'The saved offline copy could not be played. It was kept; remove it from Offline to download again. Trying online sources.';

		try {
			const availableStreams = await loadEpisodeStreams(episode);
			if (request !== streamRequest) return;
			if (offlineObjectUrl === failedOfflineUrl) {
				URL.revokeObjectURL(offlineObjectUrl);
				offlineObjectUrl = '';
			}
			streams = availableStreams;
			const playable = streams.filter((stream) => stream.type !== 'download');
			const downloads = streams.filter((stream) => stream.type === 'download');
			activeStream = playable[0] || null;
			activeDownload = downloads[0] || null;
			if (request !== streamRequest) return;
			streamsLoading = false;
			await tick();
			if (request !== streamRequest) return;
			await attachActiveStream();
			if (request !== streamRequest) return;
			if (!playable.length && !downloads.length) {
				streamsError = 'No streams were found for this episode.';
			}
		} catch (error) {
			if (request !== streamRequest) return;
			console.error(`[Anime Episode] ${data.source}${episode.id} fallback failed:`, error);
			streamsError = error instanceof Error ? error.message : 'Unable to load episode streams.';
		} finally {
			if (request === streamRequest) streamsLoading = false;
		}
	}

	async function closePlayer() {
		failedStreamUrls.clear();
		clearVideoSource();
		selectedEpisode = null;
		activeStream = null;
		activeDownload = null;
		streams = [];
		streamsLoading = false;
		streamsError = '';
		offlinePlaybackWarning = '';
		videoPlaybackError = '';
		streamDropdownOpen = false;
		downloadDropdownOpen = false;
		streamRequest++;
		if (offlineObjectUrl) {
			URL.revokeObjectURL(offlineObjectUrl);
			offlineObjectUrl = '';
		}

		await tick();
		window.scrollTo({ top: scrollBeforePlayer ?? 0, behavior: 'smooth' });
		scrollBeforePlayer = null;
	}

	function chooseStream(stream: AnimeStreamSource) {
		if (stream.type === 'download') return;
		failedStreamUrls.clear();
		destroyHls();
		activeStream = stream;
		videoPlaybackError = '';
		streamDropdownOpen = false;
		streamDropdownTrigger?.focus();
		void attachActiveStream();
	}

	function chooseDownload(stream: AnimeStreamSource) {
		activeDownload = stream;
		downloadDropdownOpen = false;
		downloadDropdownTrigger?.focus();
		if (stream.url) {
			window.open(stream.url, '_blank', 'noopener,noreferrer');
		}
	}

	function closeStreamDropdownOutside(event: MouseEvent) {
		const target = event.target;
		if (
			streamDropdownOpen &&
			target instanceof Node &&
			!streamDropdownElement?.contains(target)
		) {
			streamDropdownOpen = false;
		}
		if (
			downloadDropdownOpen &&
			target instanceof Node &&
			!downloadDropdownElement?.contains(target)
		) {
			downloadDropdownOpen = false;
		}
	}

	function closeStreamDropdownOnEscape(event: KeyboardEvent) {
		if (streamDropdownOpen && event.key === 'Escape') {
			streamDropdownOpen = false;
			streamDropdownTrigger?.focus();
		}
		if (downloadDropdownOpen && event.key === 'Escape') {
			downloadDropdownOpen = false;
			downloadDropdownTrigger?.focus();
		}
	}

	async function toggleLibrary() {
		bookmarked = await toggleBookmark({
			mangaId: data.anime.id,
			mangaSlug: data.anime.id,
			mangaTitle: data.anime.title,
			cover: data.anime.cover || '',
			sourceId: data.source
		});
	}

	async function toggleFollow() {
		const latest = latestEpisode;
		notified = await toggleNotification({
			mangaId: data.anime.id,
			mangaSlug: data.anime.id,
			mangaTitle: data.anime.title,
			cover: data.anime.cover || '',
			sourceId: data.source,
			lastChapterId: latest?.id || '',
			lastChapterTitle: latest?.title || '',
			lastChapterNumber: latest?.number || 0
		});
	}

	async function shareSeries() {
		shareCopied = false;
		shareError = '';
		try {
			if (navigator.share) {
				await navigator.share({ title: data.anime.title, url: window.location.href });
			} else {
				await navigator.clipboard.writeText(window.location.href);
				shareCopied = true;
				window.setTimeout(() => (shareCopied = false), 1800);
			}
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			console.error('[share anime]', error);
			shareError = 'Unable to share right now.';
		}
	}

	function startEpisode(episode: AnimeEpisode | null) {
		if (episode) void selectEpisode(episode);
		else document.getElementById('anime-episodes')?.scrollIntoView({ behavior: 'smooth' });
	}
</script>

<svelte:window
	onclick={closeStreamDropdownOutside}
	onkeydown={closeStreamDropdownOnEscape}
/>

<svelte:head>
	<title>{data.anime.title} - RokuYomu</title>
	<meta
		name="description"
		content={(data.anime.description || `Episodes of ${data.anime.title}`)
			.replace(/\s+/g, ' ')
			.slice(0, 160)}
	/>
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="RokuYomu" />
	<meta property="og:title" content={data.anime.title} />
	<meta property="og:description" content={data.anime.description || data.anime.title} />
	{#if data.anime.cover}
		<meta property="og:image" content={data.anime.cover} />
	{/if}
	<link rel="canonical" href={data.canonicalUrl} />
</svelte:head>

<div class="detail-container relative min-h-screen w-full overflow-x-clip">
	{#if data.anime.cover}
		<div
			class="detail-bg pointer-events-none absolute inset-0 scale-[1.15] bg-cover bg-center"
			style="background-image: url('{proxyImage(data.anime.cover)}');"
		></div>
		<div class="detail-overlay absolute inset-0"></div>
		<div
			class="detail-bg-bottom-gradient pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-[45%]"
		></div>
	{/if}

	<div class="relative z-10 p-[18px_14px_14px] md:p-[28px_24px_20px] lg:p-[32px_28px_24px]">
		<div class="anime-hero-grid" class:anime-player-active={selectedEpisode !== null}>
			<aside class="anime-left-column">
				<div
					class="anime-cover-column aspect-[2/3] overflow-hidden rounded-xl bg-zinc-900 shadow-2xl ring-1 ring-white/15"
				>
					<img
						src={data.anime.cover ? proxyImage(data.anime.cover, 300, 450) : coverNotFound}
						data-original={data.anime.cover}
						data-source={data.source}
						alt="{data.anime.title} cover"
						class="h-full w-full object-cover"
						onerror={onCoverError}
					/>
				</div>

				<div class="anime-meta-column">
					<div
						class="detail-card anime-metadata-card grid gap-2 rounded-[14px] border p-3 text-xs sm:grid-cols-2 md:grid-cols-1 md:p-4"
					>
					<div class="flex items-start gap-1.5">
						<BadgeCheck class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
						<span>
							<strong class="detail-label">Status:</strong>
							<span class="detail-value">{data.anime.status || 'Unknown'}</span>
						</span>
					</div>
					<div class="flex items-start gap-1.5">
						<Clapperboard class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
						<span>
							<strong class="detail-label">Type:</strong>
							<span class="detail-value">{data.anime.type || 'Anime'}</span>
						</span>
					</div>
					<div class="flex items-start gap-1.5">
						<ListVideo class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
						<span>
							<strong class="detail-label">Total Episodes:</strong>
							<span class="detail-value">
								{data.anime.totalEpisodes || data.anime.episodes.length}
							</span>
						</span>
					</div>
					{#if data.anime.japaneseTitle}
						<div class="flex items-start gap-1.5">
							<Languages class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span class="min-w-0">
								<strong class="detail-label">Japanese:</strong>
								<span class="detail-value">{data.anime.japaneseTitle}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.englishTitle}
						<div class="flex items-start gap-1.5">
							<Languages class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span class="min-w-0">
								<strong class="detail-label">English:</strong>
								<span class="detail-value">{data.anime.englishTitle}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.synonyms?.length}
						<div class="flex items-start gap-1.5 sm:col-span-2 md:col-span-1">
							<Languages class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span class="min-w-0">
								<strong class="detail-label">Synonyms:</strong>
								<span class="detail-value">{data.anime.synonyms.join(', ')}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.year && !data.anime.released}
						<div class="flex items-start gap-1.5">
							<CalendarDays class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span>
								<strong class="detail-label">Year:</strong>
								<span class="detail-value">{data.anime.year}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.duration}
						<div class="flex items-start gap-1.5">
							<Clock3 class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span>
								<strong class="detail-label">Duration:</strong>
								<span class="detail-value">{data.anime.duration}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.season}
						<div class="flex items-start gap-1.5">
							<CalendarRange class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span>
								<strong class="detail-label">Season:</strong>
								<span class="detail-value">{data.anime.season}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.studios?.length}
						<div class="flex items-start gap-1.5">
							<Building2 class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span class="min-w-0">
								<strong class="detail-label">Studio:</strong>
								<span class="detail-value">{data.anime.studios.join(', ')}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.producers?.length}
						<div class="flex items-start gap-1.5">
							<Factory class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span class="min-w-0">
								<strong class="detail-label">Producers:</strong>
								<span class="detail-value">{data.anime.producers.join(', ')}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.released}
						<div class="flex items-start gap-1.5">
							<CalendarDays class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span>
								<strong class="detail-label">Released:</strong>
								<span class="detail-value">{data.anime.released}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.sourceMaterial}
						<div class="flex items-start gap-1.5">
							<BookOpen class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span>
								<strong class="detail-label">Source:</strong>
								<span class="detail-value">{data.anime.sourceMaterial}</span>
							</span>
						</div>
					{/if}
					{#if data.anime.score}
						<div class="flex items-start gap-1.5">
							<Star class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
							<span>
								<strong class="detail-label">Score:</strong>
								<span class="detail-value">{data.anime.score}</span>
							</span>
						</div>
					{/if}
					<div class="flex items-start gap-1.5">
						<BookOpen class="detail-icon mt-0.5 h-4 w-4 shrink-0" />
						<span>
							<strong class="detail-label">Provider:</strong>
							<span class="detail-value capitalize">{data.source}</span>
						</span>
					</div>
					</div>

					<section
						id="anime-synopsis"
						aria-labelledby="anime-synopsis-heading"
						class="anime-synopsis-panel detail-card rounded-[14px] border p-4 md:min-h-40 md:p-5"
					>
						<div class="anime-synopsis-header">
							<h2 id="anime-synopsis-heading" class="detail-title text-lg font-semibold">
								Synopsis
							</h2>
							<button
								type="button"
								class="anime-synopsis-toggle"
								aria-label={showMobileSynopsis ? 'Hide synopsis' : 'Show synopsis'}
								aria-expanded={showMobileSynopsis}
								aria-controls="anime-synopsis-content"
								onclick={() => (showMobileSynopsis = !showMobileSynopsis)}
							>
								<span>{showMobileSynopsis ? 'Hide' : 'Show'}</span>
								<svg
									class="h-4 w-4 transition-transform"
									class:rotate-180={showMobileSynopsis}
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									aria-hidden="true"
								>
									<path d="m6 9 6 6 6-6" />
								</svg>
							</button>
						</div>
						<div
							id="anime-synopsis-content"
							class="anime-synopsis-content"
							class:anime-synopsis-content-open={showMobileSynopsis}
						>
							{#if data.anime.description}
								<p class="detail-value whitespace-pre-line text-[13px] leading-relaxed">
									{data.anime.description}
								</p>
							{:else}
								<p class="detail-muted text-sm">No synopsis available.</p>
							{/if}
						</div>
					</section>
				</div>
			</aside>

			<div class="anime-right-column">
				<div class="anime-info-column min-w-0">
					<div class="anime-heading-actions">
						<div class="anime-heading">
							<h1 class="detail-title text-[15px] leading-[1.25] font-bold md:text-2xl lg:text-3xl">
								{data.anime.title}
							</h1>
							<div class="detail-divider my-1.5 h-px w-full rounded-sm"></div>
						</div>

						<div class="anime-actions">
							<div class="series-reading-actions">
								<button
									type="button"
									onclick={() => startEpisode(firstEpisode)}
									class="min-h-11 px-2 py-2.5 text-sm font-bold"
								>
									Start Episode 1
								</button>
								<span aria-hidden="true"></span>
								<button
									type="button"
									onclick={() => startEpisode(latestEpisode)}
									class="min-h-11 px-2 py-2.5 text-sm font-bold"
								>
									Start Latest
								</button>
							</div>
							<div class="series-action-group">
								<button
									type="button"
									onclick={toggleLibrary}
									aria-pressed={bookmarked}
									aria-label={bookmarked ? 'Remove from library' : 'Add to library'}
									class="series-action flex min-h-11 items-center justify-center gap-1 px-1 py-2.5 text-[10px] font-semibold transition md:text-[11px]"
									class:series-action-library-active={bookmarked}
								>
									{#if bookmarked}
										<Check class="h-3.5 w-3.5 shrink-0" />
									{:else}
										<Bookmark class="h-3.5 w-3.5 shrink-0 md:hidden" />
									{/if}
									<span class="hidden md:inline">
										{bookmarked ? 'Added to Library' : 'Add to Library'}
									</span>
									<span class="md:hidden">{bookmarked ? 'Added' : 'Library'}</span>
								</button>
								<span class="series-action-divider" aria-hidden="true"></span>
								<button
									type="button"
									onclick={toggleFollow}
									aria-pressed={notified}
									aria-label={notified ? 'Unfollow series' : 'Follow series'}
									class="series-action flex min-h-11 items-center justify-center gap-1 px-1 py-2.5 text-[10px] font-semibold transition md:text-[11px]"
									class:series-action-follow-active={notified}
								>
									{#if notified}
										<Bell class="h-3.5 w-3.5 shrink-0" />
										<span>Following</span>
									{:else}
										<BellOff class="h-3.5 w-3.5 shrink-0" />
										<span>Follow</span>
									{/if}
								</button>
								<span class="series-action-divider" aria-hidden="true"></span>
								<button
									type="button"
									onclick={shareSeries}
									aria-label={shareError || (shareCopied ? 'Link copied' : 'Share series')}
									title={shareError || (shareCopied ? 'Link copied' : 'Share')}
									class="series-action flex min-h-11 items-center justify-center gap-1 px-1 py-2.5 text-[10px] font-semibold transition md:text-[11px]"
								>
									<Share2 class="h-3.5 w-3.5 shrink-0 md:hidden" />
									<span class="truncate">
										{shareError || (shareCopied ? 'Link copied' : 'Share')}
									</span>
								</button>
							</div>
						</div>
					</div>
				</div>

				{#if data.anime.genres.length > 0}
					<div class="anime-genres flex flex-wrap items-center gap-2">
						<span class="detail-muted mr-1 text-xs font-semibold uppercase tracking-wider"
							>Genres</span
						>
						{#each visibleGenres as genre (genre)}
							<a
								href={`/deep-search?tags=${encodeURIComponent(genre)}`}
								title="Search genre: {genre}"
								class="series-genre-tag max-w-full truncate px-1 py-1 text-[11px] font-medium capitalize transition"
							>
								{genre}
							</a>
						{/each}
						{#if data.anime.genres.length > 8}
							<button
								type="button"
								onclick={() => (showAllGenres = !showAllGenres)}
								class="detail-muted rounded-full px-2 py-1 text-[11px] font-semibold"
							>
								{showAllGenres ? 'Show less' : `+${data.anime.genres.length - 8} more`}
							</button>
						{/if}
					</div>
				{/if}

				{#if selectedEpisode}
					<section
						id="anime-player"
						class="anime-player -mx-[14px] rounded-none p-0 md:mx-0 md:rounded-xl md:p-4"
					>
						<div
							class="mb-3 flex min-w-0 items-start justify-between gap-2 px-3 pt-3 md:px-0 md:pt-0"
						>
							<h2 class="detail-title min-w-0 flex-1 font-semibold">{selectedEpisodeHeading}</h2>
							<button
								type="button"
								onclick={closePlayer}
								class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-red-500 bg-red-500 text-white transition hover:bg-red-600"
								aria-label="Close player"
								title="Close player"
							>
								<X class="h-3.5 w-3.5" />
							</button>
						</div>
						{#if offlinePlaybackWarning}
							<p
								class="mx-3 mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200 md:mx-0"
							>
								{offlinePlaybackWarning}
							</p>
						{/if}
						{#if streamsLoading}
							<div
								class="flex aspect-video items-center justify-center gap-2 text-sm text-zinc-400"
							>
								<Loader2 class="h-5 w-5 animate-spin" /> Loading episode streams…
							</div>
						{:else if streamsError}
							<p class="py-8 text-center text-sm text-red-400">{streamsError}</p>
						{:else if activeStream || downloadStreams.length}
							<div
								class="stream-toolbar mx-3 mb-3 grid grid-cols-2 gap-3 md:mx-0"
							>
								{#if activeStream}
									<div class="stream-dropdown" bind:this={streamDropdownElement}>
										<p class="detail-muted mb-2 text-xs font-medium">Video server</p>
										<button
											bind:this={streamDropdownTrigger}
											type="button"
											class="stream-dropdown-trigger"
											aria-expanded={streamDropdownOpen}
											aria-controls="anime-stream-options"
											onclick={() => {
												streamDropdownOpen = !streamDropdownOpen;
												downloadDropdownOpen = false;
											}}
										>
											<span class="truncate">
												{activeStream.label} · {activeStream.type.toUpperCase()}
											</span>
											<ChevronDown
												class={streamDropdownOpen
													? 'h-4 w-4 shrink-0 rotate-180 transition-transform'
													: 'h-4 w-4 shrink-0 transition-transform'}
											/>
										</button>
										{#if streamDropdownOpen}
											<div
												id="anime-stream-options"
												class="stream-dropdown-menu"
												role="group"
												aria-label="Available video servers"
											>
												{#each playableStreams as stream, index (`play-${stream.url}-${index}`)}
													<button
														type="button"
														class="stream-dropdown-option"
														class:stream-dropdown-option-active={activeStream.url === stream.url}
														aria-pressed={activeStream.url === stream.url}
														onclick={() => chooseStream(stream)}
													>
														<span class="truncate">
															{stream.label} · {stream.type.toUpperCase()}
														</span>
														{#if activeStream.url === stream.url}
															<Check class="h-4 w-4 shrink-0" />
														{/if}
													</button>
												{/each}
											</div>
										{/if}
									</div>
								{/if}

								{#if downloadStreams.length}
									<div class="stream-dropdown" bind:this={downloadDropdownElement}>
										<p class="detail-muted mb-2 text-xs font-medium">Download</p>
										<button
											bind:this={downloadDropdownTrigger}
											type="button"
											class="stream-dropdown-trigger"
											aria-expanded={downloadDropdownOpen}
											aria-controls="anime-download-options"
											onclick={() => {
												downloadDropdownOpen = !downloadDropdownOpen;
												streamDropdownOpen = false;
											}}
										>
											<span class="truncate">
												{activeDownload
													? activeDownload.label
													: `${downloadStreams.length} link tersedia`}
											</span>
											<ChevronDown
												class={downloadDropdownOpen
													? 'h-4 w-4 shrink-0 rotate-180 transition-transform'
													: 'h-4 w-4 shrink-0 transition-transform'}
											/>
										</button>
										{#if downloadDropdownOpen}
											<div
												id="anime-download-options"
												class="stream-dropdown-menu"
												role="group"
												aria-label="Download links"
											>
												{#each downloadStreams as stream, index (`dl-${stream.url}-${index}`)}
													<button
														type="button"
														class="stream-dropdown-option"
														class:stream-dropdown-option-active={activeDownload?.url ===
															stream.url}
														aria-pressed={activeDownload?.url === stream.url}
														onclick={() => chooseDownload(stream)}
													>
														<span class="truncate">{stream.label}</span>
														<ExternalLink class="h-3.5 w-3.5 shrink-0 opacity-70" />
													</button>
												{/each}
											</div>
										{/if}
									</div>
								{/if}
							</div>

							{#if activeStream}
								{#if activeStream.type === 'embed'}
								<iframe
									src={activeStream.url}
									title={`${selectedEpisode.title} - ${activeStream.label}`}
									class="aspect-video w-full bg-black md:rounded-lg"
									allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
									allowfullscreen
									referrerpolicy="no-referrer-when-downgrade"
									sandbox="allow-scripts allow-same-origin allow-presentation allow-forms allow-pointer-lock"
									></iframe>
									<a
										href={activeStream.url}
										target="_blank"
										rel="noreferrer"
										class="mx-3 mt-2 inline-flex items-center gap-2 text-xs text-[var(--accent)] hover:brightness-125 md:mx-0"
									>
										<ExternalLink class="h-3.5 w-3.5" /> Open stream in new tab
									</a>
								{:else}
									{@const playUrl =
										activeStream.type === 'hls' || activeStream.type === 'mp4'
											? toStreamProxy(
													activeStream.url,
													activeStream.headers?.Referer ||
														activeStream.headers?.referer ||
														undefined
												)
											: activeStream.url}
									<!-- svelte-ignore a11y_media_has_caption -->
									<video
										bind:this={videoEl}
										controls
										playsinline
										class="aspect-video w-full bg-black md:rounded-lg"
										onerror={handleVideoError}
									></video>
									{#if videoPlaybackError}
										<p class="mx-3 mt-2 text-sm text-red-400 md:mx-0">
											{videoPlaybackError}
										</p>
									{/if}
									<a
										href={playUrl}
										target="_blank"
										rel="noreferrer"
										class="mx-3 mt-2 inline-flex items-center gap-2 text-xs text-[var(--accent)] hover:brightness-125 md:mx-0"
									>
										<ExternalLink class="h-3.5 w-3.5" /> Open stream in new tab
									</a>
								{/if}
							{/if}
						{/if}
						{#if orderedEpisodes.length > 1}
							<div class="mx-3 mt-3 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3 md:mx-0">
								<button
									type="button"
									onclick={() => previousEpisode && selectEpisode(previousEpisode)}
									disabled={!previousEpisode}
									class="inline-flex h-8 items-center gap-1 rounded-md border border-white/15 bg-black/30 px-2 text-xs text-zinc-200 disabled:cursor-not-allowed disabled:opacity-35"
								>
									<ChevronLeft class="h-4 w-4" /> Prev
								</button>
								<div class="episode-number-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
									{#each orderedEpisodes as episode (episode.id)}
										<button
											type="button"
											onclick={() => selectEpisode(episode)}
											class="h-8 min-w-8 rounded-md border px-1.5 text-xs font-semibold {selectedEpisode?.id ===
											episode.id
												? 'border-[var(--accent)] bg-[var(--accent)] text-white'
												: 'border-white/15 bg-black/30'}"
											aria-label={`Play episode ${episode.number}`}
										>
											{episode.number}
										</button>
									{/each}
								</div>
								<button
									type="button"
									onclick={() => nextEpisode && selectEpisode(nextEpisode)}
									disabled={!nextEpisode}
									class="inline-flex h-8 items-center gap-1 rounded-md border border-white/15 bg-black/30 px-2 text-xs text-zinc-200 disabled:cursor-not-allowed disabled:opacity-35"
								>
									Next <ChevronRight class="h-4 w-4" />
								</button>
							</div>
						{/if}
					</section>
				{/if}

				<section id="anime-episodes" class="anime-episodes min-w-0">
					<div class="series-tabs mb-2 flex items-center border-b" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={activeEpisodeTab === 'episodes'}
							onclick={() => (activeEpisodeTab = 'episodes')}
							class="series-tab px-4 py-3 text-sm font-semibold"
							class:series-tab-active={activeEpisodeTab === 'episodes'}
						>
							Episodes <span class="ml-1 opacity-65">({sortedEpisodes.length})</span>
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={activeEpisodeTab === 'offline'}
							onclick={() => (activeEpisodeTab = 'offline')}
							class="series-tab px-4 py-3 text-sm font-semibold"
							class:series-tab-active={activeEpisodeTab === 'offline'}
						>
							Offline <span class="ml-1 opacity-65">({offlineEpisodes.length})</span>
						</button>
					</div>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span class="detail-muted text-xs">{episodesForTab.length} episodes available</span>
						<div class="flex items-center gap-2">
							<button
								type="button"
								class="detail-view-btn flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border"
								class:detail-view-active={sortNewest}
								onclick={() => (sortNewest = !sortNewest)}
								title={sortNewest ? 'Sort oldest first' : 'Sort newest first'}
								aria-label="Toggle episode sort order"
							>
								<ArrowDownWideNarrow class="h-4 w-4" />
							</button>
							<button
								type="button"
								class="detail-view-btn flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border"
								class:detail-view-active={viewMode === 'grid-text'}
								onclick={() => setViewMode('grid-text')}
								title="Text grid"
								aria-label="Text grid"
							>
								<Rows3 class="h-4 w-4" />
							</button>
							<button
								type="button"
								class="detail-view-btn flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border"
								class:detail-view-active={viewMode === 'grid-thumb'}
								onclick={() => setViewMode('grid-thumb')}
								title="Thumbnail grid"
								aria-label="Thumbnail grid"
							>
								<LayoutGrid class="h-4 w-4" />
							</button>
							<button
								type="button"
								class="detail-view-btn flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border"
								class:detail-view-active={viewMode === 'list'}
								onclick={() => setViewMode('list')}
								title="List view"
								aria-label="List view"
							>
								<List class="h-4 w-4" />
							</button>
						</div>
					</div>

					{#if episodeDownloadError}
						<p class="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
							{episodeDownloadError}
						</p>
					{/if}

					{#if episodesForTab.length === 0}
						<p class="detail-muted py-12 text-center text-sm">
							{activeEpisodeTab === 'offline' ? 'No episodes saved offline' : 'No episode yet'}
						</p>
					{:else}
						<div class="mt-3">
							<div
								class="series-episode-scroll"
								class:episode-list={viewMode === 'list'}
								class:episode-thumbs={viewMode === 'grid-thumb'}
							>
								{#each visibleEpisodes as episode (`${episode.id}-${episode.number}`)}
									{@const languageFlag = episodeLanguageFlag(episode.lang)}
									<div
										class="episode-entry relative min-w-0"
										class:episode-entry-downloading={downloadingEpisodes.has(episode.id)}
										style={`--episode-progress: ${downloadProgress.get(episode.id) ?? 0}%`}
									>
										<button
											type="button"
											onclick={() => selectEpisode(episode)}
											class={`detail-chapter-text episode-card group relative flex ${viewMode === 'grid-thumb' || viewMode === 'list' ? '' : 'min-h-[60px]'} w-full min-w-0 rounded-[10px] border ${viewMode === 'list' ? 'pl-0 md:h-20' : 'px-3'} ${viewMode === 'list' ? 'py-0' : 'py-3'} pr-12 text-left hover:border-blue-500/40`}
											class:flex-col={viewMode !== 'list'}
											class:justify-center={viewMode !== 'list'}
											class:flex-row={viewMode === 'list'}
											class:items-center={viewMode === 'list'}
											class:gap-3={viewMode === 'list'}
											class:episode-card-active={selectedEpisode?.id === episode.id}
											class:episode-card-read={isEpisodeRead(episode)}
										>
											{#if viewMode === 'list'}
												<img
													src={episodeThumbnail(episode)}
													data-original={episode.thumbnail?.trim() || ''}
													alt=""
													aria-hidden="true"
													loading="lazy"
													class="h-12 w-16 shrink-0 rounded-md object-cover md:aspect-[4/3] md:h-full md:w-auto"
													onerror={onEpisodeThumbnailError}
												/>
											{/if}
											{#if viewMode === 'grid-thumb'}
												<img
													src={episodeThumbnail(episode)}
													data-original={episode.thumbnail?.trim() || ''}
													alt=""
													aria-hidden="true"
													loading="lazy"
													class="pointer-events-none absolute inset-0 h-full w-full object-cover"
													onerror={onEpisodeThumbnailError}
												/>
												<span
													class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/35 to-black/10"
												></span>
											{/if}
											<div
												class="min-w-0"
												class:flex-1={viewMode === 'list'}
												class:w-full={viewMode !== 'list'}
												class:relative={viewMode === 'grid-thumb'}
												class:z-10={viewMode === 'grid-thumb'}
												class:mt-auto={viewMode === 'grid-thumb'}
											>
												<span
													class={`detail-title block truncate whitespace-nowrap ${viewMode === 'list' ? 'text-[12px] md:text-sm' : 'text-[12px]'} leading-tight font-bold`}
												>
													Episode {episode.number}
												</span>
												{#if languageFlag}
													<span
														class="fi fi-{languageFlag} mt-1 inline-block rounded-[2px] text-[10px] leading-none"
														title={episode.lang?.toUpperCase()}
														aria-label="Language: {episode.lang?.toUpperCase()}"
													></span>
												{/if}
												{#if episode.date}
													<span
														class="detail-muted mt-1 block whitespace-nowrap text-[10px]"
													>
														{formatEpisodeDate(episode.date)}
													</span>
												{/if}
											</div>
										</button>
										{#if activeEpisodeTab === 'offline'}
											<button
												type="button"
												onclick={(event) => removeOfflineEpisode(episode, event)}
												class="episode-download-button absolute top-1/2 right-1 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md"
												title="Remove offline episode"
												aria-label="Remove episode {episode.number} from offline storage"
											>
												<Trash2 class="h-4 w-4" />
											</button>
										{:else if episodeIsOffline(episode)}
											<span
												class="episode-download-button absolute top-1/2 right-1 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-emerald-500"
												role="status"
												title="Episode available offline"
												aria-label="Episode {episode.number} available offline"
											>
												<WifiOff class="h-4 w-4" />
											</span>
										{:else}
											<button
												type="button"
												onclick={(event) => openDownloadSelection(episode, event)}
												disabled={downloadingEpisodes.has(episode.id)}
												class="episode-download-button absolute top-1/2 right-1 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md disabled:opacity-70"
												title={downloadingEpisodes.has(episode.id)
													? `Downloading ${downloadProgress.get(episode.id) ?? 0}%`
													: 'Download episode for offline'}
												aria-label={downloadingEpisodes.has(episode.id)
													? `Downloading episode ${episode.number}: ${downloadProgress.get(episode.id) ?? 0}%`
													: 'Download episode {episode.number}'}
											>
												{#if downloadingEpisodes.has(episode.id)}
													<Loader2 class="h-4 w-4 animate-spin" />
												{:else}
													<Download class="h-4 w-4" />
												{/if}
											</button>
										{/if}
										{#if downloadingEpisodes.has(episode.id)}
											<span
												class="episode-download-progress"
												role="progressbar"
												aria-label="Downloading episode {episode.number}"
												aria-valuemin="0"
												aria-valuemax="100"
												aria-valuenow={downloadProgress.get(episode.id) ?? 0}
											>{downloadProgress.get(episode.id) ?? 0}%</span>
										{/if}
									</div>
								{/each}
							</div>
						</div>
						{#if remainingEpisodes > 0}
							<div class="flex flex-col items-center gap-3 pb-4 pt-4">
								<button
									type="button"
									onclick={loadMoreEpisodes}
									class="detail-view-btn rounded-xl border px-5 py-2.5 text-sm font-semibold transition hover:border-blue-500/50"
								>
									Load more (+{Math.min(EPISODE_LOAD_STEP, remainingEpisodes)}) · {remainingEpisodes} left
								</button>
								<button
									type="button"
									onclick={showAllEpisodes}
									class="detail-muted text-xs underline-offset-2 hover:underline"
								>
									Show all {episodesForTab.length} episodes
								</button>
							</div>
						{/if}
					{/if}
					{#if activeEpisodeTab === 'episodes'}
						<p class="detail-muted mt-2 text-[11px]">
							Select the download icon to choose a video quality without playing the episode.
						</p>
					{/if}
				</section>
			</div>
		</div>
	</div>
</div>

{#if downloadSelectionEpisode}
	<div
		class="fixed inset-0 z-[900] flex items-end justify-center bg-black/55 p-4 sm:items-center"
		role="dialog"
		aria-modal="true"
		aria-labelledby="download-quality-title"
	>
		<button
			type="button"
			class="absolute inset-0 cursor-default"
			aria-label="Close quality selection"
			onclick={closeDownloadSelection}
		></button>

		<div
			class="relative z-10 w-full max-w-md rounded-2xl border border-violet-300/50 bg-white p-5 shadow-2xl dark:border-violet-700/50 dark:bg-zinc-900"
		>
			<button
				type="button"
				class="absolute right-3 top-3 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
				aria-label="Close quality selection"
				onclick={closeDownloadSelection}
			>
				<X class="h-4 w-4" />
			</button>

			<div class="pr-6">
				<h2
					id="download-quality-title"
					class="text-base font-semibold text-zinc-900 dark:text-zinc-50"
				>
					Choose video quality
				</h2>
				<p class="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
					{downloadSelectionEpisode.title || `Episode ${downloadSelectionEpisode.number}`}
				</p>
				<p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
					Select a resolution such as 480p or 720p. Playback is not required.
				</p>
			</div>

			{#if downloadSelectionLoading}
				<div class="mt-5 flex items-center justify-center gap-2 py-4 text-sm text-zinc-500">
					<Loader2 class="h-4 w-4 animate-spin" />
					Loading available qualities…
				</div>
			{:else if downloadSelectionError}
				<p class="mt-4 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300" role="status">
					{downloadSelectionError}
				</p>
			{:else}
				<div class="mt-4 max-h-[50vh] space-y-2 overflow-y-auto">
					{#each downloadSelectionStreams as stream, index (`${stream.url}-${index}`)}
						<button
							type="button"
							onclick={() => selectDownloadStream(stream)}
							class="flex w-full items-center justify-between gap-3 rounded-xl border border-zinc-200 px-4 py-3 text-left transition hover:border-violet-500/60 hover:bg-violet-50 dark:border-zinc-700 dark:hover:bg-violet-950/40"
						>
							<span class="min-w-0">
								<span class="block truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
									{stream.label || `Video option ${index + 1}`}
								</span>
								<span class="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
									{stream.type.toUpperCase()}
								</span>
							</span>
							<Download class="h-4 w-4 shrink-0 text-violet-600 dark:text-violet-300" />
						</button>
					{/each}
				</div>
			{/if}

			<div class="mt-4 flex justify-end">
				<button
					type="button"
					onclick={closeDownloadSelection}
					class="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
				>
					Cancel
				</button>
			</div>
		</div>
	</div>
{/if}

{#if permissionPromptEpisode}
	<div
		class="fixed inset-0 z-[900] flex items-end justify-center bg-black/55 p-4 sm:items-center"
		role="dialog"
		aria-modal="true"
		aria-labelledby="video-folder-permission-title"
	>
		<button
			type="button"
			class="absolute inset-0 cursor-default"
			aria-label="Dismiss"
			onclick={dismissVideoFolderPermission}
		></button>

		<div
			class="relative z-10 w-full max-w-md rounded-2xl border border-violet-300/50 bg-white p-5 shadow-2xl dark:border-violet-700/50 dark:bg-zinc-900"
		>
			<button
				type="button"
				class="absolute right-3 top-3 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
				aria-label="Close"
				onclick={dismissVideoFolderPermission}
				disabled={permissionPromptBusy}
			>
				<X class="h-4 w-4" />
			</button>

			<div class="flex items-start gap-3 pr-6">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
				>
					<HardDrive class="h-5 w-5" />
				</div>
				<div class="min-w-0 flex-1">
					<h2
						id="video-folder-permission-title"
						class="text-base font-semibold text-zinc-900 dark:text-zinc-50"
					>
						Save this video offline?
					</h2>
					<p class="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
						Grant access to your download folder to save this episode for offline viewing.
					</p>
				</div>
			</div>

			{#if permissionPromptMessage}
				<p class="mt-3 text-xs text-amber-700 dark:text-amber-300" role="status">
					{permissionPromptMessage}
				</p>
			{/if}

			<div class="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
				<button
					type="button"
					onclick={dismissVideoFolderPermission}
					disabled={permissionPromptBusy}
					class="order-2 rounded-xl border border-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 sm:order-1"
				>
					Not now
				</button>
				<button
					type="button"
					onclick={grantVideoDownloadFolder}
					disabled={permissionPromptBusy}
					class="order-1 inline-flex items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50 sm:order-2"
				>
					<FolderOpen class="h-4 w-4" />
					{permissionPromptBusy
						? 'Allow in browser…'
						: permissionPromptStatus === 'permission-needed'
							? 'Grant access'
							: 'Choose folder'}
				</button>
			</div>
		</div>
	</div>
{/if}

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

	.anime-hero-grid {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-areas:
			'cover'
			'heading'
			'actions'
			'metadata'
			'genres'
			'player'
			'panel';
		align-items: start;
		column-gap: 0;
		row-gap: 0.75rem;
	}
	.anime-left-column,
	.anime-right-column {
		display: contents;
	}
	.anime-cover-column {
		grid-area: cover;
		width: min(100%, 160px);
		justify-self: center;
	}
	.anime-meta-column {
		grid-area: metadata;
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.75rem;
	}
	.anime-info-column,
	.anime-heading-actions {
		display: contents;
	}
	.anime-heading {
		grid-area: heading;
		text-align: center;
	}
	.anime-actions {
		grid-area: actions;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.5rem;
	}
	.anime-genres {
		grid-area: genres;
	}
	.anime-player {
		grid-area: player;
	}
	.anime-episodes {
		grid-area: panel;
	}
	.anime-synopsis-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 0.875rem;
	}
	.anime-synopsis-content {
		display: block;
	}
	.anime-synopsis-toggle {
		display: none;
	}
	@media (max-width: 767px) {
		.anime-hero-grid.anime-player-active {
			grid-template-areas:
				'player'
				'panel';
		}
		.anime-player-active .anime-cover-column,
		.anime-player-active .anime-heading,
		.anime-player-active .anime-actions,
		.anime-player-active .anime-meta-column,
		.anime-player-active .anime-genres {
			display: none;
		}
		.anime-synopsis-header {
			margin-bottom: 0;
		}
		.anime-synopsis-content {
			display: none;
		}
		.anime-synopsis-content.anime-synopsis-content-open {
			display: block;
			margin-top: 0.75rem;
		}
		.anime-synopsis-toggle {
			display: inline-flex;
			align-items: center;
			gap: 0.25rem;
			border-radius: 0.5rem;
			padding: 0.25rem 0.5rem;
			color: var(--accent);
			font-size: 0.75rem;
			font-weight: 600;
		}
		.anime-synopsis-toggle:hover {
			background: color-mix(in srgb, var(--accent) 12%, transparent);
		}
	}
	@media (min-width: 768px) {
		.anime-hero-grid {
			grid-template-columns: 260px minmax(0, 1fr);
			grid-template-areas: 'cover content';
			column-gap: 1.5rem;
			row-gap: 0;
		}
		.anime-left-column {
			grid-area: cover;
			display: flex;
			min-width: 0;
			flex-direction: column;
			gap: 0.75rem;
		}
		.anime-right-column {
			grid-area: content;
			display: flex;
			min-width: 0;
			flex-direction: column;
			gap: 0.5rem;
		}
		.anime-cover-column {
			width: auto;
			justify-self: stretch;
		}
		.anime-heading {
			text-align: left;
		}
		.anime-meta-column {
			width: 100%;
		}
		.anime-actions {
			grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
		}
	}
	.detail-container {
		background: #0f0f1e;
		color: #fff;
	}
	.detail-bg {
		opacity: 0.45;
		filter: blur(8px);
	}
	.detail-overlay {
		background: rgba(15, 15, 30, 0.42);
	}
	.detail-bg-bottom-gradient {
		background: linear-gradient(to top, rgba(0, 0, 0, 0.92), rgba(0, 0, 0, 0.58) 38%, transparent);
	}
	.detail-title {
		color: #fff;
	}
	.detail-muted {
		color: #a1a1aa;
	}
	.detail-label {
		color: #d4d4d8;
	}
	.detail-value {
		color: #f4f4f5;
	}
	.anime-metadata-card {
		color: #a1a1aa;
	}
	.detail-divider {
		background: rgba(255, 255, 255, 0.35);
	}
	.detail-card {
		background: color-mix(in srgb, var(--accent) 14%, transparent);
		border-color: color-mix(in srgb, var(--accent) 30%, transparent);
	}
	.series-reading-actions,
	.series-action-group {
		display: flex;
		min-width: 0;
		overflow: hidden;
		border: 1px solid rgba(255, 255, 255, 0.18);
		border-radius: 0.75rem;
	}
	.series-reading-actions {
		background: var(--accent);
		color: white;
	}
	.series-reading-actions button,
	.series-action-group button {
		display: flex;
		min-width: 0;
		min-height: 44px;
		flex: 1;
		align-items: center;
		justify-content: center;
		gap: 0.35rem;
		padding: 0.5rem 0.4rem;
		font-size: 0.7rem;
		font-weight: 600;
		transition: background 150ms ease;
	}
	.series-reading-actions button {
		white-space: nowrap;
		font-size: 0.78rem;
		font-weight: 700;
	}
	.series-reading-actions button:hover {
		filter: brightness(1.12);
	}
	.series-action-group {
		background: rgba(255, 255, 255, 0.06);
	}
	.series-action-group button:hover {
		background: color-mix(in srgb, var(--accent) 18%, transparent);
	}
	.series-action-group > span,
	.series-reading-actions > span {
		width: 1px;
		flex: 0 0 1px;
		background: rgba(255, 255, 255, 0.22);
	}
	.series-genre-tag {
		position: relative;
		display: inline-flex;
		padding-bottom: 0.4rem;
		color: color-mix(in srgb, var(--accent) 70%, white);
	}
	.series-genre-tag:hover,
	.anime-genres button:hover {
		color: color-mix(in srgb, var(--accent) 85%, white);
	}
	.series-genre-tag::after {
		position: absolute;
		right: 0;
		bottom: 0;
		left: 0;
		height: 1px;
		border-radius: 9999px;
		background: linear-gradient(
			90deg,
			transparent,
			color-mix(in srgb, var(--accent) 78%, transparent) 22%,
			color-mix(in srgb, var(--accent) 78%, transparent) 78%,
			transparent
		);
		content: '';
	}
	:global(html.light) .series-genre-tag {
		color: color-mix(in srgb, var(--accent) 78%, #18181b);
	}
	:global(html.light) .series-genre-tag:hover,
	:global(html.light) .anime-genres button:hover {
		color: color-mix(in srgb, var(--accent) 88%, #18181b);
	}
	.series-tabs {
		border-color: rgba(255, 255, 255, 0.16);
	}
	.series-tab {
		border-bottom: 2px solid transparent;
		color: #a1a1aa;
		margin-bottom: -1px;
	}
	.series-tab-active {
		border-bottom-color: var(--accent);
		color: #fff;
	}
	.detail-view-btn {
		border-color: rgba(255, 255, 255, 0.15);
		background: rgba(255, 255, 255, 0.05);
		color: #d4d4d8;
	}
	.detail-view-active {
		border-color: #3b82f6;
		background: #3b82f6;
		color: #fff;
	}
	.series-episode-scroll {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.625rem;
		padding-bottom: 2rem;
	}
	.episode-card {
		background: rgba(255, 255, 255, 0.06);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f4f4f5;
	}
	.episode-entry-downloading {
		z-index: 1;
	}
	.episode-entry-downloading .episode-card {
		border-color: rgba(34, 197, 94, 0.8);
		isolation: isolate;
	}
	.episode-entry-downloading .episode-card::before {
		position: absolute;
		z-index: -1;
		inset: 0 auto 0 0;
		width: var(--episode-progress);
		border-radius: inherit;
		background: rgba(34, 197, 94, 0.42);
		content: '';
		pointer-events: none;
		transition: width 120ms linear;
	}
	.episode-download-progress {
		position: absolute;
		z-index: 3;
		top: -0.5rem;
		right: 0.5rem;
		padding: 0.15rem 0.4rem;
		border: 1px solid rgba(34, 197, 94, 0.8);
		border-radius: 9999px;
		background: #18181b;
		color: #bbf7d0;
		font-size: 10px;
		font-weight: 700;
		line-height: 1;
		font-variant-numeric: tabular-nums;
		pointer-events: none;
	}
	.episode-card-active {
		border-color: color-mix(in srgb, var(--accent) 70%, white);
		background: color-mix(in srgb, var(--accent) 15%, transparent);
	}
	.episode-card-read {
		background: rgba(0, 0, 0, 0.42) !important;
	}
	.episode-card-read .detail-title {
		color: #a1a1aa !important;
		font-weight: 600 !important;
	}
	.episode-card-read .detail-muted {
		color: #71717a !important;
	}
	.episode-card-read:hover {
		background: rgba(0, 0, 0, 0.36) !important;
	}
	.episode-card-read:hover .detail-title {
		color: #d4d4d8 !important;
	}
	.episode-list {
		grid-template-columns: minmax(0, 1fr);
	}
	.episode-thumbs {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	.episode-thumbs .episode-card {
		aspect-ratio: 4 / 3;
		overflow: hidden;
		align-items: flex-start;
		justify-content: flex-end;
		padding: 0.5rem;
		background: linear-gradient(to top, rgba(0, 0, 0, 0.88), rgba(0, 0, 0, 0.15));
	}
	.episode-thumbs .episode-entry .episode-download-button {
		top: auto;
		right: 0.5rem;
		bottom: 0;
		transform: none;
		translate: none;
	}
	.episode-thumbs .episode-card > :global(svg) {
		top: 0.5rem;
		right: 0.5rem;
		transform: none;
	}
	.stream-dropdown {
		position: relative;
		min-width: 0;
	}
	.stream-dropdown-trigger {
		display: flex;
		width: 100%;
		min-height: 2.75rem;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		border: 0;
		border-radius: 0.75rem;
		padding: 0.625rem 0.875rem;
		background: color-mix(in srgb, var(--accent) 12%, rgba(0, 0, 0, 0.32));
		color: #f4f4f5;
		text-align: left;
		transition: background-color 150ms ease;
	}
	.stream-dropdown-trigger:hover,
	.stream-dropdown-trigger[aria-expanded='true'] {
		background: color-mix(in srgb, var(--accent) 20%, rgba(0, 0, 0, 0.38));
	}
	.stream-dropdown-trigger:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.stream-dropdown-menu {
		position: absolute;
		z-index: 40;
		top: calc(100% + 0.375rem);
		right: 0;
		left: 0;
		max-height: min(55vh, 20rem);
		overflow-y: auto;
		border: 1px solid rgba(255, 255, 255, 0.14);
		border-radius: 0.875rem;
		padding: 0.375rem;
		background: color-mix(in srgb, var(--accent) 10%, #18181b);
		box-shadow: 0 16px 40px rgba(0, 0, 0, 0.42);
		backdrop-filter: blur(18px);
	}
	.stream-dropdown-option {
		display: flex;
		width: 100%;
		min-height: 2.5rem;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		border: 0;
		border-radius: 0.625rem;
		padding: 0.5rem 0.75rem;
		background: transparent;
		color: #f4f4f5;
		text-align: left;
		font-size: 0.75rem;
		transition: background-color 120ms ease;
	}
	.stream-dropdown-option:hover,
	.stream-dropdown-option-active {
		background: color-mix(in srgb, var(--accent) 20%, transparent);
	}
	.stream-dropdown-option:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	:global(html.light) .detail-container {
		background: rgba(255, 255, 255, 0.74);
		color: #050000;
	}
	:global(html.light) .detail-bg {
		opacity: 0.22 !important;
	}
	:global(html.light) .detail-overlay {
		background: rgba(126, 125, 125, 0.103) !important;
	}
	:global(html.light) .detail-bg-bottom-gradient {
		background: linear-gradient(
			to top,
			rgba(255, 255, 255, 0.92),
			rgba(255, 255, 255, 0.58) 38%,
			transparent
		);
	}
	:global(html.light) .detail-title {
		color: #111 !important;
	}
	:global(html.light) .detail-muted {
		color: #52525b;
	}
	:global(html.light) .detail-label {
		color: #3f3f46;
	}
	:global(html.light) .detail-value {
		color: #18181b;
	}
	:global(html.light) .anime-metadata-card {
		color: #71717a;
	}
	:global(html.light) .detail-divider {
		background: rgba(0, 0, 0, 0.12);
	}
	:global(html.light) .series-action-group {
		background: rgba(0, 0, 0, 0.04);
		border-color: rgba(0, 0, 0, 0.15);
	}
	:global(html.light) .series-action {
		color: #18181b;
	}
	:global(html.light) .series-action:hover {
		background: color-mix(in srgb, var(--accent) 12%, white);
	}
	:global(html.light) .series-action-divider {
		background: rgba(0, 0, 0, 0.15);
	}
	:global(html.light) .series-tabs {
		border-color: rgba(0, 0, 0, 0.14);
	}
	:global(html.light) .series-tab {
		color: #71717a;
	}
	:global(html.light) .series-tab:hover,
	:global(html.light) .series-tab-active {
		color: #18181b;
	}
	:global(html.light) .detail-card {
		background: color-mix(in srgb, var(--accent) 12%, transparent) !important;
		background-color: color-mix(in srgb, var(--accent) 12%, transparent) !important;
		background-image: none !important;
		border-color: color-mix(in srgb, var(--accent) 28%, transparent);
		backdrop-filter: none !important;
		-webkit-backdrop-filter: none !important;
		box-shadow: none !important;
	}
	:global(html.light) .detail-view-btn:not(.detail-view-active) {
		border-color: rgba(0, 0, 0, 0.12);
		background: rgba(0, 0, 0, 0.04);
		color: #3f3f46;
	}
	:global(html.light) .stream-dropdown-trigger {
		background: color-mix(in srgb, var(--accent) 8%, white);
		color: #18181b;
	}
	:global(html.light) .stream-dropdown-trigger:hover,
	:global(html.light) .stream-dropdown-trigger[aria-expanded='true'] {
		background: color-mix(in srgb, var(--accent) 14%, white);
	}
	:global(html.light) .stream-dropdown-menu {
		border-color: rgba(0, 0, 0, 0.12);
		background: color-mix(in srgb, var(--accent) 8%, white);
		box-shadow: 0 16px 40px rgba(0, 0, 0, 0.2);
	}
	:global(html.light) .stream-dropdown-option {
		color: #18181b;
	}
	:global(html.light) .stream-dropdown-option:hover,
	:global(html.light) .stream-dropdown-option-active {
		background: color-mix(in srgb, var(--accent) 14%, white);
	}
	:global(html.light) .episode-card {
		background: rgba(0, 0, 0, 0.1);
		border-color: rgba(0, 0, 0, 0.14);
		backdrop-filter: none;
	}
	:global(html.light) .episode-card-active {
		background: color-mix(in srgb, var(--accent) 22%, white);
		border-color: color-mix(in srgb, var(--accent) 70%, #18181b);
	}
	:global(html.light) .episode-card-read {
		background: rgba(0, 0, 0, 0.27) !important;
	}
	:global(html.light) .episode-card-read:hover {
		background: rgba(0, 0, 0, 0.12) !important;
	}
	:global(html.light) .episode-card-read .detail-title {
		color: #626262 !important;
	}
	:global(html.light) .episode-card-read .detail-muted {
		color: #71717a !important;
	}
	:global(html.light) .episode-thumbs .episode-card {
		color: white;
	}
	@media (min-width: 768px) {
		.series-episode-scroll {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 0.75rem;
		}
		.episode-list {
			grid-template-columns: minmax(0, 1fr);
		}
		.episode-thumbs {
			grid-template-columns: repeat(5, minmax(0, 1fr));
		}
	}
	@media (min-width: 1100px) {
		.series-episode-scroll {
			grid-template-columns: repeat(5, minmax(0, 1fr));
		}
		.episode-list {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	.series-action.series-action-library-active,
	.series-action.series-action-library-active:hover {
		background: #facc15;
		color: #18181b;
	}
	.series-action.series-action-follow-active,
	.series-action.series-action-follow-active:hover {
		background: #ef4444;
		color: #fff;
	}
</style>
