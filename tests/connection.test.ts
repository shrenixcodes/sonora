import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStatus, RETRY_ON_RECONNECT, retryFailedLoads } from "../src/lib/connection";
import { BACK_ONLINE_MS, mountConnectionNotice } from "../src/components/connection-notice";
import { catalog } from "../src/lib/ytm/catalog";
import { CatalogError } from "../src/lib/ytm/client";
import * as ytmClient from "../src/lib/ytm/client";
import { renderExplore } from "../src/views/explore";

/** A window stand-in whose online state the test controls. */
function fakeWindow(online: boolean) {
  const target = new EventTarget() as EventTarget & { navigator: { onLine: boolean } };
  target.navigator = { onLine: online };
  return {
    window: target as unknown as Window,
    go: (next: boolean) => target.dispatchEvent(new Event(next ? "online" : "offline")),
  };
}

const notice = () => document.querySelector<HTMLElement>(".connection-notice")!;

describe("connection notice", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("says you're offline until the connection returns, then briefly that you're back", () => {
    vi.useFakeTimers();
    const net = fakeWindow(true);
    const connection = new ConnectionStatus(net.window);
    const onReconnect = vi.fn();
    const unmount = mountConnectionNotice(connection, onReconnect);
    expect(notice().hidden).toBe(true);

    net.go(false);
    expect(connection.isOnline).toBe(false);
    expect(notice().hidden).toBe(false);
    expect(notice().textContent).toBe("You're offline");
    vi.advanceTimersByTime(60_000);
    expect(notice().hidden).toBe(false);
    expect(onReconnect).not.toHaveBeenCalled();

    net.go(true);
    expect(notice().textContent).toBe("You're back online");
    expect(notice().classList.contains("connection-notice--online")).toBe(true);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(BACK_ONLINE_MS);
    expect(notice().hidden).toBe(true);
    unmount();
  });

  it("shows the offline note at launch when there is no network", () => {
    const unmount = mountConnectionNotice(new ConnectionStatus(fakeWindow(false).window), vi.fn());
    expect(notice().hidden).toBe(false);
    expect(notice().textContent).toBe("You're offline");
    unmount();
  });

  it("retries marked loads: presses Try again buttons and re-renders for other errors", () => {
    const root = document.createElement("div");
    const tryAgain = document.createElement("button");
    tryAgain.setAttribute(RETRY_ON_RECONNECT, "");
    const pressed = vi.fn();
    tryAgain.addEventListener("click", pressed);
    const unmarked = document.createElement("button");
    unmarked.addEventListener("click", () => {
      throw new Error("not a retry");
    });
    root.append(tryAgain, unmarked);
    const refresh = vi.fn();

    expect(retryFailedLoads(root, refresh)).toBe(1);
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();

    const error = document.createElement("p");
    error.setAttribute(RETRY_ON_RECONNECT, "");
    root.replaceChildren(error);
    retryFailedLoads(root, refresh);
    expect(refresh).toHaveBeenCalledTimes(1);

    root.replaceChildren();
    expect(retryFailedLoads(root, refresh)).toBe(0);
  });

  it("reloads a page that failed while offline once the connection returns", async () => {
    vi.spyOn(ytmClient, "catalogAvailable").mockReturnValue(true);
    const getExplore = vi
      .spyOn(catalog, "getExplore")
      .mockRejectedValueOnce(new CatalogError("YouTube Music took too long to answer. Try again.", "timeout"))
      .mockResolvedValue([{ title: "Moods", layout: "cards", items: [], tracks: [] }]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    renderExplore(host);
    await vi.waitFor(() => expect(host.querySelector(`[${RETRY_ON_RECONNECT}]`)).not.toBeNull());

    const net = fakeWindow(false);
    const unmount = mountConnectionNotice(new ConnectionStatus(net.window));
    net.go(true);
    await vi.waitFor(() => expect(getExplore).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(host.querySelector(`[${RETRY_ON_RECONNECT}]`)).toBeNull());
    unmount();
  });
});
