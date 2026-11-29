import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// jsdom has no WebGL, so stand in for the liquid renderer and count contexts.
const created: FakeRenderer[] = [];
class FakeRenderer {
  canvas = document.createElement("canvas");
  disposed = false;
  warmed = 0;
  get lost() {
    return this.disposed;
  }
  setColors() {}
  resize() {}
  render() {}
  clear() {}
  warmUp() {
    this.warmed++;
  }
  dispose() {
    this.disposed = true;
    this.canvas.remove();
  }
}
vi.mock("../src/lib/visuals/goo-renderer", () => ({
  GooRenderer: {
    create: () => {
      const r = new FakeRenderer();
      created.push(r);
      return r;
    },
  },
}));

const {
  LIQUID_IDLE_MS,
  SEQUENCE_MAX_MS,
  initRestoreAnimation,
  isSymbioteAnimating,
  resetSymbioteState,
  triggerRestoreAnimation,
} = await import("../src/lib/visuals/symbiote");

function setVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

const live = () => created.filter((r) => !r.disposed);

describe("symbiote liquid memory", () => {
  beforeEach(() => {
    resetSymbioteState();
    created.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = `
      <div id="app">
        <div class="titlebar"><div class="titlebar__left"></div><div class="titlebar__right"></div></div>
        <div class="sidebar"></div>
        <div class="main"></div>
        <div class="player"><div class="player__artwork"></div></div>
      </div>`;
  });

  afterEach(() => {
    resetSymbioteState();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("frees the WebGL context a few seconds after an animation", () => {
    triggerRestoreAnimation({ force: true, mode: "natural" });
    expect(live()).toHaveLength(1);
    vi.advanceTimersByTime(SEQUENCE_MAX_MS + 100);
    expect(isSymbioteAnimating()).toBe(false);
    expect(live()).toHaveLength(1);

    vi.advanceTimersByTime(LIQUID_IDLE_MS);
    expect(live()).toHaveLength(0);
    expect(document.querySelector(".symbiote-canvas")).toBeNull();
  });

  it("keeps one warm context for back-to-back animations", () => {
    triggerRestoreAnimation({ force: true, mode: "natural" });
    vi.advanceTimersByTime(SEQUENCE_MAX_MS + 100);
    vi.advanceTimersByTime(LIQUID_IDLE_MS / 2);
    triggerRestoreAnimation({ force: true, mode: "sweep" });
    expect(created).toHaveLength(1);
    vi.advanceTimersByTime(LIQUID_IDLE_MS);
    expect(live()).toHaveLength(1);
  });

  it("warms the liquid while minimized and keeps it until the restore has played", () => {
    initRestoreAnimation();
    setVisibility("hidden");
    vi.advanceTimersByTime(10);
    expect(live()).toHaveLength(1);
    expect(live()[0].warmed).toBe(1);

    // Minimized for a long time: still ready
    vi.advanceTimersByTime(LIQUID_IDLE_MS * 10);
    expect(live()).toHaveLength(1);

    setVisibility("visible");
    expect(isSymbioteAnimating()).toBe(true);
    expect(created).toHaveLength(1);

    vi.advanceTimersByTime(SEQUENCE_MAX_MS + 100 + LIQUID_IDLE_MS);
    expect(live()).toHaveLength(0);
  });
});
