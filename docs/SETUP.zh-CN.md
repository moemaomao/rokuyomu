# Rokuyomu 设置指南（克隆 / Fork）

本指南介绍如何在本地运行 Rokuyomu，以及如何部署自己的副本。

语言: [Bahasa Indonesia](./SETUP.md) · [English](./SETUP.en.md) · [Español](./SETUP.es.md)

本仓库是一个 monorepo：

| 目录 | 用途 | 运行环境 |
|------|------|----------|
| `frontend/` | SvelteKit 界面、Worker API、KV 缓存和应用页面 | Node.js 20+、pnpm、Cloudflare Workers |
| `scraper/` | 用于 anime、电影、漫画和小说来源的 Express API；MongoDB 缓存可选 | Node.js 24+、npm |

部分来源由前端通过远程 scraper 处理，其他来源则直接在 Cloudflare Worker 中解析。本地开发时，请运行 scraper，或将前端指向一个正在运行的 scraper 部署。

---

## 当前功能

以下功能已在当前应用中提供。可用来源和筛选项取决于各网站的支持情况：

- **浏览与搜索：**查看一个或多个首选来源的最新更新；搜索标题，并按来源、语言、内容类型及来源支持的标题类型筛选。
- **Deep Search：**在 `/deep-search` 跨来源搜索标题。
- **阅读漫画和小说：**标题详情页显示信息和章节列表；漫画使用图片阅读器，小说使用文本阅读器。
- **浏览和观看 anime：**在页眉选择 Anime，选择来源、搜索或打开剧集列表，并播放可用的视频流。
- **Anime 与电影离线观看：**可在 Download 页面播放已下载的视频；点击电影封面还可以返回对应来源的详情页。
- **阅读器和显示设置：**在 Settings 中配置主题、首页布局、漫画阅读模式和阅读器偏好。
- **书签、历史记录和通知：**收藏标题、跟踪阅读进度、标记已读章节，并查看已关注标题的更新通知。
- **下载和离线阅读：**漫画可以下载为本地文件夹或 ZIP；小说章节可以下载为 PDF 或 EPUB。Download 页面管理下载内容和离线章节。
- **本地存储：**应用数据保存在浏览器（IndexedDB）中。支持 File System Access API 的浏览器可使用本地文件夹；推荐 Chrome 和 Edge。
- **阅读历史：**Browser cache 模式最多保存 80 个标题。Local disk 模式将历史记录保存在 IndexedDB 和 `history.json` 中，内部上限约为 10,000 个标题。
- **备份：**Settings 支持导出和导入应用支持的 JSON 备份。离线章节文件不包含在备份中，恢复后需要重新下载。
- **可选账户：**可使用 Firebase 进行身份验证，并同步应用支持的数据。
- **社区与管理：**提供社区论坛、问题反馈/来源请求表单、统计页面和管理工具。
- **隐私：**提供成人内容控制和年龄确认、关闭历史记录保存的选项，以及无痕会话。

---

## 0. 准备工作

### 必需

