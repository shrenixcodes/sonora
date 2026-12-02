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
 * Rows show artwork at 40–56 CSS px and cards at 144–180 CSS px, while track
 * artwork is stored at 544 px for the player and Now Playing. Asking Google's
 * image server for a copy sized to the slot keeps long lists and grids from
 * downloading and decoding hundreds of 544 px covers (~1.2 MB each decoded).
 * URLs without a size suffix, such as video thumbnails, are returned unchanged.
 */
export function thumbnailUrl(url: string, cssPx: number, scale = 3): string {
  if (!url) return url;
  const px = Math.ceil(cssPx * scale);
  return url.replace(/=w(\d+)-h(\d+)/, (match, w: string, h: string) =>
    Number(w) <= px && Number(h) <= px ? match : `=w${px}-h${px}`,
  );
}
