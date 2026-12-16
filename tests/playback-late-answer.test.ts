// @vitest-environment-options {"url": "https://music.youtube.com/watch?v=aaaaaaaaaaa"}
/**
 * The real engine and the real page script, joined as in the app: every message
 * takes a moment. When a song ends, YouTube Music puts on one of its own. These
 * tests are about Sonora's answer arriving after that, as it does on a busy PC.
 * Recorded in the app: Sonora then took word of YouTube Music's pick for its own
 * song, and skipped the one it had asked for at every song's end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Track } from "../src/types/music";
import type { YtmCommand, YtmState } from "../src/lib/playback/ytm-bridge";
import { storage } from "../src/lib/storage";

vi.mock("../src/lib/lyrics/providers", () => ({ lyricsService: { getLyrics: async () => null } }));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));

const { PlaybackEngine } = await import("../src/lib/playback/engine");

const BRIDGE_SOURCE = readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/ytm_bridge.js"), "utf-8");
const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const C = "ccccccccccc";
const D = "ddddddddddd";
const YTM_PICK = "ytmAutoPlay";
const list = [A, B, C, D].map((id): Track => ({ id, title: `Song ${id}`, artist: "Artist", duration: 200, artworkUrl: "" }));

/** As measured in the app, rounded: how long a message, YouTube Music's pick and a song's first sound take. */
const MESSAGE_MS = 10;
const PICK_MS = 100;
const START_MS = 300;

type Bridge = { exec(action: string, value?: unknown, at?: number): void };
type BridgeWindow = Window & { __sonoraBridge?: Bridge; __TAURI_INTERNALS__?: unknown };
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

function setup() {
  document.body.innerHTML = `<div id="movie_player"><video></video></div>`;
  const video = document.querySelector("video")!;
  const player = document.getElementById("movie_player") as HTMLElement & Record<string, unknown>;
  const fire = (...types: string[]) => types.forEach((type) => video.dispatchEvent(new Event(type)));
  /** What the player says it is on, and what the element really has loaded. */
  let current = A;
  let loaded: string | null = null;
  let starting = 0;
  const session = { metadata: { title: `Song ${A}`, artist: "Artist", album: "", artwork: [] }, setActionHandler() {} };
  Object.defineProperty(navigator, "mediaSession", { configurable: true, value: session });
  const put = (id: string) => {
    current = id;
    session.metadata = { ...session.metadata, title: `Song ${id}` };
    loaded = null;
    video.pause();
    video.currentTime = 0;
    window.clearTimeout(starting);
    starting = window.setTimeout(() => {
      loaded = id;
      video.muted = false; // YouTube Music's own mute state for a song it starts
      void video.play();
      fire("loadstart", "loadedmetadata", "play", "playing");
    }, START_MS);
  };
  player.getVideoData = () => ({ video_id: current });
  player.loadVideoById = (id: string) => put(id);
  player.nextVideo = () => put(YTM_PICK);

  const sent: YtmCommand[] = [];
  /** Until when Sonora's window is too busy to hear anything. */
  let busyUntil = 0;
  const inbox: YtmState[] = [];
  const readInbox = () => {
    if (Date.now() < busyUntil) return;
    for (const state of inbox.splice(0)) engine.handleBridgeState(state);
  };
  win.__TAURI_INTERNALS__ = {
    invoke: async (_command: string, { state }: { state: YtmState }) => {
      window.setTimeout(() => {
        inbox.push(state);
        readInbox();
      }, MESSAGE_MS);
    },
  };
  const engine = new PlaybackEngine({
    available: true,
    control: async (command) => {
      sent.push(command);
      const value = "value" in command ? command.value : undefined;
      window.setTimeout(() => {
        const bridge = win.__sonoraBridge!;
        if (command.action === "loadAt") bridge.exec("load", command.value.id, command.value.at);
        else bridge.exec(command.action, value);
      }, MESSAGE_MS);
    },
    onState: async () => () => {},
  });

  delete win.__sonoraBridge;
  new Function(BRIDGE_SOURCE)();

  const heard = new Set<string>();
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 10) {
      vi.advanceTimersByTime(10);
      if (!video.paused && !video.muted && loaded) heard.add(loaded);
    }
  };
  // YouTube Music's app copies the player's functions once the page script is in place.
  player.loadVideoByPlayerVars = ({ video_id }: { video_id: string }) => put(video_id);
  const appLoads = player.loadVideoByPlayerVars as (vars: { video_id: string }) => void;
  return {
    engine,
    run,
    heard,
    /** YouTube Music's app puts on a song of its own, whatever is playing. */
    ownPick: () => appLoads({ video_id: YTM_PICK }),
    loads: () => sent.filter((c) => c.action === "load").map((c) => (c as { value: string }).value),
    /** The song on the page runs out, and YouTube Music goes on with its own. */
    end() {
      video.pause();
      loaded = null;
      fire("ended");
      window.setTimeout(() => {
        // Its app is too busy to start one once Sonora has asked for a song.
        if (current === endedId) put(YTM_PICK);
      }, PICK_MS);
      const endedId = current;
    },
    busyFor(ms: number) {
      busyUntil = Date.now() + ms;
      window.setTimeout(readInbox, ms);
    },
  };
}

