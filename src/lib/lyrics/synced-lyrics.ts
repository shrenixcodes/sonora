/**
 * LRC parser and synchronized lyrics manager.
 *
 * Parses standard LRC format strings ([mm:ss], [mm:ss.x], [mm:ss.xx] or [mm:ss.xxx]),
 * matches current playback time to active lyrics line, and manages
 * auto-scroll without fighting user manual scrolling.
 */

import { icons } from "@/icons";
import type { LyricsLine, LyricsData } from "@/types/music";

export function parseLrc(lrcText: string, trackId = ""): LyricsData {
  const lines: LyricsLine[] = [];
  const rawLines = lrcText.split("\n");

  // Matches [mm:ss], [mm:ss.x], [mm:ss.xx] and [mm:ss.xxx]
  const timeRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Reset regex index
    timeRegex.lastIndex = 0;
    const matches = Array.from(trimmed.matchAll(timeRegex));
    if (matches.length === 0) continue;

    // Strip time tags to get text
    const text = trimmed.replace(timeRegex, "").trim();

    for (const match of matches) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      let millis = 0;
      if (match[3]) {
        millis = parseInt(match[3].padEnd(3, "0").slice(0, 3), 10);
      }
      const timeMs = minutes * 60 * 1000 + seconds * 1000 + millis;
      lines.push({ timeMs, text });
    }
  }

  // Sort chronologically
  lines.sort((a, b) => a.timeMs - b.timeMs);

  return {
    trackId,
    isSynced: lines.length > 0,
    lines,
    plainLyrics: lines.map((l) => l.text).join("\n"),
  };
}

/** Lines light up slightly before their timestamp, which reads as on time. */
const LINE_LEAD_MS = 200;
/** Dots shown for an instrumental break; they fill one after another across it. */
const PAUSE_DOTS = 3;
/** A first line starting this late gets an intro break before it, so a long intro is not a blank screen. */
const INTRO_BREAK_MIN_MS = 5000;
/** Lines fade with distance from the one playing; past this many they all look the same. */
const MAX_LINE_DISTANCE = 5;
/** From this length on, a break's dots fill slowly enough to be drawn in small steps (now-playing.css). */
const LONG_PAUSE_MS = 6000;

/** A synced line with no words, or only music notes, marks an instrumental break. */
export function isPauseLine(text: string): boolean {
  return text.replace(/[\s♪♫♬♩]/g, "") === "";
}

/**
 * Adds a break before the first line when the song plays for a while before
 * anyone sings. Returns a copy; the lyrics passed in are left as they are.
 */
export function withIntroBreak(lyrics: LyricsData): LyricsData {
  const first = lyrics.lines[0];
  if (!lyrics.isSynced || !first || first.timeMs < INTRO_BREAK_MIN_MS || isPauseLine(first.text)) return lyrics;
  return { ...lyrics, lines: [{ timeMs: 0, text: "" }, ...lyrics.lines] };
}

/**
 * How far through an instrumental break the song is, from 0 to 1. The break
 * runs until the next line starts; a break with nothing after it never fills.
 */
export function pauseProgress(lines: LyricsLine[], index: number, currentMs: number): number {
  const start = lines[index]?.timeMs ?? 0;
  const end = lines[index + 1]?.timeMs;
  if (end === undefined || end <= start) return 0;
  return Math.min(1, Math.max(0, (currentMs - start) / (end - start)));
}

function createPauseDots(): HTMLElement {
  const dots = document.createElement("span");
  dots.className = "lyrics__pause";
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < PAUSE_DOTS; i++) {
    const dot = document.createElement("span");
    dot.className = "lyrics__pause-dot";
    dot.style.setProperty("--dot", String(i));
    dots.appendChild(dot);
  }
  return dots;
}

export class LyricsController {
  private data: LyricsData | null = null;
  /** With no lyrics: still being looked up, rather than none to be found. */
  private loading = false;
  private activeIndex = -1;
  /** Timing nudge: positive shows every line this many milliseconds sooner. */
  private offsetMs = 0;
  private lastTimeSeconds: number | null = null;
  private container: HTMLElement | null = null;
  private isUserScrolling = false;
  private userScrollTimeout: number | null = null;
  private scrollLockIndicator: HTMLElement | null = null;
  private onSeekRequest?: (timeSeconds: number) => void;

  constructor(options?: { onSeekRequest?: (timeSeconds: number) => void }) {
    this.onSeekRequest = options?.onSeekRequest;
  }

  setLyrics(lyrics: LyricsData | null, { loading = false }: { loading?: boolean } = {}): void {
    this.data = lyrics && withIntroBreak(lyrics);
    this.loading = loading;
    this.activeIndex = -1;
    this.hideScrollLockIndicator();
    this.render();
  }

  bindContainer(container: HTMLElement): void {
    this.container = container;
    this.container.addEventListener("wheel", () => this.handleUserScroll(), { passive: true });
    this.container.addEventListener("touchmove", () => this.handleUserScroll(), { passive: true });
    this.render();
  }

  private handleUserScroll(): void {
    if (!this.data || !this.data.isSynced || this.data.lines.length === 0) return;
    this.isUserScrolling = true;
    this.showScrollLockIndicator();

    if (this.userScrollTimeout !== null) {
      window.clearTimeout(this.userScrollTimeout);
    }
    // Resume auto-scroll 5 seconds after user stops scrolling
    this.userScrollTimeout = window.setTimeout(() => {
      this.resumeAutoScroll();
    }, 5000);
  }

  resumeAutoScroll(): void {
    if (this.userScrollTimeout !== null) {
      window.clearTimeout(this.userScrollTimeout);
      this.userScrollTimeout = null;
    }
    this.isUserScrolling = false;
    this.hideScrollLockIndicator();
    this.scrollToActive();
  }

