/**
 * Client for the YouTube Music bridge (src-tauri/src/ytm.rs).
 *
 * Playback runs in the official music.youtube.com web app inside a hidden
 * window; this module sends it commands and receives its playback state.
 * Only available inside the desktop app.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { AudioEnhancementProfile, AudioQualityMode, AudioStreamInfo } from "@/types/music";

/** Audio preferences forwarded from Sonora's Settings to the YouTube Music bridge. */
export interface YtmAudioConfig {
  quality: AudioQualityMode;
  profile: AudioEnhancementProfile;
  normalizeVolume: boolean;
}

/** Mirrors `YtmState` in ytm.rs. */
export interface YtmState {
  reason: string;
  videoId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  artworkUrl: string | null;
  paused: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  /** True while YouTube plays an ad; metadata then describes the ad. */
  ad: boolean;
  /**
   * The song Sonora last asked the page for, or null once that one has ended.
   * Tells what the page said before it got to Sonora's latest song from what it
   * said after; see `wasSentTooEarly` in engine.ts.
   */
  asked?: string | null;
  /** YouTube Music's own signed-in flag. */
  signedIn: boolean;
  /** Negotiated audio stream and Web Audio DSP status. */
  audioInfo?: AudioStreamInfo | null;
}

/** Mirrors `YtmCommand` in ytm.rs. */
export type YtmCommand =
  | { action: "play" | "pause" | "toggle" | "next" | "previous" }
  | { action: "seek"; value: number }
  | { action: "volume"; value: number }
  | { action: "load"; value: string }
  /** Loads a song to start `at` seconds in. */
  | { action: "loadAt"; value: { id: string; at: number } }
  /** Lets the page's current song be heard; see "Only Sonora decides" in ytm_bridge.js. */
  | { action: "adopt"; value: string }
  | { action: "audioConfig"; value: YtmAudioConfig };

export const ytmBridge = {
  get available(): boolean {
    return isTauri();
  },

  control(command: YtmCommand): Promise<void> {
    return invoke("ytm_control", { command });
  },

  onState(handler: (state: YtmState) => void): Promise<UnlistenFn> {
    return listen<YtmState>("ytm://state", (event) => handler(event.payload));
  },

  /** Clears the YouTube Music window's sign-in and reloads it signed out. */
  signOut(): Promise<void> {
    return invoke("ytm_sign_out");
  },

  /** Shows the YouTube Music window so the user can sign in, or hides it. */
  setSignInVisible(visible: boolean): Promise<void> {
    return invoke("ytm_set_signin_visible", { visible });
  },
};
