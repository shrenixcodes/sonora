import { describe, it, expect, vi } from "vitest";
import { PlayQueue } from "../src/lib/playback/queue";
import { createQueuePanel, queuePanel } from "../src/components/queue-panel";
import type { Track } from "../src/types/music";
import { playerEngine } from "../src/lib/playback/engine";

const track = (id: string): Track => ({ id, title: id, artist: "A", duration: 100, artworkUrl: "" });
const tracks = ["a", "b", "c", "d", "e"].map(track);
const ids = (list: Track[]) => list.map((t) => t.id);

/** Deterministic stand-in for Math.random. */
function seeded(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

describe("PlayQueue in order", () => {
  it("starts at the chosen track and walks forward", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[2]);

    expect(q.current?.id).toBe("c");
    expect(ids(q.upcoming)).toEqual(["d", "e"]);
    expect(q.next("off")?.id).toBe("d");
    expect(q.previous("off")?.id).toBe("c");
  });

  it("adopts an outside track right after the current one, and jumps to a queued one", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[1]);

    q.adopt(track("x"));
    expect(q.current?.id).toBe("x");
    expect(ids(q.upcoming)).toEqual(["c", "d", "e"]);
    expect(q.previous("off")?.id).toBe("b");

    q.adopt(tracks[3]);
    expect(q.current?.id).toBe("d");
    expect(q.all).toHaveLength(6);

    const empty = new PlayQueue();
    empty.adopt(track("y"));
    expect(empty.current?.id).toBe("y");
  });

  it("stops at the end unless repeating the whole queue", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[4]);

    expect(q.next("off")).toBeNull();
    expect(q.current?.id).toBe("e");
    expect(q.next("all")?.id).toBe("a");
  });

  it("jumps to a track already in the queue", () => {
    const q = new PlayQueue();
    q.set(tracks);

    expect(q.jumpTo("d")).toBe(true);
    expect(ids(q.upcoming)).toEqual(["e"]);
    expect(q.jumpTo("zzz")).toBe(false);
  });
});

