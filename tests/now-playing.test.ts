import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.hoisted(() => {
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {} })) as unknown as typeof window.matchMedia;
});

import { renderNowPlaying } from "../src/views/now-playing";
import { renderSettings } from "../src/views/settings";
import { AmbientVisualRenderer } from "../src/lib/visuals/ambient-renderer";
import { storage } from "../src/lib/storage";
import { router } from "../src/lib/router";
import { playerEngine } from "../src/lib/playback/engine";
import { parseLrc } from "../src/lib/lyrics/synced-lyrics";

describe("Now Playing fullscreen presentation", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.immersive;
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  });

  afterEach(() => {
    delete document.documentElement.dataset.immersive;
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("resets parent scroll offset and toggles immersive state via button and Escape", () => {
    const main = document.createElement("main");
    main.className = "main";
    main.scrollTop = 320;
    const container = document.createElement("div");
    main.appendChild(container);
    document.body.appendChild(main);

    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const exitFullscreen = vi.fn().mockResolvedValue(undefined);
    document.documentElement.requestFullscreen = requestFullscreen;
    document.exitFullscreen = exitFullscreen;

    window.location.hash = "#/now-playing";
    router.route("/now-playing", renderNowPlaying);
    router.route("/", () => {});
    router.start(container);

    expect(main.scrollTop).toBe(0);

    const fsBtn = container.querySelector<HTMLButtonElement>(".now-playing__fs-btn")!;
    expect(fsBtn).not.toBeNull();
    expect(fsBtn.getAttribute("aria-pressed")).toBe("false");

    fsBtn.click();
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(true);
    expect(fsBtn.getAttribute("aria-pressed")).toBe("true");
    expect(fsBtn.getAttribute("aria-label")).toBe("Leave fullscreen lyrics");
    expect(requestFullscreen).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(false);
    expect(fsBtn.getAttribute("aria-pressed")).toBe("false");
    expect(fsBtn.getAttribute("aria-label")).toBe("Fullscreen lyrics");

    // Leaves immersive mode cleanly when navigating away
    fsBtn.click();
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(true);
    router.navigate("/");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(false);
  });

  it("clears ancestor transforms and floating layout overrides in immersive CSS", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/styles/now-playing.css"), "utf8");
    expect(css).toContain("html[data-immersive] .main");
    expect(css).toContain("transform: none !important;");
    expect(css).toContain("html[data-immersive][data-window] #app");
    expect(css).toContain("transform-origin: left center;");
  });

  it("cycles through all four lyrics modes including Off in Now Playing and Settings", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    storage.saveSettings({ lyricsFontSize: "sm" });
    renderNowPlaying(container);

    const root = container.querySelector<HTMLElement>(".now-playing")!;
    const modeBtn = container.querySelector<HTMLButtonElement>(".now-playing__mode-btn")!;
    expect(root.dataset.lyricsSize).toBe("sm");
    expect(modeBtn.getAttribute("aria-pressed")).toBe("false");

    modeBtn.click();
    expect(root.dataset.lyricsSize).toBe("md");
    modeBtn.click();
    expect(root.dataset.lyricsSize).toBe("lg");
    modeBtn.click();
    expect(root.dataset.lyricsSize).toBe("off");
    expect(modeBtn.getAttribute("aria-label")).toBe("Lyrics: Off");
    expect(modeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(modeBtn.classList.contains("now-playing__mode-btn--off")).toBe(true);
    expect(storage.getSettings().lyricsFontSize).toBe("off");

    modeBtn.click();
    expect(root.dataset.lyricsSize).toBe("sm");
    expect(modeBtn.classList.contains("now-playing__mode-btn--off")).toBe(false);

    // Settings exposes the fourth Off option and persists it
    const settingsHost = document.createElement("div");
    document.body.appendChild(settingsHost);
    renderSettings(settingsHost);
    const offBtn = Array.from(settingsHost.querySelectorAll<HTMLButtonElement>(".settings__seg-btn")).find(
      (b) => b.textContent === "Off",
    );
    expect(offBtn).toBeDefined();
    offBtn?.click();
    expect(storage.getSettings().lyricsFontSize).toBe("off");
    expect(offBtn?.classList.contains("settings__seg-btn--active")).toBe(true);
  });

  it("hides lyrics, centers artwork, and enlarges artwork when lyrics are Off", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/styles/now-playing.css"), "utf8");
    expect(css).toContain('.now-playing[data-lyrics-size="off"] .now-playing__lyrics');
    expect(css).toContain('.now-playing[data-lyrics-size="off"] .now-playing__body');
    expect(css).toContain("align-items: center;");
    expect(css).toContain("justify-items: center;");
    expect(css).toContain('.now-playing[data-lyrics-size="off"] .now-playing__art-wrapper');
    expect(css).toContain('html[data-immersive] .now-playing[data-lyrics-size="off"] .now-playing__art-wrapper');
  });

  it("live-updates ambient renderer mode, fps, intensity, and lyrics size on settingsChange", () => {
    const setMode = vi.spyOn(AmbientVisualRenderer.prototype, "setMode");
    const setFpsLimit = vi.spyOn(AmbientVisualRenderer.prototype, "setFpsLimit");
    const setIntensity = vi.spyOn(AmbientVisualRenderer.prototype, "setIntensity");

    const host = document.createElement("div");
    document.body.appendChild(host);
    window.location.hash = "#/now-playing";
    router.route("/now-playing", renderNowPlaying);
    router.route("/", () => {});
    router.start(host);

    expect(setMode).toHaveBeenCalledTimes(1);
    expect(setFpsLimit).toHaveBeenCalledTimes(1);
    expect(setIntensity).toHaveBeenCalledTimes(1);

    // Changing only FPS/intensity must not recompile shaders via setMode
    storage.saveSettings({ ambientFpsLimit: 60, ambientIntensity: 0.4 });
    expect(setMode).toHaveBeenCalledTimes(1);
    expect(setFpsLimit).toHaveBeenLastCalledWith(60);
    expect(setIntensity).toHaveBeenLastCalledWith(0.4);

    // Changing ambientMode and lyricsFontSize updates both immediately
    storage.saveSettings({ ambientMode: "minimal", lyricsFontSize: "lg" });
    expect(setMode).toHaveBeenCalledTimes(2);
    expect(setMode).toHaveBeenLastCalledWith("minimal");
    expect(host.querySelector<HTMLElement>(".now-playing")?.dataset.lyricsSize).toBe("lg");

    router.navigate("/");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
});

