/**
 * Sonora playback engine.
 *
 * Owns the play queue and the playback state the interface shows. Audio comes
 * from the official YouTube Music web app through the bridge in ytm-bridge.ts:
 * the engine sends it commands and mirrors the state it reports. Windows media
 * keys and the media overlay are handled by that page's own media session.
 */

import type { LyricsData, PlaybackState, RepeatMode, Track } from "@/types/music";
import { EventEmitter } from "@/lib/events";
import { storage } from "@/lib/storage";
import { audioConfigFromSettings } from "@/lib/audio-quality";
import { extractPalette, type ArtworkPalette } from "@/lib/visuals/color-extractor";
import { lyricsService } from "@/lib/lyrics/providers";
import { PlayQueue } from "@/lib/playback/queue";
import { ytmBridge, type YtmAudioConfig, type YtmCommand, type YtmState } from "@/lib/playback/ytm-bridge";

export interface PlaybackEvents {
  stateChange: PlaybackState;
  trackChange: Track | null;
  timeUpdate: { currentTime: number; duration: number };
  queueChange: Track[];
  paletteChange: ArtworkPalette;
  /** Null when a song starts (see `lyricsLoading`) and when none were found for it. */
  lyricsChange: LyricsData | null;
  /** Next was pressed but nothing is left to play. */
  queueEnd: { autoplay: boolean };
}

/** The part of the bridge the engine needs; swapped for a fake in tests. */
export interface PlaybackBridge {
  readonly available: boolean;
  control(command: YtmCommand): Promise<void>;
  onState(handler: (state: YtmState) => void): Promise<unknown>;
}

const TICK_MS = 250;
/** Queue saves are batched: a run of skips writes the (up to 500 track) queue once. */
const SAVE_DELAY_MS = 1000;
/** A playing song is heard from about once a second, so this long after Pause it would have been. */
const PAUSE_ANSWER_MS = 1500;
const RESTART_THRESHOLD_S = 3;
const UNAVAILABLE_MESSAGE = "Playback works in the Sonora desktop app.";
/** A page that never reports back (unavailable video, network trouble) must not leave "Loading…" forever. */
const LOAD_TIMEOUT_MS = 15_000;
const LOAD_FAILED_MESSAGE = "YouTube Music couldn't play this song.";
/** How long that stays up before the next song starts. */
const FAILED_SKIP_MS = 3000;
/** Songs in a row that may fail before Sonora stops; by then the songs are rarely the problem. */
const MAX_FAILED_IN_A_ROW = 3;
const SEVERAL_FAILED_MESSAGE = "YouTube Music couldn't play the last three songs.";
/** Seconds into a song by which the length the page shows is surely its own. */
const LENGTH_SETTLED_S = 5;
/** Rust's refusal of an id YouTube could never have (ytm.rs). */
const INVALID_ID = /^invalid video id/;
/** Taps on next/previous arrive faster than a track can load; see `load`. */
const SKIP_SETTLE_MS = 400;

export class PlaybackEngine extends EventEmitter<PlaybackEvents> {
  private state: PlaybackState = {
    currentTrack: null,
    status: "idle",
    currentTime: 0,
    duration: 0,
    volume: 0.8,
    isMuted: false,
    shuffle: false,
    repeat: "off",
    playbackRate: 1.0,
    isAd: false,
  };

  private readonly queue = new PlayQueue();
  /** Track we asked the page to load; its first report confirms it. */
  private pendingId: string | null = null;
  /** Outgoing track IDs replaced while a new load is still settling. */
  private readonly outgoingIds = new Set<string>();
  /** Position reported last, and when, to move the progress bar smoothly between reports. */
  private lastReport = { time: 0, at: 0 };
  private ticker: number | null = null;
  private loadTimer: number | null = null;
  /** The current track's lyrics and artwork colors, for a view opened mid-song. */
  private lyrics: LyricsData | null = null;
  /** The song `lyrics` is about, or whose lyrics are being looked up. */
  private lyricsTrackId: string | null = null;
  private lyricsPending = false;
  /** Their lookup waits until the page reports how long the song is. */
  private lyricsAwaitLength = false;
  /** True when they were looked up before the song's length was known. */
  private lyricsLengthUnknown = false;
  private palette: ArtworkPalette | null = null;
  /** When the last skip was handled, and the load a run of them is still waiting to send. */
  private lastSkipAt = 0;
  private skipTimer: number | null = null;
  private saveTimer: number | null = null;
  /** Songs that failed one after another, and the skip past the last of them. */
  private failedInARow = 0;
  private failedSkipTimer: number | null = null;
  private lastSentAudioConfigKey: string | null = null;
  private isRepeatingCurrent = false;
  /** True when the page does not have currentTrack: not played since Sonora opened, or lost with a page that loaded again. */
  private needsInitialLoad = false;
  /** When Pause was last pressed, until the song is started again. */
  private pauseAskedAt: number | null = null;
  /** The song being loaded has to wait for YouTube Music itself, which is still opening. */
  private pageOpening = false;
  /** Where the song being loaded starts, until the page has got there. */
  private startsAt = 0;

