import { afterEach, describe, it, expect, vi } from "vitest";
import { parseLrc, LyricsController, withIntroBreak } from "../src/lib/lyrics/synced-lyrics";
import { lyricsService } from "../src/lib/lyrics/providers";
import type { Track } from "../src/types/music";

describe("parseLrc", () => {
  it("parses standard minute:second.hundredths timestamps", () => {
    const lrc = `
      [00:12.50]First line of lyrics
      [00:15.00]Second line of lyrics
      [01:02.12]One minute line
    `;

    const parsed = parseLrc(lrc, "test-track-1");
    expect(parsed.isSynced).toBe(true);
    expect(parsed.lines).toHaveLength(3);

    expect(parsed.lines[0]).toEqual({
      timeMs: 12500,
      text: "First line of lyrics",
    });

    expect(parsed.lines[1]).toEqual({
      timeMs: 15000,
      text: "Second line of lyrics",
    });

    expect(parsed.lines[2]).toEqual({
      timeMs: 62120,
      text: "One minute line",
    });
  });

  it("keeps lines whose timestamps have one fractional digit or none", () => {
    const parsed = parseLrc("[01:02.5]Tenths\n[00:03]Whole seconds\n[00:04.125]Milliseconds");
    expect(parsed.lines).toEqual([
      { timeMs: 3000, text: "Whole seconds" },
      { timeMs: 4125, text: "Milliseconds" },
      { timeMs: 62500, text: "Tenths" },
    ]);
  });

  it("parses multiple timestamps per line and sorts chronologically", () => {
    const lrc = `
      [00:20.00][00:10.00]Repeated chorus line
    `;

    const parsed = parseLrc(lrc);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0].timeMs).toBe(10000);
    expect(parsed.lines[1].timeMs).toBe(20000);
  });

  it("handles empty or invalid LRC strings gracefully", () => {
    const parsed = parseLrc("");
    expect(parsed.isSynced).toBe(false);
    expect(parsed.lines).toHaveLength(0);
  });
});

describe("LyricsController auto-scroll lock", () => {
  it("shows scroll lock indicator on user wheel and resumes after clicking indicator", () => {
    vi.useFakeTimers();
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);

    const lrc = "[00:01.00]Line 1\n[00:05.00]Line 2\n[00:10.00]Line 3";
    controller.setLyrics(parseLrc(lrc));

    controller.updateTime(1);
    expect(container.querySelector(".lyrics__line--active")?.textContent).toBe("Line 1");

    // Simulate user scroll
    container.dispatchEvent(new Event("wheel"));
    const indicator = container.querySelector(".lyrics__scroll-lock") as HTMLButtonElement | null;
    expect(indicator).not.toBeNull();
    expect(indicator?.textContent).toContain("Sync to lyrics");

    // Clicking indicator resumes auto-scroll
    indicator?.click();
    expect(container.querySelector(".lyrics__scroll-lock")).toBeNull();

    controller.destroy();
    vi.useRealTimers();
  });

  it("automatically resumes auto-scroll after 5 seconds of inactivity", () => {
    vi.useFakeTimers();
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);

    const lrc = "[00:01.00]Line 1\n[00:05.00]Line 2";
    controller.setLyrics(parseLrc(lrc));

    container.dispatchEvent(new Event("wheel"));
    expect(container.querySelector(".lyrics__scroll-lock")).not.toBeNull();

    // Advance 4999ms -> still locked
    vi.advanceTimersByTime(4999);
    expect(container.querySelector(".lyrics__scroll-lock")).not.toBeNull();

    // Advance 1ms -> 5000ms reached -> unlocked
    vi.advanceTimersByTime(1);
    expect(container.querySelector(".lyrics__scroll-lock")).toBeNull();

    controller.destroy();
    vi.useRealTimers();
  });
});

describe("LyricsController line fading", () => {
  it("marks each line with its distance from the one playing", () => {
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);
    controller.setLyrics(parseLrc("[00:01.00]A\n[00:02.00]B\n[00:03.00]C\n[00:04.00]D"));
    const distances = () =>
      Array.from(container.querySelectorAll<HTMLElement>(".lyrics__line"), (line) =>
        line.style.getPropertyValue("--line-distance"),
      );

    controller.updateTime(1);
    expect(distances()).toEqual(["0", "1", "2", "3"]);
    controller.updateTime(3);
    expect(distances()).toEqual(["2", "1", "0", "1"]);
    controller.destroy();
  });

  it("stops fading lines while the user scrolls, until they sync again", () => {
    vi.useFakeTimers();
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);
    controller.setLyrics(parseLrc("[00:01.00]A\n[00:02.00]B"));

    container.dispatchEvent(new Event("wheel"));
    expect(container.classList.contains("lyrics--browsing")).toBe(true);
    container.querySelector<HTMLButtonElement>(".lyrics__scroll-lock")?.click();
    expect(container.classList.contains("lyrics--browsing")).toBe(false);
    controller.destroy();
    vi.useRealTimers();
  });
});

