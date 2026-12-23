# Set Up Rokuyomu (Clone / Fork)

This guide explains how to run Rokuyomu locally and deploy your own copy.

Languages: [Bahasa Indonesia](./SETUP.md) · [Español](./SETUP.es.md) · [简体中文](./SETUP.zh-CN.md)

This repository is a monorepo:

| Folder | Purpose | Runtime |
|--------|---------|---------|
| `frontend/` | SvelteKit UI, Worker API, KV cache, and app pages | Node.js 20+, pnpm, Cloudflare Workers |
| `scraper/` | Express API for anime, movies, manga, and novels; optional MongoDB cache | Node.js 24+, npm |

The frontend uses the remote scraper for some sources and processes others directly in the Cloudflare Worker. For local development, run the scraper or point the frontend to an active scraper deployment.

---

## Features

The following features are available in the current app. Sources and filters vary depending on each site's support:

- **Browse and search:** view recent updates from one or more preferred sources; search titles and filter by source, language, content kind, and supported title types.
- **Deep Search:** search titles across sources at `/deep-search`.
- **Read manga/comics and novels:** title pages show details and chapter lists; read comics in the image reader and novels in the text reader.
- **Browse and watch anime:** choose Anime in the header, select a source, search or open episode lists, and play available streams.
- **Offline anime and movies:** play downloaded videos from the Download page; movie covers also link back to their source detail pages.
- **Reader and display options:** configure themes, homepage layout, comic reading mode, and reader preferences in Settings.
- **Bookmarks, history, and notifications:** save titles, track reading progress, mark chapters as read, and see updates for followed titles.
- **Download and read offline:** download manga/comics as a local folder or ZIP; download novel chapters as PDF or EPUB. The Download page manages downloads and offline chapters.
- **Local storage:** app data is stored in the browser (IndexedDB). Local folders through the File System Access API are available in supported browsers; Chrome and Edge are recommended.
- **Reading history:** Browser cache mode stores up to 80 titles. Local disk mode stores history in IndexedDB and `history.json`, with an internal limit of about 10,000 titles.
- **Backup:** Settings supports JSON backup export/import for supported app data. Offline chapter files are not included and must be downloaded again after restoring.
- **Optional accounts:** Firebase can be used for authentication and syncing supported data.
- **Community and administration:** community forum, issue/source-request forms, statistics, and admin tools.
- **Privacy:** adult-content controls and age confirmation, an option to disable history saving, and incognito sessions.

---

## 0. Prerequisites

### Required

