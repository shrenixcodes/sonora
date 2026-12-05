import { describe, it, expect, vi } from "vitest";
import { createPlayer } from "../src/components/player";
import { playerEngine } from "../src/lib/playback/engine";

describe("player progress", () => {
  it("redraws once per second of playback, not on every engine tick", () => {
    globalThis.ResizeObserver ??= class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    const player = createPlayer();
    document.body.appendChild(player);
    const label = player.querySelectorAll<HTMLElement>(".player__time")[0];

    playerEngine.emit("timeUpdate", { currentTime: 10.1, duration: 200 });
    expect(label.textContent).toBe("0:10");

    // A marker the in-between ticks would overwrite if they still drew.
    label.textContent = "untouched";
    playerEngine.emit("timeUpdate", { currentTime: 10.35, duration: 200 });
    playerEngine.emit("timeUpdate", { currentTime: 10.6, duration: 200 });
    expect(label.textContent).toBe("untouched");

    playerEngine.emit("timeUpdate", { currentTime: 11.02, duration: 200 });
    expect(label.textContent).toBe("0:11");

    // A new duration (another track) draws even within the same second.
    label.textContent = "untouched";
    playerEngine.emit("timeUpdate", { currentTime: 11.5, duration: 180 });
    expect(label.textContent).toBe("0:11");
    player.remove();
  });
  it("empties the bar for a song of unknown length instead of keeping the last song's spot", () => {
    const player = createPlayer();
    document.body.appendChild(player);
    const bar = player.querySelector<HTMLElement>(".player__progress-bar")!;

    playerEngine.emit("timeUpdate", { currentTime: 190, duration: 200 });
    expect(bar.style.getPropertyValue("--value")).toBe("0.95");
    playerEngine.emit("timeUpdate", { currentTime: 0, duration: 0 });
    expect(bar.style.getPropertyValue("--value")).toBe("0");
    player.remove();
  });

  it("does not seek a song of unknown length to its start from the wheel or keys", () => {
    const player = createPlayer();
    document.body.appendChild(player);
    const bar = player.querySelector<HTMLElement>(".player__progress-bar")!;
    const seek = vi.spyOn(playerEngine, "seekTo");

    playerEngine.emit("timeUpdate", { currentTime: 30, duration: 0 });
    bar.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "End", cancelable: true }));
    expect(seek).not.toHaveBeenCalled();
    seek.mockRestore();
    player.remove();
  });

  it("keeps the play button's tooltip in step with what it does", () => {
    const player = createPlayer();
    document.body.appendChild(player);
    const play = player.querySelector<HTMLElement>(".player__play-btn")!;

    playerEngine.emit("stateChange", { ...playerEngine.currentState, status: "playing" });
    expect(play.getAttribute("title")).toBe("Pause");
    playerEngine.emit("stateChange", { ...playerEngine.currentState, status: "paused" });
    expect(play.getAttribute("title")).toBe("Play");
    player.remove();
  });

  it("leaves the controls alone when a playback report changes nothing they show", () => {
    const player = createPlayer();
    document.body.appendChild(player);
    const play = player.querySelector<HTMLElement>(".player__play-btn")!;
    const playing = { ...playerEngine.currentState, status: "playing" as const };

    playerEngine.emit("stateChange", playing);
    const icon = play.firstElementChild;
    // The page reports about once a second; the same state must not rebuild the icon.
    playerEngine.emit("stateChange", { ...playing, currentTime: 12 });
    expect(play.firstElementChild).toBe(icon);

    playerEngine.emit("stateChange", { ...playing, status: "paused" });
    expect(play.firstElementChild).not.toBe(icon);
    expect(play.getAttribute("title")).toBe("Play");
    player.remove();
  });

  it("locks the seek bar while an ad plays", () => {
    const player = createPlayer();
    document.body.appendChild(player);
    const bar = player.querySelector<HTMLElement>(".player__progress-bar")!;
    const track = { id: "aaaaaaaaaaa", title: "Song", artist: "Artist", duration: 200, artworkUrl: "" };

    playerEngine.emit("stateChange", { ...playerEngine.currentState, currentTrack: track, isAd: true });
    expect(bar.getAttribute("aria-disabled")).toBe("true");
    playerEngine.emit("stateChange", { ...playerEngine.currentState, currentTrack: track, isAd: false });
    expect(bar.hasAttribute("aria-disabled")).toBe(false);
    player.remove();
  });
});
