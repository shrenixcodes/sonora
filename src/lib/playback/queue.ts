/**
 * Play queue.
 *
 * Holds the list being played, the position in it, and the play order. With
 * shuffle on, the order is a random permutation that starts at the current
 * track, so toggling shuffle never jumps away from what is playing and
 * "Up next" always shows what next() will actually play.
 */

import type { RepeatMode, Track } from "@/types/music";

export type Random = () => number;

export interface QueueSnapshot {
  tracks: Track[];
  order: number[];
  position: number;
}

export class PlayQueue {
  private tracks: Track[] = [];
  /** Indices into `tracks` in play order. */
  private order: number[] = [];
  /** Position within `order`. */
  private position = -1;
  private shuffled = false;
  /** Songs put right behind the current one with Play Next. */
  private readonly nextUp = new Set<string>();
  private listId = 0;

  constructor(private readonly random: Random = Math.random) {}

  get current(): Track | null {
    return this.position >= 0 ? (this.tracks[this.order[this.position]] ?? null) : null;
  }

  get all(): Track[] {
    return [...this.tracks];
  }

  get isShuffled(): boolean {
    return this.shuffled;
  }

  /** Changes when the list is replaced or cleared, so late pages of an old list are not added to a new one. */
  get id(): number {
    return this.listId;
  }

  /** Tracks after the current one, in the order next() will play them. */
  get upcoming(): Track[] {
    return this.order.slice(this.position + 1).map((i) => this.tracks[i]);
  }

  /** Replaces the queue and starts at `start` (or the first track). */
  set(tracks: Track[], start?: Track): void {
    this.listId += 1;
    this.nextUp.clear();
    this.tracks = [...tracks];
    const startIndex = start ? Math.max(0, this.tracks.findIndex((t) => t.id === start.id)) : 0;
    this.rebuildOrder(this.tracks.length > 0 ? startIndex : -1);
  }

  /** Serializes the full queue state, including active order and position. */
  snapshot(): QueueSnapshot {
    return {
      tracks: [...this.tracks],
      order: [...this.order],
      position: this.position,
    };
  }

  /** Restores a previously saved queue snapshot, falling back to list order if invalid. */
  restore(snapshot: { tracks: Track[]; order?: number[]; position?: number }, fallbackTrack?: Track | null): void {
    const unique: Track[] = [];
    const seen = new Set<string>();
    for (const item of snapshot.tracks) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      unique.push(item);
    }
    if (unique.length === 0) {
      this.tracks = [];
      this.order = [];
      this.position = -1;
      return;
    }

    const validOrder =
      Array.isArray(snapshot.order) &&
      snapshot.order.length === unique.length &&
      new Set(snapshot.order).size === unique.length &&
      snapshot.order.every((i) => Number.isInteger(i) && i >= 0 && i < unique.length) &&
      typeof snapshot.position === "number" &&
      Number.isInteger(snapshot.position) &&
      snapshot.position >= 0 &&
      snapshot.position < snapshot.order.length;

    if (validOrder) {
      this.tracks = unique;
      this.order = [...snapshot.order!];
      this.position = snapshot.position!;
      return;
    }

