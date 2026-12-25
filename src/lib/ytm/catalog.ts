/**
 * YouTube Music catalog: Home shelves and song search.
 *
 * Results come from YouTube Music itself (see client.ts), so they reflect the
 * signed-in user's account. Home is cached briefly so moving between views
 * doesn't refetch it; identical requests in flight share one call.
 */

import { BoundedCache } from "@/lib/cache";
import { CatalogError, requestCatalog, type CatalogRequest } from "@/lib/ytm/client";
import {
  parseAccountProfile,
  parseArtistPage,
  parseContinuation,
  parseHomeChips,
  parseHomeShelves,
  parseLibraryAlbums,
  parseLibraryArtists,
  parseLibraryPlaylists,
  parsePlaylistTracks,
  parseSearchCollections,
  parseSearchSongs,
  parseWatchPlaylist,
  type AccountProfile,
  type ArtistPage,
  type HomeChip,
  type HomeCollection,
  type HomeItem,
  type HomePage,
  type HomeShelf,
  type LibraryArtist,
  type LibraryPlaylist,
} from "@/lib/ytm/parse";
import { dedupeById } from "@/lib/tracks";
import type { Track } from "@/types/music";

export type {
  AccountProfile,
  ArtistPage,
  HomeChip,
  HomeCollection,
  HomeItem,
  HomePage,
  HomeShelf,
  LibraryArtist,
  LibraryPlaylist,
};
export { CatalogError };

export type SearchFilter = "songs" | "albums" | "artists" | "playlists" | "videos";

export const SEARCH_FILTER_PARAMS: Record<SearchFilter, string> = {
  songs: "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D",
  albums: "EgWKAQIYAWoKEAkQBRAKEAMQBA%3D%3D",
  artists: "EgWKAQIgAWoKEAkQBRAKEAMQBA%3D%3D",
  playlists: "EgWKAQIoAWoKEAkQBRAKEAMQBA%3D%3D",
  videos: "EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D",
};

/** A list as far as it loaded; `complete` is false when YouTube Music stopped answering partway. */
export interface TrackList {
  tracks: Track[];
  complete: boolean;
}

export interface LibraryOptions<T> {
  refresh?: boolean;
  /** Called with each page after the first as it arrives; the call itself then resolves with the first. */
  onMore?: (more: T[]) => void;
}

export interface SearchResults {
  filter: SearchFilter;
  tracks?: Track[];
  collections?: HomeCollection[];
}

const HOME_TTL_MS = 5 * 60_000;
/** Playlists change rarely; a short cache makes playing one again instant. */
const PLAYLIST_TTL_MS = 10 * 60_000;
/** Library tabs revisit multi-page lists frequently; cache briefly between tab switches. */
const LIBRARY_TTL_MS = 2 * 60_000;
/** A long session browses far more pages than it revisits; keep the recent ones. */
const MAX_CACHED_PLAYLISTS = 30;
const MAX_CACHED_ARTISTS = 50;
/**
 * The YouTube Music page takes a few seconds to load when Sonora starts, and
 * reloads whenever a song is loaded. A request sent while it loads either gets
 * "not-ready" back or is lost with the old page, so both are retried.
 */
const MAX_ATTEMPTS = 8;
const ATTEMPT_TIMEOUT_MS = 6_000;
const NOT_READY_DELAY_MS = 1_000;
/**
 * Long lists arrive in pages of about 100 songs. This only stops a list that
 * never ends; at about 20,000 songs it is far past any real library.
 */
const MAX_LIST_PAGES = 200;
/** Home arrives a few shelves at a time, like the site loading more as you scroll. */
const MAX_HOME_PAGES = 5;
const HOME_SNAPSHOT_KEY = "sonora:home_snapshot";
/** Sending fails outright while the page is still being created at startup. */
const RETRYABLE = new Set(["not-ready", "timeout", "send-failed"]);
/** Minimum strong full-query song matches before searching YouTube Music videos too. */
const MIN_STRONG_SONG_MATCHES = 2;
const STRONG_SONG_WINDOW = 5;

