// @vitest-environment-options {"url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ"}
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const BRIDGE_SOURCE = readFileSync(
  path.resolve(import.meta.dirname, "../src-tauri/src/ytm_bridge.js"),
  "utf-8",
);

interface Bridge {
  exec(action: string, value?: number | null): void;
  request(id: number, request: Record<string, unknown>): void;
}

type BridgeWindow = Window & {
  __sonoraBridge?: Bridge;
  __TAURI_INTERNALS__?: { invoke: ReturnType<typeof vi.fn> };
};

const win = window as BridgeWindow;

// A browser starts playback inside play(): `paused` is true before it and false
// once it returns. jsdom plays nothing, so that is modelled here; the bridge's
// guard for elements YouTube Music swaps in depends on it.
const startedMedia = new WeakSet<HTMLMediaElement>();
Object.defineProperty(HTMLMediaElement.prototype, "play", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    startedMedia.add(this);
    return Promise.resolve();
  },
});
Object.defineProperty(HTMLMediaElement.prototype, "pause", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    startedMedia.delete(this);
  },
});
Object.defineProperty(HTMLMediaElement.prototype, "paused", {
  configurable: true,
  get(this: HTMLMediaElement) {
    return !startedMedia.has(this);
  },
});

function setupPage({ ad }: { ad: boolean }) {
  document.body.innerHTML = `<div id="movie_player" class="${ad ? "ad-showing" : ""}"><video></video></div>`;
  const video = document.querySelector("video")!;
  Object.defineProperty(video, "duration", { value: 200, configurable: true });
  video.pause = vi.fn();
  video.play = vi.fn(() => Promise.resolve());
  const player = document.getElementById("movie_player") as HTMLElement & {
    nextVideo: ReturnType<typeof vi.fn>;
  };
  player.nextVideo = vi.fn();
  return { video, player };
}

function loadBridge() {
  delete win.__sonoraBridge;
  new Function(BRIDGE_SOURCE)();
  // The script looks for the <video> element on an interval.
  vi.advanceTimersByTime(600);
  return win.__sonoraBridge!;
}

const reports = () =>
  win.__TAURI_INTERNALS__!.invoke.mock.calls.map(
    ([, args]) => (args as { state: { reason: string; ad: boolean } }).state,
  );

