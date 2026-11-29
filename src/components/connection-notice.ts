/**
 * Connection notice.
 *
 * "You're offline" stays up while there is no network. When it comes back,
 * "You're back online" shows for a few seconds and every page load that
 * failed meanwhile is tried again, instead of waiting on "Try again".
 */

import { el } from "@/lib/dom";
import { retryFailedLoads, type ConnectionStatus } from "@/lib/connection";

/** How long "You're back online" stays up. */
export const BACK_ONLINE_MS = 3000;

export function mountConnectionNotice(
  connection: ConnectionStatus,
  onReconnect: () => void = () => void retryFailedLoads(),
): () => void {
  const text = el("span", { className: "connection-notice__text" });
  const notice = el("div", {
    className: "connection-notice",
    attrs: { role: "status", "aria-live": "polite", hidden: "" },
    children: [el("span", { className: "connection-notice__dot", attrs: { "aria-hidden": "true" } }), text],
  });
  document.body.appendChild(notice);
  let hideTimer: number | null = null;

  const clearHideTimer = () => {
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = null;
  };

  const show = (online: boolean) => {
    clearHideTimer();
    notice.classList.toggle("connection-notice--online", online);
    text.textContent = online ? "You're back online" : "You're offline";
    notice.hidden = false;
    if (online) {
      hideTimer = window.setTimeout(() => {
        hideTimer = null;
        notice.hidden = true;
      }, BACK_ONLINE_MS);
    }
  };

  if (!connection.isOnline) show(false);
  const stop = connection.on("change", (online) => {
    show(online);
    if (online) onReconnect();
  });

  return () => {
    stop();
    clearHideTimer();
    notice.remove();
  };
}
