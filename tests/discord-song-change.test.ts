import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/types/music";
import type { YtmState } from "../src/lib/playback/ytm-bridge";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (_command: string, _args?: unknown) => undefined) }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../src/lib/lyrics/providers", () => ({ lyricsService: { getLyrics: async () => null } }));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));

const { playerEngine } = await import("../src/lib/playback/engine");
const { DiscordRpcService } = await import("../src/lib/discord-rpc");

const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const song = (id: string): Track => ({ id, title: `Song ${id[0]}`, artist: "Artist", duration: 200, artworkUrl: "" });
const report = (overrides: Partial<YtmState>): YtmState => ({
  reason: "play",
  videoId: A,
  title: `Song ${(overrides.videoId ?? A)[0]}`,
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
interface Sent {
  title: string;
  isPlaying: boolean;
  elapsedSeconds: number;
}
const sent = (): Sent[] =>
  invoke.mock.calls.filter(([command]) => command === "discord_set_activity").map(([, args]) => (args as { payload: Sent }).payload);

describe("what Discord is told when the song changes", () => {
  let service: InstanceType<typeof DiscordRpcService>;

  beforeEach(() => {
    localStorage.clear();
    service = new DiscordRpcService();
    service.init();
    void playerEngine.playTrack(song(A), [song(A), song(B)]);
    playerEngine.handleBridgeState(report({ currentTime: 120 }));
    invoke.mockClear();
    return () => service.destroy();
  });

  // Discord quietly ignores an update that follows another too closely, so a
  // "paused" sent while the next song loads could stick, without the bar.
  it("never hears that the music paused while the next song loads", () => {
    playerEngine.handleBridgeState(report({ reason: "ended", paused: true, currentTime: 200 }));
    playerEngine.handleBridgeState(report({ videoId: B, currentTime: 0.5 }));
    expect(sent().every((activity) => activity.isPlaying)).toBe(true);
    expect(sent().every((activity) => activity.title === "Song b")).toBe(true);
  });

  it("hears the new song start from the beginning, not from where the last one was", () => {
    playerEngine.next();
    expect(sent().map((activity) => activity.elapsedSeconds)).toEqual([0]);
    playerEngine.handleBridgeState(report({ videoId: B, currentTime: 0.4 }));
    expect(sent()).toHaveLength(1);
  });

  it("is put right when the next song took a while to load", () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    playerEngine.next();
    clock.mockReturnValue(start + 9_000);
    playerEngine.handleBridgeState(report({ videoId: B, currentTime: 0.2 }));
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toMatchObject({ title: "Song b", isPlaying: true, elapsedSeconds: 0 });
    clock.mockRestore();
  });

  it("hears a repeated song start over at once", () => {
    playerEngine.handleBridgeState(report({ currentTime: 199 }));
    while (playerEngine.currentState.repeat !== "one") playerEngine.cycleRepeat();
    invoke.mockClear();
    playerEngine.handleBridgeState(report({ reason: "ended", paused: true, currentTime: 200 }));
    expect(sent().at(-1)).toMatchObject({ title: "Song a", isPlaying: true, elapsedSeconds: 0 });
    playerEngine.cycleRepeat();
  });

  it("still hears a real pause, and a song that cannot play", () => {
    playerEngine.handleBridgeState(report({ reason: "pause", paused: true, currentTime: 121 }));
    expect(sent().at(-1)).toMatchObject({ isPlaying: false });

    playerEngine.handleBridgeState(report({ currentTime: 121 }));
    expect(sent().at(-1)).toMatchObject({ isPlaying: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    playerEngine.handleBridgeState(report({ reason: "unplayable", paused: true }));
    expect(sent().at(-1)).toMatchObject({ isPlaying: false });
  });

  it("hears that nothing plays while there is no connection", () => {
    playerEngine.handleBridgeState(report({ reason: "offline", currentTime: 121 }));
    expect(sent().at(-1)).toMatchObject({ isPlaying: false });
  });

  it("does not jump back when a playing song's title is corrected", () => {
    playerEngine.handleBridgeState(report({ reason: "track", title: "Song A (Remastered)", currentTime: 121 }));
    expect(sent().at(-1)).toMatchObject({ title: "Song A (Remastered)", isPlaying: true });
    expect(sent().at(-1)!.elapsedSeconds).toBeGreaterThanOrEqual(120);
  });
});
