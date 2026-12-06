/**
 * Rubberband UX — elastic overscroll and rebound physics for scroll containers.
 */

export interface RubberbandOptions {
  axis?: "vertical" | "horizontal" | "both";
  maxOffset?: number;
  damping?: number;
  target?: HTMLElement;
  listenOn?: HTMLElement;
  shouldHandle?: (event: WheelEvent) => boolean;
  /**
   * Stretch only when pulling past either end. A shelf's wheel scroll jumps a
   * whole notch at once, so a pull in the middle reads as the row drifting on
   * after every notch instead of as elastic.
   */
  edgesOnly?: boolean;
  onStateChange?: (state: { x: number; y: number; stretching: boolean; rebounding: boolean }) => void;
}

export interface RubberbandInstance {
  destroy(): void;
  reset(): void;
  readonly offset: { x: number; y: number };
}

/**
 * Calculates damped elastic stretch offset.
 */
export function calculateRubberbandOffset(
  delta: number,
  current: number,
  maxOffset = 48,
  damping = 0.35,
): number {
  const resistance = 1 / (1 + Math.abs(current) * 0.05);
  const next = current + delta * damping * resistance;
  return Math.max(-maxOffset, Math.min(maxOffset, next));
}

const CONVERTED_HORIZONTAL_WHEELS = new WeakMap<WheelEvent, HTMLElement>();

/** Marks a wheel event whose vertical delta was converted into horizontal scroll on `element`. */
export function markHorizontalWheelScroll(event: WheelEvent, element: HTMLElement): void {
  CONVERTED_HORIZONTAL_WHEELS.set(event, element);
}

const WHEEL_LINE_PX = 40;
const EDGE_TOLERANCE_PX = 1.5;
const REBOUND_FALLBACK_MS = 380;

function readLiveTransformOffset(element: HTMLElement): { x: number; y: number } {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return { x: 0, y: 0 };
  }
  const transform = window.getComputedStyle(element).transform;
  if (!transform || transform === "none") return { x: 0, y: 0 };
  if (typeof DOMMatrixReadOnly !== "undefined") {
    try {
      const matrix = new DOMMatrixReadOnly(transform);
      if (Number.isFinite(matrix.m41) && Number.isFinite(matrix.m42)) {
        return { x: matrix.m41, y: matrix.m42 };
      }
    } catch {
      // Fall through to string parse when DOMMatrixReadOnly rejects mocked values.
    }
  }
  const match2d = transform.match(/^matrix\(([^)]+)\)$/);
  if (match2d) {
    const parts = match2d[1].split(",").map((v) => Number(v.trim()));
    if (parts.length === 6 && Number.isFinite(parts[4]) && Number.isFinite(parts[5])) {
      return { x: parts[4], y: parts[5] };
    }
  }
  return { x: 0, y: 0 };
}

function wheelDeltaScale(event: WheelEvent, element: HTMLElement): number {
  if (event.deltaMode === 1) return WHEEL_LINE_PX;
  if (event.deltaMode === 2) return Math.max(element.clientHeight, element.clientWidth, 400);
  return 1;
}

function isShellAnimating(): boolean {
  if (typeof document === "undefined") return false;
  const { classList } = document.documentElement;
  return (
    classList.contains("is-window-morphing") ||
    classList.contains("app--restoring") ||
    classList.contains("symbiote-primed")
  );
}

/**
 * Attaches elastic rubberband overscroll behavior to a scrollable element.
 */
