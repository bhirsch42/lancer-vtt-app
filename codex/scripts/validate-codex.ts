#!/usr/bin/env bun
/**
 * Validate a codex source file through the **production gate** — the same
 * `parseCodexFile` the server runs at boot, so a file that passes here cannot fail there.
 *
 *   bun codex/scripts/validate-codex.ts <file>
 *
 * Exits 0 with a one-line entry count, or non-zero with the rejection message. Used by
 * `stage-into-world.sh` before it copies (staging a broken codex would take the next boot
 * down — see `decisions/0157`), and usable on its own while authoring.
 *
 * A file rather than a `bun -e` one-liner because an eval'd script has no package context
 * to resolve imports from. The import below is a RELATIVE path into the domain package,
 * not the `@lancer-vtt/domain` specifier every workspace uses: bun links workspace
 * packages into each workspace's own `node_modules`, and `codex/` is deliberately not a
 * workspace (it holds data, not code), so the bare specifier does not resolve from here.
 * The module's own imports still resolve normally, from the domain package's dir.
 */
import { parseCodexFile } from "../../packages/domain/src/codex/validate";

const path = process.argv[2];
if (path === undefined) {
  console.error("usage: bun codex/scripts/validate-codex.ts <file>");
  process.exit(2);
}

const file = Bun.file(path);
if (!(await file.exists())) {
  console.error(`!!! validate-codex: no such file: ${path}`);
  process.exit(1);
}

const result = parseCodexFile(await file.text());
if (!result.ok) {
  console.error(`!!! validate-codex: ${path} is invalid: ${result.error}`);
  process.exit(1);
}

const n = result.value.entries.length;
const facts = result.value.entries.reduce((sum, e) => sum + e.facts.length, 0);
console.log(`validated ${path}: ${n} entr${n === 1 ? "y" : "ies"}, ${facts} fact(s)`);
