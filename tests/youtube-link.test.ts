import { afterEach, describe, expect, it, vi } from "vitest";
import { searchQuery } from "../src/lib/search-query";
import { videoIdFromLink } from "../src/lib/youtube-link";
import { Catalog, catalog, CatalogError } from "../src/lib/ytm/catalog";
import { playerEngine } from "../src/lib/playback/engine";
import { storage } from "../src/lib/storage";
import { renderSearch } from "../src/views/search";
import type { Track } from "../src/types/music";

const ID = "dQw4w9WgXcQ";
const LINK = `https://youtu.be/${ID}?si=share`;
const song: Track = { id: ID, title: "Never Gonna Give You Up", artist: "Rick Astley", duration: 214, artworkUrl: "" };

describe("videoIdFromLink", () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&si=abc`,
    `https://m.youtube.com/watch?list=PL123&v=${ID}&t=42s`,
    `http://youtube.com/watch?v=${ID}#top`,
    `  ${LINK}  `,
    `https://youtube.com/shorts/${ID}?feature=share`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `HTTPS://WWW.YouTube.com/watch?v=${ID}`,
    `youtube.com/watch?v=${ID}`,
    `youtu.be/${ID}`,
  ])("reads the video from %s", (link) => expect(videoIdFromLink(link)).toBe(ID));

  it.each([
    "",
    "never gonna give you up",
    "AC/DC",
    ID,
    "https://www.youtube.com/",
    "https://www.youtube.com/watch?v=short",
    "https://music.youtube.com/playlist?list=PL1234567890",
    "https://www.youtube.com/@RickAstleyYT",
    `https://example.com/watch?v=${ID}`,
    `https://youtube.com.example.com/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
  ])("leaves %j to the ordinary search", (text) => expect(videoIdFromLink(text)).toBeNull());
});

describe("Catalog.getVideo", () => {
  const panel = (videoId: string) => ({
    contents: {
      playlistPanelVideoRenderer: {
        videoId,
        title: { runs: [{ text: song.title }] },
        longBylineText: { runs: [{ text: song.artist }] },
        lengthText: { runs: [{ text: "3:34" }] },
      },
    },
  });

  it("asks for the video and returns it as a track", async () => {
    const fetcher = vi.fn(async () => panel(ID));
    expect(await new Catalog(fetcher).getVideo(ID)).toMatchObject({ id: ID, title: song.title, artist: song.artist, duration: 214 });
    expect(fetcher).toHaveBeenCalledWith({ kind: "video", videoId: ID }, expect.any(Number));
  });

  it("never passes off another song as the linked one", async () => {
    expect(await new Catalog(async () => panel("aaaaaaaaaaa")).getVideo(ID)).toBeNull();
    expect(await new Catalog(async () => ({ contents: {} })).getVideo(ID)).toBeNull();
  });
});

describe("a link in the search field", () => {
  function openSearch(query: string): HTMLElement {
    window.location.hash = "#/search";
    searchQuery.set(query);
    const host = document.createElement("main");
    document.body.appendChild(host);
    renderSearch(host);
    return host;
  }
  const filters = (host: HTMLElement) => host.querySelector<HTMLElement>(".search__filters")!;

  afterEach(() => {
    document.body.replaceChildren();
    searchQuery.set("");
    vi.restoreAllMocks();
  });

  it("shows just the linked song and plays it", async () => {
    vi.spyOn(storage, "getSettings").mockReturnValue({ ...storage.getSettings(), autoPlayNext: false });
    const search = vi.spyOn(catalog, "search");
    const getVideo = vi.spyOn(catalog, "getVideo").mockResolvedValue(song);
    const playTrack = vi.spyOn(playerEngine, "playTrack").mockResolvedValue();
    const host = openSearch(LINK);

    await vi.waitFor(() => expect(host.querySelectorAll(".track-row")).toHaveLength(1));
    expect(getVideo).toHaveBeenCalledWith(ID);
    expect(search).not.toHaveBeenCalled();
    expect(filters(host).hidden).toBe(true);

    host.querySelector<HTMLElement>(".track-row")!.click();
    expect(playTrack).toHaveBeenCalledWith(song, [song]);
  });

  it("says so when there is nothing at the link", async () => {
    vi.spyOn(catalog, "getVideo").mockResolvedValue(null);
    const host = openSearch(LINK);
    await vi.waitFor(() => expect(host.textContent).toContain("Nothing at that link"));
  });

  it("offers to try again when the lookup fails", async () => {
    const getVideo = vi.spyOn(catalog, "getVideo").mockRejectedValueOnce(new CatalogError("Too slow.", "timeout")).mockResolvedValue(song);
    const host = openSearch(LINK);
    await vi.waitFor(() => expect(host.textContent).toContain("Couldn't open that link"));
    host.querySelector<HTMLButtonElement>(".btn")!.click();
    await vi.waitFor(() => expect(host.querySelector(".track-row")).not.toBeNull());
    expect(getVideo).toHaveBeenCalledTimes(2);
  });

  it("ignores a link's answer once the search has moved on, and brings the filters back", async () => {
    let answer!: (track: Track) => void;
    vi.spyOn(catalog, "getVideo").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    vi.spyOn(catalog, "search").mockResolvedValue({ filter: "songs", tracks: [] });
    const host = openSearch(LINK);
    searchQuery.set("something else");
    await vi.waitFor(() => expect(host.textContent).toContain("No songs found"));
    answer(song);
    await Promise.resolve();
    expect(host.querySelector(".track-row")).toBeNull();
    expect(filters(host).hidden).toBe(false);
  });
});
