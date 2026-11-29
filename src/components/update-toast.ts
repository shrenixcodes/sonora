/**
 * Update notice.
 *
 * Installing an update closes Sonora, so a release found at launch is offered
 * here rather than installed: "Update now" starts it, "Later" hides the notice
 * until the next launch. Once the user has started an install, the notice
 * follows it through downloading and reports a failure instead of vanishing.
 */

import { el } from "@/lib/dom";
import { describeUpdateSnapshot, type UpdaterService } from "@/lib/updater";

export interface UpdateToastOptions {
  /** Opens the full update details, for an install that failed. */
  onDetails: () => void;
}

/** Shows the update notice while `updater` has something to say; returns a function that removes it. */
export function mountUpdateToast(updater: UpdaterService, { onDetails }: UpdateToastOptions): () => void {
  let toast: HTMLElement | null = null;
  let dismissed = false;
  let installStarted = false;

  const hide = () => {
    toast?.remove();
    toast = null;
  };

  const button = (className: string, text: string, onClick: () => void) =>
    el("button", { className, text, attrs: { type: "button" }, onClick });

  const later = () =>
    button("update-toast__later", "Later", () => {
      dismissed = true;
      hide();
    });

  const render = () => {
    const snap = updater.state;
    if (snap.status === "downloading" || snap.status === "installing") installStarted = true;
    const failed = snap.status === "error" && installStarted;
    const offered = snap.status === "available";
    const busy = snap.status === "downloading" || snap.status === "installing";
    if (dismissed || !(offered || busy || failed)) {
      hide();
      return;
    }

    let actions: HTMLElement[] = [];
    if (offered) {
      actions = [
        button("update-toast__action", "Update now", () => void updater.installUpdate()),
        later(),
      ];
    } else if (failed) {
      actions = [button("update-toast__action", "Details", onDetails), later()];
    }

    const label = failed ? "Update didn't install" : describeUpdateSnapshot(snap).label;
    const content = [el("span", { className: "update-toast__text", text: label }), ...actions];
    if (toast) {
      toast.replaceChildren(...content);
      return;
    }
    toast = el("div", {
      className: "update-toast",
      attrs: { role: "status", "aria-live": "polite" },
      children: content,
    });
    document.body.appendChild(toast);
  };

  const stop = updater.on("change", render);
  render();
  return () => {
    stop();
    hide();
  };
}
