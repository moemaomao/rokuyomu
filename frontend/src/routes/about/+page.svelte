<script lang="ts">
	import { onMount } from 'svelte';

	let isDarkMode = $state(true);

	onMount(() => {
		isDarkMode = document.documentElement.classList.contains('dark');
		const obs = new MutationObserver(() => {
			isDarkMode = document.documentElement.classList.contains('dark');
		});
		obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
		return () => obs.disconnect();
	});
</script>

<svelte:head>
	<title>About | Rokuyomu</title>
	<meta
		name="description"
		content="About Rokuyomu — Multi-Content Source Base. How it works, supported content types, and multi-source aggregation."
	/>
</svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8 sm:px-6">
	<h1 class="mb-2 text-2xl font-bold sm:text-3xl">About Rokuyomu</h1>
	<p class="mb-8 text-sm {isDarkMode ? 'text-zinc-400' : 'text-zinc-500'}">
		Multi-Content Source Base
	</p>

	<div class="space-y-8 text-sm leading-relaxed {isDarkMode ? 'text-zinc-300' : 'text-zinc-700'}">
		<section>
			<h2 class="mb-3 text-lg font-semibold {isDarkMode ? 'text-white' : 'text-zinc-900'}">
				What is Rokuyomu?
			</h2>
			<p>
				Rokuyomu is a <strong>Multi-Content Source Base</strong> — a unified interface for
				external sources of manga, comics, novels, anime, and movies. Instead of jumping
				between different websites, you can browse, search, view, read, or watch supported
				content through one experience.
			</p>
			<p class="mt-3">
				We aggregate publicly available data from external sources. We do <strong>not</strong>
				host the original manga, novel, anime, or movie files. Titles, covers, chapters,
				episodes, and streams come from their respective third-party sources.
			</p>
		</section>

		<section>
			<h2 class="mb-3 text-lg font-semibold {isDarkMode ? 'text-white' : 'text-zinc-900'}">
				How it works
			</h2>
			<ol class="list-decimal space-y-3 pl-5">
				<li>
					<strong>Source adapters</strong> — Each supported website has its own adapter that
					knows how to fetch the latest updates, title details, chapters, episode lists,
					or stream information from that site.
				</li>
				<li>
					<strong>Aggregation</strong> — Rokuyomu combines supported content from one source
					or multiple preferred sources selected in Settings, then presents it in a consistent
					interface.
				</li>
				<li>
					<strong>Media proxy</strong> — Cover images and some resources are loaded through
					our proxy so they display reliably. Playback and reading happen through source
					resources; downloaded media is stored only when you choose to save it locally.
				</li>
				<li>
					<strong>Local data</strong> — Bookmarks, viewing and reading history, downloads,
					preferred sources, and theme preferences are managed locally or through optional
					synced browser data.
				</li>
			</ol>
		</section>

		<section>
			<h2 class="mb-3 text-lg font-semibold {isDarkMode ? 'text-white' : 'text-zinc-900'}">
				Main features
			</h2>
			<ul class="list-disc space-y-2 pl-5">
				<li>
					<strong>Cross-content browsing</strong> — Explore anime, movies, manga or comics,
					and novels from a unified homepage and content-specific views.
				</li>
				<li>
					<strong>Multi-source discovery</strong> — Choose preferred sources in Settings,
					switch between available sources, and use deep search to find titles across sources.
				</li>
				<li>
					<strong>Reading & Watching</strong> — Read comic chapters and novels, watch anime
					and movies, and keep track of chapters or episodes you have accessed.
				</li>
				<li>
					<strong>Bookmarks, history & downloads</strong> — Save titles, review your history,
					and download supported content for offline use where the source permits it.
				</li>
			</ul>
		</section>

		<section>
			<h2 class="mb-3 text-lg font-semibold {isDarkMode ? 'text-white' : 'text-zinc-900'}">
				Important notes
			</h2>
			<ul class="list-disc space-y-2 pl-5">
				<li>
					Content quality and availability depend entirely on the original third-party sources.
					If a source is down or changes its structure, some titles may temporarily fail to load.
				</li>
				<li>
					Some sources include adult content or media not suitable for all audiences. Please
					use the site responsibly and according to the laws in your country.
				</li>
				<li>
					Rokuyomu is built for discovery and convenience. Support original creators,
					publishers, studios, and official releases whenever possible.
				</li>
			</ul>
		</section>
	</div>
</div>