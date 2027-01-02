/**
 * Player bar — persistent playback controls.
 *
 * Fully integrated with Sonora's PlaybackEngine, storage, and navigation.
 */

import { el, formatTime, removeAttr, setAttr, setMarkup } from "@/lib/dom";
import { attachSlider, type Slider } from "@/lib/slider";
import { icon, type IconName } from "@/icons";
import { audioDevices, formatDeviceKind, iconNameForDevice, transportBadgeText } from "@/lib/audio-devices";
import { openArtist } from "@/lib/navigation";
import { playerEngine } from "@/lib/playback/engine";
import { storage } from "@/lib/storage";
import { likes } from "@/lib/likes";
import { router } from "@/lib/router";
import { shouldReduceMotion } from "@/lib/visuals/motion";
import { queuePanel } from "@/components/queue-panel";
import { measureRefreshRate } from "@/lib/refresh-rate";
import type { Track, PlaybackState } from "@/types/music";

/** One wheel notch or arrow key on the progress bar. */
const SEEK_STEP_SECONDS = 5;
/** How long a player hint, such as the end-of-queue one, stays up. */
const HINT_MS = 2400;
/** One wheel notch or arrow key on the volume bar. */
const VOLUME_STEP = 0.05;
/** Minimum pixel overflow before enabling marquee scroll on metadata lines. */
const MARQUEE_OVERFLOW_THRESHOLD_PX = 2;
/** Target horizontal scroll speed (px/s) used to compute marquee duration. */
const MARQUEE_SPEED_PX_PER_SEC = 28;
/** The share of a marquee cycle spent moving one way; see player-marquee-bounce. */
const MARQUEE_LEG = 0.3;
/** About how often a moving title is redrawn. Every redraw also redraws the whole transparent window. */
const MARQUEE_UPDATES_PER_SEC = 60;

function createMarqueeLine(initialText: string): { viewport: HTMLElement; text: HTMLElement } {
  const text = el("span", { className: "player__marquee-text", text: initialText });
  const viewport = el("span", { className: "player__marquee-viewport", children: [text] });
  return { viewport, text };
}

/**
 * The timing of a marquee on a screen with this refresh rate: on every second
 * refresh at 144 Hz, every third at 165 Hz, and smooth where the screen itself
 * is no faster than that. Whole refreshes keep the movement even.
 */
export function marqueeTiming(durationSeconds: number, refreshRate: number): string {
  const refreshesPerUpdate = Math.round(refreshRate / MARQUEE_UPDATES_PER_SEC);
  if (refreshesPerUpdate < 2) return "linear";
  return `steps(${Math.round((durationSeconds * MARQUEE_LEG * refreshRate) / refreshesPerUpdate)})`;
}

/** The title rests before it moves, so the screen is measured before this can be seen. */
function paceMarquee(viewportEl: HTMLElement, durationSeconds: number): void {
  if (typeof requestAnimationFrame !== "function") return;
  void measureRefreshRate().then((rate) => {
    // Another title may have taken its place meanwhile.
    if (viewportEl.style.getPropertyValue("--marquee-duration") !== `${durationSeconds}s`) return;
    viewportEl.style.setProperty("--marquee-timing", marqueeTiming(durationSeconds, rate));
  });
}

/** Updates marquee scroll metrics when a metadata line overflows its clipped viewport. */
function syncMarquee(viewportEl: HTMLElement, textEl: HTMLElement, reset = false): void {
  if (reset) {
    viewportEl.classList.remove("is-scrolling");
    viewportEl.style.removeProperty("--marquee-shift");
    viewportEl.style.removeProperty("--marquee-duration");
    void viewportEl.offsetWidth;
  }

  if (shouldReduceMotion()) {
    viewportEl.classList.remove("is-scrolling");
    viewportEl.style.removeProperty("--marquee-shift");
    viewportEl.style.removeProperty("--marquee-duration");
    return;
  }

  const overflow = textEl.scrollWidth - viewportEl.clientWidth;
  if (viewportEl.clientWidth > 0 && overflow > MARQUEE_OVERFLOW_THRESHOLD_PX) {
    const durationSeconds = Math.max(4, Number((overflow / MARQUEE_SPEED_PX_PER_SEC).toFixed(2)));
    viewportEl.style.setProperty("--marquee-shift", `-${overflow}px`);
    viewportEl.style.setProperty("--marquee-duration", `${durationSeconds}s`);
    viewportEl.classList.add("is-scrolling");
    paceMarquee(viewportEl, durationSeconds);
    return;
  }

  viewportEl.classList.remove("is-scrolling");
  viewportEl.style.removeProperty("--marquee-shift");
  viewportEl.style.removeProperty("--marquee-duration");
}

