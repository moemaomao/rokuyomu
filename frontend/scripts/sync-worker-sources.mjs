#!/usr/bin/env node
/**
 * Sync worker sources from scraper → frontend
 *
 * - worker-sources.json adalah allowlist khusus source yang perlu dijalankan di Worker.
 * - Source scraper biasa tetap ditemukan melalui katalog scraper dan tidak perlu masuk allowlist ini.
 * - Baca daftar ID dari scripts/worker-sources.json
 * - Scan scraper/src/sources/impl/{manga,novel,anime,movie}/*.ts
 * - Match berdasarkan `id = '...'` di dalam file
 * - Copy folder family/ (MadaraSource, ThemesiaSource, …) ke workerSources/family/
 * - Copy + rewrite import path ke frontend/src/lib/server/workerSources/impl/
 * - Generate ulang index.ts (source IDs + loaders)
 *
 * Usage:
 *   node scripts/sync-worker-sources.mjs
 *   # atau
 *   pnpm sync-worker-sources
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Paths
const ROOT = path.resolve(__dirname, '../..'); // rokuyomu/
const FRONTEND = path.resolve(__dirname, '..'); // frontend/
const SCRAPER_MANGA = path.join(ROOT, 'scraper/src/sources/impl/manga');
const SCRAPER_NOVEL = path.join(ROOT, 'scraper/src/sources/impl/novel');
const SCRAPER_ANIME = path.join(ROOT, 'scraper/src/sources/impl/anime');
const SCRAPER_MOVIE = path.join(ROOT, 'scraper/src/sources/impl/movie');
const SCRAPER_FAMILY = path.join(ROOT, 'scraper/src/sources/family');
const SCRAPER_BASE_ANIME = path.join(ROOT, 'scraper/src/sources/BaseAnimeSource.ts');
const WORKER_ROOT = path.join(FRONTEND, 'src/lib/server/workerSources');
const WORKER_IMPL = path.join(WORKER_ROOT, 'impl');
const WORKER_MANGA_IMPL = path.join(WORKER_IMPL, 'manga');
const WORKER_NOVEL_IMPL = path.join(WORKER_IMPL, 'novel');
const WORKER_ANIME_IMPL = path.join(WORKER_IMPL, 'anime');
const WORKER_MOVIE_IMPL = path.join(WORKER_IMPL, 'movie');
const WORKER_FAMILY = path.join(WORKER_ROOT, 'family');
const WORKER_INDEX = path.join(WORKER_ROOT, 'index.ts');
const WORKER_MOVIE_INDEX = path.join(WORKER_ROOT, 'movie.ts');
const IDS_FILE = path.join(__dirname, 'worker-sources.json');
const BUILTIN_MANGA_SOURCES = [];
const BUILTIN_ANIME_SOURCES = [
	{ id: 'anisail', filename: 'Anisail.ts', className: 'AnisailSource' },
	{ id: 'hanime', filename: 'Hanime.ts', className: 'HanimeSource' },
	{ id: 'nekopoi', filename: 'NekoPoi.ts', className: 'NekoPoiSource' },
	{ id: 'samehadaku', filename: 'Samehadaku.ts', className: 'SamehadakuSource' }
];

// ---------- helpers ----------

function readJson(file) {
	return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function ensureDir(dir) {
	if (!fs.existsSync(dir)) {
		fs.mkdirSync(dir, { recursive: true });
	}
}

function extractIdAndClass(content, filename) {
	const idMatch =
		content.match(/^\s*id\s*=\s*['"]([^'"]+)['"]/m) ||
		content.match(/^\s*const\s+SOURCE_ID\s*=\s*['"]([^'"]+)['"]/m);
	if (!idMatch) return null;

	const id = idMatch[1].trim().toLowerCase();

	const classMatch = content.match(/export\s+class\s+(\w+)/);
	if (!classMatch) {
		console.warn(`  ⚠  Tidak menemukan "export class" di ${filename}`);
		return null;
	}

	return {
		id,
		className: classMatch[1],
		filename
	};
}

function scanScraperSources() {
	const map = new Map();
	const dirs = [
		{ dir: SCRAPER_MANGA, label: 'manga' },
		{ dir: SCRAPER_NOVEL, label: 'novel' },
		{ dir: SCRAPER_ANIME, label: 'anime' },
		{ dir: SCRAPER_MOVIE, label: 'movie' }
	];

	for (const { dir, label } of dirs) {
		if (!fs.existsSync(dir)) {
			console.warn(`  ⚠  Folder tidak ada: ${dir}`);
			continue;
		}
		const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
		for (const file of files) {
			const full = path.join(dir, file);
			const content = fs.readFileSync(full, 'utf8');
			const info = extractIdAndClass(content, file);
			if (info) {
				map.set(info.id, { ...info, absPath: full, kind: label });
			}
		}
	}

	return map;
}

function rewriteImportsForWorker(content) {
	let out = content;

	out = out
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/family\/([^'"]+)['"]/g,
			"from '../family/$1'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/family\/([^'"]+)['"]/g,
			"from '../family/$1'"
		)
		.replace(
			/from\s+['"]\.\.\/family\/([^'"]+)['"]/g,
			"from '../family/$1'"
		);

	out = out
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../BaseSource'")
		.replace(/from\s+['"]\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../BaseSource'")
		.replace(/from\s+['"]\.\.\/BaseSource(?:\.js)?['"]/g, "from '../BaseSource'");

	// types-manga
	out = out
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../types-manga'")
		.replace(/from\s+['"]\.\.\/types-manga(?:\.js)?['"]/g, "from '../types-manga'");

	// types (alias manga types di scraper)
	out = out
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types(?:\.js)?['"]/g, "from '../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/types(?:\.js)?['"]/g, "from '../types-manga'")
		.replace(/from\s+['"]\.\.\/types(?:\.js)?['"]/g, "from '../types-manga'");

	// types-novel
	out = out
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types-novel(?:\.js)?['"]/g, "from '../types-novel'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-novel(?:\.js)?['"]/g, "from '../types-novel'")
		.replace(/from\s+['"]\.\.\/types-novel(?:\.js)?['"]/g, "from '../types-novel'");

	// fetchWithCf
	out = out
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/server\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/server\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/lib\/server\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/server\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		);

	return out;
}

function rewriteImportsForMangaWorker(content) {
	return content
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/family\/([^'"]+)['"]/g, "from '../../family/$1'")
		.replace(/from\s+['"]\.\.\/\.\.\/family\/([^'"]+)['"]/g, "from '../../family/$1'")
		.replace(/from\s+['"]\.\.\/family\/([^'"]+)['"]/g, "from '../../family/$1'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../../BaseSource'")
		.replace(/from\s+['"]\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../../BaseSource'")
		.replace(/from\s+['"]\.\.\/BaseSource(?:\.js)?['"]/g, "from '../../BaseSource'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/types-manga(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/types(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/types(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g, "from '../../../fetchWithCf'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/cfCookieJar(?:\.js)?['"]/g, "from '../../../cfCookieJar'");
}

function rewriteImportsForNovelWorker(content) {
	return content
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/family\/([^'"]+)['"]/g, "from '../../family/$1'")
		.replace(/from\s+['"]\.\.\/\.\.\/family\/([^'"]+)['"]/g, "from '../../family/$1'")
		.replace(/from\s+['"]\.\.\/family\/([^'"]+)['"]/g, "from '../../family/$1'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../../BaseSource'")
		.replace(/from\s+['"]\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../../BaseSource'")
		.replace(/from\s+['"]\.\.\/BaseSource(?:\.js)?['"]/g, "from '../../BaseSource'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types-novel(?:\.js)?['"]/g, "from '../../types-novel'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-novel(?:\.js)?['"]/g, "from '../../types-novel'")
		.replace(/from\s+['"]\.\.\/types-novel(?:\.js)?['"]/g, "from '../../types-novel'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/types-manga(?:\.js)?['"]/g, "from '../../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g, "from '../../../fetchWithCf'")
		.replace(/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/cfCookieJar(?:\.js)?['"]/g, "from '../../../cfCookieJar'");
}

function rewriteImportsForAnimeWorker(content) {
	let out = content;

	out = out
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/cfCookieJar(?:\.js)?['"]/g,
			"from '../../../cfCookieJar'"
		);

	return out;
}

function rewriteImportsForMovieWorker(content) {
	return content
		.replace(
			/from\s+['"]\.\.\/\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/\.\.\/types-movie(?:\.js)?['"]/g,
			"from '../../../sources/types-movie'"
		);
}

function rewriteImportsForAnimeBase(content) {
	return content
		.replace(
			/from\s+['"]\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/lib\/cfCookieJar(?:\.js)?['"]/g,
			"from '../cfCookieJar'"
		);
}

function rewriteImportsForFamily(content) {
	let out = content;

	out = out
		.replace(/from\s+['"]\.\.\/\.\.\/BaseSource(?:\.js)?['"]/g, "from '../BaseSource'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-manga(?:\.js)?['"]/g, "from '../types-manga'")
		.replace(/from\s+['"]\.\.\/\.\.\/types-novel(?:\.js)?['"]/g, "from '../types-novel'")
		.replace(/from\s+['"]\.\.\/\.\.\/types(?:\.js)?['"]/g, "from '../types-manga'");

	out = out
		.replace(
			/from\s+['"]\.\.\/\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		)
		.replace(
			/from\s+['"]\.\.\/lib\/fetchWithCf(?:\.js)?['"]/g,
			"from '../../fetchWithCf'"
		);

	return out;
}

function copyAndRewrite(srcAbs, destAbs, rewriter) {
	const raw = fs.readFileSync(srcAbs, 'utf8');
	let rewritten = rewriter(raw);
	rewritten = ensureSourceMeta(rewritten);
	fs.writeFileSync(destAbs, rewritten, 'utf8');
}

function ensureSourceMeta(content) {
	if (/\n\s*meta\s*=/.test(content)) return content;

	const idMatch =
		content.match(/^\s*id\s*=\s*['"]([^'"]+)['"]/m) ||
		content.match(/^\s*const\s+SOURCE_ID\s*=\s*['"]([^'"]+)['"]/m);
	const classMatch = content.match(/export\s+class\s+(?:\w+)/);
	if (!idMatch || !classMatch) return content;

	const classIndex = content.indexOf(classMatch[0]);
	const braceIndex = content.indexOf('{', classIndex);
	if (braceIndex < 0) return content;

	return (
		content.slice(0, braceIndex + 1) +
		"\n\tmeta = { flag: 'un', lang: 'Other', isR18: false }; " +
		content.slice(braceIndex + 1)
	);
}

function syncFamilyFolder() {
	if (!fs.existsSync(SCRAPER_FAMILY)) {
		console.log('ℹ  Tidak ada scraper/src/sources/family — skip family sync');
		return;
	}

	ensureDir(WORKER_FAMILY);

	const files = fs.readdirSync(SCRAPER_FAMILY).filter((f) => f.endsWith('.ts'));
	const needed = new Set(files);

	for (const file of fs.readdirSync(WORKER_FAMILY).filter((f) => f.endsWith('.ts'))) {
		if (!needed.has(file)) {
			fs.unlinkSync(path.join(WORKER_FAMILY, file));
			console.log(`🗑  Family dihapus: ${file}`);
		}
	}

	console.log('\n📁 Syncing family bases:');
	for (const file of files) {
		const src = path.join(SCRAPER_FAMILY, file);
		const dest = path.join(WORKER_FAMILY, file);
		copyAndRewrite(src, dest, rewriteImportsForFamily);
		console.log(`   ✓ family/${file}`);
	}
}

function syncBaseSources() {
	if (!fs.existsSync(SCRAPER_BASE_ANIME)) {
		console.log('ℹ  Tidak ada scraper/src/sources/BaseAnimeSource.ts — skip base anime sync');
		return;
	}

	const dest = path.join(WORKER_ROOT, 'BaseAnimeSource.ts');
	copyAndRewrite(SCRAPER_BASE_ANIME, dest, rewriteImportsForAnimeBase);
	console.log('   ✓ BaseAnimeSource.ts');
}

function generateIndex(ids, sourceMap) {
	const builtinMangaIds = BUILTIN_MANGA_SOURCES.map((source) => source.id);
	const mangaNovelIds = ids.filter((id) => {
		const kind = sourceMap.get(id)?.kind;
		return kind === 'manga' || kind === 'novel';
	});
	const mangaIds = new Set([
		...builtinMangaIds,
		...mangaNovelIds
	]);
	const sortedIds = [...mangaIds].sort();
	const novelIds = [...mangaNovelIds]
		.filter((id) => sourceMap.get(id)?.kind === 'novel')
		.sort();
	const animeSources = new Map(BUILTIN_ANIME_SOURCES.map((source) => [source.id, source]));
	for (const id of ids) {
		const info = sourceMap.get(id);
		if (info.kind === 'anime' && !animeSources.has(id)) {
			animeSources.set(id, {
				id,
				filename: info.filename,
				className: info.className
			});
		}
	}
	const sortedAnimeSources = [...animeSources.values()].sort((left, right) =>
		left.id.localeCompare(right.id)
	);

	const loadersLines = sortedIds
		.map((id) => {
			const info = sourceMap.get(id);
			if (!info) return null;
			const moduleName = info.filename.replace(/\.ts$/, '');
			const folder = info.kind === 'novel' ? 'novel' : 'manga';
			return `\t${id}: async () => new (await import('./impl/${folder}/${moduleName}')).${info.className}(),`;
		})
		.filter(Boolean)
		.join('\n');

	const idsLiteral = sortedIds.map((id) => `\t'${id}'`).join(',\n');
	const novelIdsLiteral = novelIds.map((id) => `\t'${id}'`).join(',\n');
	const animeIdsLiteral = sortedAnimeSources.map((source) => `\t'${source.id}'`).join(',\n');
	const animeLoadersLines = sortedAnimeSources
		.map((source) => {
			const moduleName = source.filename.replace(/\.ts$/, '');
			return `\t${source.id}: async () => new (await import('./impl/anime/${moduleName}')).${source.className}(),`;
		})
		.join('\n');

	const header = `/**
 * Worker-local sources — HANYA source yang diblokir outbound IP Vercel.
 *
 * File ini DIGENERATE otomatis oleh scripts/sync-worker-sources.mjs
 * Jangan edit manual. Edit daftar ID di scripts/worker-sources.json lalu jalankan:
 *
 *   pnpm sync-worker-sources
 *
 * Lazy load: module adapter hanya di-import saat source tersebut benar-benar dipakai.
 * WORKER_NOVEL_SOURCE_IDS hanya subset novel dari allowlist Worker, untuk fallback jika scraper tidak tersedia.
 *
 * Alur:
 *   UI → CF Worker → (worker source?) → dynamic import + parse lokal (Cheerio)
 *                  → (else)           → fetch JSON ke scraper Vercel/Render
 */

