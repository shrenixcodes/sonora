// @vitest-environment-options {"url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const BRIDGE_SOURCE = readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/ytm_bridge.js"), "utf-8");

const SONG = "dQw4w9WgXcQ";
const NEXT_SONG = "nextSonora1";
const YTM_PICK = "ytmAutoPlay";
/** What the player reports for a removed or blocked song, and for a lost connection. */
const UNAVAILABLE = 150;
const NO_CONNECTION = 5;

type BridgeWindow = Window & {
  __sonoraBridge?: { exec(action: string, value?: unknown, at?: number): void };
  __TAURI_INTERNALS__?: { invoke: ReturnType<typeof vi.fn> };
};
const win = window as BridgeWindow;

const playing = new WeakSet<HTMLMediaElement>();
const media = HTMLMediaElement.prototype;
Object.defineProperty(media, "play", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    playing.add(this);
    return Promise.resolve();
  },
});
Object.defineProperty(media, "pause", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    playing.delete(this);
  },
});
Object.defineProperty(media, "paused", { configurable: true, get(this: HTMLMediaElement) { return !playing.has(this); } });

type Player = HTMLElement & {
  getVideoData: () => { video_id: string };
  loadVideoById: ReturnType<typeof vi.fn>;
  stopVideo: ReturnType<typeof vi.fn>;
  raise: (type: string, data?: unknown) => void;
};

/** A page whose player, like YouTube Music's, announces errors through its own listeners. */
function setupPage() {
  document.body.innerHTML = `<div id="movie_player"><video></video></div>`;
  const video = document.querySelector("video")!;
  const player = document.getElementById("movie_player") as Player;
  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  let id = SONG;
  player.getVideoData = () => ({ video_id: id });
  player.addEventListener = ((type: string, listener: (event: unknown) => void) => {
    (listeners[type] ??= []).push(listener);
  }) as typeof player.addEventListener;
  player.raise = (type, data) => listeners[type]?.forEach((listener) => listener({ data }));
  player.loadVideoById = vi.fn((next: string) => {
    id = next;
    video.currentTime = 0;
    video.pause();
  });
  player.stopVideo = vi.fn(() => video.pause());

  delete win.__sonoraBridge;
  new Function(BRIDGE_SOURCE)();
  vi.advanceTimersByTime(600);
  const bridge = win.__sonoraBridge!;

  /** The song gets going: what the element fires once it has data. */
  const start = (at = 0) => {
    void video.play();
    Object.defineProperty(video, "readyState", { value: 4, configurable: true });
    for (const type of ["loadedmetadata", "play", "playing"]) video.dispatchEvent(new Event(type));
    progress(at);
  };
  const progress = (at: number) => {
    video.currentTime = at;
    video.dispatchEvent(new Event("timeupdate"));
  };
  /** Nothing more to play: the buffer ran dry. */
  const stall = () => video.dispatchEvent(new Event("waiting"));
  bridge.exec("load", SONG);
  start(30);
  player.loadVideoById.mockClear();
  win.__TAURI_INTERNALS__!.invoke.mockClear();
  return { video, player, bridge, start, progress, stall, drift: (to: string) => (id = to) };
}

const reasons = () =>
  win.__TAURI_INTERNALS__!.invoke.mock.calls.map(([, args]) => (args as { state: { reason: string } }).state.reason);

