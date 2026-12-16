import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Catalog, catalog } from "../src/lib/ytm/catalog";
import type { CatalogRequest } from "../src/lib/ytm/client";
import * as ytmClient from "../src/lib/ytm/client";
import { account } from "../src/lib/ytm/account";
import { renderLibrary } from "../src/views/library";

const runs = (text: string) => ({ runs: [{ text }] });
const pageType = (type: string) => ({ browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: type } } });
const playlist = (n: number) => ({
  musicTwoRowItemRenderer: {
    title: runs(`Playlist ${n}`),
    subtitle: runs("10 songs"),
    navigationEndpoint: { browseEndpoint: { browseId: `VLPL${n}`, ...pageType("MUSIC_PAGE_TYPE_PLAYLIST") } },
  },
});
const album = (n: number) => ({
  musicTwoRowItemRenderer: {
    title: runs(`Album ${n}`),
    subtitle: runs("Artist"),
    navigationEndpoint: { browseEndpoint: { browseId: `MPRE${n}`, ...pageType("MUSIC_PAGE_TYPE_ALBUM") } },
    thumbnailOverlay: { musicItemThumbnailOverlayRenderer: { content: { musicPlayButtonRenderer: { playNavigationEndpoint: { watchPlaylistEndpoint: { playlistId: `OLAK${n}` } } } } } },
  },
});
const artist = (n: number) => ({
  musicResponsiveListItemRenderer: {
    navigationEndpoint: { browseEndpoint: { browseId: `UC${n}`, ...pageType("MUSIC_PAGE_TYPE_ARTIST") } },
    flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: runs(`Artist ${n}`) } }],
  },
});
const PAGE = 25;
const batch = (make: (n: number) => unknown, page: number) => Array.from({ length: PAGE }, (_, i) => make(page * PAGE + i));
const more = (page: number, last: number) =>
  page < last ? { continuations: [{ nextContinuationData: { continuation: `TOKEN${page + 1}` } }] } : {};

/** A library spread over several pages, in the shape YouTube Music sends a grid (or, for artists, a list) in. */
function fakeLibrary(make: (n: number) => unknown, pages: number, failAt = -1) {
  return vi.fn(async (request: CatalogRequest): Promise<unknown> => {
    if (request.kind !== "continuation") {
      return { contents: { gridRenderer: { items: batch(make, 0), ...more(0, pages - 1) } } };
    }
    const page = Number(request.token.replace("TOKEN", ""));
    if (page === failAt) throw new Error("http-500");
    return { continuationContents: { gridContinuation: { items: batch(make, page), ...more(page, pages - 1) } } };
  });
}

describe("libraries longer than one page", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it.each([
    ["playlists", playlist, (c: Catalog) => c.getLibraryPlaylists()],
    ["albums", album, (c: Catalog) => c.getLibraryAlbums()],
    ["artists", artist, (c: Catalog) => c.getLibraryArtists()],
  ])("loads every page of %s", async (_what, make, load) => {
    const fetcher = fakeLibrary(make, 4);
    const library = new Catalog(fetcher);
    expect(await load(library)).toHaveLength(100);
    expect(fetcher).toHaveBeenCalledTimes(4);
    // Coming back to the tab shortly after asks for nothing.
    expect(await load(library)).toHaveLength(100);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("hands over the first page at once and the others as they arrive", async () => {
    const library = new Catalog(fakeLibrary(playlist, 3));
    const arrived: number[] = [];
    const first = await library.getLibraryPlaylists({ onMore: (items) => arrived.push(items.length) });
    expect(first).toHaveLength(25);
    await vi.waitFor(() => expect(arrived).toEqual([25, 25]));
    // Once complete it comes whole, with nothing left to arrive.
    await vi.waitFor(async () => expect(await library.getLibraryPlaylists({ onMore: () => arrived.push(-1) })).toHaveLength(75));
    expect(arrived).toEqual([25, 25]);
  });

  it("keeps what arrived when a later page fails, and asks again next time", async () => {
    const fetcher = fakeLibrary(playlist, 4, 2);
    const library = new Catalog(fetcher);
    expect(await library.getLibraryPlaylists()).toHaveLength(50);
    const before = fetcher.mock.calls.length;
    await library.getLibraryPlaylists();
    expect(fetcher.mock.calls.length).toBeGreaterThan(before);
  });

  it("does not list anything twice", async () => {
    const library = new Catalog(async (request) =>
      request.kind === "continuation"
        ? { continuationContents: { gridContinuation: { items: [playlist(0), playlist(1)] } } }
        : { contents: { gridRenderer: { items: [playlist(0)], ...more(0, 1) } } },
    );
    expect((await library.getLibraryPlaylists()).map((p) => p.title)).toEqual(["Playlist 0", "Playlist 1"]);
  });

  it("adds the later pages to the Playlists tab as they arrive", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    account.update(true);
    let arrive: (items: Array<{ id: string; title: string; subtitle: string; artworkUrl: string }>) => void = () => {};
    const card = (n: number) => ({ id: `PL${n}`, title: `Playlist ${n}`, subtitle: "", artworkUrl: "" });
    vi.spyOn(catalog, "getLibraryPlaylists").mockImplementation(async (options) => {
      arrive = options?.onMore ?? arrive;
      return [card(1)];
    });
    window.location.hash = "#/playlists";
    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibrary(host);
    const titles = () => Array.from(host.querySelectorAll(".card__title"), (node) => node.textContent);
    await vi.waitFor(() => expect(titles()).toEqual(["Playlist 1"]));
    arrive([card(2), card(3)]);
    expect(titles()).toEqual(["Playlist 1", "Playlist 2", "Playlist 3"]);
  });
});
