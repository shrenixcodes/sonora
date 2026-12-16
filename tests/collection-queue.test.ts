import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/types/music";

const song = (n: number): Track => ({ id: `s${String(n).padStart(10, "0")}`, title: `Song ${n}`, artist: "Artist", duration: 100, artworkUrl: "" });
const page = (from: number) => Array.from({ length: 100 }, (_, i) => song(from + i));

/** YouTube Music sends a long list about 100 songs at a time. */
let sendMore: (more: Track[]) => void = () => {};
vi.mock("../src/lib/ytm/catalog", async (original) => ({
  ...(await original<typeof import("../src/lib/ytm/catalog")>()),
  catalog: {
    getPlaylistTracks: async (_id: string, onMore: (more: Track[]) => void) => {
      sendMore = onMore;
      return page(0);
    },
    getLikedSongs: async () => ({ tracks: [], complete: true }),
    clearCache: () => {},
  },
}));
vi.mock("../src/lib/lyrics/providers", () => ({ lyricsService: { getLyrics: async () => null } }));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));
vi.mock("../src/lib/playback/ytm-bridge", () => ({
  ytmBridge: { available: true, control: async () => {}, onState: async () => () => {} },
}));
window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;

const { playYtmCollection, renderCollection } = await import("../src/views/collection");
const { playerEngine } = await import("../src/lib/playback/engine");

describe("playing a long playlist while it is still loading", () => {
  let host: HTMLElement;
  const button = (label: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label)!;
  const queued = () => playerEngine.currentQueue.length;

  beforeEach(async () => {
    localStorage.clear();
    if (playerEngine.currentState.shuffle) playerEngine.toggleShuffle();
    playerEngine.setQueue([song(9_000)], song(9_000));
    window.location.hash = "#/playlist?source=ytm&id=PLlong&kind=playlist&title=Long";
    document.body.innerHTML = "<div id='host'></div>";
    host = document.getElementById("host")!;
    renderCollection(host);
    await vi.waitFor(() => expect(host.querySelectorAll(".track-row")).toHaveLength(100));
  });

  it("queues every song, not just the ones there when Play was pressed", () => {
    button("Play").click();
    expect(queued()).toBe(100);
    sendMore(page(100));
    sendMore(page(200));
    expect(queued()).toBe(300);
    expect(playerEngine.upcoming.map((t) => t.id)).toEqual([...page(0), ...page(100), ...page(200)].slice(1).map((t) => t.id));
  });

  it("does so from a song further down the list, too", () => {
    host.querySelectorAll<HTMLElement>(".track-row")[4].click();
    sendMore(page(100));
    expect(playerEngine.currentTrack?.id).toBe(song(4).id);
    expect(playerEngine.upcoming).toHaveLength(195);
  });

  it("shuffles the late songs in with the rest instead of leaving them for last", () => {
    button("Shuffle").click();
    const next = playerEngine.upcoming[0].id;
    sendMore(page(100));
    sendMore(page(200));
    expect(queued()).toBe(300);
    // The song about to play does not change under the user.
    expect(playerEngine.upcoming[0].id).toBe(next);
    const firstHundred = new Set(page(0).map((t) => t.id));
    const late = playerEngine.upcoming.slice(0, 99).filter((t) => !firstHundred.has(t.id));
    expect(late.length).toBeGreaterThan(30);
  });

  it("keeps filling the queue after the page is left", () => {
    button("Play").click();
    host.remove();
    sendMore(page(100));
    expect(queued()).toBe(200);
  });

  it("leaves the queue alone when the list was only looked at", () => {
    // Something else is playing that happens to start with the same song.
    playerEngine.setQueue([song(0), song(5_000)], song(0));
    sendMore(page(100));
    expect(queued()).toBe(2);
  });

  it("does not bring back songs the user cleared", () => {
    button("Play").click();
    playerEngine.clearQueue();
    sendMore(page(100));
    expect(queued()).toBe(1);
  });

  it("does not join another list that starts with the same song", () => {
    button("Play").click();
    playerEngine.setQueue([song(0)], song(0));
    sendMore(page(100));
    expect(queued()).toBe(1);
  });

  it("goes on adding after its first song was taken out", () => {
    button("Shuffle").click();
    const first = playerEngine.upcoming.findIndex((t) => t.id === song(0).id);
    if (first >= 0) playerEngine.removeUpcoming(first);
    const before = queued();
    sendMore(page(100));
    expect(queued()).toBe(before + 100);
  });

  it("does not start a slow list after something else was picked", async () => {
    const list = playYtmCollection("PLslow");
    void playerEngine.playTrack(song(7_000), [song(7_000)]);
    await list;
    expect(playerEngine.currentTrack?.id).toBe(song(7_000).id);

    const [, second] = [playYtmCollection("PLone"), playYtmCollection("PLtwo")];
    await second;
    expect(playerEngine.currentTrack?.id).toBe(song(0).id);
  });

  it("stops adding once something else is playing", () => {
    button("Play").click();
    void playerEngine.playTrack(song(7_000), [song(7_000), song(7_001)]);
    sendMore(page(100));
    expect(queued()).toBe(2);
  });
});
