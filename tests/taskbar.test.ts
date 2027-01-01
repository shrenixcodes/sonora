import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, listen } = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

import { likes } from "../src/lib/likes";
import { playerEngine } from "../src/lib/playback/engine";
import { initTaskbarButtons, taskbarButtons, type TaskbarButton } from "../src/lib/taskbar";
import type { PlaybackState, Track } from "../src/types/music";

const song: Track = { id: "song-1", title: "Starboy", artist: "The Weeknd", duration: 230 };
const playing: PlaybackState = { ...playerEngine.currentState, currentTrack: song, status: "playing", isAd: false };

describe("the buttons under the taskbar preview", () => {
  it("follow the song, its like and the playback state", () => {
    expect(taskbarButtons(playing, () => true)).toEqual({
      hasTrack: true,
      isLiked: true,
      isPlaying: true,
      canSkip: true,
      repeat: "off",
    });
    expect(taskbarButtons({ ...playing, status: "paused" }, () => false)).toMatchObject({
      isLiked: false,
      isPlaying: false,
    });
    expect(taskbarButtons({ ...playing, currentTrack: null }, () => true)).toMatchObject({
      hasTrack: false,
      isLiked: false,
    });
  });

  it("do not skip an ad", () => {
    expect(taskbarButtons({ ...playing, isAd: true }, () => false).canSkip).toBe(false);
  });

  describe("in the app", () => {
    let state = playing;
    const sent = () =>
      invoke.mock.calls.filter(([command]) => command === "set_taskbar_buttons").map(([, args]) => args.buttons);

    beforeEach(() => {
      state = playing;
      localStorage.clear();
      vi.spyOn(playerEngine, "currentState", "get").mockImplementation(() => state);
      vi.spyOn(playerEngine, "currentTrack", "get").mockImplementation(() => state.currentTrack);
      invoke.mockClear();
      listen.mockClear();
      initTaskbarButtons();
    });

    afterEach(() => {
      playerEngine.clear();
      likes.clear();
      vi.restoreAllMocks();
    });

    it("are only sent to Windows when they change", () => {
      expect(sent()).toHaveLength(1);
      state = { ...playing, currentTime: 12 };
      playerEngine.emit("stateChange", state);
      expect(sent()).toHaveLength(1);

      state = { ...playing, status: "paused" };
      playerEngine.emit("stateChange", state);
      expect(sent()).toHaveLength(2);
      expect(sent()[1].isPlaying).toBe(false);

      state = { ...state, repeat: "one" };
      playerEngine.emit("stateChange", state);
      expect(sent()).toHaveLength(3);
      expect(sent()[2].repeat).toBe("one");
    });

    it("show a like made anywhere in Sonora", () => {
      vi.spyOn(likes, "isLiked").mockReturnValue(true);
      likes.emit("change", [{ trackId: song.id, isLiked: true }]);
      expect(sent().at(-1).isLiked).toBe(true);
    });

    it("do what the player bar's buttons do", () => {
      const actions: Record<TaskbarButton, ReturnType<typeof vi.spyOn>> = {
        like: vi.spyOn(likes, "toggle").mockReturnValue(true),
        previous: vi.spyOn(playerEngine, "previous").mockImplementation(() => {}),
        "play-pause": vi.spyOn(playerEngine, "togglePlay").mockImplementation(() => {}),
        next: vi.spyOn(playerEngine, "next").mockImplementation(() => {}),
        repeat: vi.spyOn(playerEngine, "cycleRepeat").mockImplementation(() => {}),
      };
      const [event, press] = listen.mock.calls[0];
      expect(event).toBe("sonora://taskbar-button");
      for (const [button, action] of Object.entries(actions)) {
        press({ payload: button });
        expect(action, button).toHaveBeenCalledTimes(1);
      }
      expect(actions.like).toHaveBeenCalledWith(song);
    });
  });
});
