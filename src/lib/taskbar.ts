/**
 * Like, Previous, Play/Pause, Next and Repeat under Sonora's preview on the taskbar.
 *
 * Windows draws the buttons (taskbar.rs). This tells it what they should show
 * and does what the player bar's own buttons do when one is pressed.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PlaybackState, RepeatMode } from "@/types/music";
import { likes } from "@/lib/likes";
import { playerEngine } from "@/lib/playback/engine";

/** As `TaskbarButtons` in taskbar.rs. */
export interface TaskbarButtons {
  hasTrack: boolean;
  isLiked: boolean;
  isPlaying: boolean;
  canSkip: boolean;
  repeat: RepeatMode;
}

export type TaskbarButton = "like" | "previous" | "play-pause" | "next" | "repeat";

export function taskbarButtons(state: PlaybackState, isLiked: (trackId: string) => boolean): TaskbarButtons {
  const track = state.currentTrack;
  return {
    hasTrack: track !== null,
    isLiked: track !== null && isLiked(track.id),
    isPlaying: state.status === "playing",
    // Ads must play out, as in the player bar.
    canSkip: !state.isAd,
    repeat: state.repeat,
  };
}

export function pressTaskbarButton(button: TaskbarButton): void {
  switch (button) {
    case "like": {
      const track = playerEngine.currentTrack;
      if (track) likes.toggle(track);
      break;
    }
    case "previous":
      playerEngine.previous();
      break;
    case "play-pause":
      playerEngine.togglePlay();
      break;
    case "next":
      playerEngine.next();
      break;
    case "repeat":
      playerEngine.cycleRepeat();
      break;
  }
}

export function initTaskbarButtons(): void {
  if (!isTauri()) return;
  let shown = "";
  const sync = () => {
    const buttons = taskbarButtons(playerEngine.currentState, (id) => likes.isLiked(id));
    // The engine reports about once a second while a song plays; the buttons rarely change.
    const key = JSON.stringify(buttons);
    if (key === shown) return;
    shown = key;
    invoke("set_taskbar_buttons", { buttons }).catch((err) => {
      console.warn("[taskbar] could not update the preview buttons:", err);
    });
  };
  playerEngine.on("stateChange", sync);
  playerEngine.on("trackChange", sync);
  likes.on("change", sync);
  sync();
  listen<TaskbarButton>("sonora://taskbar-button", ({ payload }) => pressTaskbarButton(payload)).catch((err) => {
    console.warn("[taskbar] could not listen for the preview buttons:", err);
  });
}
