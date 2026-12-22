import type { Manga } from "$lib/server/sources/types";
import type { MovieTitle } from "$lib/server/sources/types-movie";

function episodeCount(movie: MovieTitle): number | undefined {
  const values = [movie.totalEpisodes, movie.episodeBadge];
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0)
      return value;
    if (typeof value !== "string") continue;

    const match =
      value.match(/\b(?:eps?|episodes?)\s*[:.]?\s*(\d+(?:\.\d+)?)/i) ||
      value.match(/^\s*(\d+(?:\.\d+)?)\s*$/);
    const count = match ? Number(match[1]) : NaN;
    if (Number.isFinite(count) && count > 0) return count;
  }
}

export function toMovieBrowseManga(
  movie: MovieTitle,
  fallbackSourceId: string,
): Manga {
  const isSeries = movie.contentType === "series";
  return {
    id: movie.id,
    title: movie.title,
    cover: movie.cover || "",
    sourceId: movie.sourceId || fallbackSourceId,
    type: isSeries ? "series" : "movie",
    status: movie.status,
    lang: movie.lang,
    latestChapter: isSeries ? episodeCount(movie) : undefined,
    year: movie.year,
  };
}

export function filterMovieBrowseType(mangas: Manga[], type: string): Manga[] {
  if (type !== "movie" && type !== "series") return mangas;
  return mangas.filter((manga) => manga.type === type);
}
