import { afterEach, describe, expect, it, vi } from "vitest";
import { lyricsQuery, matchLyrics, type LyricsCandidate } from "../src/lib/lyrics/match";
import { lyricsService } from "../src/lib/lyrics/providers";
import type { Track } from "../src/types/music";

const found = (trackName: string, artistName: string, duration: number, kind: "timed" | "plain" | "none" = "timed"): LyricsCandidate => ({
  trackName,
  artistName,
  duration,
  syncedLyrics: kind === "timed" ? `[00:10.00]${trackName} by ${artistName}\n[00:20.00]\n[00:30.00]${duration} seconds` : null,
  plainLyrics: kind === "none" ? null : `${trackName} by ${artistName}\n${duration} seconds`,
});
const song = { title: "Night Bus", artist: "Paper Moons", duration: 200 };

describe("finding a song among lyrics search results", () => {
  it("never takes another song or another artist's song, even when it comes first or fits better", () => {
    const right = found("Night Bus", "Paper Moons", 201);
    const others = [
      found("Night Bus Driver", "Paper Moons", 200),
      found("Night Bus", "The Tin Hats", 200),
      found("Paper Moons", "Night Bus", 200),
    ];
    expect(matchLyrics(song, [...others, right])?.candidate).toBe(right);
    expect(matchLyrics(song, others)).toBeNull();
    expect(matchLyrics(song, [])).toBeNull();
  });

  it("takes the version that is as long as the song and knows its timing fits", () => {
    const live = found("Night Bus", "Paper Moons", 262);
    const studio = found("Night Bus", "Paper Moons", 199);
    expect(matchLyrics(song, [live, studio])).toEqual({ candidate: studio, timingFits: true });
    // Only another version: its words are right, its times are not.
    expect(matchLyrics(song, [live])).toEqual({ candidate: live, timingFits: false });
    expect(matchLyrics(song, [found("Night Bus", "Paper Moons", 203)])?.timingFits).toBe(false);
  });

  it("prefers timed lyrics that fit, and otherwise the closest version", () => {
    const plain = found("Night Bus", "Paper Moons", 200, "plain");
    const timed = found("Night Bus", "Paper Moons", 202);
    expect(matchLyrics(song, [plain, timed])?.candidate).toBe(timed);
    const close = found("Night Bus", "Paper Moons", 190);
    expect(matchLyrics(song, [found("Night Bus", "Paper Moons", 240), close])?.candidate).toBe(close);
    expect(matchLyrics(song, [found("Night Bus", "Paper Moons", 200, "none"), close])?.candidate).toBe(close);
  });

  it("takes a result marked as another version only when there is nothing better", () => {
    const tamil = found("Night Bus (Tamil Version)", "Paper Moons", 200);
    const original = found("Night Bus", "Paper Moons", 202);
    expect(matchLyrics(song, [tamil, original])?.candidate).toBe(original);
    expect(matchLyrics({ ...song, title: "Night Bus (Tamil Version)" }, [original, tamil])?.candidate).toBe(tamil);
    expect(matchLyrics(song, [tamil])?.candidate).toBe(tamil);
  });

  it("does not trust times that run past the end of the song", () => {
    const radioEdit = { ...found("Night Bus", "Paper Moons", 200), syncedLyrics: "[00:10.00]First\n[04:06.00]Last" };
    expect(matchLyrics(song, [radioEdit])).toEqual({ candidate: radioEdit, timingFits: false });
    const right = found("Night Bus", "Paper Moons", 202);
    expect(matchLyrics(song, [radioEdit, right])).toEqual({ candidate: right, timingFits: true });
  });

  it("cannot tell whether the timing fits while a length is unknown", () => {
    const right = found("Night Bus", "Paper Moons", 200);
    expect(matchLyrics({ ...song, duration: 0 }, [right])).toEqual({ candidate: right, timingFits: false });
    expect(matchLyrics(song, [found("Night Bus", "Paper Moons", 0)])?.timingFits).toBe(false);
  });

  it.each([
    ["Night Bus (Official Music Video)", "Paper Moons", "Night Bus", "Paper Moons"],
    ["Night Bus (feat. Tin Hat) [Remastered]", "Paper Moons & Tin Hat", "Night Bus", "Paper Moons feat. Tin Hat"],
    ["Paper Moons - Night Bus (Lyrics)", "Lyric Channel", "Night Bus", "Paper Moons"],
    ["Night Bus (Lyric Video) - Paper Moons", "Lyric Channel", "night bus", "paper moons"],
    ["Paper Moons ft. Tin Hat - Night Bus | Official Audio", "Lyric Channel", "Night Bus", "Paper Moons, Tin Hat"],
    ["Night Bus Full Video Song | Some Actor | Paper Moons | Film Name", "Film Channel", "Night Bus", "Paper Moons"],
    ["Paper Moons「Night Bus」Official Music Video", "Label Channel", "Night Bus", "Paper Moons"],
    ["Night Bus", "Paper Moons", "Paper Moons - Night Bus", "Uploaded By Someone"],
    ["Don't Wait & See", "Beyoncé", "Dont Wait and See", "Beyonce"],
    ["Night Bus", "V", "Night Bus", "V"],
    ["1999", "Paper Moons", "1999", "Paper Moons"],
    ["Audio", "Paper Moons", "Audio", "Paper Moons"],
    ["Night Bus - 2004 Remaster", "Paper Moons", "Night Bus", "Paper Moons"],
  ])("knows “%s” by %s as “%s” by %s", (title, artist, trackName, artistName) => {
    expect(matchLyrics({ title, artist, duration: 200 }, [found(trackName, artistName, 200)])?.timingFits).toBe(true);
  });

  it.each([
    ["Night Bus", "Paper Moons", "paper moons night bus"],
    ["Night Bus (feat. Tin Hat)", "Paper Moons, Tin Hat & Others", "paper moons night bus"],
    ["Night Bus (Official Video)", "Paper Moons", "paper moons night bus"],
    ["Video Games", "Paper Moons", "paper moons video games"],
    ["Your Song", "Paper Moons", "paper moons your song"],
    ["Audio", "Paper Moons", "paper moons audio"],
    ["Night Bus - Single Version", "Paper Moons", "paper moons night bus"],
    ["Night Bus - Remastered 2011", "Paper Moons", "paper moons night bus"],
    ["1999", "Paper Moons", "paper moons 1999"],
    // A version, not the artist; without one the search finds anybody's song.
    ["Night Bus - Live", "Paper Moons", "paper moons night bus"],
    ["Night Bus - Live at the Harbour", "Paper Moons", "paper moons night bus"],
    ["Paper Moons - Live Wire", "Lyric Channel", "paper moons live wire"],
    // Someone else's channel: the title names the artist.
    ["Paper Moons - Night Bus (Lyrics)", "Lyric Channel", "paper moons night bus"],
    ["Paper Moons: Night Bus | The Late Show", "The Late Show", "paper moons night bus"],
    // The artist's own name further on in the title.
    ["Night Bus - 4K Music Video | Some Actor | Paper Moons | Film Name", "Paper Moons", "paper moons night bus"],
    // "&" would have to be written the same way.
    ["Rock & Roll", "Paper Moons", "paper moons rock roll"],
  ])("asks for “%s” by %s as “%s”", (title, artist, query) => {
    expect(lyricsQuery({ title, artist }).toLowerCase()).toBe(query);
  });
});

