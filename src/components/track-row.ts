/**
 * Shared clickable track row used across Library, Search, Artist, and Collection views.
 */

import { el, formatTime } from "@/lib/dom";
import { attachSongContextMenu } from "@/components/song-context-menu";
import { createSongRadioButton } from "@/components/song-radio";
import { createTrackAlbumControl, createTrackArtistControl } from "@/components/track-links";
import { icon } from "@/icons";
import { likes } from "@/lib/likes";
import { playerEngine } from "@/lib/playback/engine";
import { thumbnailUrl } from "@/lib/tracks";
import type { Track } from "@/types/music";

export interface TrackRowOptions {
  track: Track;
  index: number;
  onPlay: () => void;
  /** Set false on an artist's own page so the artist label doesn't link back to itself. */
  linkArtist?: boolean;
  albumFallback?: string;
  /** Adds an inline remove button and removes from context menu when viewing an editable playlist. */
  onRemove?: () => void;
}

/** Builds an interactive `.track-row` with artwork, metadata links, radio, like, optional remove, and duration. */
export function createTrackRow({
  track,
  index,
  onPlay,
  linkArtist = true,
  albumFallback,
  onRemove,
}: TrackRowOptions): HTMLElement {
  const isLiked = likes.isLiked(track.id);
  const likedOnlyOnYtm = likes.isLikedOnlyOnYtm(track.id);
  const isPlaying = playerEngine.currentTrack?.id === track.id;

  const artistControl = linkArtist
    ? createTrackArtistControl(track)
    : el("span", { className: "track-row__artist truncate", text: track.artist });

  const children: HTMLElement[] = [
    el("div", { className: "track-row__index", text: String(index) }),
    el("div", {
      className: "track-row__play-icon",
      html: icon("play"),
      attrs: { "aria-hidden": "true" },
    }),
    el("img", {
      className: "track-row__art",
      attrs: {
        src: thumbnailUrl(track.artworkUrl, 40) || "/artwork-placeholder.svg",
        alt: "",
        loading: "lazy",
      },
    }),
    el("div", {
      className: "track-row__info",
      children: [el("span", { className: "track-row__title truncate", text: track.title }), artistControl],
    }),
    createTrackAlbumControl(track, albumFallback),
    createSongRadioButton(track),
    el("button", {
      className: `track-row__like-btn${isLiked ? " track-row__like-btn--active" : ""}`,
      html: icon("heart"),
      attrs: {
        type: "button",
        "aria-label": isLiked ? `Unlike ${track.title}` : `Like ${track.title}`,
        title: likedOnlyOnYtm ? "Unlike from YouTube Music" : isLiked ? "Unlike track" : "Like track",
        "aria-pressed": String(isLiked),
      },
      onClick: (e) => {
        e.stopPropagation();
        likes.toggle(track);
      },
    }),
  ];

  if (onRemove) {
    children.push(
      el("button", {
        className: "track-row__remove-btn",
        html: icon("close"),
        attrs: {
          type: "button",
          "aria-label": `Remove ${track.title} from playlist`,
          title: "Remove from playlist",
        },
        onClick: (e) => {
          e.stopPropagation();
          onRemove();
        },
      }),
    );
  }

  children.push(
    el("span", {
      className: "track-row__duration",
      text: track.duration ? formatTime(track.duration) : "",
    }),
  );

  const row = el("div", {
    className: `track-row${onRemove ? " track-row--removable" : ""}${isPlaying ? " is-playing" : ""}`,
    attrs: {
      role: "button",
      tabindex: "0",
      "data-track-id": track.id,
      "aria-label": `Play ${track.title} by ${track.artist}`,
      ...(isPlaying ? { "aria-current": "true" } : {}),
    },
    onClick: onPlay,
    onKeyDown: (e) => {
      if (e.target === row && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        onPlay();
      }
    },
    children,
  });

  attachSongContextMenu(row, track, onRemove ? { onRemoveFromPlaylist: onRemove } : undefined);
  return row;
}
