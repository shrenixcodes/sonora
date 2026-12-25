// @vitest-environment node
/**
 * Live check on the ad fields Sonora removes from YouTube Music's player
 * responses (run with ytm-live.test.ts). When YouTube renames one, the people
 * behind the big filter lists notice first, so a name in their YouTube Music
 * rules that Sonora does not have built in is worth knowing the same day.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = readFileSync(path.resolve(import.meta.dirname, "../../src-tauri/src/ytm_ad_filter.js"), "utf8");
const builtIn = [.../new Set\(\[([^\]]*)\]\)/.exec(script)![1].matchAll(/"(\w+)"/g)].map((match) => match[1]);

const LISTS = [
  // Sonora reads this one itself (AD_FIELDS_LIST in adblock.rs).
  ["Brave", "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-ios-specific.txt"],
  ["uBlock Origin", "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt"],
];

/** The top-level player response fields a list removes on YouTube Music. */
function listedFields(list: string): string[] {
  const fields = list.split("\n").flatMap((line) => {
    const [, sites, rule, paths] = /^([^!#]*)##\+js\((json-prune[\w-]*|set), ([^,)]*)/.exec(line) ?? [];
    if (!sites?.split(",").includes("music.youtube.com")) return [];
    // A "set" rule names a page variable, so only those inside a player response count.
    const response = /^(\[\]\.)?(playerResponse|ytInitialPlayerResponse)\./;
    return paths
      .split(" ")
      .filter((path) => rule !== "set" || response.test(path))
      .map((path) => path.replace(response, ""));
  });
  // "important" is no field but part of how uBlock Origin orders its rules.
  return [...new Set(fields)].filter((field) => /^\w+$/.test(field) && field !== "important");
}

describe("ad fields, live", () => {
  it.each(LISTS)("%s names no ad field that Sonora does not remove", async (_name, url) => {
    const response = await fetch(url);
    expect(response.ok, `HTTP ${response.status}`).toBe(true);
    const listed = listedFields(await response.text());
    expect(listed.length, "the YouTube Music rule moved or changed shape").toBeGreaterThan(0);
    expect(listed.filter((field) => !builtIn.includes(field))).toEqual([]);
  }, 30_000);
});
