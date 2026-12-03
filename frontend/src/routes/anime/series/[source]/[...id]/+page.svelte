<script lang="ts">
	import type { PageData } from './$types';
	import { onMount } from 'svelte';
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
		Clapperboard,
		Clock3,
		ExternalLink,
		Factory,
		Languages,
		LayoutGrid,
		ListVideo,
		List,
		Loader2,
		Play,
		Rows3,
		Share2,
		Star
	} from 'lucide-svelte';
	import { toggleBookmark, isBookmarked } from '$lib/stores/bookmark.svelte';
	import { toggleNotification, isNotified } from '$lib/stores/notification.svelte';
	import coverNotFound from '$lib/assets/cover not found.jpg';
	import type { AnimeEpisode, AnimeStreamSource } from '$lib/server/sources/types-anime';

	const { data }: { data: PageData } = $props();

	let selectedEpisode = $state<AnimeEpisode | null>(null);
	let streams = $state<AnimeStreamSource[]>([]);
	let activeStream = $state<AnimeStreamSource | null>(null);
	let streamsLoading = $state(false);
	let streamsError = $state('');
	let streamRequest = 0;
	let bookmarked = $state(false);
	let notified = $state(false);
	let shareCopied = $state(false);
	let shareError = $state('');
	let sortNewest = $state(true);
	let viewMode = $state<'grid-text' | 'grid-thumb' | 'list'>('grid-text');
	let showAllGenres = $state(false);

	const sortedEpisodes = $derived(
		[...data.anime.episodes].sort((left, right) =>
			sortNewest ? right.number - left.number : left.number - right.number
		)
	);
	const visibleGenres = $derived(showAllGenres ? data.anime.genres : data.anime.genres.slice(0, 8));
	const firstEpisode = $derived(
		[...data.anime.episodes].sort((left, right) => left.number - right.number)[0] || null
	);
	const latestEpisode = $derived(
		[...data.anime.episodes].sort((left, right) => right.number - left.number)[0] || null
	);

	onMount(() => {
		bookmarked = isBookmarked(data.anime.id, data.source);
		notified = isNotified(data.anime.id, data.source);

		const updateActions = () => {
			bookmarked = isBookmarked(data.anime.id, data.source);
			notified = isNotified(data.anime.id, data.source);
		};
		window.addEventListener('bookmarks-changed', updateActions);
		window.addEventListener('notifications-changed', updateActions);
		return () => {
			window.removeEventListener('bookmarks-changed', updateActions);
			window.removeEventListener('notifications-changed', updateActions);
		};
	});

	function proxyImage(url: string, width = 300, height = 450): string {
		if (!url) return '';
		return `/api/proxy?${new URLSearchParams({
			url,
			source: data.source,
			w: String(width),
			h: String(height)
		})}`;
	}

	function onCoverError(event: Event) {
		const image = event.currentTarget as HTMLImageElement;
		if (image.dataset.fallback === '1') {
			image.src = coverNotFound;
			return;
		}
		image.dataset.fallback = '1';
		image.src = coverNotFound;
	}

	async function selectEpisode(episode: AnimeEpisode) {
		selectedEpisode = episode;
		streams = [];
		activeStream = null;
		streamsError = '';
		streamsLoading = true;
		const request = ++streamRequest;

		try {
			const params = new URLSearchParams({ source: data.source, id: episode.id });
			const response = await fetch(`/api/anime/episode-streams?${params}`);
			const result = (await response.json()) as {
				streams?: AnimeStreamSource[];
				error?: string;
			};
			if (!response.ok) {
				throw new Error(result.error || `Unable to load episode streams (${response.status}).`);
			}
			if (request !== streamRequest) return;
			streams = Array.isArray(result.streams) ? result.streams : [];
			activeStream = streams[0] || null;
			if (!streams.length) streamsError = 'No streams were found for this episode.';
		} catch (error) {
			if (request !== streamRequest) return;
			console.error(`[Anime Episode] ${data.source}${episode.id} failed:`, error);
			streamsError = error instanceof Error ? error.message : 'Unable to load episode streams.';
		} finally {
			if (request === streamRequest) streamsLoading = false;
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

<div class="detail-container relative min-h-screen w-full overflow-hidden">
	{#if data.anime.cover}
		<div
			class="detail-bg pointer-events-none absolute inset-0 scale-[1.15] bg-cover bg-center"
			style="background-image: url('{proxyImage(data.anime.cover, 120, 180)}');"
		></div>
		<div class="detail-overlay absolute inset-0"></div>
		<div
			class="detail-bg-bottom-gradient pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-[45%]"
		></div>
	{/if}

	<div class="relative z-10 p-[18px_14px_14px] md:p-[28px_24px_20px] lg:p-[32px_28px_24px]">
		<div class="grid gap-3 md:grid-cols-[260px_minmax(0,1fr)] md:gap-6">
			<aside class="flex min-w-0 flex-col gap-3">
				<div
					class="mx-auto aspect-[2/3] w-full max-w-[220px] overflow-hidden rounded-xl bg-zinc-900 shadow-2xl ring-1 ring-white/15 md:mx-0 md:max-w-none"
				>
					<img
						src={data.anime.cover ? proxyImage(data.anime.cover) : coverNotFound}
						data-original={data.anime.cover}
						alt="{data.anime.title} cover"
						class="h-full w-full object-cover"
						onerror={onCoverError}
					/>
				</div>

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

				<section class="detail-card rounded-[14px] border p-4 md:p-5">
					<h2 class="detail-title mb-3 text-lg font-semibold">Synopsis</h2>
					{#if data.anime.description}
						<p class="detail-value whitespace-pre-line text-[13px] leading-relaxed">
							{data.anime.description}
						</p>
					{:else}
						<p class="detail-muted text-sm">No synopsis available.</p>
					{/if}
				</section>
			</aside>

			<div class="min-w-0">
				<div class="mb-3">
					<h1 class="detail-title text-xl leading-tight font-bold md:text-3xl">
						{data.anime.title}
					</h1>
					<div class="detail-divider my-2 h-px w-full rounded-sm"></div>
				</div>

				<div class="mb-3 grid gap-2 sm:grid-cols-2">
					<div class="series-reading-actions">
						<button type="button" onclick={() => startEpisode(firstEpisode)}>Start Episode 1</button
						>
						<span aria-hidden="true"></span>
						<button type="button" onclick={() => startEpisode(latestEpisode)}>Start Latest</button>
					</div>
					<div class="series-action-group">
						<button type="button" onclick={toggleLibrary} aria-pressed={bookmarked}>
							{#if bookmarked}<Check class="h-3.5 w-3.5" />{:else}<Bookmark
									class="h-3.5 w-3.5"
								/>{/if}
							<span>{bookmarked ? 'Added to Library' : 'Add to Library'}</span>
						</button>
						<span aria-hidden="true"></span>
						<button type="button" onclick={toggleFollow} aria-pressed={notified}>
							{#if notified}<Bell class="h-3.5 w-3.5" />{:else}<BellOff class="h-3.5 w-3.5" />{/if}
							<span>{notified ? 'Following' : 'Follow'}</span>
						</button>
						<span aria-hidden="true"></span>
						<button type="button" onclick={shareSeries} title={shareError || 'Share'}>
							<Share2 class="h-3.5 w-3.5" />
							<span>{shareError || (shareCopied ? 'Link copied' : 'Share')}</span>
						</button>
					</div>
				</div>

				{#if data.anime.genres.length > 0}
					<div class="series-genres mb-4 flex flex-wrap items-center gap-2">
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
					<section class="mb-4 rounded-xl border border-white/15 bg-black/40 p-3 md:p-4">
						<div class="mb-3 flex flex-wrap items-center justify-between gap-2">
							<h2 class="detail-title font-semibold">{selectedEpisode.title}</h2>
							<button
								type="button"
								onclick={() => {
									selectedEpisode = null;
									activeStream = null;
									streams = [];
									streamRequest++;
								}}
								class="detail-muted text-xs hover:text-white"
							>
								Close player
							</button>
						</div>
						{#if streamsLoading}
							<div
								class="flex aspect-video items-center justify-center gap-2 text-sm text-zinc-400"
							>
								<Loader2 class="h-5 w-5 animate-spin" /> Loading episode streams…
							</div>
						{:else if streamsError}
							<p class="py-8 text-center text-sm text-red-400">{streamsError}</p>
						{:else if activeStream}
							<div class="mb-3 flex flex-wrap gap-2">
								{#each streams as stream, index (`${stream.url}-${index}`)}
									<button
										type="button"
										onclick={() => (activeStream = stream)}
										class="rounded-lg border px-3 py-2 text-xs transition"
										class:stream-active={activeStream.url === stream.url}
									>
										{stream.label} · {stream.type.toUpperCase()}
									</button>
								{/each}
							</div>
							{#if activeStream.type === 'embed'}
								<iframe
									src={activeStream.url}
									title={`${selectedEpisode.title} - ${activeStream.label}`}
									class="aspect-video w-full rounded-lg bg-black"
									allow="autoplay; fullscreen; picture-in-picture"
									allowfullscreen
								></iframe>
							{:else}
								<!-- svelte-ignore a11y_media_has_caption -->
								<video
									src={activeStream.url}
									controls
									playsinline
									class="aspect-video w-full rounded-lg bg-black"
								></video>
								<a
									href={activeStream.url}
									target="_blank"
									rel="noreferrer"
									class="mt-2 inline-flex items-center gap-2 text-xs text-[var(--accent)] hover:brightness-125"
								>
									<ExternalLink class="h-3.5 w-3.5" /> Open stream in new tab
								</a>
							{/if}
						{/if}
					</section>
				{/if}

				<section id="anime-episodes" class="min-w-0">
					<div class="series-tabs mb-2 flex items-center border-b">
						<h2 class="series-tab series-tab-active px-4 py-3 text-sm font-semibold">
							Episodes <span class="ml-1 opacity-65">({sortedEpisodes.length})</span>
						</h2>
					</div>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span class="detail-muted text-xs">{sortedEpisodes.length} episodes available</span>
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
								onclick={() => (viewMode = 'grid-text')}
								title="Text grid"
								aria-label="Text grid"
							>
								<Rows3 class="h-4 w-4" />
							</button>
							<button
								type="button"
								class="detail-view-btn flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border"
								class:detail-view-active={viewMode === 'grid-thumb'}
								onclick={() => (viewMode = 'grid-thumb')}
								title="Thumbnail grid"
								aria-label="Thumbnail grid"
							>
								<LayoutGrid class="h-4 w-4" />
							</button>
							<button
								type="button"
								class="detail-view-btn flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border"
								class:detail-view-active={viewMode === 'list'}
								onclick={() => (viewMode = 'list')}
								title="List view"
								aria-label="List view"
							>
								<List class="h-4 w-4" />
							</button>
						</div>
					</div>

					{#if sortedEpisodes.length === 0}
						<p class="detail-muted py-12 text-center text-sm">No episode yet</p>
					{:else}
						<div
							class="series-episode-scroll mt-3"
							class:episode-list={viewMode === 'list'}
							class:episode-thumbs={viewMode === 'grid-thumb'}
						>
							{#each sortedEpisodes as episode (`${episode.id}-${episode.number}`)}
								<button
									type="button"
									onclick={() => selectEpisode(episode)}
									class="detail-chapter-text episode-card group relative flex min-h-[60px] min-w-0 flex-col justify-center rounded-[10px] border px-3 py-3 pr-9 text-left hover:border-blue-500/40"
									class:episode-card-active={selectedEpisode?.id === episode.id}
								>
									<Play
										class="absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-[var(--accent)] transition group-hover:scale-110"
									/>
									<span class="detail-title line-clamp-2 text-[12px] leading-tight font-bold">
										{episode.title || `Episode ${episode.number}`}
									</span>
									<span class="detail-muted mt-1 text-[10px]">
										Episode {episode.number}{episode.date ? ` · ${episode.date}` : ''}
									</span>
								</button>
							{/each}
						</div>
					{/if}
				</section>
			</div>
		</div>
	</div>
</div>

<style>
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
	.series-genres button:hover {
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
	:global(html.light) .series-genres button:hover {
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
		background: rgba(0, 0, 0, 0.2);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f4f4f5;
	}
	.episode-card-active {
		border-color: color-mix(in srgb, var(--accent) 70%, white);
		background: color-mix(in srgb, var(--accent) 15%, transparent);
	}
	.episode-list {
		grid-template-columns: minmax(0, 1fr);
	}
	.episode-thumbs {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	.episode-thumbs .episode-card {
		aspect-ratio: 1;
		align-items: flex-start;
		justify-content: flex-end;
		padding: 0.5rem;
		background: linear-gradient(to top, rgba(0, 0, 0, 0.88), rgba(0, 0, 0, 0.15));
	}
	.episode-thumbs .episode-card > :global(svg) {
		top: 0.5rem;
		right: 0.5rem;
		transform: none;
	}
	.stream-active {
		border-color: #0ea5e9;
		background: rgba(14, 165, 233, 0.15);
		color: #bae6fd;
	}
	:global(html.light) .detail-container {
		background: rgba(255, 255, 255, 0.74);
		color: #050000;
	}
	:global(html.light) .detail-bg {
		opacity: 0.22;
	}
	:global(html.light) .detail-overlay {
		background: rgba(126, 125, 125, 0.103);
	}
	:global(html.light) .detail-title {
		color: #111;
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
	:global(html.light) .episode-card {
		background: rgba(255, 255, 255, 0.35);
		border-color: rgba(0, 0, 0, 0.14);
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
</style>