class PlayerBar {
  private elements: {
    root: HTMLElement;
    meta: HTMLElement;
    playBtn: HTMLElement;
    shuffleBtn: HTMLElement;
    repeatBtn: HTMLElement;
    skipBackBtn: HTMLElement;
    skipFwdBtn: HTMLElement;
    title: HTMLElement;
    titleViewport: HTMLElement;
    titleText: HTMLElement;
    artist: HTMLElement;
    artistViewport: HTMLElement;
    artistText: HTMLElement;
    artwork: HTMLElement;
    likeBtn: HTMLElement;
    currentTime: HTMLElement;
    duration: HTMLElement;
    progressBar: HTMLElement;
    progressFill: HTMLElement;
    volumeBar: HTMLElement;
    volumeFill: HTMLElement;
    volumeBtn: HTMLElement;
    lyricsBtn: HTMLElement;
    deviceBtn: HTMLElement;
    hint: HTMLElement;
  } | null = null;
  private hintTimer: number | null = null;
  /** The second and duration the progress bar last showed. */
  private shownProgress = { second: -1, duration: -1 };

  private progressSlider: Slider | null = null;
  private volumeSlider: Slider | null = null;
  private stopAudioDevices: (() => void) | null = null;
  private closeDeviceMenu: (() => void) | null = null;
  private metaResizeObserver: ResizeObserver | null = null;
  private stopMarqueeListeners: (() => void) | null = null;

