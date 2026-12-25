/**
 * Search view.
 *
 * Songs from YouTube Music matching the titlebar search field. Shows a prompt
 * when empty, a busy state while searching, and a retry on failure. A pasted
 * YouTube link shows the song or video it leads to.
 */

import { el } from "@/lib/dom";
import { RETRY_ON_RECONNECT } from "@/lib/connection";
import { syncTrackRowLikes } from "@/components/track-links";
import { createTrackRow } from "@/components/track-row";
import { likes } from "@/lib/likes";
import { icon } from "@/icons";
import { catalog, CatalogError, type SearchFilter } from "@/lib/ytm/catalog";
import { playerEngine } from "@/lib/playback/engine";
import { storage } from "@/lib/storage";
import { router } from "@/lib/router";
import { searchQuery } from "@/lib/search-query";
import { videoIdFromLink } from "@/lib/youtube-link";
import { createCollectionCard } from "@/components/shelves";
import type { Track } from "@/types/music";

const DEBOUNCE_MS = 300;

interface FilterOption {
  id: SearchFilter;
  label: string;
}

const SEARCH_FILTERS: FilterOption[] = [
  { id: "songs", label: "Songs" },
  { id: "albums", label: "Albums" },
  { id: "artists", label: "Artists" },
  { id: "playlists", label: "Playlists" },
  { id: "videos", label: "Videos" },
];

