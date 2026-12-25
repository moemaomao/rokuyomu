# Rokuyomu — Frontend

SvelteKit app deployed as a **Cloudflare Worker**. UI, KV cache, remote scrape routing, and offline client (anime episodes, movies, Download, Bookmark, History).

Monorepo: [mikoroku/rokuyomu](https://github.com/mikoroku/rokuyomu) · package: `frontend/`

---

## Tech stack

- **SvelteKit** + **Svelte 5**
- **Cloudflare Workers** + **KV** (`MIKOROKU_CACHE`)
- **HTTP client** for the separate scraper and scraper-worker services
- **Firebase** (optional auth / cloud sync)
- **idb**, **JSZip**, **lucide-svelte**

The frontend does not connect to MongoDB. MongoDB is an optional cache used by the separate
Node scraper; it does not store browser accounts, bookmarks, downloads, or other user data.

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
│   │       ├── scraperClient.ts  # HTTP routing to scraper-worker and Node scraper
│   │       ├── cache.ts          # KV helpers
│   │       ├── warmCache.ts
│   │       ├── workerSourceIds.ts # Worker source ID sets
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
│       ├── movie/[source]/[...id]/          # Movie detail + shared anime-style player
│       ├── movie/                           # Redirect/compat route to main browse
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
│           ├── movie/browse/, movie/sources/, movie/streams/
│           ├── warm/ · cron/sync/
│           └── admin/…
│
├── static/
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
| `/movie/[source]/[...id]` | `/movie/nontongo/...` | Movie detail and shared anime-style player |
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
│   ├── Anime/<Title>/
│   │   ├── Episode <N>.mp4 or .ts
│   │   ├── cover.<image extension>
│   │   └── meta.json
│   └── Movie/<Title>/
│       ├── <Title>.mp4 or .ts
│       ├── cover.*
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

### Offline video downloads

- Anime and movie downloads require a selected local folder and a browser that supports the **File System Access API** (Chrome and Edge desktop are recommended).
- The selected MP4 stream is piped directly to disk. HLS playlists download segments concurrently (default: four workers) and write them in playlist order as `.ts`; they are not transcoded or remuxed to MP4.
- Anime and movie folders contain video files, a cover image, and a `meta.json` with the downloaded video and title details.
- Offline videos also have IndexedDB metadata. On `/download`, anime episodes and movies are grouped by series/title; Play opens the latest downloaded video, while Delete removes that group's offline videos. A movie cover opens its source detail page.
- Existing anime folders created before cover/metadata support are not migrated automatically; downloading another episode for that series updates the folder metadata.

---

## Local development

```bash
cd frontend
pnpm install
pnpm dev          # http://localhost:5173
```

Set `SCRAPER_BASE_URL` for the Node scraper and `WORKER_SCRAPER_URL` for the Cloudflare
`scraper-worker` service (env / `wrangler.jsonc`). The frontend no longer contains source parsers.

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

## Worker source routing

Source IDs are maintained in `src/lib/server/workerSourceIds.ts`. Worker-source requests are sent
to `WORKER_SCRAPER_URL`; all other requests use `SCRAPER_BASE_URL`.

The frontend metadata labels support `JP`, `EN`, `ID`, `ES`, `CN`, `RU`, `Multi`,
`KR`, `TW`, `HK`, `TH`, `VN`, `PH`, `MY`, `SG`, `IN`, `FR`, `DE`, `IT`, `PT`,
`BR`, `PL`, `NL`, `TR`, `UA`, `AR`, and `IR`. Metadata is consumed by source preferences,
language grouping, flag icons, R18 gates, and R18/GL/BL badges through
`src/lib/utils/sourceMetadata.ts`.

To add or update a manga, novel, anime, or movie adapter, edit it in
[`../scraper-worker/src/sources/`](../scraper-worker/src/sources/) and add or update its ID in
`workerSourceIds.ts`. Run `pnpm check` and `pnpm build` in `frontend/`, then deploy both services.

---

## Deploy

1. KV binding `MIKOROKU_CACHE` + vars in `wrangler.jsonc`
2. Set `WORKER_SCRAPER_URL` when the scraper-worker deployment changes
3. `pnpm deploy`

Cloudflare Git deployments use the account API token or Git integration credentials. The token needs **Account > Workers Scripts: Edit** and **Account > Workers KV Storage: Edit** when `MIKOROKU_CACHE` is configured.

If Wrangler reports `code: 10013`, verify that the token belongs to the same Cloudflare account as the KV namespace and has permission to edit Worker scripts. Recreate or reauthorize the Cloudflare Git integration after changing token permissions.

For sources protected by Cloudflare Turnstile, configure these secrets in the Worker (Settings > Variables):

- `CF_COOKIE_SORARAW_COM=<cf_clearance=...; __cf_bm=...>`
- `CF_UA_SORARAW_COM=<matching browser User-Agent>`
- `BYPARR_URL=<public Byparr URL>` (optional)

Do not put cookie values in `wrangler.jsonc` or commit them to Git. Browser clearance cookies are time-limited and must match the browser profile used to obtain them.

---

## Related

- [../README.md](../README.md) — monorepo overview  
- [../scraper/README.md](../scraper/README.md) — Node scrape API
