import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error -- a plain Node script without type declarations
import { changelogSection } from "../scripts/release-notes.mjs";

const changelog = readFileSync(path.resolve(import.meta.dirname, "../CHANGELOG.md"), "utf8");

describe("release notes script", () => {
  it("takes one version's section from the changelog", () => {
    const notes = changelogSection(changelog, "0.8.26") as string;
    expect(notes).toMatch(/^### Playback and interface/);
    expect(notes).toContain("timing nudge");
    // Nothing from the sections either side of it.
    expect(notes).not.toContain("## [");
    expect(notes).not.toContain("Playlist management, responsive layout");
    expect(notes.endsWith("---")).toBe(false);
  });

  it("reads a section that ends the file, and works with Windows line endings", () => {
    const text = "# Changelog\r\n\r\n## [1.0.0] – 2026-01-01\r\n\r\n### Added\r\n- First release\r\n";
    expect(changelogSection(text, "1.0.0")).toBe("### Added\n- First release");
  });

  it("reports a version without notes", () => {
    expect(changelogSection(changelog, "9.9.9")).toBeNull();
    expect(changelogSection("## [Unreleased]\n\n---\n\n## [1.0.0]\n- x\n", "Unreleased")).toBeNull();
    // 0.8.2 is not 0.8.26.
    expect(changelogSection("## [0.8.26]\n- a\n", "0.8.2")).toBeNull();
  });
});
