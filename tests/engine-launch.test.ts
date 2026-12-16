import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/types/music";
import type { YtmCommand, YtmState } from "../src/lib/playback/ytm-bridge";
import { storage } from "../src/lib/storage";

const getLyrics = vi.fn(async (track: Track) => ({
  trackId: track.id,
  isSynced: true,
  lines: [{ timeMs: 0, text: `words of ${track.id}` }],
}));
const extractPalette = vi.fn(async () => ({ vibrant: "#123456" }));
vi.mock("../src/lib/lyrics/providers", () => ({ lyricsService: { getLyrics: (track: Track) => getLyrics(track) } }));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => extractPalette() }));

const { PlaybackEngine } = await import("../src/lib/playback/engine");

const track = (id: string): Track => ({ id, title: `Song ${id}`, artist: "Artist", duration: 200, artworkUrl: "art" });
const list = ["aaaaaaaaaaa", "bbbbbbbbbbb"].map(track);
const report = (overrides: Partial<YtmState>): YtmState => ({
  reason: "play",
  videoId: "aaaaaaaaaaa",
  title: "Song aaaaaaaaaaa",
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
});

/** Sonora as it opens: the last song is there, but nothing has been played yet. */
function launch() {
  storage.saveQueue({ tracks: list, order: [0, 1], position: 0 });
  storage.saveLastTrack(list[0]);
  const sent: YtmCommand[] = [];
  const engine = new PlaybackEngine({
    available: true,
    control: async (command) => void sent.push(command),
    onState: async () => () => {},
  });
  return { engine, sent };
}