export function attachRubberband(
  element: HTMLElement,
  options: RubberbandOptions = {},
): RubberbandInstance {
  const axis = options.axis ?? "vertical";
  const maxOffset = options.maxOffset ?? 44;
  const damping = options.damping ?? 0.35;
  const target = options.target ?? element;
  const listenOn = options.listenOn ?? element;

  target.classList.add("rubberband-target");

  let offsetX = 0;
  let offsetY = 0;
  let stretchingState = false;
  let lastX = "0.0px";
  let lastY = "0.0px";
  let reboundTimer: ReturnType<typeof setTimeout> | null = null;
  let reboundTransitionHandler: ((event: TransitionEvent) => void) | null = null;
  let wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;

  const notify = (x: number, y: number, stretching: boolean, rebounding: boolean) => {
    options.onStateChange?.({ x, y, stretching, rebounding });
  };

  const clearReboundWatchers = () => {
    if (reboundTimer !== null) {
      clearTimeout(reboundTimer);
      reboundTimer = null;
    }
    if (reboundTransitionHandler) {
      target.removeEventListener("transitionend", reboundTransitionHandler);
      reboundTransitionHandler = null;
    }
  };

  const clearIdleTimer = () => {
    if (wheelIdleTimer !== null) {
      clearTimeout(wheelIdleTimer);
      wheelIdleTimer = null;
    }
  };

  const finishRebound = () => {
    clearReboundWatchers();
    if (!target.classList.contains("is-rebounding")) return;
    target.classList.remove("is-rebounding");
    notify(0, 0, false, false);
  };

  const cancelImmediate = () => {
    clearReboundWatchers();
    clearIdleTimer();
    const wasRebounding = target.classList.contains("is-rebounding");
    if (offsetX === 0 && offsetY === 0 && !stretchingState && !wasRebounding) return;
    offsetX = 0;
    offsetY = 0;
    stretchingState = false;
    target.classList.remove("is-stretching", "is-rebounding");
    if (lastX !== "0.0px") {
      lastX = "0.0px";
      target.style.setProperty("--rubberband-x", "0.0px");
    }
    if (lastY !== "0.0px") {
      lastY = "0.0px";
      target.style.setProperty("--rubberband-y", "0.0px");
    }
    notify(0, 0, false, false);
  };

  const applyOffset = (x: number, y: number) => {
    offsetX = x;
    offsetY = y;
    const stretching = x !== 0 || y !== 0;
    const xVal = `${x.toFixed(1)}px`;
    const yVal = `${y.toFixed(1)}px`;
    let rebounding = target.classList.contains("is-rebounding");

    if (stretching) {
      clearReboundWatchers();
      if (rebounding) {
        target.classList.remove("is-rebounding");
        rebounding = false;
      }
    }
    if (stretching !== stretchingState) {
      stretchingState = stretching;
      target.classList.toggle("is-stretching", stretching);
    }
    if (xVal !== lastX) {
      lastX = xVal;
      target.style.setProperty("--rubberband-x", xVal);
    }
    if (yVal !== lastY) {
      lastY = yVal;
      target.style.setProperty("--rubberband-y", yVal);
    }
    notify(x, y, stretching, rebounding);
  };

  const rebound = () => {
    if (offsetX === 0 && offsetY === 0) return;
    clearIdleTimer();
    clearReboundWatchers();
    if (stretchingState) {
      stretchingState = false;
      target.classList.remove("is-stretching");
    }
    target.classList.add("is-rebounding");
    offsetX = 0;
    offsetY = 0;
    if (lastX !== "0.0px") {
      lastX = "0.0px";
      target.style.setProperty("--rubberband-x", "0.0px");
    }
    if (lastY !== "0.0px") {
      lastY = "0.0px";
      target.style.setProperty("--rubberband-y", "0.0px");
    }
    notify(0, 0, false, true);

    reboundTransitionHandler = (event: TransitionEvent) => {
      if (event.target === target && event.propertyName === "transform") {
        finishRebound();
      }
    };
    target.addEventListener("transitionend", reboundTransitionHandler);
    reboundTimer = setTimeout(finishRebound, REBOUND_FALLBACK_MS);
  };

  const handleWheel = (e: WheelEvent) => {
    const convertedHorizontal =
      (axis === "horizontal" || axis === "both") && CONVERTED_HORIZONTAL_WHEELS.get(e) === element;
    if (e.defaultPrevented && !convertedHorizontal) return;
    // Respect user reduced-motion preference
    if (
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    if (options.shouldHandle && !options.shouldHandle(e)) {
      if (offsetX !== 0 || offsetY !== 0) rebound();
      return;
    }

    const scale = wheelDeltaScale(e, element);
    const deltaY = e.deltaY * scale;
    const deltaX = e.deltaX * scale;

    // Seed from the live CSS transform when continuing a pull mid-rebound so the
    // container doesn't snap backwards toward 0 before pulling further.
    const live = target.classList.contains("is-rebounding") ? readLiveTransformOffset(target) : null;

    let handled = false;
    let nextX = offsetX;
    let nextY = offsetY;

    // Vertical elastic follow (gentle progressive pull during scroll, firmer at boundaries)
    if (!convertedHorizontal && (axis === "vertical" || axis === "both") && deltaY !== 0) {
      const atTop = element.scrollTop <= 0 && deltaY < 0;
      const atBottom =
        element.scrollTop + element.clientHeight >= element.scrollHeight - EDGE_TOLERANCE_PX && deltaY > 0;
      if (options.edgesOnly && !atTop && !atBottom) {
        if (axis === "vertical") {
          if (offsetX !== 0 || offsetY !== 0) rebound();
          return;
        }
        nextY = 0;
      } else {
        const clampedDelta = Math.sign(-deltaY) * Math.min(Math.abs(deltaY), atTop || atBottom ? 80 : 48);
        const effectiveDamping = atTop || atBottom ? damping * 0.75 : damping * 0.28;
        const baseY =
          live && live.y !== 0 && Math.sign(clampedDelta) === Math.sign(live.y) ? live.y : offsetY;
        nextY = calculateRubberbandOffset(clampedDelta, baseY, maxOffset, effectiveDamping);
        handled = true;
      }
    }

    // Horizontal elastic follow (gentle progressive pull during scroll, firmer at boundaries)
    const horizontalDelta = convertedHorizontal ? deltaY : deltaX;
    if ((axis === "horizontal" || axis === "both") && horizontalDelta !== 0) {
      const atLeft = element.scrollLeft <= 0 && horizontalDelta < 0;
      const atRight =
        element.scrollLeft + element.clientWidth >= element.scrollWidth - EDGE_TOLERANCE_PX && horizontalDelta > 0;
      if (options.edgesOnly && !atLeft && !atRight) {
        if (axis === "horizontal") {
          if (offsetX !== 0 || offsetY !== 0) rebound();
          return;
        }
        nextX = 0;
      } else {
        const clampedDelta = Math.sign(-horizontalDelta) * Math.min(Math.abs(horizontalDelta), atLeft || atRight ? 80 : 48);
        const effectiveDamping = atLeft || atRight ? damping * 0.75 : damping * 0.28;
        const baseX =
          live && live.x !== 0 && Math.sign(clampedDelta) === Math.sign(live.x) ? live.x : offsetX;
        nextX = calculateRubberbandOffset(clampedDelta, baseX, maxOffset, effectiveDamping);
        handled = true;
      }
    }

    if (handled) {
      applyOffset(nextX, nextY);
      clearIdleTimer();
      wheelIdleTimer = setTimeout(() => {
        wheelIdleTimer = null;
        rebound();
      }, 90);
    }
  };

  const onWindowMorph = (event: Event) => {
    if ((event as CustomEvent<{ active?: boolean }>).detail?.active) {
      cancelImmediate();
    }
  };

  listenOn.addEventListener("wheel", handleWheel, { passive: true });
  if (typeof window !== "undefined") {
    window.addEventListener("sonora:window-morph", onWindowMorph);
  }

  return {
    destroy() {
      listenOn.removeEventListener("wheel", handleWheel);
      if (typeof window !== "undefined") {
        window.removeEventListener("sonora:window-morph", onWindowMorph);
      }
      clearReboundWatchers();
      clearIdleTimer();
      target.classList.remove("rubberband-target", "is-stretching", "is-rebounding");
      target.style.removeProperty("--rubberband-x");
      target.style.removeProperty("--rubberband-y");
      notify(0, 0, false, false);
    },
    reset() {
      rebound();
    },
    get offset() {
      return { x: offsetX, y: offsetY };
    },
  };
}

const ATTACHED_ELEMENTS = new WeakSet<HTMLElement>();

/**
 * Initializes rubberband UX across all major scroll areas in the app.
 */
export function initRubberbandUX(root: ParentNode = document): void {
  const selectors: Array<{
    sel: string;
    axis: "vertical" | "horizontal" | "both";
    target?: string;
    listenOnTarget?: boolean;
    maxOffset?: number;
    edgesOnly?: boolean;
  }> = [
    // Keep vertical pull within the 8px shell gap so maximized panels never tuck behind the player or titlebar.
    { sel: "main.main", axis: "vertical", maxOffset: 8 },
    // Transform and listen on the single .queue-panel shell, reading scroll bounds from .queue-panel__list,
    // so header and list move as one capsule without double-transform jitter.
    { sel: ".queue-panel__list", axis: "vertical", target: ".queue-panel", listenOnTarget: true, maxOffset: 8 },
    { sel: ".shelf", axis: "horizontal", maxOffset: 24, edgesOnly: true },
  ];

  const attachMatches = (node: ParentNode) => {
    for (const { sel, axis, target, listenOnTarget, maxOffset, edgesOnly } of selectors) {
      const elements = node.querySelectorAll<HTMLElement>(sel);
      elements.forEach((el) => {
        if (!ATTACHED_ELEMENTS.has(el)) {
          const targetElement = target ? el.closest<HTMLElement>(target) : el;
          if (!targetElement) return;
          ATTACHED_ELEMENTS.add(el);

          const isMain = el.matches("main.main");
          const isShelf = el.matches(".shelf");
          const appShell = isMain ? el.closest<HTMLElement>("#app") : null;
          let lastStageX = "";
          let lastStageY = "";

          attachRubberband(el, {
            axis,
            target: targetElement,
            listenOn: listenOnTarget ? targetElement : el,
            maxOffset,
            edgesOnly,
            shouldHandle: isMain
              ? (event) => {
                  if (isShellAnimating()) return false;
                  if (document.documentElement.hasAttribute("data-immersive")) return false;
                  if (el.querySelector(".now-playing")) return false;
                  if (event.target instanceof Element) {
                    if (event.target.closest("dialog, .song-context-menu")) return false;
                    const shelf = event.target.closest<HTMLElement>(".shelf");
                    if (shelf && shelf.scrollWidth > shelf.clientWidth && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
                      return false;
                    }
                  }
                  return true;
                }
              : isShelf
                ? () => !isShellAnimating() && el.scrollWidth > el.clientWidth
                : () => !isShellAnimating(),
            onStateChange: appShell
              ? ({ x, y, stretching, rebounding }) => {
                  appShell.classList.toggle("is-stage-stretching", stretching);
                  appShell.classList.toggle("is-stage-rebounding", rebounding);
                  if (stretching || rebounding) {
                    const xVal = `${x.toFixed(1)}px`;
                    const yVal = `${y.toFixed(1)}px`;
                    if (xVal !== lastStageX) {
                      lastStageX = xVal;
                      appShell.style.setProperty("--stage-rubberband-x", xVal);
                    }
                    if (yVal !== lastStageY) {
                      lastStageY = yVal;
                      appShell.style.setProperty("--stage-rubberband-y", yVal);
                    }
                  } else {
                    if (lastStageX !== "") {
                      lastStageX = "";
                      appShell.style.removeProperty("--stage-rubberband-x");
                    }
                    if (lastStageY !== "") {
                      lastStageY = "";
                      appShell.style.removeProperty("--stage-rubberband-y");
                    }
                  }
                }
              : undefined,
          });
        }
      });
    }
  };

  attachMatches(root);

  // Watch for dynamically added scroll containers (e.g. shelves or route transitions)
  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "childList") {
          m.addedNodes.forEach((node) => {
            if (node instanceof HTMLElement) {
              attachMatches(node);
            }
          });
        }
      }
    });

    observer.observe(root, { childList: true, subtree: true });
  }
}
