import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmbientVisualRenderer } from "../src/lib/visuals/ambient-renderer";

/** The OS window as Tauri reports it. Switching fullscreen takes until `settle()`. */
const os = vi.hoisted(() => ({
  fullscreen: false,
  onResized: (() => {}) as () => void,
  settle: (() => {}) as () => void,
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => true,
    isMinimized: async () => false,
    isFullscreen: async () => os.fullscreen,
    onResized: async (listener: () => void) => {
      os.onResized = listener;
      return () => {};
    },
    setFullscreen: (on: boolean) =>
      new Promise<void>((resolve) => {
        os.settle = () => {
          os.fullscreen = on;
          resolve();
        };
      }),
  }),
}));

const layout = () => document.documentElement.dataset.window;
const frameWidth = () => document.documentElement.style.getPropertyValue("--frame-w");
const settled = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("immersive Now Playing and the window layout", () => {
  let mode: typeof import("../src/lib/window-mode");

  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    sessionStorage.clear();
    os.fullscreen = false;
    mode = await import("../src/lib/window-mode");
    await mode.initWindowMode();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("drops the floating frame in the same step, without waiting for the OS", () => {
    expect(layout()).toBe("floating");
    expect(frameWidth()).not.toBe("");
    mode.setImmersiveLayout(true);
    void mode.switchFullscreen(true);
    expect(layout()).toBe("full");
    expect(frameWidth()).toBe("");
  });

  it("goes straight back to the floating window, never through the maximized layout", async () => {
    mode.setImmersiveLayout(true);
    const entering = mode.switchFullscreen(true);
    os.settle();
    await entering;
    await settled();
    expect(layout()).toBe("full");

    const seen: string[] = [];
    mode.subscribeWindowMode(({ mode: next }) => seen.push(next));
    seen.length = 0;
    mode.setImmersiveLayout(false);
    const leaving = mode.switchFullscreen(false);
    expect(layout()).toBe("floating");
    // The window resizes while the OS still says fullscreen.
    os.onResized();
    await settled();
    expect(layout()).toBe("floating");
    os.settle();
    await leaving;
    await settled();
    expect(seen).toEqual(["floating"]);
  });

  it("returns to the maximized layout when that is where it started", async () => {
    mode.setOptimisticMaximized(true);
    mode.setImmersiveLayout(true);
    const entering = mode.switchFullscreen(true);
    os.settle();
    await entering;
    mode.setImmersiveLayout(false);
    const leaving = mode.switchFullscreen(false);
    os.settle();
    await leaving;
    await settled();
    expect(layout()).toBe("full");
  });

  it("keeps the presentation whole when the OS refuses fullscreen", async () => {
    mode.setImmersiveLayout(true);
    os.onResized();
    await settled();
    expect(os.fullscreen).toBe(false);
    expect(layout()).toBe("full");
  });
});

describe("ambient background while the window changes size", () => {
  it("draws the resized canvas at once, even with the loop paused", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    const canvas = document.createElement("canvas");
    let width = 800;
    Object.defineProperty(canvas, "clientWidth", { get: () => width });
    Object.defineProperty(canvas, "clientHeight", { get: () => 600 });
    const visuals = new AmbientVisualRenderer(canvas);
    const drawArrays = vi.fn();
    Object.assign(visuals, {
      gl: { TRIANGLES: 4, viewport: vi.fn(), useProgram: vi.fn(), drawArrays },
      currentProgram: {},
    });
    visuals.pause();

    visuals.handleResize();
    expect(drawArrays).not.toHaveBeenCalled();
    width = 1900;
    visuals.handleResize();
    expect(drawArrays).toHaveBeenCalledTimes(1);
    Object.assign(visuals, { gl: null });
    visuals.destroy();
    vi.unstubAllGlobals();
  });
});
