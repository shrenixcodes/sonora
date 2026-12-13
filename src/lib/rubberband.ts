/**
 * Rubberband UX — elastic overscroll and rebound physics for scroll containers.
 */

export interface RubberbandOptions {
  axis?: "vertical" | "horizontal" | "both";
  /** Maximum total stretch displacement in px (can be dynamic by capsule/viewport size). */
  maxOffset?: number | (() => number);
  damping?: number;
  target?: HTMLElement;
  /** Optional outer capsule element moved within gap bounds alongside inner `target`. */
  capsuleTarget?: HTMLElement;
  /** Maximum displacement in px for `capsuleTarget`; remainder is absorbed by `target`. */
  capsuleMaxOffset?: number | (() => number);
  listenOn?: HTMLElement;
  shouldHandle?: (event: WheelEvent) => boolean;
  /**
   * Stretch only when pulling past either end. Wheel scrolling jumps whole
   * increments at once, so mid-scroll pulls feel like laggy drift after each
   * notch instead of boundary elasticity.
   */
  edgesOnly?: boolean;
  onStateChange?: (state: { x: number; y: number; stretching: boolean; rebounding: boolean }) => void;
  onFrameTransform?: (state: {
    capsuleX: number;
    capsuleY: number;
    innerX: number;
    innerY: number;
    stretching: boolean;
    rebounding: boolean;
  }) => void;
}

