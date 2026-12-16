// @vitest-environment-options {"url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const BRIDGE_SOURCE = readFileSync(path.resolve(import.meta.dirname, "../src-tauri/src/ytm_bridge.js"), "utf-8");

type BridgeWindow = Window & {
  __sonoraBridge?: { exec(action: string, value?: unknown): void; output(name: string | null): Promise<string> };
  __TAURI_INTERNALS__?: { invoke: ReturnType<typeof vi.fn> };
};
const win = window as BridgeWindow;

const playing = new WeakSet<HTMLMediaElement>();
const media = HTMLMediaElement.prototype as HTMLMediaElement & { setSinkId?: unknown };
Object.defineProperty(media, "play", {
  configurable: true,
  writable: true,
  value(this: HTMLMediaElement) {
    playing.add(this);
    return Promise.resolve();
  },
});
Object.defineProperty(media, "pause", { configurable: true, writable: true, value(this: HTMLMediaElement) { playing.delete(this); } });
Object.defineProperty(media, "paused", { configurable: true, get(this: HTMLMediaElement) { return !playing.has(this); } });
Object.defineProperty(media, "currentSrc", { configurable: true, get: () => "blob:https://music.youtube.com/stream" });

/** The computer's output devices as the browser lists them: it adds "(Bluetooth)" or a USB id to Windows' names. */
const SPEAKERS = { id: "id-speakers", label: "Speakers (USB-Audio-1.0) (12d1:3a06)" };
const EARBUDS = { id: "id-earbuds", label: "Headphones (Galaxy Buds2) (Bluetooth)" };
const MONITOR = { id: "id-monitor", label: "DELL U2723QE (NVIDIA High Definition Audio)" };
let connected: Array<{ id: string; label: string }> = [];
let mayListDevices = true;

class FakeMediaDevices extends EventTarget {
  enumerateDevices = vi.fn(async () => [
    { kind: "audioinput", deviceId: "", label: "" },
    ...(mayListDevices
      ? [
          { kind: "audiooutput", deviceId: "default", label: `Default - ${SPEAKERS.label}` },
          { kind: "audiooutput", deviceId: "communications", label: `Communications - ${SPEAKERS.label}` },
          ...connected.map(({ id, label }) => ({ kind: "audiooutput", deviceId: id, label })),
        ]
      : [{ kind: "audiooutput", deviceId: "", label: "" }]),
  ]);
}
let mediaDevices: FakeMediaDevices;

const switchSink = (target: { sinkId: string }, id: string) => {
  if (id !== "" && !connected.some((device) => device.id === id)) throw new DOMException("not found", "NotFoundError");
  target.sinkId = id;
};

const param = () => ({ value: 0, setTargetAtTime: vi.fn() });
const node = () => ({
  type: "", frequency: param(), Q: param(), gain: param(), threshold: param(), knee: param(),
  ratio: param(), attack: param(), release: param(), connect: vi.fn(),
});

class FakeAudioContext extends EventTarget {
  static made: FakeAudioContext[] = [];
  state = "running";
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  sinkId: string;
  resumed = 0;
  constructor(options: { sinkId?: string } = {}) {
    super();
    this.sinkId = options.sinkId ?? "";
    FakeAudioContext.made.push(this);
  }
  setSinkId = vi.fn(async (id: string) => switchSink(this, id));
  async resume() {
    this.resumed += 1;
    this.state = "running";
  }
  async suspend() {
    this.state = "suspended";
  }
  async close() {
    this.state = "closed";
  }
  createMediaElementSource = node;
  createBiquadFilter = node;
  createGain = node;
  createDynamicsCompressor = node;
  /** What the browser does when the engine's device goes away or fails: it stops, and does not move elsewhere. */
  fail() {
    this.state = "suspended";
    this.dispatchEvent(new Event("error"));
  }
}
const engine = () => FakeAudioContext.made.at(-1)!;

const settle = () => vi.advanceTimersByTimeAsync(0);
async function unplug(device: { id: string }) {
  connected = connected.filter(({ id }) => id !== device.id);
  for (const ctx of FakeAudioContext.made) if (ctx.sinkId === device.id) ctx.fail();
  mediaDevices.dispatchEvent(new Event("devicechange"));
  await settle();
}
async function plugIn(device: { id: string; label: string }) {
  connected.push(device);
  mediaDevices.dispatchEvent(new Event("devicechange"));
  await settle();
}

const host = () => document.getElementById("movie_player")!;
const fire = (element: HTMLElement, ...types: string[]) => types.forEach((type) => element.dispatchEvent(new Event(type)));
function swapTo(next: HTMLVideoElement) {
  host().querySelector("video")?.remove();
  host().appendChild(next);
  vi.advanceTimersByTime(600);
  void next.play();
  fire(next, "play", "playing");
}
const pick = (name: string | null) => win.__sonoraBridge!.output(name);

