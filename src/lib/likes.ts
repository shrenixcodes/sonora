/**
 * Like state across Sonora and YouTube Music.
 *
 * Sonora keeps its own list of liked songs in storage. When signed in, songs
 * on the account's Liked Music playlist count as liked too, wherever a heart
 * is shown, and liking or unliking a song is sent to YouTube Music. The heart
 * changes at once; if YouTube Music turns the change down, it changes back
 * and `syncFailed` says so, rather than leaving the two disagreeing.
 */

import type { Track } from "@/types/music";
import { EventEmitter } from "@/lib/events";
import { storage } from "@/lib/storage";
import { account } from "@/lib/ytm/account";
import { catalog, type TrackList } from "@/lib/ytm/catalog";
import { catalogAvailable } from "@/lib/ytm/client";

export interface LikeChange {
  trackId: string;
  isLiked: boolean;
}

export class LikeService extends EventEmitter<{
  change: LikeChange[];
  /** YouTube Music did not take a like or unlike, so it was undone. */
  syncFailed: { track: Track; isLiked: boolean };
}> {
  /** Songs on the signed-in account's Liked Music playlist. */
  private remote = new Set<string>();
  /** Likes and unlikes YouTube Music has not answered yet, shown as already made. */
  private readonly pending = new Map<string, boolean>();
  private loadRequest = 0;

  constructor() {
    super();
    storage.on("likeChange", ({ trackId }) => this.emitChanges([trackId]));
    account.on("change", () => this.reloadRemoteLikes());
    if (account.isSignedIn) this.reloadRemoteLikes();
  }

  isLiked(trackId: string): boolean {
    // The in-memory YouTube Music set first: it answers most rows without reading saved likes.
    return this.pending.get(trackId) ?? (this.remote.has(trackId) || storage.isLiked(trackId));
  }

  /** True for a song liked only on YouTube Music, not in Sonora's own list. */
  isLikedOnlyOnYtm(trackId: string): boolean {
    return this.remote.has(trackId) && !storage.isLiked(trackId);
  }

  /**
   * Likes or unlikes a track in Sonora and, when signed in, on YouTube Music.
   * Returns the state the heart shows now. A second press while YouTube Music
   * is still answering the first is ignored.
   */
  toggle(track: Track): boolean {
    if (this.pending.has(track.id)) return this.isLiked(track.id);
    const like = !this.isLiked(track.id);
    if (!this.syncsWithYtm()) {
      this.saveLocally(track, like);
      return this.isLiked(track.id);
    }

    this.pending.set(track.id, like);
    this.emitChanges([track.id]);
    catalog.rateTrack(track.id, like).then(
      () => {
        this.pending.delete(track.id);
        if (like) this.remote.add(track.id);
        else this.remote.delete(track.id);
        this.saveLocally(track, like);
      },
      (err) => {
        console.warn("[likes] YouTube Music did not take the change:", err);
        this.pending.delete(track.id);
        this.emitChanges([track.id]);
        this.emit("syncFailed", { track, isLiked: like });
      },
    );
    return like;
  }

  /**
   * Takes in the account's Liked Music as just loaded. A list that stopped
   * partway only adds to what was known, so likes it never reached keep their
   * heart instead of being dropped.
   */
  applyRemoteList(list: TrackList): void {
    const ids = list.tracks.map((t) => t.id);
    this.setRemoteLikes(list.complete ? ids : [...this.remote, ...ids]);
  }

  /** Replaces the known YouTube Music likes. */
  setRemoteLikes(trackIds: Iterable<string>): void {
    const next = new Set(trackIds);
    const touched = new Set([...this.remote, ...next].filter((id) => this.remote.has(id) !== next.has(id)));
    const before = new Map([...touched].map((id) => [id, this.isLiked(id)]));
    this.remote = next;
    this.emitChanges([...touched].filter((id) => this.isLiked(id) !== before.get(id)));
  }

  /** Storage reports its own change, which reaches listeners through the constructor. */
  private saveLocally(track: Track, like: boolean): void {
    if (storage.isLiked(track.id) !== like) storage.toggleLike(track);
    else this.emitChanges([track.id]);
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
      .then((list) => {
        if (request === this.loadRequest) this.applyRemoteList(list);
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