describe("PlayQueue shuffled", () => {
  it("keeps the current track when shuffle is turned on", () => {
    const q = new PlayQueue(seeded());
    q.set(tracks, tracks[1]);
    q.setShuffle(true);

    expect(q.current?.id).toBe("b");
    expect(ids(q.upcoming).sort()).toEqual(["a", "c", "d", "e"]);
  });

  it("plays exactly the order Up next shows", () => {
    const q = new PlayQueue(seeded(42));
    q.set(tracks, tracks[0]);
    q.setShuffle(true);

    const shown = ids(q.upcoming);
    const played: string[] = [];
    for (let t = q.next("off"); t; t = q.next("off")) played.push(t.id);

    expect(played).toEqual(shown);
  });

  it("actually changes the order (the old engine ignored it)", () => {
    const q = new PlayQueue(seeded(3));
    q.set(tracks, tracks[0]);
    q.setShuffle(true);

    expect(ids(q.upcoming)).not.toEqual(["b", "c", "d", "e"]);
  });

  it("returns to list order around the current track when turned off", () => {
    const q = new PlayQueue(seeded());
    q.set(tracks, tracks[0]);
    q.setShuffle(true);
    q.next("off");
    const now = q.current!.id;
    q.setShuffle(false);

    expect(q.current?.id).toBe(now);
    expect(ids(q.upcoming)).toEqual(ids(tracks).slice(ids(tracks).indexOf(now) + 1));
  });

  it("appends the rest of a list after the current tracks, skipping duplicates", () => {
    const q = new PlayQueue();
    q.set([track("a"), track("b")], track("a"));
    q.append([track("b"), track("c"), track("d")]);
    expect(ids(q.all)).toEqual(["a", "b", "c", "d"]);
    expect(ids(q.upcoming)).toEqual(["b", "c", "d"]);
  });

  it("mixes the rest of a list in with what is still to come when shuffled", () => {
    const q = new PlayQueue(seeded());
    q.setShuffle(true);
    const list = Array.from({ length: 300 }, (_, i) => track(`t${i}`));
    q.set(list.slice(0, 100), list[40]);
    const next = q.upcoming[0].id;
    q.extend(list.slice(100));

    expect(q.current?.id).toBe("t40");
    expect(q.upcoming[0].id).toBe(next);
    expect(new Set(ids(q.upcoming)).size).toBe(299);
    // About two in three of any stretch come from the part that loaded late.
    const late = ids(q.upcoming.slice(0, 90)).filter((id) => Number(id.slice(1)) >= 100).length;
    expect(late).toBeGreaterThan(45);
    expect(late).toBeLessThan(75);

    const plain = new PlayQueue();
    plain.set([track("a"), track("b")], track("a"));
    plain.extend([track("b"), track("c")]);
    expect(ids(plain.upcoming)).toEqual(["b", "c"]);
  });

  it("keeps songs added with Play Next together when the rest of a shuffled list arrives", () => {
    for (let seed = 1; seed < 20; seed++) {
      const q = new PlayQueue(seeded(seed));
      q.setShuffle(true);
      q.set(tracks, tracks[0]);
      q.playNext(track("second"));
      q.playNext(track("first"));
      q.extend(Array.from({ length: 50 }, (_, i) => track(`late${i}`)));
      expect(ids(q.upcoming).slice(0, 2)).toEqual(["first", "second"]);
    }
  });

  it("reorders upcoming tracks without affecting current playing track", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[0]);
    expect(ids(q.upcoming)).toEqual(["b", "c", "d", "e"]);

    // Move 'e' (index 3) to index 0 -> should become ['e', 'b', 'c', 'd']
    expect(q.moveUpcoming(3, 0)).toBe(true);
    expect(q.current?.id).toBe("a");
    expect(ids(q.upcoming)).toEqual(["e", "b", "c", "d"]);

    // Move 'b' (index 1) to index 2 -> should become ['e', 'c', 'b', 'd']
    expect(q.moveUpcoming(1, 2)).toBe(true);
    expect(ids(q.upcoming)).toEqual(["e", "c", "b", "d"]);

    // Invalid bounds return false
    expect(q.moveUpcoming(-1, 0)).toBe(false);
    expect(q.moveUpcoming(0, 99)).toBe(false);
    expect(q.moveUpcoming(1, 1)).toBe(false);
  });

  it("clears upcoming queue while preserving current track", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[1]);
    expect(q.current?.id).toBe("b");
    expect(ids(q.upcoming)).toEqual(["c", "d", "e"]);

    q.clearUpcoming();
    expect(q.current?.id).toBe("b");
    expect(q.upcoming).toHaveLength(0);
  });

  it("removes a single track from the upcoming queue", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[0]);
    expect(ids(q.upcoming)).toEqual(["b", "c", "d", "e"]);

    expect(q.removeUpcoming(1)).toBe(true); // removes 'c'
    expect(ids(q.upcoming)).toEqual(["b", "d", "e"]);

    expect(q.removeUpcoming(99)).toBe(false);
  });

  it("inserts a track to play next immediately after the current playing track", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[0]); // current is 'a', upcoming is ['b', 'c', 'd', 'e']
    q.playNext(track("z"));

    expect(q.current?.id).toBe("a");
    expect(ids(q.upcoming)).toEqual(["z", "b", "c", "d", "e"]);

    // If an existing upcoming track is set to play next, it moves to the next position
    q.playNext(track("d"));
    expect(ids(q.upcoming)).toEqual(["d", "z", "b", "c", "e"]);
  });

  it("adds a track to the end of the queue", () => {
    const q = new PlayQueue();
    q.set([track("a"), track("b")], track("a"));
    q.addToQueue(track("z"));

    expect(ids(q.upcoming)).toEqual(["b", "z"]);
  });

  it("moves an already-played track without duplicating it and ignores playNext on current track", () => {
    const q = new PlayQueue();
    q.set(tracks, tracks[2]); // current is 'c', played ['a', 'b'], upcoming ['d', 'e']

    // Calling playNext on the current track must not duplicate it in order
    q.playNext(tracks[2]);
    expect(q.current?.id).toBe("c");
    expect(ids(q.upcoming)).toEqual(["d", "e"]);

    // Moving an already-played track moves it to upcoming[0] without leaving a duplicate earlier
    q.playNext(tracks[0]);
    expect(q.current?.id).toBe("c");
    expect(ids(q.upcoming)).toEqual(["a", "d", "e"]);
    expect(q.previous("off")?.id).toBe("b");

    // jumpTo lands on the single upcoming instance of 'a' rather than an earlier stale slot
    expect(q.jumpTo("a")).toBe(true);
    expect(q.current?.id).toBe("a");
    expect(ids(q.upcoming)).toEqual(["d", "e"]);
  });

  it("does not restore cleared or removed tracks when toggling shuffle", () => {
    const q = new PlayQueue(seeded(9));
    q.set(tracks, tracks[0]); // current 'a', upcoming ['b', 'c', 'd', 'e']

    expect(q.removeUpcoming(1)).toBe(true); // removes 'c'
    expect(ids(q.all)).toEqual(["a", "b", "d", "e"]);

    q.setShuffle(true);
    expect(q.current?.id).toBe("a");
    expect(ids(q.upcoming).sort()).toEqual(["b", "d", "e"]);

    q.setShuffle(false);
    expect(ids(q.upcoming)).toEqual(["b", "d", "e"]);

    // Removed track can be added back cleanly later
    q.addToQueue(track("c"));
    expect(ids(q.upcoming)).toEqual(["b", "d", "e", "c"]);

    q.clearUpcoming();
    expect(ids(q.all)).toEqual(["a"]);
    expect(q.upcoming).toEqual([]);

    q.setShuffle(true);
    expect(q.upcoming).toEqual([]);
    q.setShuffle(false);
    expect(q.upcoming).toEqual([]);
  });
});

