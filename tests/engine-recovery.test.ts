import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/types/music";
import type { YtmCommand, YtmState } from "../src/lib/playback/ytm-bridge";
import { createPlayer } from "../src/components/player";
import { storage } from "../src/lib/storage";

vi.mock("../src/lib/lyrics/providers", () => ({ lyricsService: { getLyrics: async () => null } }));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));

const { PlaybackEngine, playerEngine } = await import("../src/lib/playback/engine");

const track = (id: string): Track => ({ id, title: `Song ${id}`, artist: "Artist", duration: 200, artworkUrl: "" });
const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const C = "ccccccccccc";
const D = "ddddddddddd";
const E = "eeeeeeeeeee";
const list = [A, B, C, D, E].map(track);
/** A song YouTube Music picked itself. */
const YTM_PICK = "zzzzzzzzzzz";

function report(overrides: Partial<YtmState>): YtmState {
  return {
    reason: "time",
    videoId: null,
    title: "Title",
    artist: "Artist",
    album: null,
    artworkUrl: null,
    paused: false,
    currentTime: 0,
    duration: 200,
    volume: 1,
    muted: false,
    ad: false,
    signedIn: false,
    ...overrides,
  };
}

function setup(fail?: (command: YtmCommand) => string | null) {
  const sent: YtmCommand[] = [];
  const engine = new PlaybackEngine({
    available: true,
    control: async (command) => {
      sent.push(command);
      const reason = fail?.(command);
      if (reason) throw reason;
    },
    onState: async () => () => {},
  });
  const loads = () => sent.filter((c) => c.action === "load").map((c) => (c as { value: string }).value);
  const plays = (id: string, at = 5) => engine.handleBridgeState(report({ reason: "time", videoId: id, currentTime: at }));
  const breaks = (id: string) => engine.handleBridgeState(report({ reason: "unplayable", videoId: id, paused: true }));
  const drops = (id: string, at = 0) =>
    engine.handleBridgeState(report({ reason: "offline", videoId: id, currentTime: at, paused: false }));
  return { engine, sent, loads, plays, breaks, drops };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("a song that cannot be played", () => {
  it("says so, then moves on to the next song", () => {
    const { engine, loads, breaks } = setup();
    engine.playTrack(list[0], list);
    breaks(A);
    expect(engine.currentState.status).toBe("error");
    expect(engine.currentState.error).toMatch(/couldn't play this song/);
    expect(loads()).toEqual([A]);

    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, B]);
    expect(engine.currentState.status).toBe("loading");
    expect(engine.currentState.error).toBeUndefined();
  });

  it("moves on from a song the page never answers for, too", () => {
    const { engine, loads } = setup();
    engine.playTrack(list[0], list);
    vi.advanceTimersByTime(15_100);
    expect(engine.currentState.status).toBe("error");
    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, B]);
  });

  it("stops after three in a row instead of running through the whole queue", () => {
    const { engine, loads, breaks } = setup();
    engine.playTrack(list[0], list);
    for (const id of [A, B, C]) {
      breaks(id);
      vi.advanceTimersByTime(3_100);
    }
    expect(loads()).toEqual([A, B, C]);
    expect(engine.currentState.status).toBe("error");
    expect(engine.currentState.error).toMatch(/last three songs/);
    vi.advanceTimersByTime(60 * 60_000);
    expect(loads()).toEqual([A, B, C]);
    expect(engine.canRetry).toBe(true);
  });

  it("starts counting again once a song plays, or the user picks one", () => {
    const { engine, loads, plays, breaks } = setup();
    engine.playTrack(list[0], list);
    breaks(A);
    vi.advanceTimersByTime(3_100);
    breaks(B);
    vi.advanceTimersByTime(3_100);
    plays(C);
    engine.handleBridgeState(report({ reason: "ended", videoId: C, paused: true, currentTime: 200 }));
    breaks(D);
    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, B, C, D, E]);

    const second = setup();
    second.engine.playTrack(list[0], list);
    second.breaks(A);
    vi.advanceTimersByTime(3_100);
    second.breaks(B);
    second.engine.playTrack(list[2]);
    second.breaks(C);
    vi.advanceTimersByTime(3_100);
    expect(second.loads()).toEqual([A, B, C, D]);
  });

  it("does not skip once the user has tried again or picked another song", () => {
    const { engine, loads, breaks } = setup();
    engine.playTrack(list[0], list);
    breaks(A);
    engine.retry();
    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, A]);

    breaks(A);
    engine.playTrack(list[3]);
    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, A, D]);
  });

  it("offers to try again when nothing is queued after it, or one song is on repeat", () => {
    const last = setup();
    last.engine.playTrack(list[4], list);
    last.breaks(E);
    vi.advanceTimersByTime(10_000);
    expect(last.loads()).toEqual([E]);
    expect(last.engine.currentState.error).toBe("YouTube Music couldn't play this song.");

    storage.saveSettings({ repeat: "one" });
    const repeating = setup();
    repeating.engine.playTrack(list[0], list);
    repeating.breaks(A);
    vi.advanceTimersByTime(10_000);
    expect(repeating.loads()).toEqual([A]);
  });

  it("never takes over the song YouTube Music puts on instead", () => {
    const { engine, sent, loads, breaks } = setup();
    engine.playTrack(list[0], list);
    breaks(A);
    for (const reason of ["track", "play", "time"]) {
      engine.handleBridgeState(report({ reason, videoId: YTM_PICK, title: "Something random", currentTime: 2 }));
    }
    expect(engine.currentTrack?.id).toBe(A);
    expect(sent).not.toContainEqual({ action: "adopt", value: YTM_PICK });
    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, B]);
  });

  it("still moves on when the old stream's pause is reported after the failure", () => {
    const { engine, loads, breaks } = setup();
    engine.playTrack(list[0], list);
    breaks(A);
    engine.handleBridgeState(report({ reason: "pause", videoId: A, paused: true }));
    engine.handleBridgeState(report({ reason: "ended", videoId: A, paused: true }));
    expect(engine.currentState.status).toBe("error");
    vi.advanceTimersByTime(3_100);
    expect(loads()).toEqual([A, B]);
  });

  it("ignores a late word about a song that was already left", () => {
    const { engine, plays, breaks } = setup();
    engine.playTrack(list[0], list);
    engine.playTrack(list[1]);
    plays(B);
    breaks(A);
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentTrack?.id).toBe(B);
  });

  it("plays on if the song gets going after all", () => {
    const { engine, loads, plays, breaks } = setup();
    engine.playTrack(list[0], list);
    breaks(A);
    plays(A);
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.error).toBeUndefined();
    vi.advanceTimersByTime(10_000);
    expect(loads()).toEqual([A]);
  });

  it("skips an id that can never play, but not a refusal that is not about the song", async () => {
    const broken = setup((c) => (c.action === "load" && c.value === A ? `invalid video id: ${A}` : null));
    broken.engine.playTrack(list[0], list);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(broken.loads()).toEqual([A, B]);

    const signingIn = setup((c) => (c.action === "load" ? "finish signing in to YouTube Music first" : null));
    signingIn.engine.playTrack(list[0], list);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(signingIn.loads()).toEqual([A]);
    expect(signingIn.engine.currentState.error).toBe("finish signing in to YouTube Music first");
  });
});

