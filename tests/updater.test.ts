import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => {
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {} })) as unknown as typeof window.matchMedia;
  return {
    invokeMock: vi.fn(),
    isTauriMock: vi.fn(() => true),
  };
});

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return {
    ...actual,
    isTauri: isTauriMock,
    invoke: invokeMock,
  };
});

import { showAboutPopup } from "../src/components/about-popup";
import { openExternalUrl, SONORA_REPO_URL, updater, type ReleaseCheckResult } from "../src/lib/updater";
import { mountUpdateToast } from "../src/components/update-toast";
import { storage } from "../src/lib/storage";

const availableRelease: ReleaseCheckResult = {
  currentVersion: "0.6.8",
  latestVersion: "0.7.0",
  updateAvailable: true,
  releaseName: "Sonora v0.7.0",
  releaseUrl: "https://github.com/shrenixcodes/sonora/releases/tag/v0.7.0",
  installerUrl: "https://github.com/shrenixcodes/sonora/releases/download/v0.7.0/Sonora_0.7.0_x64-setup.exe",
  assetName: "Sonora_0.7.0_x64-setup.exe",
  assetSizeBytes: 12 * 1024 * 1024,
};

describe("Launch auto-update and About popup update checker", () => {
  beforeEach(() => {
    updater.resetForTest();
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("only checks at launch, and offers the update instead of installing it", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_for_updates") return availableRelease;
      return null;
    });
    const onDetails = vi.fn();
    const unmount = mountUpdateToast(updater, { onDetails });

    await updater.checkOnLaunch(false);
    await updater.checkOnLaunch(false);

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("check_for_updates");
    expect(updater.state.status).toBe("available");

    const toast = document.querySelector<HTMLElement>(".update-toast")!;
    expect(toast.querySelector(".update-toast__text")?.textContent).toBe("Update available: v0.7.0");
    const buttons = Array.from(toast.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons).toEqual(["Update now", "Later"]);

    toast.querySelector<HTMLButtonElement>(".update-toast__later")!.click();
    expect(document.querySelector(".update-toast")).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith("install_update", expect.anything());
    unmount();
  });

  it("installs from the notice when the user picks Update now", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_for_updates") return availableRelease;
      return null;
    });
    const unmount = mountUpdateToast(updater, { onDetails: vi.fn() });
    await updater.checkOnLaunch(false);

    document.querySelector<HTMLButtonElement>(".update-toast__action")!.click();
    await vi.waitFor(() => expect(updater.state.status).toBe("installing"));
    expect(invokeMock).toHaveBeenCalledWith("install_update", {
      installerUrl: availableRelease.installerUrl,
      version: "0.7.0",
    });
    const toast = document.querySelector<HTMLElement>(".update-toast")!;
    expect(toast.textContent).toContain("Installing v0.7.0");
    expect(toast.querySelectorAll("button")).toHaveLength(0);
    unmount();
  });

  it("says so when a started install fails, with a way to the details", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_for_updates") return availableRelease;
      if (cmd === "install_update") throw new Error("checksum mismatch");
      return null;
    });
    const onDetails = vi.fn();
    const unmount = mountUpdateToast(updater, { onDetails });
    await updater.checkOnLaunch(false);

    document.querySelector<HTMLButtonElement>(".update-toast__action")!.click();
    await vi.waitFor(() => expect(updater.state.status).toBe("error"));
    const toast = document.querySelector<HTMLElement>(".update-toast")!;
    expect(toast.querySelector(".update-toast__text")?.textContent).toBe("Update didn't install");
    toast.querySelector<HTMLButtonElement>(".update-toast__action")!.click();
    expect(onDetails).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("keeps quiet when the launch check itself fails", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_for_updates") throw new Error("offline");
      return null;
    });
    const unmount = mountUpdateToast(updater, { onDetails: vi.fn() });
    await updater.checkOnLaunch(false);
    expect(updater.state.status).toBe("error");
    expect(document.querySelector(".update-toast")).toBeNull();
    unmount();
  });

  it("installs at launch without asking only when automatic installs are turned on", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_for_updates") return availableRelease;
      return null;
    });

    await updater.checkOnLaunch(true);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "check_for_updates");
    expect(invokeMock).toHaveBeenNthCalledWith(2, "install_update", {
      installerUrl: availableRelease.installerUrl,
      version: "0.7.0",
    });
    expect(updater.state.status).toBe("installing");
  });

  it("leaves automatic installs off until the user turns them on", () => {
    localStorage.clear();
    expect(storage.getSettings().autoInstallUpdates).toBe(false);
    storage.saveSettings({ autoInstallUpdates: true });
    expect(storage.getSettings().autoInstallUpdates).toBe(true);
    localStorage.setItem("sonora:settings", JSON.stringify({ autoInstallUpdates: "yes" }));
    expect(storage.getSettings().autoInstallUpdates).toBe(false);
  });

  it("shows update availability and lets the user check and install from the About popup", async () => {
    const upToDate: ReleaseCheckResult = {
      currentVersion: "0.6.8",
      latestVersion: "0.6.8",
      updateAvailable: false,
      releaseUrl: "https://github.com/shrenixcodes/sonora/releases/latest",
    };

    let checks = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_app_info") return { name: "Sonora", version: "0.6.8" };
      if (cmd === "get_platform_info") return { os: "windows", arch: "x64" };
      if (cmd === "check_for_updates") {
        checks += 1;
        return checks === 1 ? upToDate : availableRelease;
      }
      if (cmd === "install_update") return null;
      return null;
    });

    await showAboutPopup();

    const dialog = document.querySelector<HTMLDialogElement>("dialog.about-popup")!;
    expect(dialog).not.toBeNull();
    const updateBtn = dialog.querySelector<HTMLButtonElement>(".about-popup__update-btn")!;

    await vi.waitFor(() => {
      expect(dialog.querySelector(".about-popup__update-status")?.textContent).toBe("Up to date");
    });

    // Clicking Check for Updates re-queries and reveals the available update
    updateBtn.click();
    await vi.waitFor(() => {
      expect(dialog.querySelector(".about-popup__update-status")?.textContent).toBe("Update available: v0.7.0");
      expect(updateBtn.textContent).toBe("Update to v0.7.0");
    });

    // Clicking Install triggers native installer download
    updateBtn.click();
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("install_update", {
        installerUrl: availableRelease.installerUrl,
        version: "0.7.0",
      });
    });
  });

  it("surfaces errors and offers retry when GitHub check fails", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_app_info") return { name: "Sonora", version: "0.6.8" };
      if (cmd === "get_platform_info") return { os: "windows", arch: "x64" };
      if (cmd === "check_for_updates") throw new Error("Network offline");
      return null;
    });

    await showAboutPopup();

    const dialog = document.querySelector<HTMLDialogElement>("dialog.about-popup")!;
    await vi.waitFor(() => {
      expect(dialog.querySelector(".about-popup__update-status")?.textContent).toBe("Update check failed");
      expect(dialog.querySelector(".about-popup__update-detail")?.textContent).toContain("Network offline");
    });
    expect(dialog.querySelector<HTMLButtonElement>(".about-popup__update-btn")?.textContent).toBe("Retry Check");
  });

  it("opens Sonora repository author link via Tauri shell plugin", async () => {
    invokeMock.mockResolvedValue(null);
    await showAboutPopup();

    const authorLink = document.querySelector<HTMLAnchorElement>(".about-popup__meta-link")!;
    expect(authorLink.textContent).toContain("shrenixcodes");
    expect(authorLink.getAttribute("href")).toBe(SONORA_REPO_URL);

    authorLink.click();
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("plugin:shell|open", { path: SONORA_REPO_URL });
    });

    await openExternalUrl("https://github.com/shrenixcodes/sonora/releases/latest");
    expect(invokeMock).toHaveBeenCalledWith("plugin:shell|open", {
      path: "https://github.com/shrenixcodes/sonora/releases/latest",
    });
  });
});