describe("YouTube Music bridge script", () => {
  const originalJsonParse = JSON.parse;
  const originalResponseJson = typeof Response !== "undefined" ? Response.prototype.json : undefined;

  beforeEach(() => {
    localStorage.clear();
    JSON.parse = originalJsonParse;
    if (typeof Response !== "undefined" && originalResponseJson) {
      Response.prototype.json = originalResponseJson;
    }
    vi.useFakeTimers();
    win.__TAURI_INTERNALS__ = { invoke: vi.fn(() => Promise.resolve()) };
  });

  afterEach(() => {
    vi.useRealTimers();
    JSON.parse = originalJsonParse;
    if (typeof Response !== "undefined" && originalResponseJson) {
      Response.prototype.json = originalResponseJson;
    }
    delete win.__TAURI_INTERNALS__;
    delete win.__sonoraBridge;
  });

  it("reports state once the video element appears", () => {
    setupPage({ ad: false });
    loadBridge();

    const [first] = reports();
    expect(first).toMatchObject({ reason: "ready", videoId: "dQw4w9WgXcQ", ad: false, duration: 200, signedIn: false });
  });

  it("reports YouTube Music's own signed-in flag", () => {
    setupPage({ ad: false });
    (window as unknown as { ytcfg: { get: (k: string) => unknown } }).ytcfg = {
      get: (key) => (key === "LOGGED_IN" ? true : undefined),
    };
    try {
      loadBridge();
      expect(reports()[0]).toMatchObject({ signedIn: true });
    } finally {
      delete (window as unknown as { ytcfg?: unknown }).ytcfg;
    }
  });

  it("controls the track when no ad is playing", () => {
    const { video, player } = setupPage({ ad: false });
    const bridge = loadBridge();

    bridge.exec("seek", 42);
    bridge.exec("next");
    bridge.exec("pause");

    expect(video.currentTime).toBe(42);
    expect(player.nextVideo).toHaveBeenCalledTimes(1);
    expect(video.pause).toHaveBeenCalledTimes(1);
  });

  it("refuses to seek or skip while an ad is playing", () => {
    const { video, player } = setupPage({ ad: true });
    const bridge = loadBridge();

    bridge.exec("seek", 42);
    bridge.exec("next");

    expect(video.currentTime).toBe(0);
    expect(player.nextVideo).not.toHaveBeenCalled();
    expect(reports().filter((s) => s.reason === "blocked-ad")).toHaveLength(2);
    expect(reports().every((s) => s.ad)).toBe(true);
  });

  describe("silence between a song ending and Sonora's reply", () => {
    const endSong = (video: HTMLVideoElement) => video.dispatchEvent(new Event("ended"));

    it("mutes when a song ends and keeps quiet through pause and volume commands", () => {
      const { video } = setupPage({ ad: false });
      const bridge = loadBridge();

      endSong(video);
      expect(video.muted).toBe(true);
      expect(reports().at(-1)?.reason).toBe("ended");

      bridge.exec("pause");
      bridge.exec("volume", 0.5);
      expect(video.muted).toBe(true);
    });

    it.each([
      ["next", undefined],
      ["play", undefined],
      ["toggle", undefined],
      ["previous", undefined],
      ["seek", 0],
    ])("plays with sound again after Sonora sends %s", (action, value) => {
      const { video } = setupPage({ ad: false });
      (document.getElementById("movie_player") as HTMLElement & { previousVideo: () => void }).previousVideo = vi.fn();
      const bridge = loadBridge();

      endSong(video);
      bridge.exec(action, value);
      expect(video.muted).toBe(false);
    });

    it("hands over to YouTube Music's autoplay with sound", () => {
      const { video, player } = setupPage({ ad: false });
      const bridge = loadBridge();

      endSong(video);
      bridge.exec("next");
      expect(player.nextVideo).toHaveBeenCalledTimes(1);
      expect(video.muted).toBe(false);
    });

    it("does not mute when an ad ends, since Sonora sends nothing for it", () => {
      const { video } = setupPage({ ad: true });
      loadBridge();

      endSong(video);
      expect(video.muted).toBe(false);
      expect(video.pause).not.toHaveBeenCalled();
    });
  });

  /*
   * Regression guard for the "audio leak": YouTube Music's own autoplay was
   * heard for a moment between songs (reported twice). These tests drive the
   * real bridge script against a page that behaves like YouTube Music when it
   * leaks: it swaps in a song of its own, resets `muted` and plays.
   * Do not weaken or delete them; if one fails, the leak is back.
   */
  describe("only the song Sonora chose is ever heard", () => {
    const SONORA_SONG = "dQw4w9WgXcQ";
    const SONORA_NEXT = "nextSonora1";
    const YTM_AUTOPLAY = "ytmAutoPlay";

    function setupLivePage() {
      const { video } = setupPage({ ad: false });
      let current = SONORA_SONG;
      const player = document.getElementById("movie_player") as HTMLElement & Record<string, unknown>;
      player.getVideoData = () => ({ video_id: current });
      const start = (id: string) => {
        current = id;
        // What YouTube Music does when it starts a song: its own mute state, then play.
        video.muted = false;
        for (const type of ["loadstart", "volumechange", "loadedmetadata", "play", "playing"]) {
          video.dispatchEvent(new Event(type));
        }
      };
      player.loadVideoById = vi.fn((id: string) => start(id));
      player.nextVideo = vi.fn(() => start(YTM_AUTOPLAY));
      player.previousVideo = vi.fn(() => start("previousSng"));
      const bridge = loadBridge();
      bridge.exec("load" as never, SONORA_SONG as never);
      return { video, player, bridge, autoplay: () => start(YTM_AUTOPLAY), current: () => current };
    }

    it("keeps YouTube Music's autoplay silent after a song ends, until Sonora loads its next song", () => {
      const { video, bridge, autoplay } = setupLivePage();

      video.dispatchEvent(new Event("ended"));
      autoplay(); // the page starts its own pick before Sonora answers
      expect(video.muted).toBe(true);
      video.dispatchEvent(new Event("timeupdate"));
      expect(video.muted).toBe(true);

      // A pause or volume change from Sonora is not a decision.
      bridge.exec("pause");
      bridge.exec("volume", 0.8);
      expect(video.muted).toBe(true);

      bridge.exec("load" as never, SONORA_NEXT as never);
      expect(video.muted).toBe(false);
    });

    it("keeps a crossfade into YouTube Music's own pick silent, even without an ended event", () => {
      const { video, bridge, autoplay } = setupLivePage();

      autoplay();
      expect(video.muted).toBe(true);
      // The page cannot turn the sound back on by itself.
      video.muted = false;
      video.dispatchEvent(new Event("volumechange"));
      expect(video.muted).toBe(true);

      bridge.exec("load" as never, SONORA_NEXT as never);
      expect(video.muted).toBe(false);
    });

    it("plays the song with sound once Sonora adopts it", () => {
      const { video, bridge, autoplay } = setupLivePage();

      autoplay();
      expect(video.muted).toBe(true);
      bridge.exec("adopt" as never, YTM_AUTOPLAY as never);
      expect(video.muted).toBe(false);
      video.dispatchEvent(new Event("timeupdate"));
      expect(video.muted).toBe(false);
    });

    it("hands over to YouTube Music's autoplay with sound when Sonora asks for it", () => {
      const { video, player, bridge } = setupLivePage();

      video.dispatchEvent(new Event("ended"));
      bridge.exec("next");
      expect(player.nextVideo).toHaveBeenCalledTimes(1);
      expect(video.muted).toBe(false);
    });

    it("plays the page's held pick instead of skipping past it when Sonora hands over late", () => {
      const { video, player, bridge, autoplay, current } = setupLivePage();

      video.dispatchEvent(new Event("ended"));
      autoplay();
      bridge.exec("next");
      expect(player.nextVideo).not.toHaveBeenCalled();
      expect(current()).toBe(YTM_AUTOPLAY);
      expect(video.muted).toBe(false);
    });

    it("never resumes a song YouTube Music started on its own", () => {
      const { video, player, bridge, autoplay, current } = setupLivePage();

      autoplay();
      bridge.exec("play");
      expect(player.loadVideoById).toHaveBeenLastCalledWith(SONORA_SONG);
      expect(current()).toBe(SONORA_SONG);
      expect(video.muted).toBe(false);
    });

    it("leaves Sonora's own song, ads and the page's restored song audible", () => {
      const { video } = setupLivePage();
      for (const type of ["play", "playing", "timeupdate", "volumechange"]) video.dispatchEvent(new Event(type));
      expect(video.muted).toBe(false);

      document.getElementById("movie_player")!.classList.add("ad-showing");
      video.dispatchEvent(new Event("playing"));
      expect(video.muted).toBe(false);
    });

    // Recorded in the real app (0.9.14): at a song's end YouTube Music sometimes
    // starts its own pick in a brand-new <video>, calling play() before the
    // element is in the page, then removes the old one. The bridge only found
    // the new element on its lookup interval, so ~200 ms of that song was heard.
    it("keeps a new <video> YouTube Music swaps in silent from its first play()", () => {
      const { video, bridge, current } = setupLivePage();
      const player = document.getElementById("movie_player") as HTMLElement & Record<string, unknown>;
      let id = current();
      player.getVideoData = () => ({ video_id: id });

      id = YTM_AUTOPLAY;
      const swapped = document.createElement("video");
      expect(swapped.paused).toBe(true);
      void swapped.play(); // still detached, as YouTube Music does it
      expect(swapped.muted).toBe(true);

      video.remove();
      player.appendChild(swapped);
      swapped.muted = false; // the page's own mute state for its new song
      for (const type of ["loadstart", "loadedmetadata", "play", "playing", "timeupdate"]) {
        swapped.dispatchEvent(new Event(type));
        expect(swapped.muted).toBe(true);
      }

      // Sonora picks its next song; it is heard from the new element.
      id = SONORA_NEXT;
      bridge.exec("load" as never, SONORA_NEXT as never);
      expect(swapped.muted).toBe(false);
      swapped.dispatchEvent(new Event("timeupdate"));
      expect(swapped.muted).toBe(false);
    });

    // Also recorded in the real app: YouTube Music sometimes plays its own pick
    // on in the same stream, firing no media event. Only its player says so,
    // and the hidden page's timers are too throttled to notice in time.
    it("silences YouTube Music's pick the moment its player switches songs, without a media event", () => {
      const { video, bridge } = setupLivePage();
      const player = document.getElementById("movie_player") as HTMLElement & Record<string, unknown>;
      let id: string = SONORA_SONG;
      player.getVideoData = () => ({ video_id: id });
      vi.advanceTimersByTime(600);

      id = YTM_AUTOPLAY;
      player.dispatchEvent(new Event("onVideoDataChange"));
      expect(video.muted).toBe(true);

      id = SONORA_NEXT;
      bridge.exec("load" as never, SONORA_NEXT as never);
      expect(video.muted).toBe(false);
    });

    // In the app, #movie_player is in the page before YouTube Music's player
    // has started. Its events then come through the player's own
    // addEventListener, which it puts on the element later, not as DOM events.
    // A bridge that looked too early listened on the plain element and never
    // heard a same-stream switch, so YouTube Music's own pick leaked whenever it
    // differed from Sonora's next song (shuffle, mixed queues).
    it("listens through the player's own events once the player starts, even if it looked earlier", () => {
      const { video } = setupPage({ ad: false });
      const player = document.getElementById("movie_player") as HTMLElement & Record<string, unknown>;
      const bridge = loadBridge(); // looks at #movie_player before the player has started
      vi.advanceTimersByTime(600);

      let id = SONORA_SONG;
      const listeners: Record<string, Array<() => void>> = {};
      player.getVideoData = () => ({ video_id: id });
      player.addEventListener = (type: string, listener: () => void) => {
        (listeners[type] ??= []).push(listener);
      };
      player.loadVideoById = vi.fn((next: string) => {
        id = next;
      });
      vi.advanceTimersByTime(600);
      bridge.exec("load" as never, SONORA_SONG as never);
      expect(video.muted).toBe(false);

      id = YTM_AUTOPLAY;
      for (const listener of listeners.onVideoDataChange ?? []) listener();
      expect(video.muted).toBe(true);

      bridge.exec("load" as never, SONORA_NEXT as never);
      expect(video.muted).toBe(false);
    });

    // Recorded in the app (0.9.41): at a song's end YouTube Music moved on to its
    // own pick in the same stream, the bridge muted it, and then the page set
    // `muted = false` itself and called play() on the already playing element.
    // Neither fires an event in time; the next volumechange came ~300 ms later,
    // and that much of YouTube Music's pick was heard.
    it("never lets the page turn the sound back on for its own pick, even without an event", () => {
      const { video, bridge, autoplay } = setupLivePage();

      autoplay();
      expect(video.muted).toBe(true);
      video.muted = false; // the page's own write, with no event after it
      expect(video.muted).toBe(true);

      // Sonora's own song may be unmuted by the page as usual.
      bridge.exec("load" as never, SONORA_NEXT as never);
      expect(video.muted).toBe(false);
      video.muted = true;
      video.muted = false;
      expect(video.muted).toBe(false);
    });

    it("never lets a second element play over the attached one", () => {
      const { video } = setupLivePage();
      const extra = document.createElement("video");
      document.getElementById("movie_player")!.appendChild(extra);
      void extra.play();
      expect(extra.muted).toBe(true);
      // Sonora's own song keeps playing with sound in the attached element.
      video.dispatchEvent(new Event("timeupdate"));
      expect(video.muted).toBe(false);
    });

    it("sets the element's mute in one place only", () => {
      // Every other `video.muted =` reopens the leak: route changes through enforceSilence().
      const assignments = BRIDGE_SOURCE.match(/\.muted\s*=(?!=)/g) ?? [];
      expect(assignments).toHaveLength(1);
    });

    it("drops a delayed metadata track report from an earlier song after loading a new one", () => {
      const { video, player, bridge } = setupLivePage();
      win.__TAURI_INTERNALS__!.invoke.mockClear();

      try {
        video.dispatchEvent(new Event("loadedmetadata"));
        const beforeLoadCount = reports().length;
        player.loadVideoById = vi.fn();
        bridge.exec("load" as never, SONORA_NEXT as never);
        vi.advanceTimersByTime(650);

        expect(reports().slice(beforeLoadCount).filter((s) => s.reason === "track")).toEqual([]);
      } finally {
        window.history.replaceState(null, "", "/watch?v=dQw4w9WgXcQ");
      }
    });
  });

  it("still allows pausing during an ad", () => {
    const { video } = setupPage({ ad: true });
    const bridge = loadBridge();

    bridge.exec("pause");

    expect(video.pause).toHaveBeenCalledTimes(1);
  });

  describe("media keys", () => {
    type Handler = (() => void) | null;
    let handlers: Map<string, Handler>;

    beforeEach(() => {
      handlers = new Map();
      Object.defineProperty(navigator, "mediaSession", {
        configurable: true,
        value: { setActionHandler: (action: string, handler: Handler) => handlers.set(action, handler) },
      });
    });

    afterEach(() => {
      delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
    });

    it("hands next and previous to Sonora instead of the page", () => {
      setupPage({ ad: false });
      loadBridge();

      handlers.get("nexttrack")!();
      handlers.get("previoustrack")!();

      expect(reports().map((s) => s.reason)).toEqual(expect.arrayContaining(["media-next", "media-previous"]));
    });

    it("keeps the page from taking skips back but passes other actions through", () => {
      setupPage({ ad: false });
      loadBridge();
      const pageNext = vi.fn();
      const pagePlay = vi.fn();

      navigator.mediaSession.setActionHandler("nexttrack", pageNext);
      navigator.mediaSession.setActionHandler("play", pagePlay);
      handlers.get("nexttrack")!();

      expect(pageNext).not.toHaveBeenCalled();
      expect(reports().at(-1)?.reason).toBe("media-next");
      expect(handlers.get("play")).toBe(pagePlay);
    });
  });

  it("forwards search params when given and omits them for unfiltered search", async () => {
    setupPage({ ad: false });
    (window as unknown as { ytcfg: { get: (k: string) => unknown } }).ytcfg = {
      get: (key) => (key === "INNERTUBE_CONTEXT" ? { client: { clientName: "WEB_REMIX" } } : undefined),
    };
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => "{}" }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const bridge = loadBridge();
      bridge.request(1, { kind: "search", query: "fitrat", params: "EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D" });
      bridge.request(2, { kind: "search", query: "fitrat" });

      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const firstBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
      const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
      expect(firstBody).toMatchObject({ query: "fitrat", params: "EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D" });
      expect(secondBody).toMatchObject({ query: "fitrat" });
      expect(secondBody).not.toHaveProperty("params");
    } finally {
      vi.unstubAllGlobals();
      delete (window as unknown as { ytcfg?: unknown }).ytcfg;
    }
  });

  it("handles history and rate catalog requests with expected YouTube Music endpoints", async () => {
    setupPage({ ad: false });
    (window as unknown as { ytcfg: { get: (k: string) => unknown } }).ytcfg = {
      get: (key) => (key === "INNERTUBE_CONTEXT" ? { client: { clientName: "WEB_REMIX" } } : undefined),
    };
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => "{}" }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const bridge = loadBridge();
      bridge.request(10, { kind: "history" });
      bridge.request(11, { kind: "rate", videoId: "dQw4w9WgXcQ", rating: "LIKE" });
      bridge.request(12, { kind: "rate", videoId: "dQw4w9WgXcQ", rating: "INDIFFERENT" });

      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      expect(fetchMock.mock.calls[0][0]).toContain("/youtubei/v1/browse?");
      expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({
        browseId: "FEmusic_history",
      });

      expect(fetchMock.mock.calls[1][0]).toContain("/youtubei/v1/like/like?");
      expect(JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string)).toMatchObject({
        target: { videoId: "dQw4w9WgXcQ" },
      });

      expect(fetchMock.mock.calls[2][0]).toContain("/youtubei/v1/like/removelike?");
      expect(JSON.parse((fetchMock.mock.calls[2][1] as RequestInit).body as string)).toMatchObject({
        target: { videoId: "dQw4w9WgXcQ" },
      });
    } finally {
      vi.unstubAllGlobals();
      delete (window as unknown as { ytcfg?: unknown }).ytcfg;
    }
  });

  it("looks up a linked video without touching the player", async () => {
    setupPage({ ad: false });
    (window as unknown as { ytcfg: { get: (k: string) => unknown } }).ytcfg = {
      get: (key) => (key === "INNERTUBE_CONTEXT" ? { client: { clientName: "WEB_REMIX" } } : undefined),
    };
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => "{}" }));
    vi.stubGlobal("fetch", fetchMock);
    const address = location.href;
    try {
      loadBridge().request(20, { kind: "video", videoId: "jNQXAC9IVRw" });

      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0][0]).toContain("/youtubei/v1/next?");
      expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({ videoId: "jNQXAC9IVRw" });
      expect(location.href).toBe(address);
    } finally {
      vi.unstubAllGlobals();
      delete (window as unknown as { ytcfg?: unknown }).ytcfg;
    }
  });

  it("keeps YouTube Music's service worker from running", async () => {
    const unregister = vi.fn(() => Promise.resolve(true));
    const register = vi.fn(() => Promise.resolve({}));
    const workers = { register, getRegistrations: () => Promise.resolve([{ unregister }]) };
    Object.defineProperty(navigator, "serviceWorker", { value: workers, configurable: true });
    try {
      setupPage({ ad: false });
      loadBridge();
      await vi.waitFor(() => expect(unregister).toHaveBeenCalled());

      await expect(navigator.serviceWorker.register("/sw.js")).rejects.toMatchObject({ name: "SecurityError" });
      expect(register).not.toHaveBeenCalled();
      expect(win.__sonoraBridge).toBeDefined();
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });

  it("does nothing outside music.youtube.com", () => {
    setupPage({ ad: false });
    delete win.__sonoraBridge;
    const source = BRIDGE_SOURCE.replace('"music.youtube.com"', '"other.example"');
    new Function(source)();

    expect(win.__sonoraBridge).toBeUndefined();
  });

  describe("audio quality and Web Audio DSP", () => {
    it("prefers highest quality original audio formats in lossless mode and saves bandwidth in saver mode", () => {
      setupPage({ ad: false });
      const bridge = loadBridge();

      const samplePayload = () =>
        JSON.stringify({
          videoDetails: { videoId: "dQw4w9WgXcQ", title: "Track" },
          playerConfig: { audioConfig: { loudnessDb: -4.5 } },
          streamingData: {
            adaptiveFormats: [
              { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"', bitrate: 2000000 },
              {
                itag: 249,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 52000,
                audioQuality: "AUDIO_QUALITY_LOW",
                audioSampleRate: "48000",
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 129000,
                audioQuality: "AUDIO_QUALITY_MEDIUM",
                audioSampleRate: "44100",
              },
              {
                itag: 251,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 160000,
                audioQuality: "AUDIO_QUALITY_MEDIUM",
                audioSampleRate: "48000",
              },
              {
                itag: 774,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 256000,
                audioQuality: "AUDIO_QUALITY_HIGH",
                audioSampleRate: "48000",
              },
              {
                itag: 999,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 256000,
                audioQuality: "AUDIO_QUALITY_HIGH",
                audioTrack: { isAutoDubbed: true, audioIsDefault: false },
              },
            ],
          },
        });

      bridge.exec("audioConfig", { quality: "lossless", profile: "clarity", normalizeVolume: true } as unknown as number);
      const losslessParsed = JSON.parse(samplePayload()) as {
        streamingData: { adaptiveFormats: Array<{ itag: number }> };
      };
      expect(losslessParsed.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([137, 774]);

      bridge.exec("audioConfig", { quality: "high", profile: "off", normalizeVolume: true } as unknown as number);
      const highParsed = JSON.parse(samplePayload()) as {
        streamingData: { adaptiveFormats: Array<{ itag: number }> };
      };
      expect(highParsed.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([137, 774, 251, 140]);

      bridge.exec("audioConfig", { quality: "saver", profile: "off", normalizeVolume: false } as unknown as number);
      const saverParsed = JSON.parse(samplePayload()) as {
        streamingData: { adaptiveFormats: Array<{ itag: number }> };
      };
      expect(saverParsed.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([137, 249, 140]);
    });

    it("keeps only the smallest video stream per codec whatever the audio quality", () => {
      setupPage({ ad: false });
      localStorage.setItem("yt-player-quality", JSON.stringify({ data: "auto" }));
      const bridge = loadBridge();

      const payload = () =>
        JSON.stringify({
          videoDetails: { videoId: "dQw4w9WgXcQ", title: "Track" },
          streamingData: {
            adaptiveFormats: [
              { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080, bitrate: 4000000 },
              { itag: 160, mimeType: 'video/mp4; codecs="avc1.4d400c"', height: 144, bitrate: 110000 },
              { itag: 248, mimeType: 'video/webm; codecs="vp9"', height: 1080, bitrate: 2600000 },
              { itag: 278, mimeType: 'video/webm; codecs="vp9"', height: 144, bitrate: 95000 },
              { itag: 399, mimeType: 'video/mp4; codecs="av01.0.08M.08"', height: 1080, bitrate: 2000000 },
              {
                itag: 251,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 160000,
                audioQuality: "AUDIO_QUALITY_MEDIUM",
              },
            ],
          },
        });

      for (const quality of ["lossless", "high", "balanced", "saver"]) {
        bridge.exec("audioConfig", { quality, profile: "off", normalizeVolume: false } as unknown as number);
        const parsed = JSON.parse(payload()) as { streamingData: { adaptiveFormats: Array<{ itag: number }> } };
        expect(parsed.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([160, 278, 399, 251]);
        expect(JSON.parse(localStorage.getItem("yt-player-quality")!).data).toBe("auto");
      }
    });

    it("leaves video streams alone when audio only comes muxed with video", () => {
      setupPage({ ad: false });
      const bridge = loadBridge();
      bridge.exec("audioConfig", { quality: "high", profile: "off", normalizeVolume: true } as unknown as number);

      const parsed = JSON.parse(
        JSON.stringify({
          videoDetails: { videoId: "dQw4w9WgXcQ" },
          streamingData: {
            adaptiveFormats: [
              { itag: 22, mimeType: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"', height: 720 },
              { itag: 18, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', height: 360 },
            ],
          },
        }),
      ) as { streamingData: { adaptiveFormats: Array<{ itag: number }> } };
      expect(parsed.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([22, 18]);
    });

    it("avoids forcing tiny quality when only muxed formats exist in high or lossless mode", () => {
      const { video, player } = setupPage({ ad: false });
      const playerWithRange = player as HTMLElement & {
        setPlaybackQualityRange: ReturnType<typeof vi.fn>;
        getPlayerResponse: () => unknown;
      };
      playerWithRange.setPlaybackQualityRange = vi.fn();
      playerWithRange.getPlayerResponse = () => ({
        videoDetails: { videoId: "dQw4w9WgXcQ" },
        streamingData: {
          adaptiveFormats: [{ itag: 18, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', bitrate: 500000 }],
        },
      });

      const bridge = loadBridge();
      bridge.exec("audioConfig", { quality: "lossless", profile: "off", normalizeVolume: true } as unknown as number);
      video.dispatchEvent(new Event("loadedmetadata"));

      expect(playerWithRange.setPlaybackQualityRange).toHaveBeenLastCalledWith("medium", "hd720");
    });

    it("wires Web Audio EQ, loudness normalization, and safety limiter for blob media", () => {
      const { video } = setupPage({ ad: false });
      Object.defineProperty(video, "currentSrc", {
        value: "blob:https://music.youtube.com/stream-1",
        configurable: true,
      });

      const createdFilters: Array<{
        type: string;
        frequency: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        Q: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        connect: ReturnType<typeof vi.fn>;
      }> = [];
      const createdGains: Array<{ gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; connect: ReturnType<typeof vi.fn> }> = [];
      const createdCompressors: Array<{
        threshold: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        knee: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        ratio: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        attack: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        release: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
        connect: ReturnType<typeof vi.fn>;
      }> = [];

      const makeParam = (initial = 0) => ({ value: initial, setTargetAtTime: vi.fn() });
      class FakeAudioContext {
        state = "running";
        currentTime = 1.5;
        sampleRate = 48000;
        destination = { kind: "destination" };
        resume = vi.fn(async () => {});
        createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }));
        createBiquadFilter = vi.fn(() => {
          const f = { type: "peaking", frequency: makeParam(), Q: makeParam(), gain: makeParam(), connect: vi.fn() };
          createdFilters.push(f);
          return f;
        });
        createGain = vi.fn(() => {
          const g = { gain: makeParam(1), connect: vi.fn() };
          createdGains.push(g);
          return g;
        });
        createDynamicsCompressor = vi.fn(() => {
          const c = {
            threshold: makeParam(),
            knee: makeParam(),
            ratio: makeParam(1),
            attack: makeParam(),
            release: makeParam(),
            connect: vi.fn(),
          };
          createdCompressors.push(c);
          return c;
        });
      }

      vi.stubGlobal("AudioContext", FakeAudioContext);
      try {
        const bridge = loadBridge();
        JSON.parse(
          JSON.stringify({
            videoDetails: { videoId: "dQw4w9WgXcQ" },
            playerConfig: { audioConfig: { loudnessDb: -4.0 } },
            streamingData: {
              adaptiveFormats: [
                {
                  itag: 774,
                  mimeType: 'audio/webm; codecs="opus"',
                  bitrate: 256000,
                  audioSampleRate: "48000",
                  audioQuality: "AUDIO_QUALITY_HIGH",
                },
              ],
            },
          }),
        );

        bridge.exec("audioConfig", { quality: "lossless", profile: "clarity", normalizeVolume: true } as unknown as number);

        expect(createdFilters).toHaveLength(6); // highpass + 5 EQ bands
        expect(createdFilters[0].type).toBe("highpass");
        expect(createdFilters[2].gain.setTargetAtTime).toHaveBeenCalledWith(-2.8, 1.5, 0.05); // 280 Hz de-mud
        expect(createdFilters[5].gain.setTargetAtTime).toHaveBeenCalledWith(2.5, 1.5, 0.05); // 11.5 kHz air
        expect(createdCompressors[0].ratio.setTargetAtTime).toHaveBeenCalledWith(10, 1.5, 0.04);

        const lastReport = win.__TAURI_INTERNALS__!.invoke.mock.calls.at(-1)![1] as {
          state: { reason: string; audioInfo?: { codec?: string; bitrateKbps?: number; dspActive?: boolean; dspSampleRate?: number } };
        };
        expect(lastReport.state.reason).toBe("audio");
        expect(lastReport.state.audioInfo).toMatchObject({
          codec: "Opus",
          bitrateKbps: 256,
          dspActive: true,
          dspSampleRate: 48000,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("falls back to best available quality without stopping when lossless stream is unavailable", () => {
      const { video } = setupPage({ ad: false });
      const bridge = loadBridge();

      bridge.exec("audioConfig", { quality: "lossless", profile: "off", normalizeVolume: true } as unknown as number);

      const parsed = JSON.parse(
        JSON.stringify({
          videoDetails: { videoId: "dQw4w9WgXcQ", title: "Standard Track" },
          streamingData: {
            adaptiveFormats: [
              {
                itag: 249,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 52000,
                audioQuality: "AUDIO_QUALITY_LOW",
                audioSampleRate: "48000",
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 129000,
                audioQuality: "AUDIO_QUALITY_MEDIUM",
                audioSampleRate: "44100",
              },
              {
                itag: 251,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 160000,
                audioQuality: "AUDIO_QUALITY_MEDIUM",
                audioSampleRate: "48000",
              },
            ],
          },
        }),
      ) as { streamingData: { adaptiveFormats: Array<{ itag: number }> } };

      // Keeps best available non-lossless streams (Opus 160k + AAC 129k) instead of failing
      expect(parsed.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([251, 140]);

      video.dispatchEvent(new Event("loadedmetadata"));
      const last = win.__TAURI_INTERNALS__!.invoke.mock.calls.at(-1)![1] as {
        state: { audioInfo?: { bitrateKbps?: number; effectiveQuality?: string; fallbackUsed?: boolean; fallbackReason?: string } };
      };
      expect(last.state.audioInfo).toMatchObject({
        bitrateKbps: 160,
        effectiveQuality: "high",
        fallbackUsed: true,
      });
      expect(last.state.audioInfo?.fallbackReason).toContain("best available");
    });

    it("recovers playback from current time without stopping when a lossless stream stalls or errors", () => {
      const { video, player } = setupPage({ ad: false });
      const playerWithLoad = player as HTMLElement & { loadVideoById: ReturnType<typeof vi.fn> };
      playerWithLoad.loadVideoById = vi.fn();

      const bridge = loadBridge();
      bridge.exec("audioConfig", { quality: "lossless", profile: "off", normalizeVolume: true } as unknown as number);

      const twoTierPayload = () =>
        JSON.stringify({
          videoDetails: { videoId: "dQw4w9WgXcQ", title: "Track" },
          streamingData: {
            adaptiveFormats: [
              {
                itag: 251,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 160000,
                audioQuality: "AUDIO_QUALITY_MEDIUM",
                audioSampleRate: "48000",
              },
              {
                itag: 774,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 256000,
                audioQuality: "AUDIO_QUALITY_HIGH",
                audioSampleRate: "48000",
              },
            ],
          },
        });

      const initial = JSON.parse(twoTierPayload()) as { streamingData: { adaptiveFormats: Array<{ itag: number }> } };
      expect(initial.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([774]);

      // Simulate active playback at 42s, then a stall for >4s
      Object.defineProperty(video, "paused", { value: false, configurable: true });
      video.currentTime = 42;
      video.dispatchEvent(new Event("waiting"));
      vi.advanceTimersByTime(4100);

      expect(playerWithLoad.loadVideoById).toHaveBeenCalledWith("dQw4w9WgXcQ", 42);

      // Reloaded playerResponse now includes the fallback 160k stream
      const recovered = JSON.parse(twoTierPayload()) as { streamingData: { adaptiveFormats: Array<{ itag: number }> } };
      expect(recovered.streamingData.adaptiveFormats.map((f) => f.itag)).toEqual([251]);

      const reportStates = win.__TAURI_INTERNALS__!.invoke.mock.calls.map(
        ([, args]) => (args as { state: { reason: string; audioInfo?: { fallbackUsed?: boolean; effectiveQuality?: string } } }).state,
      );
      expect(reportStates.some((s) => s.reason === "audio" && s.audioInfo?.fallbackUsed && s.audioInfo.effectiveQuality === "high")).toBe(true);
    });
  });
});
