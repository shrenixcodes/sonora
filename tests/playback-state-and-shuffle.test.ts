import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaybackEngine, playerEngine, type PlaybackBridge } from "../src/lib/playback/engine";
import { DEFAULT_SETTINGS, storage } from "../src/lib/storage";
import { account } from "../src/lib/ytm/account";
import { catalog } from "../src/lib/ytm/catalog";
import * as ytmClient from "../src/lib/ytm/client";
import { renderArtist } from "../src/views/artist";
import { renderCollection } from "../src/views/collection";
import { renderLibrary } from "../src/views/library";
import { renderSearch } from "../src/views/search";
import { createPlayer } from "../src/components/player";
import { likes } from "../src/lib/likes";
import { searchQuery } from "../src/lib/search-query";
import type { Track } from "../src/types/music";

const tracks: Track[] = [
  { id: "t1", title: "Track One", artist: "Artist A", album: "Album A", duration: 180, artworkUrl: "" },
  { id: "t2", title: "Track Two", artist: "Artist B", album: "Album B", duration: 190, artworkUrl: "" },
  { id: "t3", title: "Track Three", artist: "Artist C", album: "Album C", duration: 200, artworkUrl: "" },
  { id: "t4", title: "Track Four", artist: "Artist D", album: "Album D", duration: 210, artworkUrl: "" },
];

function fakeBridge(): PlaybackBridge {
  return {
    available: true,
    control: vi.fn(async () => {}),
    onState: vi.fn(async () => {}),
  };
}

