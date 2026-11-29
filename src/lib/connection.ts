/**
 * Network connection status.
 *
 * Follows the browser's online and offline events. WebView2 reports offline
 * only when no network is connected at all, so a connection that is up but
 * not reaching the internet still counts as online; failed requests show
 * their own errors then.
 */

import { EventEmitter } from "@/lib/events";
import { router } from "@/lib/router";

/** Marks a page's "Try again" button, or a load error without one, to be retried when the connection returns. */
export const RETRY_ON_RECONNECT = "data-retry-on-reconnect";

export class ConnectionStatus extends EventEmitter<{ change: boolean }> {
  private online: boolean;

  constructor(target: Window = window) {
    super();
    this.online = target.navigator.onLine !== false;
    target.addEventListener("online", () => this.set(true));
    target.addEventListener("offline", () => this.set(false));
  }

  get isOnline(): boolean {
    return this.online;
  }

  private set(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.emit("change", online);
  }
}

export const connection = new ConnectionStatus();

/**
 * Retries every load on the page that failed. A marked "Try again" button is
 * pressed, which reruns that page's own load; any other marked error makes
 * the page render again. Returns how many failed loads were found.
 */
export function retryFailedLoads(root: ParentNode = document, refresh: () => void = () => router.refresh()): number {
  const failed = Array.from(root.querySelectorAll<HTMLElement>(`[${RETRY_ON_RECONNECT}]`));
  let rerender = false;
  for (const element of failed) {
    if (element instanceof HTMLButtonElement) element.click();
    else rerender = true;
  }
  if (rerender) refresh();
  return failed.length;
}