  constructor(private readonly bridge: PlaybackBridge = ytmBridge) {
    super();
    const settings = storage.getSettings();
    this.state.volume = settings.volume;
    this.state.isMuted = settings.volume === 0;
    this.state.shuffle = settings.shuffle;
    this.state.repeat = settings.repeat;
    this.queue.setShuffle(settings.shuffle);
    this.restoreSavedPlayback();
    if (bridge.available) {
      bridge.onState((s) => this.handleBridgeState(s)).catch((err) => this.fail(err));
    }
    // Nobody sees the progress bar while the window is hidden or minimized.
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stopTicker();
        this.flushPlaybackState();
      } else if (this.state.status === "playing") {
        this.tick();
        this.startTicker();
      }
    });
    window.addEventListener("pagehide", () => this.flushPlaybackState());
    storage.on("settingsChange", (settings) => {
      const next = audioConfigFromSettings(settings);
      const key = JSON.stringify(next);
      if (key !== this.lastSentAudioConfigKey) {
        this.syncAudioConfig(next);
      }
    });
  }

  get currentState(): PlaybackState {
    return { ...this.state };
  }

  get currentTrack(): Track | null {
    return this.state.currentTrack;
  }

  get currentQueue(): Track[] {
    return this.queue.all;
  }

  /**
   * The current track's lyrics, or null while they are still being looked up.
   * A view that opens part-way through a song has missed the change event that
   * carried them, so it reads them from here instead of waiting for the next
   * track.
   */
  get currentLyrics(): LyricsData | null {
    return this.lyrics;
  }

  /** True while the current track's lyrics are still being looked up, rather than missing. */
  get lyricsLoading(): boolean {
    return this.lyricsPending;
  }

  /** Colors drawn from the current artwork, for a view opened mid-song. */
  get currentPalette(): ArtworkPalette | null {
    return this.palette;
  }

  /** Tracks after the current one, in the order next() will play them. */
  get upcoming(): Track[] {
    return this.queue.upcoming;
  }

  /** Whether `trackId` is already loaded in the page and active mid-playback. */
  isTrackLoaded(trackId: string): boolean {
    const current = this.currentTrack;
    const state = this.currentState;
    if (current?.id !== trackId || this.needsInitialLoad) return false;
    if (state.status === "playing" || state.status === "loading") return true;
    return state.status === "paused" && !(state.duration > 0 && state.currentTime >= state.duration);
  }

  /* ── Commands ─────────────────────────────────────────── */

  async playTrack(track: Track, newQueue?: Track[]): Promise<void> {
    if (newQueue) {
      this.queue.set(newQueue, track);
      this.emit("queueChange", this.queue.all);
    } else if (!this.queue.jumpTo(track.id)) {
      this.queue.set([track], track);
      this.emit("queueChange", this.queue.all);
    }
    this.load(track);
  }

  setQueue(tracks: Track[], startTrack?: Track): void {
    this.queue.set(tracks, startTrack);
    this.persistPlaybackState();
    this.emit("queueChange", this.queue.all);
  }

  /** The list being played; changes when it is replaced or cleared. */
  get queueId(): number {
    return this.queue.id;
  }

  /**
   * Adds the rest of a list that started playing before it finished loading.
   * Ignored if the user has since moved on to something else: the list then
   * starts with another song or, where the caller kept its `queueId`, has another id.
   */
  extendQueue(listStart: Track, more: Track[], queueId?: number): void {
    if (queueId === undefined ? this.queue.all[0]?.id !== listStart.id : queueId !== this.queue.id) return;
    this.queue.extend(more);
    this.persistPlaybackState();
    this.emit("queueChange", this.queue.all);
  }

  togglePlay(): void {
    if (!this.state.currentTrack) {
      const first = this.queue.current ?? this.queue.all[0];
      if (first) this.playTrack(first);
      return;
    }
    // The page never loaded a track that failed, so "play" would resume whatever it last had.
    if (this.needsInitialLoad || this.state.status === "error") {
      this.loadCurrentTrack();
      return;
    }
    if (this.state.status === "playing") {
      this.pause();
      return;
    }
    this.pauseAskedAt = null;
    this.send({ action: "play" });
  }

  resume(): void {
    if ((this.needsInitialLoad || this.state.status === "error") && this.state.currentTrack) {
      this.loadCurrentTrack();
      return;
    }
    this.pauseAskedAt = null;
    this.send({ action: "play" });
  }

  /** Whether the track that failed to load can be asked for again. */
  get canRetry(): boolean {
    return this.bridge.available && this.state.status === "error" && this.state.currentTrack !== null;
  }

  /** Loads the current track again after it failed to load. */
  retry(): void {
    if (this.canRetry && this.state.currentTrack) this.load(this.state.currentTrack);
  }

  pause(): void {
    this.pauseAskedAt = performance.now();
    this.send({ action: "pause" });
  }

  next(): void {
    const track = this.queue.next(this.state.repeat);
    if (track) {
      this.load(track, true);
    } else if (this.state.currentTrack && storage.getSettings().autoPlayNext) {
      // Past the end of Sonora's list, let YouTube Music continue with its own radio.
      this.send({ action: "next" });
    } else {
      this.emit("queueEnd", { autoplay: storage.getSettings().autoPlayNext });
    }
  }

  previous(): void {
    if (this.state.currentTime > RESTART_THRESHOLD_S) {
      this.seekTo(0);
      return;
    }
    const track = this.queue.previous(this.state.repeat);
    if (track) this.load(track, true);
    else this.seekTo(0);
  }

  seekTo(seconds: number): void {
    if (this.state.isAd) return; // ads play out in full
    const clamped = Math.max(0, Math.min(seconds, this.state.duration || seconds));
    this.setTime(clamped);
    // Nothing is loaded yet after a launch: the song starts from here once it is played.
    if (this.needsInitialLoad) return;
    this.send({ action: "seek", value: clamped });
  }

  /**
   * Sets the volume. A drag calls this for every movement with `persist` off,
   * so the level changes live but settings are saved once, when it settles.
   */
  setVolume(volume: number, { persist = true }: { persist?: boolean } = {}): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.state.volume = clamped;
    this.state.isMuted = clamped === 0;
    if (persist) storage.saveSettings({ volume: clamped });
    this.send({ action: "volume", value: clamped });
    this.emit("stateChange", this.currentState);
  }

  toggleMute(): void {
    // Muting sets the page's volume to zero and keeps the chosen level to restore.
    this.state.isMuted = !this.state.isMuted;
    if (!this.state.isMuted && this.state.volume === 0) {
      this.state.volume = 0.8;
      storage.saveSettings({ volume: 0.8 });
    }
    const target = this.state.isMuted ? 0 : this.state.volume;
    this.send({ action: "volume", value: target });
    this.emit("stateChange", this.currentState);
  }

  /** Starts shuffled playback from a randomly chosen track rather than locking on track 0. */
  playShuffled(tracks: Track[], random: () => number = Math.random): Promise<void> {
    if (tracks.length === 0) return Promise.resolve();
    if (!this.state.shuffle) {
      this.state.shuffle = true;
      this.queue.setShuffle(true);
      storage.saveSettings({ shuffle: true });
      this.emit("stateChange", this.currentState);
    }
    const index = Math.min(tracks.length - 1, Math.max(0, Math.floor(random() * tracks.length)));
    return this.playTrack(tracks[index], tracks);
  }

  toggleShuffle(): void {
    this.state.shuffle = !this.state.shuffle;
    this.queue.setShuffle(this.state.shuffle);
    storage.saveSettings({ shuffle: this.state.shuffle });
    this.persistPlaybackState();
    this.emit("stateChange", this.currentState);
    this.emit("queueChange", this.queue.all);
  }

  cycleRepeat(): void {
    const modes: RepeatMode[] = ["off", "all", "one"];
    this.state.repeat = modes[(modes.indexOf(this.state.repeat) + 1) % modes.length];
    storage.saveSettings({ repeat: this.state.repeat });
    this.emit("stateChange", this.currentState);
  }

  moveUpcoming(fromIndex: number, toIndex: number): void {
    if (this.queue.moveUpcoming(fromIndex, toIndex)) {
      this.persistPlaybackState();
      this.emit("queueChange", this.queue.all);
    }
  }

  clearQueue(): void {
    this.queue.clearUpcoming();
    this.persistPlaybackState();
    this.emit("queueChange", this.queue.all);
  }

  removeUpcoming(index: number): void {
    if (this.queue.removeUpcoming(index)) {
      this.persistPlaybackState();
      this.emit("queueChange", this.queue.all);
    }
  }

  playNext(track: Track): void {
    this.queue.playNext(track);
    this.persistPlaybackState();
    this.emit("queueChange", this.queue.all);
  }

  addToQueue(track: Track): void {
    this.queue.addToQueue(track);
    this.persistPlaybackState();
    this.emit("queueChange", this.queue.all);
  }

  /* ── Bridge state ─────────────────────────────────────── */

  /** Applies a report from the YouTube Music page. Public for tests. */
  handleBridgeState(report: YtmState): void {
    // Sync audio preferences on page startup/reload or first bridge contact.
    if (report.reason === "ready" || this.lastSentAudioConfigKey === null) {
      this.syncAudioConfig();
    }
    if (report.audioInfo !== undefined) {
      this.state.audioInfo = report.audioInfo;
    }
    if (report.reason === "audio") {
      this.emit("stateChange", this.currentState);
      return;
    }
    // Sign-in status only; it says nothing about playback.
    if (report.reason === "account") return;
    if (report.reason === "fresh-page") {
      this.setUpFreshPage(report);
      return;
    }
    if (report.reason === "opening") {
      this.pageOpening = true;
      return;
    }
    // Media keys and the system media controls skip through Sonora's queue.
    if (report.reason === "media-next") {
      this.next();
      return;
    }
    if (report.reason === "media-previous") {
      this.previous();
      return;
    }
    if (report.reason === "unplayable") {
      // One that arrives late says nothing about the song after it.
      if (report.videoId === this.state.currentTrack?.id && this.state.status !== "error") {
        this.failLoad(LOAD_FAILED_MESSAGE);
      }
      return;
    }
    if (report.reason === "offline") {
      this.waitForConnection(report);
      return;
    }
    if (this.isBesidesTheSong(report)) return;
    // A song the page has yet to load exists only here: an idle page says nothing about it.
    if (this.needsInitialLoad && report.paused && report.videoId !== this.state.currentTrack?.id) return;
    // Nor does a page that has loaded again, before "fresh-page" says that is what it is. Taken
    // for a pause at 0:00, this stopped the music after about every fourth reload.
    if (report.reason !== "ended" && report.paused && !report.videoId && report.asked === null) return;
    this.state.isAd = report.ad;

    if (report.reason === "ended" && !report.ad) {
      if (this.wasSentTooEarly(report)) return;
      if (this.state.repeat === "one") {
        this.reloadCurrentTrack();
      } else {
        // A finished track advances straight away; nothing is waiting to settle.
        const track = this.queue.next(this.state.repeat);
        if (track) {
          this.load(track);
        } else if (storage.getSettings().autoPlayNext) {
          this.send({ action: "next" });
        } else {
          this.stopTicker();
          this.state.status = "paused";
          this.state.error = undefined;
          if (report.duration > 0) this.state.duration = report.duration;
          this.setTime(report.currentTime > 0 ? report.currentTime : this.state.duration);
          this.emit("stateChange", this.currentState);
        }
      }
      return;
    }

    if (this.pendingId) {
      if (report.ad) {
        // Pre-roll ads play before the requested track starts; suspend load timeout while the ad plays.
        if (this.loadTimer !== null) {
          this.clearLoadTimer();
          this.sendVolume();
        }
      } else {
        // Only the video id identifies a load. Titles repeat across versions of
        // a song, and a report without an id may still describe the last one.
        if (report.videoId === this.pendingId) {
          this.pendingId = null;
          this.outgoingIds.clear();
          this.isRepeatingCurrent = false;
          this.clearLoadTimer();
          // A load can leave the page on its own saved volume; put ours back.
          this.sendVolume();
        } else if (!this.isRepeatingCurrent && report.videoId && report.title && this.pageIsOnAnotherTrack(report)) {
          this.pendingId = null;
          this.outgoingIds.clear();
          this.isRepeatingCurrent = false;
          this.clearLoadTimer();
          this.adoptTrack(report);
        } else if (this.loadTimer === null) {
          this.state.status = "loading";
          this.armLoadTimer(this.pendingId);
        }
      }
    } else if (report.videoId && !report.ad && report.title && this.pageIsOnAnotherTrack(report)) {
      if (this.state.repeat === "one") {
        this.reloadCurrentTrack();
        return;
      }
      const nextInQueue = this.queue.upcoming[0];
      if (nextInQueue) {
        if (report.videoId === nextInQueue.id) {
          this.queue.next(this.state.repeat);
          this.adoptTrack(report);
        } else {
          const track = this.queue.next(this.state.repeat);
          if (track) {
            this.load(track);
            return;
          }
        }
      } else if (storage.getSettings().autoPlayNext) {
        this.adoptTrack(report);
      } else {
        this.stopTicker();
        this.state.status = "paused";
        this.send({ action: "pause" });
        this.emit("stateChange", this.currentState);
        return;
      }
    }

    if (this.reportCorrectsCurrentTrack(report)) {
      const current = this.state.currentTrack!;
      this.setCurrent({
        ...current,
        title: report.title!,
        artist: report.artist ?? current.artist,
        artworkUrl: report.artworkUrl ?? current.artworkUrl,
        // Only a "track" report (loadedmetadata) carries a duration known to
        // belong to this video; live "time" reports can expose the length of a
        // stream YTM is crossfading into, which must not stick to the track.
        duration: report.reason === "track" && report.duration > 0 ? Math.round(report.duration) : current.duration,
      });
    }

    if (!this.pendingId || report.ad) {
      this.state.status = report.paused ? "paused" : "playing";
      this.state.error = undefined;
      this.state.offline = false;
      this.clearFailedSkipTimer();
      // It really plays, so the songs before it that failed no longer count.
      if (report.reason === "time" && !report.ad && report.currentTime > 0) this.failedInARow = 0;
      if (!report.ad && report.duration > 0) {
        // Guard against duration jumps caused by YTM's crossfade preloading the
        // next track: its video.duration briefly pollutes live time reports.
        // "track" reason (loadedmetadata) always wins — it carries the freshly
        // confirmed duration for the current video. Live "time" reports that
        // arrive once playback is past 90 % of the established duration are only
        // accepted when the change is tiny (< 3 s), which covers normal stream
        // metadata refinement but rejects a crossfade song swap.
        const established = this.state.duration;
        const delta = Math.abs(report.duration - established);
        const position = Math.max(this.state.currentTime, report.currentTime);
        const nearEnd = established > 0 && position / established > 0.9;
        if (!nearEnd || report.reason === "track" || delta < 3) {
          this.state.duration = report.duration;
        }
        // Backfill a track adopted without a trustworthy duration.
        const current = this.state.currentTrack;
        if (report.reason === "track" && current && !current.duration && report.videoId === current.id) {
          this.setCurrent({ ...current, duration: Math.round(report.duration) }, false);
        }
      }
      // The page reports zero for a moment before it has got to the start asked for.
      if (report.ad || report.duration > 0) this.startsAt = 0;
      this.setTime(report.ad ? 0 : report.currentTime || this.startsAt);
      this.findWaitingLyrics(report);
      if (report.paused) this.stopTicker();
      else this.startTicker();
    }
    this.emit("stateChange", this.currentState);
  }

  /**
   * While a song has failed or the connection is down, YouTube Music's app may
   * put on songs of its own, and the player keeps sending reports that say
   * nothing new. Only word that the song itself plays after all counts, or
   * that the user paused it while waiting.
   */
  private isBesidesTheSong(report: YtmState): boolean {
    if (this.state.status !== "error" && !this.state.offline) return false;
    if (report.videoId !== this.state.currentTrack?.id) return true;
    if (report.paused) return !(this.state.offline && report.reason === "pause");
    return !["play", "track", "time"].includes(report.reason);
  }

  /**
   * The page has just loaded and knows neither the volume nor the song. As
   * Sonora opens that is all there is to it. Later, YouTube Music has reloaded
   * its page or the user has signed in or out, and the song went with the old
   * one: it plays on from where it was, or waits there for Play if it was paused.
   */
  private setUpFreshPage(report: YtmState): void {
    this.sendVolume();
    const track = this.state.currentTrack;
    const tookTooLong = this.pageOpening && this.state.status === "error";
    this.pageOpening = false;
    if (!track || this.needsInitialLoad || (this.state.status === "error" && !tookTooLong)) return;
    // A page Sonora opened on the song has it already, unless YouTube Music dropped it on the way.
    if (report.asked === track.id && report.videoId === track.id && !tookTooLong) return;
    this.state.isAd = false;
    // Pressed while the page was gone, Pause never reached it, and nothing has been heard of the song since.
    if (this.pauseAskedAt !== null && this.lastReport.at < this.pauseAskedAt + PAUSE_ANSWER_MS) {
      this.state.status = "paused";
      this.stopTicker();
      this.setTime(this.lastReport.time);
      this.emit("stateChange", this.currentState);
    }
    if (this.state.status === "paused") this.needsInitialLoad = true;
    // The clock on screen ran on while the page was gone; the last report is where the song got to.
    else this.load(track, false, false, this.lastReport.time);
  }

  /** The connection is down: keep the song where it is. The page plays it on by itself (ytm_bridge.js). */
  private waitForConnection(report: YtmState): void {
    const track = this.state.currentTrack;
    if (!track || report.videoId !== track.id) return;
    this.clearLoadTimer();
    this.stopTicker();
    this.state.status = "loading";
    this.state.offline = true;
    this.state.error = undefined;
    if (!this.pendingId) this.setTime(report.currentTime);
    this.emit("stateChange", this.currentState);
  }

  /**
   * True when a report names a track that is neither the one showing nor the
   * one being loaded. While a load is outstanding only a "track" report counts,
   * since that is the page saying it finished loading something; anything else
   * could still be describing the song that was playing before.
   */
  private pageIsOnAnotherTrack(report: YtmState): boolean {
    if (report.videoId === this.state.currentTrack?.id) return false;
    if (this.pendingId !== null && report.videoId && this.outgoingIds.has(report.videoId)) return false;
    if (this.wasSentTooEarly(report)) return false;
    return this.pendingId === null || report.reason === "track";
  }

  /**
   * True while a song is being loaded and the page had not heard of it yet when
   * it sent this. Such a report is about what came before: the last song's end,
   * or the song YouTube Music put on after it. On a busy PC it arrives after the
   * engine has moved on. Taken as an answer it skipped the song just asked for.
   */
  private wasSentTooEarly(report: YtmState): boolean {
    return this.pendingId !== null && report.asked !== undefined && report.asked !== this.pendingId;
  }

  /**
   * YouTube Music's own title and artist are the truth for what is playing.
   * Only settled reports count: the first "play" of an ad can arrive before
   * the player marks itself as showing an ad.
   */
  private reportCorrectsCurrentTrack(report: YtmState): boolean {
    const current = this.state.currentTrack;
    return (
      !report.ad &&
      (report.reason === "track" || report.reason === "time") &&
      !!current &&
      // Without an id, only a settled report is known to be about this track.
      (report.videoId ? report.videoId === current.id : this.pendingId === null) &&
      !!report.title &&
      (report.title !== current.title || (!!report.artist && report.artist !== current.artist))
    );
  }

  /**
   * Follows a track the page started by itself. It joins the queue right after
   * the track it followed, so Previous goes back to that track and a restart
   * reopens on the song that was actually playing.
   */
  private adoptTrack(report: YtmState): void {
    const track = this.queue.all.find((t) => t.id === report.videoId) ?? {
      id: report.videoId!,
      title: report.title!,
      artist: report.artist ?? "",
      album: report.album ?? undefined,
      // See reportCorrectsCurrentTrack: only "track" reports are trusted for length.
      duration: report.reason === "track" ? Math.round(report.duration) : 0,
      artworkUrl: report.artworkUrl ?? "",
    };
    this.queue.adopt(track);
    this.setCurrent(track);
    // The page keeps a song Sonora did not choose silent until told otherwise.
    this.send({ action: "adopt", value: track.id });
  }

  /* ── Internals ────────────────────────────────────────── */

  /**
   * Starts a track. A load still takes the page a moment to act on, and taps on
   * next arrive faster than that: handing it every one of them only asks it to
   * start tracks nobody waits for. The queue and the interface move with every
   * tap, but a run of them loads once, for the track the user stops on.
   */
  private load(track: Track, fromSkip = false, repeatingCurrent = false, at = 0): void {
    const replacedId = this.state.currentTrack?.id;
    if (replacedId && replacedId !== track.id) this.outgoingIds.add(replacedId);
    this.outgoingIds.delete(track.id);
    this.needsInitialLoad = false;
    this.pauseAskedAt = null;
    this.setCurrent(track, false);
    this.state.status = "loading";
    this.state.error = undefined;
    this.state.offline = false;
    this.failedInARow = 0;
    this.clearFailedSkipTimer();
    this.state.duration = track.duration || 0;
    this.state.audioInfo = null;
    this.startsAt = at;
    this.setTime(at);
    this.emit("stateChange", this.currentState);

    if (!this.bridge.available) {
      this.fail(UNAVAILABLE_MESSAGE);
      this.lookUp(track);
      return;
    }
    this.isRepeatingCurrent = repeatingCurrent;
    this.pendingId = track.id;
    this.armLoadTimer(track.id);

    this.clearSkipTimer();
    const stillSkipping = fromSkip && Date.now() - this.lastSkipAt < SKIP_SETTLE_MS;
    if (fromSkip) this.lastSkipAt = Date.now();
    if (!stillSkipping) {
      this.send(at > 0 ? { action: "loadAt", value: { id: track.id, at } } : { action: "load", value: track.id });
      this.settleOn(track);
      return;
    }
    this.skipTimer = window.setTimeout(() => {
      this.skipTimer = null;
      // A later tap has its own load pending; this one is no longer wanted.
      if (this.pendingId !== track.id) return;
      this.send({ action: "load", value: track.id });
      this.settleOn(track);
    }, SKIP_SETTLE_MS);
  }

  /**
   * Shows a track in the interface. Cheap enough for every tap on next; pass
   * `settle` as false when the track may still be skipped past.
   */
  private setCurrent(track: Track, settle = true): void {
    this.state.currentTrack = track;
    this.persistPlaybackState();
    this.emit("trackChange", track);
    this.emit("queueChange", this.queue.all);
    if (track.id !== this.lyricsTrackId) this.startLyrics(track.id);
    if (settle) this.settleOn(track);
  }

  private persistPlaybackState(): void {
    if (this.saveTimer !== null) return;
    this.saveTimer = window.setTimeout(() => this.flushPlaybackState(), SAVE_DELAY_MS);
  }

  /** Writes the latest queue now if a save is waiting. */
  private flushPlaybackState(): void {
    if (this.saveTimer === null) return;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    storage.saveQueue(this.queue.snapshot());
    storage.saveLastTrack(this.state.currentTrack);
  }

  private restoreSavedPlayback(): void {
    const savedQueue = storage.getSavedQueue();
    const lastTrack = storage.getLastTrack();
    if (savedQueue) {
      this.queue.restore(savedQueue, lastTrack);
    } else if (lastTrack) {
      this.queue.set([lastTrack], lastTrack);
    }
    // Queues saved before autoplayed songs joined the queue can end before the
    // song that was actually playing. The saved track also carries the title
    // and length YouTube Music corrected while it played.
    if (lastTrack && this.queue.current?.id !== lastTrack.id) this.queue.adopt(lastTrack);
    const restoredTrack = lastTrack ?? this.queue.current;
    if (restoredTrack) {
      this.state.currentTrack = restoredTrack;
      this.state.status = "paused";
      this.state.duration = restoredTrack.duration || 0;
      this.needsInitialLoad = true;
    }
  }

  /**
   * The work a track only deserves once it is the one playing: its artwork is
   * fetched and read for colors, its lyrics are looked up, and it joins the
   * listening history. Tracks a run of skips passes through are never heard,
   * so doing this for each of them only cost time and filled history with
   * songs the user never played.
   */
  private settleOn(track: Track): void {
    storage.addToHistory(track);
    this.lookUp(track);
  }

  /** The words of the song before must not run on under this one until its own arrive. */
  private startLyrics(trackId: string): void {
    this.lyricsTrackId = trackId;
    this.lyrics = null;
    this.lyricsPending = true;
    this.lyricsAwaitLength = false;
    this.emit("lyricsChange", null);
  }

  /**
   * Looks up the song restored at launch, so its lyrics and colors are there
   * before it is played. It has not been played, so it stays out of the history.
   */
  lookUpRestoredTrack(): void {
    if (!this.needsInitialLoad || !this.state.currentTrack) return;
    this.startLyrics(this.state.currentTrack.id);
    this.lookUp(this.state.currentTrack);
  }

  private lookUp(track: Track): void {
    // Found without the song's length, they can be the wrong version's, and lack times: look again.
    if (this.lyrics?.trackId === track.id && (this.lyrics.isSynced || !this.lyricsLengthUnknown)) return;
    // Both arrive late. A reply for a track that has since been left behind
    // would put the wrong words and the wrong colors on screen.
    const stillCurrent = () => this.state.currentTrack?.id === track.id;
    extractPalette(track.artworkUrl).then((palette) => {
      if (!stillCurrent()) return;
      this.palette = palette;
      this.emit("paletteChange", palette);
    });
    // A song's length tells which version it is, and so whose lyrics fit. Songs
    // from Home come without one; the page reports it once they load.
    if (track.duration > 0 || !this.bridge.available || this.needsInitialLoad) this.findLyrics(track);
    else this.lyricsAwaitLength = true;
  }

  private findWaitingLyrics(report: YtmState): void {
    const track = this.state.currentTrack;
    if (!this.lyricsAwaitLength || !track || report.ad) return;
    if (track.duration > 0) this.findLyrics(track);
    // A song YouTube Music moved to by itself may never get a "track" report.
    else if (report.currentTime > LENGTH_SETTLED_S) this.findLyrics({ ...track, duration: Math.round(this.state.duration) });
  }

  private findLyrics(track: Track): void {
    this.lyricsAwaitLength = false;
    this.lyricsLengthUnknown = !(track.duration > 0);
    lyricsService.getLyrics(track).then((lyrics) => {
      if (this.state.currentTrack?.id !== track.id) return;
      this.lyrics = lyrics;
      this.lyricsPending = false;
      this.emit("lyricsChange", lyrics);
    });
  }

  private syncAudioConfig(config: YtmAudioConfig = audioConfigFromSettings(storage.getSettings())): void {
    this.lastSentAudioConfigKey = JSON.stringify(config);
    if (!this.bridge.available) return;
    this.bridge.control({ action: "audioConfig", value: config }).catch((err) => {
      console.warn("[PlaybackEngine] Could not sync audio configuration:", err);
    });
  }

  private sendVolume(): void {
    this.send({ action: "volume", value: this.state.isMuted ? 0 : this.state.volume });
  }

  private send(command: YtmCommand): void {
    if (!this.bridge.available) return;
    this.bridge.control(command).catch((err) => {
      // Only a failed load leaves nothing to play. A dropped play, seek or volume
      // command must not replace a working player with an error.
      const loading =
        command.action === "load" ? command.value : command.action === "loadAt" ? command.value.id : undefined;
      if (loading !== undefined && loading === this.pendingId) {
        if (typeof err === "string" && INVALID_ID.test(err)) this.failLoad(LOAD_FAILED_MESSAGE);
        else this.fail(err);
      } else {
        console.warn(`[PlaybackEngine] "${command.action}" command failed`, err);
      }
    });
  }

  /**
   * Loads the current song again after it failed, or for the first time into
   * this page, from where the bar is. One that had run to its end starts over.
   */
  private loadCurrentTrack(): void {
    if (!this.state.currentTrack) return;
    const { currentTime, duration } = this.state;
    const atEnd = duration > 0 && currentTime >= duration - 1;
    this.load(this.state.currentTrack, false, false, this.needsInitialLoad && !atEnd ? currentTime : 0);
  }

  private reloadCurrentTrack(): void {
    if (!this.state.currentTrack) return;
    this.load(this.state.currentTrack, false, true);
  }

  private armLoadTimer(trackId: string): void {
    this.clearLoadTimer();
    this.loadTimer = window.setTimeout(() => {
      if (this.pendingId !== trackId) return;
      // Not the song's fault; it is tried again once YouTube Music is there.
      if (this.pageOpening) this.fail(LOAD_FAILED_MESSAGE);
      else this.failLoad(LOAD_FAILED_MESSAGE);
    }, LOAD_TIMEOUT_MS);
  }

  private clearLoadTimer(): void {
    if (this.loadTimer !== null) {
      window.clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
  }

  private clearSkipTimer(): void {
    if (this.skipTimer !== null) {
      window.clearTimeout(this.skipTimer);
      this.skipTimer = null;
    }
  }

  private clearFailedSkipTimer(): void {
    if (this.failedSkipTimer !== null) {
      window.clearTimeout(this.failedSkipTimer);
      this.failedSkipTimer = null;
    }
  }

  /**
   * The current song cannot be played. Says so for a moment and moves on, so
   * one broken song does not end the music. After a few in a row it stops:
   * running through the rest of the queue would not help either. Nor does it
   * while the PC is offline.
   */
  private failLoad(message: string): void {
    this.fail(message);
    this.failedInARow += 1;
    const hasNext = this.queue.upcoming.length > 0 || (this.state.repeat === "all" && this.queue.all.length > 1);
    if (!hasNext || this.state.repeat === "one" || !navigator.onLine) return;
    if (this.failedInARow >= MAX_FAILED_IN_A_ROW) {
      this.state.error = SEVERAL_FAILED_MESSAGE;
      this.emit("stateChange", this.currentState);
      return;
    }
    this.failedSkipTimer = window.setTimeout(() => {
      this.failedSkipTimer = null;
      const next = this.queue.next(this.state.repeat);
      if (!next) return;
      const failed = this.failedInARow;
      this.load(next);
      this.failedInARow = failed;
    }, FAILED_SKIP_MS);
  }

  private fail(err: unknown): void {
    console.error("[PlaybackEngine]", err);
    this.pendingId = null;
    this.outgoingIds.clear();
    this.isRepeatingCurrent = false;
    this.clearLoadTimer();
    this.clearSkipTimer();
    this.stopTicker();
    this.state.status = "error";
    this.state.offline = false;
    this.state.error = typeof err === "string" ? err : "YouTube Music did not respond.";
    if (this.lyricsAwaitLength && this.state.currentTrack) this.findLyrics(this.state.currentTrack);
    this.emit("stateChange", this.currentState);
  }

  private setTime(seconds: number): void {
    // Cap to the established duration so the timer never visually exceeds it.
    // Without this, bridge reports from a crossfade or a stream whose metadata
    // duration is slightly under the actual video length cause the current-time
    // display to run past the total-duration label.
    const time = this.state.duration > 0 ? Math.min(seconds, this.state.duration) : seconds;
    this.state.currentTime = time;
    this.lastReport = { time, at: performance.now() };
    this.emit("timeUpdate", { currentTime: time, duration: this.state.duration });
  }

  /** The page reports about once a second; fill in between so the progress bar moves smoothly. */
  private startTicker(): void {
    if (this.ticker !== null || document.hidden) return;
    this.ticker = window.setInterval(() => this.tick(), TICK_MS);
  }

  private tick(): void {
    if (this.state.status !== "playing" || this.state.isAd) return;
    const elapsed = (performance.now() - this.lastReport.at) / 1000;
    const time = Math.min(this.lastReport.time + elapsed, this.state.duration || Infinity);
    this.state.currentTime = time;
    this.emit("timeUpdate", { currentTime: time, duration: this.state.duration });
  }

  private stopTicker(): void {
    if (this.ticker !== null) {
      window.clearInterval(this.ticker);
      this.ticker = null;
    }
  }
}

export const playerEngine = new PlaybackEngine();
