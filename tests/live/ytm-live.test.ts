// @vitest-environment node
/**
 * Live check against YouTube Music itself (run by .github/workflows/ytm-live.yml
 * every day, or locally with `pnpm test:live`).
 *
 * Sonora reads YouTube Music's own page data, which YouTube can change without
 * notice. These tests run Sonora's real catalog code on today's data, signed
 * out, so a change shows up here before users meet empty pages. The fetcher
 * makes the same requests as the hidden page's bridge (src-tauri/src/ytm_bridge.js,
 * catalogRequest); keep the two in step.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { Catalog } from "../../src/lib/ytm/catalog";
import type { CatalogRequest } from "../../src/lib/ytm/client";

const ORIGIN = "https://music.youtube.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
/** Long-lived public lists: YouTube Music's own "Daft Punk" artist page and a mix from a classic song. */
const ARTIST_ID = "UC_kRDKYrUlrbtrSiyu5Tflg";
const PLAYLIST_ID = "RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs";
const MIX_ID = "RDAMVM5NV6Rdv1a3I";
const TIMEOUT_MS = 30_000;

let context: Record<string, unknown>;

/** Reads the client details the site itself sends with its API calls. */
async function siteContext(): Promise<Record<string, unknown>> {
  const response = await fetch(`${ORIGIN}/`, { headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US" } });
  if (!response.ok) throw new Error(`Could not reach YouTube Music (HTTP ${response.status})`);
  const html = await response.text();
  const clientVersion = /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(html)?.[1];
  if (!clientVersion) throw new Error("YouTube Music's page no longer names its client version");
  const visitorData = /"VISITOR_DATA":"([^"]+)"/.exec(html)?.[1];
  return { client: { clientName: "WEB_REMIX", clientVersion, hl: "en", gl: "US", visitorData } };
}

function requestBody(request: CatalogRequest): { endpoint: string; query: string; body: Record<string, unknown> } {
  switch (request.kind) {
    case "home":
      return { endpoint: "browse", query: "", body: { browseId: "FEmusic_home", ...(request.params ? { params: request.params } : {}) } };
    case "explore":
      return { endpoint: "browse", query: "", body: { browseId: "FEmusic_explore" } };
    case "search":
      return { endpoint: "search", query: "", body: { query: request.query, ...(request.params ? { params: request.params } : {}) } };
    case "playlist": {
      const id = request.id;
      return { endpoint: "browse", query: "", body: { browseId: id.startsWith("VL") || id.startsWith("MPRE") ? id : `VL${id}` } };
    }
    case "artist":
      return { endpoint: "browse", query: "", body: { browseId: request.id } };
    case "watchPlaylist":
      return { endpoint: "next", query: "", body: { playlistId: request.id, enablePersistentPlaylistPanel: true, isAudioOnly: true } };
    case "video":
      return { endpoint: "next", query: "", body: { videoId: request.videoId, enablePersistentPlaylistPanel: true, isAudioOnly: true } };
    case "continuation": {
      const token = encodeURIComponent(decodeURIComponent(request.token));
      return {
        endpoint: "browse",
        query: `&ctoken=${token}&continuation=${token}&type=next`,
        body: { continuation: decodeURIComponent(request.token) },
      };
    }
    default:
      throw new Error(`The live check does not make "${request.kind}" requests`);
  }
}

async function liveFetcher(request: CatalogRequest): Promise<unknown> {
  const { endpoint, query, body } = requestBody(request);
  const response = await fetch(`${ORIGIN}/youtubei/v1/${endpoint}?prettyPrint=false${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT, Origin: ORIGIN, "X-Origin": ORIGIN },
    body: JSON.stringify({ context, ...body }),
  });
  if (!response.ok) throw new Error(`YouTube Music answered ${request.kind} with HTTP ${response.status}`);
  return response.json();
}

const isVideoId = (id: string) => /^[\w-]{11}$/.test(id);
const catalog = () => new Catalog(liveFetcher, Date.now, (ms) => new Promise((r) => setTimeout(r, ms)), null);

describe("YouTube Music, live", () => {
  beforeAll(async () => {
    context = await siteContext();
  }, TIMEOUT_MS);

  it("search still finds songs with titles and artists", async () => {
    const results = await catalog().search("daft punk get lucky", "songs");
    const songs = results.tracks ?? [];
    expect(songs.length).toBeGreaterThanOrEqual(3);
    for (const song of songs.slice(0, 3)) {
      expect(isVideoId(song.id), song.id).toBe(true);
      expect(song.title).not.toBe("");
      expect(song.artist).not.toBe("");
    }
  }, TIMEOUT_MS);

  it("Home still has shelves", async () => {
    const home = await catalog().getHome();
    expect(home.shelves.length).toBeGreaterThanOrEqual(2);
    expect(home.shelves.some((shelf) => shelf.items.length > 0)).toBe(true);
  }, TIMEOUT_MS);

  it("Explore still has shelves", async () => {
    const shelves = await catalog().getExplore();
    expect(shelves.length).toBeGreaterThanOrEqual(1);
  }, TIMEOUT_MS);

  it("a playlist still lists its songs", async () => {
    const tracks = await catalog().getPlaylistTracks(PLAYLIST_ID);
    expect(tracks.length).toBeGreaterThanOrEqual(20);
    expect(tracks.every((t) => isVideoId(t.id) && t.title !== "")).toBe(true);
  }, TIMEOUT_MS);

  it("a mix still lists its songs", async () => {
    const tracks = await catalog().getPlaylistTracks(MIX_ID);
    expect(tracks.length).toBeGreaterThanOrEqual(10);
  }, TIMEOUT_MS);

  it("a linked song and an ordinary YouTube video are still found by id", async () => {
    const song = await catalog().getVideo("5NV6Rdv1a3I");
    expect(song?.title.toLowerCase()).toContain("get lucky");
    const video = await catalog().getVideo("jNQXAC9IVRw");
    expect(video).toMatchObject({ title: "Me at the zoo", artist: "jawed" });
  }, TIMEOUT_MS);

  it("an artist page still has its name and top songs", async () => {
    const artist = await catalog().getArtist(ARTIST_ID);
    expect(artist.name.toLowerCase()).toContain("daft punk");
    expect(artist.topSongs.length).toBeGreaterThanOrEqual(3);
  }, TIMEOUT_MS);
});