  private showScrollLockIndicator(): void {
    if (!this.container || this.scrollLockIndicator) return;
    const indicator = document.createElement("button");
    indicator.className = "lyrics__scroll-lock";
    indicator.type = "button";
    indicator.title = "Sync";
    indicator.innerHTML = `${icons.sync}<span class="visually-hidden">Sync to lyrics</span>`;
    indicator.addEventListener("click", (e) => {
      e.stopPropagation();
      this.resumeAutoScroll();
    });
    this.scrollLockIndicator = indicator;
    this.container.appendChild(indicator);
    this.container.classList.add("lyrics--browsing");
  }

  private hideScrollLockIndicator(): void {
    this.container?.classList.remove("lyrics--browsing");
    if (this.scrollLockIndicator) {
      this.scrollLockIndicator.remove();
      this.scrollLockIndicator = null;
    }
  }

  /** Shifts every line by `offsetMs`; positive shows lines sooner. */
  setOffset(offsetMs: number): void {
    if (offsetMs === this.offsetMs) return;
    this.offsetMs = offsetMs;
    if (this.lastTimeSeconds !== null) this.updateTime(this.lastTimeSeconds);
  }

  updateTime(currentTimeSeconds: number): void {
    this.lastTimeSeconds = currentTimeSeconds;
    if (!this.data || !this.data.isSynced || this.data.lines.length === 0) return;

    const currentMs = currentTimeSeconds * 1000 + this.offsetMs;
    const lines = this.data.lines;

    // Find the current active line
    let newIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].timeMs <= currentMs + LINE_LEAD_MS) {
        newIndex = i;
      } else {
        break;
      }
    }

    if (newIndex !== this.activeIndex) {
      this.activeIndex = newIndex;
      this.updateHighlight();
      if (!this.isUserScrolling) {
        this.scrollToActive();
      }
    }
    this.fillActivePause(currentMs);
  }

  /** Fills the dots of the break being played, in step with the song. */
  private fillActivePause(currentMs: number): void {
    if (!this.container || !this.data || this.activeIndex < 0) return;
    if (!isPauseLine(this.data.lines[this.activeIndex].text)) return;
    const active = this.container.querySelector<HTMLElement>(`.lyrics__line[data-index="${this.activeIndex}"]`);
    // The same lead as the highlight, so the last dot fills as the next line lights up.
    const progress = pauseProgress(this.data.lines, this.activeIndex, currentMs + LINE_LEAD_MS);
    active?.style.setProperty("--pause-progress", progress.toFixed(3));
  }

  private render(): void {
    if (!this.container) return;
    this.container.innerHTML = "";

    if (!this.data || this.data.lines.length === 0) {
      const empty = document.createElement("div");
      empty.className = "lyrics__empty";
      empty.classList.toggle("lyrics__empty--loading", this.loading);
      empty.textContent = this.loading ? "Loading lyrics…" : "No lyrics available for this track";
      this.container.appendChild(empty);
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "lyrics__list";
    wrapper.classList.toggle("lyrics__list--synced", this.data.isSynced);

    this.data.lines.forEach((line, index) => {
      const p = document.createElement("p");
      p.className = "lyrics__line";
      p.dataset.index = String(index);
      if (this.data?.isSynced && isPauseLine(line.text)) {
        p.classList.add("lyrics__line--pause");
        const next = this.data.lines[index + 1];
        // A break nothing follows never fills, so it has nothing to glide.
        p.classList.toggle("lyrics__line--long-pause", !next || next.timeMs - line.timeMs >= LONG_PAUSE_MS);
        const label = document.createElement("span");
        label.className = "visually-hidden";
        label.textContent = "Instrumental";
        p.append(createPauseDots(), label);
      } else {
        p.textContent = line.text || "♪";
      }

      if (this.data?.isSynced) {
        p.classList.add("lyrics__line--synced");
        p.addEventListener("click", () => {
          if (this.onSeekRequest) {
            // Seek to where the nudged line plays, so it lights up as it is sung.
            this.onSeekRequest(Math.max(0, line.timeMs - this.offsetMs) / 1000);
          }
        });
      }

      wrapper.appendChild(p);
    });

    this.container.appendChild(wrapper);
    this.updateHighlight();
  }

  private updateHighlight(): void {
    if (!this.container) return;
    const lineElements = this.container.querySelectorAll(".lyrics__line");

    const current = Math.max(0, this.activeIndex);
    lineElements.forEach((el, idx) => {
      const distance = Math.min(MAX_LINE_DISTANCE, Math.abs(idx - current));
      (el as HTMLElement).style.setProperty("--line-distance", String(distance));
      // Breaks already played stay full; ones still ahead stay empty.
      if (idx !== this.activeIndex && el.classList.contains("lyrics__line--pause")) {
        (el as HTMLElement).style.setProperty("--pause-progress", idx < this.activeIndex ? "1" : "0");
      }
      if (idx === this.activeIndex) {
        el.classList.add("lyrics__line--active");
        el.classList.remove("lyrics__line--passed");
      } else if (idx < this.activeIndex) {
        el.classList.remove("lyrics__line--active");
        el.classList.add("lyrics__line--passed");
      } else {
        el.classList.remove("lyrics__line--active");
        el.classList.remove("lyrics__line--passed");
      }
    });
  }

  private scrollToActive(): void {
    if (!this.container || this.activeIndex < 0) return;
    const activeEl = this.container.querySelector(
      `.lyrics__line[data-index="${this.activeIndex}"]`,
    ) as HTMLElement | null;

    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }

  destroy(): void {
    if (this.userScrollTimeout !== null) {
      window.clearTimeout(this.userScrollTimeout);
    }
    this.hideScrollLockIndicator();
  }
}