import type { IMangaSource } from './types-manga';
import type { IAnimeSource } from './types-anime';

export const WORKER_SOURCE_IDS = new Set([
${idsLiteral}
]);

export const WORKER_NOVEL_SOURCE_IDS = new Set([
${novelIdsLiteral}
]);

export const WORKER_ANIME_SOURCE_IDS = new Set([
${animeIdsLiteral}
]);

const instanceCache = new Map<string, IMangaSource>();

const loaders: Record<string, () => Promise<IMangaSource>> = {
${loadersLines}
};

const animeInstanceCache = new Map<string, IAnimeSource>();

const animeLoaders: Record<string, () => Promise<IAnimeSource>> = {
${animeLoadersLines}
};

export function isWorkerSource(sourceId: string): boolean {
	return WORKER_SOURCE_IDS.has(sourceId);
}

export function isWorkerAnimeSource(sourceId: string): boolean {
	return WORKER_ANIME_SOURCE_IDS.has(sourceId);
}

export async function getWorkerSource(sourceId: string): Promise<IMangaSource> {
	const cached = instanceCache.get(sourceId);
	if (cached) return cached;

	const loader = loaders[sourceId];
	if (!loader) {
`;

	const throwLine =
		'\t\tthrow new Error(`Worker source "${sourceId}" not registered`);\n';

	const footer = `
	}

	const src = await loader();
	instanceCache.set(sourceId, src);
	return src;
}

