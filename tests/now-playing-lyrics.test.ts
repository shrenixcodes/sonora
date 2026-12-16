import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricsData, Track } from "../src/types/music";

const lookups: Array<{ id: string; answer: (lyrics: LyricsData | null) => void }> = [];
vi.mock("../src/lib/playback/ytm-bridge", () => ({
  ytmBridge: { available: true, control: async () => {}, onState: async () => () => {} },
}));
vi.mock("../src/lib/lyrics/providers", () => ({
  lyricsService: { getLyrics: (track: Track) => new Promise((answer) => lookups.push({ id: track.id, answer })) },
}));
vi.mock("../src/lib/visuals/color-extractor", () => ({ extractPalette: () => new Promise(() => {}) }));
window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;

const { playerEngine } = await import("../src/lib/playback/engine");
const { renderNowPlaying } = await import("../src/views/now-playing");

const song = (n: number): Track => ({ id: `song-${n}`, title: `Song ${n}`, artist: "Artist", duration: 200, artworkUrl: "" });
const words = (n: number): LyricsData => ({
  trackId: `song-${n}`,
  isSynced: true,
  lines: [{ timeMs: 0, text: `words of song ${n}` }, { timeMs: 60_000, text: "more" }],
});
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("lyrics on Now Playing when the song changes", () => {
  let lyrics: HTMLElement;

  beforeEach(async () => {
    localStorage.clear();
    lookups.length = 0;
    document.body.innerHTML = "<div id='page'></div>";
    void playerEngine.playTrack(song(1), [song(1), song(2)]);
    lookups.at(-1)!.answer(words(1));
    await settle();
    renderNowPlaying(document.getElementById("page")!);
    lyrics = document.querySelector<HTMLElement>(".now-playing__lyrics")!;
    expect(lyrics.textContent).toContain("words of song 1");
  });

  it("takes the last song's words down at once and shows that the new ones are loading", async () => {
    void playerEngine.playTrack(song(2));
    expect(document.querySelector(".now-playing__title")?.textContent).toBe("Song 2");
    expect(lyrics.textContent).toBe("Loading lyrics…");

    lookups.at(-1)!.answer(words(2));
    await settle();
    expect(lyrics.textContent).toContain("words of song 2");
    expect(lyrics.textContent).not.toContain("Loading");
  });

  it("says there are none only once the lookup has ended", async () => {
    void playerEngine.playTrack(song(2));
    expect(lyrics.textContent).not.toContain("No lyrics available");
    lookups.at(-1)!.answer(null);
    await settle();
    expect(lyrics.textContent).toBe("No lyrics available for this track");
  });

  it("says they are loading when the page is opened before they arrive", () => {
    void playerEngine.playTrack(song(2));
    document.body.innerHTML = "<div id='page'></div>";
    renderNowPlaying(document.getElementById("page")!);
    expect(document.querySelector(".now-playing__lyrics")?.textContent).toBe("Loading lyrics…");
  });
});
