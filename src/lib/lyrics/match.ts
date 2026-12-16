/**
 * Finding a song among LRCLIB's search results.
 *
 * The results are only loosely related to what was asked for, so the first
 * one can be another song, or a live or slowed version whose line times do not
 * fit. Titles on YouTube also carry words that are not part of the title
 * ("(Official Video)"), and uploads by others have the artist in the title
 * ("Artist - Song (Lyrics)") and a channel name where the artist should be.
 */

import type { Track } from "@/types/music";

export interface LyricsCandidate {
  trackName?: string | null;
  artistName?: string | null;
  duration?: number | null;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export interface LyricsMatch<T extends LyricsCandidate = LyricsCandidate> {
  candidate: T;
  /** Whether it is the same recording, as far as the length tells, so its line times fit. */
  timingFits: boolean;
}

/** The difference LRCLIB allows in an exact lookup. Another version of a song is further off. */
const MAX_LENGTH_DIFFERENCE_S = 2;
/** Ranks a result whose length cannot be compared after all that can. */
const UNKNOWN_DIFFERENCE_S = 100_000;

const BRACKETED = /[([{【].*?[)\]}】]/g;
/** "Artist - Song", "Song | Artist | Film", "Artist: Song", "Artist「Song」". */
const TITLE_SEPARATORS = /\s+[-–—~]\s+|\s*[|「」『』]+\s*|:\s+/;
const ARTIST_SEPARATORS = /\s*(?:[,&/;、]|\s[x×]\s|\s(?:and|with|feat|ft|featuring)\b\.?)\s*/i;
const FEATURING = /\s(?:feat|ft|featuring)\b.*$/i;
/** A title's last words when they are about the upload or edition: "… Full Video Song", "… Single Version". */
const UPLOAD_NOTE = (() => {
  const note =
    "(?:un)?official|lyrics?|lyrical|video|audio|visuali[sz]er|mv|m v|hd|hq|uhd|[48]k|vevo|" +
    "(?:\\d{4} )?remaster(?:ed)?(?: \\d{4})?|(?:single|album|radio) (?:version|edit|mix)";
  const filler = "full|new|original|music|song|live|performance";
  return new RegExp(`(?:^| )(?:(?:${filler}) )*(?:${note})(?: (?:${note}|${filler}))*$`);
})();

/** A part of a title that says which version it is and cannot be the artist: "Home - Live". */
const VERSION_NOTE =
  /^(?:live|acoustic|unplugged|instrumental|karaoke|remix|demo|cover|reprise|slowed|sped up)(?: (?:version|session|performance|(?:at|from|in|on) .+))?$/;

/** Lower case, without accents, punctuation or "and" (as often "&"), so two spellings of a name compare equal. */
function plain(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’‘`´]/g, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((word) => word && word !== "and")
    .join(" ");
}

/** The parts of a title that could name the song or its artist. */
function titleParts(title: string): string[] {
  const parts = title
    .normalize("NFKC")
    .replace(BRACKETED, " | ")
    .split(TITLE_SEPARATORS)
    .map((part) => plain(part.replace(FEATURING, "")).replace(UPLOAD_NOTE, ""))
    .filter(Boolean);
  return parts.length > 0 ? parts : [plain(title)];
}

function artistNames(artist: string): string[] {
  const names = artist.replace(BRACKETED, " ").split(ARTIST_SEPARATORS).map(plain);
  return [plain(artist), ...names.filter((name) => name.length > 1)].filter(Boolean);
}

/** When the last line of timed lyrics starts, in seconds. */
function lastLineAt(syncedLyrics: string): number {
  const times = Array.from(syncedLyrics.matchAll(/\[(\d+):(\d{2})/g), ([, minutes, seconds]) => Number(minutes) * 60 + Number(seconds));
  return Math.max(0, ...times);
}

/** What to ask LRCLIB for: the song and its artist, without the words that would find nothing. */
export function lyricsQuery(track: Pick<Track, "title" | "artist">): string {
  const [first, second, ...rest] = titleParts(track.title);
  const artists = artistNames(track.artist);
  // The title names the artist too, unless it names this one further on:
  // "Song | Actor | Artist | Film". A name at the very end is the channel's.
  const namedFurtherOn = rest.slice(0, -1).some((part) => artists.includes(part));
  if (second && !namedFurtherOn && !VERSION_NOTE.test(second)) return `${first} ${second}`;
  const [everyone = "", firstArtist = everyone] = artists;
  return `${firstArtist} ${first}`.trim();
}

/** The best result that really is this song, or null when none of them is. */
export function matchLyrics<T extends LyricsCandidate>(
  track: Pick<Track, "title" | "artist" | "duration">,
  candidates: readonly T[],
): LyricsMatch<T> | null {
  const parts = titleParts(track.title);
  const titles = new Set([plain(track.title), ...parts]);
  const artists = new Set(artistNames(track.artist));
  const words = new Set(`${plain(track.title)} ${plain(track.artist)}`.split(" "));

  let best: LyricsMatch<T> | null = null;
  let bestRank = Infinity;
  for (const candidate of candidates) {
    if (!candidate.syncedLyrics && !candidate.plainLyrics) continue;

    const name = candidate.trackName ?? "";
    const theirParts = titleParts(name);
    const title = [plain(name), ...theirParts].find((part) => titles.has(part));
    if (!title) continue;

    // The artist can also be in a part of either title that is not the song's name.
    const otherParts = parts.filter((part) => part !== title).map((part) => ` ${part} `);
    const byThem =
      artistNames(candidate.artistName ?? "").some(
        (artist) => artists.has(artist) || otherParts.some((part) => part.includes(` ${artist} `)),
      ) || theirParts.some((part) => part !== title && artists.has(part));
    if (!byThem) continue;

    const known = track.duration > 0 && !!candidate.duration;
    const difference = known ? Math.abs(candidate.duration! - track.duration) : UNKNOWN_DIFFERENCE_S;
    // Some entries carry the times of a longer version, past the end of this one.
    const timingFits =
      difference <= MAX_LENGTH_DIFFERENCE_S &&
      lastLineAt(candidate.syncedLyrics ?? "") <= track.duration + MAX_LENGTH_DIFFERENCE_S;
    // "(Punjabi Version)" on a result when the song's title says no such thing.
    const otherVersion = plain(name).replace(UPLOAD_NOTE, "").split(" ").some((word) => !words.has(word));
    // Timed lyrics that fit come first, then results without such a note, then the closest in length.
    const rank =
      (timingFits && candidate.syncedLyrics ? 0 : 10_000_000) + (otherVersion ? 1_000_000 : 0) + difference;
    if (rank < bestRank) {
      bestRank = rank;
      best = { candidate, timingFits };
    }
  }
  return best;
}
