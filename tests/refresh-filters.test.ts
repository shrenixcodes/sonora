import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error -- a plain Node script without type declarations
import { LISTS, easyListCommit, isValidList, updateNotice } from "../scripts/refresh-filters.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("filter list refresh script", () => {
  it("fetches the same lists from the same places as the app", () => {
    const adblock = read("src-tauri/src/adblock.rs");
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const [name, url, title] of LISTS as [string, string, string][]) {
      const entry = new RegExp(`"${escape(name)}",\\s*"${escape(url)}",\\s*"${escape(title)}",`);
      expect(adblock, name).toMatch(entry);
    }
    expect(adblock.match(/include_str!\("\.\.\/filters\//g)).toHaveLength(LISTS.length);
  });

  it("accepts the bundled lists and rejects pages that are not lists", () => {
    for (const [name, , title] of LISTS as [string, string, string][]) {
      expect(isValidList(read(`src-tauri/filters/${name}`), title), name).toBe(true);
    }
    expect(isValidList("<html>Rate limited</html>".padEnd(2000, " "), "! Title: EasyList")).toBe(false);
    expect(isValidList("! Title: EasyList\n", "! Title: EasyList")).toBe(false);
  });

  it("reads EasyList's commit and updates only the commits in the notice", () => {
    const easylistSha = "a".repeat(40);
    const braveSha = "b".repeat(40);
    expect(easyListCommit(`[Adblock Plus 2.0]\n! Commit: ${easylistSha}\n`)).toBe(easylistSha);
    expect(easyListCommit("! Title: EasyList\n")).toBeNull();

    const notice = read("src-tauri/filters/NOTICE.txt");
    const updated = updateNotice(notice, { easylist: easylistSha, brave: braveSha });
    expect(updated).toContain(`github.com/easylist/easylist, commit ${easylistSha}`);
    expect(updated).toContain(`github.com/brave/adblock-lists (commit ${braveSha})`);
    expect(updated.replace(easylistSha, "").replace(braveSha, "").length).toBe(notice.length - 80);
    expect(updateNotice(notice, { easylist: null, brave: null })).toBe(notice);
  });
});