describe("the song Sonora opens with", () => {
  beforeEach(() => {
    localStorage.clear();
    getLyrics.mockClear();
    extractPalette.mockClear();
  });

  it("gets its lyrics and colors before it is played, without counting as played", async () => {
    const { engine, sent } = launch();
    engine.lookUpRestoredTrack();
    await vi.waitFor(() => expect(engine.currentLyrics?.lines[0].text).toBe("words of aaaaaaaaaaa"));
    await vi.waitFor(() => expect(engine.currentPalette).toMatchObject({ vibrant: "#123456" }));
    expect(sent).toEqual([]);
    expect(storage.getHistory()).toEqual([]);

    // Playing it then uses what is already there.
    engine.togglePlay();
    await Promise.resolve();
    expect(getLyrics).toHaveBeenCalledTimes(1);
    expect(storage.getHistory()).toHaveLength(1);
  });

  it("looks nothing up once something else plays", () => {
    const { engine } = launch();
    void engine.playTrack(list[1]);
    getLyrics.mockClear();
    engine.lookUpRestoredTrack();
    expect(getLyrics).not.toHaveBeenCalled();
  });

  it("starts where its progress bar was moved to", () => {
    const { engine, sent } = launch();
    engine.seekTo(90);
    expect(engine.currentState.currentTime).toBe(90);
    // The page has no song loaded yet, so there is nothing to seek in.
    expect(sent).toEqual([]);

    engine.togglePlay();
    expect(sent).toEqual([{ action: "loadAt", value: { id: "aaaaaaaaaaa", at: 90 } }]);
    expect(engine.currentState.currentTime).toBe(90);

    // As seen on the page: it reports zero, without a length, before it gets there.
    engine.handleBridgeState(report({ reason: "play", currentTime: 0, duration: 0 }));
    expect(engine.currentState.currentTime).toBe(90);
    engine.handleBridgeState(report({ reason: "track", currentTime: 90, duration: 200 }));
    engine.handleBridgeState(report({ reason: "time", currentTime: 91.2, duration: 200 }));
    expect(engine.currentState.currentTime).toBe(91.2);
    expect(engine.currentState.status).toBe("playing");
  });

  it("seeks normally once it has been played, and starts the next song from the beginning", () => {
    const { engine, sent } = launch();
    engine.seekTo(90);
    engine.togglePlay();
    engine.handleBridgeState(report({ reason: "track", currentTime: 90 }));
    engine.seekTo(30);
    expect(sent.at(-1)).toEqual({ action: "seek", value: 30 });

    engine.next();
    expect(sent.at(-1)).toEqual({ action: "load", value: "bbbbbbbbbbb" });
    expect(engine.currentState.currentTime).toBe(0);
  });

  it("gives up with an error when loading it at a spot is refused", async () => {
    storage.saveQueue({ tracks: [list[0]], order: [0], position: 0 });
    storage.saveLastTrack(list[0]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const engine = new PlaybackEngine({
      available: true,
      control: async (command) => {
        if (command.action === "loadAt") throw "bridge unavailable";
      },
      onState: async () => () => {},
    });
    engine.seekTo(50);
    engine.togglePlay();
    await vi.waitFor(() => expect(engine.currentState.status).toBe("error"));
  });
});

describe("lyrics while a song changes", () => {
  beforeEach(() => {
    localStorage.clear();
    getLyrics.mockClear();
  });

  it("drops the last song's lyrics at once and says the new ones are loading", async () => {
    const { engine } = launch();
    void engine.playTrack(list[0], list);
    await vi.waitFor(() => expect(engine.currentLyrics?.trackId).toBe("aaaaaaaaaaa"));
    expect(engine.lyricsLoading).toBe(false);

    const heard: Array<{ lyrics: string | null; loading: boolean }> = [];
    engine.on("lyricsChange", (lyrics) => heard.push({ lyrics: lyrics?.trackId ?? null, loading: engine.lyricsLoading }));
    engine.next();
    expect(heard).toEqual([{ lyrics: null, loading: true }]);
    await vi.waitFor(() => expect(heard.at(-1)).toEqual({ lyrics: "bbbbbbbbbbb", loading: false }));
  });

  it("stops saying so when there turn out to be none", async () => {
    getLyrics.mockResolvedValueOnce(null as never);
    const { engine } = launch();
    void engine.playTrack(list[1], list);
    expect(engine.lyricsLoading).toBe(true);
    await vi.waitFor(() => expect(engine.lyricsLoading).toBe(false));
    expect(engine.currentLyrics).toBeNull();
  });

  it("keeps the lyrics up when a song repeats or its title is corrected", async () => {
    const { engine } = launch();
    void engine.playTrack(list[0], list);
    await vi.waitFor(() => expect(engine.currentLyrics?.trackId).toBe("aaaaaaaaaaa"));
    const heard = vi.fn();
    engine.on("lyricsChange", heard);

    engine.handleBridgeState(report({ reason: "track", title: "Song A (Remastered)" }));
    expect(engine.currentTrack?.title).toBe("Song A (Remastered)");
    engine.cycleRepeat();
    engine.cycleRepeat();
    engine.handleBridgeState(report({ reason: "ended", paused: true, currentTime: 200 }));
    expect(heard).not.toHaveBeenCalled();
    expect(engine.currentLyrics?.trackId).toBe("aaaaaaaaaaa");
  });
});

describe("lyrics of a song that came without a length", () => {
  const unknown: Track = { ...list[0], duration: 0 };
  const lookedUp = () => getLyrics.mock.calls.map(([track]) => ({ title: track.title, duration: track.duration }));

  beforeEach(() => {
    localStorage.clear();
    getLyrics.mockClear();
    extractPalette.mockClear();
  });

  it("are looked up once the page knows how long it is", async () => {
    const { engine } = launch();
    void engine.playTrack(unknown, [unknown, list[1]]);
    expect(extractPalette).toHaveBeenCalledTimes(1);
    engine.handleBridgeState(report({ reason: "play", duration: 0 }));
    engine.handleBridgeState(report({ reason: "time", currentTime: 1, duration: 0 }));
    expect(lookedUp()).toEqual([]);
    expect(engine.lyricsLoading).toBe(true);

    engine.handleBridgeState(report({ reason: "track", currentTime: 1, duration: 187.4 }));
    engine.handleBridgeState(report({ reason: "time", currentTime: 2, duration: 187.4 }));
    expect(lookedUp()).toEqual([{ title: "Song aaaaaaaaaaa", duration: 187 }]);
    await vi.waitFor(() => expect(engine.currentLyrics?.trackId).toBe("aaaaaaaaaaa"));
  });

  it("are looked up once, also when the page corrects the title along with it", () => {
    const { engine } = launch();
    void engine.playTrack(unknown, [unknown]);
    engine.handleBridgeState(report({ reason: "track", title: "Song A", duration: 187.4 }));
    engine.handleBridgeState(report({ reason: "time", title: "Song A", currentTime: 9, duration: 187.4 }));
    expect(lookedUp()).toEqual([{ title: "Song A", duration: 187 }]);
  });

  it("do not wait for an advertisement's length, or forever", () => {
    const { engine } = launch();
    void engine.playTrack(unknown, [unknown]);
    engine.handleBridgeState(report({ reason: "time", ad: true, currentTime: 12, duration: 15 }));
    engine.handleBridgeState(report({ reason: "time", currentTime: 2, duration: 187.4 }));
    expect(lookedUp()).toEqual([]);
    // Once it is well under way, the length shown is its own.
    engine.handleBridgeState(report({ reason: "time", currentTime: 6, duration: 187.4 }));
    engine.handleBridgeState(report({ reason: "time", currentTime: 7, duration: 187.4 }));
    expect(lookedUp()).toEqual([{ title: "Song aaaaaaaaaaa", duration: 187 }]);
  });

  it("are looked up without it when the song cannot play", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine } = launch();
    void engine.playTrack(unknown, [unknown]);
    engine.handleBridgeState(report({ reason: "unplayable", paused: true, duration: 0 }));
    expect(lookedUp()).toEqual([{ title: "Song aaaaaaaaaaa", duration: 0 }]);
    await vi.waitFor(() => expect(engine.lyricsLoading).toBe(false));
  });

  it("are looked up again with the length once the song does play", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Without the length, only words without times can be trusted.
    getLyrics.mockResolvedValueOnce({ trackId: unknown.id, isSynced: false, lines: [{ timeMs: 0, text: "words" }] });
    const { engine } = launch();
    void engine.playTrack(unknown, [unknown]);
    engine.handleBridgeState(report({ reason: "unplayable", paused: true, duration: 0 }));
    await vi.waitFor(() => expect(engine.lyricsLoading).toBe(false));
    getLyrics.mockClear();

    engine.retry();
    engine.handleBridgeState(report({ reason: "track", currentTime: 1, duration: 187.4 }));
    expect(lookedUp()).toEqual([{ title: "Song aaaaaaaaaaa", duration: 187 }]);
  });

  it("are looked up at launch all the same", () => {
    storage.saveQueue({ tracks: [unknown], order: [0], position: 0 });
    storage.saveLastTrack(unknown);
    const engine = new PlaybackEngine({ available: true, control: async () => {}, onState: async () => () => {} });
    engine.lookUpRestoredTrack();
    expect(lookedUp()).toEqual([{ title: "Song aaaaaaaaaaa", duration: 0 }]);
  });
});
