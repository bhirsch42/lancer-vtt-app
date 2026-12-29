#!/usr/bin/env bun
/**
 * Rename every catalogue map asset on an encounter to its entry's plain `label` ("Great tree" →
 * "Tree", "Fallen trunk (2/4)" → "Log (2/4)"). Assets snapshot their name at spawn, so ones placed
 * before the labels existed keep the old catalogue name until this runs.
 *
 *   bun scripts/relabel-map-assets.ts --encounter <id> [--dry-run]
 *
 * Talks to whatever server the environment names (`LVTT_SERVER`, `LVTT_URL`, `LVTT_HOST_KEY`),
 * through the real `lvtt encounter set-name`, one undoable command per asset. Only combatants with
 * a catalogue `assetId` are touched; a plain object recognised by name (the landing zone's untagged
 * `Hauler Wreck`s) keeps its name, since that name is what makes it draw as a wreck.
 */
import { resolve } from "node:path";
import { isMapAssetId, mapAsset } from "../packages/domain/src/encounter/mapAssets";

const args = process.argv.slice(2);
const i = args.indexOf("--encounter");
const enc = i >= 0 ? args[i + 1] : undefined;
const dryRun = args.includes("--dry-run");
if (!enc) {
  console.error("usage: bun scripts/relabel-map-assets.ts --encounter <id> [--dry-run]");
  process.exit(2);
}
const CLI = resolve(import.meta.dir, "../cli/src/index.ts");

function lvtt(...argv: string[]): string {
  const p = Bun.spawnSync(["bun", "run", CLI, ...argv], { env: process.env, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`lvtt ${argv.join(" ")} → exit ${p.exitCode}\n${p.stderr.toString()}`);
  return p.stdout.toString();
}

const SECTION_SUFFIX = / \(\d+\/\d+\)$/;
const state = JSON.parse(lvtt("encounter", "ls", "--json", "--encounter", enc)).state as { combatants: Record<string, { id: string; name: string; assetId?: string }> };
let renamed = 0;
for (const c of Object.values(state.combatants)) {
  if (!isMapAssetId(c.assetId)) continue;
  const want = mapAsset(c.assetId)!.label + (c.name.match(SECTION_SUFFIX)?.[0] ?? "");
  if (c.name === want) continue;
  console.log(`${c.id}: ${c.name} → ${want}`);
  if (!dryRun) lvtt("encounter", "set-name", "--combatant", c.id, "--name-to", want, "--encounter", enc);
  renamed++;
}
console.log(`${enc}: ${renamed} asset(s) ${dryRun ? "would be " : ""}renamed`);