describe("when Sonora answers late", () => {
  const originalJsonParse = JSON.parse;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    JSON.parse = originalJsonParse;
    delete win.__TAURI_INTERNALS__;
    delete win.__sonoraBridge;
  });

  function playFirstOf(queue: Track[]) {
    const app = setup();
    app.run(700);
    void app.engine.playTrack(queue[0], queue);
    app.run(1500);
    expect(app.engine.currentState.status).toBe("playing");
    return app;
  }

  it("still plays its next song, not the one after it, and never YouTube Music's", () => {
    const app = playFirstOf(list);
    for (const next of [B, C, D]) {
      app.busyFor(2500);
      app.end();
      app.run(5000);
      expect(app.engine.currentTrack?.id).toBe(next);
      expect(app.engine.currentState.status).toBe("playing");
    }
    expect(app.loads()).toEqual([A, B, C, D]);
    expect([...app.heard]).toEqual([A, B, C, D]);
  });

  it("repeats a queue of one song instead of going on with YouTube Music's", () => {
    storage.saveSettings({ repeat: "all" });
    const app = playFirstOf([list[0]]);
    app.busyFor(2500);
    app.end();
    app.run(5000);
    expect(app.engine.currentTrack?.id).toBe(A);
    expect(app.engine.currentState.status).toBe("playing");
    expect(app.loads()).toEqual([A, A]);
    expect(app.engine.currentQueue.map((track) => track.id)).toEqual([A]);
    expect([...app.heard]).toEqual([A]);
  });

  it("plays the song picked just as the last one ended, instead of skipping past it", () => {
    const app = playFirstOf(list);
    app.end();
    // The page's word of the ending is still on its way.
    void app.engine.playTrack(list[2]);
    app.run(3000);
    expect(app.engine.currentTrack?.id).toBe(C);
    expect(app.loads()).toEqual([A, C]);
    expect([...app.heard]).toEqual([A, C]);
  });

  // Recorded in the app: YouTube Music's list had run out, and its pick came
  // 2.7 s after the end, with Sonora's next song already playing.
  it("plays its song to the end when YouTube Music's own pick comes even later", () => {
    const app = playFirstOf(list);
    app.end();
    app.run(2700);
    expect(app.engine.currentTrack?.id).toBe(B);
    app.ownPick();
    app.run(5000);
    expect(app.engine.currentTrack?.id).toBe(B);
    expect(app.engine.currentState.status).toBe("playing");
    expect(app.loads()).toEqual([A, B]);
    expect([...app.heard]).toEqual([A, B]);
  });

  it("hands over to YouTube Music after the last song, late or not", () => {
    const app = playFirstOf([list[0]]);
    app.busyFor(2500);
    app.end();
    app.run(5000);
    expect(app.engine.currentTrack?.id).toBe(YTM_PICK);
    expect(app.engine.currentState.status).toBe("playing");
    expect([...app.heard]).toEqual([A, YTM_PICK]);
  });
});
