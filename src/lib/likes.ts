/**
 * Like state across Sonora and YouTube Music.
 *
 * Sonora keeps its own list of liked songs in storage. When signed in, songs
 * on the account's Liked Music playlist count as liked too, wherever a heart
 * is shown, and liking or unliking a song is sent to YouTube Music.
 */

import type { Track } from "@/types/music";
import { EventEmitter } from "@/lib/events";
import { storage } from "@/lib/storage";
import { account } from "@/lib/ytm/account";
import { catalog } from "@/lib/ytm/catalog";
import { catalogAvailable } from "@/lib/ytm/client";

export interface LikeChange {
  trackId: string;
  isLiked: boolean;
}

export class LikeService extends EventEmitter<{ change: LikeChange[] }> {
  /** Songs on the signed-in account's Liked Music playlist. */
  private remote = new Set<string>();
  private loadRequest = 0;

  constructor() {
    super();
    storage.on("likeChange", ({ trackId }) => this.emitChanges([trackId]));
    account.on("change", () => this.reloadRemoteLikes());
    if (account.isSignedIn) this.reloadRemoteLikes();
  }

  isLiked(trackId: string): boolean {
    return storage.isLiked(trackId) || this.remote.has(trackId);
  }

  /** True for a song liked only on YouTube Music, not in Sonora's own list. */
  isLikedOnlyOnYtm(trackId: string): boolean {
    return this.remote.has(trackId) && !storage.isLiked(trackId);
  }

  /** Likes or unlikes a track in Sonora and, when signed in, on YouTube Music. */
  toggle(track: Track): boolean {
    const like = !this.isLiked(track.id);
    if (this.syncsWithYtm()) {
      if (like) this.remote.add(track.id);
      else this.remote.delete(track.id);
      void catalog.rateTrack(track.id, like);
    }
    // Storage reports its own change, which reaches listeners through the
    // constructor; a song only YouTube Music had liked needs reporting here.
    if (storage.isLiked(track.id) !== like) storage.toggleLike(track);
    else this.emitChanges([track.id]);
    return this.isLiked(track.id);
  }

  /** Replaces the known YouTube Music likes, such as with the list the Library just loaded. */
  setRemoteLikes(trackIds: Iterable<string>): void {
    const next = new Set(trackIds);
    const touched = new Set([...this.remote, ...next].filter((id) => this.remote.has(id) !== next.has(id)));
    const before = new Map([...touched].map((id) => [id, this.isLiked(id)]));
    this.remote = next;
    this.emitChanges([...touched].filter((id) => this.isLiked(id) !== before.get(id)));
  }

  private syncsWithYtm(): boolean {
    return catalogAvailable() && account.isSignedIn !== false;
  }

  private reloadRemoteLikes(): void {
    const request = ++this.loadRequest;
    if (!catalogAvailable() || account.isSignedIn !== true) {
      this.setRemoteLikes([]);
      return;
    }
    catalog
      .getLikedSongs()
      .then((tracks) => {
        if (request === this.loadRequest) this.setRemoteLikes(tracks.map((t) => t.id));
      })
      .catch((err) => console.warn("[likes] could not load YouTube Music likes:", err));
  }

  private emitChanges(trackIds: string[]): void {
    if (trackIds.length === 0) return;
    this.emit(
      "change",
      trackIds.map((trackId) => ({ trackId, isLiked: this.isLiked(trackId) })),
    );
  }
}

export const likes = new LikeService();