export async function getWorkerAnimeSource(sourceId: string): Promise<IAnimeSource> {
	const cached = animeInstanceCache.get(sourceId);
	if (cached) return cached;

	const loader = animeLoaders[sourceId];
	if (!loader) {
		throw new Error(\`Worker anime source "\${sourceId}" not registered\`);
	}

	const source = await loader();
	animeInstanceCache.set(sourceId, source);
	return source;
}
`;

	return header + throwLine + footer;
}

function generateMovieIndex(ids, sourceMap) {
	const movieSources = ids
		.map((id) => sourceMap.get(id))
		.filter((source) => source?.kind === 'movie')
		.sort((left, right) => left.id.localeCompare(right.id));
	const idsLiteral = movieSources.map((source) => `\t'${source.id}'`).join(',\n');
	const loadersLines = movieSources
		.map((source) => {
			const moduleName = source.filename.replace(/\.ts$/, '');
			return `\t${source.id}: async () => new (await import('./impl/movie/${moduleName}')).${source.className}(),`;
		})
		.join('\n');

	return `import type { IMovieSource } from '../sources/types-movie';

export const WORKER_MOVIE_SOURCE_IDS = new Set<string>([
${idsLiteral}
]);

const instanceCache = new Map<string, IMovieSource>();
const loaders: Record<string, () => Promise<IMovieSource>> = {
${loadersLines}
};

export function isWorkerMovieSource(sourceId: string): boolean {
	return WORKER_MOVIE_SOURCE_IDS.has(sourceId.toLowerCase());
}

export async function getWorkerMovieSource(sourceId: string): Promise<IMovieSource> {
	const id = sourceId.toLowerCase();
	const cached = instanceCache.get(id);
	if (cached) return cached;

	const loader = loaders[id];
	if (!loader) {
		throw new Error(\`Worker movie source "\${sourceId}" not registered\`);
	}

	const source = await loader();
	instanceCache.set(id, source);
	return source;
}

export async function getWorkerMovieSourceList(): Promise<Array<{ id: string; name: string }>> {
	return Promise.all(
		[...WORKER_MOVIE_SOURCE_IDS].map(async (id) => {
			const source = await getWorkerMovieSource(id);
			return { id: source.id, name: source.name };
		})
	);
}
`;
}

// ---------- main ----------

function main() {
	console.log('🔄 Syncing worker sources...\n');

	if (!fs.existsSync(IDS_FILE)) {
		console.error(`❌ File daftar ID tidak ditemukan: ${IDS_FILE}`);
		process.exit(1);
	}

	if (
		!fs.existsSync(SCRAPER_MANGA) &&
		!fs.existsSync(SCRAPER_NOVEL) &&
		!fs.existsSync(SCRAPER_ANIME) &&
		!fs.existsSync(SCRAPER_MOVIE)
	) {
		console.error(`❌ Folder scraper impl tidak ditemukan:`);
		console.error(`   ${SCRAPER_MANGA}`);
		console.error(`   ${SCRAPER_NOVEL}`);
		console.error(`   ${SCRAPER_ANIME}`);
		console.error(`   ${SCRAPER_MOVIE}`);
		process.exit(1);
	}

	const configuredIds = readJson(IDS_FILE);
	if (!Array.isArray(configuredIds) || configuredIds.length === 0) {
		console.error('❌ worker-sources.json harus berisi array ID source Worker');
		process.exit(1);
	}

	if (configuredIds.some((id) => typeof id !== 'string' || !id.trim())) {
		console.error('❌ Semua ID di worker-sources.json harus berupa string yang tidak kosong');
		process.exit(1);
	}

	const requestedIds = configuredIds.map((id) => id.trim().toLowerCase());
	if (new Set(requestedIds).size !== requestedIds.length) {
		console.error('❌ worker-sources.json tidak boleh berisi ID duplikat');
		process.exit(1);
	}

	console.log(`📋 Requested IDs (${requestedIds.length}):`);
	console.log('   ' + requestedIds.join(', ') + '\n');

	const sourceMap = scanScraperSources();
	console.log(`🔍 Ditemukan ${sourceMap.size} source di scraper (manga + novel + anime + movie)\n`);

	const missing = [];
	const found = [];

	for (const id of requestedIds) {
		if (sourceMap.has(id)) {
			found.push(id);
		} else {
			missing.push(id);
		}
	}

	if (missing.length) {
		console.error('❌ Source berikut TIDAK ditemukan di scraper:');
		missing.forEach((id) => console.error(`   - ${id}`));
		console.error(
			'\nPastikan adapter ada di scraper/src/sources/impl/{manga,novel,anime,movie}/ dan punya id serta class export.'
		);
		process.exit(1);
	}

	syncFamilyFolder();
	console.log('\n📁 Syncing base sources:');
	syncBaseSources();

	ensureDir(WORKER_IMPL);
	ensureDir(WORKER_MANGA_IMPL);
	ensureDir(WORKER_NOVEL_IMPL);
	ensureDir(WORKER_ANIME_IMPL);
	ensureDir(WORKER_MOVIE_IMPL);

	const mangaNovelSources = found
		.map((id) => sourceMap.get(id))
		.filter((source) => source.kind === 'manga' || source.kind === 'novel');
	const builtinMangaSources = BUILTIN_MANGA_SOURCES
		.map((source) => sourceMap.get(source.id))
		.filter(Boolean);
	const animeSources = found
		.map((id) => sourceMap.get(id))
		.filter((source) => source.kind === 'anime');
	const existingFiles = fs.readdirSync(WORKER_IMPL).filter((f) => f.endsWith('.ts'));
	const neededFilenames = new Set(builtinMangaSources.map((source) => source.filename));

	for (const file of existingFiles) {
		if (!neededFilenames.has(file)) {
			fs.unlinkSync(path.join(WORKER_IMPL, file));
			console.log(`🗑  Dihapus (tidak lagi di list): ${file}`);
		}
	}

	const neededMangaFilenames = new Set([
		...mangaNovelSources
			.filter((source) => source.kind === 'manga')
			.map((source) => source.filename),
		...builtinMangaSources.map((source) => source.filename)
	]);
	for (const file of fs.readdirSync(WORKER_MANGA_IMPL).filter((f) => f.endsWith('.ts'))) {
		if (!neededMangaFilenames.has(file)) {
			fs.unlinkSync(path.join(WORKER_MANGA_IMPL, file));
			console.log(`🗑  Manga dihapus (tidak lagi di list): ${file}`);
		}
	}

	const neededNovelFilenames = new Set(
		mangaNovelSources
			.filter((source) => source.kind === 'novel')
			.map((source) => source.filename)
	);
	for (const file of fs.readdirSync(WORKER_NOVEL_IMPL).filter((f) => f.endsWith('.ts'))) {
		if (!neededNovelFilenames.has(file)) {
			fs.unlinkSync(path.join(WORKER_NOVEL_IMPL, file));
			console.log(`🗑  Novel dihapus (tidak lagi di list): ${file}`);
		}
	}

	const protectedAnimeFilenames = new Set(BUILTIN_ANIME_SOURCES.map((source) => source.filename));
	const neededAnimeFilenames = new Set([
		...protectedAnimeFilenames,
		...animeSources.map((source) => source.filename)
	]);
	for (const file of fs.readdirSync(WORKER_ANIME_IMPL).filter((f) => f.endsWith('.ts'))) {
		if (!neededAnimeFilenames.has(file)) {
			fs.unlinkSync(path.join(WORKER_ANIME_IMPL, file));
			console.log(`🗑  Anime dihapus (tidak lagi di list): ${file}`);
		}
	}

	const movieSources = found
		.map((id) => sourceMap.get(id))
		.filter((source) => source.kind === 'movie');
	const neededMovieFilenames = new Set(movieSources.map((source) => source.filename));
	for (const file of fs.readdirSync(WORKER_MOVIE_IMPL).filter((f) => f.endsWith('.ts'))) {
		if (!neededMovieFilenames.has(file)) {
			fs.unlinkSync(path.join(WORKER_MOVIE_IMPL, file));
			console.log(`🗑  Movie dihapus: ${file}`);
		}
	}

	console.log('\n📦 Copying adapter files:');
	for (const id of found) {
		const info = sourceMap.get(id);
		const hasWorkerSpecificAdapter =
			info.kind === 'anime' && BUILTIN_ANIME_SOURCES.some((source) => source.id === id);
		if (hasWorkerSpecificAdapter) {
			continue;
		}
		const isAnime = info.kind === 'anime';
		const isMovie = info.kind === 'movie';
		const isNovel = info.kind === 'novel';
		const isManga = info.kind === 'manga';
		const dest = path.join(
			isAnime
				? WORKER_ANIME_IMPL
				: isMovie
					? WORKER_MOVIE_IMPL
					: isNovel
						? WORKER_NOVEL_IMPL
						: isManga
							? WORKER_MANGA_IMPL
							: WORKER_IMPL,
			info.filename
		);
		copyAndRewrite(
			info.absPath,
			dest,
			isAnime
				? rewriteImportsForAnimeWorker
				: isMovie
					? rewriteImportsForMovieWorker
					: isNovel
						? rewriteImportsForNovelWorker
						: rewriteImportsForMangaWorker
		);
		console.log(`   ✓ ${info.filename}  (${id} → ${info.className}) [${info.kind}]`);
	}

	const copiedMangaFiles = found
		.map((id) => sourceMap.get(id))
		.filter((info) => info?.kind === 'manga');
	const needsCanvaHelper = copiedMangaFiles.some((info) =>
		fs.readFileSync(info.absPath, 'utf8').includes('canva2Descramble')
	);
	if (needsCanvaHelper) {
		const helperSource = path.join(SCRAPER_MANGA, 'canva2Descramble.ts');
		const helperDest = path.join(WORKER_MANGA_IMPL, 'canva2Descramble.ts');
		if (fs.existsSync(helperSource)) {
			copyAndRewrite(helperSource, helperDest, rewriteImportsForMangaWorker);
			console.log('   ✓ canva2Descramble.ts  (shared Soraraw/Mangarsw helper)');
		}
	}

	for (const builtin of builtinMangaSources) {
		const dest = path.join(WORKER_MANGA_IMPL, builtin.filename);
		copyAndRewrite(
			builtin.absPath,
			dest,
			rewriteImportsForMangaWorker
		);
		console.log(`   ✓ ${builtin.filename}  (${builtin.id} → ${builtin.className}) [builtin manga]`);
	}

	for (const kind of ['manga', 'novel', 'anime', 'movie']) {
		const implDir = path.join(WORKER_IMPL, kind);
		if (!fs.existsSync(implDir)) continue;
		for (const file of fs.readdirSync(implDir).filter((name) => name.endsWith('.ts'))) {
			const dest = path.join(implDir, file);
			const ensured = ensureSourceMeta(fs.readFileSync(dest, 'utf8'));
			fs.writeFileSync(dest, ensured, 'utf8');
		}
	}

	// Generate index.ts
	const indexContent = generateIndex(found, sourceMap);
	fs.writeFileSync(WORKER_INDEX, indexContent, 'utf8');
	console.log(`\n📝 Generated: ${path.relative(FRONTEND, WORKER_INDEX)}`);

	const movieIndexContent = generateMovieIndex(found, sourceMap);
	fs.writeFileSync(WORKER_MOVIE_INDEX, movieIndexContent, 'utf8');
	console.log(`📝 Generated: ${path.relative(FRONTEND, WORKER_MOVIE_INDEX)}`);

	console.log('\n✅ Sync selesai!');
	const totalSourceIds = new Set([
		...found,
		...BUILTIN_ANIME_SOURCES.map((source) => source.id)
	]);
	console.log(`   Total worker sources: ${totalSourceIds.size} + ${movieSources.length} movie`);
	console.log('\nLanjut deploy dengan: pnpm deploy');
}

main();
