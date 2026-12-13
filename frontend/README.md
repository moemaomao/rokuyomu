# Rokuyomu — Frontend

SvelteKit app deployed as a **Cloudflare Worker**. UI, KV cache, hybrid scrape routing, and offline client (anime episodes, Download, Bookmark, History).

Monorepo: [mikoroku/rokuyomu](https://github.com/mikoroku/rokuyomu) · package: `frontend/`

---

## Worker source IDs

Frontend memanggil scraper berdasarkan `sourceId`. Untuk source yang diblokir Vercel,
frontend Cloudflare Worker cukup mendaftarkan ID-nya di `src/lib/server/workerSources.ts`.

Tidak perlu menyalin atau menyimpan full adapter scraper di frontend. Scraper tetap menerima
ID tersebut, menyelesaikan adapter dari registry backend, lalu menjalankannya pada worker/proxy
yang sesuai.

## Deploy
## Tech stack

- **SvelteKit** + **Svelte 5**
- **Cloudflare Workers** + **KV** (`MIKOROKU_CACHE`)
- **Cheerio** (Worker-side parsers only)
- **Firebase** (optional auth / cloud sync)
- **idb**, **JSZip**, **lucide-svelte**

---

## Project layout

```
frontend/
├── src/
│   ├── app.html                  # HTML shell
│   ├── app.d.ts                  # App types
│   ├── hooks.server.ts           # Server hooks
│   ├── worker-configuration.d.ts
│   │
│   ├── lib/
│   │   ├── db.ts                 # IndexedDB (bookmarks, history, download metadata, covers…)
│   │   ├── firebase.ts           # Optional Firebase
│   │   ├── admin.ts
│   │   ├── assets/               # favicon, logo, placeholders
│   │   ├── components/           # Shared UI (Auth, Footer, HistoryWidget…)
│   │   ├── stores/               # Client state
│   │   │   ├── auth.svelte.ts
│   │   │   ├── bookmark.svelte.ts
│   │   │   ├── history.ts          # Reading history (cache 80 / disk unlimited)
│   │   │   ├── download.svelte.ts  # Download metadata and offline status
│   │   │   ├── preferences.ts      # Theme, privacy, historyStorageMode, hide folders
│   │   │   ├── notification.svelte.ts
│   │   │   └── …
│   │   ├── utils/
│   │   │   ├── localFs.ts          # File System Access: Download / Bookmark / History
│   │   │   ├── cacheCover.ts       # Cover blobs + disk covers
│   │   │   ├── downloadManga.ts    # Manga chapter → disk / zip
│   │   │   ├── downloadNovel.ts
│   │   │   ├── offlineEpisode.ts   # MP4/HLS episode → disk
│   │   │   ├── offlineChapter.ts   # Offline manga, novel, and anime metadata
│   │   │   └── …
│   │   └── server/               # Worker-only
│   │       ├── scraperClient.ts  # Hybrid: Worker Cheerio vs Node scraper HTTP
│   │       ├── cache.ts          # KV helpers
│   │       ├── warmCache.ts
│   │       └── …
│   │
│   └── routes/                   # SvelteKit file-based routing
│       ├── +layout.svelte        # App chrome (sidebar, theme)
│       ├── +layout.server.ts
│       ├── +page.svelte          # Home browse
│       ├── +page.server.ts
│       ├── layout.css
│       │
│       ├── series/[source]/[...id]/  # Title detail  → /series/weloma/m/00oDS
│       ├── manga-reader/[source]/[...id]/  # Image reader
│       ├── novel-reader/[source]/[...id]/
│       ├── anime/series/[source]/[...id]/  # Anime detail + episode player
│       ├── download/             # Download manager UI
│       ├── bookmark/
│       ├── history/              # History + storage mode toggle
│       ├── notification/
│       ├── deep-search/
│       ├── settings/             # Privacy, hide folders, backup
│       ├── source-preferences/
│       ├── community/
│       ├── report/ · admin/ · stats/ · about/ · privacy/
│       │
│       └── api/                  # Worker HTTP endpoints
│           ├── chapters/
│           ├── pages/
│           ├── novel-chapter/
│           ├── proxy/
│           ├── deep-search/
│           ├── warm/ · cron/sync/
│           └── admin/…
│
├── static/
├── scripts/                      # deploy helpers
├── svelte.config.js
├── vite.config.ts
├── wrangler.jsonc                # CF Worker + KV + cron
└── package.json
```

### URL patterns (routes)

| Pattern (folder) | Example URL | Page |
|------------------|-------------|------|
| `/` | `/` | Home browse |
| `/series/[source]/[...id]` | `/series/weloma/m/00oDS` | Title detail + chapters |
| `/manga-reader/[source]/[...id]` | `/manga-reader/hitomi/...` | Manga reader |
| `/novel-reader/[source]/[...id]` | `/novel-reader/...` | Novel reader |
| `/anime/series/[source]/[...id]` | `/anime/series/hanime/...` | Anime detail, episode player, and offline episodes |
| `/download` | `/download` | Download manager |
| `/bookmark` · `/history` · `/notification` | | User lists |
| `/settings` | `/settings` | Preferences & privacy |
| `/deep-search` | `/deep-search` | Cross-source search |
| `/api/manga-chapter` · `/api/pages` · … | | Worker APIs |

`[source]` = dynamic segment (source id).  
`[...id]` = catch-all (title id / path from the source).

---

## Offline disk layout

Granted parent folder creates a root (default **`Rokuyomu`**):

```
Rokuyomu/                 # or AppCache/ if “Hide main folder”
├── Download/             # or _media/
│   ├── Manga/<Title>/…
│   ├── Novel/<Title>/…
│   └── Anime/<Title>/
│       ├── Episode <N>.mp4 or .ts
│       ├── cover.<image extension>
│       └── meta.json
├── Bookmark/             # or _fav/
│   ├── bookmarks.json
│   └── covers/
└── History/              # or _recent/  (when History = Local disk)
    ├── history.json
    └── covers/
```

Privacy checkboxes (Settings → Privacy) control each name independently. Only **new** writes use hidden names.

### History storage modes

| Mode | Backend | Limit |
|------|---------|-------|
| Browser cache | IndexedDB | max **80** |
| Local disk | IndexedDB + `History/history.json` + covers | unlimited (soft ~10k) |

Toggle on **`/history`**. Disk mode re-hydrates from `history.json` so the list is not stuck at 80.

Key files: `stores/history.ts`, `stores/preferences.ts`, `utils/localFs.ts`, `utils/cacheCover.ts`.

Path sanitization (`sanitizePathSegment`) strips mojibake / invalid filename chars; `getOrCreateDir` falls back to `title_<hash>` if the FS rejects a name.

### Offline anime downloads

- Anime downloads require a selected local folder and a browser that supports the **File System Access API** (Chrome and Edge desktop are recommended).
- The selected MP4 stream is piped directly to disk. HLS playlists download segments concurrently (default: four workers) and write them in playlist order as `.ts`; they are not transcoded or remuxed to MP4.
- Each `Download/Anime/<Title>/` folder contains episode files, a cover image, and a `meta.json` listing downloaded episodes and series details.
- Anime downloads also have IndexedDB metadata. On `/download`, episodes are grouped by series; Play opens the latest downloaded episode, while Delete removes that series' offline episodes.
- Existing anime folders created before cover/metadata support are not migrated automatically; downloading another episode for that series updates the folder metadata.

---

## Local development

```bash
cd frontend
pnpm install
pnpm dev          # http://localhost:5173
```

Point `SCRAPER_BASE_URL` at the scraper (env / `wrangler.jsonc`).

| Command | Purpose |
|---------|---------|
| `pnpm dev` | Dev server |
| `pnpm build` | Production build |
| `pnpm preview` | Build, then run locally with Wrangler |
| `pnpm check` | Type / svelte-check |
| `pnpm check:watch` | Svelte check in watch mode |
| `pnpm format` | Format files with Prettier |
| `pnpm lint` | Prettier check and ESLint |
| `pnpm deploy` | Build → Wrangler |
| `pnpm cf-typegen` | Regenerate Cloudflare Worker types |

---

## Deploy

1. KV binding `MIKOROKU_CACHE` + vars in `wrangler.jsonc`
2. `pnpm deploy`

---

## Related

- [../README.md](../README.md) — monorepo overview  
- [../scraper/README.md](../scraper/README.md) — Node scrape API