describe("lyrics lookup", () => {
  const track = (id: string, changes: Partial<Track> = {}): Track => ({ id, artworkUrl: "", ...song, ...changes });
  const reply = (status: number, body: unknown = null) => ({ ok: status < 300, status, json: async () => body });
  const answerWith = (...replies: ReturnType<typeof reply>[]) => {
    const fetchMock = vi.fn(async (_url: string) => replies.shift());
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  afterEach(() => vi.unstubAllGlobals());

  it("shows the result that is this song, not the first one", async () => {
    const fetchMock = answerWith(
      reply(404),
      reply(200, [found("Night Bus Driver", "Paper Moons", 200), found("Night Bus", "Paper Moons", 320), found("Night Bus", "Paper Moons", 200)]),
    );
    const lyrics = await lyricsService.getLyrics(track("match-1", { title: "Night Bus (Official Video)" }));
    expect(lyrics).toMatchObject({ trackId: "match-1", isSynced: true });
    expect(lyrics?.lines.at(-1)?.text).toBe("200 seconds");
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("q")?.toLowerCase()).toBe("paper moons night bus");
  });

  it("shows only the words of a version with other timing", async () => {
    answerWith(reply(404), reply(200, [found("Night Bus", "Paper Moons", 262)]));
    const lyrics = await lyricsService.getLyrics(track("match-2"));
    expect(lyrics?.isSynced).toBe(false);
    expect(lyrics?.lines.map((line) => line.text)).toEqual(["Night Bus by Paper Moons", "262 seconds"]);

    // Some entries carry the timed text only.
    answerWith(reply(404), reply(200, [{ ...found("Night Bus", "Paper Moons", 262), plainLyrics: null }]));
    const fromTimed = await lyricsService.getLyrics(track("match-3"));
    expect(fromTimed?.isSynced).toBe(false);
    expect(fromTimed?.lines.map((line) => line.text)).toEqual(["Night Bus by Paper Moons", "262 seconds"]);
  });

  it("shows none rather than another song's, and remembers that", async () => {
    const fetchMock = answerWith(reply(404), reply(200, [found("Night Bus", "The Tin Hats", 200)]));
    expect(await lyricsService.getLyrics(track("match-4"))).toBeNull();
    expect(await lyricsService.getLyrics(track("match-4"))).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives an instrumental no words from the sung version", async () => {
    const fetchMock = answerWith(
      reply(200, { ...found("Night Bus", "Paper Moons", 200, "none"), instrumental: true }),
      reply(200, [found("Night Bus", "Paper Moons", 200)]),
    );
    expect(await lyricsService.getLyrics(track("match-5"))).toBeNull();
    expect(await lyricsService.getLyrics(track("match-5"))).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("looks again once the length is known", async () => {
    answerWith(reply(404), reply(200, [found("Night Bus", "Paper Moons", 200)]));
    expect((await lyricsService.getLyrics(track("match-6", { duration: 0 })))?.isSynced).toBe(false);
    answerWith(reply(404), reply(200, [found("Night Bus", "Paper Moons", 200)]));
    expect((await lyricsService.getLyrics(track("match-6")))?.isSynced).toBe(true);
  });
});
