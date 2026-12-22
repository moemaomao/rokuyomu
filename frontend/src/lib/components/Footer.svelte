<script lang="ts">
	let { isDarkMode = true }: { isDarkMode?: boolean } = $props();
</script>

<footer
	class="relative z-10 shrink-0 border-t bg-[var(--page-bg)] bg-none py-6 text-center text-sm
		{isDarkMode ? 'border-zinc-800/50 text-zinc-400' : 'border-zinc-200 text-zinc-600'}"
>
	<div class="mx-auto max-w-2xl space-y-2 px-4">
		<p>
			Rokuyomu is a Multi-Content Source Base for discovering manga, comics, novels,
			anime, and movies through unified source integrations.
		</p>
		<p class="font-medium {isDarkMode ? 'text-zinc-200' : 'text-zinc-800'}">
			Rokuyomu — Multi-Content Source Base.
		</p>
		<p class="text-xs {isDarkMode ? 'text-zinc-500' : 'text-zinc-500'}">
			A unified foundation for anime, movie, comic, manga, and novel sources.
		</p>
		<p class="pt-1 text-xs space-x-3">
	<a
		href="/about"
		class="underline underline-offset-2 transition hover:opacity-80
			{isDarkMode ? 'text-zinc-400 hover:text-zinc-200' : 'text-zinc-500 hover:text-zinc-800'}"
	>
		About
	</a>
	<span class="{isDarkMode ? 'text-zinc-600' : 'text-zinc-400'}">·</span>
	<a
		href="/privacy"
		class="underline underline-offset-2 transition hover:opacity-80
			{isDarkMode ? 'text-zinc-400 hover:text-zinc-200' : 'text-zinc-500 hover:text-zinc-800'}"
	>
		Privacy Policy
	</a>
</p>
		<p class="pt-1 text-[11px] font-semibold tracking-wide text-[var(--accent)]">
			Build V1.0.1
		</p>
	</div>
</footer>