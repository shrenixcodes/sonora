/**
 * Whether anyone can see Sonora's window.
 *
 * WebView2 keeps telling the page it is visible while the window is minimized,
 * so `document.hidden` alone let animations run at the screen's full rate with
 * nobody watching. The native side reports minimizing and restoring instead
 * (window_mode.rs).
 *
 * This is for drawing only. Playback carries on while the window is minimized
 * and must not depend on it.
 */

import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

let minimized = false;
const listeners = new Set<() => void>();

/** True while the window is minimized or the page is hidden. */
export function isOutOfSight(): boolean {
  return minimized || document.hidden;
}

/** Calls back whenever the window may have gone out of sight or come back. */
export function onSightChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function announce(): void {
  // Stylesheets hold their endless animations still while this is set.
  document.documentElement.toggleAttribute("data-out-of-sight", isOutOfSight());
  listeners.forEach((listener) => listener());
}

function setMinimized(next: boolean): void {
  if (minimized === next) return;
  minimized = next;
  announce();
}

document.addEventListener("visibilitychange", announce);

export function initWindowSight(): void {
  if (!isTauri()) return;
  const warn = (err: unknown) => console.warn("[window-sight] could not follow the window:", err);
  listen("sonora://minimize", () => setMinimized(true)).catch(warn);
  listen("sonora://restore", () => setMinimized(false)).catch(warn);
  // A window with the focus is never minimized, even if a restore went unreported.
  window.addEventListener("focus", () => setMinimized(false));
}