export function renderSearch(container: HTMLElement): void {
  let debounceTimer: number | null = null;
  let activeFilter: SearchFilter = searchQuery.takeTargetFilter() ?? "songs";
  const results = el("div", { className: "search__results", attrs: { "aria-live": "polite" } });

  const filterButtons: Map<SearchFilter, HTMLElement> = new Map();
  const filterBar = el("div", {
    className: "search__filters",
    attrs: { role: "radiogroup", "aria-label": "Search categories" },
    children: SEARCH_FILTERS.map((f) => {
      const btn = el("button", {
        className: `search__filter-chip${f.id === activeFilter ? " search__filter-chip--active" : ""}`,
        text: f.label,
        attrs: {
          type: "button",
          role: "radio",
          "aria-checked": String(f.id === activeFilter),
        },
        onClick: () => {
          if (activeFilter === f.id) return;
          activeFilter = f.id;
          for (const [id, chip] of filterButtons.entries()) {
            const isActive = id === activeFilter;
            chip.classList.toggle("search__filter-chip--active", isActive);
            chip.setAttribute("aria-checked", String(isActive));
          }
          if (searchQuery.value) {
            search(searchQuery.value);
          }
        },
      });
      filterButtons.set(f.id, btn);
      return btn;
    }),
  });

  container.appendChild(
    el("div", {
      className: "main__content",
      children: [
        el("div", {
          className: "page-header",
          children: [el("h1", { className: "page-header__title", text: "Search" })],
        }),
        filterBar,
        results,
      ],
    }),
  );

  function showState(title: string, text: string, action?: HTMLElement): void {
    results.removeAttribute("aria-busy");
    results.replaceChildren(
      el("div", {
        className: "empty-state",
        children: [
          el("div", { className: "empty-state__icon", html: icon("search") }),
          el("h3", { className: "empty-state__title", text: title }),
          el("p", { className: "empty-state__description", text }),
          ...(action ? [action] : []),
        ],
      }),
    );
  }

  function showTracks(title: string, tracks: Track[]): void {
    results.removeAttribute("aria-busy");
    results.replaceChildren(
      el("section", {
        className: "section",
        children: [
          el("div", {
            className: "section__header",
            children: [el("h2", { className: "section__title", text: title })],
          }),
          el("div", {
            className: "track-list",
            children: tracks.map((track, i) =>
              createTrackRow({
                track,
                index: i + 1,
                onPlay: () => playSearchResult(track),
              }),
            ),
          }),
        ],
      }),
    );
    markPlaying(playerEngine.currentTrack);
  }

  async function search(query: string): Promise<void> {
    const linkedId = videoIdFromLink(query);
    // A link leads to one song or video, so there is nothing to filter.
    filterBar.hidden = linkedId !== null;
    results.setAttribute("aria-busy", "true");
    const progress = linkedId ? "Opening your YouTube link…" : `Searching YouTube Music for “${query}”…`;
    results.replaceChildren(el("p", { className: "empty-state__description", text: progress }));
    try {
      if (linkedId) {
        const track = await catalog.getVideo(linkedId);
        if (query !== searchQuery.value || !results.isConnected) return;
        if (track) showTracks("From your link", [track]);
        else showState("Nothing at that link", "The song or video may be private, removed, or not available on YouTube Music.");
        return;
      }

      const filterAtStart = activeFilter;
      const res = await catalog.search(query, filterAtStart);
      // Ignore answers that arrive after the query or filter has moved on
      if (query !== searchQuery.value || filterAtStart !== activeFilter || !results.isConnected) return;

      const filterOption = SEARCH_FILTERS.find((f) => f.id === filterAtStart)!;
      if (filterAtStart === "songs" || filterAtStart === "videos") {
        const songs = res.tracks ?? [];
        if (songs.length === 0) {
          showState(`No ${filterOption.label.toLowerCase()} found`, "Try different words, or check your spelling.");
          return;
        }
        showTracks(filterOption.label, songs);
      } else {
        const collections = res.collections ?? [];
        if (collections.length === 0) {
          showState(`No ${filterOption.label.toLowerCase()} found`, "Try different words, or check your spelling.");
          return;
        }
        results.removeAttribute("aria-busy");
        results.replaceChildren(
          el("section", {
            className: "section",
            children: [
              el("div", {
                className: "section__header",
                children: [el("h2", { className: "section__title", text: filterOption.label })],
              }),
              el("div", {
                className: "card-grid",
                children: collections.map((col) => createCollectionCard(col)),
              }),
            ],
          }),
        );
      }
    } catch (err) {
      if (query !== searchQuery.value || !results.isConnected) return;
      const message = err instanceof CatalogError ? err.message : "Something went wrong while searching.";
      const canRetry = !(err instanceof CatalogError && err.reason === "unavailable");
      const retry = el("button", {
        className: "btn btn--secondary",
        text: "Try again",
        attrs: { type: "button", [RETRY_ON_RECONNECT]: "" },
        onClick: () => search(query),
      });
      showState(linkedId ? "Couldn't open that link" : "Search didn't work", message, canRetry ? retry : undefined);
    }
  }

  function runQuery(query: string): void {
    const targetFilter = searchQuery.takeTargetFilter();
    if (targetFilter) {
      activeFilter = targetFilter;
      for (const [id, chip] of filterButtons) {
        const selected = id === activeFilter;
        chip.classList.toggle("search__filter-chip--active", selected);
        chip.setAttribute("aria-checked", String(selected));
      }
    }
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    if (!query) {
      filterBar.hidden = false;
      showState("Find your music", "Type in the search bar above to find songs on YouTube Music, or paste a YouTube link.");
      return;
    }
    debounceTimer = window.setTimeout(() => search(query), DEBOUNCE_MS);
  }

  const markPlaying = (track: Track | null) => {
    results.querySelectorAll<HTMLElement>("[data-track-id]").forEach((node) => {
      const isCurrent = node.dataset.trackId === track?.id;
      node.classList.toggle("is-playing", isCurrent);
      if (isCurrent) node.setAttribute("aria-current", "true");
      else node.removeAttribute("aria-current");
    });
  };
  const stopTrackListener = playerEngine.on("trackChange", markPlaying);
  const stopLikeListener = likes.on("change", (changes) => syncTrackRowLikes(results, changes));

  const stopListening = searchQuery.on("change", runQuery);
  const stopNavListener = router.onNavigate((path) => {
    if (path === "/search") return;
    stopListening();
    stopTrackListener();
    stopLikeListener();
    stopNavListener();
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  });

  if (searchQuery.value) {
    search(searchQuery.value);
  } else {
    runQuery("");
    requestAnimationFrame(() => searchQuery.requestFocus());
  }
}

let searchPlaybackRequest = 0;

export function playSearchResult(track: Track): void {
  const request = ++searchPlaybackRequest;
  void playerEngine.playTrack(track, [track]);
  if (!storage.getSettings().autoPlayNext) return;
  void catalog.getPlaylistTracks(`RDAMVM${track.id}`).then((radio) => {
    if (request !== searchPlaybackRequest || playerEngine.currentTrack?.id !== track.id ||
        playerEngine.currentQueue.length !== 1 || playerEngine.currentQueue[0]?.id !== track.id) return;
    const title = track.title.trim().toLocaleLowerCase();
    playerEngine.extendQueue(track, radio.filter((song) => song.title.trim().toLocaleLowerCase() !== title));
  }).catch((err) => console.warn("[search] could not load song radio:", err));
}
