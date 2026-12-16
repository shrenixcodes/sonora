import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/types/music";
import type { YtmCommand, YtmState } from "../src/lib/playback/ytm-bridge";
import { storage } from "../src/lib/storage";

vi.mock("../src/lib/lyrics/providers", () => ({ lyricsService: { getLyrics: async () => null } }));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));

const { PlaybackEngine } = await import("../src/lib/playback/engine");

const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const list = [A, B].map((id): Track => ({ id, title: `Song ${id}`, artist: "Artist", duration: 200, artworkUrl: "" }));

const report = (overrides: Partial<YtmState>): YtmState => ({
  reason: "time",
  videoId: A,
  title: `Song ${A}`,
  artist: "Artist",
  album: null,
  artworkUrl: null,
  paused: false,
  currentTime: 0,
  duration: 200,
  volume: 1,
  muted: false,
  ad: false,
  signedIn: true,
  ...overrides,
});
/** What a page that has just loaded says: no song, nothing playing. */
const empty = { videoId: null, title: null, artist: null, paused: true, currentTime: 0, duration: 0, asked: null };

function setup(volume = 0.2) {
  storage.saveSettings({ volume });
  const sent: YtmCommand[] = [];
  const engine = new PlaybackEngine({
    available: true,
    control: async (command) => void sent.push(command),
    onState: async () => () => {},
  });
  return {
    engine,
    sent,
    /** The page has loaded again and can take a song; its player element turns up a moment later. */
    freshPage(page: Partial<YtmState> = {}) {
      sent.length = 0;
      engine.handleBridgeState(report({ ...empty, ...page, reason: "fresh-page" }));
      engine.handleBridgeState(report({ ...empty, ...page, reason: "ready" }));
    },
    commands: () => sent.filter((command) => command.action !== "audioConfig"),
  };
}

function playing(volume?: number) {
  const app = setup(volume);
  void app.engine.playTrack(list[0], list);
  app.engine.handleBridgeState(report({ reason: "track", asked: A }));
  app.engine.handleBridgeState(report({ currentTime: 63.4, asked: A }));
  return app;
}

