#!/usr/bin/env node
/**
 * Refreshes the ad filter lists bundled with Sonora:
 *
 *   pnpm filters:refresh
 *
 * Sonora downloads fresh lists by itself once a day (src-tauri/src/adblock.rs);
 * the bundled copies are what it filters with on first launch and whenever
 * that download fails, so they are worth refreshing before each release. The
 * commits named in filters/NOTICE.txt are updated to match.
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILTERS = path.join(ROOT, "src-tauri", "filters");
/** The same limit adblock.rs applies to a downloaded list. */
const MAX_LIST_BYTES = 5 * 1024 * 1024;
const BRAVE_COMMIT_API = "https://api.github.com/repos/brave/adblock-lists/commits/master";

/** Each bundled file, where it comes from, and the title line that proves it is that list. Must match adblock.rs. */
export const LISTS = [
  ["easylist.txt", "https://easylist.to/easylist/easylist.txt", "! Title: EasyList"],
  [
    "brave-firstparty.txt",
    "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-firstparty.txt",
    "! Title: Brave Firstparty",
  ],
  [
    "brave-specific.txt",
    "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-specific.txt",
    "! Title: Brave Specific",
  ],
  [
    "brave-unbreak.txt",
    "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-unbreak.txt",
    "! Title: Brave Unbreak",
  ],
];

/** The checks adblock.rs makes before it trusts a downloaded list. */
export function isValidList(content, title) {
  return (
    typeof content === "string" &&
    content.length > 1000 &&
    Buffer.byteLength(content) <= MAX_LIST_BYTES &&
    content.split("\n").slice(0, 20).some((line) => line.startsWith(title))
  );
}

/** The commit EasyList records in its own header, if any. */
export function easyListCommit(content) {
  return /^! Commit: ([0-9a-f]{40})\s*$/m.exec(content)?.[1] ?? null;
}

/** Points NOTICE.txt at the commits the bundled lists came from. */
export function updateNotice(notice, { easylist, brave }) {
  let next = notice;
  if (easylist) {
    next = next.replace(/(github\.com\/easylist\/easylist, commit )[0-9a-f]{40}/, `$1${easylist}`);
  }
  if (brave) {
    next = next.replace(/(github\.com\/brave\/adblock-lists \(commit )[0-9a-f]{40}/, `$1${brave}`);
  }
  return next;
}

async function download(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return response.text();
}

async function main() {
  // Download and check every list before writing any, so a failure leaves the bundle as it was.
  const lists = await Promise.all(
    LISTS.map(async ([name, url, title]) => {
      const content = await download(url);
      if (!isValidList(content, title)) throw new Error(`${name} from ${url} does not look like ${title.slice(9)}`);
      return [name, content];
    }),
  );
  const braveCommit = await download(BRAVE_COMMIT_API)
    .then((body) => JSON.parse(body).sha)
    .catch((err) => {
      console.warn(`Could not look up the Brave lists commit, leaving NOTICE.txt's: ${err.message}`);
      return null;
    });

  for (const [name, content] of lists) {
    const file = path.join(FILTERS, name);
    const before = readFileSync(file, "utf8");
    writeFileSync(file, content);
    console.log(`${name}: ${before === content ? "unchanged" : `${before.length} -> ${content.length} bytes`}`);
  }

  const noticePath = path.join(FILTERS, "NOTICE.txt");
  const easylist = easyListCommit(lists.find(([name]) => name === "easylist.txt")[1]);
  writeFileSync(noticePath, updateNotice(readFileSync(noticePath, "utf8"), { easylist, brave: braveCommit }));
  console.log(`NOTICE.txt: EasyList ${easylist ?? "commit unknown"}, Brave ${braveCommit ?? "commit unchanged"}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