  render(): HTMLElement {
    // ── Controls ──────────────────────────────────────────
    const shuffleBtn = el("button", {
      className: "player__btn",
      html: icon("shuffle"),
      attrs: { "aria-label": "Shuffle", title: "Shuffle" },
      onClick: () => playerEngine.toggleShuffle(),
    });

    const skipBackBtn = el("button", {
      className: "player__btn",
      html: icon("skipBack"),
      attrs: { "aria-label": "Previous", title: "Previous" },
      onClick: () => playerEngine.previous(),
    });

    const playBtn = el("button", {
      className: "player__play-btn",
      html: icon("play"),
      attrs: { "aria-label": "Play", title: "Play" },
      onClick: () => playerEngine.togglePlay(),
    });

    const skipFwdBtn = el("button", {
      className: "player__btn",
      html: icon("skipForward"),
      attrs: { "aria-label": "Next", title: "Next" },
      onClick: () => playerEngine.next(),
    });

    const repeatBtn = el("button", {
      className: "player__btn",
      html: icon("repeat"),
      attrs: { "aria-label": "Repeat", title: "Repeat" },
      onClick: () => playerEngine.cycleRepeat(),
    });

    // ── Progress Bar ──────────────────────────────────────
    const progressFill = el("div", { className: "player__progress-fill" });

    const progressBar = el("div", {
      className: "player__progress-bar",
      children: [progressFill],
    });

    const currentTime = el("span", {
      className: "player__time",
      text: formatTime(0),
    });

    const duration = el("span", {
      className: "player__time",
      text: formatTime(0),
    });

    // ── Track Info ────────────────────────────────────────
    const openNowPlaying = () => router.navigate("/now-playing");
    const onActivateKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        openNowPlaying();
      }
    };

    const artwork = el("div", {
      className: "player__artwork",
      attrs: { role: "button", tabindex: "0", title: "Open Now Playing" },
      onClick: openNowPlaying,
      onKeyDown: onActivateKey,
    });

    const initialTitle = playerEngine.currentTrack?.title ?? "Nothing playing";
    const titleMarquee = createMarqueeLine(initialTitle);
    const title = el("span", {
      className: "player__title",
      children: [titleMarquee.viewport],
      attrs: { role: "button", tabindex: "0", title: "Open Now Playing" },
      onClick: openNowPlaying,
      onKeyDown: onActivateKey,
    });

    const initialArtist = playerEngine.currentTrack?.artist ?? "Select a song to start listening";
    const artistMarquee = createMarqueeLine(initialArtist);
    const artist = el("button", {
      className: "player__artist",
      children: [artistMarquee.viewport],
      attrs: { type: "button", disabled: "" },
      onClick: () => {
        const track = playerEngine.currentTrack;
        const state = playerEngine.currentState;
        if (playerEngine.canRetry) {
          playerEngine.retry();
          return;
        }
        if (!track || state.error || state.isAd || state.status === "loading" || !track.artist.trim()) return;
        openArtist({ id: track.artistId, name: track.artist });
      },
    });

    const likeBtn = el("button", {
      className: "player__like-btn",
      html: icon("heart"),
      attrs: { "aria-label": "Like", title: "Like", "aria-pressed": "false" },
      onClick: () => this.handleToggleLike(),
    });

    // ── Volume ────────────────────────────────────────────
    const initialVol = playerEngine.currentState.volume;
    const volumeFill = el("div", { className: "player__volume-fill" });

    const volumeBar = el("div", {
      className: "player__volume-slider",
      children: [volumeFill],
    });

    const volumeBtn = el("button", {
      className: "player__volume-btn",
      html: icon(initialVol > 0.5 ? "volumeHigh" : initialVol > 0 ? "volumeLow" : "volumeMute"),
      attrs: { "aria-label": "Volume", title: "Mute/Unmute" },
      onClick: () => playerEngine.toggleMute(),
    });

    // ── Extras ────────────────────────────────────────────
    const queueBtn = el("button", {
      className: "player__extra-btn",
      html: icon("queue"),
      attrs: {
        "aria-label": queuePanel.isOpen ? "Close Up next" : "Up next",
        title: queuePanel.isOpen ? "Close Up next" : "Up next",
        "aria-pressed": String(queuePanel.isOpen),
      },
      onClick: () => queuePanel.toggle(),
    });
    queuePanel.on("change", (open) => {
      queueBtn.setAttribute("aria-pressed", String(open));
      queueBtn.classList.toggle("player__extra-btn--active", open);
      const queueLabel = open ? "Close Up next" : "Up next";
      queueBtn.setAttribute("aria-label", queueLabel);
      queueBtn.setAttribute("title", queueLabel);
    });

    const lyricsBtn = el("button", {
      className: "player__extra-btn",
      html: icon("lyrics"),
      attrs: { "aria-label": "Lyrics", title: "Lyrics" },
      onClick: () => {
        if (router.current === "/now-playing") {
          if (window.history.length > 1) {
            window.history.back();
          } else {
            router.navigate("/");
          }
        } else {
          router.navigate("/now-playing");
        }
      },
    });

    const deviceBtn = el("button", {
      className: "player__extra-btn player__device-btn",
      html: icon(audioDevices.activeIcon),
      attrs: {
        type: "button",
        "aria-label": `Audio output: ${audioDevices.activeDevice.name}`,
        title: `Audio output: ${audioDevices.activeDevice.name} (${formatDeviceKind(audioDevices.activeDevice)})`,
        "aria-haspopup": "menu",
        "aria-expanded": "false",
      },
      onClick: (e) => {
        e.stopPropagation();
        if (this.closeDeviceMenu) {
          this.closeDeviceMenu();
          return;
        }
        this.openAudioDeviceMenu();
      },
    });

    const meta = el("div", { className: "player__meta", children: [title, artist] });

    // Announced politely when Next has nothing left to play or a like could
    // not be saved on YouTube Music; empty until then.
    const hint = el("div", {
      className: "player-hint",
      attrs: { role: "status", "aria-live": "polite" },
    });

    const root = el("div", {
      className: "player",
      children: [
        // Left: Track Info
        el("div", {
          className: "player__track",
          children: [artwork, meta, likeBtn],
        }),

        // Center: Controls + Progress
        el("div", {
          className: "player__controls",
          children: [
            el("div", {
              className: "player__buttons",
              children: [shuffleBtn, skipBackBtn, playBtn, skipFwdBtn, repeatBtn],
            }),
            el("div", {
              className: "player__progress",
              children: [currentTime, progressBar, duration],
            }),
          ],
        }),

        // Right: Volume & Extras
        el("div", {
          className: "player__right",
          children: [
            el("div", {
              className: "player__volume",
              children: [volumeBtn, volumeBar],
            }),
            queueBtn,
            lyricsBtn,
            deviceBtn,
          ],
        }),
        hint,
      ],
    });

    this.elements = {
      root,
      meta,
      playBtn,
      shuffleBtn,
      repeatBtn,
      skipBackBtn,
      skipFwdBtn,
      title,
      titleViewport: titleMarquee.viewport,
      titleText: titleMarquee.text,
      artist,
      artistViewport: artistMarquee.viewport,
      artistText: artistMarquee.text,
      artwork,
      likeBtn,
      currentTime,
      duration,
      progressBar,
      progressFill,
      volumeBar,
      volumeFill,
      volumeBtn,
      lyricsBtn,
      deviceBtn,
      hint,
    };

    this.setupInteractivity();
    this.setupMarqueeObservers();
    this.subscribeToEngine();
    this.subscribeToRouter();
    this.subscribeToAudioDevices();
    this.applyTrackDisplay(playerEngine.currentTrack, false);
    requestAnimationFrame(() => this.syncMetadataMarquees());

    return root;
  }

  private showQueueEndHint(detail: string): void {
    if (!this.elements) return;
    const { skipFwdBtn } = this.elements;
    this.showHint(skipFwdBtn, "queue", "End of queue", detail);

    if (!shouldReduceMotion() && typeof skipFwdBtn.animate === "function") {
      // A short knock against the end of the list.
      skipFwdBtn.animate(
        [
          { transform: "translateX(0)" },
          { transform: "translateX(3px)", offset: 0.35 },
          { transform: "translateX(-1px)", offset: 0.7 },
          { transform: "translateX(0)" },
        ],
        { duration: 320, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
    }
  }

  /** Raises a short notice over the player bar with its tail on `anchor`. */
  private showHint(anchor: HTMLElement, iconName: IconName, title: string, detail: string): void {
    if (!this.elements) return;
    const { root, hint } = this.elements;

    // Point the hint's tail at the button wherever the layout has put it.
    const rootBox = root.getBoundingClientRect();
    const anchorBox = anchor.getBoundingClientRect();
    if (anchorBox.width > 0) {
      hint.style.setProperty("--hint-x", `${anchorBox.left - rootBox.left + anchorBox.width / 2}px`);
    }

    hint.replaceChildren(
      el("span", { className: "player-hint__icon", html: icon(iconName) }),
      el("span", { className: "player-hint__title", text: title }),
      el("span", { className: "player-hint__detail", text: detail }),
    );
    hint.classList.add("is-visible");

    if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hideHint(), HINT_MS);
  }

  private hideHint(): void {
    if (this.hintTimer !== null) {
      window.clearTimeout(this.hintTimer);
      this.hintTimer = null;
    }
    this.elements?.hint.classList.remove("is-visible");
  }

  private syncMetadataMarquees(reset = false): void {
    if (!this.elements) return;
    syncMarquee(this.elements.titleViewport, this.elements.titleText, reset);
    syncMarquee(this.elements.artistViewport, this.elements.artistText, reset);
  }

  private setupMarqueeObservers(): void {
    this.metaResizeObserver?.disconnect();
    this.metaResizeObserver = null;
    this.stopMarqueeListeners?.();
    this.stopMarqueeListeners = null;

    if (!this.elements) return;
    if (typeof ResizeObserver !== "undefined") {
      this.metaResizeObserver = new ResizeObserver(() => this.syncMetadataMarquees(false));
      this.metaResizeObserver.observe(this.elements.meta);
    }

    const onMotionOrSettingChange = () => this.syncMetadataMarquees(false);
    const stopSettings = storage.on("settingsChange", onMotionOrSettingChange);
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    media?.addEventListener?.("change", onMotionOrSettingChange);

    this.stopMarqueeListeners = () => {
      stopSettings();
      media?.removeEventListener?.("change", onMotionOrSettingChange);
    };
  }

  private setupInteractivity(): void {
    if (!this.elements) return;
    const { progressBar, volumeBar, currentTime } = this.elements;
    const duration = () => playerEngine.currentState.duration || 0;

    // Dragging previews the position; the seek happens when the drag ends, so
    // YouTube Music isn't asked to seek dozens of times per second.
    this.progressSlider = attachSlider(progressBar, {
      label: "Seek",
      onInput: (ratio) => {
        currentTime.textContent = formatTime(ratio * duration());
      },
      onCommit: (ratio) => {
        // Without a known length there is nowhere to seek to.
        if (duration() > 0) playerEngine.seekTo(ratio * duration());
      },
      step: () => (duration() > 0 ? SEEK_STEP_SECONDS / duration() : 0),
      valueText: (ratio) => `${formatTime(ratio * duration())} of ${formatTime(duration())}`,
    });

    this.volumeSlider = attachSlider(volumeBar, {
      label: "Volume",
      onInput: (ratio) => playerEngine.setVolume(ratio, { persist: false }),
      onCommit: (ratio) => playerEngine.setVolume(ratio),
      step: () => VOLUME_STEP,
      valueText: (ratio) => `${Math.round(ratio * 100)}%`,
    });
    this.volumeSlider.setValue(playerEngine.currentState.volume);
    this.progressSlider.setValue(0);
  }

  private handleToggleLike(): void {
    const track = playerEngine.currentTrack;
    if (!track) return;
    likes.toggle(track);
  }

  private updateLikeButton(isLiked: boolean): void {
    if (!this.elements) return;
    this.elements.likeBtn.classList.toggle("player__btn--active", isLiked);
    this.elements.likeBtn.style.color = isLiked ? "var(--color-accent)" : "";
    this.elements.likeBtn.setAttribute("aria-pressed", String(isLiked));
    const label = isLiked ? "Unlike" : "Like";
    this.elements.likeBtn.setAttribute("aria-label", label);
    this.elements.likeBtn.setAttribute("title", label);
  }

  private updateTitleControl(text: string, forceReset = false): void {
    if (!this.elements) return;
    const { titleViewport, titleText } = this.elements;
    const changed = titleText.textContent !== text;
    if (changed) titleText.textContent = text;
    if (changed || forceReset) {
      syncMarquee(titleViewport, titleText, true);
    }
  }

  private updateArtistControl(
    track: Track | null,
    state: PlaybackState,
    text: string,
    forceReset = false,
  ): void {
    if (!this.elements) return;
    const { artist: artistEl, artistViewport, artistText } = this.elements;
    // A failed track offers "Try again" first, so it stays visible however narrow the line is.
    const canRetry = Boolean(state.error && track && playerEngine.canRetry);
    const shown = canRetry ? `Try again · ${text}` : text;
    const changed = artistText.textContent !== shown;
    if (changed) {
      if (canRetry) {
        artistText.replaceChildren(
          el("span", { className: "player__retry", text: "Try again" }),
          document.createTextNode(` · ${text}`),
        );
      } else {
        artistText.textContent = text;
      }
    }
    const canOpen = Boolean(
      track && !state.error && !state.isAd && state.status !== "loading" && track.artist.trim(),
    );
    const disabled = !canOpen && !canRetry;
    if (artistEl.hasAttribute("disabled") !== disabled) artistEl.toggleAttribute("disabled", disabled);
    if (canRetry) {
      setAttr(artistEl, "title", `${text} Click to try again.`);
      setAttr(artistEl, "aria-label", `${text} Try again`);
    } else if (canOpen && track) {
      setAttr(artistEl, "title", `Open artist: ${track.artist}`);
      setAttr(artistEl, "aria-label", `Open artist ${track.artist}`);
    } else {
      removeAttr(artistEl, "title");
      removeAttr(artistEl, "aria-label");
    }
    if (changed || forceReset) {
      syncMarquee(artistViewport, artistText, true);
    }
  }

  private applyTrackDisplay(track: Track | null, resetMarquee: boolean): void {
    if (!this.elements) return;

    if (track) {
      this.updateTitleControl(track.title, resetMarquee);
      this.updateArtistControl(track, playerEngine.currentState, track.artist, resetMarquee);
      this.elements.duration.textContent = formatTime(track.duration || 0);

      // Update artwork
      this.elements.artwork.innerHTML = "";
      const img = document.createElement("img");
      img.src = track.artworkUrl || "/artwork-placeholder.svg";
      img.alt = track.title;
      img.className = "player__artwork-img";
      this.elements.artwork.appendChild(img);

      // Check liked state
      this.updateLikeButton(likes.isLiked(track.id));
    } else {
      this.updateTitleControl("Nothing playing", resetMarquee);
      this.updateArtistControl(null, playerEngine.currentState, "Select a song to start listening", resetMarquee);
      this.elements.duration.textContent = formatTime(0);
      this.elements.artwork.innerHTML = "";
      this.updateLikeButton(false);
    }
  }

  private subscribeToEngine(): void {
    playerEngine.on("stateChange", (state: PlaybackState) => {
      if (!this.elements) return;
      // This runs on every report from the page (about once a second while a
      // song plays), so each write below is skipped when nothing changed.

      // Play/Pause icon
      const isPlaying = state.status === "playing";
      setMarkup(this.elements.playBtn, icon(isPlaying ? "pause" : "play"));
      setAttr(this.elements.playBtn, "aria-label", isPlaying ? "Pause" : "Play");
      setAttr(this.elements.playBtn, "title", isPlaying ? "Pause" : "Play");

      // Status line: ads, loading and errors replace the artist until they clear
      const track = state.currentTrack;
      const status = state.error
        ? state.error
        : state.isAd
          ? "Ad · your song plays after this"
          : state.status === "loading"
            ? state.offline
              ? "Waiting for the internet…"
              : "Loading…"
            : (track?.artist ?? "Select a song to start listening");
      this.updateArtistControl(track, state, status);
      this.elements.root.classList.toggle("player--ad", state.isAd);
      this.elements.root.classList.toggle("player--error", Boolean(state.error));
      // Ads must play out: no seeking or skipping until they end
      for (const btn of [this.elements.skipBackBtn, this.elements.skipFwdBtn]) {
        if (btn.hasAttribute("disabled") !== state.isAd) btn.toggleAttribute("disabled", state.isAd);
      }
      // The engine ignores seeks during an ad; a live bar showed the dragged spot anyway.
      this.progressSlider?.setEnabled(!state.isAd && Boolean(track));

      // Shuffle & Repeat state
      this.elements.shuffleBtn.classList.toggle("player__btn--active", state.shuffle);
      setAttr(this.elements.shuffleBtn, "aria-pressed", String(state.shuffle));
      const shuffleLabel = state.shuffle ? "Shuffle: On" : "Shuffle: Off";
      setAttr(this.elements.shuffleBtn, "aria-label", shuffleLabel);
      setAttr(this.elements.shuffleBtn, "title", shuffleLabel);

      const isRepeat = state.repeat !== "off";
      this.elements.repeatBtn.classList.toggle("player__btn--active", isRepeat);
      setAttr(this.elements.repeatBtn, "aria-pressed", String(isRepeat));
      const repeatLabel = state.repeat === "one" ? "Repeat: One" : state.repeat === "all" ? "Repeat: All" : "Repeat: Off";
      setMarkup(this.elements.repeatBtn, icon(state.repeat === "one" ? "repeatOne" : "repeat"));
      setAttr(this.elements.repeatBtn, "aria-label", repeatLabel);
      setAttr(this.elements.repeatBtn, "title", repeatLabel);

      // Volume slider & icon
      const vol = state.isMuted ? 0 : state.volume;
      this.volumeSlider?.setValue(vol);
      const volIcon = vol > 0.5 ? "volumeHigh" : vol > 0 ? "volumeLow" : "volumeMute";
      setMarkup(this.elements.volumeBtn, icon(volIcon));
      const isMuted = state.isMuted || state.volume === 0;
      const volLabel = isMuted ? "Unmute" : "Mute";
      setAttr(this.elements.volumeBtn, "aria-label", volLabel);
      setAttr(this.elements.volumeBtn, "title", volLabel);
    });

    playerEngine.on("trackChange", (track: Track | null) => {
      this.hideHint();
      this.applyTrackDisplay(track, true);
    });

    playerEngine.on("queueEnd", ({ autoplay }) => {
      this.showQueueEndHint(autoplay ? "Pick a song to start" : "Autoplay is off");
    });

    likes.on("syncFailed", ({ isLiked }) => {
      if (!this.elements) return;
      this.showHint(
        this.elements.likeBtn,
        "heart",
        "Couldn't reach YouTube Music",
        isLiked ? "The song wasn't liked" : "The song is still liked",
      );
    });

    likes.on("change", (changes) => {
      const current = changes.find((change) => change.trackId === playerEngine.currentTrack?.id);
      if (current) this.updateLikeButton(current.isLiked);
    });

    playerEngine.on("timeUpdate", ({ currentTime, duration }) => {
      if (!this.elements || this.progressSlider?.dragging) return;
      // The label changes once a second and the bar moves a pixel or two. Drawing
      // the engine's in-between ticks redraws the transparent window for nothing.
      const second = Math.floor(currentTime);
      if (second === this.shownProgress.second && duration === this.shownProgress.duration) return;
      this.shownProgress = { second, duration };

      this.elements.currentTime.textContent = formatTime(currentTime);
      if (duration > 0) {
        this.elements.duration.textContent = formatTime(duration);
        this.progressSlider?.setValue(currentTime / duration);
      } else {
        // A song whose length is not known yet: start the bar empty rather than
        // leaving it where the previous song was.
        this.progressSlider?.setValue(0);
      }
    });
  }

  private subscribeToRouter(): void {
    const updateRoute = (path: string) => {
      if (!this.elements) return;
      const isNowPlaying = path === "/now-playing";
      const label = isNowPlaying ? "Close Lyrics" : "Lyrics";
      this.elements.lyricsBtn.setAttribute("aria-label", label);
      this.elements.lyricsBtn.setAttribute("title", label);
      this.elements.lyricsBtn.setAttribute("aria-pressed", String(isNowPlaying));
      this.elements.lyricsBtn.classList.toggle("player__extra-btn--active", isNowPlaying);
    };

    router.onNavigate(updateRoute);
    requestAnimationFrame(() => updateRoute(router.current));
  }

  private subscribeToAudioDevices(): void {
    this.closeDeviceMenu?.();
    this.stopAudioDevices?.();

    const syncDeviceButton = () => {
      if (!this.elements) return;
      const active = audioDevices.activeDevice;
      const snap = audioDevices.snapshot;
      const isCustom = snap.selectedDeviceId !== null;
      const kind = formatDeviceKind(active);
      const label = isCustom
        ? `Audio output: ${active.name} (${kind})`
        : `Audio output: System Default — ${active.name} (${kind})`;
      this.elements.deviceBtn.innerHTML = icon(audioDevices.activeIcon);
      this.elements.deviceBtn.setAttribute("aria-label", label);
      this.elements.deviceBtn.setAttribute("title", label);
      this.elements.deviceBtn.classList.toggle("player__extra-btn--active", isCustom);
    };

    syncDeviceButton();
    this.stopAudioDevices = audioDevices.on("change", syncDeviceButton);
    void audioDevices.init();
  }

  private openAudioDeviceMenu(): void {
    if (!this.elements) return;
    const anchor = this.elements.deviceBtn;
    this.closeDeviceMenu?.();

    const menu = el("div", {
      className: "audio-device-menu",
      attrs: { role: "menu", "aria-label": "Sonora audio output device" },
    });

    const renderItems = () => {
      const snap = audioDevices.snapshot;
      const def = audioDevices.defaultDevice;
      const status = snap.error
        ? [el("p", { className: "audio-device-menu__error", text: snap.error, attrs: { role: "alert" } })]
        : [];

      const defaultActive = snap.selectedDeviceId === null;
      const defaultItem = el("button", {
        className: `audio-device-menu__item${defaultActive ? " is-active" : ""}`,
        attrs: {
          type: "button",
          role: "menuitemradio",
          "aria-checked": String(defaultActive),
          "data-device-id": "default",
        },
        children: [
          el("span", { className: "audio-device-menu__icon", html: icon(iconNameForDevice(def)) }),
          el("span", {
            className: "audio-device-menu__info",
            children: [
              el("span", { className: "audio-device-menu__name truncate", text: "System Default" }),
              el("span", { className: "audio-device-menu__sub truncate", text: def.name }),
            ],
          }),
          el("span", { className: "audio-device-menu__tag", text: defaultActive ? "Active" : "Auto" }),
        ],
        onClick: async () => {
          const ok = await audioDevices.select(null);
          if (ok) dismiss();
          else renderItems();
        },
      });

      const deviceItems = snap.devices.map((device) => {
        const selected = snap.selectedDeviceId === device.id;
        return el("button", {
          className: `audio-device-menu__item${selected ? " is-active" : ""}`,
          attrs: {
            type: "button",
            role: "menuitemradio",
            "aria-checked": String(selected),
            "data-device-id": device.id,
          },
          children: [
            el("span", { className: "audio-device-menu__icon", html: icon(iconNameForDevice(device)) }),
            el("span", {
              className: "audio-device-menu__info",
              children: [
                el("span", { className: "audio-device-menu__name truncate", text: device.name }),
                el("span", {
                  className: "audio-device-menu__sub truncate",
                  text: formatDeviceKind(device) + (device.isDefault ? " · Default" : ""),
                }),
              ],
            }),
            el("span", {
              className: "audio-device-menu__tag",
              text: selected ? "Active" : transportBadgeText(device.transport),
            }),
          ],
          onClick: async () => {
            const ok = await audioDevices.select(device.id);
            if (ok) dismiss();
            else renderItems();
          },
        });
      });

      menu.replaceChildren(
        el("div", {
          className: "audio-device-menu__header",
          children: [
            el("span", { className: "audio-device-menu__title", text: "Audio Output" }),
            el("span", { className: "audio-device-menu__scope", text: "Sonora app only" }),
          ],
        }),
        el("div", { className: "audio-device-menu__list", children: [defaultItem, ...deviceItems] }),
        ...status,
      );
    };

    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (target && !menu.contains(target) && !anchor.contains(target)) dismiss();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
        anchor.focus();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : (idx + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    };

    const stopDeviceRefresh = audioDevices.on("change", () => {
      if (menu.isConnected) renderItems();
    });

    const dismiss = () => {
      if (this.closeDeviceMenu !== dismiss) return;
      this.closeDeviceMenu = null;
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", dismiss);
      stopDeviceRefresh();
      anchor.setAttribute("aria-expanded", "false");
      menu.remove();
    };

    this.closeDeviceMenu = dismiss;
    renderItems();
    anchor.setAttribute("aria-expanded", "true");
    document.body.appendChild(menu);

    const rect = anchor.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      menu.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
      menu.style.bottom = `${Math.round(window.innerHeight - rect.top + 10)}px`;
    }

    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", dismiss);
    menu.querySelector<HTMLButtonElement>(".audio-device-menu__item.is-active, .audio-device-menu__item")?.focus();
    void audioDevices.refresh();
  }
}

const playerBar = new PlayerBar();

export function createPlayer(): HTMLElement {
  return playerBar.render();
}
