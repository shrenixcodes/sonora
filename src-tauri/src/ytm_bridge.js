// Injected into the hidden music.youtube.com window. Reports playback state to
// Sonora and exposes a small set of controls. Runs on every document load.
(() => {
  if (location.hostname !== "music.youtube.com" || window.top !== window) return;
  if (window.__sonoraBridge) return;

  // YouTube Music reloads this page by itself at times, for one when its
  // session check, every two minutes while signed in, asks for it. It would
  // then start the song in the address over, at full volume, even if Sonora is
  // paused. Leave for the start page, which plays nothing. Once that is ready
  // Sonora puts its song back (setUpFreshPage in engine.ts).
  //
  // The start page is the one Sonora opens (START_PAGE in ytm.rs); Sonora also
  // opens it in place of YouTube Music's Home, so "/" leads there.
  const START_PATH = "/moods_and_genres";
  const navigations = performance.getEntriesByType ? performance.getEntriesByType("navigation") : [];
  const hasSong = location.pathname !== "/" && location.pathname !== START_PATH;
  if (navigations.length > 0 && navigations[0].type === "reload" && hasSong) {
    HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("Leaving this page", "AbortError"));
    location.replace("/");
    return;
  }

  // While a track is playing the page keeps a beforeunload handler, so every
  // navigation raises the browser's "Leave site?" confirmation. This window is
  // hidden, so that prompt is invisible: it simply freezes the page, and the
  // music with it, until something dismisses it. Sonora only ever navigates
  // this page deliberately, so the prompt guards nothing. The bridge is
  // injected before the page's own scripts, so this listener runs first and
  // stops the handler that would ask for it.
  window.addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), true);

  // YouTube Music's service worker caches the web app for offline use and
  // handles web notifications. Sonora uses neither, and the worker keeps a
  // renderer process of its own running (15-25 MB). Registration fails here the
  // way it does in a browser that blocks service workers, which the page
  // already handles, and the worker earlier versions registered is removed.
  const workers = navigator.serviceWorker;
  if (workers) {
    try {
      workers
        .getRegistrations()
        .then((registrations) => registrations.forEach((registration) => registration.unregister()))
        .catch(() => {});
      Object.defineProperty(workers, "register", {
        configurable: true,
        value: () => Promise.reject(new DOMException("Service workers are off in Sonora", "SecurityError")),
      });
    } catch {
      // Leave the page's worker alone rather than break the bridge
    }
  }

  // With Premium, YouTube Music puts its own next song behind the one playing
  // ten seconds before the end, and the player runs straight into it. Told that
  // the player cannot do that, it waits for the end as it does without Premium.
  // Its app copies the player's functions the moment they are there, so the
  // answer is in place before the player is.
  Object.defineProperty(HTMLElement.prototype, "supportsGaplessAudio", {
    configurable: true,
    get: () => () => false,
    set() {},
  });

  const TIME_REPORT_INTERVAL_MS = 1000;
  const VIDEO_LOOKUP_INTERVAL_MS = 500;
  const ACCOUNT_LOOKUP_ATTEMPTS = 60;
  // The page updates mediaSession metadata shortly after the track switches.
  const METADATA_SETTLE_MS = 600;
  const AUDIO_CONFIG_STORAGE_KEY = "sonora:audio_config";
  const VOLUME_STORAGE_KEY = "sonora:volume";
  const MAX_TRACK_META_CACHE = 50;
  const STALL_FALLBACK_MS = 4000;
  const RECOVERY_WINDOW_MS = 8000;
  const ENGINE_RETRY_MS = 3000;
  /** What the browser adds to the name Windows gives a Bluetooth or USB device. */
  const DEVICE_NOTE = /^ \((?:Bluetooth|[0-9a-f]{4}:[0-9a-f]{4})\)$/i;

  const QUALITY_MODES = new Set(["saver", "balanced", "high", "lossless"]);
  const ENHANCEMENT_PROFILES = new Set(["off", "clarity", "warm", "bass", "vocal"]);
  const PROFILE_EQ_DB = {
    off: [0, 0, 0, 0, 0],
    clarity: [1.5, -2.8, 0.5, 1.8, 2.5],
    warm: [2.5, 0.8, 0.0, -1.8, -0.8],
    bass: [4.5, -1.5, 0.0, 0.8, 1.0],
    vocal: [-1.5, -2.0, 2.2, 2.8, 1.5],
  };

  const loadStoredVolume = () => {
    try {
      const saved = parseFloat(localStorage.getItem(VOLUME_STORAGE_KEY));
      return saved >= 0 && saved <= 1 ? saved : 1;
    } catch {
      return 1;
    }
  };

  const saveVolume = (level) => {
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(level));
    } catch {
      // Storage may be blocked in restricted contexts.
    }
  };

  let video = null;
  let lastTimeReport = 0;
  let lastLoadedVideoId = null;
  /**
   * The song Sonora last asked for, until it has ended. Every report carries
   * it: the engine's answers reach this page late when the PC is busy, and it
   * has to tell what was sent before its latest song got here from what was
   * sent after. A page that opens on a song was sent there by Sonora.
   */
  let askedVideoId = new URLSearchParams(location.search).get("v");
  let loadGeneration = 0;
  let lastAppliedGainDb = null;
  let audioGraph = null;
  let audioGraphFailed = false;
  let stallTimer = null;
  let recoveringTrack = null;
  let lastProgressTime = -1;
  /**
   * The volume Sonora last commanded. Used to detect and cancel YTM's
   * crossfade, which ramps video.volume down in the last few seconds of
   * a track without Sonora's knowledge. Kept across page loads: the page's own
   * setting is full volume, and a song can start before Sonora says otherwise.
   */
  let lastSonoraVolume = loadStoredVolume();
  const trackAudioMeta = new Map();
  const trackQualityOverride = new Map();
  /*
   * ── Only Sonora decides what is heard ─────────────────────────────────────
   * INVARIANT (regression-tested in tests/ytm-bridge.test.ts, "only the song
   * Sonora chose is ever heard"): this hidden page never makes a sound for a
   * song Sonora did not choose.
   *
   * YouTube Music runs its own autoplay. When a song ends, or earlier when it
   * crossfades, the page starts a song of its own, and loading that song
   * resets the element's mute and resumes playback. Before this guard, that
   * was heard as a second or two of a random song before Sonora's next one
   * (reported twice, fixed twice by muting on "ended" alone).
   *
   * The element's `muted` flag therefore belongs to this guard alone: Sonora
   * mutes by sending volume 0, never through `muted`, and enforceSilence()
   * re-applies the rule on every media event. The page's own writes to
   * `muted` are filtered too (see mustStaySilent), so nothing the page does can
   * turn the sound back on. Do not set `video.muted` anywhere else.
   *
   *  - allowedVideoId: the song Sonora loaded, or accepted from the page.
   *  - handoverFrom:   Sonora asked the page to pick (next/previous, or a
   *                    load the page may redirect): the first song that is not
   *                    this one becomes allowed. Undefined when no handover.
   *  - holdingAfterEnd: a song ended and Sonora has not answered yet; nothing
   *                    may sound until it does.
   */
  let allowedVideoId = null;
  let handoverFrom = undefined;
  let holdingAfterEnd = false;
  /** Commands that mean Sonora has decided what plays next, ending a hold. */
  const DECIDING_ACTIONS = new Set(["play", "toggle", "load", "next", "previous", "seek", "adopt"]);

  const normalizeAudioConfig = (raw) => {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      quality: QUALITY_MODES.has(src.quality) ? src.quality : "high",
      profile: ENHANCEMENT_PROFILES.has(src.profile) ? src.profile : "off",
      normalizeVolume: typeof src.normalizeVolume === "boolean" ? src.normalizeVolume : true,
    };
  };

  const loadStoredAudioConfig = () => {
    try {
      const saved = localStorage.getItem(AUDIO_CONFIG_STORAGE_KEY);
      return saved ? normalizeAudioConfig(JSON.parse(saved)) : normalizeAudioConfig(null);
    } catch {
      return normalizeAudioConfig(null);
    }
  };

  let audioConfig = loadStoredAudioConfig();

  const saveAudioConfig = (next) => {
    try {
      localStorage.setItem(AUDIO_CONFIG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage may be blocked in restricted contexts.
    }
  };

  const player = () => document.getElementById("movie_player");
  // The player marks itself while an ad runs; the media metadata then describes the ad.
  const isAdPlaying = () => {
    const p = player();
    return !!(p && p.classList.contains("ad-showing"));
  };

  const rememberTrackAudioMeta = (videoId, meta) => {
    if (!videoId || !meta) return;
    if (trackAudioMeta.has(videoId)) trackAudioMeta.delete(videoId);
    trackAudioMeta.set(videoId, meta);
    if (trackAudioMeta.size > MAX_TRACK_META_CACHE) {
      const oldest = trackAudioMeta.keys().next().value;
      if (oldest !== undefined) trackAudioMeta.delete(oldest);
    }
  };

  const parseCodecLabel = (mimeType) => {
    if (typeof mimeType !== "string") return null;
    const lower = mimeType.toLowerCase();
    if (lower.includes("opus")) return "Opus";
    if (lower.includes("mp4a.40.5")) return "HE-AAC";
    if (lower.includes("mp4a") || lower.includes("audio/mp4")) return "AAC";
    if (lower.includes("flac")) return "FLAC";
    return "Audio";
  };

  const codecFamilyOf = (format) => {
    const mime = typeof format?.mimeType === "string" ? format.mimeType.toLowerCase() : "";
    if (mime.includes("opus")) return "opus";
    if (mime.includes("mp4a") || mime.includes("audio/mp4")) return "aac";
    return "other";
  };

  const bitrateOf = (format) => {
    if (typeof format?.bitrate === "number" && Number.isFinite(format.bitrate) && format.bitrate > 0) {
      return format.bitrate;
    }
    if (
      typeof format?.averageBitrate === "number" &&
      Number.isFinite(format.averageBitrate) &&
      format.averageBitrate > 0
    ) {
      return format.averageBitrate;
    }
    return 0;
  };

  const codecRank = (format) => (codecFamilyOf(format) === "opus" ? 2 : codecFamilyOf(format) === "aac" ? 1 : 0);

  const bestPerFamily = (formats) => {
    const best = new Map();
    for (const f of formats) {
      const fam = codecFamilyOf(f);
      const prev = best.get(fam);
      if (!prev || bitrateOf(f) > bitrateOf(prev)) best.set(fam, f);
    }
    return Array.from(best.values());
  };

  // Only the audio is ever heard. Keeping the smallest picture of each video codec
  // stops the player ramping up to HD frames, while still leaving it a codec it can decode.
  const smallestVideoPerCodec = (videoFormats) => {
    const smallest = new Map();
    const pixels = (f) => Number(f?.height) || Number.MAX_SAFE_INTEGER;
    for (const f of videoFormats) {
      const mime = typeof f?.mimeType === "string" ? f.mimeType.toLowerCase() : "";
      const codec = (mime.split("codecs=")[1] || mime).replace(/["\s]/g, "").split(".")[0];
      const prev = smallest.get(codec);
      if (
        !prev ||
        pixels(f) < pixels(prev) ||
        (pixels(f) === pixels(prev) && bitrateOf(f) < bitrateOf(prev))
      ) {
        smallest.set(codec, f);
      }
    }
    return videoFormats.filter((f) => Array.from(smallest.values()).includes(f));
  };

  const selectAudioFormats = (audioFormats, requestedQuality) => {
    if (!Array.isArray(audioFormats) || audioFormats.length === 0) {
      return {
        selected: audioFormats,
        effectiveQuality: requestedQuality,
        fallbackUsed: false,
        fallbackReason: null,
      };
    }

    // Avoid AI auto-dubbed tracks whenever original audio exists.
    const nonDubbed = audioFormats.filter((f) => !f?.audioTrack || f.audioTrack.isAutoDubbed !== true);
    let candidates = nonDubbed.length > 0 ? nonDubbed : audioFormats;
    const defaultTracks = candidates.filter((f) => !f?.audioTrack || f.audioTrack.audioIsDefault !== false);
    if (defaultTracks.length > 0) candidates = defaultTracks;

    const byBestDesc = (a, b) => bitrateOf(b) - bitrateOf(a) || codecRank(b) - codecRank(a);
    const byLightest = (a, b) => bitrateOf(a) - bitrateOf(b) || codecRank(b) - codecRank(a);

    if (requestedQuality === "balanced") {
      const steppedDown = audioConfig.quality === "lossless" || audioConfig.quality === "high";
      return {
        selected: steppedDown ? candidates.slice().sort(byBestDesc) : candidates,
        effectiveQuality: "balanced",
        fallbackUsed: steppedDown,
        fallbackReason: steppedDown
          ? "Switched to best available stream without stopping playback"
          : null,
      };
    }

    if (requestedQuality === "saver") {
      const light = candidates.filter((f) => {
        const br = bitrateOf(f);
        return br >= 44000 && br <= 135000;
      });
      if (light.length > 0) {
        return {
          selected: light.slice().sort(byLightest),
          effectiveQuality: "saver",
          fallbackUsed: false,
          fallbackReason: null,
        };
      }
      const underCap = candidates.filter((f) => bitrateOf(f) > 0 && bitrateOf(f) <= 135000);
      return {
        selected: (underCap.length > 0 ? underCap : candidates).slice().sort(byLightest),
        effectiveQuality: "saver",
        fallbackUsed: false,
        fallbackReason: null,
      };
    }

    if (requestedQuality === "lossless") {
      const highTier = candidates.filter(
        (f) => f?.audioQuality === "AUDIO_QUALITY_HIGH" || bitrateOf(f) >= 192000,
      );
      if (highTier.length > 0) {
        return {
          selected: highTier.slice().sort(byBestDesc),
          effectiveQuality: "lossless",
          fallbackUsed: false,
          fallbackReason: null,
        };
      }
      const clean = candidates.filter(
        (f) => bitrateOf(f) >= 96000 && f?.audioQuality !== "AUDIO_QUALITY_LOW",
      );
      if (clean.length > 0) {
        return {
          selected: clean.slice().sort(byBestDesc),
          effectiveQuality: "high",
          fallbackUsed: true,
          fallbackReason: "Lossless stream unavailable — playing best available audio",
        };
      }
      return {
        selected: bestPerFamily(candidates).slice().sort(byBestDesc),
        effectiveQuality: "balanced",
        fallbackUsed: true,
        fallbackReason: "Lossless stream unavailable — playing best available stream",
      };
    }

    // "high": block low-bitrate ABR downgrades whenever standard/high streams exist.
    // When stepping down from a stalled/errored lossless stream, bypass the failing high tier if clean medium streams exist.
    const clean = candidates.filter(
      (f) => bitrateOf(f) >= 96000 && f?.audioQuality !== "AUDIO_QUALITY_LOW",
    );
    if (clean.length > 0) {
      const steppedFromLossless = audioConfig.quality === "lossless";
      const fallbackClean = steppedFromLossless
        ? clean.filter((f) => f?.audioQuality !== "AUDIO_QUALITY_HIGH" && bitrateOf(f) < 192000)
        : [];
      const chosen = fallbackClean.length > 0 ? fallbackClean : clean;
      return {
        selected: chosen.slice().sort(byBestDesc),
        effectiveQuality: "high",
        fallbackUsed: steppedFromLossless,
        fallbackReason: steppedFromLossless
          ? "Switched to best available quality without stopping playback"
          : null,
      };
    }
    return {
      selected: bestPerFamily(candidates).slice().sort(byBestDesc),
      effectiveQuality: "balanced",
      fallbackUsed: true,
      fallbackReason: "High-bitrate stream unavailable — playing best available stream",
    };
  };

  const inspectAndOptimizePlayerResponse = (result, mutateFormats) => {
    if (!result || typeof result !== "object") return result;
    const playerResp =
      result.playerResponse && typeof result.playerResponse === "object" ? result.playerResponse : result;
    if (!("videoDetails" in playerResp) && !("streamingData" in playerResp)) return result;

    const videoId =
      typeof playerResp?.videoDetails?.videoId === "string" ? playerResp.videoDetails.videoId : null;
    const requestedQuality = (videoId && trackQualityOverride.get(videoId)) || audioConfig.quality;
    const audioCfg = playerResp?.playerConfig?.audioConfig;
    const rawLoudness =
      typeof audioCfg?.loudnessDb === "number" && Number.isFinite(audioCfg.loudnessDb)
        ? audioCfg.loudnessDb
        : typeof audioCfg?.perceptualLoudnessDb === "number" && Number.isFinite(audioCfg.perceptualLoudnessDb)
          ? audioCfg.perceptualLoudnessDb
          : null;

    const streaming = playerResp.streamingData;
    let primaryAudio = null;
    let hasAdaptiveAudio = false;
    let effectiveQuality = requestedQuality;
    let fallbackUsed = false;
    let fallbackReason = null;

    if (streaming && Array.isArray(streaming.adaptiveFormats)) {
      const videoFormats = [];
      const audioFormats = [];
      for (const fmt of streaming.adaptiveFormats) {
        if (typeof fmt?.mimeType === "string" && fmt.mimeType.startsWith("audio/")) {
          audioFormats.push(fmt);
        } else {
          videoFormats.push(fmt);
        }
      }
      if (audioFormats.length > 0) {
        hasAdaptiveAudio = true;
        const selection = selectAudioFormats(audioFormats, requestedQuality);
        const selected = selection.selected;
        effectiveQuality = selection.effectiveQuality;
        fallbackUsed = selection.fallbackUsed;
        fallbackReason = selection.fallbackReason;
        primaryAudio =
          requestedQuality === "saver"
            ? selected[selected.length - 1] ?? selected[0]
            : selected[0];
        if (mutateFormats) {
          try {
            streaming.adaptiveFormats = [...smallestVideoPerCodec(videoFormats), ...selected];
          } catch {
            // Frozen or read-only player response objects remain intact.
          }
        }
      } else if (audioConfig.quality === "lossless" || audioConfig.quality === "high") {
        effectiveQuality = "balanced";
        fallbackUsed = true;
        fallbackReason = "Adaptive audio unavailable — playing best muxed stream";
      }
    }

    if (videoId) {
      rememberTrackAudioMeta(videoId, {
        videoId,
        loudnessDb: rawLoudness,
        hasAdaptiveAudio,
        codec: primaryAudio ? parseCodecLabel(primaryAudio.mimeType) : null,
        bitrateKbps: primaryAudio ? Math.round(bitrateOf(primaryAudio) / 1000) || null : null,
        sampleRate:
          primaryAudio && Number(primaryAudio.audioSampleRate) > 0
            ? Number(primaryAudio.audioSampleRate)
            : null,
        channels:
          primaryAudio && Number(primaryAudio.audioChannels) > 0
            ? Number(primaryAudio.audioChannels)
            : 2,
        qualityTier: typeof primaryAudio?.audioQuality === "string" ? primaryAudio.audioQuality : null,
        effectiveQuality,
        fallbackUsed,
        fallbackReason,
      });
    }

    return result;
  };

  // Wrap JSON.parse and Response.prototype.json so streamingData.adaptiveFormats
  // can be tuned before YouTube Music's player selects a stream.
  const nativeJsonParse = JSON.parse;
  JSON.parse = function (...args) {
    return inspectAndOptimizePlayerResponse(Reflect.apply(nativeJsonParse, this, args), true);
  };

  if (typeof Response !== "undefined" && Response.prototype.json) {
    const nativeResponseJson = Response.prototype.json;
    Response.prototype.json = function (...args) {
      return Reflect.apply(nativeResponseJson, this, args).then((data) =>
        inspectAndOptimizePlayerResponse(data, true),
      );
    };
  }

  // The player knows what is loaded; the address bar does not. Swapping a track
  // in place leaves the URL on the track before it, so ask the player first and
  // keep the URL as the answer for a page that has not built its player yet.
  const currentVideoId = () => {
    const p = player();
    let id = null;
    if (p) {
      if (typeof p.getVideoData === "function") {
        const data = p.getVideoData();
        id = (data && (data.video_id || data.videoId)) || null;
      }
      if (!id && typeof p.getVideoUrl === "function") {
        try {
          const url = new URL(p.getVideoUrl());
          id = url.searchParams.get("v");
        } catch {}
      }
    }
    if (!id) {
      id = new URLSearchParams(location.search).get("v");
    }
    if (!id) {
      const link = document.querySelector("ytmusic-player-bar a[href*='watch?v=']");
      if (link && link.href) {
        try {
          id = new URL(link.href).searchParams.get("v");
        } catch {}
      }
    }
    return id || lastLoadedVideoId;
  };

  /** Whether the page is on a song Sonora did not choose (see the invariant above). */
  const onForeignSong = () => {
    if (isAdPlaying()) return false;
    const id = currentVideoId();
    if (!id) return false;
    // The page's first song (before Sonora loads anything) is the session it restored.
    if (allowedVideoId === null) allowedVideoId = id;
    if (id === allowedVideoId) {
      handoverFrom = undefined;
      return false;
    }
    if (handoverFrom !== undefined && id !== handoverFrom) {
      allowedVideoId = id;
      handoverFrom = undefined;
      return false;
    }
    return true;
  };

  const shouldBeSilent = () => holdingAfterEnd || onForeignSong();

  /**
   * Media elements the page started that the bridge has not attached to yet.
   * YouTube Music sometimes moves on to its own next song in a brand-new
   * <video> element; until the bridge attaches to it, nothing else guards it.
   */
  const strayMedia = new Set();

  /** Applies the invariant to every media element; the only place `muted` is changed. */
  const enforceSilence = () => {
    const apply = (element, silent) => {
      if (element.muted !== silent) element.muted = silent;
    };
    if (video) apply(video, shouldBeSilent());
    for (const element of strayMedia) {
      if (element === video || (!element.isConnected && element.paused)) strayMedia.delete(element);
      // Sonora's song only ever plays in the element the bridge is attached to.
      else apply(element, true);
    }
  };

  // YouTube Music's app puts its own next song on when one has ended: as a rule
  // within a second, but when its list has run out it waits for more first, and
  // its pick then replaced Sonora's next song seconds after that had started.
  // Silence cannot bring that song back, so the app's picks are held here, on
  // the one function it loads songs with. When Sonora leaves the choice to
  // YouTube Music ("next"), the pick it has made is put on, or the one it makes
  // then. The app copies the player's functions the moment they are there, which
  // is why this is in place before the player is.
  const APP_LOAD = "loadVideoByPlayerVars";
  let heldPick = null;
  let mayPick = false;
  const isOwnPick = (vars) => {
    const id = vars && (vars.video_id || vars.videoId);
    if (!id || allowedVideoId === null || id === allowedVideoId || id === askedVideoId) return false;
    // A page that was opened on a song may put on another version of it.
    const opening = loadGeneration === 0 && song.videoId === null;
    return !opening;
  };
  Object.defineProperty(HTMLElement.prototype, APP_LOAD, {
    configurable: true,
    get: () => undefined,
    set(load) {
      const guarded = function (...args) {
        if (isOwnPick(args[0])) {
          if (!mayPick) {
            heldPick = holdingAfterEnd ? () => load.apply(this, args) : null;
            return undefined;
          }
          mayPick = false;
        }
        return load.apply(this, args);
      };
      const value = typeof load === "function" ? guarded : load;
      Object.defineProperty(this, APP_LOAD, { configurable: true, enumerable: true, writable: true, value });
    },
  });

  const getTrackAudioMeta = (videoId) => {
    if (!videoId) return null;
    let meta = trackAudioMeta.get(videoId) || null;
    if (!meta) {
      const p = player();
      if (p && typeof p.getPlayerResponse === "function") {
        try {
          inspectAndOptimizePlayerResponse(p.getPlayerResponse(), false);
          meta = trackAudioMeta.get(videoId) || null;
        } catch {}
      }
    }
    return meta;
  };

  // Nobody ever sees this page, but a music video still arrives as video and is
  // decoded frame by frame for a window that is never drawn. When separate
  // adaptive audio is present, hold video at its smallest picture so frames stop
  // costing GPU; for muxed-only video streams in high/lossless mode, keep a
  // higher tier so audio is never downgraded alongside 144p video.
  const applyPlayerQuality = () => {
    const p = player();
    if (!p || typeof p.setPlaybackQualityRange !== "function") return;
    const videoId = currentVideoId();
    const meta = getTrackAudioMeta(videoId);
    const activeTier = (videoId && trackQualityOverride.get(videoId)) || audioConfig.quality;
    const muxedOnly = meta && meta.hasAdaptiveAudio === false;
    if (muxedOnly && (activeTier === "high" || activeTier === "lossless")) {
      p.setPlaybackQualityRange("medium", "hd720");
    } else if (muxedOnly && trackQualityOverride.get(videoId) === "balanced") {
      p.setPlaybackQualityRange("small", "large");
    } else {
      p.setPlaybackQualityRange("tiny", "tiny");
    }
  };

  const clearStallTimer = () => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  const nextFallbackQuality = (tier) => {
    if (tier === "lossless") return "high";
    if (tier === "high") return "balanced";
    return null;
  };

  const recoverWithBestAvailableQuality = (trigger) => {
    const videoId = currentVideoId();
    if (!video || !videoId || isAdPlaying()) return false;
    const currentTier = trackQualityOverride.get(videoId) || audioConfig.quality;
    const nextTier = nextFallbackQuality(currentTier);
    if (!nextTier) return false;

    clearStallTimer();
    trackQualityOverride.set(videoId, nextTier);

    const existing = trackAudioMeta.get(videoId);
    if (existing) {
      trackAudioMeta.set(videoId, {
        ...existing,
        effectiveQuality: nextTier,
        fallbackUsed: true,
        fallbackReason:
          trigger === "error"
            ? "Lossless stream failed — switched to best available quality without stopping"
            : "Lossless stream stalled — switched to best available quality without stopping",
      });
    }

    const resumeAt = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const shouldPlay = !video.paused || trigger === "error";
    recoveringTrack = { videoId, resumeAt, shouldPlay, until: Date.now() + RECOVERY_WINDOW_MS };

    applyPlayerQuality();
    send("audio");

    const p = player();
    if (p && typeof p.loadVideoById === "function") {
      p.loadVideoById(videoId, resumeAt);
      checkLoadLater();
    } else if (video.src) {
      try {
        video.load();
        if (resumeAt > 0.5) video.currentTime = resumeAt;
        if (shouldPlay) video.play().catch(() => {});
      } catch {}
    }
    return true;
  };

  // ── Songs that cannot play, and network drops ──────────────
  // The player says at once when a song is unavailable, and Sonora skips it.
  // Without internet it stays quiet for ten seconds and then reports an error
  // of another kind, after which YouTube Music's app may start skipping
  // through songs of its own. A song that runs dry mid-way resumes by itself
  // after a short drop, but stays stuck after a longer one.
  //
  // So once a song is stuck, the bridge checks whether YouTube Music can be
  // reached at all. If not, it tells Sonora, holds the song, and plays on from
  // the same spot when the connection is back.

  /** The player's error for a failed connection; the others are about the song. */
  const CONNECTION_ERROR = 5;
  const REACH_URL = "/generate_204";
  const REACH_TIMEOUT_MS = 4000;
  /** Asked well before quality is stepped down, so a drop is usually known by then. */
  const REACH_CHECK_MS = 1500;
  const LOAD_CHECK_MS = 5000;
  /** How long a song may sit still with nothing arriving before it is loaded again. */
  const FROZEN_MS = 15000;
  const RETRY_DELAYS_MS = [2000, 3000, 5000, 10000, 15000];

  /** The song Sonora chose: where it has got to, or was asked to start. */
  const song = { videoId: null, at: 0, retried: false };
  /** Set while there is no connection: what to play on with, and whether Sonora still wants it playing. */
  let offline = null;
  let loadCheckTimer = null;

  const reachable = async () => {
    if (navigator.onLine === false) return false;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REACH_TIMEOUT_MS);
    try {
      // Any answer at all means YouTube Music was reached.
      await fetch(REACH_URL, { cache: "no-store", credentials: "omit", signal: abort.signal });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  const forgetDrop = () => {
    if (offline) clearTimeout(offline.timer);
    offline = null;
  };

  /** Sonora picked a song, or took over the one the page is on. */
  const followSong = (videoId, at) => {
    forgetDrop();
    clearTimeout(loadCheckTimer);
    song.videoId = videoId;
    song.at = at;
    song.retried = false;
  };

  /** Plays Sonora's song from where it had got to. */
  const playSongOn = () => {
    const { videoId, at } = song;
    const p = player();
    if (!videoId || !p || typeof p.loadVideoById !== "function") return;
    loadGeneration += 1;
    allowedVideoId = videoId;
    handoverFrom = undefined;
    p.loadVideoById(videoId, at);
    enforceSilence();
    checkLoadLater();
  };

  const checkConnection = async () => {
    const drop = offline;
    if (!drop) return;
    clearTimeout(drop.timer);
    const up = await reachable();
    // The song resumed by itself, or Sonora moved on, while the check was under way.
    if (offline !== drop || !drop.resume) return;
    if (up) {
      forgetDrop();
      playSongOn();
      return;
    }
    if (!drop.told) {
      drop.told = true;
      send("offline");
    }
    drop.timer = setTimeout(checkConnection, RETRY_DELAYS_MS[Math.min(drop.tries, RETRY_DELAYS_MS.length - 1)]);
    drop.tries += 1;
  };
  window.addEventListener("online", checkConnection);

  const holdForConnection = () => {
    if (offline || !song.videoId) return;
    offline = { resume: true, told: true, tries: 0, timer: null };
    clearStallTimer();
    clearTimeout(loadCheckTimer);
    recoveringTrack = null;
    // The drop was to blame, not the quality the song was playing at.
    if (trackQualityOverride.delete(song.videoId)) trackAudioMeta.delete(song.videoId);
    // A song that already plays keeps what it has buffered. One that never
    // loaded is stopped, or the page moves on to songs of its own.
    const p = player();
    if (p && typeof p.stopVideo === "function" && !(video && video.readyState > 0)) p.stopVideo();
    send("offline");
    void checkConnection();
  };

  /** A song that has not started after a few seconds: is it the connection? */
  const checkLoadLater = () => {
    clearTimeout(loadCheckTimer);
    const generation = loadGeneration;
    const waiting = () =>
      loadGeneration === generation && !offline && !isAdPlaying() && !(video && video.readyState > 0);
    loadCheckTimer = setTimeout(async () => {
      if (waiting() && !(await reachable()) && waiting()) holdForConnection();
    }, LOAD_CHECK_MS);
  };

  const onPlayerError = async (event) => {
    const code = event && typeof event === "object" ? event.data : event;
    const generation = loadGeneration;
    // Errors in songs YouTube Music picked itself are its own business.
    if (offline || isAdPlaying() || !song.videoId || currentVideoId() !== song.videoId) return;
    if (code === CONNECTION_ERROR) {
      const up = await reachable();
      if (offline || loadGeneration !== generation) return;
      if (!up) return holdForConnection();
      if (!song.retried) {
        song.retried = true;
        return playSongOn();
      }
    }
    send("unplayable");
  };

  const bufferedEnd = () => {
    try {
      return video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1) : 0;
    } catch {
      return 0;
    }
  };

  /** Where the song being watched by the stall timer ran dry. */
  let stalledAt = null;

  /** The song ran dry: find out why, and get it going again if it stays stuck. */
  const watchStall = () => {
    if (!video || video.paused || isAdPlaying() || offline) return;
    // The element keeps announcing the same stall; starting over each time would never finish.
    if (stallTimer !== null && stalledAt === video.currentTime) return;
    clearStallTimer();
    const element = video;
    const videoId = currentVideoId();
    const at = (stalledAt = element.currentTime);
    const stuck = () =>
      video === element && !offline && !element.paused && !isAdPlaying() && element.currentTime === at &&
      currentVideoId() === videoId;
    const later = (delay, next) => {
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (stuck()) next();
      }, delay);
    };

    const loadAgainIfFrozen = (had) =>
      later(FROZEN_MS, () => {
        const has = bufferedEnd();
        // Slow, but arriving: loading again would only throw it away.
        if (has > had) loadAgainIfFrozen(has);
        else if (!onForeignSong()) playSongOn();
      });

    later(REACH_CHECK_MS, () => {
      if (!onForeignSong()) {
        if (navigator.onLine === false) return holdForConnection();
        void reachable().then((up) => {
          if (!up && stuck()) holdForConnection();
        });
      }
      later(STALL_FALLBACK_MS - REACH_CHECK_MS, () => {
        if (!recoverWithBestAvailableQuality("stall")) loadAgainIfFrozen(bufferedEnd());
      });
    });
  };

  // ── Web Audio Mastering & Clarity Chain ────────────────────
  const needsDsp = () =>
    audioConfig.quality === "lossless" ||
    audioConfig.profile !== "off" ||
    audioConfig.normalizeVolume === true;

  const isSafeAudioSource = (element) => {
    if (!element) return false;
    const src = element.currentSrc || element.getAttribute("src") || "";
    if (!src) return false;
    return src.startsWith("blob:") || src.startsWith(location.origin) || Boolean(element.crossOrigin);
  };

  const setParam = (param, value, now, tc = 0.05) => {
    if (!param) return;
    if (typeof param.setTargetAtTime === "function") {
      param.setTargetAtTime(value, now, tc);
    } else {
      param.value = value;
    }
  };

  /**
   * The audio engine (AudioContext and its chain) each player element is wired
   * to. YouTube Music can swap in a new <video> at a song change, and the old
   * element's engine never stops by itself: after a night there were 45, each
   * with its own audio thread.
   *
   * An element can be wired only once, ever, so closing its engine would leave
   * it silent for good if the page brings it back. The engine of a swapped-out
   * element therefore only sleeps, and is closed once the element is gone.
   */
  const audioGraphs = new WeakMap();

  const quietly = (run) => {
    try {
      Promise.resolve(run()).catch(() => {});
    } catch {}
  };
  const closeEngine = (ctx) => {
    if (typeof ctx.close === "function" && ctx.state !== "closed") quietly(() => ctx.close());
  };
  const goneElements = typeof FinalizationRegistry === "function" ? new FinalizationRegistry(closeEngine) : null;

  const sleepEngine = (graph) => {
    if (graph.asleep || typeof graph.ctx.suspend !== "function") return;
    graph.asleep = true;
    quietly(() => graph.ctx.suspend());
  };
  const wakeEngine = (graph) => {
    // Not by state alone: an engine told to sleep a moment ago still says "running".
    if ((!graph.asleep && graph.ctx.state !== "suspended") || typeof graph.ctx.resume !== "function") return;
    graph.asleep = false;
    quietly(() => graph.ctx.resume());
  };

  /*
   * ── Output device ─────────────────────────────────────────────────────────
   * The device picked in Sonora, by the name Windows shows for it, or null to
   * play wherever Windows plays. Only this page's sound goes there: Windows'
   * own per-app setting covers every app built on WebView2, as they all play
   * through the same program. Sonora lets this page see the devices once one is
   * picked (page_output.rs).
   *
   * While that device is switched off the music plays on the default one, and
   * it goes back as soon as the device is there again.
   */
  let outputName = null;
  /** The page's own id for that device while it is connected, or "" for the default. */
  let outputId = "";
  let watchingDevices = false;
  let engineRetry = null;
  let lastEngineRestart = -Infinity;

  const findOutput = async () => {
    if (!outputName) return { id: "", outcome: "default" };
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((device) => device.kind === "audiooutput");
    if (outputs.length > 0 && !outputs.some((device) => device.label)) return { id: "", outcome: "hidden" };
    const picked = outputs.find(
      ({ label }) =>
        label === outputName || (label.startsWith(outputName) && DEVICE_NOTE.test(label.slice(outputName.length)))
    );
    return picked ? { id: picked.deviceId, outcome: "playing" } : { id: "", outcome: "waiting" };
  };

  const playOnOutput = async () => {
    const target = audioGraph ? audioGraph.ctx : video;
    if (target && typeof target.setSinkId === "function" && target.sinkId !== outputId) {
      await target.setSinkId(outputId);
    }
    if (audioGraph) wakeEngine(audioGraph);
  };

  /** One at a time, so that the device found last is the one that stays. */
  let outputWork = Promise.resolve();
  const updateOutput = () => {
    const work = async () => {
      const { id, outcome } = await findOutput();
      outputId = id;
      await playOnOutput();
      return outcome;
    };
    outputWork = outputWork.then(work, work);
    return outputWork;
  };

  /**
   * An engine stops when its device goes away or fails, and stays stopped. This
   * starts it again, on the default device if need be. Not at once each time: a
   * device that keeps failing would have it restart without end.
   */
  const restartEngine = () => {
    clearTimeout(engineRetry);
    const restart = () => {
      lastEngineRestart = Date.now();
      quietly(updateOutput);
    };
    const wait = lastEngineRestart + ENGINE_RETRY_MS - Date.now();
    if (wait > 0) engineRetry = setTimeout(restart, wait);
    else restart();
  };

  const ensureAudioGraph = (element) => {
    if (audioGraph || audioGraphFailed || !element) return audioGraph;
    if (!needsDsp() || !isSafeAudioSource(element)) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtx !== "function") return null;

    let ctx = null;
    let source = null;
    try {
      ctx = new AudioCtx(outputId ? { latencyHint: "playback", sinkId: outputId } : { latencyHint: "playback" });
      if (typeof ctx.addEventListener === "function") ctx.addEventListener("error", restartEngine);
      if (typeof ctx.createMediaElementSource !== "function") {
        audioGraphFailed = true;
        closeEngine(ctx);
        return null;
      }
      source = ctx.createMediaElementSource(element);
      const highpass = ctx.createBiquadFilter();
      highpass.type = "peaking";
      highpass.frequency.value = 26;
      highpass.Q.value = 0.707;
      highpass.gain.value = 0;

      const eqSpecs = [
        ["lowshelf", 85, 0.707],
        ["peaking", 280, 1.1],
        ["peaking", 1000, 0.9],
        ["peaking", 3600, 1.1],
        ["highshelf", 11500, 0.707],
      ];
      const eq = eqSpecs.map(([type, freq, q]) => {
        const filter = ctx.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = freq;
        filter.Q.value = q;
        filter.gain.value = 0;
        return filter;
      });

      const normGain = ctx.createGain();
      normGain.gain.value = 1;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = 0;
      limiter.knee.value = 0;
      limiter.ratio.value = 1;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;

      let prev = source;
      prev.connect(highpass);
      prev = highpass;
      for (const band of eq) {
        prev.connect(band);
        prev = band;
      }
      prev.connect(normGain);
      normGain.connect(limiter);
      limiter.connect(ctx.destination);

      audioGraph = { ctx, element, source, highpass, eq, normGain, limiter, asleep: false };
      audioGraphs.set(element, audioGraph);
      if (goneElements) goneElements.register(element, ctx);
      return audioGraph;
    } catch {
      audioGraphFailed = true;
      // Nothing plays through an engine the element was never wired to.
      if (ctx && !source) closeEngine(ctx);
      return null;
    }
  };

  const syncAudioGraph = () => {
    if (!video) return;
    const graph = ensureAudioGraph(video);
    if (!graph) {
      lastAppliedGainDb = null;
      return;
    }

    wakeEngine(graph);

    const now = typeof graph.ctx.currentTime === "number" ? graph.ctx.currentTime : 0;
    const lossless = audioConfig.quality === "lossless";
    const profile = audioConfig.profile;
    const activeDsp = lossless || profile !== "off" || audioConfig.normalizeVolume;

    if (lossless || profile !== "off") {
      graph.highpass.type = "highpass";
      setParam(graph.highpass.frequency, 26, now, 0.04);
      setParam(graph.highpass.Q, 0.707, now, 0.04);
    } else {
      graph.highpass.type = "peaking";
      setParam(graph.highpass.gain, 0, now, 0.04);
    }

    const bands =
      lossless && profile === "off"
        ? [0, 0, 0, 0, 0.8]
        : PROFILE_EQ_DB[profile] || PROFILE_EQ_DB.off;
    graph.eq.forEach((band, i) => setParam(band.gain, bands[i], now, 0.05));

    const meta = getTrackAudioMeta(currentVideoId());
    let normDb = 0;
    if (audioConfig.normalizeVolume && meta && typeof meta.loudnessDb === "number") {
      normDb = Math.max(-12, Math.min(7, -meta.loudnessDb));
    }
    const maxBoost = Math.max(0, ...bands);
    const headroomDb = activeDsp ? -maxBoost * 0.55 : 0;
    const totalGainDb = normDb + headroomDb;
    lastAppliedGainDb = activeDsp ? Math.round(totalGainDb * 10) / 10 : null;
    setParam(graph.normGain.gain, Math.pow(10, totalGainDb / 20), now, 0.06);

    if (activeDsp) {
      setParam(graph.limiter.threshold, lossless || audioConfig.normalizeVolume ? -1.5 : -1.0, now, 0.04);
      setParam(graph.limiter.knee, 6, now, 0.04);
      setParam(graph.limiter.ratio, 10, now, 0.04);
      setParam(graph.limiter.attack, 0.003, now, 0.04);
      setParam(graph.limiter.release, 0.15, now, 0.04);
    } else {
      setParam(graph.limiter.threshold, 0, now, 0.04);
      setParam(graph.limiter.knee, 0, now, 0.04);
      setParam(graph.limiter.ratio, 1, now, 0.04);
    }
  };

  const buildAudioInfo = (videoId) => {
    const meta = getTrackAudioMeta(videoId);
    const dspActive = Boolean(audioGraph && needsDsp());
    if (!meta && !dspActive) return null;

    let effectiveQuality = meta ? meta.effectiveQuality : audioConfig.quality;
    let fallbackUsed = Boolean(meta && meta.fallbackUsed);
    let fallbackReason = meta ? meta.fallbackReason : null;

    if (meta && audioConfig.quality === "lossless") {
      const hasHigh =
        meta.qualityTier === "AUDIO_QUALITY_HIGH" ||
        (typeof meta.bitrateKbps === "number" && meta.bitrateKbps >= 192);
      if (!hasHigh && meta.hasAdaptiveAudio !== false) {
        effectiveQuality =
          typeof meta.bitrateKbps === "number" && meta.bitrateKbps > 0 && meta.bitrateKbps < 96
            ? "balanced"
            : "high";
        fallbackUsed = true;
        fallbackReason =
          fallbackReason || "Lossless stream unavailable — playing best available audio";
      }
    } else if (meta && (audioConfig.quality === "balanced" || audioConfig.quality === "saver")) {
      if (!trackQualityOverride.has(videoId)) {
        effectiveQuality = audioConfig.quality;
        fallbackUsed = false;
        fallbackReason = null;
      }
    }

    return {
      codec: meta ? meta.codec : null,
      bitrateKbps: meta ? meta.bitrateKbps : null,
      sampleRate: meta ? meta.sampleRate : null,
      channels: meta ? meta.channels : null,
      qualityTier: meta ? meta.qualityTier : null,
      loudnessDb: meta ? meta.loudnessDb : null,
      dspActive,
      dspSampleRate: audioGraph && audioGraph.ctx.sampleRate ? Math.round(audioGraph.ctx.sampleRate) : null,
      normalizedGainDb: lastAppliedGainDb,
      effectiveQuality,
      fallbackUsed,
      fallbackReason,
    };
  };

  const send = (reason) => {
    const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    if (!invoke) return;

    const videoId = currentVideoId();
    const metadata = navigator.mediaSession ? navigator.mediaSession.metadata : null;
    const artwork = metadata && metadata.artwork && metadata.artwork.length
      ? metadata.artwork[metadata.artwork.length - 1].src
      : null;
    const duration = video && Number.isFinite(video.duration) ? video.duration : 0;

    invoke("ytm_report", {
      state: {
        reason,
        videoId,
        title: metadata ? metadata.title || null : null,
        artist: metadata ? metadata.artist || null : null,
        album: metadata ? metadata.album || null : null,
        artworkUrl: artwork,
        paused: video ? video.paused : true,
        currentTime: video ? video.currentTime : 0,
        duration,
        volume: video ? video.volume : 1,
        muted: video ? video.muted : false,
        ad: isAdPlaying(),
        asked: askedVideoId,
        signedIn: !!(window.ytcfg && window.ytcfg.get && window.ytcfg.get("LOGGED_IN")),
        audioInfo: buildAudioInfo(videoId),
      },
    }).catch(() => {});
  };

  // Media keys and the system media controls reach this page through
  // mediaSession, where the page's own handlers skip within YouTube Music's
  // queue. Sonora loads one track at a time, so that queue is empty and the
  // keys did nothing. Skips go to Sonora, which owns the queue, and the page
  // is kept from taking these two actions back.
  const SKIP_ACTIONS = new Map([
    ["nexttrack", "media-next"],
    ["previoustrack", "media-previous"],
  ]);
  const session = navigator.mediaSession;
  if (session && typeof session.setActionHandler === "function") {
    const setActionHandler = session.setActionHandler.bind(session);
    for (const [action, reason] of SKIP_ACTIONS) {
      try {
        setActionHandler(action, () => send(reason));
      } catch {
        // An action this browser does not support.
      }
    }
    session.setActionHandler = (action, handler) => {
      if (!SKIP_ACTIONS.has(action)) setActionHandler(action, handler);
    };
  }

  /** Elements that already have the listeners below; the page can bring an old one back. */
  const listenedElements = new WeakSet();
  const listenTo = (element) => {
    if (listenedElements.has(element)) return;
    listenedElements.add(element);
    for (const type of ["play", "pause", "seeked"]) {
      element.addEventListener(type, () => {
        if (type === "play") {
          syncAudioGraph();
        } else if (type === "pause" || type === "seeked") {
          clearStallTimer();
        }
        if (
          type === "pause" &&
          recoveringTrack &&
          Date.now() < recoveringTrack.until &&
          recoveringTrack.videoId === currentVideoId()
        ) {
          return;
        }
        send(type);
      });
    }

    // Every way the page can start, switch or unmute a song re-applies the
    // invariant first, before the song can be heard (see "Only Sonora decides").
    for (const type of ["loadstart", "loadedmetadata", "play", "playing", "timeupdate", "volumechange"]) {
      element.addEventListener(type, enforceSilence);
    }

    // Handled separately: hold the silence from the moment a song ends until
    // Sonora picks what comes next, whatever YouTube Music's autoplay starts in
    // the meantime. Any command in DECIDING_ACTIONS ends the hold. An ad ending
    // is left alone: Sonora sends nothing for it, so the song after it would
    // play muted.
    element.addEventListener("ended", () => {
      clearStallTimer();
      if (
        recoveringTrack &&
        Date.now() < recoveringTrack.until &&
        recoveringTrack.videoId === currentVideoId()
      ) {
        return;
      }
      if (video && !isAdPlaying()) {
        holdingAfterEnd = true;
        askedVideoId = null;
        enforceSilence();
        video.pause();
      }
      send("ended");
    });

    // Handled separately: YTM's crossfade ramps video.volume down in the last
    // few seconds of a track. Whenever the page changes volume to something
    // other than what Sonora last set, restore it so the fade-out is never heard.
    element.addEventListener("volumechange", () => {
      if (!isAdPlaying() && video && Math.abs(video.volume - lastSonoraVolume) > 0.015) {
        video.volume = lastSonoraVolume;
        return; // don't report the spurious change
      }
      send("volumechange");
    });
    element.addEventListener("playing", () => {
      clearStallTimer();
      if (recoveringTrack && recoveringTrack.videoId === currentVideoId()) {
        recoveringTrack = null;
      }
      send("play");
    });
    // Moved while it waits for data, a song does not say "waiting" again.
    for (const type of ["waiting", "stalled", "seeking"]) {
      element.addEventListener(type, () => {
        if (element === video) watchStall();
      });
    }
    element.addEventListener("error", () => {
      if (!isAdPlaying()) {
        recoverWithBestAvailableQuality("error");
      }
    });
    element.addEventListener("loadedmetadata", () => {
      clearStallTimer();
      if (
        recoveringTrack &&
        recoveringTrack.videoId === currentVideoId() &&
        Date.now() < recoveringTrack.until
      ) {
        if (recoveringTrack.resumeAt > 0.5 && Math.abs(element.currentTime - recoveringTrack.resumeAt) > 1.5) {
          try {
            element.currentTime = recoveringTrack.resumeAt;
          } catch {}
        }
        if (recoveringTrack.shouldPlay && element.paused) {
          element.play().catch(() => {});
        }
      }
      applyPlayerQuality();
      syncAudioGraph();
      const settleGeneration = loadGeneration;
      const settleVideoId = currentVideoId();
      send("track");
      setTimeout(() => {
        if (loadGeneration === settleGeneration && currentVideoId() === settleVideoId) {
          send("track");
        }
      }, METADATA_SETTLE_MS);
    });
    element.addEventListener("timeupdate", () => {
      if (element.currentTime !== lastProgressTime) {
        lastProgressTime = element.currentTime;
        // With data to play, so not just a seek while the song is stuck.
        if (element.readyState > 2) {
          clearStallTimer();
          if (element === video && !isAdPlaying() && !onForeignSong()) {
            followSong(currentVideoId(), element.currentTime);
          }
        }
      }
      const now = Date.now();
      if (now - lastTimeReport >= TIME_REPORT_INTERVAL_MS) {
        lastTimeReport = now;
        send("time");
      }
    });
  };

  const attach = (element) => {
    if (video === element) return;
    video = element;
    // Before anything else: building a sound engine below takes a moment, and
    // until it is done the element plays past it.
    enforceSilence();
    if (Math.abs(element.volume - lastSonoraVolume) > 0.015) element.volume = lastSonoraVolume;
    if (audioGraph) sleepEngine(audioGraph);
    audioGraph = audioGraphs.get(element) ?? null;
    audioGraphFailed = false;
    lastProgressTime = -1;
    clearStallTimer();
    listenTo(element);
    applyPlayerQuality();
    syncAudioGraph();
    quietly(playOnOutput);
    // Decide now whether this element may be heard, not at its next event.
    enforceSilence();
    send("ready");
  };

  // YouTube Music can also move on to its own next song inside the same
  // stream, with no media event at all. Its player announces the switch the
  // moment it happens; timers in this hidden page are throttled to around a
  // second, so waiting for one let the song be heard (see "Only Sonora decides").
  //
  // These events come through the player's own addEventListener, which it puts
  // on #movie_player once it has started. The element is in the page earlier,
  // with the plain DOM addEventListener that never hears them, so wait for the
  // player (getVideoData) and listen again whenever its addEventListener changes.
  const watchedPlayers = new WeakMap();
  let saidFresh = false;
  const watchPlayer = () => {
    const p = player();
    if (!p || typeof p.getVideoData !== "function" || typeof p.addEventListener !== "function") return;
    if (!saidFresh) {
      saidFresh = true;
      send("fresh-page");
    }
    if (watchedPlayers.get(p) === p.addEventListener) return;
    watchedPlayers.set(p, p.addEventListener);
    for (const type of ["onVideoDataChange", "onStateChange"]) {
      try {
        p.addEventListener(type, () => enforceSilence());
      } catch {}
    }
    try {
      p.addEventListener("onError", onPlayerError);
    } catch {}
  };

  // The app keeps looking for the <video> element to handle creation or replacement.
  const findVideo = () => {
    watchPlayer();
    if (video && video.isConnected) return;
    const element = document.querySelector("video");
    if (element && element !== video) {
      attach(element);
    }
  };
  setInterval(findVideo, VIDEO_LOOKUP_INTERVAL_MS);

  // A media element the page starts that is not the attached one is held
  // silent at once, then attached as soon as it replaces the old one. Waiting
  // for the lookup interval let up to half a second of YouTube Music's own
  // pick be heard (see "Only Sonora decides").
  const watchedMedia = new WeakSet();
  const settleMedia = () => {
    findVideo();
    enforceSilence();
  };
  const noteStrayMedia = (element) => {
    if (!(element instanceof HTMLMediaElement) || element === video || strayMedia.has(element)) return;
    strayMedia.add(element);
    if (!watchedMedia.has(element)) {
      watchedMedia.add(element);
      for (const type of ["loadstart", "play", "playing", "timeupdate", "volumechange"]) {
        element.addEventListener(type, settleMedia);
      }
    }
    settleMedia();
  };
  // YouTube Music calls play() on a new element before it is in the page, so
  // play() itself is watched, along with media starting anywhere in the page.
  // These hooks are installed once per page; a reloaded bridge only replaces
  // the handler they call.
  const MEDIA_HOOK = Symbol.for("sonora.strayMediaHook");
  if (!window[MEDIA_HOOK]) {
    const hook = { handle: null };
    window[MEDIA_HOOK] = hook;
    const notify = (element) => {
      try {
        if (hook.handle) hook.handle(element);
      } catch {}
    };
    const mediaPrototype = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
    if (mediaPrototype && typeof mediaPrototype.play === "function") {
      const originalPlay = mediaPrototype.play;
      mediaPrototype.play = function (...args) {
        // After the real play(): only then is the element no longer paused, and
        // a paused detached element counts as finished. Sound starts later, so
        // muting here still comes first.
        const started = originalPlay.apply(this, args);
        notify(this);
        return started;
      };
    }
    for (const type of ["loadstart", "play"]) {
      document.addEventListener(type, (event) => notify(event.target), true);
    }
    // At a song's end YouTube Music sets `muted = false` itself while starting
    // its own pick, then plays it. No event follows in time (one came ~300 ms
    // later in the app), so the guard could only mute again after that much was
    // heard. The page's own unmute is therefore refused while the element must
    // stay silent; enforceSilence() still decides every change of `muted`.
    const mutedProperty = mediaPrototype && Object.getOwnPropertyDescriptor(mediaPrototype, "muted");
    if (mutedProperty && mutedProperty.get && mutedProperty.set) {
      Object.defineProperty(mediaPrototype, "muted", {
        configurable: true,
        enumerable: mutedProperty.enumerable,
        get() {
          return mutedProperty.get.call(this);
        },
        set(value) {
          let muted = !!value;
          try {
            if (!muted && hook.mustStaySilent && hook.mustStaySilent(this)) muted = true;
          } catch {}
          mutedProperty.set.call(this, muted);
        },
      });
    }
  }
  window[MEDIA_HOOK].handle = noteStrayMedia;
  window[MEDIA_HOOK].mustStaySilent = (element) =>
    element === video ? shouldBeSilent() : strayMedia.has(element);

  // The <video> element may not exist until something plays, so the sign-in
  // state is reported on its own as soon as the page knows it. Without this,
  // a finished sign-in can go unnoticed and the window never closes.
  let accountChecks = 0;
  const accountLookup = setInterval(() => {
    const loggedIn = window.ytcfg && window.ytcfg.get && window.ytcfg.get("LOGGED_IN");
    if (loggedIn !== undefined || ++accountChecks >= ACCOUNT_LOOKUP_ATTEMPTS) {
      clearInterval(accountLookup);
      if (loggedIn !== undefined) send("account");
    }
  }, VIDEO_LOOKUP_INTERVAL_MS);

  const clickButton = (selector) => {
    const button = document.querySelector(selector);
    if (button) button.click();
  };

  // Seeking or skipping during an ad would cut it short, which YouTube does not allow.
  const BLOCKED_DURING_AD = new Set(["next", "previous", "seek"]);

  // ── Catalog requests ───────────────────────────────────────
  // Uses the same API and session the YouTube Music web app uses for its own
  // pages, so results match what the signed-in user sees on the site.
  const readCookie = (name) => {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? match[1] : null;
  };

  // The site signs its own API calls with this header when the user is signed in.
  const authorization = async () => {
    const sapisid = readCookie("SAPISID") || readCookie("__Secure-3PAPISID");
    if (!sapisid || !crypto.subtle) return null;
    const timestamp = Math.floor(Date.now() / 1000);
    const data = new TextEncoder().encode(timestamp + " " + sapisid + " " + location.origin);
    const digest = await crypto.subtle.digest("SHA-1", data);
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    return "SAPISIDHASH " + timestamp + "_" + hex;
  };

  const catalogRequest = async (id, request) => {
    const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    if (!invoke) return;
    const reply = (ok, body) => invoke("ytm_response", { id, ok, body }).catch(() => {});

    try {
      const context = window.ytcfg && window.ytcfg.get && window.ytcfg.get("INNERTUBE_CONTEXT");
      if (!context) return reply(false, "not-ready");

      let endpoint = "browse";
      let query = "";
      let body;
      if (request.kind === "home") {
        body = { browseId: "FEmusic_home" };
        if (request.params) body.params = String(request.params);
      } else if (request.kind === "search") {
        endpoint = "search";
        body = { query: String(request.query) };
        if (request.params) body.params = String(request.params);
      } else if (request.kind === "likedSongs") {
        body = { browseId: "FEmusic_liked_videos" };
      } else if (request.kind === "history") {
        body = { browseId: "FEmusic_history" };
      } else if (request.kind === "rate") {
        if (request.rating !== "LIKE" && request.rating !== "INDIFFERENT") {
          return reply(false, "unknown-request");
        }
        endpoint = request.rating === "LIKE" ? "like/like" : "like/removelike";
        body = { target: { videoId: String(request.videoId) } };
      } else if (request.kind === "libraryPlaylists") {
        body = { browseId: "FEmusic_liked_playlists" };
      } else if (request.kind === "libraryAlbums") {
        body = { browseId: "FEmusic_liked_albums" };
      } else if (request.kind === "libraryArtists") {
        body = { browseId: "FEmusic_library_corpus_track_artists" };
      } else if (request.kind === "explore") {
        body = { browseId: "FEmusic_explore" };
      } else if (request.kind === "accountInfo") {
        endpoint = "account/account_menu";
        body = {};
      } else if (request.kind === "playlist") {
        const id = String(request.id);
        body = { browseId: id.startsWith("VL") || id.startsWith("MPRE") ? id : "VL" + id };
      } else if (request.kind === "artist") {
        body = { browseId: String(request.id) };
      } else if (request.kind === "watchPlaylist") {
        // Mixes made for the user have no playlist page; their songs come from a watch queue.
        endpoint = "next";
        body = { playlistId: String(request.id), enablePersistentPlaylistPanel: true, isAudioOnly: true };
      } else if (request.kind === "video") {
        // Only reads the song's details; the player is not involved.
        endpoint = "next";
        body = { videoId: String(request.videoId), enablePersistentPlaylistPanel: true, isAudioOnly: true };
      } else if (request.kind === "continuation") {
        // Older list pages read the token from the URL, newer ones from the body.
        const token = encodeURIComponent(decodeURIComponent(String(request.token)));
        query = "&ctoken=" + token + "&continuation=" + token + "&type=next";
        body = { continuation: decodeURIComponent(String(request.token)) };
      } else {
        return reply(false, "unknown-request");
      }

      const headers = { "Content-Type": "application/json", "X-Goog-AuthUser": "0", "X-Origin": location.origin };
      const auth = await authorization();
      if (auth) headers.Authorization = auth;

      const response = await fetch("/youtubei/v1/" + endpoint + "?prettyPrint=false" + query, {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify(Object.assign({ context }, body)),
      });
      if (!response.ok) return reply(false, "http-" + response.status);
      reply(true, await response.text());
    } catch (err) {
      reply(false, String((err && err.message) || err));
    }
  };

  window.__sonoraBridge = Object.freeze({
    request(id, request) {
      catalogRequest(id, request);
    },
    /**
     * Plays on the output device called `name`, or on the default for null.
     * Resolves to "playing" (on it), "waiting" (until it is connected),
     * "default", or "hidden" when the browser does not tell the devices apart.
     */
    output(name) {
      outputName = typeof name === "string" && name ? name : null;
      if (outputName && !watchingDevices && navigator.mediaDevices) {
        watchingDevices = true;
        navigator.mediaDevices.addEventListener("devicechange", () => quietly(updateOutput));
      }
      return updateOutput();
    },
    /** `at` is where a loaded song starts, in seconds; it starts from the beginning without it. */
    exec(action, value, at) {
      if (BLOCKED_DURING_AD.has(action) && isAdPlaying()) {
        send("blocked-ad");
        return;
      }
      const p = player();
      if (DECIDING_ACTIONS.has(action)) holdingAfterEnd = false;
      // Resuming must never resume a song YouTube Music started on its own:
      // bring back Sonora's song instead (see "Only Sonora decides").
      const resumeChosenSong = () => {
        if (onForeignSong() && allowedVideoId && p && typeof p.loadVideoById === "function") {
          p.loadVideoById(allowedVideoId);
          return true;
        }
        return false;
      };
      switch (action) {
        case "play":
          if (offline) {
            offline.resume = true;
            offline.told = false;
            void checkConnection();
            break;
          }
          syncAudioGraph();
          if (!resumeChosenSong() && video) video.play().catch(() => send("blocked"));
          break;
        case "pause":
          // Still paused when the connection is back; Play picks it up then.
          if (offline) {
            offline.resume = false;
            clearTimeout(offline.timer);
            // A song that never started has nothing to pause, so nothing reports it.
            if (!video || video.paused) send("pause");
          }
          if (video) video.pause();
          break;
        case "toggle":
          if (video) {
            if (video.paused) {
              syncAudioGraph();
              if (!resumeChosenSong()) video.play().catch(() => send("blocked"));
            } else video.pause();
          }
          break;
        case "load":
          // Swapping the track inside the running page skips reloading the
          // whole YouTube Music app, which took seconds and dropped the audio.
          if (typeof value === "string") {
            loadGeneration += 1;
            lastLoadedVideoId = value;
            askedVideoId = value;
            heldPick = null;
            mayPick = false;
            // Only this song may sound. If the page swaps it for another id,
            // Sonora's engine adopts that one with "adopt".
            allowedVideoId = value;
            handoverFrom = undefined;
            const startAt = typeof at === "number" && at > 0 ? at : 0;
            followSong(value, startAt);
            try {
              window.history.replaceState(null, "", "/watch?v=" + encodeURIComponent(value));
            } catch {}
            if (!p || typeof p.loadVideoById !== "function") {
              send("opening");
              location.assign("/watch?v=" + encodeURIComponent(value) + (startAt ? "&t=" + Math.floor(startAt) : ""));
            } else if (startAt) p.loadVideoById(value, startAt);
            else p.loadVideoById(value);
            checkLoadLater();
          }
          break;
        case "next":
          // Sonora hands the pick to YouTube Music's autoplay. If the page has
          // already moved on to its pick (held silent since the song ended),
          // that is the song: play it rather than skip past it.
          loadGeneration += 1;
          askedVideoId = null;
          followSong(null, 0);
          if (onForeignSong()) {
            allowedVideoId = currentVideoId();
            handoverFrom = undefined;
            if (video) video.play().catch(() => send("blocked"));
            break;
          }
          handoverFrom = currentVideoId();
          if (heldPick) {
            const putOn = heldPick;
            heldPick = null;
            putOn();
            break;
          }
          mayPick = true;
          if (p && typeof p.nextVideo === "function") p.nextVideo();
          else clickButton("ytmusic-player-bar .next-button");
          break;
        case "previous":
          loadGeneration += 1;
          askedVideoId = null;
          heldPick = null;
          mayPick = true;
          followSong(null, 0);
          handoverFrom = currentVideoId();
          if (p && typeof p.previousVideo === "function") p.previousVideo();
          else clickButton("ytmusic-player-bar .previous-button");
          break;
        case "adopt":
          // Sonora accepted the song the page is on (it swapped the id Sonora
          // asked for, or autoplay picked it with Sonora's consent).
          if (typeof value === "string") {
            allowedVideoId = value;
            handoverFrom = undefined;
            followSong(value, 0);
          }
          break;
        case "seek":
          if (video && typeof value === "number") {
            video.currentTime = value;
            song.at = value;
          }
          break;
        case "volume":
          if (typeof value === "number") {
            lastSonoraVolume = value;
            saveVolume(value);
            // Keep the page's own volume slider in sync with the element.
            if (p && typeof p.setVolume === "function") p.setVolume(Math.round(value * 100));
            if (video) video.volume = value;
          }
          break;
        case "audioConfig": {
          const prevQuality = audioConfig.quality;
          audioConfig = normalizeAudioConfig(value);
          if (audioConfig.quality !== prevQuality) {
            trackQualityOverride.clear();
          }
          saveAudioConfig(audioConfig);
          applyPlayerQuality();
          syncAudioGraph();
          send("audio");
          break;
        }
      }
      // A command can end a hold or change the allowed song: apply it now
      // rather than at the page's next media event.
      enforceSilence();
    },
  });

  // Sonora asked for a song before YouTube Music was there, so ytm.rs opened the
  // page on it, always with a start time: it waits for the page, not only for itself.
  const openedForSong = askedVideoId && new URLSearchParams(location.search).has("t");
  if (openedForSong && typeof player()?.loadVideoById !== "function") send("opening");
})();
