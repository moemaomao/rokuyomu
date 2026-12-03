<script lang="ts">
	import type { PageData } from './$types';
	import { ArrowLeft, ExternalLink, Loader2, Play } from 'lucide-svelte';
	import type { AnimeEpisode, AnimeStreamSource } from '$lib/server/sources/types-anime';

	const { data }: { data: PageData } = $props();
	const episodes = $derived(
		[...data.anime.episodes].sort((left, right) => right.number - left.number)
	);

	let selectedEpisode = $state<AnimeEpisode | null>(null);
	let streams = $state<AnimeStreamSource[]>([]);
	let activeStream = $state<AnimeStreamSource | null>(null);
	let streamsLoading = $state(false);
	let streamsError = $state('');
	let streamRequest = 0;

	async function selectEpisode(episode: AnimeEpisode) {
		selectedEpisode = episode;
		streams = [];
		activeStream = null;
		streamsError = '';
		streamsLoading = true;
		const request = ++streamRequest;

		try {
			const params = new URLSearchParams({
				source: data.source,
				id: episode.id
			});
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
			if (streams.length === 0) streamsError = 'No streams were found for this episode.';
		} catch (err) {
			if (request !== streamRequest) return;
			console.error(`[Anime Episode] ${data.source}${episode.id} failed:`, err);
			streamsError = err instanceof Error ? err.message : 'Unable to load episode streams.';
		} finally {
			if (request === streamRequest) streamsLoading = false;
		}
	}
</script>

<svelte:head>
	<title>{data.anime.title} | Rokuyomu Anime</title>
	<meta name="description" content={data.anime.description || `Episodes of ${data.anime.title}`} />
	<link rel="canonical" href={data.canonicalUrl} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 py-6 sm:px-6">
	<a
		href="/?kind=anime"
		class="mb-5 inline-flex items-center gap-2 text-sm font-medium text-zinc-400 transition hover:text-white"
	>
		<ArrowLeft class="h-4 w-4" />
		Back to anime
	</a>

	<section
		class="mb-8 grid gap-6 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:grid-cols-[200px_1fr]"
	>
		{#if data.anime.cover}
			<img
				src={data.anime.cover}
				alt={data.anime.title}
				class="mx-auto max-h-80 w-full rounded-xl object-cover sm:mx-0"
			/>
		{/if}
		<div class="min-w-0">
			<p class="mb-2 text-xs font-semibold uppercase tracking-wider text-sky-400">
				{data.anime.type || 'Anime'} · {data.source}
			</p>
			<h1 class="text-2xl font-bold text-white sm:text-3xl">{data.anime.title}</h1>
			{#if data.anime.status || data.anime.year}
				<p class="mt-2 text-sm text-zinc-400">
					{data.anime.status || ''}
					{#if data.anime.status && data.anime.year}
						·
					{/if}
					{data.anime.year || ''}
				</p>
			{/if}
			{#if data.anime.description}
				<p class="mt-4 whitespace-pre-line text-sm leading-6 text-zinc-300">
					{data.anime.description}
				</p>
			{/if}
			{#if data.anime.genres.length > 0}
				<div class="mt-4 flex flex-wrap gap-2">
					{#each data.anime.genres as genre (genre)}
						<span class="rounded-full border border-zinc-700 px-3 py-1 text-xs text-zinc-300">
							{genre}
						</span>
					{/each}
				</div>
			{/if}
		</div>
	</section>

	{#if selectedEpisode}
		<section class="mb-8 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 sm:p-6">
			<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
				<h2 class="text-lg font-semibold text-white">{selectedEpisode.title}</h2>
				<button
					type="button"
					onclick={() => {
						selectedEpisode = null;
						activeStream = null;
						streams = [];
						streamRequest++;
					}}
					class="text-sm text-zinc-400 hover:text-white"
				>
					Close player
				</button>
			</div>

			{#if streamsLoading}
				<div class="flex min-h-40 items-center justify-center gap-3 text-sm text-zinc-400">
					<Loader2 class="h-5 w-5 animate-spin" />
					Loading episode streams…
				</div>
			{:else if streamsError}
				<p class="py-8 text-center text-sm text-red-400">{streamsError}</p>
			{:else if activeStream}
				<div class="mb-4 flex flex-wrap gap-2">
					{#each streams as stream, index (`${stream.url}-${index}`)}
						<button
							type="button"
							onclick={() => (activeStream = stream)}
							class="rounded-lg border px-3 py-2 text-sm transition
								{activeStream.url === stream.url
								? 'border-sky-500 bg-sky-500/15 text-sky-200'
								: 'border-zinc-700 text-zinc-300 hover:border-zinc-500'}"
						>
							{stream.label} · {stream.type.toUpperCase()}
						</button>
					{/each}
				</div>
				{#if activeStream.type === 'embed'}
					<iframe
						src={activeStream.url}
						title={`${selectedEpisode.title} - ${activeStream.label}`}
						class="aspect-video w-full rounded-xl bg-black"
						allow="autoplay; fullscreen; picture-in-picture"
						allowfullscreen
					></iframe>
				{:else}
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						src={activeStream.url}
						controls
						playsinline
						class="aspect-video w-full rounded-xl bg-black"
					></video>
					<a
						href={activeStream.url}
						target="_blank"
						rel="noreferrer"
						class="mt-3 inline-flex items-center gap-2 text-sm text-sky-400 hover:text-sky-300"
					>
						<ExternalLink class="h-4 w-4" />
						Open stream in new tab
					</a>
				{/if}
			{/if}
		</section>
	{/if}

	<section>
		<div class="mb-4 flex items-end justify-between gap-3">
			<div>
				<h2 class="text-xl font-bold text-white">Episodes</h2>
				<p class="mt-1 text-sm text-zinc-400">{episodes.length} episodes</p>
			</div>
		</div>

		{#if episodes.length === 0}
			<p
				class="rounded-xl border border-zinc-800 bg-zinc-900/50 px-4 py-10 text-center text-sm text-zinc-400"
			>
				No episodes were found for this anime.
			</p>
		{:else}
			<div class="grid gap-2 sm:grid-cols-2">
				{#each episodes as episode (`${episode.id}-${episode.number}`)}
					<button
						type="button"
						onclick={() => selectEpisode(episode)}
						class="flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition
							{selectedEpisode?.id === episode.id
							? 'border-sky-500 bg-sky-500/10'
							: 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-600'}"
					>
						<span
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-600/15 text-sky-300"
						>
							<Play class="h-4 w-4" />
						</span>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium text-white">{episode.title}</span>
							<span class="mt-1 block text-xs text-zinc-500">Episode {episode.number}</span>
						</span>
						{#if episode.date}
							<span class="shrink-0 text-xs text-zinc-500">{episode.date}</span>
						{/if}
					</button>
				{/each}
			</div>
		{/if}
	</section>
</main>
