<script lang="ts">
	import { onMount } from 'svelte';
	import {
		Settings,
		Download,
		Upload,
		HardDrive,
		Check,
		AlertTriangle,
		Database,
		SlidersHorizontal,
		Trash2,
		RefreshCw,
		RotateCcw,
		Palette,
		EyeOff,
		Shield,
		Moon,
		Sun,
		Monitor,
		Mic2,
		Music2,
		Star,
		Snowflake,
		Flame,
		Leaf
	} from 'lucide-svelte';
	import { exportBackupToFile, importBackupFromFile } from '$lib/utils/backup';
	import {
		exportSourceCacheToDisk,
		getSourceCacheStats,
		clearSourceCache
	} from '$lib/utils/sourceJsonCache';
	import {
		getDB,
		idbClearLibrary,
		idbClearActivityLog,
		idbClearNotifications,
		idbClearHistory,
		idbClearBookmarks,
		closeAppDB
	} from '$lib/db';
	import { closeSourceCacheDB } from '$lib/utils/sourceJsonCache';
	import {
		getPreferences,
		setPreferences,
		resetPreferences,
		subscribePreferences,
		applyThemeFromPreferences,
		type AppPreferences,
		type ThemeMode,
		type GridSize,
		type DownloadMode,
		type NovelDownloadFormat
	} from '$lib/stores/preferences';
	import {
		chooseLibraryFolder,
		getLibraryFolderStatus,
		requestLibraryFolderPermission,
		type LibraryFolderStatus
	} from '$lib/stores/download.svelte';
	import {
		clearFsSession,
		closeFsDbConnections,
		supportsFileSystemAccess
	} from '$lib/utils/localFs';
	import { clearNsfwConfirmed, isNsfwConfirmed } from '$lib/utils/nsfw';
	import { clearHistory } from '$lib/stores/history';

	let isDark = $state(true);
	let busy = $state(false);
	let msg = $state('');
	let err = $state('');
	let lastCounts = $state<Record<string, number> | null>(null);
	let fileInput: HTMLInputElement | null = $state(null);

	let prefs = $state<AppPreferences>(getPreferences());
	let ageConfirmed = $state(false);
	let folderStatus = $state<LibraryFolderStatus>('unlinked');
	let folderBusy = $state(false);

	let storageBusy = $state(false);
	let sourceCacheStats = $state<{ count: number; sources: number } | null>(null);
	let storageMsg = $state('');
	let storageErr = $state('');
	let storageInfo = $state<{
		usage: number;
		quota: number;
		bookmarks: number;
		history: number;
		notifications: number;
		library: number;
		covers: number;
		activity: number;
	} | null>(null);

	onMount(() => {
		prefs = getPreferences();
		ageConfirmed = isNsfwConfirmed();

		isDark = document.documentElement.classList.contains('dark');
		const obs = new MutationObserver(() => {
			isDark = document.documentElement.classList.contains('dark');
		});
		obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		refreshStorage();
		void refreshFolderStatus();

		const unsub = subscribePreferences((p) => {
			prefs = p;
		});

		return () => {
			obs.disconnect();
			unsub();
		};
	});

	async function refreshFolderStatus() {
		folderStatus = await getLibraryFolderStatus();
	}

	async function handleFolderAccess() {
		folderBusy = true;
		try {
			const ok =
				folderStatus === 'permission-needed'
					? await requestLibraryFolderPermission()
					: await chooseLibraryFolder();
			await refreshFolderStatus();
			storageMsg = ok
				? 'Download folder is ready.'
				: folderStatus === 'unlinked'
					? 'Folder was not connected. You can try again whenever you want.'
					: 'Could not restore folder access. Choose the folder again to reconnect it.';
			storageErr = '';
		} finally {
			folderBusy = false;
		}
	}

	function updatePref<K extends keyof AppPreferences>(key: K, value: AppPreferences[K]) {
		prefs = setPreferences({ [key]: value });
		if (key === 'theme') {
			isDark = applyThemeFromPreferences(value as ThemeMode);
		}
	}

	function updateMangaReaderMode(value: string) {
		const mode = value === 'page' || value === 'ltr' ? value : 'webtoon';
		updatePref('mangaReaderMode', mode);
	}

	function currentDownloadMode(): DownloadMode {
		return prefs.downloadMode === 'zip' ? 'zip' : 'disk';
	}

	function setDownloadMode(mode: DownloadMode) {
		prefs = setPreferences({ downloadMode: mode });
		msg =
			mode === 'zip'
				? 'Download mode: ZIP / file (browser download).'
				: 'Download mode: Local folder (Rokuyomu/Download).';
		err = '';
	}

	function updateBadge(key: 'status' | 'type' | 'source' | 'chapter', value: boolean) {
		prefs = setPreferences({
			hideBadges: { ...prefs.hideBadges, [key]: value }
		});
	}

	function resetAllSettings() {
		if (
			!confirm(
				'Reset all settings to their defaults? This will not delete your library, history, or downloads.'
			)
		) {
			return;
		}
		prefs = resetPreferences();
		isDark = applyThemeFromPreferences(prefs.theme);
		msg = 'All settings have been reset to their defaults.';
		err = '';
	}

	function resetAgeGate() {
		clearNsfwConfirmed();
		ageConfirmed = false;
		msg = 'Age gate reset. R18 sources will ask for confirmation again.';
	}

	async function clearHistoryNow() {
		if (!confirm('Delete all reading history on this device?')) return;
		await clearHistory();
		msg = 'History cleared.';
		await refreshStorage();
	}

	function formatBytes(n: number): string {
		if (!n || n < 0) return '0 B';
		const units = ['B', 'KB', 'MB', 'GB'];
		let v = n;
		let i = 0;
		while (v >= 1024 && i < units.length - 1) {
			v /= 1024;
			i++;
		}
		return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
	}

	async function refreshStorage() {
		storageBusy = true;
		storageErr = '';
		try {
			let usage = 0;
			let quota = 0;
			if (navigator.storage?.estimate) {
				const est = await navigator.storage.estimate();
				usage = est.usage ?? 0;
				quota = est.quota ?? 0;
			}

			const db = await getDB();
			const [bookmarks, history, notifications, library, covers, activity] = await Promise.all([
				db.count('bookmarks'),
				db.count('history'),
				db.count('notifications'),
				db.count('library'),
				db.count('libraryCovers'),
				db.count('activityLog')
			]);

			storageInfo = {
				usage,
				quota,
				bookmarks,
				history,
				notifications,
				library,
				covers,
				activity
			};
			try {
				const sc = await getSourceCacheStats();
				sourceCacheStats = { count: sc.count, sources: sc.sources };
			} catch {
				sourceCacheStats = { count: 0, sources: 0 };
			}
		} catch (e: any) {
			storageErr = e?.message || 'Failed to read storage';
		} finally {
			storageBusy = false;
		}
	}

	function deleteIndexedDatabase(name: string): Promise<void> {
		return new Promise((resolve, reject) => {
			let settled = false;
			const finish = (error?: Error) => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timeout);
				if (error) reject(error);
				else resolve();
			};
			const request = indexedDB.deleteDatabase(name);
			const timeout = window.setTimeout(
				() => finish(new Error(`Deleting "${name}" was blocked by another open tab.`)),
				10_000
			);
			request.onsuccess = () => finish();
			request.onerror = () =>
				finish(request.error ?? new Error(`Failed to delete IndexedDB "${name}".`));
			request.onblocked = () => {
				storageMsg = `Waiting for other tabs to release IndexedDB "${name}"…`;
			};
		});
	}

	async function clearAllIndexedDB() {
		if (
			!confirm(
				'Delete every IndexedDB database for this site? This permanently removes bookmarks, history, offline chapters, download metadata, source cache, chat cache, and saved folder access. Files in your download folder and remote data are not deleted.'
			)
		) {
			return;
		}

		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			const knownDatabaseNames = [
				'mikoroku-db',
				'rokuyomu-source-cache',
				'rokuyomu-offline-chapters',
				'rokuyomu-forum-db',
				'rokuyomu-fs'
			];
			const canListDatabases = typeof indexedDB.databases === 'function';
			const databaseInfo = canListDatabases ? await indexedDB.databases() : [];
			const databaseNames = new Set(
				canListDatabases
					? databaseInfo.map((database) => database.name).filter((name): name is string => !!name)
					: knownDatabaseNames
			);

			const [offlineChapter, forum] = await Promise.all([
				import('$lib/utils/offlineChapter'),
				import('$lib/stores/forum')
			]);
			await Promise.all([
				closeAppDB(),
				closeSourceCacheDB(),
				offlineChapter.closeOfflineChapterDB(),
				forum.closeForumCacheDB()
			]);
			closeFsDbConnections();
			clearFsSession();
			await Promise.all([...databaseNames].map(deleteIndexedDatabase));

			folderStatus = 'unlinked';
			sourceCacheStats = { count: 0, sources: 0 };
			const estimate = await navigator.storage?.estimate?.();
			storageInfo = {
				usage: estimate?.usage ?? 0,
				quota: estimate?.quota ?? 0,
				bookmarks: 0,
				history: 0,
				notifications: 0,
				library: 0,
				covers: 0,
				activity: 0
			};
			storageMsg =
				databaseNames.size > 0
					? canListDatabases
						? `Deleted all ${databaseNames.size} IndexedDB database(s) for this site.`
						: 'Deleted known RokuYomu IndexedDB databases. This browser cannot list other database names.'
					: 'No IndexedDB databases were present; nothing needed deleting.';
		} catch (e) {
			storageErr = e instanceof Error ? e.message : 'Failed to delete IndexedDB data.';
		} finally {
			storageBusy = false;
		}
	}

	async function clearLibraryCovers() {
		if (!confirm('Clear all cached cover images in IndexedDB? Library titles stay; covers re-download when needed.')) {
			return;
		}
		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			const db = await getDB();
			await db.clear('libraryCovers');
			storageMsg = 'Cover cache cleared.';
			await refreshStorage();
		} catch (e: any) {
			storageErr = e?.message || 'Failed to clear covers';
		} finally {
			storageBusy = false;
		}
	}

	async function clearActivityOnly() {
		if (!confirm('Clear activity log (stats graph data, last 30 days)?')) return;
		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			await idbClearActivityLog();
			storageMsg = 'Activity log cleared.';
			await refreshStorage();
		} catch (e: any) {
			storageErr = e?.message || 'Failed to clear activity log';
		} finally {
			storageBusy = false;
		}
	}

	async function clearLibraryMeta() {
		if (
			!confirm(
				'Clear downloaded-title metadata in IndexedDB? Files in Rokuyomu/Download are NOT deleted. You can re-sync from bookmarks.'
			)
		) {
			return;
		}
		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			await idbClearLibrary();
			const db = await getDB();
			await db.clear('libraryCovers');
			storageMsg = 'Library metadata + cover cache cleared.';
			await refreshStorage();
		} catch (e: any) {
			storageErr = e?.message || 'Failed to clear library';
		} finally {
			storageBusy = false;
		}
	}

	async function clearReadingData() {
		if (
			!confirm(
				'Clear bookmarks, history, and notifications on this device? Permanent stats are kept. This cannot be undone.'
			)
		) {
			return;
		}
		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			await idbClearBookmarks();
			await idbClearHistory();
			await idbClearNotifications();
			storageMsg = 'Bookmarks, history, and notifications cleared.';
			await refreshStorage();
		} catch (e: any) {
			storageErr = e?.message || 'Failed to clear reading data';
		} finally {
			storageBusy = false;
		}
	}

	
	async function handleExportSourceCache() {
		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			const result = await exportSourceCacheToDisk();
			if (result.written === 0) {
				storageMsg =
					'No source cache entries yet. Browse some sources first, then export again.';
			} else {
				storageMsg = `Exported ${result.written} source cache file(s) → ${result.pathHint}`;
			}
			const sc = await getSourceCacheStats();
			sourceCacheStats = { count: sc.count, sources: sc.sources };
		} catch (e: any) {
			storageErr = e?.message || 'Export source cache failed';
		} finally {
			storageBusy = false;
		}
	}

	async function handleClearSourceCache() {
		if (!confirm('Clear all browse source JSON cache in this browser?')) return;
		storageBusy = true;
		storageMsg = '';
		storageErr = '';
		try {
			await clearSourceCache();
			sourceCacheStats = { count: 0, sources: 0 };
			storageMsg = 'Source JSON cache cleared.';
		} catch (e: any) {
			storageErr = e?.message || 'Failed to clear source cache';
		} finally {
			storageBusy = false;
		}
	}

	async function handleExport() {
		busy = true;
		msg = '';
		err = '';
		try {
			const b = await exportBackupToFile();
			msg = `Backup exported (${b.data.bookmarks.length} bookmarks, ${b.data.library.length} library, ${b.data.history.length} history).`;
		} catch (e: any) {
			err = e?.message || 'Export failed';
		} finally {
			busy = false;
		}
	}

	async function handleImportFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		if (
			!confirm(
				'Import will replace bookmarks, history, library meta, and notifications on this device. Continue?'
			)
		) {
			return;
		}
		busy = true;
		msg = '';
		err = '';
		lastCounts = null;
		try {
			const res = await importBackupFromFile(file);
			lastCounts = res.counts;
			msg = 'Backup imported. Reload the page to apply theme / preferred sources.';
			await refreshStorage();
		} catch (e: any) {
			err = e?.message || 'Import failed';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>Settings · Rokuyomu</title>
</svelte:head>

<div class="mx-auto max-w-2xl px-4 py-8">
	<div class="mb-8 flex items-center gap-3">
		<div
			class="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-600/15 text-violet-600 dark:text-violet-400"
		>
			<Settings class="h-5 w-5" />
		</div>
		<div>
			<h1 class="text-xl font-bold text-zinc-900 dark:text-zinc-100">Settings</h1>
			<p class="text-sm text-zinc-500">Appearance, NSFW, privacy, backup & data</p>
		</div>
	</div>

	<!-- Backup -->
	
	<!-- Theme & appearance -->
	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-4 flex items-center gap-2">
			<Palette class="h-4 w-4 text-violet-600 dark:text-violet-400" />
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Theme & appearance</h2>
		</div>

		<div class="mb-5">
			<p class="mb-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">Theme</p>
			<div class="mb-5 flex flex-wrap gap-2">
				{#each [
					{ id: 'dark' as ThemeMode, label: 'Dark', Icon: Moon },
					{ id: 'light' as ThemeMode, label: 'Light', Icon: Sun },
					{ id: 'system' as ThemeMode, label: 'System', Icon: Monitor }
				] as opt}
					<button
						type="button"
						onclick={() => updatePref('theme', opt.id)}
						class="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition
							{prefs.theme === opt.id
							? 'border-violet-500 bg-violet-600/15 text-violet-700 dark:text-violet-300'
							: 'border-zinc-300 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700'}"
					>
						<opt.Icon class="h-3.5 w-3.5" />
						{opt.label}
					</button>
				{/each}
			</div>

			<p class="mb-1 text-xs font-medium text-zinc-600 dark:text-zinc-400">Vocaloid theme</p>
			<p class="mb-3 text-[11px] text-zinc-500">Left = Light · Right = Dark</p>
			<div class="space-y-2">
				{#each [
					{ name: 'Miku', Icon: Mic2, light: 'miku-light' as ThemeMode, dark: 'miku' as ThemeMode, accent: '#00b7e0' },
					{ name: 'Luka', Icon: Music2, light: 'luka' as ThemeMode, dark: 'luka-dark' as ThemeMode, accent: '#ff7ccc' },
					{ name: 'Kagamine', Icon: Star, light: 'kagamine' as ThemeMode, dark: 'kagamine-dark' as ThemeMode, accent: '#f59e0b' },
					{ name: 'KAITO', Icon: Snowflake, light: 'kaito-light' as ThemeMode, dark: 'kaito' as ThemeMode, accent: '#3b82f6' },
					{ name: 'MEIKO', Icon: Flame, light: 'meiko-light' as ThemeMode, dark: 'meiko' as ThemeMode, accent: '#ef4444' },
					{ name: 'GUMI', Icon: Leaf, light: 'gumi-light' as ThemeMode, dark: 'gumi' as ThemeMode, accent: '#22c55e' }
				] as row}
					{@const activeLight = prefs.theme === row.light}
					{@const activeDark = prefs.theme === row.dark}
					{@const active = activeLight || activeDark}
					<div
						class="flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition
							{active
								? 'border-violet-500/60 bg-violet-600/10'
								: 'border-zinc-200 bg-zinc-50/80 dark:border-zinc-700 dark:bg-zinc-800/40'}"
					>
						<div class="flex min-w-0 items-center gap-2">
							<row.Icon class="h-4 w-4 shrink-0" style="color: {row.accent}" />
							<span class="truncate text-sm font-semibold text-zinc-800 dark:text-zinc-100">{row.name}</span>
						</div>
						<!-- switch: left Light, right Dark -->
						<div
							class="relative flex h-8 w-[7.5rem] shrink-0 items-center rounded-full border border-zinc-300 bg-zinc-200/80 p-0.5 dark:border-zinc-600 dark:bg-zinc-900/80"
							role="group"
							aria-label="{row.name} light/dark"
						>
							<button
								type="button"
								onclick={() => updatePref('theme', row.light)}
								class="z-10 flex h-full flex-1 items-center justify-center rounded-full text-[11px] font-bold transition
									{activeLight ? 'text-white' : 'text-zinc-600 dark:text-zinc-400'}"
							>
								Light
							</button>
							<button
								type="button"
								onclick={() => updatePref('theme', row.dark)}
								class="z-10 flex h-full flex-1 items-center justify-center rounded-full text-[11px] font-bold transition
									{activeDark ? 'text-white' : 'text-zinc-600 dark:text-zinc-400'}"
							>
								Dark
							</button>
							<!-- sliding pill -->
							<span
								class="pointer-events-none absolute top-0.5 bottom-0.5 w-[calc(50%-2px)] rounded-full shadow transition-all duration-200
									{activeDark ? 'left-[calc(50%+1px)]' : activeLight ? 'left-0.5' : 'left-0.5 opacity-40'}"
								style="background-color: {active ? row.accent : '#a1a1aa'}"
							></span>
						</div>
					</div>
				{/each}
			</div>
		</div>

		<div class="mb-5">
			<p class="mb-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">Homepage grid size</p>
			<div class="flex flex-wrap gap-2">
				{#each [
					{ id: 'compact' as GridSize, label: 'Compact' },
					{ id: 'comfortable' as GridSize, label: 'Comfortable' }
				] as opt}
					<button
						type="button"
						onclick={() => updatePref('gridSize', opt.id)}
						class="rounded-xl border px-3 py-2 text-xs font-semibold transition
							{prefs.gridSize === opt.id
							? 'border-violet-500 bg-violet-600/15 text-violet-700 dark:text-violet-300'
							: 'border-zinc-300 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700'}"
					>
						{opt.label}
					</button>
				{/each}
			</div>
			<p class="mt-1.5 text-[11px] text-zinc-500">
				Compact = more cards per row. Comfortable = larger cards.
			</p>
		</div>

		<div>
			<p class="mb-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">Hide badges</p>
			<div class="space-y-2">
				{#each [
					{ key: 'status' as const, label: 'Status (Ongoing / Completed / …)' },
					{ key: 'type' as const, label: 'Type (Manga / Manhwa / Doujin / …)' },
					{ key: 'source' as const, label: 'Source name' },
					{ key: 'chapter' as const, label: 'Chapter badge' }
				] as item}
					<label
						class="flex cursor-pointer items-center gap-3 text-sm text-zinc-800 dark:text-zinc-200"
					>
						<input
							type="checkbox"
							class="h-4 w-4 rounded border-zinc-400 text-violet-600 focus:ring-violet-500"
							checked={prefs.hideBadges[item.key]}
							onchange={(e) =>
								updateBadge(item.key, (e.currentTarget as HTMLInputElement).checked)}
						/>
						{item.label}
					</label>
				{/each}
			</div>
		</div>
	</section>

	<!-- NSFW -->
	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-4 flex items-center gap-2">
			<EyeOff class="h-4 w-4 text-rose-600 dark:text-rose-400" />
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">NSFW / adult content</h2>
		</div>

		<div class="mb-4 space-y-3">
			<label class="flex cursor-pointer items-center gap-3 text-sm text-zinc-800 dark:text-zinc-200">
				<input
					type="checkbox"
					class="h-4 w-4 rounded border-zinc-400 text-violet-600 focus:ring-violet-500"
					checked={prefs.hideR18Sources}
					onchange={(e) =>
						updatePref('hideR18Sources', (e.currentTarget as HTMLInputElement).checked)}
				/>
				Hide R18 sources from lists
			</label>
			<label class="flex cursor-pointer items-center gap-3 text-sm text-zinc-800 dark:text-zinc-200">
				<input
					type="checkbox"
					class="h-4 w-4 rounded border-zinc-400 text-violet-600 focus:ring-violet-500"
					checked={prefs.blurR18Covers}
					onchange={(e) =>
						updatePref('blurR18Covers', (e.currentTarget as HTMLInputElement).checked)}
				/>
				Blur R18 covers on homepage
			</label>
		</div>

		<div
			class="rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-800/50"
		>
			<p class="mb-2 text-xs text-zinc-500">
				Age confirmation status:
				<strong class="text-zinc-800 dark:text-zinc-200">
					{ageConfirmed ? 'Confirmed (18+)' : 'Not confirmed / reset'}
				</strong>
			</p>
			<button
				type="button"
				onclick={resetAgeGate}
				class="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
			>
				Reset age gate (ask again)
			</button>
		</div>
	</section>

	<!-- Download destination -->
	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-4 flex items-center gap-2">
			<HardDrive class="h-4 w-4 text-violet-600 dark:text-violet-400" />
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Download</h2>
		</div>

		<!-- 1) Destination -->
		<p class="mb-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">Save destination</p>
		<p class="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
			Default is <strong class="text-zinc-700 dark:text-zinc-300">Local folder</strong>
			(Rokuyomu/Download/…). Folder access is optional; connect or restore it below. If you skip it,
			chapters remain available in the app's offline storage.
		</p>

		{#if !supportsFileSystemAccess()}
			<p
				class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
			>
				This browser does not support folder access. Selecting Local folder cannot save directly
				into a device folder here: manual manga downloads fall back to ZIP, while auto-downloads
				stay in the app's offline browser storage.
			</p>
		{/if}

		<div
			class="flex flex-col gap-2 sm:flex-row sm:gap-3"
			role="radiogroup"
			aria-label="Download destination"
		>
			<label
				class="relative flex flex-1 cursor-pointer items-start gap-3 rounded-xl border-2 px-4 py-3 transition
					{currentDownloadMode() === 'disk'
					? 'border-violet-500 bg-violet-50 shadow-sm dark:border-violet-400 dark:bg-violet-500/20'
					: 'border-zinc-200 bg-zinc-50 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900/50 dark:hover:border-zinc-500'}"
			>
				<input
					type="radio"
					name="downloadMode"
					value="disk"
					class="mt-1 h-4 w-4 shrink-0 accent-violet-600"
					checked={currentDownloadMode() === 'disk'}
					onchange={() => setDownloadMode('disk')}
				/>
				<span class="flex flex-col gap-0.5">
					<span
						class="text-sm font-semibold {currentDownloadMode() === 'disk'
							? 'text-violet-800 dark:text-violet-100'
							: 'text-zinc-800 dark:text-zinc-200'}"
					>
						Local folder
						{#if currentDownloadMode() === 'disk'}
							<span class="ml-1 text-[10px] font-bold uppercase tracking-wide text-violet-600 dark:text-violet-300"
								>● active</span
							>
						{/if}
					</span>
					<span class="text-[11px] text-zinc-500 dark:text-zinc-400"
						>Save into Rokuyomu/Download (default)</span
					>
				</span>
			</label>

			<label
				class="relative flex flex-1 cursor-pointer items-start gap-3 rounded-xl border-2 px-4 py-3 transition
					{currentDownloadMode() === 'zip'
					? 'border-violet-500 bg-violet-50 shadow-sm dark:border-violet-400 dark:bg-violet-500/20'
					: 'border-zinc-200 bg-zinc-50 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900/50 dark:hover:border-zinc-500'}"
			>
				<input
					type="radio"
					name="downloadMode"
					value="zip"
					class="mt-1 h-4 w-4 shrink-0 accent-violet-600"
					checked={currentDownloadMode() === 'zip'}
					onchange={() => setDownloadMode('zip')}
				/>
				<span class="flex flex-col gap-0.5">
					<span
						class="text-sm font-semibold {currentDownloadMode() === 'zip'
							? 'text-violet-800 dark:text-violet-100'
							: 'text-zinc-800 dark:text-zinc-200'}"
					>
						Browser download
						{#if currentDownloadMode() === 'zip'}
							<span class="ml-1 text-[10px] font-bold uppercase tracking-wide text-violet-600 dark:text-violet-300"
								>● active</span
							>
						{/if}
					</span>
					<span class="text-[11px] text-zinc-500 dark:text-zinc-400"
						>ZIP for manga · PDF/EPUB for novel</span
					>
				</span>
			</label>
		</div>

		<div class="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-900/50">
			<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div>
					<p class="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Device folder</p>
					<p class="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
						{#if folderStatus === 'connected'}
							Folder connected. Offline chapters are also saved in the app.
						{:else if folderStatus === 'permission-needed'}
							Folder linked, but browser permission needs to be granted again.
						{:else if folderStatus === 'unsupported'}
							Not supported by this browser. Use app offline storage or browser downloads.
						{:else}
							No device folder connected. You can still read saved chapters offline in the app.
						{/if}
					</p>
				</div>
				{#if folderStatus !== 'unsupported'}
					<button
						type="button"
						onclick={handleFolderAccess}
						disabled={folderBusy}
						class="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50 dark:border-violet-700 dark:bg-violet-950/40 dark:text-violet-200 dark:hover:bg-violet-900/60"
					>
						<HardDrive class="h-3.5 w-3.5" />
						{folderBusy
							? 'Please wait…'
							: folderStatus === 'permission-needed'
								? 'Grant access'
								: folderStatus === 'connected'
									? 'Change folder'
									: 'Connect folder'}
					</button>
				{/if}
			</div>
		</div>

		<!-- 2) Novel format (separate from manga ZIP) -->
		<p class="mb-2 mt-5 text-xs font-medium text-zinc-600 dark:text-zinc-400">Novel file format</p>
		<p class="mb-3 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
			For <strong class="text-zinc-700 dark:text-zinc-300">novel</strong> chapters only.
			Manga always uses image folders (Local folder) or <strong class="text-zinc-700 dark:text-zinc-300">ZIP</strong> (browser download).
			Default novel format is <strong class="text-zinc-700 dark:text-zinc-300">PDF</strong>.
		</p>
		<div class="flex flex-col gap-2 sm:flex-row sm:gap-3" role="radiogroup" aria-label="Novel file format">
			<label
				class="relative flex flex-1 cursor-pointer items-start gap-3 rounded-xl border-2 px-4 py-3 transition
					{(prefs.novelDownloadFormat || 'pdf') === 'pdf'
						? 'border-violet-500 bg-violet-50 shadow-sm dark:border-violet-400 dark:bg-violet-500/20'
						: 'border-zinc-200 bg-zinc-50 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900/50 dark:hover:border-zinc-500'}"
			>
				<input
					type="radio"
					name="novelDownloadFormat"
					value="pdf"
					class="mt-1 h-4 w-4 shrink-0 accent-violet-600"
					checked={(prefs.novelDownloadFormat || 'pdf') === 'pdf'}
					onchange={() => {
						prefs = setPreferences({ novelDownloadFormat: 'pdf' });
						storageMsg = 'Novel format: PDF';
						setTimeout(() => (storageMsg = ''), 2000);
					}}
				/>
				<span class="flex flex-col gap-0.5">
					<span
						class="text-sm font-semibold {(prefs.novelDownloadFormat || 'pdf') === 'pdf'
							? 'text-violet-800 dark:text-violet-100'
							: 'text-zinc-800 dark:text-zinc-200'}"
					>
						PDF
						{#if (prefs.novelDownloadFormat || 'pdf') === 'pdf'}
							<span class="ml-1 text-[10px] font-bold uppercase tracking-wide text-violet-600 dark:text-violet-300"
								>● default</span
							>
						{/if}
					</span>
					<span class="text-[11px] text-zinc-500 dark:text-zinc-400">Novel only · portable document</span>
				</span>
			</label>
			<label
				class="relative flex flex-1 cursor-pointer items-start gap-3 rounded-xl border-2 px-4 py-3 transition
					{prefs.novelDownloadFormat === 'epub'
						? 'border-violet-500 bg-violet-50 shadow-sm dark:border-violet-400 dark:bg-violet-500/20'
						: 'border-zinc-200 bg-zinc-50 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900/50 dark:hover:border-zinc-500'}"
			>
				<input
					type="radio"
					name="novelDownloadFormat"
					value="epub"
					class="mt-1 h-4 w-4 shrink-0 accent-violet-600"
					checked={prefs.novelDownloadFormat === 'epub'}
					onchange={() => {
						prefs = setPreferences({ novelDownloadFormat: 'epub' });
						storageMsg = 'Novel format: EPUB';
						setTimeout(() => (storageMsg = ''), 2000);
					}}
				/>
				<span class="flex flex-col gap-0.5">
					<span
						class="text-sm font-semibold {prefs.novelDownloadFormat === 'epub'
							? 'text-violet-800 dark:text-violet-100'
							: 'text-zinc-800 dark:text-zinc-200'}"
					>
						EPUB
						{#if prefs.novelDownloadFormat === 'epub'}
							<span class="ml-1 text-[10px] font-bold uppercase tracking-wide text-violet-600 dark:text-violet-300"
								>● active</span
							>
						{/if}
					</span>
					<span class="text-[11px] text-zinc-500 dark:text-zinc-400">Novel only · e-reader book file</span>
				</span>
			</label>
		</div>

		<!-- 3) Auto-download at bottom, separate -->
		<label
			class="mt-5 flex cursor-pointer items-start gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-700 dark:bg-zinc-900/50"
		>
			<input
				type="checkbox"
				class="mt-1 h-4 w-4 shrink-0 rounded border-zinc-400 text-violet-600 accent-violet-600 focus:ring-violet-500"
				checked={prefs.autoDownloadOnRead}
				onchange={(e) => {
					const on = (e.currentTarget as HTMLInputElement).checked;
					prefs = setPreferences({ autoDownloadOnRead: on });
					storageMsg = on
						? 'Auto-download on: chapters save for offline reading'
						: 'Auto-download off';
					setTimeout(() => (storageMsg = ''), 2500);
				}}
			/>
			<span class="flex flex-col gap-0.5">
				<span class="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
					Auto-download while reading
				</span>
				<span class="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
					Save chapters to the app's offline browser storage when you open them in the reader (no
					Download button needed). A device-folder copy is only possible when this browser supports
					folder access and its permission remains active. Does not trigger ZIP / PDF / EPUB browser
					downloads. Connecting a device folder is optional; manage it above.
				</span>
			</span>
		</label>
	</section>

	<!-- Privacy -->
	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-4 flex items-center gap-2">
			<Shield class="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Privacy</h2>
		</div>

		<div class="mb-4 space-y-3">
			<label class="flex cursor-pointer items-center gap-3 text-sm text-zinc-800 dark:text-zinc-200">
				<input
					type="checkbox"
					class="h-4 w-4 rounded border-zinc-400 text-violet-600 focus:ring-violet-500"
					checked={prefs.dontSaveHistory}
					onchange={(e) =>
						updatePref('dontSaveHistory', (e.currentTarget as HTMLInputElement).checked)}
				/>
				Don't save reading history
			</label>
			<label class="flex cursor-pointer items-center gap-3 text-sm text-zinc-800 dark:text-zinc-200">
				<input
					type="checkbox"
					class="h-4 w-4 rounded border-zinc-400 text-violet-600 focus:ring-violet-500"
					checked={prefs.incognitoSession}
					onchange={(e) =>
						updatePref('incognitoSession', (e.currentTarget as HTMLInputElement).checked)}
				/>
				Incognito session (history is not written during this session)
			</label>
		</div>

		<div class="mb-2">
			<p class="mb-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">
				Auto-clear history after
			</p>
			<div class="flex flex-wrap items-center gap-2">
				<select
					class="rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
					value={String(prefs.autoClearHistoryDays)}
					onchange={(e) =>
						updatePref(
							'autoClearHistoryDays',
							parseInt((e.currentTarget as HTMLSelectElement).value, 10) || 0
						)}
				>
					<option value="0">Off</option>
					<option value="7">7 days</option>
					<option value="14">14 days</option>
					<option value="30">30 days</option>
					<option value="90">90 days</option>
				</select>
				<button
					type="button"
					onclick={clearHistoryNow}
					class="rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
				>
					Clear history now
				</button>
			</div>
		</div>
	</section>

