import { describe, it, expect, beforeEach, vi } from "vitest";
import { storage, DEFAULT_SETTINGS } from "../src/lib/storage";
import { PlayQueue } from "../src/lib/playback/queue";
import type { Track, Playlist } from "../src/types/music";

describe("StorageService", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns default settings when none stored", () => {
    const settings = storage.getSettings();
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it("persists and updates partial settings", () => {
    const updated = storage.saveSettings({ theme: "light", accentColor: "#315E48" });
    expect(updated.theme).toBe("light");
    expect(updated.accentColor).toBe("#315E48");

    const reloaded = storage.getSettings();
    expect(reloaded.theme).toBe("light");
    expect(reloaded.accentColor).toBe("#315E48");
  });

  it("preserves explicit enableDiscordRpc opt-out across reloads without migration override", () => {
    localStorage.setItem("sonora:settings", JSON.stringify({ enableDiscordRpc: false }));
    expect(storage.getSettings().enableDiscordRpc).toBe(false);

    // Omitted field still defaults to true
    localStorage.setItem("sonora:settings", JSON.stringify({ theme: "light" }));
    expect(storage.getSettings().enableDiscordRpc).toBe(true);
  });

  it("toggles liked tracks accurately", () => {
    const sampleTrack: Track = {
      id: "track_test_123",
      title: "Test Track",
      artist: "Test Artist",
      duration: 180,
      artworkUrl: "http://example.com/art.jpg",
    };

    expect(storage.isLiked(sampleTrack.id)).toBe(false);

    const events: Array<{ trackId: string; isLiked: boolean }> = [];
    const unsub = storage.on("likeChange", (e) => events.push(e));

    const isLikedNow = storage.toggleLike(sampleTrack);
    expect(isLikedNow).toBe(true);
    expect(storage.isLiked(sampleTrack.id)).toBe(true);
    expect(storage.getLikedTracks()).toHaveLength(1);

    const isUnliked = storage.toggleLike(sampleTrack);
    expect(isUnliked).toBe(false);
    expect(storage.isLiked(sampleTrack.id)).toBe(false);
    expect(storage.getLikedTracks()).toHaveLength(0);

    expect(events).toEqual([
      { trackId: sampleTrack.id, isLiked: true, track: sampleTrack },
      { trackId: sampleTrack.id, isLiked: false, track: sampleTrack },
    ]);
    unsub();
  });

  it("tracks listening history and deduplicates recent plays", () => {
    const track1: Track = {
      id: "track_1",
      title: "Song 1",
      artist: "Artist 1",
      duration: 200,
      artworkUrl: "",
    };
    const track2: Track = {
      id: "track_2",
      title: "Song 2",
      artist: "Artist 2",
      duration: 240,
      artworkUrl: "",
    };

    storage.addToHistory(track1);
    storage.addToHistory(track2);
    storage.addToHistory(track1); // play track 1 again

    const history = storage.getHistory();
    expect(history).toHaveLength(2);
    expect(history[0].id).toBe("track_1"); // moved to most recent
    expect(history[1].id).toBe("track_2");
  });

  it("adds tracks to a local playlist once and updates its count", () => {
    const track1: Track = { id: "track_1", title: "Song", artist: "Artist", duration: 200, artworkUrl: "" };
    storage.savePlaylist({ id: "pl", title: "Mix", trackCount: 0, tracks: [] });
    expect(storage.addTrackToPlaylist("pl", track1)).toBe("added");
    expect(storage.addTrackToPlaylist("pl", track1)).toBe("duplicate");
    expect(storage.addTrackToPlaylist("missing", track1)).toBe("missing");
    expect(storage.getPlaylists()[0]).toMatchObject({ trackCount: 1, tracks: [track1] });
  });

  it("saves and deletes custom playlists", () => {
    const pl: Playlist = {
      id: "pl_sample",
      title: "Favorites 2026",
      trackCount: 0,
      tracks: [],
    };

    storage.savePlaylist(pl);
    expect(storage.getPlaylists()).toHaveLength(1);

    expect(storage.renamePlaylist("pl_sample", "Favorites 2027")).toBe(true);
    expect(storage.getPlaylists()[0].title).toBe("Favorites 2027");
    expect(storage.renamePlaylist("pl_sample", "   ")).toBe(false);

    const t1: Track = { id: "t_rem", title: "Removable", artist: "Artist", duration: 100, artworkUrl: "" };
    storage.addTrackToPlaylist("pl_sample", t1);
    expect(storage.removeTrackFromPlaylist("pl_sample", "t_rem")).toBe(true);
    expect(storage.getPlaylists()[0].tracks).toHaveLength(0);
    expect(storage.removeTrackFromPlaylist("pl_sample", "missing")).toBe(false);

    storage.deletePlaylist("pl_sample");
    expect(storage.getPlaylists()).toHaveLength(0);
  });

  it("saves and restores playback queue and last-played track", () => {
    const t1: Track = { id: "q1", title: "One", artist: "Artist", duration: 100, artworkUrl: "" };
    const t2: Track = { id: "q2", title: "Two", artist: "Artist", duration: 200, artworkUrl: "" };

    expect(storage.getSavedQueue()).toBeNull();
    expect(storage.getLastTrack()).toBeNull();

    storage.saveQueue({ tracks: [t1, t2], order: [1, 0], position: 0 });
    storage.saveLastTrack(t2);

    expect(storage.getSavedQueue()).toEqual({ tracks: [t1, t2], order: [1, 0], position: 0 });
    expect(storage.getLastTrack()).toEqual(t2);

    storage.saveQueue({ tracks: [], order: [], position: -1 });
    storage.saveLastTrack(null);
    expect(storage.getSavedQueue()).toBeNull();
    expect(storage.getLastTrack()).toBeNull();
  });

  it("leaves a like unchanged when it cannot be saved", () => {
    const sampleTrack: Track = { id: "like_fail", title: "Song", artist: "Artist", duration: 100, artworkUrl: "" };
    const events: unknown[] = [];
    const unsub = storage.on("likeChange", (e) => events.push(e));
    const whileSavesFail = (run: () => void) => {
      const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        run();
      } finally {
        setItem.mockRestore();
        error.mockRestore();
      }
    };

    whileSavesFail(() => {
      expect(storage.toggleLike(sampleTrack)).toBe(false);
      expect(storage.isLiked(sampleTrack.id)).toBe(false);
    });
    expect(events).toEqual([]);

    storage.toggleLike(sampleTrack);
    events.length = 0;
    whileSavesFail(() => {
      expect(storage.toggleLike(sampleTrack)).toBe(true);
      expect(storage.isLiked(sampleTrack.id)).toBe(true);
    });
    expect(events).toEqual([]);
    unsub();
  });

  it("remembers lyric timing per song and forgets the oldest past the limit", () => {
    expect(storage.getLyricsOffset("song_a")).toBe(0);
    storage.saveLyricsOffset("song_a", 1500);
    storage.saveLyricsOffset("song_b", -500);
    expect(storage.getLyricsOffset("song_a")).toBe(1500);
    expect(storage.getLyricsOffset("song_b")).toBe(-500);

    storage.saveLyricsOffset("song_b", 0);
    expect(JSON.parse(localStorage.getItem("sonora:lyrics_offsets")!)).toEqual({ song_a: 1500 });

    for (let i = 0; i < 500; i++) storage.saveLyricsOffset(`many_${i}`, 500);
    expect(storage.getLyricsOffset("song_a")).toBe(0);
    expect(storage.getLyricsOffset("many_499")).toBe(500);
  });

  describe("queues longer than the saved limit", () => {
    const many = Array.from({ length: 600 }, (_, i): Track => ({
      id: `long_${i}`,
      title: `Song ${i}`,
      artist: "Artist",
      duration: 100,
      artworkUrl: "",
    }));

    function reopen(queue: PlayQueue): PlayQueue {
      storage.saveQueue(queue.snapshot());
      const saved = storage.getSavedQueue()!;
      expect(saved.tracks.length).toBe(500);
      const restored = new PlayQueue();
      restored.restore(saved);
      return restored;
    }

    it("reopen at the song that was playing", () => {
      const queue = new PlayQueue();
      queue.set(many, many[550]);
      const restored = reopen(queue);

      expect(restored.current?.id).toBe("long_550");
      expect(restored.upcoming.map((t) => t.id)).toEqual(queue.upcoming.map((t) => t.id));
      expect(restored.previous("off")?.id).toBe("long_549");
    });

    it("keep the upcoming songs ahead of the current one", () => {
      const queue = new PlayQueue();
      queue.set(many, many[10]);
      const restored = reopen(queue);

      expect(restored.current?.id).toBe("long_10");
      expect(restored.upcoming).toHaveLength(489);
      expect(restored.upcoming[0].id).toBe("long_11");
    });

    it("keep the shuffled play order", () => {
      let seed = 11;
      const queue = new PlayQueue(() => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646);
      queue.setShuffle(true);
      queue.set(many, many[0]);
      for (let i = 0; i < 300; i++) queue.next("off");
      const playing = queue.current!.id;
      const restored = reopen(queue);

      expect(restored.current?.id).toBe(playing);
      expect(restored.upcoming.map((t) => t.id)).toEqual(queue.upcoming.map((t) => t.id));
    });
  });
});
