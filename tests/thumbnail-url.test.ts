import { afterEach, describe, expect, it, vi } from "vitest";
import { createCollectionCard, createSongCard } from "../src/components/shelves";
import { createTrackRow } from "../src/components/track-row";
import { thumbnailUrl } from "../src/lib/tracks";
import { account } from "../src/lib/ytm/account";
import { catalog } from "../src/lib/ytm/catalog";
import * as ytmClient from "../src/lib/ytm/client";
import { storage } from "../src/lib/storage";
import { renderLibrary } from "../src/views/library";
import type { Track } from "../src/types/music";

describe("thumbnailUrl", () => {
  afterEach(() => {
    localStorage.clear();
    account.update(false);
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("asks for a copy sized to the row at 3x scaling and to cards at 2x scaling", () => {
    expect(thumbnailUrl("https://lh3.googleusercontent.com/abc=w544-h544-l90-rj", 40)).toBe(
      "https://lh3.googleusercontent.com/abc=w120-h120-l90-rj",
    );
    expect(thumbnailUrl("https://lh3.googleusercontent.com/abc=w544-h544", 56)).toBe(
      "https://lh3.googleusercontent.com/abc=w168-h168",
    );
    expect(thumbnailUrl("https://lh3.googleusercontent.com/abc=w544-h544-l90-rj", 150, 2)).toBe(
      "https://lh3.googleusercontent.com/abc=w300-h300-l90-rj",
    );
    expect(thumbnailUrl("https://lh3.googleusercontent.com/abc=w544-h544", 180, 2)).toBe(
      "https://lh3.googleusercontent.com/abc=w360-h360",
    );
  });

  it("never asks for a larger copy than the URL already names", () => {
    const small = "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj";
    expect(thumbnailUrl(small, 40)).toBe(small);
  });

  it("leaves URLs without a size suffix and empty URLs alone", () => {
    expect(thumbnailUrl("https://i.ytimg.com/vi/xyz/sddefault.jpg", 40)).toBe(
      "https://i.ytimg.com/vi/xyz/sddefault.jpg",
    );
    expect(thumbnailUrl("/artwork-placeholder.svg", 40)).toBe("/artwork-placeholder.svg");
    expect(thumbnailUrl("", 40)).toBe("");
  });

  it("uses sized thumbnails on shelf and library cards instead of 544px originals", async () => {
    const fullUrl = "https://lh3.googleusercontent.com/cover=w544-h544-l90-rj";
    const song: Track = { id: "s1", title: "Song", artist: "Artist", duration: 120, artworkUrl: fullUrl };

    const songCard = createSongCard(song, [song]);
    expect(songCard.querySelector<HTMLImageElement>("img")?.getAttribute("src")).toBe(
      "https://lh3.googleusercontent.com/cover=w300-h300-l90-rj",
    );

    const colCard = createCollectionCard({
      kind: "album",
      title: "Album",
      subtitle: "Artist",
      artworkUrl: fullUrl,
      playlistId: "OLAK1",
    });
    expect(colCard.querySelector<HTMLImageElement>("img")?.getAttribute("src")).toBe(
      "https://lh3.googleusercontent.com/cover=w300-h300-l90-rj",
    );

    storage.savePlaylist({
      id: "pl_1",
      title: "My Mix",
      trackCount: 1,
      tracks: [song],
      isCustom: true,
    });
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    vi.spyOn(catalog, "getLikedSongs").mockResolvedValue({ tracks: [], complete: true });
    vi.spyOn(catalog, "getLibraryPlaylists").mockResolvedValue([
      { id: "PL_YTM", title: "Cloud Mix", subtitle: "5 songs", artworkUrl: fullUrl },
    ]);
    vi.spyOn(catalog, "getLibraryArtists").mockResolvedValue([
      { id: "UC_1", title: "Singer", subtitle: "10 songs", artworkUrl: fullUrl },
    ]);
    account.update(true);

    const host = document.createElement("div");
    document.body.appendChild(host);
    window.location.hash = "#/playlists";
    renderLibrary(host);

    await vi.waitFor(() => {
      const imgs = Array.from(host.querySelectorAll<HTMLImageElement>(".card__artwork img"));
      expect(imgs).toHaveLength(2);
      for (const img of imgs) {
        expect(img.getAttribute("src")).toBe("https://lh3.googleusercontent.com/cover=w360-h360-l90-rj");
      }
    });

    host.replaceChildren();
    window.location.hash = "#/artists";
    renderLibrary(host);
    await vi.waitFor(() => {
      const img = host.querySelector<HTMLImageElement>(".card--artist img");
      expect(img?.getAttribute("src")).toBe("https://lh3.googleusercontent.com/cover=w360-h360-l90-rj");
    });
  });

  it("builds shared track rows with configurable artist linking, album fallback, and remove handler", () => {
    const track: Track = {
      id: "trk1",
      title: "Song Title",
      artist: "Some Artist",
      artistId: "UC_ART",
      duration: 0,
      artworkUrl: "https://lh3.googleusercontent.com/row=w544-h544-l90-rj",
    };

    const onPlay = vi.fn();
    const artistPageRow = createTrackRow({ track, index: 1, onPlay, linkArtist: false });
    expect(artistPageRow.querySelector("button.track-row__artist")).toBeNull();
    expect(artistPageRow.querySelector(".track-row__artist")?.textContent).toBe("Some Artist");
    expect(artistPageRow.querySelector("img")?.getAttribute("src")).toBe(
      "https://lh3.googleusercontent.com/row=w120-h120-l90-rj",
    );
    expect(artistPageRow.querySelector(".track-row__duration")?.textContent).toBe("");

    const onRemove = vi.fn();
    const libraryRow = createTrackRow({ track, index: 2, onPlay, albumFallback: "Single", onRemove });
    expect(libraryRow.classList.contains("track-row--removable")).toBe(true);
    expect(libraryRow.querySelector("button.track-row__artist")).not.toBeNull();
    expect(libraryRow.querySelector(".track-row__album")?.textContent).toBe("Single");

    libraryRow.querySelector<HTMLButtonElement>(".track-row__remove-btn")!.click();
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onPlay).not.toHaveBeenCalled();

    libraryRow.click();
    expect(onPlay).toHaveBeenCalledTimes(1);
  });
});
