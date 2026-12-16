// @vitest-environment-options {"url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ"}
/**
 * What keeps the page from being heard on its own account: at a song change,
 * in a new player, and after it has loaded again. All of it was recorded in the
 * app, with the sound that came out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const BRIDGE_SOURCE = readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/ytm_bridge.js"), "utf-8");
const SONG = "dQw4w9WgXcQ";
const NEXT_SONG = "nextSonora1";
const YTM_PICK = "ytmAutoPlay";

type BridgeWindow = Window & {
  __sonoraBridge?: { exec(action: string, value?: unknown): void };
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
Object.defineProperty(media, "currentSrc", { configurable: true, get: () => "blob:https://music.youtube.com/stream" });

type Player = HTMLElement & {
  getVideoData?: () => { video_id: string };
  loadVideoById?: ReturnType<typeof vi.fn>;
  loadVideoByPlayerVars?: (vars: { video_id: string }) => void;
  nextVideo?: ReturnType<typeof vi.fn>;
  supportsGaplessAudio?: () => boolean;
};
const fire = (element: HTMLElement, ...types: string[]) => types.forEach((type) => element.dispatchEvent(new Event(type)));
const reports = (reason: string) =>
  win.__TAURI_INTERNALS__!.invoke.mock.calls
    .map(([, args]) => (args as { state: { reason: string; asked: string | null; videoId: string | null } }).state)
    .filter((state) => state.reason === reason);

/** The page as it opens: the player element is there, its functions come a moment later. */
function openPage() {
  document.body.innerHTML = `<div id="movie_player"><video></video></div>`;
  const video = document.querySelector("video")!;
  const player = document.getElementById("movie_player") as Player;
  let id = SONG;
  return {
    video,
    player,
    on: (next: string) => (id = next),
    ready() {
      player.getVideoData = () => ({ video_id: id });
      player.loadVideoById = vi.fn((next: string) => (id = next));
      player.supportsGaplessAudio = () => true;
      vi.advanceTimersByTime(600);
    },
  };
}

/** Runs the script the way a page load does. `how` is the browser's word for what caused it. */
function loadBridge(how = "navigate", address = `/watch?v=${SONG}`) {
  const url = new URL(address, "https://music.youtube.com");
  const location = { hostname: url.hostname, origin: url.origin, pathname: url.pathname, search: url.search, assign: vi.fn(), replace: vi.fn() };
  const performance = { getEntriesByType: (type: string) => (type === "navigation" ? [{ type: how }] : []) };
  delete win.__sonoraBridge;
  new Function("location", "performance", BRIDGE_SOURCE)(location, performance);
  vi.advanceTimersByTime(600);
  return { bridge: win.__sonoraBridge!, location };
}