describe("Playback startup state, shuffle randomization, and account likes", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("sonora:discord_rpc_migrated", "true");
    account.update(false);
    window.location.hash = "#/";
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("restores isMuted from zero startup volume and persists shuffle and repeat", () => {
    storage.saveSettings({ volume: 0, shuffle: true, repeat: "one" });

    const restored = new PlaybackEngine(fakeBridge());
    expect(restored.currentState).toMatchObject({
      volume: 0,
      isMuted: true,
      shuffle: true,
      repeat: "one",
    });

    restored.toggleShuffle();
    restored.cycleRepeat();

    expect(storage.getSettings()).toMatchObject({
      ...DEFAULT_SETTINGS,
      volume: 0,
      shuffle: false,
      repeat: "off",
    });

    const reopened = new PlaybackEngine(fakeBridge());
    expect(reopened.currentState).toMatchObject({
      volume: 0,
      isMuted: true,
      shuffle: false,
      repeat: "off",
    });
  });

  it("starts shuffled playback on a random track rather than track index 0", async () => {
    const engine = new PlaybackEngine(fakeBridge());
    const playSpy = vi.spyOn(engine, "playTrack");

    await engine.playShuffled(tracks, () => 0.75);

    expect(engine.currentState.shuffle).toBe(true);
    expect(storage.getSettings().shuffle).toBe(true);
    expect(playSpy).toHaveBeenCalledWith(tracks[3], tracks);
    expect(engine.currentTrack?.id).toBe("t4");
  });

  it("routes view Shuffle buttons through playShuffled", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    const playShuffled = vi.spyOn(playerEngine, "playShuffled").mockResolvedValue();
    storage.toggleLike(tracks[0]);
    storage.toggleLike(tracks[1]);

    const libHost = document.createElement("div");
    window.location.hash = "#/liked";
    renderLibrary(libHost);
    const libButtons = Array.from(libHost.querySelectorAll("button"));
    libButtons.find((btn) => btn.textContent?.includes("Shuffle"))!.click();
    expect(playShuffled).toHaveBeenCalledTimes(1);

    playShuffled.mockClear();
    storage.savePlaylist({
      id: "pl_mix",
      title: "Mix",
      tracks,
      trackCount: tracks.length,
      isCustom: true,
    });
    const colHost = document.createElement("div");
    document.body.appendChild(colHost);
    window.location.hash = "#/playlist?source=local&id=pl_mix";
    renderCollection(colHost);
    Array.from(colHost.querySelectorAll("button")).find((btn) => btn.textContent?.includes("Shuffle"))!.click();
    expect(playShuffled).toHaveBeenCalledWith(tracks);

    playShuffled.mockClear();
    vi.spyOn(catalog, "getPlaylistTracks").mockResolvedValue(tracks);
    const ytmColHost = document.createElement("div");
    document.body.appendChild(ytmColHost);
    window.location.hash = "#/playlist?source=ytm&id=PL_YTM&kind=playlist&title=Cloud";
    renderCollection(ytmColHost);
    await vi.waitFor(() => {
      const shuffle = Array.from(ytmColHost.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes("Shuffle"),
      );
      expect(shuffle?.disabled).toBe(false);
    });
    Array.from(ytmColHost.querySelectorAll("button")).find((btn) => btn.textContent?.includes("Shuffle"))!.click();
    expect(playShuffled).toHaveBeenCalledWith(tracks);

    playShuffled.mockClear();
    vi.spyOn(catalog, "getArtist").mockResolvedValue({
      id: "UC_ART",
      name: "Artist A",
      artworkUrl: "",
      topSongs: tracks,
      shelves: [],
    });
    const artHost = document.createElement("div");
    document.body.appendChild(artHost);
    window.location.hash = "#/artist?id=UC_ART&name=Artist%20A";
    renderArtist(artHost);
    await vi.waitFor(() => {
      const shuffle = Array.from(artHost.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes("Shuffle"),
      );
      expect(shuffle?.disabled).toBe(false);
    });
    Array.from(artHost.querySelectorAll("button")).find((b) => b.textContent?.includes("Shuffle"))!.click();
    expect(playShuffled).toHaveBeenCalledWith(tracks);
  });

  it("says when Liked Music loaded only partly, and keeps hearts it already knew", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    // Views left open by earlier tests also reload on sign-in, so answer by phase, not by call.
    let interrupted = false;
    vi.spyOn(catalog, "getLikedSongs").mockImplementation(async () =>
      interrupted ? { tracks: [tracks[2]], complete: false } : { tracks: [tracks[0], tracks[1]], complete: true },
    );
    account.update(true);
    await vi.waitFor(() => expect(likes.isLiked("t2")).toBe(true));
    interrupted = true;

    const host = document.createElement("div");
    document.body.appendChild(host);
    window.location.hash = "#/liked";
    renderLibrary(host);

    await vi.waitFor(() => expect(host.querySelectorAll(".track-row")).toHaveLength(1));
    expect(host.textContent).toContain("YouTube Music stopped answering after 1 of your likes");
    // Likes the partial list never reached keep their heart.
    expect(likes.isLiked("t1")).toBe(true);
    expect(likes.isLiked("t2")).toBe(true);
    expect(likes.isLiked("t3")).toBe(true);
  });

  it("enables unliking account-synced tracks in Liked Music", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    account.update(true);
    vi.spyOn(catalog, "getLikedSongs").mockResolvedValue({ tracks: [tracks[0], tracks[1]], complete: true });
    const rateTrack = vi.spyOn(catalog, "rateTrack").mockResolvedValue();

    const host = document.createElement("div");
    document.body.appendChild(host);
    window.location.hash = "#/liked";
    renderLibrary(host);

    await vi.waitFor(() => {
      expect(host.querySelectorAll(".track-row")).toHaveLength(2);
    });

    const firstLikeBtn = host.querySelector<HTMLButtonElement>('.track-row[data-track-id="t1"] .track-row__like-btn')!;
    expect(firstLikeBtn.disabled).toBe(false);

    firstLikeBtn.click();

    expect(rateTrack).toHaveBeenCalledWith("t1", false);
    expect(storage.isLiked("t1")).toBe(false);
    expect(host.querySelectorAll(".track-row")).toHaveLength(1);
    expect(host.querySelector('.track-row[data-track-id="t2"]')).not.toBeNull();
  });

  it("shows songs liked on YouTube Music as liked in search, artist, playlist pages and the player bar", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    vi.spyOn(catalog, "getLikedSongs").mockResolvedValue({ tracks: [tracks[0]], complete: true });
    account.update(true);
    await vi.waitFor(() => expect(likes.isLiked("t1")).toBe(true));
    expect(storage.isLiked("t1")).toBe(false);

    const heart = (host: ParentNode, id: string) =>
      host.querySelector<HTMLButtonElement>(`.track-row[data-track-id="${id}"] .track-row__like-btn`);

    vi.spyOn(catalog, "search").mockResolvedValue({ filter: "songs", tracks: [tracks[0], tracks[1]] });
    searchQuery.set("track");
    const searchHost = document.createElement("div");
    document.body.appendChild(searchHost);
    window.location.hash = "#/search";
    renderSearch(searchHost);
    await vi.waitFor(() => expect(heart(searchHost, "t1")).not.toBeNull());
    expect(heart(searchHost, "t1")!.getAttribute("aria-pressed")).toBe("true");
    expect(heart(searchHost, "t2")!.getAttribute("aria-pressed")).toBe("false");
    searchQuery.set("");

    vi.spyOn(catalog, "getArtist").mockResolvedValue({ id: "UC_ART", name: "Artist A", artworkUrl: "", topSongs: tracks, shelves: [] });
    const artistHost = document.createElement("div");
    document.body.appendChild(artistHost);
    window.location.hash = "#/artist?id=UC_ART&name=Artist%20A";
    renderArtist(artistHost);
    await vi.waitFor(() => expect(heart(artistHost, "t1")).not.toBeNull());
    expect(heart(artistHost, "t1")!.getAttribute("aria-pressed")).toBe("true");

    vi.spyOn(catalog, "getPlaylistTracks").mockResolvedValue(tracks);
    const playlistHost = document.createElement("div");
    document.body.appendChild(playlistHost);
    window.location.hash = "#/playlist?source=ytm&id=PL_YTM&kind=playlist&title=Cloud";
    renderCollection(playlistHost);
    await vi.waitFor(() => expect(heart(playlistHost, "t1")).not.toBeNull());
    expect(heart(playlistHost, "t1")!.getAttribute("aria-pressed")).toBe("true");

    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(tracks[0]);
    const bar = createPlayer();
    document.body.appendChild(bar);
    playerEngine.emit("trackChange", tracks[0]);
    expect(bar.querySelector(".player__like-btn")?.getAttribute("aria-pressed")).toBe("true");

    // Signing out forgets the account's likes everywhere.
    account.update(false);
    expect(likes.isLiked("t1")).toBe(false);
    expect(heart(playlistHost, "t1")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("undoes a like or unlike YouTube Music turns down and says so in the player bar", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    vi.spyOn(catalog, "getLikedSongs").mockResolvedValue({ tracks: [tracks[1]], complete: true });
    account.update(true);
    await vi.waitFor(() => expect(likes.isLiked("t2")).toBe(true));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rateTrack = vi.spyOn(catalog, "rateTrack").mockRejectedValue(new Error("http-403"));

    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(tracks[0]);
    const bar = createPlayer();
    document.body.appendChild(bar);
    playerEngine.emit("trackChange", tracks[0]);
    const likeBtn = bar.querySelector<HTMLButtonElement>(".player__like-btn")!;

    likeBtn.click();
    // The heart answers at once, before YouTube Music does.
    expect(likeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(rateTrack).toHaveBeenCalledWith("t1", true);

    await vi.waitFor(() => expect(likeBtn.getAttribute("aria-pressed")).toBe("false"));
    expect(storage.isLiked("t1")).toBe(false);
    const hint = bar.querySelector<HTMLElement>(".player-hint")!;
    expect(hint.classList.contains("is-visible")).toBe(true);
    expect(hint.textContent).toContain("Couldn't reach YouTube Music");

    // An unlike that fails leaves the song liked, so it does not come back later.
    expect(likes.toggle(tracks[1])).toBe(false);
    await vi.waitFor(() => expect(likes.isLiked("t2")).toBe(true));
    expect(rateTrack).toHaveBeenCalledWith("t2", false);
  });

  it("saves a like locally once YouTube Music takes it", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    vi.spyOn(catalog, "getLikedSongs").mockResolvedValue({ tracks: [], complete: true });
    account.update(true);
    let accept!: () => void;
    vi.spyOn(catalog, "rateTrack").mockReturnValue(new Promise<void>((resolve) => (accept = resolve)));

    expect(likes.toggle(tracks[2])).toBe(true);
    expect(likes.isLiked("t3")).toBe(true);
    expect(storage.isLiked("t3")).toBe(false);
    // A second press while YouTube Music is still answering is ignored.
    expect(likes.toggle(tracks[2])).toBe(true);

    accept();
    await vi.waitFor(() => expect(storage.isLiked("t3")).toBe(true));
    expect(likes.isLiked("t3")).toBe(true);
  });

  it("keeps track-row heart buttons synced when like state changes from elsewhere", async () => {
    vi.spyOn(catalog, "search").mockResolvedValue({ filter: "songs", tracks: [tracks[0]] });
    searchQuery.set("track one");

    const host = document.createElement("div");
    document.body.appendChild(host);
    window.location.hash = "#/search";
    renderSearch(host);

    await vi.waitFor(() => {
      expect(host.querySelector('.track-row[data-track-id="t1"]')).not.toBeNull();
    });

    const btn = host.querySelector<HTMLButtonElement>('.track-row[data-track-id="t1"] .track-row__like-btn')!;
    expect(btn.getAttribute("aria-pressed")).toBe("false");

    // External toggle (e.g. bottom player bar or L shortcut)
    storage.toggleLike(tracks[0]);
    expect(btn.classList.contains("track-row__like-btn--active")).toBe(true);
    expect(btn.getAttribute("aria-pressed")).toBe("true");

    storage.toggleLike(tracks[0]);
    expect(btn.classList.contains("track-row__like-btn--active")).toBe(false);
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    searchQuery.set("");
  });
});
