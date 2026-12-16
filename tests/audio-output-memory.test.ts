import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, mediaDevices } = vi.hoisted(() => {
  const mediaDevices = new EventTarget();
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
  return { invoke: vi.fn(), mediaDevices };
});
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
  invoke,
}));

import { audioDevices, type AudioOutputDevice } from "../src/lib/audio-devices";
import { storage } from "../src/lib/storage";

const device = (id: string, isDefault = false): AudioOutputDevice => ({
  id,
  name: id,
  description: "",
  deviceType: "earbuds",
  transport: "bluetooth",
  isDefault,
});
const speakers = device("speakers", true);
const earbuds = device("earbuds");

/** Sonora's Rust side: it remembers the choice, and reports it as selected only while the device is connected. */
let connected: AudioOutputDevice[] = [];
let known: AudioOutputDevice[] = [];
let chosen: AudioOutputDevice | null = null;
const snapshot = () => {
  const match = connected.find(({ id }) => id === chosen?.id) ?? connected.find(({ name }) => name === chosen?.name);
  return {
    devices: connected,
    selectedDeviceId: match?.id ?? null,
    effectiveDeviceId: match?.id ?? speakers.id,
    canRoutePerApp: true,
  };
};

describe("the output device picked in Sonora is remembered", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("sonora:discord_rpc_migrated", "true");
    audioDevices.resetForTest();
    connected = [speakers, earbuds];
    known = [speakers, earbuds];
    chosen = null;
    invoke.mockReset();
    invoke.mockImplementation(async (command: string, args?: { deviceId: string | null }) => {
      if (command === "set_audio_output_device") {
        const id = args?.deviceId ?? null;
        const device = known.find((one) => one.id === id) ?? null;
        if (id !== null && !device) throw "Selected audio output device is no longer connected.";
        chosen = device;
      }
      return snapshot();
    });
  });

  it("through a disconnect, and shown again once it is back", async () => {
    await audioDevices.init();
    await audioDevices.select(earbuds.id);

    connected = [speakers];
    await audioDevices.refresh();
    expect(audioDevices.activeDevice.id).toBe(speakers.id);
    expect(storage.getSettings().audioOutputDeviceId).toBe(earbuds.id);

    connected = [speakers, earbuds];
    mediaDevices.dispatchEvent(new Event("devicechange"));
    await vi.waitFor(() => expect(audioDevices.activeDevice.id).toBe(earbuds.id));
    expect(audioDevices.snapshot.selectedDeviceId).toBe(earbuds.id);
  });

  it("when it is still off as Sonora starts", async () => {
    storage.saveSettings({ audioOutputDeviceId: earbuds.id });
    connected = [speakers];
    await audioDevices.init();
    expect(chosen).toBe(earbuds);
    expect(audioDevices.snapshot).toMatchObject({ selectedDeviceId: null, effectiveDeviceId: speakers.id, error: null });
    expect(storage.getSettings().audioOutputDeviceId).toBe(earbuds.id);

    connected = [speakers, earbuds];
    await audioDevices.refresh();
    expect(audioDevices.activeDevice.id).toBe(earbuds.id);
  });

  it("without an error at every start when Windows no longer knows it", async () => {
    storage.saveSettings({ audioOutputDeviceId: "gone" });
    await audioDevices.init();
    expect(audioDevices.snapshot).toMatchObject({ selectedDeviceId: null, error: null, busy: false });
  });

  it("under the new id Windows can give a Bluetooth device when it comes back", async () => {
    storage.saveSettings({ audioOutputDeviceId: earbuds.id });
    connected = [speakers, { ...earbuds, id: "earbuds-2" }];
    await audioDevices.init();
    expect(audioDevices.snapshot.selectedDeviceId).toBe("earbuds-2");
    expect(storage.getSettings().audioOutputDeviceId).toBe("earbuds-2");
  });

  it("even when Sonora's interface reloads with another choice still in place", async () => {
    chosen = speakers;
    storage.saveSettings({ audioOutputDeviceId: earbuds.id });
    await audioDevices.init();
    expect(chosen).toBe(earbuds);
    expect(storage.getSettings().audioOutputDeviceId).toBe(earbuds.id);
  });

  it("until another choice is made", async () => {
    storage.saveSettings({ audioOutputDeviceId: earbuds.id });
    connected = [speakers];
    await audioDevices.init();
    await audioDevices.select(null);
    expect(chosen).toBeNull();
    expect(storage.getSettings().audioOutputDeviceId).toBeNull();
  });
});