describe("while there is no connection", () => {
  it("waits with the song instead of giving up on it", () => {
    const { engine, loads, drops, plays } = setup();
    engine.playTrack(list[0], list);
    drops(A);
    expect(engine.currentState.offline).toBe(true);
    vi.advanceTimersByTime(10 * 60_000);
    expect(engine.currentState.status).toBe("loading");
    expect(engine.currentState.error).toBeUndefined();
    expect(loads()).toEqual([A]);

    plays(A, 1);
    expect(engine.currentState.offline).toBe(false);
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.currentTime).toBe(1);
  });

  it("holds the progress bar where the song stopped", () => {
    const { engine, plays, drops } = setup();
    engine.playTrack(list[0], list);
    plays(A, 60);
    vi.advanceTimersByTime(4_000);
    drops(A, 61);
    vi.advanceTimersByTime(30_000);
    expect(engine.currentState.currentTime).toBe(61);

    // Moving it picks where the song plays on from.
    engine.seekTo(90);
    engine.handleBridgeState(report({ reason: "seeked", videoId: A, currentTime: 90 }));
    engine.handleBridgeState(report({ reason: "volumechange", videoId: A, currentTime: 90 }));
    expect(engine.currentState.offline).toBe(true);
    expect(engine.currentState.currentTime).toBe(90);
  });

  it("does not follow YouTube Music to another song", () => {
    const { engine, sent, drops } = setup();
    engine.playTrack(list[0], [list[0]]);
    drops(A);
    for (const reason of ["track", "play", "time"]) {
      engine.handleBridgeState(report({ reason, videoId: YTM_PICK, title: "Something random", currentTime: 2 }));
    }
    expect(engine.currentTrack?.id).toBe(A);
    expect(engine.currentState.offline).toBe(true);
    expect(sent).not.toContainEqual({ action: "adopt", value: YTM_PICK });
  });

  it("shows the song as paused when the user pauses it meanwhile", () => {
    const { engine, plays, drops } = setup();
    engine.playTrack(list[0], list);
    plays(A, 60);
    drops(A, 60);
    engine.pause();
    engine.handleBridgeState(report({ reason: "pause", videoId: A, currentTime: 60, paused: true }));
    expect(engine.currentState.offline).toBe(false);
    expect(engine.currentState.status).toBe("paused");
  });

  it("says what it is waiting for on the player", () => {
    const player = createPlayer();
    document.body.appendChild(player);
    const song = list[0];
    playerEngine.emit("trackChange", song);
    playerEngine.emit("stateChange", { ...playerEngine.currentState, currentTrack: song, status: "loading", offline: true });
    expect(player.querySelector(".player__artist")?.textContent).toBe("Waiting for the internet…");
    playerEngine.emit("stateChange", { ...playerEngine.currentState, currentTrack: song, status: "loading", offline: false });
    expect(player.querySelector(".player__artist")?.textContent).toBe("Loading…");
  });
});