describe("LyricsService lookups", () => {
  const song = (id: string): Track => ({ id, title: `Title ${id}`, artist: "Artist", duration: 180, artworkUrl: "" });
  const reply = (status: number, body: unknown = null) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks again after a failed or slow lookup instead of remembering no lyrics", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await lyricsService.getLyrics(song("retry-1"))).toBeNull();

    fetchMock.mockResolvedValueOnce(reply(200, { syncedLyrics: "[00:01.00]Back again" }));
    const lyrics = await lyricsService.getLyrics(song("retry-1"));
    expect(lyrics?.lines[0].text).toBe("Back again");
  });

  it("asks again after a server error", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(reply(200, []));
    vi.stubGlobal("fetch", fetchMock);
    expect(await lyricsService.getLyrics(song("retry-2"))).toBeNull();

    fetchMock.mockResolvedValueOnce(reply(200, { plainLyrics: "Now found" }));
    expect((await lyricsService.getLyrics(song("retry-2")))?.plainLyrics).toBe("Now found");
  });

  it("remembers a song LRCLIB has no lyrics for", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(404)).mockResolvedValueOnce(reply(200, []));
    vi.stubGlobal("fetch", fetchMock);
    expect(await lyricsService.getLyrics(song("none-1"))).toBeNull();
    expect(await lyricsService.getLyrics(song("none-1"))).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("LyricsController instrumental breaks", () => {
  const progressOf = (container: HTMLElement, index: number) =>
    container.querySelector<HTMLElement>(`.lyrics__line[data-index="${index}"]`)!.style.getPropertyValue("--pause-progress");

  it("draws only the longer breaks in small steps, so that short ones still fill smoothly", () => {
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);
    controller.setLyrics(parseLrc("[00:01.00]Before\n[00:04.00]\n[00:07.00]Middle\n[00:10.00]\n[00:18.00]After"));
    const long = [...container.querySelectorAll(".lyrics__line--pause")].map((line) =>
      line.classList.contains("lyrics__line--long-pause"),
    );
    expect(long).toEqual([false, true]);
  });

  it("shows blank and note-only lines as dots that fill across the break", () => {
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);
    controller.setLyrics(parseLrc("[00:01.00]Before\n[00:04.00]\n[00:12.00]After\n[00:20.00]♪"));

    const pauses = container.querySelectorAll(".lyrics__line--pause");
    expect(pauses).toHaveLength(2);
    expect(pauses[0].querySelectorAll(".lyrics__pause-dot")).toHaveLength(3);
    expect(pauses[0].textContent).toBe("Instrumental");
    expect(container.textContent).not.toContain("♪");

    // A quarter of the way through the 8 s break (allowing the 200 ms lead).
    controller.updateTime(5.8);
    expect(progressOf(container, 1)).toBe("0.250");
    controller.updateTime(11.4);
    expect(progressOf(container, 1)).toBe("0.950");

    // Once played, a break stays full; seeking back before it empties it.
    controller.updateTime(13);
    expect(progressOf(container, 1)).toBe("1");
    controller.updateTime(1);
    expect(progressOf(container, 1)).toBe("0");

    // A break with nothing after it never fills.
    controller.updateTime(30);
    expect(progressOf(container, 3)).toBe("0.000");
    controller.destroy();
  });

  it("keeps plain lyrics as text", () => {
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);
    controller.setLyrics({ trackId: "p", isSynced: false, lines: [{ timeMs: 0, text: "Just words" }], plainLyrics: "Just words" });
    expect(container.querySelector(".lyrics__line--pause")).toBeNull();
    expect(container.textContent).toContain("Just words");
    controller.destroy();
  });
});

describe("LyricsController intro break", () => {
  it("fills dots across a long intro before the first line", () => {
    const container = document.createElement("div");
    const controller = new LyricsController();
    controller.bindContainer(container);
    const lyrics = parseLrc("[00:20.00]First words\n[00:24.00]Second");
    controller.setLyrics(lyrics);

    const lines = container.querySelectorAll<HTMLElement>(".lyrics__line");
    expect(lines).toHaveLength(3);
    expect(lines[0].classList.contains("lyrics__line--pause")).toBe(true);
    // The engine's copy is left alone.
    expect(lyrics.lines).toHaveLength(2);

    controller.updateTime(9.8);
    expect(lines[0].classList.contains("lyrics__line--active")).toBe(true);
    expect(lines[0].style.getPropertyValue("--pause-progress")).toBe("0.500");
    controller.updateTime(20);
    expect(container.querySelector(".lyrics__line--active")?.textContent).toBe("First words");
    controller.destroy();
  });

  it("adds no intro break when singing starts soon or a break is already there", () => {
    const soon = withIntroBreak(parseLrc("[00:03.00]Right away"));
    expect(soon.lines).toHaveLength(1);
    const marked = withIntroBreak(parseLrc("[00:00.00]\n[00:30.00]Late"));
    expect(marked.lines).toHaveLength(2);
    const plain = { trackId: "p", isSynced: false, lines: [{ timeMs: 9000, text: "Words" }], plainLyrics: "Words" };
    expect(withIntroBreak(plain)).toBe(plain);
  });
});
