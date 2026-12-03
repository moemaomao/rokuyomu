<script lang="ts">
  type Settings = {
    chapterFlow: "standard" | "infinite";
    pageDisplay: "vertical" | "page";
    imageFit: "width" | "height" | "original";
    pageGap: number;
    autoScroll: boolean;
    autoScrollSpeed: number;
    continueNext: boolean;
    background: "default" | "black" | "charcoal" | "paper";
    brightness: number;
    preloadDepth: number;
    adaptiveLoading: boolean;
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
    maxWidth: number;
  };

  let {
    open = $bindable(false),
    settings = $bindable(),
    kind,
    mangaMode = $bindable("webtoon"),
    dataSaver = false,
    imageQuality = 600,
    isDark = true,
    onClose,
    onToggleDataSaver = () => {},
    onImageQualityChange = () => {},
  }: {
    open?: boolean;
    settings: Settings;
    kind: "manga" | "novel";
    mangaMode?: "webtoon" | "page" | "ltr";
    dataSaver?: boolean;
    imageQuality?: number;
    isDark?: boolean;
    onClose: () => void;
    onToggleDataSaver?: () => void;
    onImageQualityChange?: (quality: number) => void;
  } = $props();

  const backgroundOptions: {
    value: Settings["background"];
    label: string;
    color: string;
  }[] = [
    { value: "default", label: "Default", color: "currentColor" },
    { value: "black", label: "Black", color: "#000000" },
    { value: "charcoal", label: "Charcoal", color: "#292929" },
    { value: "paper", label: "Paper", color: "#f3e8d0" },
  ];
  const fontOptions = [
    { value: "serif", label: "Serif" },
    { value: "sans", label: "Sans" },
    { value: "mono", label: "Mono" },
    { value: "dyslexic", label: "Dyslexic" },
  ];

  function close() {
    open = false;
    onClose();
  }

  $effect(() => {
    if (typeof document === "undefined") return;

    document.documentElement.classList.toggle("reader-settings-open", open);
    return () =>
      document.documentElement.classList.remove("reader-settings-open");
  });
</script>