/**
 * Home, Explore and artist pages always have something on them. When YouTube
 * Music answers but nothing can be read, its data has most likely changed
 * shape, and saying so beats showing an empty page.
 */
export const UNREADABLE_MESSAGE =
  "YouTube Music changed how it sends this page, so Sonora can't read it yet. An update to Sonora will fix this.";

function unreadable(what: string): CatalogError {
  console.warn(`[catalog] could not read YouTube Music's ${what}; its data may have changed`);
  return new CatalogError(UNREADABLE_MESSAGE, "unreadable");
}

/** True when the response carries page content at all, as every real Home, Explore or artist page does. */
function hasContent(response: unknown): boolean {
  const contents = (response as { contents?: unknown } | null)?.contents;
  return !!contents && typeof contents === "object" && Object.keys(contents).length > 0;
}

function tokenizeQuery(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function trackMatchScore(queryTokens: string[], track: Track): number {
  if (queryTokens.length === 0) return 0;
  const trackTokens = tokenizeQuery(`${track.title} ${track.artist} ${track.album ?? ""}`);
  let hits = 0;
  for (const qt of queryTokens) {
    if (trackTokens.some((tt) => tt === qt || (qt.length >= 3 && tt.startsWith(qt)))) hits++;
  }
  return hits;
}

function trackIdentityKey(track: Track): string {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  return `${norm(track.title)}::${norm(track.artist)}`;
}

function hasSearchContent(response: unknown): boolean {
  return typeof response === "object" && response !== null && "contents" in response;
}

function needsVideoSupplement(queryTokens: string[], songs: Track[]): boolean {
  if (songs.length === 0) return true;
  if (queryTokens.length === 0) return false;
  if (trackMatchScore(queryTokens, songs[0]) < queryTokens.length) return true;
  const strongCount = songs
    .slice(0, STRONG_SONG_WINDOW)
    .filter((track) => trackMatchScore(queryTokens, track) === queryTokens.length).length;
  return strongCount < MIN_STRONG_SONG_MATCHES;
}

function mergeTrackDetails(primary: Track, fallback?: Track): Track {
  if (!fallback) return primary;
  return {
    ...primary,
    artist: primary.artist || fallback.artist,
    artistId: primary.artistId ?? fallback.artistId,
    album: primary.album ?? fallback.album,
    albumId: primary.albumId ?? fallback.albumId,
    duration: primary.duration || fallback.duration,
    artworkUrl: primary.artworkUrl || fallback.artworkUrl,
  };
}

/**
 * Merges YouTube Music's `Songs` results with playable tracks from unfiltered
 * search (`Top result` + mixed rows) and `Videos` search so music uploaded as
 * YouTube videos shows up alongside official songs without displacing strong
 * official song matches.
 */
function mergeSongAndVideoResults(
  query: string,
  songs: Track[],
  allTracks: Track[],
  videoTracks: Track[],
): Track[] {
  const queryTokens = tokenizeQuery(query);
  const fullScore = queryTokens.length;
  const topResultId = allTracks[0]?.id;
  const videoById = new Map(videoTracks.map((track) => [track.id, track]));
  const songIds = new Set(songs.map((track) => track.id));
  const songKeys = new Set(songs.map(trackIdentityKey));

  const extraMap = new Map<string, Track>();
  for (const candidate of [...allTracks, ...videoTracks]) {
    const enriched = mergeTrackDetails(candidate, videoById.get(candidate.id));
    if (songIds.has(enriched.id) || songKeys.has(trackIdentityKey(enriched))) continue;
    const prev = extraMap.get(enriched.id);
    extraMap.set(enriched.id, prev ? mergeTrackDetails(prev, enriched) : enriched);
  }

  const extras = Array.from(extraMap.values()).map((track, order) => ({
    track,
    score: trackMatchScore(queryTokens, track),
    isTop: track.id === topResultId,
    order,
  }));

  const songScores = songs.map((track) => trackMatchScore(queryTokens, track));
  const maxSongScore = songScores.slice(0, STRONG_SONG_WINDOW).reduce((max, s) => Math.max(max, s), 0);

  let leadSongs: Track[] = [];
  if (fullScore > 0 && songScores[0] === fullScore) {
    let end = 0;
    while (end < songs.length && songScores[end] === fullScore) end++;
    leadSongs = songs.slice(0, end);
  } else if (fullScore > 0) {
    leadSongs = songs.filter((_, i) => songScores[i] === fullScore);
  }
  const leadIds = new Set(leadSongs.map((track) => track.id));

  const byScoreThenTop = (
    a: { score: number; isTop: boolean; order: number },
    b: { score: number; isTop: boolean; order: number },
  ) => b.score - a.score || (a.isTop !== b.isTop ? (a.isTop ? -1 : 1) : a.order - b.order);

  const fullExtras =
    fullScore > 0 ? extras.filter((e) => e.score === fullScore).sort(byScoreThenTop).map((e) => e.track) : [];
  const betterExtras = extras
    .filter((e) => e.score < fullScore && e.score > maxSongScore)
    .sort(byScoreThenTop)
    .map((e) => e.track);
  const peerThreshold = Math.max(2, Math.ceil(fullScore / 2));
  const peerExtras =
    maxSongScore < fullScore
      ? extras
          .filter((e) => e.score < fullScore && e.score > 0 && e.score >= peerThreshold && e.score <= maxSongScore)
          .sort(byScoreThenTop)
          .map((e) => e.track)
      : [];

  const restSongs = songs.filter((track) => !leadIds.has(track.id));
  const usedIds = new Set([...leadSongs, ...fullExtras, ...betterExtras, ...peerExtras, ...restSongs].map((t) => t.id));
  const tailExtras =
    leadSongs.length === 0 && restSongs.length === 0
      ? extras.filter((e) => !usedIds.has(e.track.id)).map((e) => e.track)
      : [];

  return [...leadSongs, ...fullExtras, ...betterExtras, ...peerExtras, ...restSongs, ...tailExtras];
}

type Fetcher = (request: CatalogRequest, timeoutMs: number) => Promise<unknown>;

export class Catalog {
  private home: { page: HomePage; at: number } | null = null;
  private explore: { shelves: HomeShelf[]; at: number } | null = null;
  private inFlight = new Map<string, Promise<unknown>>();
  private playlists = new BoundedCache<string, { tracks: Track[]; at: number }>(MAX_CACHED_PLAYLISTS);
  private artists = new BoundedCache<string, { page: ArtistPage; at: number }>(MAX_CACHED_ARTISTS);
  private library = new Map<string, { value: unknown; at: number }>();
  private cacheEpoch = 0;
  /** Likes and unlikes YouTube Music has taken, counted, and at which count each unliked song came. */
  private ratings = 0;
  private readonly unliked = new Map<string, number>();
  /** How many pages each Home page has loaded, to cap how far it goes. */
  private homePages = new WeakMap<HomePage, number>();

  constructor(
    private readonly fetcher: Fetcher = requestCatalog,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly store: Pick<Storage, "getItem" | "setItem"> | null = globalThis.localStorage ?? null,
  ) {}

  /**
   * The first page of Home: shelves and chips. More shelves come from
   * getMoreHome, so the page can show before all of them arrive. `params` picks
   * a mood or genre chip; filtered pages aren't cached since each chip is its own page.
   */
  async getHome(options: { refresh?: boolean; params?: string } = {}): Promise<HomePage> {
    const filtered = !!options.params;
    if (!filtered && !options.refresh && this.home && this.now() - this.home.at < HOME_TTL_MS) {
      return this.home.page;
    }
    const response = await this.fetch(filtered ? { kind: "home", params: options.params } : { kind: "home" });
    const page: HomePage = { chips: parseHomeChips(response), shelves: parseHomeShelves(response) };
    if (page.shelves.length === 0 && hasContent(response)) throw unreadable("Home");
    const more = parseContinuation(response);
    if (more) page.more = more;
    this.homePages.set(page, 1);
    if (!filtered) {
      this.home = { page, at: this.now() };
      this.saveSnapshot(page);
    }
    return page;
  }

  /** Loads the next shelves of a Home page into it and returns them; empty when there are no more. */
  async getMoreHome(page: HomePage): Promise<HomeShelf[]> {
    const loaded = this.homePages.get(page) ?? 1;
    if (!page.more || loaded >= MAX_HOME_PAGES) return [];
    const response = await this.fetch({ kind: "continuation", token: page.more });
    const shelves = parseHomeShelves(response);
    const next = parseContinuation(response);
    if (next && shelves.length > 0) page.more = next;
    else delete page.more;
    this.homePages.set(page, loaded + 1);
    page.shelves.push(...shelves);
    if (this.home?.page === page) this.saveSnapshot(page);
    return shelves;
  }

  /**
   * Home as last seen, to show instantly while a fresh copy loads: the cached
   * page, or the copy saved by the previous session.
   */
  peekHome(): HomePage | null {
    if (this.home) return this.home.page;
    try {
      const saved = this.store?.getItem(HOME_SNAPSHOT_KEY);
      const page = saved ? (JSON.parse(saved) as HomePage) : null;
      return page && Array.isArray(page.shelves) && Array.isArray(page.chips) ? page : null;
    } catch {
      return null;
    }
  }

  private saveSnapshot(page: HomePage): void {
    try {
      this.store?.setItem(HOME_SNAPSHOT_KEY, JSON.stringify({ chips: page.chips, shelves: page.shelves }));
    } catch {
      // Storage full or unavailable: Home just loads without a head start.
    }
  }

  /** Forgets cached pages so the next request fetches fresh ones. */
  clearCache(): void {
    this.cacheEpoch += 1;
    this.home = null;
    this.explore = null;
    this.playlists.clear();
    this.artists.clear();
    this.library.clear();
  }

  /** Fetches an artist page (top songs, albums, singles, related artists). */
  async getArtist(id: string, fallbackName = ""): Promise<ArtistPage> {
    const cached = this.artists.get(id);
    if (cached && this.now() - cached.at < PLAYLIST_TTL_MS) return cached.page;

    const response = await this.fetch({ kind: "artist", id });
    const page = parseArtistPage(response, id, fallbackName);
    if (page.topSongs.length === 0 && page.shelves.length === 0 && hasContent(response)) {
      throw unreadable("artist page");
    }
    this.artists.set(id, { page, at: this.now() });
    return page;
  }

  /** YouTube Music's Explore page: new releases, charts and trending. */
  async getExplore(): Promise<HomeShelf[]> {
    if (this.explore && this.now() - this.explore.at < HOME_TTL_MS) return this.explore.shelves;
    const response = await this.fetch({ kind: "explore" });
    const shelves = parseHomeShelves(response);
    if (shelves.length === 0 && hasContent(response)) throw unreadable("Explore page");
    this.explore = { shelves, at: this.now() };
    return shelves;
  }

  async search(query: string, filter: SearchFilter = "songs"): Promise<SearchResults> {
    const trimmed = query.trim();
    if (!trimmed) return { filter, tracks: [], collections: [] };
    const params = SEARCH_FILTER_PARAMS[filter];
    const response = await this.fetch({ kind: "search", query: trimmed, params });
    if (filter === "songs") {
      const songs = parseSearchSongs(response);
      const queryTokens = tokenizeQuery(trimmed);
      if (!hasSearchContent(response) || !needsVideoSupplement(queryTokens, songs)) {
        return { filter, tracks: songs };
      }
      const [allResponse, videoResponse] = await Promise.all([
        this.fetch({ kind: "search", query: trimmed }).catch(() => null),
        this.fetch({ kind: "search", query: trimmed, params: SEARCH_FILTER_PARAMS.videos }).catch(() => null),
      ]);
      const allTracks = allResponse ? parseSearchSongs(allResponse) : [];
      const videoTracks = videoResponse ? parseSearchSongs(videoResponse) : [];
      return {
        filter,
        tracks: mergeSongAndVideoResults(trimmed, songs, allTracks, videoTracks),
      };
    }
    if (filter === "videos") {
      return { filter, tracks: parseSearchSongs(response) };
    }
    return { filter, collections: parseSearchCollections(response) };
  }

  async searchSongs(query: string): Promise<Track[]> {
    const results = await this.search(query, "songs");
    return results.tracks ?? [];
  }

  /** One song or video by its id, or null when YouTube Music doesn't have it. */
  async getVideo(videoId: string): Promise<Track | null> {
    const response = await this.fetch({ kind: "video", videoId });
    return parseWatchPlaylist(response).find((track) => track.id === videoId) ?? null;
  }

  /** Name and picture of the signed-in Google account. */
  async getAccountProfile(): Promise<AccountProfile | null> {
    return parseAccountProfile(await this.fetch({ kind: "accountInfo" }));
  }

  /** Songs on the signed-in user's Liked Music playlist. */
  async getLikedSongs(options: { refresh?: boolean } = {}): Promise<TrackList> {
    const since = this.ratings;
    const list = await this.cachedLibrary(
      "likedSongs",
      () => this.fetchTrackList({ kind: "likedSongs" }),
      (res) => res.complete && this.ratings === since,
      options.refresh,
    );
    // A long list takes a while; a song unliked meanwhile can still be on a page that came before.
    const tracks = list.tracks.filter((track) => (this.unliked.get(track.id) ?? 0) <= since);
    return { tracks, complete: list.complete };
  }

  /** Songs in the signed-in user's YouTube Music listening history. */
  async getHistory(options: { refresh?: boolean } = {}): Promise<Track[]> {
    const list = await this.cachedLibrary(
      "history",
      () => this.fetchTrackList({ kind: "history" }),
      (res) => res.complete,
      options.refresh,
    );
    return [...list.tracks];
  }

  /** Likes or removes the like from a track on YouTube Music. Rejects when YouTube Music doesn't take it. */
  async rateTrack(videoId: string, isLiked: boolean): Promise<void> {
    await this.fetch({
      kind: "rate",
      videoId,
      rating: isLiked ? "LIKE" : "INDIFFERENT",
    });
    this.library.delete("likedSongs");
    this.ratings += 1;
    if (isLiked) this.unliked.delete(videoId);
    else this.unliked.set(videoId, this.ratings);
  }

  /** Playlists saved in the signed-in user's library. */
  getLibraryPlaylists(options: LibraryOptions<LibraryPlaylist> = {}): Promise<LibraryPlaylist[]> {
    return this.libraryCards("libraryPlaylists", parseLibraryPlaylists, options);
  }

  /** Albums saved in the signed-in user's library. */
  getLibraryAlbums(options: LibraryOptions<LibraryPlaylist> = {}): Promise<LibraryPlaylist[]> {
    return this.libraryCards("libraryAlbums", parseLibraryAlbums, options);
  }

  /** Artists in the signed-in user's library. */
  getLibraryArtists(options: LibraryOptions<LibraryArtist> = {}): Promise<LibraryArtist[]> {
    return this.libraryCards("libraryArtists", parseLibraryArtists, options);
  }

  /** One kind of saved card. YouTube Music sends about 25 of them at a time. */
  private async libraryCards<T extends { id?: string; title: string }>(
    kind: "libraryPlaylists" | "libraryAlbums" | "libraryArtists",
    parse: (response: unknown) => T[],
    { refresh = false, onMore }: LibraryOptions<T>,
  ): Promise<T[]> {
    const cached = refresh ? undefined : this.recentLibrary<T[]>(kind);
    if (cached) return [...cached];

    const epoch = this.cacheEpoch;
    const response = await this.fetch({ kind });
    const first = parse(response);
    const all = this.followPages(response, first, parse, (item) => item.id ?? item.title, onMore).then((list) => {
      // A list that stopped partway is not cached, so the next visit tries again.
      if (list.complete && epoch === this.cacheEpoch) this.library.set(kind, { value: list.items, at: this.now() });
      return list.items;
    });
    return onMore ? first : all;
  }

  /**
   * Songs of a playlist, album or mix. With `onMore`, resolves with the first
   * page so playback can start at once, and reports later pages as they
   * arrive; without it, resolves with every page. Mixes without a playlist
   * page fall back to their watch queue.
   */
  async getPlaylistTracks(id: string, onMore?: (more: Track[]) => void): Promise<Track[]> {
    const cached = this.playlists.get(id);
    if (cached && this.now() - cached.at < PLAYLIST_TTL_MS) return cached.tracks;

    const remember = (tracks: Track[]) => {
      this.playlists.set(id, { tracks, at: this.now() });
      return tracks;
    };
    const isMix = id.startsWith("RD");
    let response: unknown;
    try {
      response = await this.fetch({ kind: "playlist", id });
    } catch (err) {
      if (!isMix) throw err;
      response = null;
    }
    const first = response ? dedupeById(parsePlaylistTracks(response)) : [];
    if (first.length === 0) {
      return remember(isMix ? parseWatchPlaylist(await this.fetch({ kind: "watchPlaylist", id })) : []);
    }

    // A list that stopped partway is not cached, so the next visit tries again.
    const all = this.fetchRemainingPages(response, first, onMore).then((list) =>
      list.complete ? remember(list.tracks) : list.tracks,
    );
    if (!onMore) return all;
    all.catch((err) => console.warn("[catalog] stopped loading the rest of a playlist:", err));
    return first;
  }

  private async cachedLibrary<T>(
    key: string,
    load: () => Promise<T>,
    shouldCache: (value: T) => boolean = () => true,
    refresh = false,
  ): Promise<T> {
    const cached = refresh ? undefined : this.recentLibrary<T>(key);
    if (cached !== undefined) return cached;
    const epoch = this.cacheEpoch;
    const value = await load();
    if (epoch === this.cacheEpoch && shouldCache(value)) {
      this.library.set(key, { value, at: this.now() });
    }
    return value;
  }

  /** What a library tab loaded within the last couple of minutes. */
  private recentLibrary<T>(key: string): T | undefined {
    const cached = this.library.get(key);
    return cached && this.now() - cached.at < LIBRARY_TTL_MS ? (cached.value as T) : undefined;
  }

  private async fetchTrackList(request: CatalogRequest): Promise<TrackList> {
    const response = await this.fetch(request);
    return this.fetchRemainingPages(response, dedupeById(parsePlaylistTracks(response)));
  }

  private async fetchRemainingPages(
    response: unknown,
    first: Track[],
    onMore?: (more: Track[]) => void,
  ): Promise<TrackList> {
    const { items, complete } = await this.followPages(response, first, parsePlaylistTracks, (t) => t.id, onMore);
    return { tracks: items, complete };
  }

  /** Follows a list's continuation pages, reporting what is new on each to `onMore`. */
  private async followPages<T>(
    response: unknown,
    first: T[],
    parse: (response: unknown) => T[],
    keyOf: (item: T) => string,
    onMore?: (more: T[]) => void,
  ): Promise<{ items: T[]; complete: boolean }> {
    const items = [...first];
    const seen = new Set(first.map(keyOf));
    for (let page = 1; page < MAX_LIST_PAGES; page++) {
      const token = parseContinuation(response);
      if (!token) return { items, complete: true };
      try {
        response = await this.fetch({ kind: "continuation", token });
      } catch (err) {
        // Keep the pages that arrived rather than losing the whole list.
        console.warn(`[catalog] a list stopped loading after ${items.length} items:`, err);
        return { items, complete: false };
      }
      const more = parse(response).filter((item) => !seen.has(keyOf(item)) && (seen.add(keyOf(item)), true));
      if (more.length === 0) return { items, complete: true };
      items.push(...more);
      onMore?.(more);
    }
    return { items, complete: !parseContinuation(response) };
  }

  private fetch(request: CatalogRequest): Promise<unknown> {
    const key = JSON.stringify(request);
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const pending = this.fetchWithStartupRetry(request).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, pending);
    return pending;
  }

  private async fetchWithStartupRetry(request: CatalogRequest): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.fetcher(request, ATTEMPT_TIMEOUT_MS);
      } catch (err) {
        const retryable = err instanceof CatalogError && RETRYABLE.has(err.reason);
        if (!retryable || attempt >= MAX_ATTEMPTS) throw err;
        if (err.reason !== "timeout") await this.sleep(NOT_READY_DELAY_MS);
      }
    }
  }
}

export const catalog = new Catalog();
