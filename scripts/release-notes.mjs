#!/usr/bin/env node
/**
 * Prints the CHANGELOG.md section for one version, as a release's starting notes:
 *
 *   node scripts/release-notes.mjs 0.8.26
 *
 * The release workflow uses it for the draft it creates; exits non-zero when
 * the changelog has no section for that version, so a release cannot go out
 * without one.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The body under `## [version]`, up to the next version heading, without the trailing rule. */
export function changelogSection(changelog, version) {
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## ["));
  const body = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim().replace(/\n*---$/, "").trim();
  return body || null;
}

function main(version) {
  const section = changelogSection(readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8"), version);
  if (!section) {
    console.error(`CHANGELOG.md has no notes for ${version}; add a "## [${version}]" section first.`);
    process.exit(1);
  }
  process.stdout.write(`${section}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]);
}