describe("the output device picked in Sonora", () => {
  const originalJsonParse = JSON.parse;

  const start = () => {
    document.body.innerHTML = `<div id="movie_player"><video></video></div>`;
    delete win.__sonoraBridge;
    new Function(BRIDGE_SOURCE)();
    vi.advanceTimersByTime(600);
    const video = document.querySelector("video")!;
    void video.play();
    fire(video, "play", "playing");
    return video;
  };

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    FakeAudioContext.made = [];
    connected = [SPEAKERS, EARBUDS, MONITOR];
    mayListDevices = true;
    mediaDevices = new FakeMediaDevices();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
    vi.stubGlobal("AudioContext", FakeAudioContext);
    win.__TAURI_INTERNALS__ = { invoke: vi.fn(() => Promise.resolve()) };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    JSON.parse = originalJsonParse;
    Reflect.deleteProperty(navigator, "mediaDevices");
    delete media.setSinkId;
    delete win.__TAURI_INTERNALS__;
    delete win.__sonoraBridge;
  });

  it("is where this page plays, whatever the browser adds to its name", async () => {
    start();
    expect(await pick("Headphones (Galaxy Buds2)")).toBe("playing");
    expect(engine().sinkId).toBe(EARBUDS.id);
    expect(await pick("Speakers (USB-Audio-1.0)")).toBe("playing");
    expect(engine().sinkId).toBe(SPEAKERS.id);
    expect(await pick("DELL U2723QE (NVIDIA High Definition Audio)")).toBe("playing");
    expect(engine().sinkId).toBe(MONITOR.id);
    expect(engine().state).toBe("running");

    expect(await pick(null)).toBe("default");
    expect(engine().sinkId).toBe("");
  });

  it("is never mistaken for another device whose name starts the same", async () => {
    start();
    expect(await pick("Speakers")).toBe("waiting");
    expect(engine().sinkId).toBe("");
    connected = [{ id: "id-other", label: "Headphones (Galaxy Buds2 Pro) (Bluetooth)" }, ...connected];
    expect(await pick("Headphones (Galaxy Buds2)")).toBe("playing");
    expect(engine().sinkId).toBe(EARBUDS.id);
  });

  it("is left to Windows, and nothing is asked of the browser, until one is picked", async () => {
    const listen = vi.spyOn(mediaDevices, "addEventListener");
    start();
    swapTo(document.createElement("video"));
    win.__sonoraBridge!.exec("pause");
    win.__sonoraBridge!.exec("play");
    await settle();
    expect(FakeAudioContext.made.flatMap((ctx) => ctx.setSinkId.mock.calls)).toEqual([]);
    expect(mediaDevices.enumerateDevices).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("is where a new player starts too, without a moment on another device", async () => {
    start();
    await pick("Headphones (Galaxy Buds2)");
    swapTo(document.createElement("video"));
    expect(FakeAudioContext.made).toHaveLength(2);
    expect(engine().sinkId).toBe(EARBUDS.id);
    expect(engine().setSinkId).not.toHaveBeenCalled();
  });

  // Reported by the audit: earbuds were forgotten after one disconnect.
  it("gives way to the default while it is switched off and takes over again when it is back", async () => {
    start();
    await pick("Headphones (Galaxy Buds2)");
    for (let i = 0; i < 2; i++) {
      await unplug(EARBUDS);
      expect(engine().sinkId).toBe("");
      expect(engine().state).toBe("running");
      await plugIn(EARBUDS);
      expect(engine().sinkId).toBe(EARBUDS.id);
      expect(engine().state).toBe("running");
      await vi.advanceTimersByTimeAsync(10_000);
    }
    // Not any more once another choice was made.
    await unplug(EARBUDS);
    await pick(null);
    await plugIn(EARBUDS);
    expect(engine().sinkId).toBe("");
  });

  it("is used as soon as it connects when it was off all along", async () => {
    connected = [SPEAKERS];
    start();
    expect(await pick("Headphones (Galaxy Buds2)")).toBe("waiting");
    expect(engine().sinkId).toBe("");
    await plugIn(EARBUDS);
    expect(engine().sinkId).toBe(EARBUDS.id);
  });

  it("is found by a player the page brings back, even if it changed meanwhile", async () => {
    const first = start();
    await pick("Headphones (Galaxy Buds2)");
    swapTo(document.createElement("video"));
    await unplug(EARBUDS);
    swapTo(first);
    await settle();
    const [firstEngine] = FakeAudioContext.made;
    expect(firstEngine.sinkId).toBe("");
    expect(firstEngine.state).toBe("running");
  });

  it("plays there without Sonora's sound engine as well", async () => {
    const sinks = new WeakMap<object, string>();
    Object.defineProperty(media, "sinkId", { configurable: true, get(this: object) { return sinks.get(this) ?? ""; } });
    media.setSinkId = async function (this: object, id: string) {
      sinks.set(this, id);
    };
    localStorage.setItem("sonora:audio_config", JSON.stringify({ quality: "high", profile: "off", normalizeVolume: false }));
    const video = start() as HTMLVideoElement & { sinkId: string };
    expect(FakeAudioContext.made).toHaveLength(0);
    expect(await pick("Headphones (Galaxy Buds2)")).toBe("playing");
    expect(video.sinkId).toBe(EARBUDS.id);

    const next = document.createElement("video") as HTMLVideoElement & { sinkId: string };
    swapTo(next);
    await settle();
    expect(next.sinkId).toBe(EARBUDS.id);
    Reflect.deleteProperty(media, "sinkId");
  });

  it("says so when the browser keeps the devices to itself, and changes nothing", async () => {
    mayListDevices = false;
    start();
    expect(await pick("Headphones (Galaxy Buds2)")).toBe("hidden");
    expect(engine().setSinkId).not.toHaveBeenCalled();
  });

  it("does not restart over and over on a device that keeps failing", async () => {
    start();
    await pick("Headphones (Galaxy Buds2)");
    const ctx = engine();
    const resume = ctx.resume.bind(ctx);
    ctx.resume = async () => {
      await resume();
      ctx.fail();
    };
    ctx.resumed = 0;
    ctx.fail();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ctx.resumed).toBeGreaterThan(2);
    expect(ctx.resumed).toBeLessThan(15);
  });
});
