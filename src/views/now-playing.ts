/**
 * Now Playing View.
 *
 * Sonora's signature immersive visualizer experience.
 * Features WebGL ambient shaders, synchronized lyrics with click-to-seek,
 * high-res artwork display, and fullscreen immersion.
 */

import { el, setAttr, setText } from "@/lib/dom";
import { icon } from "@/icons";
import {
  audioQualityOption,
  formatCompactQualityBadge,
  isQualityChangePending,
  nextAudioQuality,
} from "@/lib/audio-quality";
import { openAlbum, openArtist } from "@/lib/navigation";
import { playerEngine } from "@/lib/playback/engine";
import { LyricsController } from "@/lib/lyrics/synced-lyrics";
import { AmbientVisualRenderer } from "@/lib/visuals/ambient-renderer";
import { shouldReduceMotion } from "@/lib/visuals/motion";
import { storage } from "@/lib/storage";
import { router } from "@/lib/router";
import { isTauri } from "@tauri-apps/api/core";
import { setImmersiveLayout, switchFullscreen } from "@/lib/window-mode";
import type { PlaybackState, Track, UserSettings } from "@/types/music";

export function renderNowPlaying(container: HTMLElement): void {
  // Ensure scrolled views don't offset the absolute-positioned Now Playing stage.
  if (container.parentElement) container.parentElement.scrollTop = 0;
  const currentTrack = playerEngine.currentTrack;
  const settings = storage.getSettings();

  // Create canvas for ambient WebGL visuals
  const canvas = document.createElement("canvas");
  canvas.className = "now-playing__canvas";

  const scrim = el("div", { className: "now-playing__scrim" });

  // Visual engine instance
  const visualEngine = new AmbientVisualRenderer(canvas);
  let appliedMode = settings.ambientMode;
  let appliedFps = settings.ambientFpsLimit;
  let appliedIntensity = settings.ambientIntensity;
  visualEngine.setMode(appliedMode);
  visualEngine.setFpsLimit(appliedFps);
  visualEngine.setIntensity(appliedIntensity);

  // Synchronized lyrics controller
  const lyricsController = new LyricsController({
    onSeekRequest: (seconds) => {
      playerEngine.seekTo(seconds);
    },
  });

  const lyricsContainer = el("div", { className: "now-playing__lyrics" });
  lyricsController.bindContainer(lyricsContainer);

  // Opening part-way through a song misses the events that carried the lyrics
  // and the artwork colors, so take what the engine already holds and line the
  // words up with where the song is now.
  lyricsController.setLyrics(playerEngine.currentLyrics, { loading: playerEngine.lyricsLoading });
  lyricsController.updateTime(playerEngine.currentState.currentTime);
  const openingPalette = playerEngine.currentPalette;
  if (openingPalette) visualEngine.setPalette(openingPalette);
  // Loading counts as playing so the visuals do not stall between tracks.
  // Waiting for the connection does not: that can take hours.
  const isMoving = ({ status, offline }: PlaybackState) =>
    status === "playing" || (status === "loading" && !offline);

  // ── Top Bar Controls ────────────────────────────────────
  const closeBtn = el("button", {
    className: "now-playing__close-btn",
    html: icon("chevronLeft"),
    attrs: { "aria-label": "Close Now Playing", title: "Back to library" },
    onClick: () => {
      if (window.history.length > 1) {
        window.history.back();
      } else {
        router.navigate("/");
      }
    },
  });

  // ── Immersive lyrics ──────────────────────
  // Not the same thing as a maximized window: the rest of the interface steps
  // aside and the screen becomes artwork on the left, lyrics on the right.
  let immersive = false;

  const applyImmersiveUi = (on: boolean): void => {
    immersive = on;
    if (on) document.documentElement.dataset.immersive = "";
    else delete document.documentElement.dataset.immersive;
    setImmersiveLayout(on);
    fullscreenBtn.innerHTML = icon(on ? "minimize" : "fullscreen");
    fullscreenBtn.setAttribute("aria-pressed", String(on));
    const label = on ? "Leave fullscreen lyrics" : "Fullscreen lyrics";
    fullscreenBtn.setAttribute("title", label);
    fullscreenBtn.setAttribute("aria-label", label);
    requestAnimationFrame(() => visualEngine.handleResize());
  };

  const setImmersive = async (on: boolean): Promise<void> => {
    applyImmersiveUi(on);

    try {
      if (isTauri()) {
        await switchFullscreen(on);
      } else if (on && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!on && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch (err) {
      // The presentation still stands if the window refuses to go fullscreen.
      console.error("[now-playing] fullscreen failed:", err);
    }
  };

  const onFullscreenChange = (): void => {
    if (!isTauri() && immersive && !document.fullscreenElement) {
      applyImmersiveUi(false);
    }
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);

  const fullscreenBtn = el("button", {
    className: "now-playing__fs-btn",
    html: icon("fullscreen"),
    attrs: {
      "aria-label": "Fullscreen lyrics",
      title: "Fullscreen lyrics",
      "aria-pressed": "false",
    },
    onClick: () => void setImmersive(!immersive),
  });

  // Escape is the way out of the presentation.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && immersive) {
      e.preventDefault();
      void setImmersive(false);
    }
  };
  window.addEventListener("keydown", onKeyDown);

  // ── Lyrics typography scaling ─────────────
  type LyricsSizeOption = NonNullable<UserSettings["lyricsFontSize"]>;
  const sizeLabels: Record<LyricsSizeOption, string> = {
    sm: "Small",
    md: "Medium",
    lg: "Large",
    off: "Off",
  };
  const sizeCycle: LyricsSizeOption[] = ["sm", "md", "lg", "off"];
  let lyricsSize: LyricsSizeOption =
    settings.lyricsFontSize && sizeCycle.includes(settings.lyricsFontSize)
      ? settings.lyricsFontSize
      : "md";

  const formatLyricsLabel = (size: LyricsSizeOption): string =>
    size === "off" ? "Lyrics: Off" : `Lyrics text size: ${sizeLabels[size]}`;

  const applyLyricsSize = (nextSize: LyricsSizeOption) => {
    lyricsSize = nextSize;
    nowPlayingRoot.dataset.lyricsSize = lyricsSize;
    const label = formatLyricsLabel(lyricsSize);
    fontBtn.setAttribute("aria-label", label);
    fontBtn.setAttribute("title", label);
    fontBtn.setAttribute("aria-pressed", String(lyricsSize === "off"));
    fontBtn.classList.toggle("now-playing__mode-btn--off", lyricsSize === "off");
    syncNudgeVisibility();
  };

  const fontBtn = el("button", {
    className: `now-playing__mode-btn${lyricsSize === "off" ? " now-playing__mode-btn--off" : ""}`,
    text: "Aa",
    attrs: {
      type: "button",
      "aria-label": formatLyricsLabel(lyricsSize),
      title: formatLyricsLabel(lyricsSize),
      "aria-pressed": String(lyricsSize === "off"),
    },
    onClick: () => {
      const nextIdx = (sizeCycle.indexOf(lyricsSize) + 1) % sizeCycle.length;
      const nextSize = sizeCycle[nextIdx];
      applyLyricsSize(nextSize);
      storage.saveSettings({ lyricsFontSize: nextSize });
    },
  });

  // Plain text that steps through the quality presets on each click.
  const qualityBadgeBtn = el("button", {
    className: "now-playing__quality-badge",
    attrs: { type: "button" },
    onClick: () => {
      const next = nextAudioQuality(storage.getSettings().audioQuality);
      storage.saveSettings({ audioQuality: next });
      if (!shouldReduceMotion() && typeof qualityBadgeBtn.animate === "function") {
        qualityBadgeBtn.animate(
          [
            { opacity: 0.35, transform: "translateY(3px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 220, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
        );
      }
    },
  });

  const updateQualityBadge = () => {
    const currentSettings = storage.getSettings();
    const info = playerEngine.currentState.audioInfo;
    const label = formatCompactQualityBadge(currentSettings, info);
    const isNativeLossless = currentSettings.audioQuality === "lossless" && !info?.fallbackUsed;
    qualityBadgeBtn.classList.toggle("now-playing__quality-badge--lossless", isNativeLossless);
    qualityBadgeBtn.classList.toggle("now-playing__quality-badge--fallback", Boolean(info?.fallbackUsed));
    // Runs on every playback report; unchanged text is left alone.
    setText(qualityBadgeBtn, label);

    const upcoming = audioQualityOption(nextAudioQuality(currentSettings.audioQuality)).label;
    const pending = isQualityChangePending(currentSettings, info) ? " Applies from the next song." : "";
    const reason = info?.fallbackUsed && info.fallbackReason ? ` ${info.fallbackReason}.` : "";
    setAttr(qualityBadgeBtn, "title", `Audio quality: ${label}.${reason}${pending} Click for ${upcoming}.`);
    setAttr(qualityBadgeBtn, "aria-label", `Audio quality: ${label}. Switch to ${upcoming}`);
  };
  updateQualityBadge();

  // ── Lyrics timing nudge ───────────────────
  // LRCLIB timings are often a little off. Bare text like the quality label;
  // the nudge is remembered for each song.
  const NUDGE_STEP_MS = 500;
  const MAX_NUDGE_MS = 10_000;
  let lyricsOffsetMs = 0;
  let offsetTrackId: string | null = null;
  let shownLyrics = playerEngine.currentLyrics;

  const formatOffset = (ms: number): string =>
    ms === 0 ? "0.0s" : `${ms > 0 ? "+" : "−"}${(Math.abs(ms) / 1000).toFixed(1)}s`;

  const nudgeValueBtn = el("button", {
    className: "now-playing__nudge-btn now-playing__nudge-value",
    attrs: { type: "button" },
    onClick: () => setLyricsOffset(0),
  });

  const applyLyricsOffset = (ms: number): void => {
    lyricsOffsetMs = ms;
    lyricsController.setOffset(ms);
    nudgeValueBtn.textContent = formatOffset(ms);
    nudgeValueBtn.classList.toggle("now-playing__nudge-value--nudged", ms !== 0);
    nudgeValueBtn.disabled = ms === 0;
    const timing =
      ms === 0
        ? "Lyrics timing as published"
        : `Lyrics ${(Math.abs(ms) / 1000).toFixed(1)} s ${ms > 0 ? "sooner" : "later"} for this song`;
    nudgeValueBtn.setAttribute("title", ms === 0 ? timing : `${timing}. Click to reset.`);
    nudgeValueBtn.setAttribute("aria-label", ms === 0 ? timing : `${timing}. Reset`);
  };

  const setLyricsOffset = (ms: number): void => {
    const next = Math.max(-MAX_NUDGE_MS, Math.min(MAX_NUDGE_MS, ms));
    if (next === lyricsOffsetMs || !offsetTrackId) return;
    applyLyricsOffset(next);
    storage.saveLyricsOffset(offsetTrackId, next);
  };

  const loadLyricsOffset = (track: Track | null): void => {
    offsetTrackId = track?.id ?? null;
    applyLyricsOffset(track ? storage.getLyricsOffset(track.id) : 0);
  };

  const nudgeGroup = el("div", {
    className: "now-playing__nudge",
    attrs: { role: "group", "aria-label": "Lyrics timing" },
    children: [
      el("button", {
        className: "now-playing__nudge-btn",
        text: "−0.5",
        attrs: { type: "button", title: "Lyrics too early? Show them 0.5 s later", "aria-label": "Show lyrics 0.5 seconds later" },
        onClick: () => setLyricsOffset(lyricsOffsetMs - NUDGE_STEP_MS),
      }),
      nudgeValueBtn,
      el("button", {
        className: "now-playing__nudge-btn",
        text: "+0.5",
        attrs: { type: "button", title: "Lyrics too late? Show them 0.5 s sooner", "aria-label": "Show lyrics 0.5 seconds sooner" },
        onClick: () => setLyricsOffset(lyricsOffsetMs + NUDGE_STEP_MS),
      }),
    ],
  });

  // Only timed lyrics can be nudged, and only while they are on screen.
  const syncNudgeVisibility = (): void => {
    nudgeGroup.hidden = !shownLyrics?.isSynced || shownLyrics.lines.length === 0 || lyricsSize === "off";
  };
  loadLyricsOffset(currentTrack);
  syncNudgeVisibility();

  const topBar = el("div", {
    className: "now-playing__topbar",
    children: [
      closeBtn,
      el("div", {
        className: "now-playing__topbar-actions",
        children: [nudgeGroup, qualityBadgeBtn, fontBtn, fullscreenBtn],
      }),
    ],
  });

  // ── Left: Artwork & Info ────────────────────────────────
  const artImg = el("img", {
    className: "now-playing__art-img",
    attrs: {
      src: currentTrack?.artworkUrl || "/artwork-placeholder.svg",
      alt: currentTrack?.title || "Track artwork",
    },
  });

  const artWrapper = el("div", {
    className: "now-playing__art-wrapper",
    children: [artImg],
  });

  const titleEl = el("h2", {
    className: "now-playing__title truncate",
    text: currentTrack?.title || "No track playing",
  });

  const openCurrentArtist = () => {
    const activeTrack = playerEngine.currentTrack;
    if (!activeTrack?.artist.trim()) return;
    if (immersive) void setImmersive(false);
    openArtist({ id: activeTrack.artistId, name: activeTrack.artist });
  };

  const openCurrentAlbum = () => {
    const activeTrack = playerEngine.currentTrack;
    const albumTitle = activeTrack?.album?.trim();
    if (!activeTrack || !albumTitle) return;
    if (immersive) void setImmersive(false);
    openAlbum({
      id: activeTrack.albumId,
      title: albumTitle,
      artist: activeTrack.artist,
      artworkUrl: activeTrack.artworkUrl,
    });
  };

  const artistEl = el("button", {
    className: "now-playing__artist truncate",
    text: currentTrack?.artist || "Select a song from the library",
    attrs: {
      type: "button",
      ...(currentTrack?.artist.trim()
        ? { title: `Open artist: ${currentTrack.artist}`, "aria-label": `Open artist ${currentTrack.artist}` }
        : { disabled: "" }),
    },
    onClick: openCurrentArtist,
  });

  const albumEl = el("button", {
    className: "now-playing__album truncate",
    text: currentTrack?.album || "",
    attrs: {
      type: "button",
      ...(currentTrack?.album?.trim()
        ? { title: `Open album: ${currentTrack.album}`, "aria-label": `Open album ${currentTrack.album}` }
        : { disabled: "" }),
    },
    onClick: openCurrentAlbum,
  });

  const infoCol = el("div", {
    className: "now-playing__left",
    children: [
      artWrapper,
      el("div", {
        className: "now-playing__info",
        children: [titleEl, artistEl, albumEl],
      }),
    ],
  });

  const body = el("div", {
    className: "now-playing__body",
    children: [infoCol, lyricsContainer],
  });

  const content = el("div", {
    className: "now-playing__content",
    children: [topBar, body],
  });

  const nowPlayingRoot = el("div", {
    className: "now-playing",
    attrs: { "data-lyrics-size": lyricsSize },
    children: [canvas, scrim, content],
  });

  const visualsFollowPlayback = (state: PlaybackState) => {
    visualEngine.setPlaybackActive(isMoving(state));
    nowPlayingRoot.classList.toggle("now-playing--still", !isMoving(state));
  };
  visualsFollowPlayback(playerEngine.currentState);

  container.appendChild(nowPlayingRoot);
  const wasConnected = nowPlayingRoot.isConnected;
  // Lines cannot be scrolled to until they are on the page; without this,
  // opening mid-song showed the first lines until the next one was sung.
  lyricsController.resumeAutoScroll();

  // ── Subscriptions ───────────────────────────────────────
  const unsubs: Array<() => void> = [];

  unsubs.push(
    playerEngine.on("timeUpdate", ({ currentTime }) => {
      lyricsController.updateTime(currentTime);
    }),
  );

  unsubs.push(
    playerEngine.on("trackChange", (track: Track | null) => {
      if (track?.id !== offsetTrackId) loadLyricsOffset(track);
      if (track) {
        artImg.src = track.artworkUrl || "/artwork-placeholder.svg";
        artImg.alt = track.title || "Track artwork";
        titleEl.textContent = track.title;
        artistEl.textContent = track.artist;
        const hasArtist = Boolean(track.artist.trim());
        artistEl.toggleAttribute("disabled", !hasArtist);
        if (hasArtist) {
          artistEl.setAttribute("title", `Open artist: ${track.artist}`);
          artistEl.setAttribute("aria-label", `Open artist ${track.artist}`);
        } else {
          artistEl.removeAttribute("title");
          artistEl.removeAttribute("aria-label");
        }
        const albumTitle = track.album?.trim() ?? "";
        albumEl.textContent = albumTitle;
        albumEl.toggleAttribute("disabled", !albumTitle);
        if (albumTitle) {
          albumEl.setAttribute("title", `Open album: ${albumTitle}`);
          albumEl.setAttribute("aria-label", `Open album ${albumTitle}`);
        } else {
          albumEl.removeAttribute("title");
          albumEl.removeAttribute("aria-label");
        }
      } else {
        artImg.src = "/artwork-placeholder.svg";
        artImg.alt = "Track artwork";
        titleEl.textContent = "No track playing";
        artistEl.textContent = "Select a song from the library";
        artistEl.setAttribute("disabled", "");
        artistEl.removeAttribute("title");
        artistEl.removeAttribute("aria-label");
        albumEl.textContent = "";
        albumEl.setAttribute("disabled", "");
        albumEl.removeAttribute("title");
        albumEl.removeAttribute("aria-label");
      }
    }),
  );

  unsubs.push(
    playerEngine.on("paletteChange", (palette) => {
      visualEngine.setPalette(palette);
    }),
  );
  unsubs.push(playerEngine.on("stateChange", visualsFollowPlayback));

  unsubs.push(
    playerEngine.on("lyricsChange", (lyrics) => {
      shownLyrics = lyrics;
      lyricsController.setLyrics(lyrics, { loading: playerEngine.lyricsLoading });
      syncNudgeVisibility();
    }),
  );

  unsubs.push(playerEngine.on("stateChange", updateQualityBadge));
  unsubs.push(
    storage.on("settingsChange", (next) => {
      if (wasConnected && !nowPlayingRoot.isConnected) {
        destroy();
        return;
      }
      updateQualityBadge();
      if (next.ambientMode !== appliedMode) {
        appliedMode = next.ambientMode;
        visualEngine.setMode(appliedMode);
      }
      if (next.ambientFpsLimit !== appliedFps) {
        appliedFps = next.ambientFpsLimit;
        visualEngine.setFpsLimit(appliedFps);
      }
      if (next.ambientIntensity !== appliedIntensity) {
        appliedIntensity = next.ambientIntensity;
        visualEngine.setIntensity(appliedIntensity);
      }
      if (next.lyricsFontSize && sizeCycle.includes(next.lyricsFontSize) && next.lyricsFontSize !== lyricsSize) {
        applyLyricsSize(next.lyricsFontSize);
      }
    }),
  );

  // Clean up immediately when leaving Now Playing
  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    // Leaving the page must not strand the window in a lyrics presentation.
    if (immersive) void setImmersive(false);
    visualEngine.destroy();
    lyricsController.destroy();
    unsubs.forEach((unsub) => unsub());
  };

  const stopNav = router.onNavigate((path) => {
    if (path === "/now-playing") return;
    destroy();
    stopNav();
  });
}
