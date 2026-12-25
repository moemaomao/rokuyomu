# Rokuyomu — Scraper

**Node.js** microservice (**Express** + **Cheerio**) that scrapes external **anime, movie, manga/comic, and novel** sites and returns normalized JSON.

The frontend calls this service and the separate `scraper-worker/` Cloudflare Worker over HTTP.
Optional **Byparr** integration solves Cloudflare challenges for Node scraper sources.

Monorepo: [mikoroku/rokuyomu](https://github.com/mikoroku/rokuyomu) · this package: `scraper/`

---

## Role

| Task | Detail |
|------|--------|
| HTML / API parsing | Per-site adapters under `src/sources/impl/` |
| JSON API | Latest, search, detail, chapter pages, novel chapter body, anime episodes and streams |
| Response cache | Optional MongoDB cache for supported scrape endpoints |
| CF bypass | `fetchWithCf` → Byparr + per-domain cookie jar |
| Deploy | Vercel serverless (or Render / Koyeb / Fly / bare Node) |

Download storage is managed by the frontend (`/download`), which saves files under
`Rokuyomu/Download` when local-folder downloads are enabled. For anime and movies, the frontend
downloads MP4/HLS streams and stores video files, a cover, and metadata under the corresponding
`Download/Anime/<Title>/` or `Download/Movie/<Title>/` folder.
The scraper only provides source data and stream URLs; it does not download or store media files.

The frontend normally calls these APIs through `/api/...` routes. Worker-source IDs are routed to
`scraper-worker/`; sources that remain on the Node scraper use this service:

```http
GET /:sourceId/latest
GET /:sourceId/search?q=
GET /:sourceId/series/*
GET /:sourceId/chapter/*
GET /:sourceId/novel-chapter/*
GET /:sourceId/manga-from-chapter?chapter=
GET /health
```

Source IDs listed in `frontend/src/lib/server/workerSourceIds.ts` are sent to `scraper-worker/`
instead of this Node service.

Adapter scale changes as sources are added or removed. Each source has a dedicated TypeScript module under `impl/anime`, `impl/manga`, or `impl/novel`.

## Optional MongoDB response cache

Set `MONGODB_URI` to enable the scraper's MongoDB cache. Without it, the scraper runs normally and
fetches responses from the source adapters without caching. MongoDB stores scrape responses only;
it is not used for accounts, bookmarks, downloads, or other frontend user data.

The scraper connects to the `rokuyomu` database and creates/uses the `scrape_cache` collection with
a unique index on each cache key. The default cache freshness window is 30 minutes. Set
`SCRAPE_CACHE_TTL_MINUTES` to a value from 15 to 60 to change it; values outside that range use the
30-minute default. A cached response is a hit only while its `updatedAt` is within that window;
expired documents are not automatically deleted.

Only endpoints wired to the cache use it. Anime episode and movie stream URLs are not cached because
they may expire. If MongoDB is unavailable or a cache operation fails, requests continue using live
scraping; MongoDB cache access is paused for five minutes before retrying.

---

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Liveness + Byparr / cookie-jar stats |
| `GET` | `/:sourceId/latest` | Latest updates (pagination via query as implemented) |
| `GET` | `/:sourceId/search` | Search titles |
| `GET` | `/:sourceId/series/*` | Series details (including description and genres) + chapters |
| `GET` | `/:sourceId/chapter/*` | Page image URL list |
| `GET` | `/:sourceId/novel-chapter/*` | Novel chapter content |
| `GET` | `/:sourceId/manga-from-chapter` | Resolve title from a chapter URL/id |
| `GET` | `/anime/sources` | Registered anime sources |
| `GET` | `/anime/:sourceId/latest?page=&type=` | Latest anime |
| `GET` | `/anime/:sourceId/search?q=&page=&type=` | Search anime |
| `GET` | `/anime/:sourceId/series/*` | Anime detail and episode list |
| `GET` | `/anime/:sourceId/episode/*` | Episode stream sources (not cached) |
| `GET` | `/movie/sources` | Registered movie sources |
| `GET` | `/movie/:sourceId/latest?page=` | Latest movies |
| `GET` | `/movie/:sourceId/search?q=&page=` | Search movies |
| `GET` | `/movie/:sourceId/detail/*` | Movie details |
| `GET` | `/movie/:sourceId/streams/*` | Movie stream/embed sources |

Exact query parameters depend on the adapter (page, lang, q, type, chapter, …). Manga/novel responses use the normalized source types; anime uses `types-anime.ts`.

Example health:

```bash
curl http://localhost:3000/health
```

```json
{
  "ok": true,
  "ts": 1727800000000,
  "byparr": true,
  "byparrUrl": "(set)",
  "cfJar": { "size": 2, "alive": 2 }
}
```

---

## Project structure

```
scraper/
├── src/
│   ├── index.ts              # Express app + route wiring
│   ├── db.ts                 # Optional MongoDB connection
│   ├── lib/
│   │   ├── byparr.ts         # HTTP client for Byparr /v1
│   │   ├── cfCookieJar.ts    # Domain cookie + UA cache (TTL)
│   │   └── fetchWithCf.ts    # Fetch, detect CF challenge, solve, retry
│   └── sources/
│       ├── index.ts          # getAllMangaSources / getAllNovelSources / getAllSources
│       ├── BaseSource.ts     # shared fetchHtml → fetchWithCf
│       ├── BaseAnimeSource.ts
│       ├── types-manga.ts    # manga interfaces
│       ├── types-novel.ts    # novel interfaces
│       ├── types-anime.ts    # anime interfaces
│       ├── types-movie.ts    # movie interfaces
│       ├── anime/           # anime registry
│       ├── movie/           # movie registry
│       └── impl/
│           ├── anime/        # anime source adapters
│           ├── manga/        # manga source adapters
│           ├── novel/        # novel source adapters
│           └── movie/        # movie source adapters
├── api/index.js              # esbuild CJS bundle for Vercel (generated)
├── vercel.json
├── render.yaml               # optional alternate host
└── package.json
```

---

## Cloudflare / StackProtect bypass

Flow inside the scraper:

1. `BaseSource.fetchHtml` uses `fetchWithCf` and reuses the matching in-memory cookie jar session.
2. It seeds static cookies and a matching browser `User-Agent` from `CF_COOKIE_*` / `CF_UA_*` environment variables.
3. `fetchWithCf` uses `wreq-js` for TLS/browser fingerprint impersonation when available. Native `fetch` is used as fallback.
4. If a challenge is detected, it retries with environment-seeded cookies, then calls Byparr only when `BYPARR_URL` is configured.
5. Successful cookie and `User-Agent` values are stored in `cfCookieJar` for later requests.

`wreq-js` provides TLS fingerprint impersonation only. It does not solve JavaScript challenges or Turnstile challenges.

### Run Byparr

**Docker (recommended):**

```bash
docker run -d --name byparr -p 8191:8191 --restart unless-stopped \
  ghcr.io/thephaseless/byparr:latest
```

**Local (uv):**

```bash
git clone https://github.com/ThePhaseless/Byparr
cd Byparr
uv run main.py
# → http://localhost:8191  · docs at /docs
```

### Scraper env

| Variable | Default | Meaning |
|----------|---------|---------|
| `BYPARR_URL` | _(empty)_ | e.g. `http://localhost:8191`. Empty = Byparr **disabled** |
| `USE_WREQ` | `1` / auto | Set `0`, `false`, `no`, or `off` to disable `wreq-js` |
| `WREQ_BROWSER` | `chrome_142` | Browser profile passed to `wreq-js` |
| `WREQ_OS` | `windows` | OS profile passed to `wreq-js` |
| `CF_COOKIE_TTL_MS` | `900000` | Cookie TTL (15 minutes) |
| `PORT` | `3000` | Listen port (local / Render) |
| `SCRAPER_API_KEY` | _(empty)_ | Optional shared secret if you add auth |
| `MONGODB_URI` | _(empty)_ | Optional MongoDB connection string; empty disables the response cache |
| `SCRAPE_CACHE_TTL_MINUTES` | `30` | Cache freshness window in minutes; values from `15` to `60` are accepted |
| `VERCEL` | _(platform)_ | Skip `app.listen` on Vercel |

Static cookies use host-specific names, for example `CF_COOKIE_anichin.moe=cf_clearance=...; __cf_bm=...` and `CF_UA_anichin.moe=Mozilla/5.0 ...`. The user agent must match the browser session that obtained the cookies. Never commit real cookie values.

Without `BYPARR_URL`, CF-protected sources can still work with valid static cookies or `wreq-js` TLS requests. JavaScript/Turnstile challenges require cookies obtained in a real browser or a reachable solver.

---

## Local setup

```bash
cd scraper
npm install
```

`src/index.ts` loads local variables from `scraper/.env` via `dotenv/config`. Create that file for local-only settings; it is ignored by Git. Environment variables already supplied by the shell or deployment platform remain supported.

To enable the optional MongoDB cache locally, copy `.env.example` to `.env` and set `MONGODB_URI`
to your MongoDB connection string. Set `SCRAPE_CACHE_TTL_MINUTES` only if you want to change the
default cache window. Do not commit `.env`; a MongoDB connection is not required to run the scraper.

**Linux / macOS / Git Bash:**

```bash
BYPARR_URL=http://localhost:8191 npx tsx src/index.ts
```

**Windows PowerShell:**

```powershell
$env:BYPARR_URL="http://localhost:8191"
npx tsx src/index.ts
```

Available `package.json` scripts:

| Command | Purpose |
|---------|---------|
| `npm run build` | Build `api/index.js` with esbuild |
| `npm run vercel-build` | Build the Vercel serverless entry |

---

## Anime API

Anime adapters use the separate `IAnimeSource` contract and registry.
The built-in sources are `anisail`, `hanime`, `kuramanime`, `nekopoi`,
and `samehadaku`. The frontend supports browsing, searching, details,
episode streams, and offline MP4/HLS downloads. Actual downloads and local-file storage are handled
by the frontend; episode stream responses are source data and are not cached by the scraper.

These anime sources are also available through `scraper-worker/`; the frontend routes their IDs
to the Worker URL instead of this Node service.

```sh
curl http://localhost:3000/anime/sources
curl "http://localhost:3000/anime/kuramanime/latest?page=1"
curl "http://localhost:3000/anime/kuramanime/search?q=naruto&page=1"
curl http://localhost:3000/anime/kuramanime/series/anime/example-id
curl http://localhost:3000/anime/kuramanime/episode/anime/example-id/episode/1
```

Episode stream responses are not cached because stream URLs may expire quickly.

## Adding a source

1. Create `src/sources/impl/manga/YourSource.ts`, `impl/novel/…`, `impl/anime/…`, or `impl/movie/…` implementing the matching source interface.
2. Declare `meta` on the source class:

```ts
meta = {
	flag: 'id',
	lang: 'ID',
	isR18: false
};
```

Supported flags include `jp`, `gb`, `id`, `es`, `cn`, `ru`, `un`, `kr`, `tw`, `hk`, `th`, `vn`, `ph`, `my`, `sg`, `in`, `fr`, `de`, `it`, `pt`, `br`, `pl`, `nl`, `tr`, `ua`, `ar`, and `ir`.
Supported languages include `JP`, `EN`, `ID`, `ES`, `CN`, `RU`, `Multi`, `KR`, `TW`, `HK`, `TH`, `VN`, `PH`, `MY`, `SG`, `IN`, `FR`, `DE`, `IT`, `PT`, `BR`, `PL`, `NL`, `TR`, `UA`, `AR`, `IR`, and `Other`.

Optional metadata fields are `isR18`, `isGL`, `isBL`, and `isError`.
3. Register the source in the manga, novel, anime, or movie registry used by its corresponding `getAll…Sources` / source-list function.
4. Test the corresponding routes.
5. If the site blocks the scraper host but not Cloudflare’s edge, copy the adapter and its `meta`
   to `scraper-worker/src/sources/`, register it in `scraper-worker/src/sources/index.ts`, and add
   the ID to `frontend/src/lib/server/workerSourceIds.ts`.
6. Prefer resilient selectors; handle missing optional fields (`lang`, `cover`, …).

`BaseSource` already routes HTML through `fetchWithCf` — do not bypass it unless you have a special case.

---

## Deploy

### Vercel (default)

- Build command: `npm run vercel-build` (or project setting equivalent)  
- Output: `api/index.js` serverless entry  
- `wreq-js` and `@wreq-js/*` are externalized in esbuild: native platform bindings must be left in `node_modules` and installed normally by the package manager. Do not add these packages or `@wreq-js/*` to a Vercel ignore list.
- Use Node.js 24. Set `USE_WREQ=1` and browser/OS profiles in project environment variables.
- Set env vars in the Vercel project (`BYPARR_URL` only if Byparr is reachable from Vercel — often **not** true for `localhost`; use a public Byparr URL or omit)

### Render / Koyeb / Fly

- Start: `npx tsx src/index.ts` or Node on the built bundle  
- Expose `PORT`  
- Attach persistent Byparr on a private network if needed  

Point the frontend `SCRAPER_BASE_URL` at the public HTTPS origin of this service and
`WORKER_SCRAPER_URL` at the deployed `scraper-worker/` service.

---

## Operational tips

- **Rate limits / bans:** adapters should be polite; prefer KV-cached responses on the Worker.  
- **Cookie jar size:** monitor `/health` → `cfJar`.  
- **Bundle size on Vercel:** all adapters ship in one esbuild bundle; remove dead sources if limits are hit.  
- **Contract with frontend:** keep JSON field names stable (`id`, `title`, `cover`, `chapters`, `pages`, novel `content` / `text`).  

---

## Related

- [Root README](../README.md)  
- [Frontend README](../frontend/README.md)  
- [Byparr](https://github.com/ThePhaseless/Byparr)  