    this.set(unique, fallbackTrack ?? undefined);
  }

  /** Adds tracks to the end (shuffled into the rest when shuffle is on), skipping ones already queued. */
  append(tracks: Track[]): void {
    const known = new Set(this.tracks.map((t) => t.id));
    const added = tracks.filter((t) => !known.has(t.id) && (known.add(t.id), true));
    if (added.length === 0) return;
    const start = this.tracks.length;
    this.tracks.push(...added);
    const indices = added.map((_, i) => start + i);
    if (this.shuffled) {
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1));
        [indices[i], indices[j]] = [indices[j], indices[i]];
      }
    }
    this.order.push(...indices);
    if (this.position < 0) this.position = 0;
  }

  /**
   * Adds the rest of a list that started playing before it had all loaded.
   * With shuffle on, its songs are mixed in with the ones still to come, so a
   * long list is shuffled as if it had been complete from the start. The very
   * next song stays next, and songs added with Play Next stay together.
   */
  extend(tracks: Track[]): void {
    const before = this.order.length;
    this.append(tracks);
    if (!this.shuffled) return;
    const late = this.order.splice(before);
    let first = Math.min(this.position + 2, this.order.length);
    while (first < this.order.length && this.nextUp.has(this.tracks[this.order[first]].id)) first += 1;
    for (const index of late) {
      const at = first + Math.floor(this.random() * (this.order.length - first + 1));
      this.order.splice(at, 0, index);
    }
  }

  /** Inserts a track to play immediately after the current one. */
  playNext(track: Track): void {
    const existingIndex = this.tracks.findIndex((t) => t.id === track.id);
    let trackIndex: number;
    if (existingIndex !== -1) {
      trackIndex = existingIndex;
      const orderPos = this.order.indexOf(trackIndex);
      if (orderPos === this.position) return;
      if (orderPos !== -1) {
        this.order.splice(orderPos, 1);
        if (orderPos < this.position) {
          this.position -= 1;
        }
      }
    } else {
      trackIndex = this.tracks.length;
      this.tracks.push(track);
    }
    this.nextUp.add(track.id);
    const insertAt = this.position >= 0 ? this.position + 1 : 0;
    this.order.splice(insertAt, 0, trackIndex);
    if (this.position < 0) this.position = 0;
  }

  /** Adds a track to the end of the queue. */
  addToQueue(track: Track): void {
    this.append([track]);
  }

  /** Moves to a track already in the queue; returns false if it isn't there. */
  jumpTo(trackId: string): boolean {
    const at = this.order.findIndex((i) => this.tracks[i].id === trackId);
    if (at === -1) return false;
    this.position = at;
    return true;
  }

  /**
   * Makes a track the page started by itself (YouTube Music's autoplay) the
   * current one: jumps to it if it is queued, otherwise inserts it right after
   * the track it followed, so previous() steps back to that track.
   */
  adopt(track: Track): void {
    if (this.jumpTo(track.id)) return;
    this.tracks.push(track);
    this.position += 1;
    this.order.splice(this.position, 0, this.tracks.length - 1);
  }

  setShuffle(on: boolean): void {
    if (on === this.shuffled) return;
    this.shuffled = on;
    this.rebuildOrder(this.position >= 0 ? this.order[this.position] : -1);
  }

  /** Advances and returns the new current track, or null at the end. */
  next(repeat: RepeatMode): Track | null {
    if (this.order.length === 0) return null;
    if (this.position + 1 < this.order.length) {
      this.position += 1;
    } else if (repeat === "all") {
      if (this.shuffled) this.rebuildOrder(-1);
      this.position = 0;
    } else {
      return null;
    }
    return this.current;
  }

  /** Steps back and returns the new current track, or null at the start. */
  previous(repeat: RepeatMode): Track | null {
    if (this.order.length === 0) return null;
    if (this.position > 0) {
      this.position -= 1;
    } else if (repeat === "all") {
      this.position = this.order.length - 1;
    } else {
      return null;
    }
    return this.current;
  }

  /** Reorders an item within the upcoming section of the queue. */
  moveUpcoming(fromIndex: number, toIndex: number): boolean {
    const start = this.position + 1;
    const from = start + fromIndex;
    const to = start + toIndex;
    if (from < start || from >= this.order.length || to < start || to >= this.order.length || from === to) {
      return false;
    }
    const [item] = this.order.splice(from, 1);
    this.order.splice(to, 0, item);
    return true;
  }

  /** Clears all tracks queued after the current playing song. */
  clearUpcoming(): void {
    this.listId += 1;
    if (this.position + 1 < this.order.length) {
      this.order = this.order.slice(0, this.position + 1);
      this.pruneTracks();
    }
  }

  /** Removes a single item from the upcoming queue. */
  removeUpcoming(index: number): boolean {
    const target = this.position + 1 + index;
    if (target < this.position + 1 || target >= this.order.length) return false;
    this.order.splice(target, 1);
    this.pruneTracks();
    return true;
  }

  /** Drops tracks no longer referenced by `order` and remaps remaining indices. */
  private pruneTracks(): void {
    const used = new Set(this.order);
    if (used.size === this.tracks.length) return;
    const nextTracks: Track[] = [];
    const remap = new Map<number, number>();
    for (let i = 0; i < this.tracks.length; i++) {
      if (used.has(i)) {
        remap.set(i, nextTracks.length);
        nextTracks.push(this.tracks[i]);
      }
    }
    this.tracks = nextTracks;
    this.order = this.order.map((oldIndex) => remap.get(oldIndex)!);
  }

  /** Builds the play order with `anchor` (an index into tracks) first, or -1 for none. */
  private rebuildOrder(anchor: number): void {
    const indices = this.tracks.map((_, i) => i);
    if (!this.shuffled) {
      this.order = indices;
      this.position = anchor;
      return;
    }
    const rest = indices.filter((i) => i !== anchor);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    this.order = anchor >= 0 ? [anchor, ...rest] : rest;
    this.position = anchor >= 0 ? 0 : this.order.length > 0 ? 0 : -1;
  }
}
