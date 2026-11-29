import type { Track } from "@/types/music";

/** Keeps the first (most recent) entry for each track id. */
export function dedupeById(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    if (seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
}

/**
 * Rows show artwork at 40–56 CSS px, but track artwork is stored at 544 px for
 * the player and Now Playing. Asking Google's image server for a copy sized to
 * the row (at up to 3× display scaling) keeps a long playlist from downloading
 * and decoding hundreds of 544 px covers (about 1.2 MB each once decoded).
 * URLs without a size suffix, such as video thumbnails, are returned unchanged.
 */
export function thumbnailUrl(url: string, cssPx: number): string {
  if (!url) return url;
  const px = Math.ceil(cssPx * 3);
  return url.replace(/=w(\d+)-h(\d+)/, (match, w: string, h: string) =>
    Number(w) <= px && Number(h) <= px ? match : `=w${px}-h${px}`,
  );
}