<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-3 flex items-center gap-2">
			<HardDrive class="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Backup & restore</h2>
		</div>
		<p class="mb-4 text-xs leading-relaxed text-zinc-500">
			Export bookmarks, reading history, downloaded-title metadata, notifications, XP stats, and local
			preferences (theme, preferred sources, novel reader settings) as a JSON file. Offline chapter
			<strong>images/text blobs are not included</strong> — re-download chapters after import if
			needed. Your disk folder <code class="text-[11px]">Rokuyomu/Download</code> is separate.
		</p>

		<div class="flex flex-wrap gap-2">
			<button
				type="button"
				disabled={busy}
				onclick={handleExport}
				class="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
			>
				<Download class="h-4 w-4" />
				Export backup
			</button>
			<button
				type="button"
				disabled={busy}
				onclick={() => fileInput?.click()}
				class="inline-flex items-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-2.5 text-sm font-semibold text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
			>
				<Upload class="h-4 w-4" />
				Import backup
			</button>
			<input
				bind:this={fileInput}
				type="file"
				accept="application/json,.json"
				class="hidden"
				onchange={handleImportFile}
			/>
		</div>

		<div
			class="mt-6 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/80 p-4 dark:border-zinc-700 dark:bg-zinc-900/60"
		>
			<p class="mb-1 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
				Source browse cache (IndexedDB)
			</p>
			<p class="mb-3 text-[11px] leading-relaxed text-zinc-500">
				List JSON per source (latest / search) kept in the browser to reduce Worker CPU. Export
				writes files under <code class="text-[10px]">Rokuyomu/Cache/sources/</code> (Chrome /
				Edge; may ask for folder access).
			</p>
			{#if sourceCacheStats}
				<p class="mb-3 text-[11px] text-zinc-600 dark:text-zinc-400">
					Cached: <strong>{sourceCacheStats.count}</strong> entries ·
					<strong>{sourceCacheStats.sources}</strong> source(s)
				</p>
			{/if}
			<div class="flex flex-wrap gap-2">
				<button
					type="button"
					disabled={storageBusy}
					onclick={handleExportSourceCache}
					class="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-50"
				>
					<Download class="h-3.5 w-3.5" />
					Export cache to folder
				</button>
				<button
					type="button"
					disabled={storageBusy}
					onclick={handleClearSourceCache}
					class="inline-flex items-center gap-2 rounded-xl border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
				>
					Clear source cache
				</button>
			</div>
		</div>

		{#if msg}
			<p
				class="mt-3 flex items-start gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
			>
				<Check class="mt-0.5 h-3.5 w-3.5 shrink-0" />
				{msg}
			</p>
		{/if}
		{#if err}
			<p
				class="mt-3 flex items-start gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
			>
				<AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
				{err}
			</p>
		{/if}
		{#if lastCounts}
			<ul class="mt-2 grid grid-cols-2 gap-1 text-[11px] text-zinc-500">
				{#each Object.entries(lastCounts) as [k, v]}
					<li>{k}: <strong class="text-zinc-800 dark:text-zinc-200">{v}</strong></li>
				{/each}
			</ul>
		{/if}
	</section>

	<!-- Source preferences shortcut -->
	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-2 flex items-center gap-2">
			<SlidersHorizontal class="h-4 w-4 text-violet-600 dark:text-violet-400" />
			<h2 class="text-sm font-semibold">Source preferences</h2>
		</div>
		<p class="mb-3 text-xs text-zinc-500">
			Choose preferred comic/novel sources (homepage priority). Moved to its own page.
		</p>
		<a
			href="/source-preferences"
			class="inline-flex text-sm font-medium text-violet-600 hover:underline dark:text-violet-400"
		>
			Open Source Preferences →
		</a>
	</section>

	<!-- Data & storage (active) -->
	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-3 flex items-center justify-between gap-2">
			<div class="flex items-center gap-2">
				<Database class="h-4 w-4 text-sky-600 dark:text-sky-400" />
				<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Data & storage</h2>
			</div>
			<button
				type="button"
				disabled={storageBusy}
				onclick={refreshStorage}
				class="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
			>
				<RefreshCw class="h-3 w-3 {storageBusy ? 'animate-spin' : ''}" />
				Refresh
			</button>
		</div>
		<p class="mb-4 text-xs leading-relaxed text-zinc-500">
			Browser storage estimate and IndexedDB counts. Disk folder
			<code class="text-[11px]">Rokuyomu/Download</code> (File System Access) is separate and not cleared here.
		</p>

		{#if storageInfo}
			<div class="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
				<div class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
					<p class="text-[10px] font-medium uppercase tracking-wide text-zinc-500">Used</p>
					<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{formatBytes(storageInfo.usage)}</p>
				</div>
				<div class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
					<p class="text-[10px] font-medium uppercase tracking-wide text-zinc-500">Quota</p>
					<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{formatBytes(storageInfo.quota)}</p>
				</div>
				<div class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
					<p class="text-[10px] font-medium uppercase tracking-wide text-zinc-500">Library</p>
					<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{storageInfo.library} titles</p>
				</div>
				<div class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
					<p class="text-[10px] font-medium uppercase tracking-wide text-zinc-500">Covers</p>
					<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{storageInfo.covers}</p>
				</div>
				<div class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
					<p class="text-[10px] font-medium uppercase tracking-wide text-zinc-500">Bookmarks</p>
					<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{storageInfo.bookmarks}</p>
				</div>
				<div class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
					<p class="text-[10px] font-medium uppercase tracking-wide text-zinc-500">History</p>
					<p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{storageInfo.history}</p>
				</div>
			</div>
			<p class="mb-4 text-[11px] text-zinc-500">
				Notifications: {storageInfo.notifications} · Activity log: {storageInfo.activity}
			</p>
		{:else if storageBusy}
			<p class="mb-4 text-xs text-zinc-500">Loading storage info…</p>
		{/if}

		<div class="flex flex-col gap-2">
			<button
				type="button"
				disabled={storageBusy}
				onclick={clearLibraryCovers}
				class="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-2.5 text-sm font-semibold text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
			>
				<Trash2 class="h-4 w-4" />
				Clear cover cache
			</button>
			<button
				type="button"
				disabled={storageBusy}
				onclick={clearActivityOnly}
				class="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-2.5 text-sm font-semibold text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
			>
				<Trash2 class="h-4 w-4" />
				Clear activity log
			</button>
			<button
				type="button"
				disabled={storageBusy}
				onclick={clearLibraryMeta}
				class="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300/80 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-950/70"
			>
				<Trash2 class="h-4 w-4" />
				Clear download metadata
			</button>
			<button
				type="button"
				disabled={storageBusy}
				onclick={clearReadingData}
				class="inline-flex items-center justify-center gap-2 rounded-xl border border-red-300/80 bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-800 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-800/50 dark:bg-red-950/40 dark:text-red-200 dark:hover:bg-red-950/70"
			>
				<Trash2 class="h-4 w-4" />
				Clear bookmarks, history & notifications
			</button>
			<button
				type="button"
				disabled={storageBusy}
				onclick={clearAllIndexedDB}
				class="inline-flex items-center justify-center gap-2 rounded-xl border border-red-500/80 bg-red-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-red-700 disabled:opacity-50"
			>
				<Trash2 class="h-4 w-4" />
				Delete all IndexedDB data
			</button>
		</div>

		{#if storageMsg}
			<p
				class="mt-3 flex items-start gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
			>
				<Check class="mt-0.5 h-3.5 w-3.5 shrink-0" />
				{storageMsg}
			</p>
		{/if}
		{#if storageErr}
			<p
				class="mt-3 flex items-start gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
			>
				<AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
				{storageErr}
			</p>
		{/if}
	</section>

	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-4 flex items-center gap-2">
			<Settings class="h-4 w-4 text-violet-600 dark:text-violet-400" />
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Reader defaults</h2>
		</div>
		<div class="space-y-4">
			<label class="block">
				<span class="mb-1.5 block text-sm font-medium text-zinc-800 dark:text-zinc-200">
					Default manga reader mode
				</span>
				<select
					class="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-violet-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
					value={prefs.mangaReaderMode}
					onchange={(e) => updateMangaReaderMode((e.currentTarget as HTMLSelectElement).value)}
				>
					<option value="webtoon">Webtoon (vertical scroll)</option>
					<option value="page">Page (right-to-left)</option>
					<option value="ltr">LTR (left-to-right)</option>
				</select>
			</label>
			<label class="flex cursor-pointer items-start gap-3 text-sm text-zinc-800 dark:text-zinc-200">
				<input
					type="checkbox"
					class="mt-0.5 h-4 w-4 rounded border-zinc-400 text-violet-600 focus:ring-violet-500"
					checked={prefs.mangaDataSaver}
					onchange={(e) =>
						updatePref('mangaDataSaver', (e.currentTarget as HTMLInputElement).checked)}
				/>
				<span class="flex flex-col gap-0.5">
					<span class="font-medium">Start with Data Saver enabled</span>
					<span class="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
						Use reduced image quality by default when opening manga chapters.
					</span>
				</span>
			</label>
		</div>
	</section>

	<section
		class="mb-6 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/40"
	>
		<div class="mb-3">
			<h2 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Reset settings</h2>
			<p class="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
				Restore appearance, reader, privacy, and other preferences to their defaults. Your library,
				history, and downloaded chapters will not be deleted.
			</p>
		</div>
		<button
			type="button"
			onclick={resetAllSettings}
			class="inline-flex items-center gap-2 rounded-xl border border-red-300 bg-white px-3 py-2 text-xs font-semibold text-red-700 transition hover:bg-red-50 dark:border-red-900/70 dark:bg-zinc-900 dark:text-red-300 dark:hover:bg-red-950/40"
		>
			<RotateCcw class="h-3.5 w-3.5" />
			Reset all settings
		</button>
	</section>
</div>
