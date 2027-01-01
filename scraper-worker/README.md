# Rokuyomu — Scraper Worker

**Cloudflare Worker** microservice that exposes the Rokuyomu manga/comic, novel, anime, and movie
adapters as normalized JSON. It is the edge-hosted counterpart of the Node scraper in `scraper/`.

Monorepo: [moemaomao/rokuyomu](https://github.com/moemaomao/rokuyomu) · this package: `scraper-worker/`

The Cloudflare Worker is used for source IDs that are blocked or unreliable from the Node/Vercel
host's outbound IP. The frontend routes those IDs automatically to `WORKER_SCRAPER_URL`; every other
source remains on `SCRAPER_BASE_URL`.

---

## Role

| Task | Detail |
|------|--------|
| HTML / API parsing | Per-site adapters under `src/sources/impl/` |
| JSON API | Latest, search, detail, chapter pages, novel chapter body, anime episodes and streams |
| Response cache | Cloudflare KV binding `SCRAPE_CACHE`, normally 20 minutes |
| CF bypass | Static host cookies / user agents through `fetchWithCf` and `cfCookieJar` |
| Deploy | Cloudflare Workers |

The Worker only provides source data and media URLs. Downloads and media-file storage are handled by
the frontend.

The frontend calls this service through HTTP for Worker-backed sources:

```http
GET /sources
GET /novel/sources
GET /anime/sources
GET /movie/sources
GET /:sourceId/latest
GET /:sourceId/search?q=
GET /:sourceId/series/*
GET /:sourceId/chapter/*
GET /:sourceId/novel-chapter/*
GET /:sourceId/manga-from-chapter?chapter=
GET /anime/:sourceId/latest
GET /anime/:sourceId/search?q=
GET /anime/:sourceId/series/*
GET /anime/:sourceId/episode/*
GET /movie/:sourceId/latest
GET /movie/:sourceId/search?q=
GET /movie/:sourceId/detail/*
GET /movie/:sourceId/streams/*
```

Source routing is controlled by:

- Manga, novel, and anime IDs: `frontend/src/lib/server/workerSourceIds.ts`
- Worker registries: `scraper-worker/src/sources/index.ts` and `scraper-worker/src/sources/movie.ts`

Keep these registries synchronized when adding, removing, or migrating a source.

---

## Adding a Worker source

The sync command updates source ID allowlists and frontend routing metadata. It does **not**
copy or generate an adapter, nor does it register a loader.

1. Implement the adapter under `src/sources/impl/` using the matching source contract and base
   class.
2. Register its lazy loader:
   - Manga and novel: `loaders` in `src/sources/index.ts`
   - Anime: `animeLoaders` in `src/sources/index.ts`
   - Movie: `loaders` in `src/sources/movie.ts`

   The loader key must match the adapter's `id`.
3. Add the source ID to the matching array in `scripts/worker-sources.json`. Novel IDs must also
   be present in `manga`.
4. From `scraper-worker/`, run:

   ```bash
   pnpm run sync-worker-sources
   ```

   This generates the Worker ID sets and updates `frontend/src/lib/server/workerSourceIds.ts`.
5. Type-check and verify the source appears in the relevant `/sources` endpoint. Deploy the Worker
   and frontend after confirming the routing metadata is correct.

---

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Liveness check |
| `GET` | `/sources` | Registered manga/comic sources (excluding Worker novel sources) |
| `GET` | `/novel/sources` | Registered novel sources |
| `GET` | `/anime/sources` | Registered anime sources |
| `GET` | `/movie/sources` | Registered movie sources |
| `GET` | `/:sourceId/latest?page=&lang=&type=` | Latest manga/comic updates |
| `GET` | `/:sourceId/search?q=&page=&lang=&type=` | Search manga/comic titles |
| `GET` | `/:sourceId/series/*` | Manga/comic details and chapters |
| `GET` | `/:sourceId/manga/*` | Alias for manga/comic details |
| `GET` | `/:sourceId/chapter/*` | Chapter page image URLs |
| `GET` | `/:sourceId/novel-chapter/*` | Novel chapter content |
| `GET` | `/:sourceId/manga-from-chapter?chapter=` | Resolve a manga ID from a chapter ID |
| `GET` | `/anime/:sourceId/latest?page=&type=` | Latest anime |
| `GET` | `/anime/:sourceId/search?q=&page=&type=` | Search anime |
| `GET` | `/anime/:sourceId/series/*` | Anime details and episode list |
| `GET` | `/anime/:sourceId/episode/*&resolveEmbeds=1` | Episode stream/embed sources |
| `GET` | `/movie/:sourceId/latest?page=` | Latest movies |
| `GET` | `/movie/:sourceId/search?q=&page=` | Search movies |
| `GET` | `/movie/:sourceId/detail/*` | Movie details |
| `GET` | `/movie/:sourceId/streams/*` | Movie stream/embed sources |

Query parameters and source-specific IDs follow the normalized contracts in
`src/sources/types-manga.ts`, `types-novel.ts`, `types-anime.ts`, and `types-movie.ts`.

Example health and source checks:

```bash
curl http://localhost:8787/health
curl http://localhost:8787/sources
curl http://localhost:8787/anime/sources
curl http://localhost:8787/novel/sources
curl http://localhost:8787/movie/sources
```

Example source requests:

```bash
curl "http://localhost:8787/bacakomik/latest?page=1"
curl "http://localhost:8787/bacakomik/search?q=naruto&page=1"
curl "http://localhost:8787/bacakomik/series/example-id"
curl "http://localhost:8787/bacakomik/chapter/example-id"

curl "http://localhost:8787/anime/kuramanime/latest?page=1"
curl "http://localhost:8787/anime/kuramanime/search?q=naruto&page=1"
curl "http://localhost:8787/anime/kuramanime/series/1996/douluo-dalu-i-jueshi-tangmen"
curl "http://localhost:8787/anime/kuramanime/episode//anime/1996/douluo-dalu-ii-jueshi-tangmen/episode/185"
```

Path wildcards must include the complete source ID. In `/anime/:sourceId/series/*`, `*` is the
anime ID; the Worker extracts it from the URL pathname and also supports IDs containing `/`.

---

## Project structure

```text
scraper-worker/
├── src/
│   ├── index.ts              # Hono app, CORS, auth, routes, KV caching
│   ├── cache.ts              # KV get/put helpers; 20-minute TTL
│   ├── cfCookieJar.ts        # In-memory domain cookie + UA session
│   ├── fetchWithCf.ts        # Seeded fetch + Cloudflare challenge detection
│   └── sources/
│       ├── index.ts          # Manga, novel, and anime registries
│       ├── movie.ts          # Movie registry
│       ├── BaseSource.ts
│       ├── BaseAnimeSource.ts
│       ├── types-manga.ts
│       ├── types-novel.ts
│       ├── types-anime.ts
│       ├── types-movie.ts
│       ├── family/           # Shared source families
│       └── impl/
│           ├── manga/
│           ├── novel/
│           ├── anime/
│           └── movie/
├── wrangler.toml
├── package.json
└── pnpm-workspace.yaml
```

The lazy loader in `src/sources/index.ts` imports an adapter only when that source is requested.
This avoids loading every source implementation for every Worker invocation.

---

## Environment

Configuration belongs in `wrangler.toml` or Worker secrets.

| Variable / binding | Default | Meaning |
|--------------------|---------|---------|
| `SCRAPE_CACHE` | _(KV binding)_ | KV namespace used to cache scrape responses |
| `SCRAPER_API_KEY` | _(empty)_ | Optional shared secret for `x-api-key` or `api_key` |
| `CF_COOKIE` | _(empty)_ | Optional default cookie header |
| `CF_UA` | _(empty)_ | Optional default user-agent |
| `CF_COOKIE_<HOST>` | _(empty)_ | Host-specific cookie header, for example `CF_COOKIE_ANICHIN_MOE` |
| `CF_UA_<HOST>` | _(empty)_ | Host-specific user-agent |

`<HOST>` is the source hostname converted to uppercase and with dots replaced by underscores.
For example, `anichin.moe` becomes `ANICHIN_MOE`.

Example:

```bash
CF_COOKIE_ANICHIN_MOE="cf_clearance=...; __cf_bm=..."
CF_UA_ANICHIN_MOE="Mozilla/5.0 ..."
```

Never commit real cookie values or secrets.

---

## Authentication

Authentication is disabled when `SCRAPER_API_KEY` is empty.

When configured, the Worker accepts the key through:

```http
x-api-key: YOUR_SECRET
```

or:

```text
?api_key=YOUR_SECRET
```

Unauthorized requests return HTTP `401`.

The frontend reads `SCRAPER_API_KEY` and sends it automatically. Set the same secret in the frontend
and in `scraper-worker`.

Set a secret:

```bash
cd scraper-worker
pnpm wrangler secret put SCRAPER_API_KEY
```

Set a host cookie or user-agent secret/value as an environment variable in `wrangler.toml` or use
the same secret mechanism if it is sensitive.

---

## Cloudflare KV setup

Create the namespace:

```bash
cd scraper-worker
pnpm install
pnpm wrangler login
pnpm wrangler kv namespace create SCRAPE_CACHE
```

Copy the returned namespace ID to `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "SCRAPE_CACHE"
id = "YOUR_NAMESPACE_ID"
preview_id = "YOUR_PREVIEW_NAMESPACE_ID"
```

The cache helper stores JSON response values for **20 minutes**. Cache failures are logged and the
request continues with live scraping. Episode stream and movie stream URLs are generated live and
should not be cached as scrape responses.

When changing the namespace, update both the production `id` and local/preview `preview_id` as
needed, then redeploy.

---

## Local setup

Install dependencies and run the Worker:

```bash
cd scraper-worker
pnpm install
pnpm dev
```

The default local URL is `http://localhost:8787`, although Wrangler may print another port if the
default port is already occupied.

Configure the frontend to use the local Worker:

```env
WORKER_SCRAPER_URL=http://127.0.0.1:8787
SCRAPER_BASE_URL=http://localhost:3000
SCRAPER_API_KEY=
```

On Windows:

```powershell
cd scraper-worker
pnpm dev
```

Useful local checks:

```bash
curl http://127.0.0.1:8787/health
curl "http://127.0.0.1:8787/anime/kuramanime/latest?page=1"
curl "http://127.0.0.1:8787/anime/kuramanime/series/1996/douluo-dalu-i-jueshi-tangmen"
```

Type-check the Worker code with TypeScript:

```bash
pnpm exec tsc --noEmit
```

Available scripts:

| Command | Purpose |
|---------|---------|
| `pnpm dev` | Run Wrangler locally |
| `pnpm deploy` | Deploy to Cloudflare Workers |

---

## Cloudflare / cookie behavior

`fetchWithCf`:

1. Reads a matching cookie and user-agent session for the target domain.
2. Seeds static cookies from `CF_COOKIE_*` / `CF_UA_*`.
3. Sends the request through Cloudflare Worker `fetch`.
4. Detects common challenge pages such as Cloudflare verification, challenge-platform, and
   “Just a moment”.
5. Clears the matching domain session on a challenge and returns a scraping error.

The in-memory cookie jar lasts up to 20 minutes. It is process-local and may reset whenever a
Worker instance is restarted or recycled.

To configure a protected domain, obtain a valid clearance cookie in a real browser, set the matching
`CF_COOKIE_<HOST>` and `CF_UA_<HOST>`, deploy, and test the source route. Rotate cookies when they
expire.

---

## Adding or migrating a source

1. Create the adapter under the matching directory:
   - `src/sources/impl/manga/YourSource.ts`
   - `src/sources/impl/novel/YourSource.ts`
   - `src/sources/impl/anime/YourSource.ts`
   - `src/sources/impl/movie/YourSource.ts`
2. Implement the matching interface:
   - `IMangaSource`
   - `IAnimeSource`
   - `IMovieSource`
3. Declare normalized metadata on the source class:

```ts
meta = {
	flag: 'id',
	lang: 'ID',
	isR18: false
};
```

Supported flags include `jp`, `gb`, `id`, `es`, `cn`, `ru`, `un`, `kr`, `tw`, `hk`, `th`, `vn`,
`ph`, `my`, `sg`, `in`, `fr`, `de`, `it`, `pt`, `br`, `pl`, `nl`, `tr`, `ua`, `ar`, and `ir`.

Supported languages include `JP`, `EN`, `ID`, `ES`, `CN`, `RU`, `Multi`, `KR`, `TW`, `HK`, `TH`,
`VN`, `PH`, `MY`, `SG`, `IN`, `FR`, `DE`, `IT`, `PT`, `BR`, `PL`, `NL`, `TR`, `UA`, `AR`, `IR`,
and `Other`.

Optional metadata fields are `isR18`, `isGL`, `isBL`, and `isError`.

4. Register the lazy loader and source ID in `src/sources/index.ts`, or `src/sources/movie.ts`
   for movie sources.
5. Add the source ID to the matching set in
   `frontend/src/lib/server/workerSourceIds.ts`.
6. Test `/sources`, category source-list endpoints, latest/search, details, chapters/episodes,
   and stream routes.
7. Deploy the Worker, then deploy or refresh the frontend configuration.

Adapter IDs must be stable. If an external source changes its path format, preserve existing
frontend links or implement a compatibility redirect/normalization in the adapter.

---

## Deploy

1. Configure KV binding in `wrangler.toml`.
2. Set `SCRAPER_API_KEY` if shared authentication is required.
3. Set host-specific Cloudflare cookies/user-agents if needed.
4. Deploy:

```bash
cd scraper-worker
pnpm deploy
```

Wrangler deploys the script declared by `main = "src/index.ts"` in `wrangler.toml`.

Then set the frontend environment/Cloudflare variable:

```text
WORKER_SCRAPER_URL=https://YOUR-WORKER.workers.dev
SCRAPER_API_KEY=THE_SAME_SECRET_IF_ENABLED
```

Deploy or reconnect the frontend to the new URL. Do not include a trailing slash in
`WORKER_SCRAPER_URL`.

Cloudflare Git deployments require the account/API integration to have permission to edit
Workers and the configured KV namespace.

---

## Troubleshooting

| Problem | Check |
|---------|-------|
| `/health` succeeds but source lists are empty | Verify the ID set, lazy loader, and adapter `id`/`name` |
| HTTP `401` | `SCRAPER_API_KEY` differs or is missing from the frontend/request |
| HTTP `400 Invalid animeId` or `Invalid seriesId` | Pass the complete wildcard ID, including nested path segments |
| HTTP `404 Unknown source` | Add the ID to the appropriate Worker source set and loader |
| HTTP `500 scraping failed` | Inspect the Worker logs and the source's upstream response |
| Cloudflare challenge | Set `CF_COOKIE_<HOST>` and `CF_UA_<HOST>` or move/replace the adapter |
| Live source empty but local source works | Confirm `WORKER_SCRAPER_URL` points to the latest deployment |
| Frontend detail still shows 502 | Redeploy frontend routing metadata and purge/reload cached detail responses |
| Cache returns stale data | Wait up to 20 minutes or delete the matching KV key |

Recommended checks:

```bash
curl https://YOUR-WORKER.workers.dev/health
curl https://YOUR-WORKER.workers.dev/anime/sources
curl "https://YOUR-WORKER.workers.dev/anime/kuramanime/latest?page=1"
curl "https://YOUR-WORKER.workers.dev/anime/kuramanime/series/FULL_ANIME_ID"
```

Use the Cloudflare Worker dashboard logs to inspect adapter exceptions, upstream status codes,
challenge detection, and KV cache errors.

---

## Operational notes

- Keep source adapters polite and avoid unnecessary repeated scraping.
- Source data responses are cacheable for 20 minutes.
- Stream URLs may expire and should not be returned from stale caches.
- Normalize field names and avoid changing IDs used by existing bookmarks/history.
- Missing optional fields should degrade safely (`cover`, `genres`, `lang`, `description`, etc.).
- Worker source changes require synchronized frontend routing metadata.
- Use HTTPS for production `WORKER_SCRAPER_URL`.

---

## Related

- [Root README](../README.md)
- [Node scraper README](../scraper/README.md)
- [Frontend README](../frontend/README.md)
- [Setup guide](../docs/SETUP.en.md)
- [License](../LICENSE.txt)''