describe("createQueuePanel", () => {
  it("renders a close button in the header that toggles the queue panel state", () => {
    const panel = createQueuePanel();
    const closeBtn = panel.querySelector<HTMLButtonElement>(".queue-panel__close-btn");
    expect(closeBtn).not.toBeNull();
    expect(closeBtn?.getAttribute("aria-label")).toBe("Close Up next");

    const initialState = queuePanel.isOpen;
    closeBtn?.click();
    expect(queuePanel.isOpen).toBe(!initialState);
  });

  it("keeps its rows when a song change is announced twice, and follows every real change", () => {
    const current = vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(tracks[0]);
    const upcoming = vi.spyOn(playerEngine, "upcoming", "get").mockReturnValue(tracks.slice(1, 4));
    const titles = (panel: HTMLElement) =>
      [...panel.querySelectorAll(".queue-row__title")].map((title) => title.textContent);
    try {
      const panel = createQueuePanel();
      const row = panel.querySelector(".queue-row--upcoming");
      playerEngine.emit("trackChange", tracks[0]);
      playerEngine.emit("queueChange", tracks);
      expect(panel.querySelector(".queue-row--upcoming")).toBe(row);

      // Same length, new order.
      upcoming.mockReturnValue([tracks[2], tracks[1], tracks[3]]);
      playerEngine.emit("queueChange", tracks);
      expect(titles(panel)).toEqual(["a", "c", "b", "d"]);

      // The same song with a corrected title.
      current.mockReturnValue({ ...tracks[0], title: "Corrected" });
      playerEngine.emit("trackChange", tracks[0]);
      expect(titles(panel)[0]).toBe("Corrected");

      upcoming.mockReturnValue([]);
      playerEngine.emit("queueChange", tracks);
      expect(titles(panel)).toEqual(["Corrected"]);
    } finally {
      current.mockRestore();
      upcoming.mockRestore();
    }
  });

  it("builds no rows for song changes while closed, and shows the current list once opened", () => {
    const current = vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(tracks[0]);
    const upcoming = vi.spyOn(playerEngine, "upcoming", "get").mockReturnValue(tracks.slice(1, 4));
    const app = document.createElement("div");
    app.id = "app";
    document.body.appendChild(app);
    try {
      const panel = createQueuePanel();
      app.appendChild(panel);
      const titles = () => [...panel.querySelectorAll(".queue-row__title")].map((title) => title.textContent);
      if (!queuePanel.isOpen) queuePanel.toggle();
      const row = panel.querySelector(".queue-row");

      // Closing and opening again with the same songs keeps the rows, and so the place in the list.
      queuePanel.toggle();
      queuePanel.toggle();
      expect(panel.querySelector(".queue-row")).toBe(row);

      queuePanel.toggle();
      current.mockReturnValue(tracks[1]);
      upcoming.mockReturnValue(tracks.slice(2, 4));
      playerEngine.emit("trackChange", tracks[1]);
      playerEngine.emit("queueChange", tracks);
      expect(titles()).toEqual([]);

      queuePanel.toggle();
      expect(titles()).toEqual(["b", "c", "d"]);
      expect(panel.querySelector(".queue-panel__count")?.textContent).toBe("2 songs");
    } finally {
      if (queuePanel.isOpen) queuePanel.toggle();
      app.remove();
      current.mockRestore();
      upcoming.mockRestore();
    }
  });

  it("plays a row after slight pointer movement and reorders only from its grip", () => {
    vi.useFakeTimers();
    const current = vi.spyOn(playerEngine, "currentTrack", "get").mockReturnValue(tracks[0]);
    const upcoming = vi.spyOn(playerEngine, "upcoming", "get").mockReturnValue(tracks.slice(1, 3));
    const play = vi.spyOn(playerEngine, "playTrack").mockResolvedValue();
    const move = vi.spyOn(playerEngine, "moveUpcoming").mockImplementation(() => {});
    try {
      const panel = createQueuePanel();
      const rows = panel.querySelectorAll<HTMLElement>(".queue-row--upcoming");
      const item = rows[0].closest(".queue-item")!;
      const grip = rows[0].querySelector<HTMLElement>(".queue-row__grip")!;
      expect(item.getAttribute("draggable")).not.toBe("true");
      expect(grip.getAttribute("draggable")).toBe("true");
      rows[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10 }));
      rows[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 12 }));
      rows[0].click();
      expect(play).toHaveBeenCalledWith(tracks[1]);
      const dataTransfer = { effectAllowed: "", dropEffect: "", setData: vi.fn(), getData: () => "0" };
      const drag = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
      grip.dispatchEvent(drag("dragstart"));
      rows[1].closest(".queue-item")!.dispatchEvent(drag("drop"));
      grip.dispatchEvent(drag("dragend"));
      expect(move).toHaveBeenCalledWith(0, 1);
      vi.runAllTimers();
    } finally {
      current.mockRestore(); upcoming.mockRestore(); play.mockRestore(); move.mockRestore();
      vi.useRealTimers();
    }
  });

  it("renders rows as accessible buttons with drag support", () => {
    const panel = createQueuePanel();
    const rows = panel.querySelectorAll(".queue-row");
    rows.forEach((row) => {
      expect(row.getAttribute("role")).toBe("button");
      expect(row.getAttribute("tabindex")).toBe("0");
    });
  });
});

