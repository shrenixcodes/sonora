import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Track } from "../src/types/music";
import type { YtmCommand, YtmState } from "../src/lib/playback/ytm-bridge";
import { storage } from "../src/lib/storage";

// Keep tests offline: no lyrics requests, no image decoding.
vi.mock("../src/lib/lyrics/providers", () => ({
  lyricsService: {
    getLyrics: async (t: Track) => ({
      trackId: t.id,
      isSynced: true,
      lines: [{ timeMs: 0, text: "first line" }],
      plainLyrics: "first line",
    }),
  },
}));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));

const { PlaybackEngine } = await import("../src/lib/playback/engine");

const track = (id: string): Track => ({ id, title: `Song ${id}`, artist: "Artist", duration: 200, artworkUrl: "" });
const list = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"].map(track);
/** Mirrors SKIP_SETTLE_MS in the engine. */
const SKIP_SETTLE_MS = 400;

function report(overrides: Partial<YtmState>): YtmState {
  return {
    reason: "time",
    videoId: null,
    title: null,
    artist: null,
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

function setup(available = true) {
  const sent: YtmCommand[] = [];
  const bridge = {
    available,
    control: vi.fn(async (command: YtmCommand) => {
      sent.push(command);
    }),
    onState: vi.fn(async () => () => {}),
  };
  const engine = new PlaybackEngine(bridge);
  return { engine, sent };
}

describe("PlaybackEngine with the YouTube Music bridge", () => {
  beforeEach(() => localStorage.clear());

  it("asks the page to load the track and follows its reports", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);

    expect(sent).toEqual([{ action: "load", value: "aaaaaaaaaaa" }]);
    expect(engine.currentState.status).toBe("loading");

    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", currentTime: 1.5 }));
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.currentTime).toBe(1.5);
  });

  it("shows an ad as an ad and refuses to seek through it", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", ad: true, title: "Some ad" }));

    expect(engine.currentState.isAd).toBe(true);
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentTrack?.title).toBe("Song aaaaaaaaaaa");

    engine.seekTo(60);
    expect(sent.some((c) => c.action === "seek")).toBe(false);
  });

  it("plays the next track in Sonora's queue when one ends", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa" }));
    engine.handleBridgeState(report({ reason: "ended", videoId: "aaaaaaaaaaa", paused: true }));

    expect(sent.at(-1)).toEqual({ action: "load", value: "bbbbbbbbbbb" });
    expect(engine.currentTrack?.id).toBe("bbbbbbbbbbb");
  });

  it("skips through Sonora's queue from media keys", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa" }));

    engine.handleBridgeState(report({ reason: "media-next", videoId: "aaaaaaaaaaa" }));

    expect(sent.at(-1)).toEqual({ action: "load", value: "bbbbbbbbbbb" });
    expect(engine.currentTrack?.id).toBe("bbbbbbbbbbb");
  });

  it("goes back a track from media keys near the start of a song", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[1], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "bbbbbbbbbbb", currentTime: 1 }));

    engine.handleBridgeState(report({ reason: "media-previous", videoId: "bbbbbbbbbbb", currentTime: 1 }));

    expect(sent.at(-1)).toEqual({ action: "load", value: "aaaaaaaaaaa" });
    expect(engine.currentTrack?.id).toBe("aaaaaaaaaaa");
  });

  it("follows the page when it moves on by itself", () => {
    const { engine } = setup();
    engine.playTrack(list[2], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "ccccccccccc" }));
    engine.handleBridgeState(
      report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Radio pick", artist: "Someone", artworkUrl: "art.jpg" }),
    );

    expect(engine.currentTrack).toMatchObject({ id: "zzzzzzzzzzz", title: "Radio pick", artist: "Someone" });
  });

  it("plays the next track in Sonora's queue when the page moves on while tracks are upcoming", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa" }));

    // Page finishes track and auto-advances to an unqueued radio track
    engine.handleBridgeState(
      report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Radio pick", artist: "Someone", artworkUrl: "art.jpg" }),
    );

    // Instead of adopting the foreign radio pick, Sonora advances to list[1]
    expect(engine.currentTrack?.id).toBe(list[1].id);
    expect(sent.at(-1)).toEqual({ action: "load", value: list[1].id });
  });

  it("follows the page when it plays a different track than the one asked for", () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    expect(engine.currentState.status).toBe("loading");

    // Seen live: YouTube Music can put on a song of its own instead of ours.
    engine.handleBridgeState(
      report({
        reason: "track",
        videoId: "zzzzzzzzzzz",
        title: "Something else",
        artist: "Someone",
        currentTime: 12,
      }),
    );

    // Waiting for an id that is never coming would freeze the interface on the
    // wrong song, with the wrong lyrics, while the music played on.
    expect(engine.currentTrack?.id).toBe("zzzzzzzzzzz");
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.currentTime).toBe(12);
  });

  it("confirms a load only when the page reports the requested video id", () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    expect(engine.currentState.status).toBe("loading");

    // Another version of the song with the same title is not the one asked for.
    engine.handleBridgeState(
      report({ reason: "play", videoId: "aaaaaaaaaa2", title: "Song aaaaaaaaaaa", currentTime: 0.5 }),
    );
    expect(engine.currentState.status).toBe("loading");

    // A playing report without an id can still be about the previous song.
    engine.handleBridgeState(report({ reason: "time", videoId: null, title: "Old song", currentTime: 80 }));
    expect(engine.currentState.status).toBe("loading");
    expect(engine.currentTrack?.title).toBe("Song aaaaaaaaaaa");

    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", currentTime: 0.5 }));
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.currentTime).toBe(0.5);
  });

  describe("after YouTube Music's autoplay takes over", () => {
    function playIntoAutoplay() {
      const first = setup();
      storage.saveSettings({ ...storage.getSettings(), autoPlayNext: true });
      first.engine.playTrack(list[2], list);
      first.engine.handleBridgeState(report({ reason: "play", videoId: "ccccccccccc" }));
      first.engine.handleBridgeState(
        report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Radio pick", artist: "Someone", currentTime: 1 }),
      );
      return first;
    }

    it("goes back to the song autoplay followed", () => {
      const { engine, sent } = playIntoAutoplay();
      expect(engine.currentTrack?.id).toBe("zzzzzzzzzzz");

      engine.previous();
      expect(sent.at(-1)).toEqual({ action: "load", value: "ccccccccccc" });
      expect(engine.currentTrack?.id).toBe("ccccccccccc");
      expect(engine.upcoming.map((t) => t.id)).toEqual(["zzzzzzzzzzz"]);
    });

    it("reopens on the autoplayed song after a restart", () => {
      playIntoAutoplay();
      window.dispatchEvent(new Event("pagehide"));

      const second = setup();
      expect(second.engine.currentTrack).toMatchObject({ id: "zzzzzzzzzzz", title: "Radio pick" });
      expect(second.engine.upcoming).toEqual([]);

      second.engine.previous();
      expect(second.engine.currentTrack?.id).toBe("ccccccccccc");
    });

    it("reopens on the autoplayed song from a queue saved before it joined the queue", () => {
      storage.saveQueue({ tracks: list, order: [0, 1, 2], position: 2 });
      storage.saveLastTrack({ ...track("zzzzzzzzzzz"), title: "Radio pick" });

      const { engine } = setup();
      expect(engine.currentTrack?.id).toBe("zzzzzzzzzzz");
      engine.previous();
      expect(engine.currentTrack?.id).toBe("ccccccccccc");
    });
  });

  it("plays in the shuffled order that Up next shows", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.toggleShuffle();
    const shown = engine.upcoming[0].id;

    engine.next();
    expect(sent.at(-1)).toEqual({ action: "load", value: shown });
  });

  it("loads once for a run of skips, for the track they land on", () => {
    vi.useFakeTimers();
    try {
      const long = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"].map(track);
      const { engine, sent } = setup();
      const loads = () => sent.filter((c) => c.action === "load");
      engine.playTrack(long[0], long);

      engine.next();
      expect(loads().at(-1)).toEqual({ action: "load", value: "bbbbbbbbbbb" });

      // Taps that land while the page is still loading are held back.
      engine.next();
      vi.advanceTimersByTime(100);
      engine.next();
      expect(loads()).toHaveLength(2);
      // The queue and the interface still moved with every tap.
      expect(engine.currentTrack?.id).toBe("ddddddddddd");

      vi.advanceTimersByTime(SKIP_SETTLE_MS);
      expect(loads()).toHaveLength(3);
      expect(loads().at(-1)).toEqual({ action: "load", value: "ddddddddddd" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps songs a run of skips passed through out of the history", () => {
    vi.useFakeTimers();
    try {
      const long = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"].map(track);
      const { engine } = setup();
      engine.playTrack(long[0], long);
      engine.next();
      engine.next();
      engine.next();
      vi.advanceTimersByTime(SKIP_SETTLE_MS);

      // "ccccccccccc" was passed through in a burst and never played.
      expect(storage.getHistory().map((t) => t.id)).toEqual([
        "ddddddddddd",
        "bbbbbbbbbbb",
        "aaaaaaaaaaa",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-applies the chosen volume after each load, since loading resets the page", () => {
    const { engine, sent } = setup();
    engine.setVolume(0.15);
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "ready", videoId: "aaaaaaaaaaa", paused: true, volume: 1 }));

    expect(sent.at(-1)).toEqual({ action: "volume", value: 0.15 });
  });

  it("restores audible volume when unmuting from zero volume", () => {
    const { engine, sent } = setup();
    engine.setVolume(0);
    expect(engine.currentState.isMuted).toBe(true);

    engine.toggleMute();
    expect(engine.currentState.isMuted).toBe(false);
    expect(engine.currentState.volume).toBe(0.8);
    expect(sent.at(-1)).toEqual({ action: "volume", value: 0.8 });
  });

  it("changes the volume live during a drag but saves it once, when the drag settles", () => {
    const { engine, sent } = setup();
    const changes: number[] = [];
    const stop = storage.on("settingsChange", (settings) => changes.push(settings.volume));

    for (const level of [0.7, 0.6, 0.5, 0.4]) engine.setVolume(level, { persist: false });
    expect(sent.filter((c) => c.action === "volume").map((c) => c.value)).toEqual([0.7, 0.6, 0.5, 0.4]);
    expect(engine.currentState.volume).toBe(0.4);
    expect(changes).toEqual([]);

    engine.setVolume(0.4);
    expect(changes).toEqual([0.4]);
    expect(storage.getSettings().volume).toBe(0.4);
    stop();
  });

  it("ignores sign-in reports, which carry no playback state", () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "ready", videoId: "aaaaaaaaaaa", paused: false, currentTime: 42 }));
    engine.handleBridgeState(report({ reason: "account", paused: true, currentTime: 0, signedIn: true }));

    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.currentTime).toBe(42);
  });

  it("takes the real title from YouTube Music, but not from an ad's first report", () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    // As seen live: an ad's first "play" can arrive before it is flagged as an ad.
    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", title: "Paint ad", artist: "Brand" }));
    engine.handleBridgeState(report({ reason: "time", videoId: "aaaaaaaaaaa", title: "Paint ad", ad: true }));
    expect(engine.currentTrack?.title).toBe("Song aaaaaaaaaaa");

    engine.handleBridgeState(
      report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Despacito", artist: "Luis Fonsi", duration: 281.5 }),
    );
    expect(engine.currentTrack).toMatchObject({ title: "Despacito", artist: "Luis Fonsi", duration: 282 });
  });

  it("gives up with a clear message when the page never confirms a load", () => {
    vi.useFakeTimers();
    try {
      const { engine } = setup();
      engine.playTrack(list[1], list);
      vi.advanceTimersByTime(14_000);
      expect(engine.currentState.status).toBe("loading");

      vi.advanceTimersByTime(2_000);
      expect(engine.currentState.status).toBe("error");
      expect(engine.currentState.error).toMatch(/couldn't play/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not time out once the page confirms the track", () => {
    vi.useFakeTimers();
    try {
      const { engine } = setup();
      engine.playTrack(list[1], list);
      engine.handleBridgeState(report({ reason: "ready", videoId: "bbbbbbbbbbb", paused: true }));
      vi.advanceTimersByTime(20_000);
      expect(engine.currentState.status).not.toBe("error");
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the current track's lyrics for a view opened mid-song", async () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    // Now Playing can be opened long after the lyrics event went out.
    await vi.waitFor(() => expect(engine.currentLyrics?.trackId).toBe("aaaaaaaaaaa"));
  });

  it("drops a lyrics reply for a track the user has already skipped past", async () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    await vi.waitFor(() => expect(engine.currentLyrics?.trackId).toBe("aaaaaaaaaaa"));

    engine.playTrack(list[1], list);
    expect(engine.currentLyrics).toBeNull();
    await vi.waitFor(() => expect(engine.currentLyrics?.trackId).toBe("bbbbbbbbbbb"));
  });

  describe("when a bridge command fails", () => {
    function failingSetup(failing: YtmCommand["action"][]) {
      const bridge = {
        available: true,
        control: vi.fn(async (command: YtmCommand) => {
          if (failing.includes(command.action)) throw "bridge unavailable";
        }),
        onState: vi.fn(async () => () => {}),
      };
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      return new PlaybackEngine(bridge);
    }

    it("keeps playing when a volume, seek or pause command is dropped", async () => {
      const engine = failingSetup(["volume", "seek", "pause"]);
      engine.playTrack(list[0], list);
      engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", currentTime: 3 }));

      engine.setVolume(0.4);
      engine.seekTo(50);
      engine.pause();
      await Promise.resolve();
      await Promise.resolve();

      expect(engine.currentState.status).not.toBe("error");
      expect(engine.currentState.error).toBeFalsy();
      expect(console.warn).toHaveBeenCalled();
    });

    it("reports an error when the pending track fails to load", async () => {
      const engine = failingSetup(["load"]);
      engine.playTrack(list[0], list);

      await vi.waitFor(() => expect(engine.currentState.status).toBe("error"));
      expect(engine.currentState.error).toBe("bridge unavailable");
    });

    it("ignores a late load failure for a track the user already moved past", async () => {
      let rejectFirst: (reason: unknown) => void = () => {};
      const bridge = {
        available: true,
        control: vi.fn((command: YtmCommand) =>
          command.action === "load" && command.value === "aaaaaaaaaaa"
            ? new Promise<void>((_, reject) => (rejectFirst = reject))
            : Promise.resolve(),
        ),
        onState: vi.fn(async () => () => {}),
      };
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const engine = new PlaybackEngine(bridge);

      engine.playTrack(list[0], list);
      engine.playTrack(list[2], list);
      rejectFirst("bridge unavailable");
      await Promise.resolve();
      await Promise.resolve();

      expect(engine.currentState.status).toBe("loading");
      expect(engine.currentTrack?.id).toBe("ccccccccccc");
    });
  });

  it("stops filling in progress while the window is hidden and catches up when shown", () => {
    vi.useFakeTimers();
    const setHidden = (hidden: boolean) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
      const { engine } = setup();
      engine.playTrack(list[0], list);
      engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", currentTime: 10 }));
      const ticks = vi.fn();
      engine.on("timeUpdate", ticks);

      vi.advanceTimersByTime(1000);
      expect(ticks).toHaveBeenCalledTimes(4);

      setHidden(true);
      ticks.mockClear();
      vi.advanceTimersByTime(5000);
      expect(ticks).not.toHaveBeenCalled();

      setHidden(false);
      expect(ticks).toHaveBeenCalledTimes(1);
      expect(engine.currentState.currentTime).toBeGreaterThan(15);
      vi.advanceTimersByTime(1000);
      expect(ticks).toHaveBeenCalledTimes(5);
    } finally {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      vi.useRealTimers();
    }
  });

  it("explains that playback needs the desktop app", () => {
    const { engine } = setup(false);
    engine.playTrack(list[0], list);

    expect(engine.currentState.status).toBe("error");
    expect(engine.currentState.error).toMatch(/desktop app/);
  });

  it("syncs audio quality settings with the bridge and stores reported audio telemetry", () => {
    const { engine, sent } = setup();

    engine.handleBridgeState(
      report({
        reason: "ready",
        paused: true,
        audioInfo: { codec: "Opus", bitrateKbps: 160, sampleRate: 48000, dspActive: true },
      }),
    );

    expect(sent[0]).toEqual({
      action: "audioConfig",
      value: { quality: "high", profile: "off", normalizeVolume: true },
    });
    expect(engine.currentState.audioInfo).toMatchObject({ codec: "Opus", bitrateKbps: 160, dspActive: true });

    storage.saveSettings({ audioQuality: "lossless", audioEnhancement: "clarity", normalizeVolume: false });
    expect(sent.at(-1)).toEqual({
      action: "audioConfig",
      value: { quality: "lossless", profile: "clarity", normalizeVolume: false },
    });

    const beforeCount = sent.length;
    storage.saveSettings({ theme: "light" });
    expect(sent).toHaveLength(beforeCount);
  });

  it("respects autoPlayNext=false at queue end on next(), track end, and unexpected page advance", () => {
    storage.saveSettings({ autoPlayNext: false });
    const { engine, sent } = setup();
    engine.playTrack(list[2], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "ccccccccccc" }));

    const beforeNext = sent.length;
    engine.next();
    expect(sent.slice(beforeNext)).toEqual([]);

    engine.handleBridgeState(report({ reason: "ended", videoId: "ccccccccccc", paused: true, currentTime: 200 }));
    expect(sent.some((c) => c.action === "next")).toBe(false);
    expect(engine.currentState.status).toBe("paused");
    expect(engine.currentTrack?.id).toBe("ccccccccccc");

    // If the page tries to play a recommendation on its own while autoPlayNext is off, pause it
    engine.handleBridgeState(
      report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Unwanted radio", artist: "Someone" }),
    );
    expect(engine.currentTrack?.id).toBe("ccccccccccc");
    expect(sent.at(-1)).toEqual({ action: "pause" });
  });

  it("reloads currentTrack instead of seeking to 0 when repeat is set to one", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa" }));
    engine.cycleRepeat(); // off -> all
    engine.cycleRepeat(); // all -> one
    expect(engine.currentState.repeat).toBe("one");

    const beforeEnded = sent.length;
    engine.handleBridgeState(report({ reason: "ended", videoId: "aaaaaaaaaaa", paused: true }));
    expect(sent.slice(beforeEnded)).toEqual([{ action: "load", value: "aaaaaaaaaaa" }]);
    expect(engine.currentTrack?.id).toBe("aaaaaaaaaaa");

    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa" }));

    // Embedded player already moved on to another video: reload currentTrack.id and ignore stale track report
    const beforeOther = sent.length;
    engine.handleBridgeState(
      report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Next video", artist: "Other" }),
    );
    expect(sent.slice(beforeOther)).toEqual([{ action: "load", value: "aaaaaaaaaaa" }]);
    expect(engine.currentTrack?.id).toBe("aaaaaaaaaaa");

    // A delayed "track" report for the skipped-past video while reloading must not hijack currentTrack
    engine.handleBridgeState(
      report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Next video", artist: "Other" }),
    );
    expect(engine.currentTrack?.id).toBe("aaaaaaaaaaa");

    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa" }));
    expect(engine.currentState.status).toBe("playing");
  });

  it("does not time out during pre-roll ads longer than 15 seconds and times out if target stalls afterwards", () => {
    vi.useFakeTimers();
    try {
      const { engine } = setup();
      engine.playTrack(list[1], list);
      expect(engine.currentState.status).toBe("loading");

      // Ad plays with its own videoId and title for 25 seconds
      engine.handleBridgeState(
        report({ reason: "play", videoId: "adVideo1234", title: "Long Pre-roll Ad", ad: true, paused: false, duration: 25 }),
      );
      expect(engine.currentState.isAd).toBe(true);
      expect(engine.currentState.status).toBe("playing");
      expect(engine.currentTrack?.id).toBe("bbbbbbbbbbb");

      vi.advanceTimersByTime(25_000);
      expect(engine.currentState.status).toBe("playing");
      expect(engine.currentState.error).toBeUndefined();

      // Real track confirms after the ad finishes
      engine.handleBridgeState(
        report({ reason: "track", videoId: "bbbbbbbbbbb", title: "Song bbbbbbbbbbb", ad: false, currentTime: 0.2 }),
      );
      expect(engine.currentState.isAd).toBe(false);
      expect(engine.currentState.status).toBe("playing");

      // If ad ends without target confirming, load timeout resumes for the target track
      engine.playTrack(list[2], list);
      engine.handleBridgeState(
        report({ reason: "play", videoId: "adVideo9999", title: "Another Ad", ad: true, paused: false }),
      );
      vi.advanceTimersByTime(20_000);
      expect(engine.currentState.status).toBe("playing");

      engine.handleBridgeState(
        report({ reason: "time", videoId: "adVideo9999", title: "Another Ad", ad: false, currentTime: 0 }),
      );
      expect(engine.currentState.status).toBe("loading");
      vi.advanceTimersByTime(16_000);
      expect(engine.currentState.status).toBe("error");
      expect(engine.currentState.error).toMatch(/couldn't play/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists queue and current track and restores them on startup without auto-playing", () => {
    const first = setup();
    first.engine.playTrack(list[1], list);
    first.engine.handleBridgeState(report({ reason: "play", videoId: "bbbbbbbbbbb" }));
    first.engine.playNext(list[0]);
    // Closing the app flushes the batched save.
    window.dispatchEvent(new Event("pagehide"));

    const second = setup();
    expect(second.sent).toEqual([]);
    expect(second.engine.currentTrack?.id).toBe("bbbbbbbbbbb");
    expect(second.engine.currentState.status).toBe("paused");
    expect(second.engine.upcoming.map((t) => t.id)).toEqual(["aaaaaaaaaaa", "ccccccccccc"]);
    expect(storage.getHistory()).toHaveLength(1); // restoring did not record a duplicate play

    // Pressing Play loads the restored track cleanly into the webview
    second.engine.togglePlay();
    expect(second.sent).toEqual([{ action: "load", value: "bbbbbbbbbbb" }]);
    expect(second.engine.currentState.status).toBe("loading");
  });

  it("writes the queue once after a run of skips settles, with the latest track", () => {
    vi.useFakeTimers();
    try {
      const { engine } = setup();
      engine.playTrack(list[0], list);
      vi.advanceTimersByTime(1000);
      const writes = vi.spyOn(Storage.prototype, "setItem");
      const queueWrites = () => writes.mock.calls.filter(([key]) => key === "sonora:queue").length;

      engine.next();
      engine.next();
      engine.previous();
      expect(queueWrites()).toBe(0);

      vi.advanceTimersByTime(1000);
      expect(queueWrites()).toBe(1);
      expect(storage.getLastTrack()?.id).toBe("bbbbbbbbbbb");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the track duration when a time report carries a crossfaded stream's length", () => {
    const { engine } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Song aaaaaaaaaaa" }));
    // YTM's own title differs from the catalog's, and the video element briefly
    // reports the 39:18 stream it is crossfading into.
    engine.handleBridgeState(
      report({ reason: "time", videoId: "aaaaaaaaaaa", title: "Song AAA (Remastered)", currentTime: 195, duration: 2358 }),
    );
    expect(engine.currentTrack?.title).toBe("Song AAA (Remastered)");
    expect(engine.currentTrack?.duration).toBe(200);
    expect(engine.currentState.duration).toBe(200);
  });

  it("adopts a track without a time-report duration and backfills it from its track report", () => {
    const { engine } = setup();
    engine.playTrack(list[0], [list[0]]);
    engine.handleBridgeState(report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Song aaaaaaaaaaa" }));
    storage.saveSettings({ ...storage.getSettings(), autoPlayNext: true });

    engine.handleBridgeState(
      report({ reason: "time", videoId: "zzzzzzzzzzz", title: "Autoplayed", currentTime: 1, duration: 2358 }),
    );
    expect(engine.currentTrack?.id).toBe("zzzzzzzzzzz");
    expect(engine.currentTrack?.duration).toBe(0);

    engine.handleBridgeState(
      report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Autoplayed", currentTime: 1, duration: 170.4 }),
    );
    expect(engine.currentTrack?.duration).toBe(170);
  });

  // The page keeps any song Sonora did not choose silent (ytm_bridge.js, "Only
  // Sonora decides"); adopting one is how Sonora lets it be heard.
  it("tells the page it may play a song it adopts", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], [list[0]]);
    engine.handleBridgeState(report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Song aaaaaaaaaaa" }));
    storage.saveSettings({ ...storage.getSettings(), autoPlayNext: true });

    engine.handleBridgeState(report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Autoplayed", duration: 170 }));
    expect(sent).toContainEqual({ action: "adopt", value: "zzzzzzzzzzz" });
  });

  it("loads its own next song instead of adopting the page's pick when one is queued", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Song aaaaaaaaaaa" }));

    engine.handleBridgeState(report({ reason: "track", videoId: "zzzzzzzzzzz", title: "Autoplayed", duration: 170 }));
    expect(sent).toContainEqual({ action: "load", value: "bbbbbbbbbbb" });
    expect(sent).not.toContainEqual({ action: "adopt", value: "zzzzzzzzzzz" });
  });

  it("ignores stale track reports from the song being replaced while a new song is loading", () => {
    const { engine, sent } = setup();
    engine.playTrack(list[0], list);
    engine.handleBridgeState(report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Song aaaaaaaaaaa", currentTime: 125 }));
    expect(engine.isTrackLoaded("aaaaaaaaaaa")).toBe(true);

    engine.playTrack(list[1], [list[1]]);
    expect(engine.currentState.status).toBe("loading");

    // Delayed metadata/track report for the outgoing track must not pull playback back to it.
    engine.handleBridgeState(report({ reason: "track", videoId: "aaaaaaaaaaa", title: "Song aaaaaaaaaaa", currentTime: 125 }));
    expect(engine.currentTrack?.id).toBe("bbbbbbbbbbb");
    expect(engine.currentState.status).toBe("loading");
    expect(sent).not.toContainEqual({ action: "adopt", value: "aaaaaaaaaaa" });

    engine.handleBridgeState(report({ reason: "play", videoId: "bbbbbbbbbbb", title: "Song bbbbbbbbbbb", currentTime: 0.2 }));
    expect(engine.currentTrack?.id).toBe("bbbbbbbbbbb");
    expect(engine.currentState.status).toBe("playing");
    expect(engine.currentState.currentTime).toBe(0.2);
  });

  it("reports loaded state only while the matching track is active mid-playback", () => {
    const { engine } = setup();
    expect(engine.isTrackLoaded(list[0].id)).toBe(false);

    engine.playTrack(list[0], [list[0]]);
    expect(engine.isTrackLoaded(list[0].id)).toBe(true);

    engine.handleBridgeState(report({ reason: "play", videoId: "aaaaaaaaaaa", paused: false, currentTime: 45, duration: 200 }));
    expect(engine.isTrackLoaded(list[0].id)).toBe(true);

    engine.handleBridgeState(report({ reason: "pause", videoId: "aaaaaaaaaaa", paused: true, currentTime: 45, duration: 200 }));
    expect(engine.isTrackLoaded(list[0].id)).toBe(true);

    storage.saveSettings({ ...storage.getSettings(), autoPlayNext: false });
    engine.handleBridgeState(report({ reason: "ended", videoId: "aaaaaaaaaaa", paused: true, currentTime: 200, duration: 200 }));
    expect(engine.isTrackLoaded(list[0].id)).toBe(false);
  });
});
