import { afterEach, describe, expect, it, vi } from "vitest";
import { renderShelves } from "../src/components/shelves";
import { createQueuePanel } from "../src/components/queue-panel";
import { playerEngine } from "../src/lib/playback/engine";
import { catalog } from "../src/lib/ytm/catalog";
import type { Track } from "../src/types/music";

const song: Track = { id: "seed", title: "Song", artist: "Artist", duration: 10, artworkUrl: "" };

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe("song radio controls", () => {
  it("starts radio from a Home quick pick without triggering the regular play action", async () => {
    const play = vi.spyOn(playerEngine, "playTrack").mockResolvedValue();
    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(song);
    vi.spyOn(playerEngine, "currentQueue", "get").mockReturnValue([song]);
    vi.spyOn(playerEngine, "extendQueue").mockImplementation(() => {});
    const fetch = vi.spyOn(catalog, "getPlaylistTracks").mockResolvedValue([{ ...song, id: "rec", title: "Another" }]);
    const host = document.createElement("div");
    host.append(...renderShelves([{ title: "Quick picks", layout: "list", tracks: [song], items: [] }]));
    document.body.appendChild(host);
    const radio = host.querySelector<HTMLButtonElement>('.song-radio-btn')!;
    expect(radio.getAttribute("aria-label")).toContain("Song");
    radio.click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("RDAMVMseed"));
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith(song, [song]);
    expect(host.querySelector(".quick-tile__main button")).toBeNull();
  });

  it("shows a radio control for queued songs", () => {
    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(song);
    vi.spyOn(playerEngine, "upcoming", "get").mockReturnValue([{ ...song, id: "next", title: "Next" }]);
    const panel = createQueuePanel();
    expect(panel.querySelector('.queue-row--upcoming .song-radio-btn')?.getAttribute("aria-label")).toContain("Next");
  });

  it("queues radio from the Now playing row without restarting an active track", async () => {
    const play = vi.spyOn(playerEngine, "playTrack").mockResolvedValue();
    const setQueue = vi.spyOn(playerEngine, "setQueue").mockImplementation(() => {});
    vi.spyOn(playerEngine, "isTrackLoaded").mockReturnValue(true);
    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(song);
    vi.spyOn(playerEngine, "currentQueue", "get").mockReturnValue([song]);
    vi.spyOn(playerEngine, "upcoming", "get").mockReturnValue([]);
    vi.spyOn(playerEngine, "currentState", "get").mockReturnValue({
      ...playerEngine.currentState,
      currentTrack: song,
      status: "playing",
      currentTime: 125,
    });
    const extend = vi.spyOn(playerEngine, "extendQueue").mockImplementation(() => {});
    const fetch = vi.spyOn(catalog, "getPlaylistTracks").mockResolvedValue([{ ...song, id: "rec", title: "Another" }]);
    const panel = createQueuePanel();
    const radio = panel.querySelector<HTMLButtonElement>(".queue-row.is-playing .song-radio-btn")!;
    radio.click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("RDAMVMseed"));
    expect(play).not.toHaveBeenCalled();
    expect(setQueue).toHaveBeenCalledWith([song], song);
    expect(extend).toHaveBeenCalledWith(song, [{ ...song, id: "rec", title: "Another" }]);
  });

  it("tells screen readers the radio is ready without a popup on screen", async () => {
    vi.spyOn(playerEngine, "playTrack").mockResolvedValue();
    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(song);
    vi.spyOn(playerEngine, "currentQueue", "get").mockReturnValue([song]);
    vi.spyOn(playerEngine, "extendQueue").mockImplementation(() => {});
    vi.spyOn(catalog, "getPlaylistTracks").mockResolvedValue([{ ...song, id: "rec", title: "Another" }]);
    const host = document.createElement("div");
    host.append(...renderShelves([{ title: "Quick picks", layout: "list", tracks: [song], items: [] }]));
    document.body.appendChild(host);
    host.querySelector<HTMLButtonElement>(".song-radio-btn")!.click();
    await vi.waitFor(() => expect(document.querySelector(".song-radio-status")?.textContent).toMatch(/^Radio ready/));
    const status = document.querySelector(".song-radio-status")!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.classList.contains("visually-hidden")).toBe(true);
  });
});