// YouTube Music reloads its page by itself now and then, and signing in or out
// loads it again too. The song was gone from the page then, or started over at
// full volume, while Sonora went on as if nothing had happened.
describe("when the YouTube Music page has loaded again", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("plays on from where the song was, at Sonora's volume", () => {
    const { engine, freshPage, commands } = playing();
    // The clock on screen runs on while the page is loading.
    vi.advanceTimersByTime(2500);
    freshPage();

    expect(commands()).toEqual([
      { action: "volume", value: 0.2 },
      { action: "loadAt", value: { id: A, at: 63.4 } },
    ]);
    expect(engine.currentTrack?.id).toBe(A);
    engine.handleBridgeState(report({ reason: "track", currentTime: 63.4, asked: A }));
    expect(engine.currentState).toMatchObject({ status: "playing", currentTime: 63.4 });
  });

  // Its player element can turn up before the player itself does.
  it("plays on, too, when the new page speaks up before it says it is new", () => {
    const { engine, freshPage, commands } = playing();
    engine.handleBridgeState(report({ ...empty, reason: "volumechange", volume: 0.2 }));
    expect(engine.currentState).toMatchObject({ status: "playing", currentTime: 63.4, duration: 200 });
    freshPage();
    expect(commands()).toContainEqual({ action: "loadAt", value: { id: A, at: 63.4 } });
  });

  it("stays paused if it was, and plays on from there once Play is pressed", () => {
    const { engine, freshPage, commands } = playing();
    engine.handleBridgeState(report({ reason: "pause", paused: true, currentTime: 63.4, asked: A }));
    freshPage();

    expect(commands()).toEqual([{ action: "volume", value: 0.2 }]);
    // The new page sits at zero, with no song; that says nothing about ours.
    expect(engine.currentState).toMatchObject({ status: "paused", currentTime: 63.4, duration: 200 });

    engine.resume();
    expect(commands().at(-1)).toEqual({ action: "loadAt", value: { id: A, at: 63.4 } });
  });

  it("asks again for a song the old page never got to play", () => {
    const { engine, freshPage, commands } = playing();
    engine.next();
    expect(engine.currentState.status).toBe("loading");
    freshPage();
    expect(commands()).toEqual([
      { action: "volume", value: 0.2 },
      { action: "load", value: B },
    ]);
  });

  it("leaves a page alone that was opened on the song", () => {
    const { engine, freshPage, commands } = setup();
    void engine.playTrack(list[0], list);
    freshPage({ asked: A, videoId: A });
    expect(commands().filter((command) => command.action !== "volume")).toEqual([]);
  });

  // Seen once in the app, as it started slowly: YouTube Music was opened on the
  // song, dropped it and showed its start page. Sonora waited in vain.
  it("asks again when a page that was opened on the song has dropped it", () => {
    const { engine, freshPage, commands } = setup();
    void engine.playTrack(list[0], list);
    freshPage({ asked: A, videoId: null });
    expect(commands()).toContainEqual({ action: "load", value: A });
    expect(engine.currentTrack?.id).toBe(A);
  });

  // On a slow line YouTube Music itself can take longer to open than a song may
  // take to start. Skipping to the next song only made it open all over again.
  it("waits for YouTube Music to open instead of blaming the song", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine, freshPage, commands } = setup();
    void engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ ...empty, asked: A, reason: "opening" }));
    vi.advanceTimersByTime(15_100);
    expect(engine.currentState.status).toBe("error");
    vi.advanceTimersByTime(10_000);
    expect(engine.currentTrack?.id).toBe(A);

    freshPage({ asked: A, videoId: A });
    expect(commands()).toContainEqual({ action: "load", value: A });
    engine.handleBridgeState(report({ reason: "play", asked: A }));
    expect(engine.currentState).toMatchObject({ status: "playing", error: undefined });
    expect(engine.currentTrack?.id).toBe(A);
  });

  it("stays paused when Pause was pressed while the page was gone", () => {
    const { engine, freshPage, commands } = playing();
    vi.advanceTimersByTime(2000);
    engine.togglePlay();
    vi.advanceTimersByTime(4000);
    freshPage();
    expect(engine.currentState.status).toBe("paused");
    expect(commands().filter((command) => command.action.startsWith("load"))).toEqual([]);

    engine.togglePlay();
    expect(commands().at(-1)).toEqual({ action: "loadAt", value: { id: A, at: 63.4 } });
  });

  it("plays on when the song was paused and started again before the page went", () => {
    const { engine, freshPage, commands } = playing();
    engine.togglePlay();
    engine.handleBridgeState(report({ reason: "pause", paused: true, currentTime: 64, asked: A }));
    engine.togglePlay();
    engine.handleBridgeState(report({ reason: "play", currentTime: 64, asked: A }));
    freshPage();
    expect(commands()).toContainEqual({ action: "loadAt", value: { id: A, at: 64 } });
  });

  it("does not run through the queue while the PC is offline", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { engine } = setup();
    void engine.playTrack(list[0], list);
    vi.advanceTimersByTime(60_000);
    expect(engine.currentState.status).toBe("error");
    expect(engine.currentTrack?.id).toBe(A);
    expect(engine.canRetry).toBe(true);
  });

  it("starts a song over that had run to its end, instead of at its last second", () => {
    storage.saveSettings({ autoPlayNext: false });
    const { engine, freshPage, commands } = setup();
    void engine.playTrack(list[0], [list[0]]);
    engine.handleBridgeState(report({ reason: "track", asked: A }));
    engine.handleBridgeState(report({ reason: "ended", paused: true, currentTime: 200, asked: null }));
    freshPage();
    engine.togglePlay();
    expect(commands().at(-1)).toEqual({ action: "load", value: A });
  });

  it("only sets the volume as Sonora opens, when nothing has been played yet", () => {
    storage.saveQueue({ tracks: list, order: [0, 1], position: 0 });
    storage.saveLastTrack(list[0]);
    const { engine, freshPage, commands } = setup(0.35);
    engine.seekTo(90);
    freshPage();
    expect(commands()).toEqual([{ action: "volume", value: 0.35 }]);
    expect(engine.currentState).toMatchObject({ status: "paused", currentTime: 90 });
  });

  it("keeps the page silent when Sonora is muted", () => {
    const { engine, freshPage, commands } = playing();
    engine.toggleMute();
    freshPage();
    expect(commands()[0]).toEqual({ action: "volume", value: 0 });
  });

  it("does not bring back a song that could not be played", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine, freshPage, commands } = setup();
    void engine.playTrack(list[0], [list[0]]);
    engine.handleBridgeState(report({ reason: "unplayable", paused: true, asked: A }));
    freshPage();
    expect(engine.currentState.status).toBe("error");
    expect(commands()).toEqual([{ action: "volume", value: 0.2 }]);
  });
});