- [Node.js 24+](https://nodejs.org/)（`node -v`）
- 前端需要 [pnpm 9+](https://pnpm.io/)：
  ```bash
  corepack enable
  corepack prepare pnpm@9.15.4 --activate
  ```
- scraper 使用 npm（随 Node.js 一起安装）
- Git

### 可选

- 用于部署前端的 [Cloudflare](https://dash.cloudflare.com/) 账户
- 用于部署 scraper 的 [Vercel](https://vercel.com/) 账户或其他 Node.js 主机
- 为受 Cloudflare 保护的来源运行 Byparr 所需的 Docker
- MongoDB Atlas（仅用于 scraper 的可选响应缓存）
- 用于可选身份验证/同步的 Firebase 项目
- 用于本地文件夹存储功能的 Chrome 或 Edge

---

## 1. 克隆仓库

```bash
git clone https://github.com/mikoroku/rokuyomu.git
cd rokuyomu
```

如果使用 Fork，请将克隆 URL 替换为你自己的 Fork URL。

---

## 2. 运行 scraper

未由 Worker 直接处理的来源需要 scraper。

```bash
cd scraper
npm install
npx tsx src/index.ts
```

scraper 默认运行于 `http://localhost:3000`。在另一个终端中检查健康状态接口：

```bash
curl http://localhost:3000/health
```

成功响应中会包含 `"ok": true`。如果使用其他端口，请设置 `PORT`，并在前端配置中更新 scraper URL。

运行 scraper 不需要 MongoDB。如需启用可选响应缓存，请从 `.env.example` 创建
`scraper/.env`，并将 `MONGODB_URI` 设置为你的连接字符串。缓存使用 `rokuyomu` 数据库和
`scrape_cache` 集合；默认有效期为 30 分钟，可通过 `SCRAPE_CACHE_TTL_MINUTES` 设置为
15–60 分钟。如果未配置 MongoDB 或 MongoDB 不可用，scraper 会继续直接从来源获取数据。
`.env` 已被 Git 忽略；请勿提交连接字符串。

### Byparr（可选）

只有在某个来源需要处理 Cloudflare challenge 且 scraper 能访问 Byparr 时，才需要 Byparr。

```bash
docker run -d --name byparr -p 8191:8191 --restart unless-stopped \
  ghcr.io/thephaseless/byparr:latest
```

设置 Byparr URL 后运行 scraper：

```bash
# Bash / Git Bash
BYPARR_URL=http://localhost:8191 npx tsx src/index.ts
```

```powershell
# Windows PowerShell
$env:BYPARR_URL = "http://localhost:8191"
npx tsx src/index.ts
```

未设置 `BYPARR_URL` 时，Byparr 集成会被禁用。

---

## 3. 在本地运行前端

从仓库根目录打开第二个终端：

```bash
cd frontend
pnpm install
pnpm dev
```

打开 [http://localhost:5173](http://localhost:5173)。

### 连接本地 scraper

前端读取 `SCRAPER_BASE_URL`（Node scraper）和 `WORKER_SCRAPER_URL`（`scraper-worker/`）。
本地开发时，请分别指向 `http://localhost:3000` 和 `http://127.0.0.1:8787`。

### 前端命令

请在 `frontend/` 目录中运行：

| 命令 | 用途 |
|------|------|
| `pnpm dev` | 启动开发服务器 |
| `pnpm preview` | 构建项目，然后使用 Wrangler 本地预览 |
| `pnpm check` | 运行 TypeScript 和 Svelte 检查 |
| `pnpm check:watch` | 以 watch 模式运行 TypeScript 和 Svelte 检查 |
| `pnpm build` | 创建生产构建 |
| `pnpm format` | 使用 Prettier 格式化文件 |
| `pnpm lint` | 使用 Prettier 检查格式并运行 ESLint |
| `pnpm deploy` | 构建并使用 Wrangler 部署 |
| `pnpm cf-typegen` | 重新生成 Cloudflare Worker 类型 |

---

## 4. 配置自己的部署

### 4.1 Cloudflare Worker 和 KV

配置文件：`frontend/wrangler.jsonc`。

- `name`：Cloudflare 账户中的 Worker 名称。
- `kv_namespaces[0].id`：你的 KV 命名空间 ID；请创建自己的命名空间，不要使用他人的 ID。
- `vars.SCRAPER_BASE_URL`：Worker 可以访问的 scraper 公网 URL。
- `vars.WORKER_SCRAPER_URL`：前端可以访问的 `scraper-worker/` 公网 URL。
- `triggers.crons`：缓存预热和来源同步的定时任务。

创建 KV 命名空间：

```bash
cd frontend
npx wrangler login
npx wrangler kv namespace create MIKOROKU_CACHE
```

将生成的 ID 复制到 `wrangler.jsonc` 中的 `kv_namespaces[0].id`。

### 4.2 Firebase（可选）

不配置 Firebase 仍可使用本地功能。如需使用身份验证或应用支持的数据同步：

1. 在 [Firebase Console](https://console.firebase.google.com/) 中创建项目。
2. 启用应用使用的身份验证提供商。
3. 将项目配置填写到 `frontend/src/lib/firebase.ts`。

请勿将服务器凭据或私钥放入前端。

### 4.3 品牌和域名

- Logo 和资源文件：`frontend/src/lib/assets/` 以及 `frontend/static/`。
- 应用标题和元数据：`frontend/src/app.html` 及相关 layout。
- 自定义域名：在 Cloudflare 中配置 Worker 域名。

---

## 5. 离线存储

1. 使用 Chrome 或 Edge 打开应用。
2. 在 Settings 中连接父文件夹，或在下载时通过文件夹授权提示进行连接。
3. 按提示授予访问权限。浏览器可能会在一段时间后再次请求授权。
4. 在 Settings 中选择下载模式：本地文件夹，或通过浏览器下载 ZIP/文件。
5. 在 History 页面选择历史记录模式：Browser cache 或 Local disk。

默认文件夹结构：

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
└── History/                 # Local disk 模式使用
    ├── history.json
    └── covers/
```

如果文件夹位置或存储结构发生变化，已有文件夹不会自动迁移。Browser cache 历史记录最多保存 80 个标题；Local disk 的内部上限约为 10,000 个标题（并非无限）。

---

## 6. 部署

### 6.1 Scraper

以 Vercel 为例：

```bash
cd scraper
npm install
npx vercel
```

部署完成后，记录 scraper 的 HTTPS URL。Cloudflare Worker 必须能够访问该 URL。如果使用 Byparr，请确保 scraper 运行环境也能访问它；只有当 Byparr 在同一环境中运行时，`localhost` 才有效。

如需使用可选 MongoDB 缓存，请在 scraper 服务中设置 `MONGODB_URI` 环境变量/secret。`SCRAPE_CACHE_TTL_MINUTES` 可设置为 `15`–`60` 分钟（默认 `30`）。不要将连接字符串放入前端配置或提交到 Git。

### 6.2 将前端部署到 Cloudflare Workers

#### 方案 A：通过 Git Integration 自动部署（Cloudflare Dashboard）

如果将 GitHub 仓库直接连接到 Cloudflare Workers（**Workers & Pages > [Worker 名称] > Settings > Builds**），请按以下方式配置 **Build configuration** 和 **Build watch paths**：

- **Build configuration：**
  - **Build command：**`pnpm install && pnpm run build`
  - **Deploy command：**`npx wrangler deploy`
  - **Version command：**`npx wrangler versions upload`
  - **Root directory：**`/frontend`
- **Build watch paths：**
  - **Include paths：**`*`
  - **Exclude paths：**`node_modules/**, .git/`
- **API token：**为正确的账户创建 token，并授予以下权限：
  - **Account > Workers Scripts: Edit**
  - 如果使用 `MIKOROKU_CACHE` 绑定，则需要 **Account > Workers KV Storage: Edit**
  - 通过 Git 进行 Build 和 Deploy 时，需要 **Account > Workers Builds Configuration: Edit**
- 确认 token 的 Account Resources 包含拥有 `rokuyomu` Worker 和 KV 命名空间的账户。不要使用其他账户的 KV 命名空间。
- 如果日志中出现 `code: 10013`，可能是 token 缺少 Workers Scripts 权限、属于其他账户，或未包含目标账户。请按上述权限重新创建 token，或重新连接 Cloudflare Git Integration。

对于受 Turnstile/Cloudflare 保护的来源，请在 Cloudflare Worker 中添加以下 secret：

- `CF_COOKIE_SORARAW_COM`
- `CF_UA_SORARAW_COM`
- `BYPARR_URL`（可选；必须是公网 URL）

请在 **Worker > Settings > Variables** 中设置 cookie 和 user agent，不要放入 `wrangler.jsonc`，也不要提交真实 cookie 值。

#### 方案 B：通过 CLI 手动部署

1. 在 `frontend/wrangler.jsonc` 中填写 KV ID 和 scraper 公网 URL。
2. 登录 Cloudflare：
   ```bash
   cd frontend
   npx wrangler login
   ```
3. 部署：
   ```bash
   pnpm deploy
   ```

`pnpm deploy` 会构建前端并运行 `wrangler deploy`。请在 `scraper-worker/` 目录中另外执行
`pnpm deploy` 部署该 Worker 服务。

---

## 7. 故障排查

| 问题 | 检查事项 |
|------|----------|
| 首页空白或来源请求失败 | 检查 `SCRAPER_BASE_URL` 和 `WORKER_SCRAPER_URL`，并检查两个服务的 `/health`。Worker 来源使用 `scraper-worker/`，其余来源使用 Node scraper。 |
| 某个 Worker 来源生产环境为空但本地正常 | 确认 `WORKER_SCRAPER_URL` 指向正确的 `scraper-worker/` 部署，并确认来源出现在 `/sources`、`/anime/sources` 或 `/movie/sources`。 |
| 某个来源因 challenge 失败 | 该来源可能需要 Byparr；检查 `BYPARR_URL` 以及 scraper 是否能访问 Byparr。 |
| 离线文件夹不可用 | 使用 Chrome/Edge，连接文件夹并授予访问权限。浏览器 ZIP/文件下载仍可作为替代方式。 |
| Anime 无法播放或下载 | 检查 `/api/anime/sources`，尝试其他来源，并确认剧集提供 HLS、MP4 或 embed 视频流。离线剧集下载需要直接 MP4 流。 |
| 历史记录最多显示 80 个标题 | History 页面仍在使用 Browser cache。切换到 Local disk 可将内部上限提高到约 10,000 个标题。 |
| 部署时 KV 失败 | 确认绑定名称为 `MIKOROKU_CACHE`，且 `wrangler.jsonc` 中的命名空间 ID 属于你的 Cloudflare 账户。 |
| 修改依赖后检查失败 | 在 `frontend/` 中运行 `pnpm install`，然后运行 `pnpm check`。 |

---

## 8. 日常开发流程

在不同终端中分别运行 scraper 和前端：

```bash
# 终端 1
cd scraper
npx tsx src/index.ts
```

```bash
# 终端 2
cd scraper-worker
pnpm dev
```

```bash
# 终端 3
cd frontend
pnpm dev
```

Node 适配器位于 `scraper/src/sources/impl/`。Worker 适配器位于
`scraper-worker/src/sources/`。界面位于 `frontend/src/routes/`，共享组件位于
`frontend/src/lib/`。前端不再本地包含或同步 Worker 适配器。

---

## 9. 重要文件

| 文件 | 用途 |
|------|------|
| `frontend/wrangler.jsonc` | Worker 名称、KV 绑定、scraper URL 和 cron 计划 |
| `frontend/src/lib/firebase.ts` | 可选 Firebase 配置 |
| `frontend/src/lib/utils/localFs.ts` | 本地文件夹访问和离线目录命名 |
| `frontend/src/lib/stores/history.ts` | 历史记录管理及各模式的存储限制 |
| `frontend/src/lib/stores/preferences.ts` | 主题、阅读器、下载、隐私和历史记录偏好 |
| `frontend/src/lib/utils/backup.ts` | JSON 备份导出和导入 |
| `scraper/src/index.ts` | Scraper API 入口 |
| `scraper/src/db.ts` | Scraper 响应缓存使用的可选 MongoDB 连接 |
| `scraper/src/lib/fetchWithCf.ts` | Fetch 处理和 Byparr 集成 |

---

## 10. 许可证与贡献

请参阅仓库根目录中的 `LICENSE.txt`。贡献时请遵循项目结构；不要提交 `node_modules/`、包含 secret 的 `.env` 文件，或属于他人的 KV ID。
