<script lang="ts">
  import { AlertCircle, Check, Download, Minus, X } from "lucide-svelte";
  import {
    backgroundEpisodeDownloads,
    dismissBackgroundEpisodeDownload,
  } from "$lib/stores/backgroundEpisodeDownloads";
  import {
    backgroundChapterDownloads,
    dismissBackgroundChapterDownload,
  } from "$lib/stores/backgroundChapterDownloads";
  import { goto } from "$app/navigation";
  import { chapterHref } from "$lib/utils/sourceKinds";

  let minimized = $state(true);
  let activeDownloads = $derived(
    $backgroundEpisodeDownloads.filter(
      (download) => download.status === "downloading",
    ),
  );
  let activeChapterDownloads = $derived(
    $backgroundChapterDownloads.filter(
      (download) => download.status === "downloading",
    ),
  );
  let averageProgress = $derived(
    (activeDownloads.length + activeChapterDownloads.length)
      ? Math.round(
          [
            ...activeDownloads,
            ...activeChapterDownloads,
          ].reduce((total, download) => total + download.progress, 0) /
            (activeDownloads.length + activeChapterDownloads.length),
        )
      : 0,
  );
</script>

{#if $backgroundEpisodeDownloads.length || $backgroundChapterDownloads.length}
  {#if minimized}
    <button
      type="button"
      class="fixed right-4 bottom-4 z-[120] flex h-12 w-12 items-center justify-center rounded-full shadow-xl"
      aria-label={`Show downloads (${activeDownloads.length + activeChapterDownloads.length} active)`}
      title={`Show downloads (${activeDownloads.length + activeChapterDownloads.length} active)`}
      onclick={() => (minimized = false)}
    >
      <span
        class="absolute inset-0 rounded-full"
        style={`background: conic-gradient(#a78bfa ${averageProgress}%, #3f3f46 ${averageProgress}%)`}
      ></span>
      <span
        class="absolute inset-[3px] flex items-center justify-center rounded-full bg-zinc-950 text-zinc-100"
      >
        <Download class="h-5 w-5" />
      </span>
      {#if activeDownloads.length + activeChapterDownloads.length > 0}
        <span
          class="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-violet-500 px-1 text-[10px] font-bold text-white"
        >
          {activeDownloads.length + activeChapterDownloads.length}
        </span>
      {/if}
    </button>
  {:else}
    <aside
      class="fixed right-4 bottom-4 z-[120] w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950/95 text-zinc-100 shadow-2xl backdrop-blur"
      aria-label="Background downloads"
    >
      <div class="flex items-center gap-2 border-b border-zinc-800 px-3 py-2.5">
        <Download class="h-4 w-4 text-violet-400" />
        <strong class="flex-1 text-sm">Downloads</strong>
        <span class="text-xs text-zinc-400"
          >{$backgroundEpisodeDownloads.length +
            $backgroundChapterDownloads.length}</span
        >
        <button
          type="button"
          class="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          aria-label="Minimize downloads"
          title="Minimize"
          onclick={() => (minimized = true)}
        >
          <Minus class="h-4 w-4" />
        </button>
      </div>

      <div class="max-h-64 space-y-3 overflow-y-auto p-3">
        {#each $backgroundEpisodeDownloads as download (download.id)}
          <div class="space-y-1.5">
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <p class="truncate text-xs font-medium">
                  {download.animeTitle} · Episode {download.episodeNumber}
                </p>
                {#if download.status === "downloading"}
                  <p class="text-[11px] text-zinc-400">
                    Downloading {download.progress}%
                  </p>
                {:else if download.status === "completed"}
                  <p
                    class="flex items-center gap-1 text-[11px] text-emerald-400"
                  >
                    <Check class="h-3 w-3" /> Saved for offline viewing
                  </p>
                {:else}
                  <p class="flex items-center gap-1 text-[11px] text-red-400">
                    <AlertCircle class="h-3 w-3" />
                    {download.error}
                  </p>
                {/if}
              </div>
              {#if download.status !== "downloading"}
                <button
                  type="button"
                  class="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                  aria-label="Dismiss download status"
                  onclick={() => dismissBackgroundEpisodeDownload(download.id)}
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              {/if}
            </div>

            {#if download.status === "downloading"}
              <div class="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                <div
                  class="h-full rounded-full bg-violet-500 transition-[width]"
                  style={`width: ${download.progress}%`}
                ></div>
              </div>
            {/if}
          </div>
        {/each}
        {#each $backgroundChapterDownloads as download (download.id)}
          <div class="space-y-1.5">
            <div class="flex items-start gap-2">
              {#if download.status === "completed"}
                <button
                  type="button"
                  class="min-w-0 flex-1 cursor-pointer text-left"
                  title="Open offline chapter"
                  onclick={() =>
                    goto(
                      chapterHref(
                        download.sourceId,
                        download.chapterId,
                        download.kind === "novel",
                      ),
                    )}
                >
                  <p class="truncate text-xs font-medium">
                    {download.title} · {download.chapterTitle}
                  </p>
                  <p
                    class="flex items-center gap-1 text-[11px] text-emerald-400"
                  >
                    <Check class="h-3 w-3" /> Saved for offline reading
                  </p>
                </button>
              {:else}
                <div class="min-w-0 flex-1">
                  <p class="truncate text-xs font-medium">
                    {download.title} · {download.chapterTitle}
                  </p>
                  {#if download.status === "downloading"}
                    <p class="text-[11px] text-zinc-400">
                      Downloading {download.progress}%{download.kind === "novel"
                        ? " · Novel"
                        : " · Manga"}
                    </p>
                  {:else}
                    <p class="flex items-center gap-1 text-[11px] text-red-400">
                      <AlertCircle class="h-3 w-3" />
                      {download.error}
                    </p>
                  {/if}
                </div>
              {/if}
              {#if download.status !== "downloading"}
                <button
                  type="button"
                  class="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                  aria-label="Dismiss download status"
                  onclick={() =>
                    dismissBackgroundChapterDownload(download.id)}
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              {/if}
            </div>

            {#if download.status === "downloading"}
              <div class="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                <div
                  class="h-full rounded-full bg-violet-500 transition-[width]"
                  style={`width: ${download.progress}%`}
                ></div>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </aside>
  {/if}
{/if}