describe("songs that cannot play, and network drops", () => {
  const originalJsonParse = JSON.parse;
  let online = true;
  /** Whether YouTube Music answers; Wi-Fi can be up without any internet behind it. */
  let reachable = true;
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    online = true;
    reachable = true;
    localStorage.clear();
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => {
      if (!online || !reachable) throw new TypeError("Failed to fetch");
      return { ok: true, status: 204 };
    }));
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    win.__TAURI_INTERNALS__ = { invoke: vi.fn(() => Promise.resolve()) };
  });

  afterEach(() => {
    // A page has one bridge; here each test leaves one behind, still listening
    // for the connection. Loading a song ends whatever it was waiting for.
    win.__sonoraBridge?.exec("load", SONG);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    JSON.parse = originalJsonParse;
    delete win.__TAURI_INTERNALS__;
    delete win.__sonoraBridge;
  });

  it("tells Sonora at once when a song is unavailable", async () => {
    const { player, bridge } = setupPage();
    bridge.exec("load", NEXT_SONG);
    player.raise("onError", UNAVAILABLE);
    await settle();
    expect(reasons()).toContain("unplayable");
  });

  it("says nothing about an error in a song YouTube Music picked itself", async () => {
    const { player, drift } = setupPage();
    drift(YTM_PICK);
    player.raise("onError", UNAVAILABLE);
    await settle();
    expect(reasons()).not.toContain("unplayable");
  });

  it("does not blame the next song for an error that arrives late", async () => {
    const { player, bridge } = setupPage();
    bridge.exec("load", "brokenSong1");
    player.raise("onError", NO_CONNECTION);
    bridge.exec("load", NEXT_SONG);
    await settle();
    expect(reasons()).not.toContain("unplayable");
    expect(reasons()).not.toContain("offline");
  });

  it("waits through a drop and plays on from the same spot when the connection is back", async () => {
    const { player, stall } = setupPage();
    online = false;
    stall();
    await vi.advanceTimersByTimeAsync(4_500);
    expect(reasons()).toContain("offline");
    // Reloading now would throw away what is buffered, for a song that cannot load.
    expect(player.loadVideoById).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(player.loadVideoById).not.toHaveBeenCalled();

    online = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledTimes(1);
    expect(player.loadVideoById).toHaveBeenCalledWith(SONG, 30);
  });

  it("notices by itself when the internet returns behind Wi-Fi that never dropped", async () => {
    const { player, stall } = setupPage();
    reachable = false;
    stall();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reasons()).toContain("offline");
    player.loadVideoById.mockClear();

    reachable = true;
    await vi.advanceTimersByTimeAsync(35_000);
    expect(player.loadVideoById).toHaveBeenCalledWith(SONG, 30);
  });

  it("leaves a song alone that resumed by itself after a short drop", async () => {
    const { player, stall, progress } = setupPage();
    online = false;
    stall();
    await vi.advanceTimersByTimeAsync(4_500);
    online = true;
    progress(31);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(player.loadVideoById).not.toHaveBeenCalled();
  });

  // Seen in the app: after moving the bar, the time ran on in silence.
  it("still notices the drop when the bar is moved while the song is stuck", async () => {
    const { player, bridge, video, stall } = setupPage();
    online = false;
    stall();
    Object.defineProperty(video, "readyState", { value: 1, configurable: true });
    for (const at of [60, 65, 70]) {
      await vi.advanceTimersByTimeAsync(300);
      bridge.exec("seek", at);
      // Already waiting for data, so the element does not say "waiting" again.
      for (const type of ["seeking", "timeupdate"]) video.dispatchEvent(new Event(type));
    }
    await vi.advanceTimersByTimeAsync(4_500);
    expect(reasons()).toContain("offline");

    online = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledTimes(1);
    expect(player.loadVideoById).toHaveBeenCalledWith(SONG, 70);
  });

  it("does not mistake an ordinary seek for a stuck song", async () => {
    const { player, bridge, video } = setupPage();
    bridge.exec("seek", 60);
    for (const type of ["seeking", "timeupdate", "seeked"]) video.dispatchEvent(new Event(type));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).not.toHaveBeenCalled();
    expect(player.loadVideoById).not.toHaveBeenCalled();
  });

  it("holds a song that was picked during a drop, and starts it when the connection is back", async () => {
    const { player, bridge, video } = setupPage();
    online = false;
    bridge.exec("load", NEXT_SONG);
    Object.defineProperty(video, "readyState", { value: 0, configurable: true });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reasons()).toContain("offline");
    // Stopped, or YouTube Music's app starts skipping through songs of its own.
    expect(player.stopVideo).toHaveBeenCalled();
    expect(reasons()).not.toContain("unplayable");

    player.loadVideoById.mockClear();
    online = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledWith(NEXT_SONG, 0);
  });

  it("treats the player's connection error as a drop, not as a broken song", async () => {
    const { player, bridge } = setupPage();
    reachable = false;
    bridge.exec("load", NEXT_SONG);
    player.raise("onError", NO_CONNECTION);
    await settle();
    expect(reasons()).toContain("offline");
    expect(reasons()).not.toContain("unplayable");
  });

  it("tries a song once more after a player error with the connection up, then gives up on it", async () => {
    const { player, bridge } = setupPage();
    bridge.exec("load", NEXT_SONG);
    player.loadVideoById.mockClear();
    player.raise("onError", NO_CONNECTION);
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledTimes(1);
    expect(reasons()).not.toContain("unplayable");

    player.raise("onError", NO_CONNECTION);
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledTimes(1);
    expect(reasons()).toContain("unplayable");
  });

  it("stays paused when the user paused during the drop, and picks up from the same spot on Play", async () => {
    const { player, bridge, stall } = setupPage();
    online = false;
    stall();
    await vi.advanceTimersByTimeAsync(4_500);
    bridge.exec("pause");
    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(player.loadVideoById).not.toHaveBeenCalled();

    bridge.exec("play");
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledWith(SONG, 30);
  });

  it("says it is waiting again when Play is pressed before the connection is back", async () => {
    const { player, bridge, stall } = setupPage();
    online = false;
    stall();
    await vi.advanceTimersByTimeAsync(4_500);
    bridge.exec("pause");
    win.__TAURI_INTERNALS__!.invoke.mockClear();
    bridge.exec("play");
    await settle();
    expect(reasons()).toEqual(["offline"]);

    online = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(player.loadVideoById).toHaveBeenCalledWith(SONG, 30);
  });

  it("reports the pause of a song that never got to start", async () => {
    const { video, bridge } = setupPage();
    online = false;
    bridge.exec("load", NEXT_SONG);
    Object.defineProperty(video, "readyState", { value: 0, configurable: true });
    await vi.advanceTimersByTimeAsync(6_000);
    win.__TAURI_INTERNALS__!.invoke.mockClear();
    bridge.exec("pause");
    expect(reasons()).toEqual(["pause"]);
  });

  it("forgets the drop once Sonora moves on to another song", async () => {
    const { player, bridge, stall, start } = setupPage();
    online = false;
    stall();
    await vi.advanceTimersByTimeAsync(4_500);
    online = true;
    bridge.exec("load", NEXT_SONG);
    start(1);
    player.loadVideoById.mockClear();
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(player.loadVideoById).not.toHaveBeenCalled();
  });

  it("goes back to the chosen quality after a drop instead of staying on the lower one", async () => {
    const { player, bridge, stall } = setupPage();
    bridge.exec("audioConfig", { quality: "high", profile: "off", normalizeVolume: false });
    reachable = false;
    stall();
    // The network check has no answer yet when the song has been stuck for 4 s.
    let fail: (reason: unknown) => void = () => {};
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await vi.advanceTimersByTimeAsync(4_100);
    fail(new TypeError("Failed to fetch"));
    await vi.advanceTimersByTimeAsync(12_000);
    player.raise("onError", NO_CONNECTION);
    await settle();
    reachable = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    const info = (win.__TAURI_INTERNALS__!.invoke.mock.calls.at(-1)![1] as { state: { audioInfo?: { fallbackUsed?: boolean } } }).state;
    expect(info.audioInfo?.fallbackUsed ?? false).toBe(false);
    expect(player.loadVideoById).toHaveBeenLastCalledWith(SONG, 30);
  });

  it("starts a song at a given spot", () => {
    const { player, bridge } = setupPage();
    bridge.exec("load", NEXT_SONG, 95);
    expect(player.loadVideoById).toHaveBeenLastCalledWith(NEXT_SONG, 95);
    // Without one the call stays as it always was.
    bridge.exec("load", SONG);
    expect(player.loadVideoById).toHaveBeenLastCalledWith(SONG);
  });

  it("keeps the player silent if YouTube Music wanders off during a drop", async () => {
    const { video, player, bridge, drift } = setupPage();
    online = false;
    bridge.exec("load", NEXT_SONG);
    Object.defineProperty(video, "readyState", { value: 0, configurable: true });
    await vi.advanceTimersByTimeAsync(6_000);
    drift(YTM_PICK);
    for (const type of ["loadstart", "play", "playing", "timeupdate"]) video.dispatchEvent(new Event(type));
    expect(video.muted).toBe(true);

    player.loadVideoById.mockClear();
    online = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(player.loadVideoById).toHaveBeenCalledWith(NEXT_SONG, 0);
    expect(video.muted).toBe(false);
  });
});
