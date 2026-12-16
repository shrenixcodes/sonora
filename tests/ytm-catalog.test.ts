import { describe, it, expect, vi } from "vitest";
import { Catalog } from "../src/lib/ytm/catalog";
import { CatalogError, type CatalogRequest } from "../src/lib/ytm/client";

const emptyHome = { contents: {} };

describe("Catalog", () => {
  it("serves Home from its short cache and refetches on request", async () => {
    let time = 0;
    const fetcher = vi.fn(async () => emptyHome);
    const catalog = new Catalog(fetcher, () => time);

    await catalog.getHome();
    time = 60_000;
    await catalog.getHome();
    expect(fetcher).toHaveBeenCalledTimes(1);

    await catalog.getHome({ refresh: true });
    time = 10 * 60_000;
    await catalog.getHome();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("says plainly when YouTube Music's pages come back in a shape Sonora can't read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Real content, but in renderers Sonora does not know.
    const changed = { contents: { someNewLayoutRenderer: { tabs: [{ sections: [{ unknownShelf: {} }] }] } } };
    const catalog = new Catalog(vi.fn(async () => changed));

    for (const load of [() => catalog.getHome(), () => catalog.getExplore(), () => catalog.getArtist("UCx", "Someone")]) {
      const error = await load().then(
        () => null,
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(CatalogError);
      expect((error as CatalogError).reason).toBe("unreadable");
      expect((error as CatalogError).message).toContain("YouTube Music changed how it sends this page");
    }
    vi.restoreAllMocks();
  });

  it("keeps only the most recently opened artist pages cached", async () => {
    const fetcher = vi.fn(async () => ({}));
    const catalog = new Catalog(fetcher);

    for (let i = 0; i < 51; i++) await catalog.getArtist(`UC${i}`);
    expect(fetcher).toHaveBeenCalledTimes(51);

    await catalog.getArtist("UC50");
    expect(fetcher).toHaveBeenCalledTimes(51);
    // The first page fell out of the cache once the 51st arrived.
    await catalog.getArtist("UC0");
    expect(fetcher).toHaveBeenCalledTimes(52);
  });

  it("shares one call between identical requests in flight", async () => {
    let release!: (v: unknown) => void;
    const fetcher = vi.fn(() => new Promise((resolve) => (release = resolve)));
    const catalog = new Catalog(fetcher);

    const a = catalog.searchSongs("lofi");
    const b = catalog.searchSongs("  lofi ");
    release({});
    await Promise.all([a, b]);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("waits for the YouTube Music page to finish loading", async () => {
    const fetcher = vi
      .fn<(r: CatalogRequest, timeoutMs: number) => Promise<unknown>>()
      .mockRejectedValueOnce(new CatalogError("starting", "not-ready"))
      .mockRejectedValueOnce(new CatalogError("starting", "not-ready"))
      .mockResolvedValue({});
    const sleep = vi.fn(async () => {});
    const catalog = new Catalog(fetcher, Date.now, sleep);

    await expect(catalog.searchSongs("jazz")).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("retries a request lost while the page reloads", async () => {
    const fetcher = vi
      .fn<(r: CatalogRequest, timeoutMs: number) => Promise<unknown>>()
      .mockRejectedValueOnce(new CatalogError("slow", "timeout"))
      .mockResolvedValue({});
    const catalog = new Catalog(fetcher, Date.now, async () => {});

    await expect(catalog.getHome()).resolves.toEqual({ chips: [], shelves: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1]).toBeLessThan(15_000);
  });

  it("gives up after a bounded number of attempts", async () => {
    const fetcher = vi.fn(async () => {
      throw new CatalogError("slow", "timeout");
    });
    const catalog = new Catalog(fetcher, Date.now, async () => {});

    await expect(catalog.getHome()).rejects.toMatchObject({ reason: "timeout" });
    expect(fetcher).toHaveBeenCalledTimes(8);
  });

  it("passes other failures straight through", async () => {
    const fetcher = vi.fn(async () => {
      throw new CatalogError("refused", "http-403");
    });
    const catalog = new Catalog(fetcher, Date.now, async () => {});

    await expect(catalog.getHome()).rejects.toMatchObject({ reason: "http-403" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not search for blank text", async () => {
    const fetcher = vi.fn();
    await expect(new Catalog(fetcher).searchSongs("   ")).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("follows continuation pages for long liked-song lists", async () => {
    const row = (videoId: string) => ({
      musicResponsiveListItemRenderer: {
        flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: videoId }] } } }],
        playlistItemData: { videoId },
      },
    });
    const next = (token: string) => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } });
    const pages: Record<string, unknown> = {
      likedSongs: { contents: [row("a"), row("b"), next("P2")] },
      P2: { contents: [row("b"), row("c")] },
    };
    const fetcher = vi.fn(async (r: CatalogRequest) => pages[r.kind === "continuation" ? r.token : r.kind]);
    const catalog = new Catalog(fetcher);

    const liked = await catalog.getLikedSongs();
    expect(liked.tracks.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(liked.complete).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  describe("lists longer than one page", () => {
    const row = (videoId: string) => ({
      musicResponsiveListItemRenderer: {
        flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: videoId }] } } }],
        playlistItemData: { videoId },
      },
    });
    const next = (token: string) => ({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } } });
    /** `count` pages of 100 songs each, chained by continuation tokens. */
    function pagedList(count: number, failAt?: number) {
      const page = (n: number) => ({
        contents: [
          ...Array.from({ length: 100 }, (_, i) => row(`s${n}_${i}`)),
          ...(n + 1 < count ? [next(`P${n + 1}`)] : []),
        ],
      });
      return vi.fn(async (r: CatalogRequest) => {
        if (r.kind !== "continuation") return page(0);
        const n = Number(r.token.slice(1));
        if (n === failAt) throw new CatalogError("YouTube Music did not answer.", "http-500");
        return page(n);
      });
    }

    it("loads every page of a library past the old 2,000 song limit", async () => {
      const liked = await new Catalog(pagedList(25)).getLikedSongs();
      expect(liked.tracks).toHaveLength(2500);
      expect(liked.complete).toBe(true);
    });

    it("keeps the pages that arrived when a later one fails, and says the list is incomplete", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const liked = await new Catalog(pagedList(5, 3)).getLikedSongs();
      expect(liked.tracks).toHaveLength(300);
      expect(liked.complete).toBe(false);
    });

    it("does not cache a playlist that stopped partway, so the next visit tries again", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const fetcher = pagedList(3, 2);
      const catalog = new Catalog(fetcher);
      expect(await catalog.getPlaylistTracks("PLlong")).toHaveLength(200);
      const callsAfterFirst = fetcher.mock.calls.length;
      await catalog.getPlaylistTracks("PLlong");
      expect(fetcher.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    });
  });
  it("loads more Home shelves and falls back to the watch queue for mixes", async () => {
    const shelf = (title: string) => ({
      musicCarouselShelfRenderer: {
        header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: title }] } } },
        contents: [{ musicResponsiveListItemRenderer: { flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } }], playlistItemData: { videoId: title } } }],
      },
    });
    const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
      if (r.kind === "home") return { contents: [shelf("one")], continuations: [{ nextContinuationData: { continuation: "MORE" } }] };
      if (r.kind === "continuation") return { contents: [shelf("two")] };
      if (r.kind === "playlist") return { contents: [] };
      return { contents: [{ playlistPanelVideoRenderer: { videoId: "mixsong", title: { runs: [{ text: "Mix song" }] } } }] };
    });
    const catalog = new Catalog(fetcher, Date.now, undefined, null);

    const home = await catalog.getHome();
    expect(home.shelves.map((s) => s.title)).toEqual(["one"]);
    expect(home.more).toBe("MORE");
    const more = await catalog.getMoreHome(home);
    expect(more.map((s) => s.title)).toEqual(["two"]);
    expect(home.shelves.map((s) => s.title)).toEqual(["one", "two"]);
    expect(home.more).toBeUndefined();
    expect(await catalog.getMoreHome(home)).toEqual([]);

    const mix = await catalog.getPlaylistTracks("RDTMAK5uy_mix");
    expect(mix.map((t) => t.id)).toEqual(["mixsong"]);
    expect(fetcher).toHaveBeenLastCalledWith({ kind: "watchPlaylist", id: "RDTMAK5uy_mix" }, expect.any(Number));
  });

  it("remembers Home between sessions so it can show before the network answers", async () => {
    const saved = new Map<string, string>();
    const store = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
    const fetcher = vi.fn(async () => ({
      contents: [
        {
          musicCarouselShelfRenderer: {
            header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: "Listen again" }] } } },
            contents: [{ musicResponsiveListItemRenderer: { flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "x" }] } } }], playlistItemData: { videoId: "x" } } }],
          },
        },
      ],
    }));

    expect(new Catalog(fetcher, Date.now, undefined, store).peekHome()).toBeNull();
    await new Catalog(fetcher, Date.now, undefined, store).getHome();

    const nextSession = new Catalog(fetcher, Date.now, undefined, store);
    expect(nextSession.peekHome()?.shelves.map((s) => s.title)).toEqual(["Listen again"]);
  });

  it("hands back a playlist's first page at once and streams the rest", async () => {
    const row = (videoId: string) => ({
      musicResponsiveListItemRenderer: {
        flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: videoId }] } } }],
        playlistItemData: { videoId },
      },
    });
    const next = { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "P2" } } } };
    let releasePage2!: () => void;
    const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
      if (r.kind === "playlist") return { contents: [row("a"), row("b"), next] };
      await new Promise<void>((resolve) => (releasePage2 = resolve));
      return { contents: [row("c")] };
    });
    const catalog = new Catalog(fetcher, Date.now, undefined, null);
    const more: string[] = [];

    const first = await catalog.getPlaylistTracks("PL1", (tracks) => more.push(...tracks.map((t) => t.id)));
    expect(first.map((t) => t.id)).toEqual(["a", "b"]);
    expect(more).toEqual([]);

    await vi.waitFor(() => expect(releasePage2).toBeTypeOf("function"));
    releasePage2();
    await vi.waitFor(() => expect(more).toEqual(["c"]));

    // Played again: served whole from the cache, without asking YouTube Music.
    const again = await catalog.getPlaylistTracks("PL1");
    expect(again.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("fetches history from YouTube Music", async () => {
    const row = (videoId: string) => ({
      musicResponsiveListItemRenderer: {
        flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: videoId }] } } }],
        playlistItemData: { videoId },
      },
    });
    const fetcher = vi.fn(async (r: CatalogRequest) => {
      if (r.kind === "history") return { contents: [row("h1"), row("h2")] };
      return {};
    });
    const catalog = new Catalog(fetcher);
    const history = await catalog.getHistory();
    expect(history.map((t) => t.id)).toEqual(["h1", "h2"]);
  });

  it("syncs track rating to YouTube Music", async () => {
    const fetcher = vi.fn(async () => ({}));
    const catalog = new Catalog(fetcher);

    await catalog.rateTrack("song1", true);
    expect(fetcher).toHaveBeenCalledWith({ kind: "rate", videoId: "song1", rating: "LIKE" }, expect.any(Number));

    await catalog.rateTrack("song1", false);
    expect(fetcher).toHaveBeenCalledWith({ kind: "rate", videoId: "song1", rating: "INDIFFERENT" }, expect.any(Number));
  });

  it("reports a rating YouTube Music did not take", async () => {
    const catalog = new Catalog(vi.fn(async () => Promise.reject(new Error("http-403"))));
    await expect(catalog.rateTrack("song1", true)).rejects.toThrow("http-403");
  });

  it("passes search filters and parameters to the fetcher", async () => {
    const fetcher = vi.fn(async () => ({}));
    const catalog = new Catalog(fetcher);

    await catalog.search("Queen", "albums");
    expect(fetcher).toHaveBeenCalledWith(
      { kind: "search", query: "Queen", params: "EgWKAQIYAWoKEAkQBRAKEAMQBA%3D%3D" },
      expect.any(Number),
    );

    await catalog.search("Queen", "playlists");
    expect(fetcher).toHaveBeenCalledWith(
      { kind: "search", query: "Queen", params: "EgWKAQIoAWoKEAkQBRAKEAMQBA%3D%3D" },
      expect.any(Number),
    );
  });

  const searchRow = (videoId: string, title: string, artist: string, duration?: string) => ({
    musicResponsiveListItemRenderer: {
      flexColumns: [
        {
          musicResponsiveListItemFlexColumnRenderer: {
            text: { runs: [{ text: title, navigationEndpoint: { watchEndpoint: { videoId } } }] },
          },
        },
        {
          musicResponsiveListItemFlexColumnRenderer: {
            text: {
              runs: [{ text: artist }, ...(duration ? [{ text: " • " }, { text: duration }] : [])],
            },
          },
        },
      ],
      playlistItemData: { videoId },
    },
  });

  it("includes matching YouTube music-video tracks in song search when Songs misses them", async () => {
    const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
      if (r.kind !== "search") return {};
      if (r.params === "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D") {
        // Songs filter only finds unrelated tracks matching one word ("Fitrat")
        return { contents: { musicShelfRenderer: { contents: [searchRow("songOnly1", "Fitrat", "Entity Paradigm", "4:09")] } } };
      }
      if (!r.params) {
        // Unfiltered search has the exact Top Result card without duration on a secondary video
        return {
          contents: {
            musicCardShelfRenderer: {
              title: { runs: [{ text: "Fitrat ke naray (Official Audio)", navigationEndpoint: { watchEndpoint: { videoId: "MkPSo2GJJDs" } } }] },
              subtitle: { runs: [{ text: "Video" }, { text: " • " }, { text: "Rao Hamza Hayat" }, { text: " • " }, { text: "3:54" }] },
              onTap: { watchEndpoint: { videoId: "MkPSo2GJJDs" } },
            },
            itemSectionRenderer: {
              contents: [searchRow("Oa2sSE2dKT0", "Thora Dar (Official Music Video)", "Rao Hamza Hayat")],
            },
          },
        };
      }
      // Videos filter adds duration metadata for video rows
      return {
        contents: {
          musicShelfRenderer: {
            contents: [
              searchRow("MkPSo2GJJDs", "Fitrat ke naray (Official Audio)", "Rao Hamza Hayat", "3:54"),
              searchRow("Oa2sSE2dKT0", "Thora Dar (Official Music Video)", "Rao Hamza Hayat", "3:54"),
            ],
          },
        },
      };
    });

    const catalog = new Catalog(fetcher);
    const tracks = await catalog.searchSongs("fitrat ke naray rao hamza hayat");

    expect(tracks.map((t) => t.id)).toEqual(["MkPSo2GJJDs", "Oa2sSE2dKT0", "songOnly1"]);
    expect(tracks[0]).toMatchObject({ title: "Fitrat ke naray (Official Audio)", artist: "Rao Hamza Hayat", duration: 234 });
    expect(tracks[1]).toMatchObject({ title: "Thora Dar (Official Music Video)", artist: "Rao Hamza Hayat", duration: 234 });
  });

  it("keeps strong official song matches first and skips extra search requests when Songs already matches", async () => {
    const fetcher = vi.fn(async () => ({
      contents: {
        musicShelfRenderer: {
          contents: [
            searchRow("FXovf5dsRTw", "Despacito", "Luis Fonsi & Daddy Yankee"),
            searchRow("FdMG84qN_98", "Despacito (Remix)", "Luis Fonsi"),
          ],
        },
      },
    }));

    const catalog = new Catalog(fetcher);
    const tracks = await catalog.searchSongs("despacito");

    expect(tracks.map((t) => t.id)).toEqual(["FXovf5dsRTw", "FdMG84qN_98"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("deduplicates a video when an official song with the same title and artist is present", async () => {
    const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
      if (r.kind !== "search") return {};
      if (r.params === "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D") {
        return { contents: { musicShelfRenderer: { contents: [searchRow("9qnqYL0eNNI", "Yellow", "Coldplay")] } } };
      }
      if (!r.params) {
        return {
          contents: {
            musicShelfRenderer: {
              contents: [
                searchRow("yKNxeF4KMsY", "Yellow", "Coldplay"),
                searchRow("mRP72Ib2e9I", "Yellow (Live from UNSTAGED)", "Coldplay"),
              ],
            },
          },
        };
      }
      return { contents: {} };
    });

    const catalog = new Catalog(fetcher);
    const tracks = await catalog.searchSongs("yellow coldplay");

    expect(tracks.map((t) => t.id)).toEqual(["9qnqYL0eNNI", "mRP72Ib2e9I"]);
  });

  it("returns video results when Songs is empty and tolerates failed supplemental searches", async () => {
    const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
      if (r.kind !== "search") return {};
      if (r.params === "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D") return { contents: {} };
      if (!r.params) throw new CatalogError("slow", "timeout");
      return { contents: { musicShelfRenderer: { contents: [searchRow("vid123", "Rare Live Track", "Artist")] } } };
    });

    const catalog = new Catalog(fetcher, Date.now, async () => {});
    const tracks = await catalog.searchSongs("unmatched query");

    expect(tracks.map((t) => t.id)).toEqual(["vid123"]);
  });

  describe("library endpoint caching", () => {
    const row = (videoId: string) => ({
      musicResponsiveListItemRenderer: {
        flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: videoId }] } } }],
        playlistItemData: { videoId },
      },
    });
    const twoRow = (id: string, title: string, pageType: string, playlistId?: string) => ({
      musicTwoRowItemRenderer: {
        title: { runs: [{ text: title }] },
        subtitle: { runs: [{ text: "Subtitle" }] },
        navigationEndpoint: { browseEndpoint: { browseId: id, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType } } } },
        ...(playlistId
          ? { thumbnailOverlay: { musicItemThumbnailOverlayRenderer: { content: { musicPlayButtonRenderer: { playNavigationEndpoint: { watchPlaylistEndpoint: { playlistId } } } } } } }
          : {}),
      },
    });

    it("caches liked songs, history, playlists, albums, and artists briefly and expires after TTL", async () => {
      let time = 0;
      const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
        if (r.kind === "likedSongs") return { contents: [row("like1")] };
        if (r.kind === "history") return { contents: [row("hist1")] };
        if (r.kind === "libraryPlaylists") return { items: [twoRow("VLPL1", "Mix", "MUSIC_PAGE_TYPE_PLAYLIST")] };
        if (r.kind === "libraryAlbums") return { items: [twoRow("MPRE1", "Album", "MUSIC_PAGE_TYPE_ALBUM", "OLAK1")] };
        if (r.kind === "libraryArtists") {
          return {
            items: [{
              musicResponsiveListItemRenderer: {
                navigationEndpoint: { browseEndpoint: { browseId: "UC1", browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: "MUSIC_PAGE_TYPE_ARTIST" } } } },
                flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Artist" }] } } }],
              },
            }],
          };
        }
        return {};
      });
      const cat = new Catalog(fetcher, () => time);

      await cat.getLikedSongs();
      await cat.getHistory();
      await cat.getLibraryPlaylists();
      await cat.getLibraryAlbums();
      await cat.getLibraryArtists();
      expect(fetcher).toHaveBeenCalledTimes(5);

      // Revisits within the short TTL return cached data without fetching
      time = 60_000;
      expect((await cat.getLikedSongs()).tracks.map((t) => t.id)).toEqual(["like1"]);
      expect((await cat.getHistory()).map((t) => t.id)).toEqual(["hist1"]);
      expect((await cat.getLibraryPlaylists()).map((p) => p.id)).toEqual(["PL1"]);
      expect((await cat.getLibraryAlbums()).map((a) => a.id)).toEqual(["OLAK1"]);
      expect((await cat.getLibraryArtists()).map((a) => a.id)).toEqual(["UC1"]);
      expect(fetcher).toHaveBeenCalledTimes(5);

      // Force refresh bypasses the cache
      await cat.getHistory({ refresh: true });
      expect(fetcher).toHaveBeenCalledTimes(6);

      // Expiry after 2 minutes triggers a fresh fetch
      time += 2 * 60_000;
      await cat.getLikedSongs();
      await cat.getLibraryPlaylists();
      expect(fetcher).toHaveBeenCalledTimes(8);

      // clearCache forces fresh fetches immediately
      cat.clearCache();
      await cat.getLibraryAlbums();
      await cat.getLibraryArtists();
      expect(fetcher).toHaveBeenCalledTimes(10);
    });

    it("leaves out a song that was unliked while the list was still loading", async () => {
      const answers: ((value: unknown) => void)[] = [];
      const fetcher = vi.fn((r: CatalogRequest): Promise<unknown> =>
        r.kind === "likedSongs" ? new Promise((resolve) => answers.push(resolve)) : Promise.resolve({}),
      );
      const cat = new Catalog(fetcher);
      const liked = (list: { tracks: { id: string }[] }) => list.tracks.map((t) => t.id);

      const loading = cat.getLikedSongs();
      await cat.rateTrack("s1", false);
      answers[0]({ contents: [row("s1"), row("s2")] });
      expect(liked(await loading)).toEqual(["s2"]);

      // That list was out of date, so it is asked for again; liked elsewhere since, the song is back.
      const again = cat.getLikedSongs();
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]({ contents: [row("s1"), row("s2")] });
      expect(liked(await again)).toEqual(["s1", "s2"]);
    });

    it("invalidates cached liked songs only when rateTrack succeeds", async () => {
      const fetcher = vi
        .fn(async (r: CatalogRequest): Promise<unknown> => {
          if (r.kind === "likedSongs") return { contents: [row("s1")] };
          return {};
        });
      const cat = new Catalog(fetcher);

      await cat.getLikedSongs();
      await cat.getLikedSongs();
      expect(fetcher).toHaveBeenCalledTimes(1);

      fetcher.mockRejectedValueOnce(new Error("http-500"));
      await expect(cat.rateTrack("s2", true)).rejects.toThrow("http-500");
      await cat.getLikedSongs();
      expect(fetcher).toHaveBeenCalledTimes(2); // rateTrack only; likedSongs stayed cached

      await cat.rateTrack("s2", true);
      await cat.getLikedSongs();
      expect(fetcher).toHaveBeenCalledTimes(4); // rateTrack + fresh likedSongs
    });

    it("does not cache incomplete liked songs or history responses", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const next = { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "P2" } } } };
      let failContinuation = true;
      const fetcher = vi.fn(async (r: CatalogRequest): Promise<unknown> => {
        if (r.kind === "continuation") {
          if (failContinuation) throw new CatalogError("fail", "http-500");
          return { contents: [row("p2")] };
        }
        return { contents: [row("p1"), next] };
      });
      const cat = new Catalog(fetcher);

      const first = await cat.getLikedSongs();
      expect(first.complete).toBe(false);
      failContinuation = false;

      const second = await cat.getLikedSongs();
      expect(second.complete).toBe(true);
      expect(second.tracks.map((t) => t.id)).toEqual(["p1", "p2"]);
      expect(fetcher).toHaveBeenCalledTimes(4);

      await cat.getLikedSongs();
      expect(fetcher).toHaveBeenCalledTimes(4);
      vi.restoreAllMocks();
    });

    it("does not store stale responses when clearCache runs mid-flight", async () => {
      let release!: (v: unknown) => void;
      const fetcher = vi.fn(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const cat = new Catalog(fetcher);

      const first = cat.getLibraryPlaylists();
      cat.clearCache();
      release({ items: [twoRow("VL_OLD", "Old Account", "MUSIC_PAGE_TYPE_PLAYLIST")] });
      await first;

      fetcher.mockResolvedValueOnce({ items: [twoRow("VL_NEW", "New Account", "MUSIC_PAGE_TYPE_PLAYLIST")] });
      const second = await cat.getLibraryPlaylists();
      expect(second.map((p) => p.title)).toEqual(["New Account"]);
      expect(fetcher).toHaveBeenCalledTimes(2);
    });
  });
});