- [Node.js 24+](https://nodejs.org/) (`node -v`)
- [pnpm 9+](https://pnpm.io/) for the frontend:
  ```bash
  corepack enable
  corepack prepare pnpm@9.15.4 --activate
  ```
- npm (included with Node.js) for the scraper
- Git

### Optional

- [Cloudflare](https://dash.cloudflare.com/) account to deploy the frontend
- [Vercel](https://vercel.com/) account or another Node.js host for the scraper
- Docker to run Byparr for sources protected by Cloudflare
- MongoDB Atlas (only for the optional scraper response cache)
- Firebase project for optional authentication/sync
- Chrome or Edge for local-folder storage features

---

## 1. Clone the repository

```bash
git clone https://github.com/mikoroku/rokuyomu.git
cd rokuyomu
```

For a fork, replace the clone URL with your fork's URL.

---

## 2. Run the scraper

The scraper is required for sources that are not processed directly by the Worker.

```bash
cd scraper
npm install
npx tsx src/index.ts
```

The scraper runs at `http://localhost:3000` by default. In another terminal, check its health endpoint:

```bash
curl http://localhost:3000/health
```

A successful response contains `"ok": true`. If you use another port, set `PORT` and update the scraper URL in the frontend configuration.

MongoDB is not required to run the scraper. To optionally enable response caching, create
`scraper/.env` from `.env.example` and set `MONGODB_URI` to your connection string. The cache uses
the `rokuyomu` database and `scrape_cache` collection; its default freshness window is 30 minutes
and can be set to 15–60 with `SCRAPE_CACHE_TTL_MINUTES`. If MongoDB is not configured or unavailable,
the scraper continues fetching data directly from sources. `.env` is ignored by Git; do not commit
your connection string.

### Byparr (optional)

Byparr is only needed when a source requires Cloudflare challenge handling and the scraper can reach Byparr.

```bash
docker run -d --name byparr -p 8191:8191 --restart unless-stopped \
  ghcr.io/thephaseless/byparr:latest
```

Run the scraper with the Byparr URL:

```bash
# Bash / Git Bash
BYPARR_URL=http://localhost:8191 npx tsx src/index.ts
```

```powershell
# Windows PowerShell
$env:BYPARR_URL = "http://localhost:8191"
npx tsx src/index.ts
```

Without `BYPARR_URL`, Byparr integration is disabled.

---

## 3. Run the frontend locally

Open a second terminal from the repository root:

```bash
cd frontend
pnpm install
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173).

### Connect to a local scraper

The frontend reads `SCRAPER_BASE_URL`. For development, point it to `http://localhost:3000` using the Wrangler/development environment configuration used by the project. The repository configuration may point to a public scraper; do not accidentally change the production value or commit a local URL.

### Frontend commands

Run these commands from `frontend/`:

| Command | Purpose |
|---------|---------|
| `pnpm dev` | Start the development server |
| `pnpm preview` | Build, then run a local preview with Wrangler |
| `pnpm check` | Run TypeScript and Svelte checks |
| `pnpm check:watch` | Run TypeScript and Svelte checks in watch mode |
| `pnpm build` | Create a production build |
| `pnpm format` | Format files with Prettier |
| `pnpm lint` | Check formatting with Prettier and run ESLint |
| `pnpm sync-worker-sources` | Sync source adapters for the Worker |
| `pnpm deploy` | Sync adapters, build, then deploy with Wrangler |
| `pnpm cf-typegen` | Regenerate Cloudflare Worker types |

---

## 4. Configure your own deployment

### 4.1 Cloudflare Worker and KV

Configuration file: `frontend/wrangler.jsonc`.

- `name`: Worker name in your Cloudflare account.
- `kv_namespaces[0].id`: your KV namespace ID; create your own namespace and do not use someone else's ID.
- `vars.SCRAPER_BASE_URL`: public scraper URL reachable by the Worker.
- `triggers.crons`: schedule for cache warming and source synchronization.

Create a KV namespace:

```bash
cd frontend
npx wrangler login
npx wrangler kv namespace create MIKOROKU_CACHE
```

Copy the generated ID to `kv_namespaces[0].id` in `wrangler.jsonc`.

### 4.2 Firebase (optional)

Local features can be used without Firebase. For authentication or supported app-data syncing:

1. Create a project in the [Firebase Console](https://console.firebase.google.com/).
2. Enable the authentication provider used by the app.
3. Enter the project configuration in `frontend/src/lib/firebase.ts`.

Do not put server credentials or private keys in the frontend.

### 4.3 Branding and domain

- Logos and assets: `frontend/src/lib/assets/` and `frontend/static/`.
- App title and metadata: `frontend/src/app.html` and related layouts.
- Custom domain: configure the Worker domain in Cloudflare.

---

## 5. Offline storage

1. Open the app in Chrome or Edge.
2. Connect a parent folder through Settings or the folder-access prompt during a download.
3. Grant folder access when prompted. The browser may request permission again after some time.
4. Choose a download mode in Settings: local folder or ZIP/file through browser downloads.
5. Set the history mode on the History page: Browser cache or Local disk.

Default folder layout:

```text
Rokuyomu/
├── Download/
│   ├── Manga/<Title>/...
│   ├── Novel/<Title>/...
│   ├── Anime/<Title>/...
│   └── Movie/<Title>/...
├── Bookmark/
│   ├── bookmarks.json
│   └── covers/
└── History/                 # used in Local disk mode
    ├── history.json
    └── covers/
```

Existing folders are not moved automatically if the folder location or storage layout changes. Browser cache history is limited to 80 titles, while Local disk mode has an internal limit of about 10,000 titles (it is not unlimited).

---

## 6. Deploy

### 6.1 Scraper

Example deployment to Vercel:

```bash
cd scraper
npm install
npx vercel
```

After deployment, note the scraper's HTTPS URL. The Cloudflare Worker must be able to reach it. If you use Byparr, make sure it is also reachable from the scraper environment; `localhost` only works when Byparr runs in that same environment.

For the optional MongoDB cache, set `MONGODB_URI` as an environment variable/secret on the scraper service. `SCRAPE_CACHE_TTL_MINUTES` can be set to `15`–`60` minutes (default `30`). Do not put the connection string in frontend configuration or commit it to Git.

### 6.2 Deploy the frontend to Cloudflare Workers

#### Option A: Automatic deployment through Git Integration (Cloudflare Dashboard)

If you connect the GitHub repository directly to Cloudflare Workers (**Workers & Pages > [Worker name] > Settings > Builds**), configure **Build configuration** and **Build watch paths** as follows:

- **Build configuration:**
  - **Build command:** `pnpm install && pnpm run build`
  - **Deploy command:** `npx wrangler deploy`
  - **Version command:** `npx wrangler versions upload`
  - **Root directory:** `/frontend`
- **Build watch paths:**
  - **Include paths:** `*`
  - **Exclude paths:** `node_modules/**, .git/`
- **API token:** create a token for the correct account with these permissions:
  - **Account > Workers Scripts: Edit**
  - **Account > Workers KV Storage: Edit** if using the `MIKOROKU_CACHE` binding
  - **Account > Workers Builds Configuration: Edit** for Git-based Build and Deploy
- Make sure the token's Account Resources include the account that owns the `rokuyomu` Worker and KV namespace. Do not use a KV namespace from another account.
- If logs show `code: 10013`, the token may lack Workers Scripts permission, belong to another account, or not include that account. Recreate it with the permissions above or reconnect the Cloudflare Git integration.

For sources protected by Turnstile/Cloudflare, add secrets to the Cloudflare Worker:

- `CF_COOKIE_SORARAW_COM`
- `CF_UA_SORARAW_COM`
- `BYPARR_URL` (optional; must be a public URL)

Set cookies and the user agent through **Worker > Settings > Variables**, not `wrangler.jsonc`, and never commit real cookie values.

#### Option B: Manual deployment through the CLI

1. Set the KV ID and public scraper URL in `frontend/wrangler.jsonc`.
2. Log in to Cloudflare:
   ```bash
   cd frontend
   npx wrangler login
   ```
3. Deploy:
   ```bash
   pnpm deploy
   ```

`pnpm deploy` syncs Worker sources, builds the app, and runs `wrangler deploy`.

---

## 7. Troubleshooting

| Symptom | What to check |
|---------|---------------|
| Home page is empty or source requests fail | Check `SCRAPER_BASE_URL`, make sure the scraper is running and reachable by the Worker, then check `GET /health`. Some sources run directly in the Worker and do not need the scraper. |
| NontonganimeID is empty in production but works locally | The Worker tries the source directly, then retries through the scraper if challenged. Make sure `BYPARR_URL` is active and reachable from the scraper; check for `byparr: true` in `GET /health`. |
| A source fails with a challenge | It may require Byparr; check `BYPARR_URL` and whether the scraper can reach Byparr. |
| Offline folder is unavailable | Use Chrome/Edge, connect a folder, and grant access. Browser ZIP/file downloads remain an alternative. |
| Anime cannot play or download | Check `/api/anime/sources`, try another source, and make sure the episode has an HLS, MP4, or embed stream. Direct MP4 is required for offline episode downloads. |
| History shows at most 80 titles | The History page is using Browser cache. Switch to Local disk to raise the internal limit to about 10,000 titles. |
| KV fails during deployment | Make sure the binding is named `MIKOROKU_CACHE` and the namespace ID in `wrangler.jsonc` belongs to your Cloudflare account. |
| Check fails after a dependency change | From `frontend/`, run `pnpm install`, then `pnpm check`. |

---

## 8. Daily development workflow

Run the scraper and frontend in separate terminals:

```bash
# Terminal 1
cd scraper
npx tsx src/index.ts
```

```bash
# Terminal 2
cd frontend
pnpm dev
```

Scraper adapters are in `scraper/src/sources/impl/`. The UI is in `frontend/src/routes/`, with shared components in `frontend/src/lib/`. After changing the Worker source list, run `pnpm sync-worker-sources` from `frontend/`.

---

## 9. Important files

| File | Purpose |
|------|---------|
| `frontend/wrangler.jsonc` | Worker name, KV binding, scraper URL, and cron schedule |
| `frontend/src/lib/firebase.ts` | Optional Firebase configuration |
| `frontend/src/lib/utils/localFs.ts` | Local folder access and offline folder naming |
| `frontend/src/lib/stores/history.ts` | History management and per-mode storage limits |
| `frontend/src/lib/stores/preferences.ts` | Theme, reader, download, privacy, and history preferences |
| `frontend/src/lib/utils/backup.ts` | JSON backup export and import |
| `scraper/src/index.ts` | Scraper API entry point |
| `scraper/src/db.ts` | Optional MongoDB connection for the scraper response cache |
| `scraper/src/lib/fetchWithCf.ts` | Fetch handling and Byparr integration |

---

## 10. License and contributions

See `LICENSE.txt` in the repository root. Follow the project structure when contributing, and do not commit `node_modules/`, `.env` files containing secrets, or KV IDs belonging to someone else.