describe("YouTube Music's own sound", () => {
  const originalJsonParse = JSON.parse;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    win.__TAURI_INTERNALS__ = { invoke: vi.fn(() => Promise.resolve()) };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    JSON.parse = originalJsonParse;
    delete win.__TAURI_INTERNALS__;
    delete win.__sonoraBridge;
  });

  // With Premium the page puts its own next song behind the one playing ten
  // seconds before the end, and runs straight into it without a moment between.
  it("is not lined up behind Sonora's song", () => {
    const { player } = openPage();
    loadBridge();
    // YouTube Music's app copies the player's functions the moment they are
    // there, so a later correction would never reach it.
    player.supportsGaplessAudio = () => true;
    const copy = player.supportsGaplessAudio;
    expect(copy()).toBe(false);
  });

  // YouTube Music's app puts a song on with the player's loadVideoByPlayerVars.
  // When its list has run out it first waits for more, and its pick then came
  // in the middle of Sonora's next song: that was cut off after two seconds.
  describe("picked by its app", () => {
    /** `pick` is the app choosing a song, through its copy of the player's function; `loaded` what reaches the player. */
    function setup(address?: string) {
      const page = openPage();
      const { bridge } = loadBridge("navigate", address);
      const loaded: string[] = [];
      page.player.loadVideoByPlayerVars = ({ video_id }) => {
        loaded.push(video_id);
        page.on(video_id);
      };
      const load = page.player.loadVideoByPlayerVars;
      page.player.nextVideo = vi.fn();
      page.ready();
      const starts = () => {
        page.video.currentTime += 1;
        Object.defineProperty(page.video, "readyState", { value: 4, configurable: true });
        fire(page.video, "playing", "timeupdate");
      };
      return { ...page, bridge, loaded, starts, pick: (id = YTM_PICK) => load({ video_id: id }) };
    }

    it("never cuts off Sonora's song, however late it comes", () => {
      const { video, bridge, loaded, starts, pick } = setup();
      bridge.exec("load", SONG);
      starts();
      fire(video, "ended");
      pick();
      bridge.exec("load", NEXT_SONG);
      pick();
      starts();
      pick();
      expect(loaded).toEqual([]);
      expect(video.muted).toBe(false);
    });

    it("waits when a song has ended, and is put on when Sonora leaves the choice to it", () => {
      const { video, player, bridge, loaded, starts, pick } = setup();
      bridge.exec("load", SONG);
      starts();
      fire(video, "ended");
      pick();
      expect(loaded).toEqual([]);

      bridge.exec("next");
      expect(loaded).toEqual([YTM_PICK]);
      expect(player.nextVideo).not.toHaveBeenCalled();
      expect(video.muted).toBe(false);
      // That was one song, not a free hand.
      starts();
      fire(video, "ended");
      pick("ytmNextPick");
      expect(loaded).toEqual([YTM_PICK]);
    });

    it("is let through when it only comes after Sonora has left the choice to it", () => {
      const { player, bridge, loaded, starts, pick } = setup();
      bridge.exec("load", SONG);
      starts();
      bridge.exec("next");
      expect(player.nextVideo).toHaveBeenCalledTimes(1);
      pick();
      pick("ytmNextPick");
      expect(loaded).toEqual([YTM_PICK]);
    });

    it("is forgotten once Sonora has a song after all", () => {
      const { video, player, bridge, loaded, starts, pick } = setup();
      bridge.exec("load", SONG);
      starts();
      fire(video, "ended");
      pick();
      bridge.exec("load", NEXT_SONG);
      starts();
      bridge.exec("next");
      expect(loaded).toEqual([]);
      expect(player.nextVideo).toHaveBeenCalledTimes(1);
    });

    it("may open the page: on the song Sonora asked for, or another version of it", () => {
      for (const id of [SONG, "sameSongAlt"]) {
        const { loaded, pick } = setup(`/watch?v=${SONG}`);
        pick(id);
        expect(loaded).toEqual([id]);
      }
      const start = setup("/");
      start.pick();
      expect(start.loaded).toEqual([YTM_PICK]);
    });

    it("has no such freedom once the page's first song has played", () => {
      const { video, loaded, starts, pick } = setup(`/watch?v=${SONG}`);
      pick(SONG);
      starts();
      fire(video, "ended");
      pick();
      expect(loaded).toEqual([SONG]);
    });
  });

  describe("in a new player", () => {
    /** Whether each player was muted while a sound engine was being built, which takes some 60 ms in the app. */
    let mutedMeanwhile: boolean[];
    const param = () => ({ value: 0, setTargetAtTime: vi.fn() });
    const node = () => ({
      type: "", frequency: param(), Q: param(), gain: param(), threshold: param(), knee: param(),
      ratio: param(), attack: param(), release: param(), connect: vi.fn(),
    });

    beforeEach(() => {
      mutedMeanwhile = [];
      vi.stubGlobal(
        "AudioContext",
        class {
          state = "running";
          currentTime = 0;
          destination = {};
          constructor() {
            mutedMeanwhile.push(document.querySelector("video")!.muted);
          }
          suspend = async () => {};
          resume = async () => {};
          createMediaElementSource = node;
          createBiquadFilter = node;
          createGain = node;
          createDynamicsCompressor = node;
        },
      );
    });

    function swap(page: ReturnType<typeof openPage>, id: string) {
      const next = document.createElement("video");
      page.video.remove();
      page.player.appendChild(next);
      page.on(id);
      void next.play();
      return next;
    }

    it("is muted before anything else is done", () => {
      const page = openPage();
      const { bridge } = loadBridge();
      page.ready();
      bridge.exec("load", SONG);

      const next = swap(page, YTM_PICK);
      expect(mutedMeanwhile).toEqual([false, true]);
      expect(next.muted).toBe(true);
    });

    it("does not cost Sonora's own song its sound", () => {
      const page = openPage();
      const { bridge } = loadBridge();
      page.ready();
      bridge.exec("load", SONG);

      const next = swap(page, SONG);
      expect(mutedMeanwhile).toEqual([false, false]);
      expect(next.muted).toBe(false);
    });

    it("plays at Sonora's volume from the start", () => {
      const page = openPage();
      const { bridge } = loadBridge();
      page.ready();
      bridge.exec("load", SONG);
      bridge.exec("volume", 0.2);

      expect(swap(page, SONG).volume).toBe(0.2);
    });
  });

  // YouTube Music reloads its page by itself, for one when its session check
  // asks for it. The song in the address then started over, at full volume,
  // even when Sonora was paused.
  describe("after the page has loaded again", () => {
    it("is at the volume Sonora set before, without waiting to be told", () => {
      openPage().ready();
      loadBridge().bridge.exec("volume", 0.2);

      const { video } = openPage();
      expect(video.volume).toBe(1);
      loadBridge();
      expect(video.volume).toBe(0.2);
      // Nor does the page's own setting, full volume, come through later.
      video.volume = 1;
      fire(video, "volumechange");
      expect(video.volume).toBe(0.2);
    });

    it("stays quiet when Sonora was muted", () => {
      openPage().ready();
      loadBridge().bridge.exec("volume", 0);

      const { video } = openPage();
      loadBridge();
      expect(video.volume).toBe(0);
    });

    it("does not start: the page goes to its start page, which plays nothing", async () => {
      const originalPlay = media.play;
      const { video } = openPage();
      try {
        const { bridge, location } = loadBridge("reload");
        expect(location.replace).toHaveBeenCalledWith("/");
        expect(bridge).toBeUndefined();
        await expect(video.play()).rejects.toThrow();
        expect(video.paused).toBe(true);
      } finally {
        media.play = originalPlay;
      }
    });

    it("leaves a page alone that has no song to start, or that Sonora opened", () => {
      openPage();
      for (const { bridge, location } of [loadBridge("reload", "/"), loadBridge("navigate")]) {
        expect(location.replace).not.toHaveBeenCalled();
        expect(bridge).toBeDefined();
      }
    });

    it("stays on the light start page when that loads again", () => {
      openPage();
      const { bridge, location } = loadBridge("reload", "/moods_and_genres");
      expect(location.replace).not.toHaveBeenCalled();
      expect(bridge).toBeDefined();
    });

    it("tells Sonora once that it has a new page, as soon as it can take a song", () => {
      const page = openPage();
      loadBridge("navigate", "/");
      expect(reports("fresh-page")).toEqual([]);

      page.ready();
      vi.advanceTimersByTime(5000);
      expect(reports("fresh-page")).toHaveLength(1);
      expect(reports("fresh-page")[0].asked).toBeNull();
    });
  });

  it("tells Sonora when a song has to wait for YouTube Music to open first", () => {
    openPage();
    const { bridge, location } = loadBridge("navigate", "/");
    bridge.exec("load", SONG);
    expect(location.assign).toHaveBeenCalledWith(`/watch?v=${SONG}`);
    expect(reports("opening")).toMatchObject([{ asked: SONG }]);
  });

  it("tells Sonora so, too, when the page was opened straight on the song", () => {
    openPage().player.loadVideoById = undefined as never;
    loadBridge("navigate", `/watch?v=${SONG}&t=0`);
    expect(reports("opening")).toMatchObject([{ asked: SONG }]);
    loadBridge("navigate", "/moods_and_genres");
    expect(reports("opening")).toHaveLength(1);
  });

  it("is never mistaken for Sonora's: every report says which song Sonora last asked for", () => {
    const page = openPage();
    const { bridge } = loadBridge();
    page.ready();
    // A page Sonora opened on a song was asked for that one.
    expect(reports("fresh-page")[0].asked).toBe(SONG);

    bridge.exec("load", NEXT_SONG);
    fire(page.video, "playing");
    expect(reports("play").at(-1)).toMatchObject({ videoId: NEXT_SONG, asked: NEXT_SONG });

    fire(page.video, "ended");
    expect(reports("ended").at(-1)!.asked).toBeNull();
    page.on(YTM_PICK);
    fire(page.video, "loadedmetadata");
    expect(reports("track").at(-1)).toMatchObject({ videoId: YTM_PICK, asked: null });

    bridge.exec("load", SONG);
    fire(page.video, "playing");
    expect(reports("play").at(-1)).toMatchObject({ videoId: SONG, asked: SONG });
  });
});
