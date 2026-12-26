import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workerDir = path.resolve(scriptDir, '..');
const rootDir = path.resolve(workerDir, '..');
const configPath = path.join(scriptDir, 'worker-sources.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

function normalizeIds(items) {
	return [...new Set(items.map((id) => String(id).trim().toLowerCase()).filter(Boolean))]
		.sort();
}

function replaceSet(source, name, ids, style = 'multiline') {
	const regex = new RegExp(`export const ${name} = new Set(?:<[^>]+>)?\\(\\[([\\s\\S]*?)\\]\\);`);
	if (!regex.test(source)) {
		throw new Error(`Could not find export const ${name} in generated file`);
	}

	const body = style === 'compact'
		? `[${ids.map((id) => `'${id}'`).join(',')}]`
		: `[\n${ids.map((id, index) => `\t'${id}'${index === ids.length - 1 ? '' : ','}`).join('\n')}\n]`;
	const generic = name === 'WORKER_MOVIE_SOURCE_IDS' ? '<string>' : '';
	return source.replace(regex, `export const ${name} = new Set${generic}(${body});`);
}

function replaceSetFront(source, name, ids) {
	const regex = new RegExp(`export const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`);
	if (!regex.test(source)) {
		throw new Error(`Could not find export const ${name} in frontend workerSourceIds.ts`);
	}
	const body = `[\n${ids.map((id, index) => `\t'${id}'${index === ids.length - 1 ? '' : ','}`).join('\n')}\n]`;
	return source.replace(regex, `export const ${name} = new Set(${body});`);
}

const manga = normalizeIds(config.manga);
const novel = normalizeIds(config.novel);
const anime = normalizeIds(config.anime);
const movie = normalizeIds(config.movie);

const unknownNovel = novel.filter((id) => !manga.includes(id));

if (unknownNovel.length) {
	throw new Error(`Novel IDs missing from manga allowlist: ${unknownNovel.join(', ')}`);
}

const workerIndexPath = path.join(workerDir, 'src', 'sources', 'index.ts');
let workerIndex = fs.readFileSync(workerIndexPath, 'utf8');
workerIndex = replaceSet(workerIndex, 'WORKER_SOURCE_IDS', manga);
workerIndex = replaceSet(workerIndex, 'WORKER_NOVEL_SOURCE_IDS', novel);
workerIndex = replaceSet(workerIndex, 'WORKER_ANIME_SOURCE_IDS', anime);
fs.writeFileSync(workerIndexPath, workerIndex);

const workerMoviePath = path.join(workerDir, 'src', 'sources', 'movie.ts');
let workerMovie = fs.readFileSync(workerMoviePath, 'utf8');
workerMovie = replaceSet(workerMovie, 'WORKER_MOVIE_SOURCE_IDS', movie);
fs.writeFileSync(workerMoviePath, workerMovie);

const frontendIdsPath = path.join(rootDir, 'frontend', 'src', 'lib', 'server', 'workerSourceIds.ts');
let frontendIds = fs.readFileSync(frontendIdsPath, 'utf8');
frontendIds = replaceSetFront(frontendIds, 'WORKER_SOURCE_IDS', manga);
frontendIds = replaceSetFront(frontendIds, 'WORKER_NOVEL_SOURCE_IDS', novel);
frontendIds = replaceSetFront(frontendIds, 'WORKER_ANIME_SOURCE_IDS', anime);
frontendIds = replaceSetFront(frontendIds, 'WORKER_MOVIE_SOURCE_IDS', movie);
fs.writeFileSync(frontendIdsPath, frontendIds);

console.log(`Synced ${manga.length} manga, ${novel.length} novel, ${anime.length} anime, and ${movie.length} movie worker sources.`);
