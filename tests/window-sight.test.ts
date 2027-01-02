import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listen } = vi.hoisted(() => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

import { AmbientVisualRenderer } from "../src/lib/visuals/ambient-renderer";
import type { ArtworkPalette } from "../src/lib/visuals/color-extractor";
import { initWindowSight, isOutOfSight, onSightChange } from "../src/lib/window-sight";

initWindowSight();
/** What window_mode.rs reports: the page itself is never told it is minimized. */
const handlers = new Map(listen.mock.calls as [string, () => void][]);
const native = (event: string) => handlers.get(event)!();
const minimize = () => native("sonora://minimize");
const restore = () => native("sonora://restore");
const marked = () => document.documentElement.hasAttribute("data-out-of-sight");

describe("whether the window can be seen", () => {
  afterEach(() => {
    restore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("follows minimizing and restoring while the page still counts as visible", () => {
    expect(document.hidden).toBe(false);
    expect(isOutOfSight()).toBe(false);

    minimize();
    expect(isOutOfSight()).toBe(true);
    expect(marked()).toBe(true);

    restore();
    expect(isOutOfSight()).toBe(false);
    expect(marked()).toBe(false);
  });

  it("tells each listener once, though minimizing can be reported twice", () => {
    const seen: boolean[] = [];
    const stop = onSightChange(() => seen.push(isOutOfSight()));
    minimize();
    minimize();
    restore();
    restore();
    stop();
    minimize();
    expect(seen).toEqual([true, false]);
  });

  it("is back in sight once the window has the focus, even if no restore was reported", () => {
    minimize();
    window.dispatchEvent(new Event("focus"));
    expect(isOutOfSight()).toBe(false);
    expect(marked()).toBe(false);
  });

  describe("with the moving background on screen", () => {
    let frames = 0;
    beforeEach(() => {
      vi.useFakeTimers();
      frames = 0;
      vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
        frames += 1;
        return setTimeout(() => cb(performance.now()), 7) as unknown as number;
      });
      vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    });
    const framesIn = (ms: number) => {
      const before = frames;
      vi.advanceTimersByTime(ms);
      return frames - before;
    };

    it("draws nothing while minimized and carries on when restored", () => {
      const visuals = new AmbientVisualRenderer(document.createElement("canvas"));
      visuals.resume();
      expect(framesIn(1000)).toBeGreaterThan(10);

      minimize();
      expect(framesIn(1000)).toBe(0);

      restore();
      expect(framesIn(1000)).toBeGreaterThan(10);

      // A song that changed meanwhile: its colors are there at once, not faded in after the restore.
      const colors = (rgb: [number, number, number]) => ({ rgbDominant: rgb, rgbVibrant: rgb, rgbSecondary: rgb }) as ArtworkPalette;
      const shown = () => (visuals as unknown as { currentPalette: { vibrant: number[] } }).currentPalette.vibrant;
      visuals.setPalette(colors([255, 0, 0]));
      expect(shown()).not.toEqual([1, 0, 0]);
      minimize();
      visuals.setPalette(colors([0, 255, 0]));
      expect(shown()).toEqual([0, 1, 0]);
      restore();

      visuals.destroy();
      minimize();
      restore();
      expect(framesIn(1000)).toBe(0);
    });
  });
});