{#if open}
  <div class="fixed inset-0 z-[500]">
    <button
      type="button"
      class="absolute inset-0 h-full w-full border-0 bg-transparent"
      aria-label="Close reader settings"
      onclick={close}
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="reader-settings-title"
      class="reader-settings-panel absolute inset-y-0 right-0 flex w-[280px] max-w-[100vw] flex-col border-l shadow-2xl {isDark
        ? 'border-white/10 bg-zinc-950 text-zinc-100'
        : 'border-zinc-200 bg-white text-zinc-900'}"
    >
      <header
        class="flex h-[49px] shrink-0 items-center gap-2 border-b border-current/10 px-5 sm:h-[57px]"
      >
        <button
          type="button"
          class="rounded-lg p-2 text-current/70 transition hover:bg-current/10 hover:text-current"
          aria-label="Close reader settings"
          onclick={close}
        >
          <svg
            viewBox="0 0 24 24"
            class="h-5 w-5"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="m18 6-12 12M6 6l12 12" />
          </svg>
        </button>
        <h2 id="reader-settings-title" class="m-0 text-lg font-semibold">
          Reader Settings
        </h2>
      </header>

      <div
        class="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4"
      >
        <section class="settings-card">
          <h3>Layout</h3>
          {#if kind === "manga"}
            <span class="settings-label">Mode</span>
            <div class="settings-segment" role="group" aria-label="Reader mode">
              {#each [{ value: "webtoon", label: "Webtoon" }, { value: "page", label: "RTL" }, { value: "ltr", label: "LTR" }] as mode}
                <button
                  type="button"
                  class:active={mangaMode === mode.value}
                  onclick={() => (mangaMode = mode.value as typeof mangaMode)}
                  >{mode.label}</button
                >
              {/each}
            </div>

            <div class="mt-4 flex items-center justify-between">
              <span class="text-sm">Data Saver</span>
              <button
                type="button"
                class="settings-toggle"
                class:on={dataSaver}
                aria-label="Toggle data saver"
                aria-pressed={dataSaver}
                onclick={onToggleDataSaver}><span></span></button
              >
            </div>
            {#if dataSaver}
              <label class="settings-range mt-3">
                <span>Image Quality <strong>{imageQuality}px</strong></span>
                <input
                  type="range"
                  min="600"
                  max="1200"
                  step="100"
                  value={imageQuality}
                  oninput={(event) =>
                    onImageQualityChange(Number(event.currentTarget.value))}
                />
              </label>
            {/if}
          {/if}
          <span class="settings-label">Chapter Flow</span>
          <div class="settings-segment" role="group" aria-label="Chapter flow">
            <button
              type="button"
              class:active={settings.chapterFlow === "standard"}
              onclick={() => (settings.chapterFlow = "standard")}
              >Standard</button
            >
            <button
              type="button"
              class:active={settings.chapterFlow === "infinite"}
              onclick={() => (settings.chapterFlow = "infinite")}
              >Infinite</button
            >
          </div>
          <p class="settings-help">
            Infinite appends the next chapter as you reach the end.
          </p>

          {#if kind === "manga"}
            <span class="settings-label mt-4">Image Fit</span>
            <div class="settings-segment" role="group" aria-label="Image fit">
              {#each ["width", "height", "original"] as fit}
                <button
                  type="button"
                  class:active={settings.imageFit === fit}
                  onclick={() =>
                    (settings.imageFit = fit as Settings["imageFit"])}
                  >{fit === "width"
                    ? "Width"
                    : fit === "height"
                      ? "Height"
                      : "Original"}</button
                >
              {/each}
            </div>

            <label class="settings-range mt-4">
              <span>Page Gap <strong>{settings.pageGap}px</strong></span>
              <input
                type="range"
                min="0"
                max="40"
                step="2"
                bind:value={settings.pageGap}
              />
            </label>
          {:else}
            <span class="settings-label mt-4">Text Size</span>
            <label class="settings-range">
              <span>Font Size <strong>{settings.fontSize}px</strong></span>
              <input
                type="range"
                min="14"
                max="32"
                step="1"
                bind:value={settings.fontSize}
              />
            </label>
            <label class="settings-range mt-3">
              <span
                >Line Height <strong>{settings.lineHeight.toFixed(1)}</strong
                ></span
              >
              <input
                type="range"
                min="1.2"
                max="2.4"
                step="0.1"
                bind:value={settings.lineHeight}
              />
            </label>
            <label class="settings-range mt-3">
              <span>Text Width <strong>{settings.maxWidth}px</strong></span>
              <input
                type="range"
                min="480"
                max="1000"
                step="20"
                bind:value={settings.maxWidth}
              />
            </label>
            <label class="settings-label mt-4" for="reader-font-family"
              >Font Family</label
            >
            <select
              id="reader-font-family"
              class="settings-select"
              bind:value={settings.fontFamily}
            >
              {#each fontOptions as font}
                <option value={font.value}>{font.label}</option>
              {/each}
            </select>
          {/if}
        </section>

        <section class="settings-card">
          <div class="flex items-center justify-between">
            <h3 class="mb-0">Auto-scroll</h3>
            <button
              type="button"
              class="settings-toggle"
              class:on={settings.autoScroll}
              aria-label="Toggle auto-scroll"
              aria-pressed={settings.autoScroll}
              onclick={() => (settings.autoScroll = !settings.autoScroll)}
              ><span></span></button
            >
          </div>
          <label class="settings-range mt-4">
            <span
              >Speed <strong>{settings.autoScrollSpeed.toFixed(1)}x</strong
              ></span
            >
            <input
              type="range"
              min="0.1"
              max="3"
              step="0.1"
              bind:value={settings.autoScrollSpeed}
            />
          </label>
          <div class="mt-3 flex gap-2">
            {#each [{ label: "Low", speed: 0.2 }, { label: "Normal", speed: 1 }, { label: "High", speed: 1.6 }] as preset}
              <button
                type="button"
                class="settings-chip"
                class:active={settings.autoScrollSpeed === preset.speed}
                onclick={() => (settings.autoScrollSpeed = preset.speed)}
                >{preset.label}</button
              >
            {/each}
          </div>
          <div class="mt-4 flex items-center justify-between gap-3 text-sm">
            <span>Continue to next chapter</span>
            <button
              type="button"
              class="settings-toggle shrink-0"
              class:on={settings.continueNext}
              aria-label="Toggle continue to next chapter"
              aria-pressed={settings.continueNext}
              onclick={() => (settings.continueNext = !settings.continueNext)}
              ><span></span></button
            >
          </div>
        </section>

        <section class="settings-card">
          <h3>Appearance</h3>
          <div class="grid grid-cols-4 gap-2">
            {#each backgroundOptions as option}
              <button
                type="button"
                class="background-choice"
                class:active={settings.background === option.value}
                aria-pressed={settings.background === option.value}
                onclick={() => (settings.background = option.value)}
              >
                <span
                  class="h-7 w-7 rounded-full border border-black/15"
                  style:background={option.value === "default"
                    ? isDark
                      ? "#09090b"
                      : "#f1f5f9"
                    : option.color}
                ></span>
                <span>{option.label}</span>
              </button>
            {/each}
          </div>
          <label class="settings-range mt-4">
            <span>Brightness <strong>{settings.brightness}%</strong></span>
            <input
              type="range"
              min="50"
              max="100"
              step="1"
              bind:value={settings.brightness}
            />
          </label>
        </section>

        <section class="settings-card">
          <h3>Performance</h3>
          <label class="settings-range">
            <span
              >Preload Depth <strong
                >{settings.preloadDepth} page{settings.preloadDepth === 1
                  ? ""
                  : "s"}</strong
              ></span
            >
            <input
              type="range"
              min="0"
              max="5"
              step="1"
              bind:value={settings.preloadDepth}
            />
          </label>
          <label class="settings-check mt-4">
            <input type="checkbox" bind:checked={settings.adaptiveLoading} />
            <span>Adaptive Loading</span>
          </label>
          <p class="settings-help">
            Adjusts nearby image loading based on the selected preload depth.
          </p>
        </section>
      </div>
    </div>
  </div>
{/if}

<style>
  .settings-card {
    border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
    border-radius: 0.9rem;
    padding: 1rem;
    background: color-mix(in srgb, currentColor 3%, transparent);
  }
  .settings-card h3 {
    margin: 0 0 0.8rem;
    font-size: 0.92rem;
    font-weight: 650;
  }
  .settings-label {
    display: block;
    margin-bottom: 0.45rem;
    font-size: 0.78rem;
    font-weight: 600;
    opacity: 0.78;
  }
  .settings-segment {
    display: flex;
    gap: 0.25rem;
    border-radius: 0.65rem;
    padding: 0.22rem;
    background: color-mix(in srgb, currentColor 8%, transparent);
  }
  .settings-segment button,
  .settings-chip {
    flex: 1;
    border: 0;
    border-radius: 0.5rem;
    padding: 0.55rem 0.4rem;
    background: transparent;
    color: inherit;
    font-size: 0.72rem;
    cursor: pointer;
  }
  .settings-segment button.active,
  .settings-chip.active {
    background: var(--accent, #8b5cf6);
    color: #fff;
  }
  .settings-help {
    margin: 0.45rem 0 0;
    font-size: 0.7rem;
    opacity: 0.58;
  }
  .settings-range {
    display: block;
    font-size: 0.76rem;
  }
  .settings-range > span {
    display: flex;
    justify-content: space-between;
    margin-bottom: 0.45rem;
  }
  .settings-range strong {
    font-weight: 600;
    color: var(--accent, #a78bfa);
  }
  .settings-range input {
    width: 100%;
    accent-color: var(--accent, #8b5cf6);
  }
  .settings-check {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    font-size: 0.78rem;
    cursor: pointer;
  }
  .settings-check input {
    accent-color: var(--accent, #8b5cf6);
  }
  .settings-toggle {
    display: flex;
    width: 2.5rem;
    height: 1.4rem;
    align-items: center;
    border: 0;
    border-radius: 999px;
    padding: 0.15rem;
    background: color-mix(in srgb, currentColor 25%, transparent);
    cursor: pointer;
  }
  .settings-toggle span {
    width: 1.1rem;
    height: 1.1rem;
    border-radius: 999px;
    background: white;
    transition: transform 150ms ease;
  }
  .settings-toggle.on {
    background: var(--accent, #8b5cf6);
  }
  .settings-toggle.on span {
    transform: translateX(1.1rem);
  }
  .background-choice {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.45rem;
    border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
    border-radius: 0.7rem;
    padding: 0.6rem 0.25rem;
    background: transparent;
    color: inherit;
    font-size: 0.68rem;
    cursor: pointer;
  }
  .background-choice.active {
    border-color: var(--accent, #8b5cf6);
    box-shadow: 0 0 0 1px var(--accent, #8b5cf6);
  }
  .settings-select {
    width: 100%;
    border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
    border-radius: 0.6rem;
    padding: 0.55rem;
    background: color-mix(in srgb, currentColor 5%, transparent);
    color: inherit;
    font-size: 0.8rem;
  }

  :global(.reader-header-actions) {
    transition: transform 300ms ease;
  }

  @media (min-width: 640px) {
    :global(html.reader-settings-open .reader-header-actions) {
      transform: translateX(-280px);
    }
  }
</style>
