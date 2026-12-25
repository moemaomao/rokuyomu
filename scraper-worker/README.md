# Rokuyomu Scraper Worker

Cloudflare Worker that exposes the existing Rokuyomu manga, novel, anime, and movie adapters through the same HTTP contract as the Vercel scraper.

## Setup

```sh
cd scraper-worker
pnpm install
pnpm wrangler login
pnpm wrangler kv namespace create SCRAPE_CACHE
```

Put the generated namespace ID in `wrangler.toml`. For local previews, the namespace can be reused
as `preview_id` or created separately.

## Environment

Optional variables in `wrangler.toml` or Worker secrets:

- `SCRAPER_API_KEY`: require `x-api-key`
- `CF_COOKIE_<HOST>`, `CF_UA_<HOST>`: host-specific Cloudflare cookie and user-agent overrides

Set a secret:

```sh
pnpm wrangler secret put SCRAPER_API_KEY
```

## Run and deploy

```sh
pnpm dev
pnpm deploy
```

Useful checks:

```sh
curl http://localhost:8787/health
curl "http://localhost:8787/bacakomik/latest?page=1"
curl "http://localhost:8787/kuramanime/latest?page=1"
```