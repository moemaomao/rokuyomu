# Rokuyomu (Mikoroku v2)

Multi-source **anime, movie, manga, comics & light novel** reader built with **SvelteKit** on **Cloudflare Workers**, with a **Node scraper microservice** and optional **Byparr** Cloudflare bypass.

Browse latest releases and search across many sources (anime, manga, manhwa, manhua, doujin, adult titles, light novels, and more) in one UI.

**Repo:** [mikoroku/rokuyomu](https://github.com/mikoroku/rokuyomu)

---

## Features

### Browse & read

- Browse recent updates from one source or combine preferred sources on the home page.
- Search and filter by content kind (anime, movie, comic, or novel), source, language, and supported title types.
- **Deep Search** searches titles across sources.
- View title details including covers, descriptions, genres, and chapter or episode lists.
- Read comic chapters in the image reader and text chapters in the novel reader.
- Watch supported anime and movie streams and download supported MP4/HLS media to a local folder for offline playback.
- Choose light, dark, system, or Vocaloid themes; customize homepage layout and reader preferences.
- Source availability and supported filters depend on each external source.

### Downloads & reading progress

- Download comic chapters as image folders to a local folder or as a ZIP in the browser.
- Download novel chapters as **PDF or EPUB**; choose the format in Settings.
- Download anime episodes as MP4 or HLS directly to disk using the **File System Access API**. Choose a stream quality before downloading; HLS segments are fetched in parallel and saved in order as `.ts`.
- Manage downloaded titles from **Download** (`/download`), with IndexedDB metadata and, in supported browsers, files on disk. Offline anime is grouped by series with cover, episode count, playback, and removal controls. Chrome and Edge are recommended.
- Anime folders include a cover image and `meta.json` alongside downloaded episode files.
- Manage bookmarks, reading history, chapter read markers, and notifications for new chapters on tracked titles.
- Sync bookmarks into Download and refresh tracked updates; download chapters individually or in batches where available.
- Optional JSON backup export/import includes bookmarks, history, download metadata, notifications, stats, and local preferences. Chapter files/blobs are not included.
- Bookmark and history data are stored locally; optional Firebase sign-in can sync supported data across devices.

Default disk layout:

```
Rokuyomu/
├── Download/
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
├── Bookmark/
│   ├── bookmarks.json
│   └── covers/
└── History/
    ├── history.json
    └── covers/
```

Offline anime episode records and file handles are also indexed in the browser's IndexedDB.

History can use **Browser cache** (IndexedDB, up to 80 titles) or **Local disk** (`history.json` and covers; soft limit around 10,000 titles).

### Settings, privacy & community

- Configure themes, homepage grid, preferred sources, reader defaults, download destination, and novel download format.
- Control history storage, disable history saving, use an incognito session, or configure automatic history cleanup.
- Adult-source visibility controls and an age confirmation gate.
- Community forum and forms for source requests, broken-source reports, and feature suggestions.
- Admin tools for report management, plus reading statistics and lifetime progress.
- Path sanitization helps handle unusual title names when saving files locally.
- Image proxy endpoint (`/api/proxy`) for covers and other proxied resources.

### Backend

- Cloudflare Workers **KV** cache (`MIKOROKU_CACHE`)
- Cron warm / sync (~every 20 minutes)
- **Hybrid scrape:** some sources parse on the Worker (Cheerio); others call the Node scraper
- Optional **Byparr** on the scraper for Cloudflare challenges

Anime stream URLs come from source APIs; the frontend handles disk downloads. MP4 is streamed
directly to disk, while HLS segments are downloaded in parallel and written in playlist order.
HLS output remains a `.ts` file (without transcoding or MP4 remuxing), so playback and seeking
support depend on the browser and source stream.

---

## Architecture

```
Browser
  └─ Cloudflare Worker (SvelteKit)
       ├─ KV cache (browse / detail / pages / novel)
       ├─ Client: IndexedDB + File System Access
       │    ├─ Download chapters / covers
       │    ├─ Bookmark JSON + covers
       │    ├─ History JSON + covers (disk mode)
       │    └─ Offline anime MP4/HLS files + cover and metadata
       └─ scraperClient (hybrid)
            ├─ manga/novel/anime source registered as Worker source → Cheerio on Worker
            └─ other sources               → HTTP JSON → Node scraper
                 └─ fetchWithCf → Byparr (optional)
```

| Layer | Role | Deploy |
|-------|------|--------|
| **frontend/** | UI, KV, hybrid Worker sources, cron, offline client | Cloudflare Workers |
| **scraper/** | Express + Cheerio, adapters (anime + manga + novel), Byparr client | Vercel / Render / Fly / Node |
| **Byparr** (optional) | CF challenge solver | Docker `:8191` |

---

## Repository layout

```
rokuyomu/
├── README.md                 # this file
├── frontend/                 # SvelteKit → Cloudflare Worker
│   ├── README.md
│   ├── src/
│   │   ├── lib/
│   │   │   ├── db.ts                 # IndexedDB (bookmarks, history, library, covers, …)
│   │   │   ├── server/               # scraperClient, cache, worker sources
│   │   │   ├── stores/               # auth, bookmark, download, history, preferences, …
│   │   │   └── utils/                # localFs, cacheCover, downloadManga, downloadNovel, etc.
│   │   └── routes/                   # pages + /api/*
│   ├── scripts/
│   └── wrangler.jsonc
└── scraper/                  # Node microservice
    ├── README.md
    └── src/
        ├── index.ts
        ├── lib/              # byparr, cfCookieJar, fetchWithCf
        └── sources/          # registry + impl/anime + impl/manga + impl/novel + impl/movie
```

---

## Prerequisites

- **Node.js 20+**
- **pnpm 9+** (frontend)
- **npm** (scraper)
- Cloudflare account + Wrangler (frontend deploy)
- Optional: Docker for Byparr

---

## Quick start (local)

### 1. Scraper

```bash
cd scraper
npm install
npx tsx src/index.ts
# → http://localhost:3000
curl http://localhost:3000/health
```

Optional Byparr:

```bash
docker run -d --name byparr -p 8191:8191 --restart unless-stopped \
  ghcr.io/thephaseless/byparr:latest
BYPARR_URL=http://localhost:8191 npx tsx src/index.ts
```

The scraper loads local environment variables from `scraper/.env`. On Windows PowerShell, run `Set-Location scraper`, then `npm install` and `npx tsx src/index.ts` on separate lines.

### 2. Frontend

```bash
cd frontend
pnpm install
pnpm dev
# → http://localhost:5173
```

Point `SCRAPER_BASE_URL` at the local scraper (see `frontend/README.md` / `wrangler.jsonc`).

---

## Offline History (summary)

| Mode | Storage | Limit |
|------|---------|-------|
| **Browser cache** | IndexedDB | max **80** titles |
| **Local disk** | IndexedDB + `History/history.json` + covers | unlimited (soft ~10k) |

- Choose mode on **History** page (explanation in English in the UI).
- Disk mode needs Chrome/Edge + a granted parent folder (creates `Rokuyomu/` or privacy name).
- Switching to cache **trims** to 80; switching to disk **hydrates** from `history.json` if present.

---

## Environment (overview)

| Variable | Where | Purpose |
|----------|--------|---------|
| `SCRAPER_BASE_URL` | frontend / Wrangler | Node scraper base URL |
| `MIKOROKU_CACHE` | Cloudflare KV binding | Cache namespace |
| `BYPARR_URL` | scraper | e.g. `http://localhost:8191` — empty = off |
| Firebase config | frontend | Optional auth / cloud sync for bookmarks & history |

---

## Deploy

| Package | Typical target | Notes |
|---------|----------------|-------|
| `frontend/` | Cloudflare Workers | `pnpm deploy` (sync worker sources → build → wrangler) |
| `scraper/` | Vercel | `vercel-build` → `api/index.js` |

Keep `SCRAPER_BASE_URL` on the Worker pointed at the live scraper.

---

## License

See [LICENSE.txt](./LICENSE.txt).

---

## Related docs

- [frontend/README.md](./frontend/README.md) — UI, Download / History / Bookmark, KV, deploy
- [scraper/README.md](./scraper/README.md) — HTTP API, adapters, Byparr, deploy
