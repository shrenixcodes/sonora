import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { enableHorizontalScroll } from "../src/components/shelves";
import {
  calculateRubberbandOffset,
  attachRubberband,
  initRubberbandUX,
} from "../src/lib/rubberband";

describe("rubberband UX", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("calculates damped elastic offset", () => {
    const step1 = calculateRubberbandOffset(10, 0, 50, 0.5) - 0;
    expect(step1).toBeGreaterThan(0);
    expect(step1).toBeLessThanOrEqual(5);

    // As offset accumulates, resistance increases so incremental step is smaller
    const step2 = calculateRubberbandOffset(10, 30, 50, 0.5) - 30;
    expect(step2).toBeLessThan(step1);
  });

  it("attaches to element, responds to boundary overscroll, and rebounds on idle", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, { axis: "vertical" });
    expect(el.classList.contains("rubberband-target")).toBe(true);

    // Overscroll top with wheel (deltaY < 0, pulling downwards)
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -25 }));
    expect(controller.offset.y).toBeGreaterThan(0);
    expect(el.classList.contains("is-stretching")).toBe(true);

    // Advance idle timer to trigger rebound
    vi.advanceTimersByTime(120);
    expect(controller.offset.y).toBe(0);
    expect(el.classList.contains("is-stretching")).toBe(false);
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // Interrupting a rebound with a new scroll clears is-rebounding immediately
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 30 }));
    expect(controller.offset.y).toBeLessThan(0);
    expect(el.classList.contains("is-rebounding")).toBe(false);
    expect(el.classList.contains("is-stretching")).toBe(true);

    vi.advanceTimersByTime(120);
    expect(controller.offset.y).toBe(0);
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // After animation timeout, rebounding class is removed
    vi.advanceTimersByTime(400);
    expect(el.classList.contains("is-rebounding")).toBe(false);

    controller.destroy();
    expect(el.classList.contains("rubberband-target")).toBe(false);
    el.remove();
  });

  it("pulls continuously while scrolling in the middle and rebounds on idle", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 200, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, { axis: "vertical", maxOffset: 12 });

    // Scrolling upwards mid-list pulls downwards (+y)
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(controller.offset.y).toBeGreaterThan(0);
    expect(controller.offset.y).toBeLessThanOrEqual(12);

    // Scrolling downwards pulls upwards (-y)
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
    expect(controller.offset.y).toBeLessThan(0);

    // Rebounds to 0 after stopping
    vi.advanceTimersByTime(120);
    expect(controller.offset.y).toBe(0);

    controller.destroy();
    el.remove();
  });

  it("stretches a shelf only past its ends, not while it scrolls in the middle", () => {
    const shelf = document.createElement("div");
    let scrollLeft = 200;
    Object.defineProperty(shelf, "scrollLeft", { get: () => scrollLeft, set: (v: number) => (scrollLeft = v) });
    Object.defineProperty(shelf, "clientWidth", { value: 400 });
    Object.defineProperty(shelf, "scrollWidth", { value: 1200 });
    document.body.appendChild(shelf);
    attachRubberband(shelf, { axis: "horizontal", maxOffset: 24, edgesOnly: true });

    shelf.dispatchEvent(new WheelEvent("wheel", { deltaX: 60 }));
    expect(shelf.classList.contains("is-stretching")).toBe(false);

    scrollLeft = 800; // at the right end
    shelf.dispatchEvent(new WheelEvent("wheel", { deltaX: 60 }));
    expect(shelf.classList.contains("is-stretching")).toBe(true);

    // Scrolling back into the middle lets it spring back at once.
    scrollLeft = 500;
    shelf.dispatchEvent(new WheelEvent("wheel", { deltaX: -60 }));
    expect(shelf.classList.contains("is-stretching")).toBe(false);
    expect(shelf.classList.contains("is-rebounding")).toBe(true);
    shelf.remove();
  });

  it("initializes across main scroll containers, avoids queue double-bounce, and syncs floating stage", () => {
    document.body.innerHTML = `
      <div id="app">
        <div class="ambient-art"></div>
        <main class="main"><div class="main__scroll-content"><div class="shelf"></div></div></main>
        <nav class="sidebar"></nav>
        <div class="queue-panel"><div class="queue-panel__list"><div class="queue-panel__list-content"></div></div></div>
      </div>
    `;

    const shelf = document.querySelector<HTMLElement>(".shelf")!;
    enableHorizontalScroll(shelf);

    initRubberbandUX(document.body);

    const app = document.querySelector<HTMLElement>("#app")!;
    const main = document.querySelector<HTMLElement>("main.main")!;
    const sidebar = document.querySelector(".sidebar");
    const queuePanel = document.querySelector<HTMLElement>(".queue-panel")!;
    const queueList = document.querySelector<HTMLElement>(".queue-panel__list")!;

    expect(main.classList.contains("rubberband-target")).toBe(true);
    expect(sidebar?.classList.contains("rubberband-target")).toBe(false);
    expect(queuePanel.classList.contains("rubberband-target")).toBe(true);
    expect(queueList.classList.contains("rubberband-target")).toBe(false);
    expect(shelf.classList.contains("rubberband-target")).toBe(true);

    // Non-overflowing shelves (e.g. wrapped grids) ignore horizontal rubberband
    Object.defineProperty(shelf, "scrollWidth", { value: 400, configurable: true });
    Object.defineProperty(shelf, "clientWidth", { value: 400, configurable: true });
    shelf.dispatchEvent(new WheelEvent("wheel", { deltaX: -30, bubbles: true }));
    expect(shelf.classList.contains("is-stretching")).toBe(false);

    // Overflowing shelves stretch horizontally even when vertical wheel is converted to horizontal scroll,
    // without stretching the outer main stage vertically.
    Object.defineProperty(shelf, "scrollWidth", { value: 900, configurable: true });
    Object.defineProperty(shelf, "clientWidth", { value: 400, configurable: true });
    shelf.scrollLeft = 0;
    const verticalWheel = new WheelEvent("wheel", { deltaY: -40, deltaX: 0, bubbles: true, cancelable: true });
    shelf.dispatchEvent(verticalWheel);
    expect(verticalWheel.defaultPrevented).toBe(true);
    expect(shelf.classList.contains("is-stretching")).toBe(true);
    expect(shelf.style.getPropertyValue("--rubberband-x")).not.toBe("");
    expect(main.classList.contains("is-stretching")).toBe(false);

    vi.advanceTimersByTime(120);
    expect(shelf.classList.contains("is-stretching")).toBe(false);
    vi.advanceTimersByTime(400);
    expect(shelf.classList.contains("is-rebounding")).toBe(false);

    // Queue list scrolling stretches only the outer .queue-panel shell (never .queue-panel__list)
    Object.defineProperty(queueList, "scrollTop", { value: 100, writable: true });
    Object.defineProperty(queueList, "clientHeight", { value: 300 });
    Object.defineProperty(queueList, "scrollHeight", { value: 800 });
    queueList.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(queuePanel.classList.contains("is-stretching")).toBe(true);
    expect(queueList.classList.contains("is-stretching")).toBe(false);

    // Main stage mirrors stretch/rebound state onto #app so floating frame moves in lockstep
    Object.defineProperty(main, "scrollTop", { value: 100, writable: true });
    Object.defineProperty(main, "clientHeight", { value: 400 });
    Object.defineProperty(main, "scrollHeight", { value: 1200 });
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    expect(app.classList.contains("is-stage-stretching")).toBe(true);
    expect(app.style.getPropertyValue("--stage-rubberband-y")).not.toBe("");

    vi.advanceTimersByTime(120);
    expect(app.classList.contains("is-stage-stretching")).toBe(false);
    expect(app.classList.contains("is-stage-rebounding")).toBe(true);

    vi.advanceTimersByTime(400);
    expect(app.classList.contains("is-stage-rebounding")).toBe(false);

    // Main stage ignores wheel rubberband when Now Playing is mounted
    const np = document.createElement("div");
    np.className = "now-playing";
    main.appendChild(np);
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(false);
    np.remove();

    // Horizontal trackpad swipes over an overflowing shelf don't bounce the outer main stage vertically
    shelf.dispatchEvent(new WheelEvent("wheel", { deltaX: 50, deltaY: 6, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(false);

    // Window morph cancels active rubberband cleanly instead of fighting transforms
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    window.dispatchEvent(new CustomEvent("sonora:window-morph", { detail: { active: true } }));
    expect(main.classList.contains("is-stretching")).toBe(false);
    expect(main.classList.contains("is-rebounding")).toBe(false);
    expect(app.classList.contains("is-stage-stretching")).toBe(false);
  });

  it("keeps rebounding until transform transitionend finishes without premature 320ms snap", () => {
    const el = document.createElement("div");
    const child = document.createElement("div");
    el.appendChild(child);
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, { axis: "vertical", maxOffset: 12 });
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    vi.advanceTimersByTime(90);
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // At 320ms (when the compositor transition may still be finishing), class must remain
    vi.advanceTimersByTime(320);
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // Child or unrelated property transitionend events are ignored
    child.dispatchEvent(Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "transform" }));
    el.dispatchEvent(Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "opacity" }));
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // Target transform transitionend completes the rebound immediately
    el.dispatchEvent(Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "transform" }));
    expect(el.classList.contains("is-rebounding")).toBe(false);

    controller.destroy();
    el.remove();
  });

  it("seeds from live transform offset when continuing a pull mid-rebound", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    document.body.appendChild(el);

    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((node) => {
      const style = realGetComputedStyle(node);
      if (node === el && el.classList.contains("is-rebounding")) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === "transform") return "matrix(1, 0, 0, 1, 0, 9)";
            const val = Reflect.get(target, prop);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
      }
      return style;
    });

    const controller = attachRubberband(el, { axis: "vertical", maxOffset: 12 });
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    vi.advanceTimersByTime(90);
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // Small pull downward while visually at +9px should continue past +9px rather than snapping back to ~+2.6px
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }));
    expect(controller.offset.y).toBeGreaterThan(9);

    controller.destroy();
    el.remove();
  });

  it("keeps stage rubberband CSS variables non-inherited and preserves shelf clip margin", () => {
    const rubberbandCss = fs.readFileSync(path.resolve("src/styles/rubberband.css"), "utf8");
    const floatingCss = fs.readFileSync(path.resolve("src/styles/floating.css"), "utf8");

    expect(rubberbandCss).toMatch(/@property --stage-rubberband-x\s*\{[^}]*inherits:\s*false;/s);
    expect(rubberbandCss).toMatch(/@property --stage-rubberband-y\s*\{[^}]*inherits:\s*false;/s);
    expect(rubberbandCss).toMatch(/\.section\s*\{[^}]*overflow-clip-margin:\s*var\(--space-6\);/s);
    expect(floatingCss).toMatch(/#app\.is-stage-stretching::before\s*\{[^}]*--ambience-1/s);
    expect(floatingCss).toMatch(/#app\.is-stage-rebounding::before\s*\{[^}]*--ambience-1/s);
  });
});