describe("Now Playing lyrics timing nudge", () => {
  const song = { id: "nudge_song", title: "Song", artist: "Artist", duration: 200, artworkUrl: "" };

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    vi.spyOn(AmbientVisualRenderer.prototype, "setMode").mockImplementation(() => {});
    vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(song);
    vi.spyOn(playerEngine, "currentState", "get").mockReturnValue({
      ...playerEngine.currentState,
      currentTrack: song,
      currentTime: 1.5,
    });
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function open(lyrics = parseLrc("[00:01.00]First\n[00:03.00]Second", song.id)) {
    vi.spyOn(playerEngine, "currentLyrics", "get").mockReturnValue(lyrics);
    const container = document.createElement("div");
    document.body.appendChild(container);
    renderNowPlaying(container);
    const buttons = container.querySelectorAll<HTMLButtonElement>(".now-playing__nudge-btn");
    return {
      container,
      group: container.querySelector<HTMLElement>(".now-playing__nudge")!,
      later: buttons[0],
      value: buttons[1],
      sooner: buttons[2],
      active: () => container.querySelector(".lyrics__line--active")?.textContent,
    };
  }

  it("sits just before the quality label as plain text", () => {
    const { container, group, later, value, sooner } = open();
    const actions = container.querySelector(".now-playing__topbar-actions")!;
    expect(actions.firstElementChild).toBe(group);
    expect(group.nextElementSibling?.classList.contains("now-playing__quality-badge")).toBe(true);
    expect([later.textContent, value.textContent, sooner.textContent]).toEqual(["−0.5", "0.0s", "+0.5"]);
    expect(group.hidden).toBe(false);
  });

  it("shifts the lyrics, remembers the nudge for the song, and resets from the value", () => {
    let page = open();
    expect(page.active()).toBe("First");

    page.sooner.click();
    page.sooner.click();
    page.sooner.click();
    expect(page.value.textContent).toBe("+1.5s");
    expect(page.active()).toBe("Second");
    expect(storage.getLyricsOffset(song.id)).toBe(1500);

    document.body.replaceChildren();
    page = open();
    expect(page.value.textContent).toBe("+1.5s");
    expect(page.active()).toBe("Second");

    page.value.click();
    expect(page.value.textContent).toBe("0.0s");
    expect(page.active()).toBe("First");
    expect(storage.getLyricsOffset(song.id)).toBe(0);

    page.later.click();
    expect(page.value.textContent).toBe("−0.5s");
  });

  it("hides for lyrics without timing", () => {
    const { group } = open({ trackId: song.id, isSynced: false, lines: [{ timeMs: 0, text: "Words" }], plainLyrics: "Words" });
    expect(group.hidden).toBe(true);
  });

  it("holds the lyrics' pause dots still while the music is paused", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const state = { ...playerEngine.currentState, offline: false };
    vi.spyOn(playerEngine, "currentState", "get").mockReturnValue({ ...state, status: "paused" });
    renderNowPlaying(container);
    const still = () => container.querySelector(".now-playing")!.classList.contains("now-playing--still");
    expect(still()).toBe(true);

    playerEngine.emit("stateChange", { ...state, status: "playing" });
    expect(still()).toBe(false);
    // Between two songs: not a pause.
    playerEngine.emit("stateChange", { ...state, status: "loading" });
    expect(still()).toBe(false);
    playerEngine.emit("stateChange", { ...state, status: "paused" });
    expect(still()).toBe(true);

    const css = readFileSync(path.resolve(import.meta.dirname, "../src/styles/now-playing.css"), "utf8");
    expect(css).toMatch(/\.now-playing--still [^{]*\.lyrics__pause[^{]*\{\s*animation-play-state: paused;/);
  });

  it("clips floating ambient artwork and Now Playing inside the 1px stage border without color bleed", () => {
    const globalCss = readFileSync(path.resolve(import.meta.dirname, "../src/styles/global.css"), "utf8");
    const floatingCss = readFileSync(path.resolve(import.meta.dirname, "../src/styles/floating.css"), "utf8");
    const nowPlayingCss = readFileSync(path.resolve(import.meta.dirname, "../src/styles/now-playing.css"), "utf8");

    expect(globalCss).toMatch(/\.sidebar,\s*\.main,\s*\.queue-panel,\s*\.player\s*\{[^}]*background-clip:\s*padding-box;/s);
    expect(floatingCss).toMatch(/html\[data-window="floating"\]\s*#app::before\s*\{[^}]*background-clip:\s*padding-box;/s);
    expect(floatingCss).toMatch(/html\[data-window="floating"\]\s*\.ambient-art\s*\{[^}]*margin:\s*1px;[^}]*border-radius:\s*calc\(var\(--stage-radius\)\s*-\s*1px\);/s);
    expect(floatingCss).toMatch(/html\[data-window="floating"\]\s*#app:has\(\.now-playing\)::before\s*\{[^}]*background:\s*#17151C;/s);
    expect(floatingCss).toMatch(/html\[data-window="floating"\]\s*#app:has\(\.now-playing\)\s*\.ambient-art\s*\{[^}]*opacity:\s*0;/s);
    expect(nowPlayingCss).toContain("border-radius: calc(var(--radius-2xl) - 1px);");
    expect(nowPlayingCss).toMatch(/html\[data-window="floating"\]\s*\.now-playing\s*\{[^}]*border-radius:\s*calc\(var\(--stage-radius\)\s*-\s*1px\);/s);
  });
});
