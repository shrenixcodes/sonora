// @vitest-environment-options {"url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const BRIDGE_SOURCE = readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/ytm_bridge.js"), "utf-8");

type BridgeWindow = Window & {
  __sonoraBridge?: { exec(action: string, value?: unknown): void };
  __TAURI_INTERNALS__?: { invoke: ReturnType<typeof vi.fn> };
};
const win = window as BridgeWindow;

const playing = new WeakSet<HTMLMediaElement>();
const media = HTMLMediaElement.prototype;
Object.defineProperty(media, "play", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    playing.add(this);
    return Promise.resolve();
  },
});
Object.defineProperty(media, "pause", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    playing.delete(this);
  },
});
Object.defineProperty(media, "paused", { configurable: true, get(this: HTMLMediaElement) { return !playing.has(this); } });
Object.defineProperty(media, "currentSrc", { configurable: true, get: () => "blob:https://music.youtube.com/stream" });

const param = () => ({ value: 0, setTargetAtTime: vi.fn() });
const node = () => ({
  type: "",
  frequency: param(),
  Q: param(),
  gain: param(),
  threshold: param(),
  knee: param(),
  ratio: param(),
  attack: param(),
  release: param(),
  connect: vi.fn(),
});

/** Like the browser's: an element can be wired once, ever, and a closed engine never runs again. */
const wired = new WeakSet<object>();
class FakeAudioContext {
  static made: FakeAudioContext[] = [];
  state = "running";
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  element: object | null = null;
  constructor() {
    FakeAudioContext.made.push(this);
  }
  async resume() {
    if (this.state !== "closed") this.state = "running";
  }
  async suspend() {
    if (this.state !== "closed") this.state = "suspended";
  }
  async close() {
    this.state = "closed";
  }
  createMediaElementSource(element: object) {
    if (wired.has(element)) throw new DOMException("already connected", "InvalidStateError");
    wired.add(element);
    this.element = element;
    return node();
  }
  createBiquadFilter = node;
  createGain = node;
  createDynamicsCompressor = node;
}

/** Elements the browser has thrown away, as the garbage collector would report them. */
let collect: (element: object) => void = () => {};
class FakeFinalizationRegistry {
  private readonly held = new Map<object, unknown>();
  constructor(private readonly cleanup: (held: unknown) => void) {
    collect = (element) => {
      if (this.held.has(element)) this.cleanup(this.held.get(element));
      this.held.delete(element);
    };
  }
  register(element: object, held: unknown) {
    this.held.set(element, held);
  }
}

const fire = (element: HTMLElement, ...types: string[]) => types.forEach((type) => element.dispatchEvent(new Event(type)));
const host = () => document.getElementById("movie_player")!;
/** What YouTube Music does at some song changes: a brand-new <video>, and the old one removed. */
function swapTo(next: HTMLVideoElement) {
  host().querySelector("video")?.remove();
  host().appendChild(next);
  vi.advanceTimersByTime(600);
  void next.play();
  fire(next, "play", "playing");
}
const states = () => FakeAudioContext.made.map((ctx) => ctx.state);

describe("audio engines when YouTube Music swaps its player", () => {
  const originalJsonParse = JSON.parse;
  let first: HTMLVideoElement;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    FakeAudioContext.made = [];
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("FinalizationRegistry", FakeFinalizationRegistry);
    win.__TAURI_INTERNALS__ = { invoke: vi.fn(() => Promise.resolve()) };
    document.body.innerHTML = `<div id="movie_player"><video></video></div>`;
    first = document.querySelector("video")!;
    delete win.__sonoraBridge;
    new Function(BRIDGE_SOURCE)();
    vi.advanceTimersByTime(600);
    void first.play();
    fire(first, "play", "playing");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    JSON.parse = originalJsonParse;
    delete win.__TAURI_INTERNALS__;
    delete win.__sonoraBridge;
  });

  // Seen in the app: 45 engines, each with its own audio thread, after a night.
  it("keeps only the current player's engine running", async () => {
    for (let i = 0; i < 5; i++) swapTo(document.createElement("video"));
    await vi.advanceTimersByTimeAsync(0);
    expect(states().filter((state) => state === "running")).toHaveLength(1);
    expect(FakeAudioContext.made.at(-1)!.state).toBe("running");
  });

  it("closes an engine only once its player is gone, never while the page may reuse it", async () => {
    swapTo(document.createElement("video"));
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(states()).toEqual(["suspended", "running"]);

    collect(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(states()).toEqual(["closed", "running"]);
  });

  it("wakes the same engine when the page brings an old player back", async () => {
    swapTo(document.createElement("video"));
    await vi.advanceTimersByTimeAsync(0);
    swapTo(first);
    await vi.advanceTimersByTimeAsync(0);

    // A new engine could not be wired to it, and would leave an orphan running.
    expect(FakeAudioContext.made).toHaveLength(2);
    expect(states()).toEqual(["running", "suspended"]);
  });

  it("wakes an engine whose sleep had not finished yet", async () => {
    const second = document.createElement("video");
    let finishSleep = () => {};
    FakeAudioContext.made[0].suspend = function (this: FakeAudioContext) {
      return new Promise<void>((resolve) => {
        finishSleep = () => {
          this.state = "suspended";
          resolve();
        };
      });
    };
    const resume = vi.spyOn(FakeAudioContext.made[0], "resume");
    swapTo(second);
    swapTo(first);
    expect(resume).toHaveBeenCalled();
    finishSleep();
  });

  it("reports once per event from a player that came back", () => {
    swapTo(document.createElement("video"));
    swapTo(first);
    const invoke = win.__TAURI_INTERNALS__!.invoke;
    invoke.mockClear();
    fire(first, "seeked");
    const reasons = invoke.mock.calls.map(([, args]) => (args as { state: { reason: string } }).state.reason);
    expect(reasons).toEqual(["seeked"]);
  });

  it("does not leave an engine behind when a player cannot be wired", async () => {
    const foreign = document.createElement("video");
    wired.add(foreign); // already connected by someone else
    swapTo(foreign);
    await vi.advanceTimersByTimeAsync(0);
    expect(states()).toEqual(["suspended", "closed"]);
  });
});
