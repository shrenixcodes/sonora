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

  it("attaches to element, responds to boundary overscroll, and springs home without overshoot", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, { axis: "vertical" });
    expect(el.classList.contains("rubberband-target")).toBe(true);

    // Overscroll top with wheel (deltaY < 0, pulling downwards)
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    expect(controller.offset.y).toBeGreaterThan(0);
    expect(el.classList.contains("is-stretching")).toBe(true);
    expect(el.classList.contains("is-rebounding")).toBe(false);

    // Spring climbs over initial frames then flips seamlessly to is-rebounding past apex
    vi.advanceTimersByTime(32);
    const rising = controller.offset.y;
    expect(rising).toBeGreaterThan(1);

    vi.advanceTimersByTime(96);
    expect(el.classList.contains("is-stretching")).toBe(false);
    expect(el.classList.contains("is-rebounding")).toBe(true);

    // Rebounding returns monotonically without crossing 0 into reverse overshoot
    let prev = controller.offset.y;
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(16);
      expect(controller.offset.y).toBeGreaterThanOrEqual(0);
      expect(controller.offset.y).toBeLessThanOrEqual(prev + 0.01);
      prev = controller.offset.y;
    }
    expect(controller.offset.y).toBe(0);
    expect(el.classList.contains("is-stretching")).toBe(false);
    expect(el.classList.contains("is-rebounding")).toBe(false);
    expect(el.style.getPropertyValue("--rubberband-y")).toBe("0.0px");

    // Opposite impulse pulls cleanly across to -y and settles back to 0
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 60 }));
    vi.advanceTimersByTime(32);
    expect(controller.offset.y).toBeLessThan(0);
    expect(el.classList.contains("is-stretching")).toBe(true);

    vi.advanceTimersByTime(700);
    expect(controller.offset.y).toBe(0);
    expect(el.classList.contains("is-stretching")).toBe(false);
    expect(el.classList.contains("is-rebounding")).toBe(false);

    controller.destroy();
    expect(el.classList.contains("rubberband-target")).toBe(false);
    el.remove();
  });

  it("pulls continuously while scrolling in the middle and springs back on settle", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 200, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1000 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, { axis: "vertical", maxOffset: 12 });

    // Scrolling upwards mid-list pulls downwards (+y)
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    vi.advanceTimersByTime(32);
    expect(controller.offset.y).toBeGreaterThan(0);
    expect(controller.offset.y).toBeLessThanOrEqual(12);

    // Scrolling downwards reverses smoothly into (-y)
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 160 }));
    vi.advanceTimersByTime(96);
    expect(controller.offset.y).toBeLessThan(0);

    // Settles smoothly to 0
    vi.advanceTimersByTime(700);
    expect(controller.offset.y).toBe(0);
    expect(el.classList.contains("is-stretching")).toBe(false);
    expect(el.classList.contains("is-rebounding")).toBe(false);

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

    vi.advanceTimersByTime(700);
    expect(shelf.classList.contains("is-rebounding")).toBe(false);
    shelf.remove();
  });

  it("floats outer capsules within shell gaps while clipping deeper inner stretch and syncing floating backdrop", () => {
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

    document.documentElement.dataset.window = "floating";
    initRubberbandUX(document.body);

    const app = document.querySelector<HTMLElement>("#app")!;
    const ambientArt = document.querySelector<HTMLElement>(".ambient-art")!;
    const main = document.querySelector<HTMLElement>("main.main")!;
    const mainScrollContent = document.querySelector<HTMLElement>(".main__scroll-content")!;
    const sidebar = document.querySelector(".sidebar");
    const queuePanel = document.querySelector<HTMLElement>(".queue-panel")!;
    const queueList = document.querySelector<HTMLElement>(".queue-panel__list")!;
    const queueListContent = document.querySelector<HTMLElement>(".queue-panel__list-content")!;

    expect(mainScrollContent.classList.contains("rubberband-target")).toBe(true);
    expect(main.classList.contains("rubberband-target")).toBe(true);
    expect(ambientArt.classList.contains("rubberband-target")).toBe(true);
    expect(sidebar?.classList.contains("rubberband-target")).toBe(false);
    expect(queueListContent.classList.contains("rubberband-target")).toBe(true);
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
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(false);
    expect(main.classList.contains("is-stretching")).toBe(false);

    vi.advanceTimersByTime(144);
    expect(shelf.classList.contains("is-stretching")).toBe(false);
    expect(shelf.classList.contains("is-rebounding")).toBe(true);
    vi.advanceTimersByTime(700);
    expect(shelf.classList.contains("is-rebounding")).toBe(false);

    // Queue list scrolling floats .queue-panel within gap bounds and stretches inner .queue-panel__list-content
    let queueScrollTop = 100;
    Object.defineProperty(queueList, "scrollTop", {
      get: () => queueScrollTop,
      set: (v: number) => (queueScrollTop = v),
      configurable: true,
    });
    Object.defineProperty(queueList, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(queueList, "scrollHeight", { value: 800, configurable: true });
    queueList.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(queuePanel.classList.contains("is-stretching")).toBe(true);
    expect(queueListContent.classList.contains("is-stretching")).toBe(true);
    expect(queueList.classList.contains("is-stretching")).toBe(false);
    vi.advanceTimersByTime(800);
    expect(queuePanel.classList.contains("is-rebounding")).toBe(false);
    expect(queueListContent.classList.contains("is-rebounding")).toBe(false);

    queueScrollTop = 0;
    for (let i = 0; i < 4; i++) {
      queueList.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      vi.advanceTimersByTime(16);
    }
    const qCapsuleY = parseFloat(queuePanel.style.getPropertyValue("--rubberband-y"));
    const qInnerY = parseFloat(queueListContent.style.getPropertyValue("--rubberband-y"));
    expect(qCapsuleY).toBeGreaterThan(2);
    expect(qCapsuleY).toBeLessThanOrEqual(9);
    expect(qInnerY).toBeGreaterThan(2);
    vi.advanceTimersByTime(800);
    expect(queuePanel.classList.contains("is-rebounding")).toBe(false);
    expect(queueListContent.classList.contains("is-rebounding")).toBe(false);

    // Non-overflowing visible queue lists still stretch elastically
    Object.defineProperty(queueList, "scrollHeight", { value: 300, configurable: true });
    queueList.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(queuePanel.classList.contains("is-stretching")).toBe(true);
    expect(queueListContent.classList.contains("is-stretching")).toBe(true);
    vi.advanceTimersByTime(800);

    // Hidden / collapsed queue lists (clientHeight === 0) ignore vertical rubberband
    Object.defineProperty(queueList, "clientHeight", { value: 0, configurable: true });
    Object.defineProperty(queueList, "scrollHeight", { value: 0, configurable: true });
    queueList.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(queuePanel.classList.contains("is-stretching")).toBe(false);
    expect(queueListContent.classList.contains("is-stretching")).toBe(false);

    // Main stage moves .main + .ambient-art + #app.is-stage-rubberband in lockstep (without #app CSS custom props)
    let mainScrollTop = 100;
    Object.defineProperty(main, "scrollTop", {
      get: () => mainScrollTop,
      set: (v: number) => (mainScrollTop = v),
      configurable: true,
    });
    Object.defineProperty(main, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(main, "scrollHeight", { value: 1200, configurable: true });

    // Mid-page scroll gently floats the middle capsule
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(true);
    expect(ambientArt.classList.contains("is-stretching")).toBe(true);
    expect(app.classList.contains("is-stage-rubberband")).toBe(true);
    expect(app.style.getPropertyValue("--stage-rubberband-y")).toBe("");
    vi.advanceTimersByTime(800);
    expect(app.classList.contains("is-stage-rubberband")).toBe(false);

    // Pulling past top (including fractional HiDPI scrollTop) clamps capsule inside floating gap
    mainScrollTop = 0.8;
    for (let i = 0; i < 4; i++) {
      main.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      vi.advanceTimersByTime(16);
    }
    const floatCapsuleY = parseFloat(main.style.getPropertyValue("--rubberband-y"));
    expect(floatCapsuleY).toBeGreaterThan(2);
    expect(floatCapsuleY).toBeLessThanOrEqual(9);
    expect(ambientArt.style.getPropertyValue("--rubberband-y")).toBe(main.style.getPropertyValue("--rubberband-y"));

    vi.advanceTimersByTime(144);
    expect(main.classList.contains("is-rebounding")).toBe(true);
    expect(mainScrollContent.classList.contains("is-rebounding")).toBe(true);
    vi.advanceTimersByTime(800);
    expect(main.classList.contains("is-rebounding")).toBe(false);
    expect(ambientArt.classList.contains("is-rebounding")).toBe(false);
    expect(app.classList.contains("is-stage-rubberband")).toBe(false);

    // Full (maximized) mode keeps capsule strictly within the 8px shell gap (<= 6px) and leaves .ambient-art stationary
    document.documentElement.dataset.window = "full";
    for (let i = 0; i < 4; i++) {
      main.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      vi.advanceTimersByTime(16);
    }
    const fullCapsuleY = parseFloat(main.style.getPropertyValue("--rubberband-y"));
    expect(fullCapsuleY).toBeGreaterThan(2);
    expect(fullCapsuleY).toBeLessThanOrEqual(6);
    expect(app.classList.contains("is-stage-rubberband")).toBe(false);
    expect(ambientArt.classList.contains("is-stretching")).toBe(false);
    vi.advanceTimersByTime(800);

    // Pulling past the bottom boundary stretches upward
    document.documentElement.dataset.window = "floating";
    mainScrollTop = 800;
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(true);
    vi.advanceTimersByTime(144);
    expect(main.classList.contains("is-rebounding")).toBe(true);
    vi.advanceTimersByTime(800);
    expect(main.classList.contains("is-rebounding")).toBe(false);

    // Non-overflowing short views still bounce elastically at bounds
    mainScrollTop = 0;
    Object.defineProperty(main, "scrollHeight", { value: 400, configurable: true });
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(true);
    vi.advanceTimersByTime(800);
    Object.defineProperty(main, "scrollHeight", { value: 1200, configurable: true });

    // Horizontal trackpad swipes never trigger vertical stretch on main
    mainScrollTop = 0;
    main.dispatchEvent(new WheelEvent("wheel", { deltaX: 50, deltaY: -6, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(false);
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(false);

    // Mounting Now Playing ignores wheel rubberband and releases active stretch
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    const np = document.createElement("div");
    np.className = "now-playing";
    mainScrollContent.appendChild(np);
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(false);
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(false);
    vi.advanceTimersByTime(800);
    np.remove();

    // Window morph cancels active rubberband cleanly across capsule, content, and backdrop
    mainScrollTop = 0;
    main.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    expect(main.classList.contains("is-stretching")).toBe(true);
    expect(app.classList.contains("is-stage-rubberband")).toBe(true);
    window.dispatchEvent(new CustomEvent("sonora:window-morph", { detail: { active: true } }));
    expect(main.classList.contains("is-stretching")).toBe(false);
    expect(main.classList.contains("is-rebounding")).toBe(false);
    expect(mainScrollContent.classList.contains("is-stretching")).toBe(false);
    expect(ambientArt.classList.contains("is-stretching")).toBe(false);
    expect(app.classList.contains("is-stage-rubberband")).toBe(false);
    delete document.documentElement.dataset.window;
  });

  it("ignores tiny touchpad inertia tail events during rebound or near saturation", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.appendChild(inner);
    Object.defineProperty(outer, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(outer, "clientHeight", { value: 400 });
    Object.defineProperty(outer, "scrollHeight", { value: 1200 });
    document.body.appendChild(outer);

    const controller = attachRubberband(outer, {
      axis: "vertical",
      target: inner,
      maxOffset: 24,
      damping: 0.3,
      edgesOnly: true,
    });

    // Pull deep into rubberband curve with strong wheel frames
    for (let i = 0; i < 8; i++) {
      outer.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      vi.advanceTimersByTime(16);
    }
    expect(controller.offset.y).toBeGreaterThan(19);

    // Wait past apex into rebound; trailing sub-3px inertia ticks do not re-stretch or stall return
    vi.advanceTimersByTime(80);
    expect(inner.classList.contains("is-rebounding")).toBe(true);

    let prev = controller.offset.y;
    for (let t = 0; t < 6; t++) {
      vi.advanceTimersByTime(16);
      outer.dispatchEvent(new WheelEvent("wheel", { deltaY: -1.5 }));
      expect(controller.offset.y).toBeLessThan(prev);
      expect(inner.classList.contains("is-stretching")).toBe(false);
      prev = controller.offset.y;
    }

    vi.advanceTimersByTime(800);
    expect(controller.offset.y).toBe(0);
    expect(inner.classList.contains("is-rebounding")).toBe(false);

    controller.destroy();
    outer.remove();
  });

  it("accelerates smoothly across frames without single-frame saturation or peak plateau freeze", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1200 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, {
      axis: "vertical",
      maxOffset: 24,
      damping: 0.3,
      edgesOnly: true,
    });

    const samples: number[] = [];
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    samples.push(controller.offset.y);
    // Must not snap straight to maxOffset on event dispatch
    expect(samples[0]).toBeGreaterThan(0);
    expect(samples[0]).toBeLessThan(4);

    for (let i = 0; i < 48; i++) {
      vi.advanceTimersByTime(16);
      samples.push(controller.offset.y);
    }

    const peak = Math.max(...samples);
    const peakIdx = samples.indexOf(peak);
    const maxFrameJump = Math.max(...samples.slice(1).map((v, i) => Math.abs(v - samples[i])));
    expect(peak).toBeGreaterThan(15);
    expect(peak).toBeLessThan(24);
    expect(peakIdx).toBeGreaterThanOrEqual(4);
    expect(maxFrameJump).toBeLessThan(6);
    // No flat plateau at the apex (every rebound frame strictly returns toward 0)
    expect(samples[peakIdx + 1]).toBeLessThan(peak);
    expect(samples[peakIdx + 2]).toBeLessThan(samples[peakIdx + 1]);
    expect(Math.min(...samples)).toBeGreaterThanOrEqual(0);
    expect(samples[samples.length - 1]).toBe(0);

    controller.destroy();
    el.remove();
  });

  it("adds repeated mid-rebound impulses smoothly from the live position without snapping toward zero", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
    Object.defineProperty(el, "clientHeight", { value: 400 });
    Object.defineProperty(el, "scrollHeight", { value: 1200 });
    document.body.appendChild(el);

    const controller = attachRubberband(el, {
      axis: "vertical",
      maxOffset: 24,
      damping: 0.3,
      edgesOnly: true,
    });

    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    vi.advanceTimersByTime(176);
    expect(el.classList.contains("is-rebounding")).toBe(true);
    const midOffset = controller.offset.y;
    expect(midOffset).toBeGreaterThan(3);

    // Second notch mid-rebound adds velocity from midOffset rather than resetting to 0
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    expect(controller.offset.y).toBeGreaterThanOrEqual(midOffset - 0.5);
    vi.advanceTimersByTime(32);
    expect(controller.offset.y).toBeGreaterThan(midOffset);
    expect(el.classList.contains("is-stretching")).toBe(true);

    vi.advanceTimersByTime(800);
    expect(controller.offset.y).toBe(0);
    expect(el.classList.contains("is-rebounding")).toBe(false);

    controller.destroy();
    el.remove();
  });

  it("adapts spring speed and share to capsule size (compact snaps faster than fullscreen)", () => {
    const measureSettleTime = (width: number, height: number) => {
      const el = document.createElement("div");
      const inner = document.createElement("div");
      el.appendChild(inner);
      Object.defineProperty(el, "scrollTop", { value: 0, writable: true });
      Object.defineProperty(el, "clientWidth", { value: width });
      Object.defineProperty(el, "clientHeight", { value: height });
      Object.defineProperty(el, "scrollHeight", { value: 2400 });
      document.body.appendChild(el);

      const ctrl = attachRubberband(el, {
        axis: "vertical",
        target: inner,
        capsuleTarget: el,
        capsuleMaxOffset: 9,
        maxOffset: 24,
        damping: 0.3,
      });

      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
      let settleMs = -1;
      for (let t = 16; t <= 800; t += 16) {
        vi.advanceTimersByTime(16);
        if (ctrl.offset.y === 0) {
          settleMs = t;
          break;
        }
      }
      ctrl.destroy();
      el.remove();
      return settleMs;
    };

    const compactSettle = measureSettleTime(300, 450);
    const largeSettle = measureSettleTime(1400, 920);
    expect(compactSettle).toBeGreaterThan(200);
    expect(largeSettle).toBeGreaterThan(compactSettle);
    expect(largeSettle).toBeLessThan(600);
  });

  it("scales elasticity progressively by scroll room and triggers prompt release on deceleration or scrollend", () => {
    const el = document.createElement("div");
    let scrollTop = 500;
    Object.defineProperty(el, "scrollTop", {
      get: () => scrollTop,
      set: (v: number) => (scrollTop = v),
      configurable: true,
    });
    Object.defineProperty(el, "clientWidth", { value: 820 });
    Object.defineProperty(el, "clientHeight", { value: 560 });
    Object.defineProperty(el, "scrollHeight", { value: 2400 });
    document.body.appendChild(el);

    const ctrl = attachRubberband(el, { axis: "vertical", maxOffset: 24, damping: 0.3 });

    // Deep mid-scroll nudge floats lightly
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    vi.advanceTimersByTime(64);
    const midPeak = ctrl.offset.y;
    vi.advanceTimersByTime(500);
    expect(ctrl.offset.y).toBe(0);

    // Approaching top boundary (30px headroom) anticipates with stronger cushion
    scrollTop = 30;
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    vi.advanceTimersByTime(64);
    const approachPeak = ctrl.offset.y;
    expect(approachPeak).toBeGreaterThan(midPeak * 2);
    vi.advanceTimersByTime(500);

    // Fast touchpad flick followed by decaying OS inertia tail releases early instead of pinning stretched
    scrollTop = 0;
    for (const d of [-45, -45, -45, -34, -24, -16]) {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: d }));
      if (d !== -16) vi.advanceTimersByTime(16);
    }
    expect(el.classList.contains("is-rebounding")).toBe(true);
    expect(el.classList.contains("is-stretching")).toBe(false);
    vi.advanceTimersByTime(600);
    expect(ctrl.offset.y).toBe(0);

    // Native scrollend after quiet window releases active stretch into rebound
    scrollTop = 500;
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -50 }));
    vi.advanceTimersByTime(40);
    el.dispatchEvent(new Event("scrollend"));
    expect(el.classList.contains("is-rebounding")).toBe(true);
    expect(el.classList.contains("is-stretching")).toBe(false);

    ctrl.destroy();
    el.remove();
  });

  it("lets go of a shelf once it leaves the page, so old pages can be freed", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const added: EventListenerOrEventListenerObject[] = [];
    const removed: EventListenerOrEventListenerObject[] = [];
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "sonora:window-morph" && listener) added.push(listener);
      add(type, listener, options);
    });
    vi.spyOn(window, "removeEventListener").mockImplementation((type, listener, options) => {
      if (type === "sonora:window-morph" && listener) removed.push(listener);
      remove(type, listener, options);
    });
    initRubberbandUX(root);

    // A view renders its shelves, then the user leaves it.
    const page = document.createElement("div");
    page.innerHTML = `<div class="shelf"></div><div class="shelf"></div>`;
    root.appendChild(page);
    await Promise.resolve();
    expect(added).toHaveLength(2);

    page.remove();
    await Promise.resolve();
    // Nothing on the window may still point at the old page.
    expect(new Set(removed)).toEqual(new Set(added));

    // Shown again, a shelf stretches again.
    root.appendChild(page);
    await Promise.resolve();
    expect(added).toHaveLength(4);
    expect(page.querySelector(".shelf")!.classList.contains("rubberband-target")).toBe(true);

    vi.restoreAllMocks();
    root.remove();
  });

  it("keeps rubberband CSS variables non-inherited, drives transforms without CSS transitions, and preserves shelf clip margin", () => {
    const rubberbandCss = fs.readFileSync(path.resolve("src/styles/rubberband.css"), "utf8");
    const floatingCss = fs.readFileSync(path.resolve("src/styles/floating.css"), "utf8");

    expect(rubberbandCss).toMatch(/@property --rubberband-x\s*\{[^}]*inherits:\s*false;/s);
    expect(rubberbandCss).toMatch(/@property --rubberband-y\s*\{[^}]*inherits:\s*false;/s);
    expect(rubberbandCss).not.toMatch(/transition\s*:\s*transform/);
    expect(rubberbandCss).not.toMatch(/--stage-rubberband-/);
    expect(floatingCss).not.toMatch(/is-stage-stretching|is-stage-rebounding/);
    expect(floatingCss).toMatch(/html\[data-window="floating"\]\s*\.main\s*\{[^}]*border:\s*1px solid transparent;/s);
    expect(rubberbandCss).toMatch(/\.section\s*\{[^}]*overflow-clip-margin:\s*var\(--space-8\);/s);
  });
});