export interface RubberbandInstance {
  destroy(): void;
  reset(): void;
  cancel(): void;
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
const APPROACH_ZONE_PX = 140;

// Base spring & drive parameters (modulated dynamically per capsule size, scroll depth, and release phase).
const BASE_STRETCH_OMEGA = 12.6; // rad/s while actively pulling: receptive & elastic under fingers
const BASE_REBOUND_OMEGA = 20.2; // rad/s on release: crisp, attentive return matched to capsule scale
const REBOUND_DAMPING_RATIO = 1.0; // Exact critical damping (zeta = 1.0): fastest return with zero overshoot
const STRETCH_DAMPING_RATIO = 1.0;
const SPRING_SUBSTEP_S = 0.002;
const SPRING_MAX_FRAME_DT_S = 0.05;
const INITIAL_STEP_DT_S = 0.008;

const SINGLE_DRIVE_DECAY_RATE = 35;
const STREAM_DRIVE_DECAY_RATE = 24;
const DRIVE_GAIN = 1040;
const MAX_DRIVE_PX_S2 = 34000;
const RESISTANCE_POWER = 1.18;

const SETTLE_POS_PX = 0.22;
const SETTLE_VEL_PX_S = 2.8;
const SETTLE_DRIVE_PX_S2 = 25;

const INERTIA_TAIL_DELTA_PX = 3;
const INERTIA_DECAY_STREAK = 3;
const INERTIA_SATURATION_RATIO = 0.88;
const APEX_DRIVE_THRESHOLD = 250;
const GESTURE_CADENCE_WINDOW_MS = 180;
const SCROLLEND_QUIET_MS = 36;

type GesturePhase = "idle" | "stretching" | "rebounding";

interface CapsuleSizeProfile {
  /** 0 = compact panel/shelf, 1 = full desktop stage. */
  sizeFactor: number;
  /** 0 = compact axis span (<= 260px), 1 = tall/wide axis span (>= 920px). */
  spanFactor: number;
  /** Stiffness/speed multiplier for active stretching. */
  stretchSpeed: number;
  /** Stiffness/speed multiplier for spring rebound after release. */
  reboundSpeed: number;
  /** Travel limit adjusted cleanly to capsule axis span (<= maxOffset). */
  effectiveMaxOffset: number;
}

interface SpringAxis {
  pos: number;
  vel: number;
  drive: number;
  phase: GesturePhase;
  hasReleased: boolean;
  releaseRatio: number;
  lastWheelMs: number;
  avgIntervalMs: number;
  gestureCount: number;
  gestureDir: -1 | 0 | 1;
  gestureTravelPx: number;
  lastRawDelta: number;
  inputRatePxPerS: number;
  peakRatePxPerS: number;
  decayStreak: number;
  lastScrollable: boolean;
  lastScrollRatio: number;
}

function createSpringAxis(): SpringAxis {
  return {
    pos: 0,
    vel: 0,
    drive: 0,
    phase: "idle",
    hasReleased: true,
    releaseRatio: 0,
    lastWheelMs: 0,
    avgIntervalMs: 60,
    gestureCount: 0,
    gestureDir: 0,
    gestureTravelPx: 0,
    lastRawDelta: 0,
    inputRatePxPerS: 0,
    peakRatePxPerS: 0,
    decayStreak: 0,
    lastScrollable: true,
    lastScrollRatio: 0,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function measureCapsuleProfile(
  sizeNode: HTMLElement,
  isHorizontal: boolean,
  baseMaxOffset: number,
): CapsuleSizeProfile {
  const rawW = sizeNode.clientWidth;
  const rawH = sizeNode.clientHeight;
  const w = rawW > 0 ? rawW : clamp(rawH > 0 ? rawH * 1.15 : 640, 300, 960);
  const h = rawH > 0 ? rawH : clamp(rawW > 0 ? rawW * 0.45 : 440, 240, 560);

  const equivSpan = Math.sqrt(w * h);
  const sizeFactor = clamp((equivSpan - 320) / (1150 - 320), 0, 1);
  const axisSpan = isHorizontal ? w : h;
  const spanFactor = clamp((axisSpan - 260) / (920 - 260), 0, 1);

  return {
    sizeFactor,
    spanFactor,
    // Compact panels (e.g. Up next, narrow floating panes) react noticeably crisper; full-screen stages glide with poise.
    stretchSpeed: 1.08 - 0.18 * sizeFactor,
    reboundSpeed: 1.24 - 0.34 * sizeFactor,
    effectiveMaxOffset: baseMaxOffset,
  };
}

function resolveAxisFrequencyAndDecay(
  axis: SpringAxis,
  profile: CapsuleSizeProfile,
): { stiffness: number; damping: number; driveDecay: number } {
  const maxOff = Math.max(1, profile.effectiveMaxOffset);
  const ratio = clamp(Math.abs(axis.pos) / maxOff, 0, 1);
  const turningHome =
    axis.pos !== 0 && axis.vel * axis.pos < 0 && Math.abs(axis.drive) < APEX_DRIVE_THRESHOLD;
  const isRebounding = axis.phase === "rebounding" || axis.hasReleased || turningHome;

  if (isRebounding) {
    // Micro-nudges (< 20% stretch) snap home crisply; deep stretches & long scrolled views recover with grounded poise.
    const releaseSpan = clamp(axis.releaseRatio || ratio, 0, 1);
    const depthCurve = 1.12 - 0.18 * releaseSpan + 0.08 * ratio * ratio;
    const contentScale = axis.lastScrollable
      ? 1 - 0.04 * clamp(axis.lastScrollRatio / 3, 0, 1)
      : 1.07;
    const targetOmega = BASE_REBOUND_OMEGA * profile.reboundSpeed * depthCurve * contentScale;
    const omega = axis.hasReleased || turningHome ? targetOmega : BASE_STRETCH_OMEGA * profile.stretchSpeed;
    const stiffness = omega * omega;
    return {
      stiffness,
      damping: 2 * REBOUND_DAMPING_RATIO * omega,
      driveDecay: SINGLE_DRIVE_DECAY_RATE * 1.4,
    };
  }

  // While actively pulling: tighten slightly near the stretch wall so resistance feels cushioned and progressive.
  const activeStiffen = 1 + 0.16 * ratio * ratio;
  const omega = BASE_STRETCH_OMEGA * profile.stretchSpeed * activeStiffen;
  const stiffness = omega * omega;
  const driveDecay =
    axis.gestureCount >= 2 && !axis.hasReleased
      ? STREAM_DRIVE_DECAY_RATE
      : SINGLE_DRIVE_DECAY_RATE;

  return {
    stiffness,
    damping: 2 * STRETCH_DAMPING_RATIO * omega,
    driveDecay,
  };
}

function integrateSpringAxis(
  axis: SpringAxis,
  dtSeconds: number,
  profile: CapsuleSizeProfile,
): void {
  const maxOffset = profile.effectiveMaxOffset;
  let remaining = Math.min(dtSeconds, SPRING_MAX_FRAME_DT_S);
  while (remaining > 1e-6) {
    const step = Math.min(SPRING_SUBSTEP_S, remaining);
    const { stiffness, damping, driveDecay } = resolveAxisFrequencyAndDecay(axis, profile);
    axis.drive *= Math.exp(-driveDecay * step);
    const acc = -stiffness * axis.pos - damping * axis.vel + axis.drive;
    axis.vel += acc * step;
    axis.pos += axis.vel * step;
    if (Math.abs(axis.pos) > maxOffset) {
      axis.pos = Math.sign(axis.pos) * maxOffset;
      if (axis.vel * axis.pos > 0) axis.vel = 0;
      if (axis.drive * axis.pos > 0) axis.drive = 0;
    }
    // Seamlessly transition from active apex into rebound at the exact apex threshold so frequency & state align.
    if (
      axis.phase === "stretching" &&
      axis.pos !== 0 &&
      axis.vel * axis.pos < 0 &&
      Math.abs(axis.drive) < APEX_DRIVE_THRESHOLD
    ) {
      axis.phase = "rebounding";
      axis.hasReleased = true;
      axis.releaseRatio = Math.max(axis.releaseRatio, clamp(Math.abs(axis.pos) / Math.max(1, maxOffset), 0, 1));
    }
    remaining -= step;
  }
}

function resetAxisMotion(axis: SpringAxis): void {
  axis.pos = 0;
  axis.vel = 0;
  axis.drive = 0;
  axis.phase = "idle";
  axis.hasReleased = true;
  axis.releaseRatio = 0;
}

function isAxisSettled(axis: SpringAxis): boolean {
  return (
    Math.abs(axis.pos) < SETTLE_POS_PX &&
    Math.abs(axis.vel) < SETTLE_VEL_PX_S &&
    Math.abs(axis.drive) < SETTLE_DRIVE_PX_S2
  );
}

function releaseSpringAxis(axis: SpringAxis, profile: CapsuleSizeProfile): void {
  axis.drive = 0;
  axis.hasReleased = true;
  if (axis.pos === 0) {
    axis.vel = 0;
    axis.phase = "idle";
    axis.releaseRatio = 0;
    return;
  }
  if (axis.vel * axis.pos > 0) {
    axis.vel = 0;
  }
  axis.phase = "rebounding";
  axis.releaseRatio = Math.max(
    axis.releaseRatio,
    clamp(Math.abs(axis.pos) / Math.max(1, profile.effectiveMaxOffset), 0, 1),
  );
}

function adaptiveReleaseDelayMs(axis: SpringAxis): number {
  // Dense touchpad streams settle fast (~46ms); discrete mouse wheel notches wait ~84-110ms to connect chained ticks.
  if (axis.gestureCount <= 1) return 86;
  return clamp(axis.avgIntervalMs * 2.5, 46, 112);
}

function applyAxisWheelImpulse(
  axisState: SpringAxis,
  scrollPos: number,
  clientSize: number,
  scrollSize: number,
  delta: number,
  nowMsValue: number,
  profile: CapsuleSizeProfile,
  damping: number,
  edgesOnly: boolean,
  isRebounding: boolean,
): "stretch" | "release" | "ignore" {
  const maxScroll = Math.max(0, scrollSize - clientSize);
  const isScrollable = maxScroll > EDGE_TOLERANCE_PX;
  const atStart = scrollPos <= EDGE_TOLERANCE_PX && delta < 0;
  const atEnd = scrollPos + clientSize >= scrollSize - EDGE_TOLERANCE_PX && delta > 0;
  const atBoundary = atStart || atEnd;

  if (edgesOnly && !atBoundary) {
    if (axisState.pos !== 0 || axisState.vel !== 0 || axisState.drive !== 0) {
      releaseSpringAxis(axisState, profile);
      return "release";
    }
    return "ignore";
  }

  // Update progressive gesture cadence & OS inertia coast detector.
  const dtMs = axisState.lastWheelMs > 0 ? clamp(nowMsValue - axisState.lastWheelMs, 4, 250) : 60;
  const dir = Math.sign(-delta) as -1 | 1;
  const absDelta = Math.abs(delta);
  const instRate = absDelta / (Math.max(dtMs, 8) / 1000);

  if (dir === axisState.gestureDir && dtMs <= GESTURE_CADENCE_WINDOW_MS) {
    axisState.gestureCount += 1;
    axisState.gestureTravelPx += absDelta;
    axisState.avgIntervalMs = axisState.avgIntervalMs * 0.65 + dtMs * 0.35;
    axisState.inputRatePxPerS = axisState.inputRatePxPerS * 0.55 + instRate * 0.45;
  } else {
    axisState.gestureDir = dir;
    axisState.gestureCount = 1;
    axisState.gestureTravelPx = absDelta;
    axisState.avgIntervalMs = 60;
    axisState.inputRatePxPerS = instRate;
    axisState.peakRatePxPerS = 0;
    axisState.decayStreak = 0;
  }

  if (instRate >= axisState.peakRatePxPerS) {
    axisState.peakRatePxPerS = instRate;
    axisState.decayStreak = 0;
  } else if (dtMs <= 34 && absDelta < Math.abs(axisState.lastRawDelta) * 0.92 && absDelta < 65) {
    axisState.decayStreak += 1;
  } else if (absDelta >= Math.abs(axisState.lastRawDelta) * 0.98) {
    axisState.decayStreak = 0;
  }
  axisState.lastRawDelta = delta;
  axisState.lastWheelMs = nowMsValue;

  const maxOffset = profile.effectiveMaxOffset;
  const clampedDelta = dir * Math.min(absDelta, atBoundary ? 92 : 52);
  const pushingOut = axisState.pos === 0 || clampedDelta * axisState.pos > 0;
  const ratio = Math.min(1, Math.abs(axisState.pos) / Math.max(1, maxOffset));

  // Detect small decaying touchpad inertia tails or finger-lift coast tails so rebound isn't stalled after release.
  const tinyInertiaTail =
    absDelta < INERTIA_TAIL_DELTA_PX && (isRebounding || ratio >= INERTIA_SATURATION_RATIO);
  const coastTailAfterFlick =
    axisState.decayStreak >= INERTIA_DECAY_STREAK &&
    axisState.peakRatePxPerS > 450 &&
    instRate < axisState.peakRatePxPerS * 0.36 &&
    absDelta < 18 &&
    (isRebounding || ratio > 0.2);

  if (pushingOut && (tinyInertiaTail || coastTailAfterFlick)) {
    if (axisState.pos !== 0 && !isRebounding) {
      releaseSpringAxis(axisState, profile);
      return "release";
    }
    return "ignore";
  }

  // Reversing scroll direction toward center immediately yields and snaps back attentively.
  const pullingBack = axisState.pos !== 0 && !pushingOut;
  if (pullingBack) {
    if (axisState.drive * axisState.pos > 0) axisState.drive = 0;
    if (axisState.vel * axisState.pos > 0) axisState.vel *= 0.25;
  } else if (pushingOut && axisState.vel * clampedDelta < 0) {
    // Bleed inward return velocity when re-pulling mid-rebound so redirect is smooth without snapping.
    axisState.vel *= 0.35;
  }

  // Directional headroom: smoothstep ramp as scroll approaches either end instead of an abrupt binary cliff.
  const remainingRoom = atBoundary
    ? 0
    : delta < 0
      ? Math.max(0, scrollPos)
      : Math.max(0, maxScroll - scrollPos);
  const edgeProximity =
    !isScrollable || atBoundary ? 1 : smoothstep01(1 - remainingRoom / APPROACH_ZONE_PX);

  // Progressive scroll momentum + subtle touch attentiveness (quiet nudges stay light; sustained pulls build poise).
  const travelProgress = clamp(axisState.gestureTravelPx / 320, 0, 1);
  const cadenceEngagement = clamp((axisState.gestureCount - 1) / 4, 0, 1);
  const impulseAttention = clamp(0.88 + 0.14 * Math.min(1, absDelta / 45) + 0.12 * cadenceEngagement, 0.88, 1.14);
  const midWeight =
    damping * (0.12 + 0.08 * travelProgress) + damping * 0.34 * edgeProximity;
  const boundaryWeight = isScrollable
    ? damping * (0.8 + 0.18 * travelProgress)
    : damping * 0.7;

  // Mid-scroll float tapers smoothly around ~42% of max travel (+ more as edge approaches) so content stays grounded.
  const effectiveRatio = !atBoundary && isScrollable
    ? clamp(Math.abs(axisState.pos) / Math.max(1, maxOffset * (0.42 + 0.58 * edgeProximity)), 0, 1)
    : ratio;

  let effectiveDamping = (atBoundary ? boundaryWeight : midWeight) * impulseAttention;
  if (pullingBack) {
    effectiveDamping = Math.max(effectiveDamping, damping * 0.85) * 1.25;
  }

  const resist = pushingOut ? Math.pow(Math.max(0, 1 - effectiveRatio), RESISTANCE_POWER) : 1;
  axisState.hasReleased = false;
  axisState.phase = pullingBack && Math.abs(axisState.vel) > 0 ? "rebounding" : "stretching";
  axisState.lastScrollable = isScrollable;
  axisState.lastScrollRatio = isScrollable ? clamp(maxScroll / Math.max(200, clientSize), 0, 3) : 0;

  axisState.drive = clamp(
    axisState.drive + clampedDelta * effectiveDamping * DRIVE_GAIN * resist * profile.stretchSpeed,
    -MAX_DRIVE_PX_S2,
    MAX_DRIVE_PX_S2,
  );
  return "stretch";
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

const FLOATING_CAPSULE_GAP_MAX_PX = 9;
const FULL_CAPSULE_GAP_MAX_PX = 6;
const CAPSULE_SHARE_MAX = 0.68;
const CAPSULE_SHARE_SIZE_REDUCTION = 0.08;

interface RubberbandSurface {
  apply(x: number, y: number, stretching: boolean, rebounding: boolean): boolean;
  destroy(): void;
}

function createRubberbandSurface(node: HTMLElement): RubberbandSurface {
  node.classList.add("rubberband-target");
  let stretchingState = false;
  let reboundingState = false;
  let lastX = "0.0px";
  let lastY = "0.0px";

  return {
    apply(x: number, y: number, stretching: boolean, rebounding: boolean): boolean {
      const xVal = `${x.toFixed(1)}px`;
      const yVal = `${y.toFixed(1)}px`;
      const changed =
        stretching !== stretchingState ||
        rebounding !== reboundingState ||
        xVal !== lastX ||
        yVal !== lastY;

      if (stretching !== stretchingState) {
        stretchingState = stretching;
        node.classList.toggle("is-stretching", stretching);
      }
      if (rebounding !== reboundingState) {
        reboundingState = rebounding;
        node.classList.toggle("is-rebounding", rebounding);
      }
      if (xVal !== lastX) {
        lastX = xVal;
        node.style.setProperty("--rubberband-x", xVal);
      }
      if (yVal !== lastY) {
        lastY = yVal;
        node.style.setProperty("--rubberband-y", yVal);
      }
      return changed;
    },
    destroy() {
      node.classList.remove("rubberband-target", "is-stretching", "is-rebounding");
      node.style.removeProperty("--rubberband-x");
      node.style.removeProperty("--rubberband-y");
      stretchingState = false;
      reboundingState = false;
      lastX = "0.0px";
      lastY = "0.0px";
    },
  };
}

let stagePseudoRule: CSSStyleRule | null = null;
let stagePseudoRuleInitialized = false;

function syncStagePseudoBackdrop(appShell: HTMLElement | null, active: boolean, x: number, y: number): void {
  if (typeof document === "undefined" || !appShell) return;
  if (!active || document.documentElement.dataset.window !== "floating") {
    appShell.classList.remove("is-stage-rubberband");
    if (stagePseudoRule && stagePseudoRule.style.transform !== "") {
      stagePseudoRule.style.transform = "";
      stagePseudoRule.style.willChange = "";
    }
    return;
  }
  if (!stagePseudoRuleInitialized && typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in document) {
    stagePseudoRuleInitialized = true;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync('html[data-window="floating"] #app.is-stage-rubberband::before {}');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      stagePseudoRule = sheet.cssRules[0] as CSSStyleRule;
    } catch {
      stagePseudoRule = null;
    }
  }
  if (stagePseudoRule) {
    stagePseudoRule.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    stagePseudoRule.style.willChange = "transform";
  }
  appShell.classList.add("is-stage-rubberband");
}

/**
 * Attaches elastic rubberband overscroll behavior to a scrollable element.
 */
export function attachRubberband(
  element: HTMLElement,
  options: RubberbandOptions = {},
): RubberbandInstance {
  const axis = options.axis ?? "vertical";
  const resolveBaseMaxOffset = () =>
    typeof options.maxOffset === "function" ? options.maxOffset() : (options.maxOffset ?? 44);
  const damping = options.damping ?? 0.35;
  const target = options.target ?? element;
  const listenOn = options.listenOn ?? element;

  const innerSurface = createRubberbandSurface(target);
  const capsuleSurface =
    options.capsuleTarget && options.capsuleTarget !== target
      ? createRubberbandSurface(options.capsuleTarget)
      : null;

  const sizeNode =
    options.capsuleTarget ?? (element.clientHeight > 0 || element.clientWidth > 0 ? element : target);
  const initialMax = resolveBaseMaxOffset();
  let xProfile = measureCapsuleProfile(sizeNode, true, initialMax);
  let yProfile = measureCapsuleProfile(sizeNode, false, initialMax);

  const xAxis = createSpringAxis();
  const yAxis = createSpringAxis();
  let activeStretching = false;
  let activeRebounding = false;
  let frameId: number | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFrameMs = 0;

  const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  const notify = (x: number, y: number, stretching: boolean, rebounding: boolean) => {
    options.onStateChange?.({ x, y, stretching, rebounding });
  };

  const splitAxisOffset = (
    pos: number,
    capsuleLimit: number,
    profile: CapsuleSizeProfile,
  ): [number, number] => {
    if (!capsuleSurface || capsuleLimit <= 0 || pos === 0) return [0, pos];
    const capsuleShare = CAPSULE_SHARE_MAX - CAPSULE_SHARE_SIZE_REDUCTION * profile.sizeFactor;
    const capsule = capsuleLimit * Math.tanh((pos * capsuleShare) / capsuleLimit);
    return [capsule, pos - capsule];
  };

  const clearReleaseTimer = () => {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  };

  const stopLoop = () => {
    clearReleaseTimer();
    if (frameId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
      frameId = null;
    }
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const isAxisStretching = (axisState: SpringAxis) =>
    axisState.vel * axisState.pos > 0 || (axisState.pos === 0 && (axisState.vel !== 0 || axisState.drive !== 0));

  const syncDom = (): boolean => {
    const settled = isAxisSettled(xAxis) && isAxisSettled(yAxis);
    if (settled) {
      resetAxisMotion(xAxis);
      resetAxisMotion(yAxis);
    }

    const active = !settled;
    const stretching = active && (isAxisStretching(xAxis) || isAxisStretching(yAxis));
    const rebounding = active && !stretching;
    activeStretching = stretching;
    activeRebounding = rebounding;

    const capsuleLimit =
      typeof options.capsuleMaxOffset === "function"
        ? options.capsuleMaxOffset()
        : (options.capsuleMaxOffset ?? 0);
    const [capsuleX, innerX] = splitAxisOffset(xAxis.pos, capsuleLimit, xProfile);
    const [capsuleY, innerY] = splitAxisOffset(yAxis.pos, capsuleLimit, yProfile);

    const innerChanged = innerSurface.apply(innerX, innerY, stretching, rebounding);
    const capsuleChanged = capsuleSurface
      ? capsuleSurface.apply(capsuleX, capsuleY, stretching, rebounding)
      : false;
    options.onFrameTransform?.({ capsuleX, capsuleY, innerX, innerY, stretching, rebounding });

    if (innerChanged || capsuleChanged) {
      notify(xAxis.pos, yAxis.pos, stretching, rebounding);
    }
    return settled;
  };

  const cancelImmediate = () => {
    stopLoop();
    const hadMotion =
      xAxis.pos !== 0 ||
      xAxis.vel !== 0 ||
      xAxis.drive !== 0 ||
      yAxis.pos !== 0 ||
      yAxis.vel !== 0 ||
      yAxis.drive !== 0 ||
      activeStretching ||
      activeRebounding;
    if (!hadMotion) return;
    resetAxisMotion(xAxis);
    resetAxisMotion(yAxis);
    activeStretching = false;
    activeRebounding = false;
    innerSurface.apply(0, 0, false, false);
    capsuleSurface?.apply(0, 0, false, false);
    options.onFrameTransform?.({
      capsuleX: 0,
      capsuleY: 0,
      innerX: 0,
      innerY: 0,
      stretching: false,
      rebounding: false,
    });
    notify(0, 0, false, false);
  };

  const runSpringFrame = () => {
    frameId = null;
    fallbackTimer = null;
    if (isShellAnimating()) {
      cancelImmediate();
      return;
    }
    const now = nowMs();
    const dtSeconds = Math.max(0.001, (now - lastFrameMs) / 1000);
    lastFrameMs = now;
    integrateSpringAxis(xAxis, dtSeconds, xProfile);
    integrateSpringAxis(yAxis, dtSeconds, yProfile);
    if (!syncDom()) {
      if (typeof requestAnimationFrame === "function") {
        frameId = requestAnimationFrame(runSpringFrame);
      } else {
        fallbackTimer = setTimeout(runSpringFrame, 16);
      }
    } else {
      clearReleaseTimer();
    }
  };

  const scheduleFrame = () => {
    if (frameId !== null || fallbackTimer !== null) return;
    if (typeof requestAnimationFrame === "function") {
      frameId = requestAnimationFrame(runSpringFrame);
    } else {
      fallbackTimer = setTimeout(runSpringFrame, 16);
    }
  };

  const releaseSpring = () => {
    clearReleaseTimer();
    releaseSpringAxis(xAxis, xProfile);
    releaseSpringAxis(yAxis, yProfile);
    if (!syncDom()) {
      if (frameId === null && fallbackTimer === null) {
        lastFrameMs = nowMs();
      }
      scheduleFrame();
    } else {
      stopLoop();
    }
  };

  const scheduleReleaseTimer = (yActive: boolean, xActive: boolean) => {
    clearReleaseTimer();
    let delayMs = 86;
    if (yActive && xActive) {
      delayMs = Math.max(adaptiveReleaseDelayMs(yAxis), adaptiveReleaseDelayMs(xAxis));
    } else if (yActive) {
      delayMs = adaptiveReleaseDelayMs(yAxis);
    } else if (xActive) {
      delayMs = adaptiveReleaseDelayMs(xAxis);
    }
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      releaseSpring();
    }, delayMs);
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
      if (
        xAxis.pos !== 0 ||
        yAxis.pos !== 0 ||
        xAxis.vel !== 0 ||
        yAxis.vel !== 0 ||
        xAxis.drive !== 0 ||
        yAxis.drive !== 0
      ) {
        releaseSpring();
      }
      return;
    }

    // Re-sample live capsule dimensions once per wheel dispatch (picks up window morph / queue toggle without rAF reads).
    const currentMax = resolveBaseMaxOffset();
    xProfile = measureCapsuleProfile(sizeNode, true, currentMax);
    yProfile = measureCapsuleProfile(sizeNode, false, currentMax);

    const now = nowMs();
    const wasIdle =
      frameId === null &&
      fallbackTimer === null &&
      xAxis.pos === 0 &&
      yAxis.pos === 0 &&
      xAxis.vel === 0 &&
      yAxis.vel === 0 &&
      xAxis.drive === 0 &&
      yAxis.drive === 0;

    // Advance the active spring to the event timestamp so rapid or mid-rebound impulses add to live motion.
    if (!wasIdle && (frameId !== null || fallbackTimer !== null)) {
      const elapsedS = (now - lastFrameMs) / 1000;
      if (elapsedS > 0.0005) {
        integrateSpringAxis(xAxis, elapsedS, xProfile);
        integrateSpringAxis(yAxis, elapsedS, yProfile);
        lastFrameMs = now;
      }
    } else if (wasIdle) {
      lastFrameMs = now;
    }

    const scale = wheelDeltaScale(e, element);
    const deltaY = e.deltaY * scale;
    const deltaX = e.deltaX * scale;
    const edgesOnly = Boolean(options.edgesOnly);

    let yOutcome: "stretch" | "release" | "ignore" = "ignore";
    if (!convertedHorizontal && (axis === "vertical" || axis === "both") && deltaY !== 0) {
      yOutcome = applyAxisWheelImpulse(
        yAxis,
        element.scrollTop,
        element.clientHeight,
        element.scrollHeight,
        deltaY,
        now,
        yProfile,
        damping,
        edgesOnly,
        activeRebounding,
      );
    }

    const horizontalDelta = convertedHorizontal ? deltaY : deltaX;
    let xOutcome: "stretch" | "release" | "ignore" = "ignore";
    if ((axis === "horizontal" || axis === "both") && horizontalDelta !== 0) {
      xOutcome = applyAxisWheelImpulse(
        xAxis,
        element.scrollLeft,
        element.clientWidth,
        element.scrollWidth,
        horizontalDelta,
        now,
        xProfile,
        damping,
        edgesOnly,
        activeRebounding,
      );
    }

    const hasStretch = yOutcome === "stretch" || xOutcome === "stretch";
    const hasRelease = yOutcome === "release" || xOutcome === "release";

    if (hasStretch) {
      if (wasIdle) {
        integrateSpringAxis(xAxis, INITIAL_STEP_DT_S, xProfile);
        integrateSpringAxis(yAxis, INITIAL_STEP_DT_S, yProfile);
        lastFrameMs = now;
      }
      if (!syncDom()) {
        scheduleReleaseTimer(yOutcome === "stretch", xOutcome === "stretch");
        scheduleFrame();
      } else {
        stopLoop();
      }
    } else if (hasRelease) {
      releaseSpring();
    } else if (!wasIdle && !syncDom()) {
      scheduleFrame();
    }
  };

  const handleScrollEnd = () => {
    if (
      xAxis.pos === 0 &&
      yAxis.pos === 0 &&
      xAxis.vel === 0 &&
      yAxis.vel === 0 &&
      xAxis.drive === 0 &&
      yAxis.drive === 0
    ) {
      return;
    }
    const lastInput = Math.max(xAxis.lastWheelMs, yAxis.lastWheelMs);
    if (nowMs() - lastInput >= SCROLLEND_QUIET_MS) {
      releaseSpring();
    }
  };

  const onWindowMorph = (event: Event) => {
    if ((event as CustomEvent<{ active?: boolean }>).detail?.active) {
      cancelImmediate();
    }
  };

  listenOn.addEventListener("wheel", handleWheel, { passive: true });
  element.addEventListener("scrollend", handleScrollEnd, { passive: true });
  if (typeof window !== "undefined") {
    window.addEventListener("sonora:window-morph", onWindowMorph);
  }

  return {
    destroy() {
      listenOn.removeEventListener("wheel", handleWheel);
      element.removeEventListener("scrollend", handleScrollEnd);
      if (typeof window !== "undefined") {
        window.removeEventListener("sonora:window-morph", onWindowMorph);
      }
      stopLoop();
      resetAxisMotion(xAxis);
      resetAxisMotion(yAxis);
      activeStretching = false;
      activeRebounding = false;
      innerSurface.destroy();
      capsuleSurface?.destroy();
      options.onFrameTransform?.({
        capsuleX: 0,
        capsuleY: 0,
        innerX: 0,
        innerY: 0,
        stretching: false,
        rebounding: false,
      });
      notify(0, 0, false, false);
    },
    reset() {
      releaseSpring();
    },
    cancel() {
      cancelImmediate();
    },
    get offset() {
      return { x: xAxis.pos, y: yAxis.pos };
    },
  };
}

const ATTACHED_ELEMENTS = new WeakSet<HTMLElement>();

function spanScaledMaxOffset(node: HTMLElement, isHorizontal: boolean, minPx: number, maxPx: number): number {
  const span = isHorizontal ? node.clientWidth : node.clientHeight;
  if (span <= 0) return Math.round((minPx + maxPx) * 0.5);
  const t = clamp((span - 280) / (900 - 280), 0, 1);
  return minPx + (maxPx - minPx) * t;
}

/**
 * Initializes rubberband UX across all major scroll areas in the app.
 */
export function initRubberbandUX(root: ParentNode = document): void {
  const selectors: Array<{
    sel: string;
    axis: "vertical" | "horizontal" | "both";
    target?: string;
    capsuleTarget?: string;
    listenOnCapsule?: boolean;
    maxOffset?: number | ((el: HTMLElement, capsule?: HTMLElement) => number);
    damping?: number;
    edgesOnly?: boolean;
  }> = [
    // Float the middle glass capsule within the shell gap and absorb deep overscroll in the clipped inner content.
    {
      sel: "main.main",
      axis: "vertical",
      target: ".main__scroll-content",
      capsuleTarget: "main.main",
      maxOffset: (el, capsule) => spanScaledMaxOffset(capsule ?? el, false, 19, 26),
      damping: 0.3,
    },
    // Float the right queue capsule within the shell gap while clipping scrolled rows cleanly inside .queue-panel__list.
    {
      sel: ".queue-panel__list",
      axis: "vertical",
      target: ".queue-panel__list-content",
      capsuleTarget: ".queue-panel",
      listenOnCapsule: true,
      maxOffset: (el, capsule) => spanScaledMaxOffset(capsule ?? el, false, 18, 24),
      damping: 0.32,
    },
    {
      sel: ".shelf",
      axis: "horizontal",
      maxOffset: (el) => spanScaledMaxOffset(el, true, 18, 26),
      edgesOnly: true,
    },
  ];

  const mainControllers: Array<{ el: HTMLElement; instance: RubberbandInstance }> = [];
  /**
   * Every attachment, so it can be let go once its element leaves the page.
   * Each one listens on the window, and that listener holds the element and,
   * through it, the whole page it was part of. Views throw their shelves away
   * on every visit (Home also on every refresh), so without this each visit
   * kept a full copy of the old page alive: hundreds of MB over a long session.
   */
  const controllers: Array<{ el: HTMLElement; instance: RubberbandInstance }> = [];

  const releaseDetached = () => {
    for (let i = controllers.length - 1; i >= 0; i--) {
      const { el, instance } = controllers[i];
      if (el.isConnected) continue;
      controllers.splice(i, 1);
      instance.destroy();
      // Attached again if the same element is ever shown again.
      ATTACHED_ELEMENTS.delete(el);
    }
  };

  const attachMatches = (node: ParentNode) => {
    for (const { sel, axis, target, capsuleTarget, listenOnCapsule, maxOffset, damping, edgesOnly } of selectors) {
      const elements = node.querySelectorAll<HTMLElement>(sel);
      elements.forEach((el) => {
        if (!ATTACHED_ELEMENTS.has(el)) {
          const targetElement = target
            ? (el.querySelector<HTMLElement>(target) ?? el.closest<HTMLElement>(target))
            : el;
          if (!targetElement) return;
          const capsuleElement = capsuleTarget
            ? (el.matches(capsuleTarget)
                ? el
                : (el.closest<HTMLElement>(capsuleTarget) ??
                    el.querySelector<HTMLElement>(capsuleTarget) ??
                    undefined))
            : undefined;
          ATTACHED_ELEMENTS.add(el);

          const isMain = el.matches("main.main");
          const isQueueList = el.matches(".queue-panel__list");
          const isShelf = el.matches(".shelf");
          const appShell = isMain ? el.closest<HTMLElement>("#app") : null;
          const ambientArt = appShell?.querySelector<HTMLElement>(".ambient-art") ?? null;
          const ambientSurface = ambientArt ? createRubberbandSurface(ambientArt) : null;

          const instance = attachRubberband(el, {
            axis,
            target: targetElement,
            capsuleTarget: capsuleElement,
            capsuleMaxOffset: capsuleElement
              ? () =>
                  typeof document !== "undefined" && document.documentElement.dataset.window === "floating"
                    ? FLOATING_CAPSULE_GAP_MAX_PX
                    : FULL_CAPSULE_GAP_MAX_PX
              : undefined,
            listenOn: listenOnCapsule && capsuleElement ? capsuleElement : el,
            maxOffset:
              typeof maxOffset === "function" ? () => maxOffset(el, capsuleElement) : maxOffset,
            damping,
            edgesOnly,
            shouldHandle: isMain
              ? (event) => {
                  if (isShellAnimating()) return false;
                  if (document.documentElement.hasAttribute("data-immersive")) return false;
                  if (el.querySelector(".now-playing")) return false;
                  if (el.clientHeight <= 0) return false;
                  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return false;
                  if (event.target instanceof Element && event.target.closest("dialog, .song-context-menu")) {
                    return false;
                  }
                  return true;
                }
              : isQueueList
                ? (event) =>
                    !isShellAnimating() &&
                    el.clientHeight > 0 &&
                    Math.abs(event.deltaY) >= Math.abs(event.deltaX)
                : isShelf
                  ? () => !isShellAnimating() && el.scrollWidth > el.clientWidth + EDGE_TOLERANCE_PX
                  : () => !isShellAnimating(),
            onFrameTransform: isMain
              ? ({ capsuleX, capsuleY, stretching, rebounding }) => {
                  const active =
                    typeof document !== "undefined" &&
                    document.documentElement.dataset.window === "floating" &&
                    (stretching || rebounding);
                  if (ambientSurface) {
                    if (active) {
                      ambientSurface.apply(capsuleX, capsuleY, stretching, rebounding);
                    } else {
                      ambientSurface.apply(0, 0, false, false);
                    }
                  }
                  syncStagePseudoBackdrop(appShell, active, capsuleX, capsuleY);
                }
              : undefined,
          });
          controllers.push({ el, instance });

          if (isMain) {
            mainControllers.push({ el, instance });
            if (typeof window !== "undefined") {
              const onHashChange = () => {
                if (!el.isConnected) {
                  window.removeEventListener("hashchange", onHashChange);
                  return;
                }
                instance.cancel();
              };
              window.addEventListener("hashchange", onHashChange);
            }
          }
        }
      });
    }
  };

  attachMatches(root);

  // Watch for dynamically added scroll containers (e.g. shelves or route transitions)
  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver((mutations) => {
      let removed = false;
      for (const m of mutations) {
        if (m.type === "childList") {
          if (m.removedNodes.length > 0) removed = true;
          m.addedNodes.forEach((node) => {
            if (node instanceof HTMLElement) {
              attachMatches(node);
            }
          });
        }
      }
      if (removed) releaseDetached();
      for (let i = mainControllers.length - 1; i >= 0; i--) {
        const entry = mainControllers[i];
        if (!entry.el.isConnected) {
          mainControllers.splice(i, 1);
        } else if (entry.el.querySelector(".now-playing")) {
          entry.instance.cancel();
        }
      }
    });

    observer.observe(root, { childList: true, subtree: true });
  }
}
