/**
 * **Boot-time sidecar staleness check** — names every world sidecar copy that no longer matches the
 * repo's authored pack, and the command that restages it. Read-only: it never writes the world.
 *
 * **The failure it makes loud** (`projects/terraformer-tiles-fix.md`): a world's `sidecars/<pack>/`
 * is a copy made at staging time. When the pack's authoring format changes after that, the stale
 * copy's entries fail the schema gate at boot, one log line each, and the server carries on. The
 * session-one world copy staged before `on: "turn"` became `on: "start_turn"` lost its only
 * entry, Terraforming Treads, so the rig never gained Terraforming and never bulldozed anything,
 * with nothing on screen to say why.
 *
 * `sidecarAutoSync.ts` heals the DEFAULT world's `core-rulebook` copy, and by its settled rule it
 * never touches an explicit `LVTT_WORLD`. This check covers every world and every pack, and only
 * reports: the log line at boot and the GM notice in COMBAT.app (`StaleContentNotice`), both off
 * `WorldSidecarLoadReport.stale`.
 *
 * Compared: `manifest.json` plus `overlay/*.json`, byte for byte, the same files the staging paths
 * copy. A world that holds no copy of a pack is not stale, it simply doesn't use it. A deployed box
 * ships no `packs/`, so there is nothing to compare against and the check is silent.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { MANIFEST_FILE, OVERLAY_DIR } from "@lancer-vtt/rules";
import type { StaleWorldSidecar } from "@lancer-vtt/shared";

/** `manifest.json` + `overlay/*.json` of a sidecar dir, keyed by relative path; `null` without a manifest. */
async function readSidecarDir(dir: string): Promise<Map<string, string> | null> {
  if (!existsSync(join(dir, MANIFEST_FILE))) return null;
  const files = new Map<string, string>([[MANIFEST_FILE, await readFile(join(dir, MANIFEST_FILE), "utf8")]]);
  const overlay = join(dir, OVERLAY_DIR);
  const names = existsSync(overlay) ? (await readdir(overlay)).filter((n) => n.endsWith(".json")) : [];
  for (const name of names) files.set(`${OVERLAY_DIR}/${name}`, await readFile(join(overlay, name), "utf8"));
  return files;
}

function sameFiles(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, text] of a) if (b.get(path) !== text) return false;
  return true;
}

/**
 * The command that restages `pack` into `worldDir`, run from the code checkout: the pack's own
 * `scripts/stage-into-world.sh` when it has one (session-one's also builds its `.lcp`), else a
 * plain copy of the authored sidecar.
 */
export function restageCommand(repoRoot: string, pack: string, worldDir: string): string {
  const script = join("packs", pack, "scripts", "stage-into-world.sh");
  if (existsSync(join(repoRoot, script))) return `${script} ${worldDir}`;
  const target = join(worldDir, "sidecars", pack);
  return `rm -rf ${target} && cp -R ${join("packs", pack, "sidecar")} ${target}`;
}

/**
 * Every pack under `<repoRoot>/packs/*\/sidecar` whose copy in `<worldDir>/sidecars/<pack>` differs
 * from it, sorted by name. Empty when the repo has no `packs/` (a deployed box).
 */
export async function staleWorldSidecars(repoRoot: string, worldDir: string): Promise<StaleWorldSidecar[]> {
  const packsDir = join(repoRoot, "packs");
  if (!existsSync(packsDir)) return [];
  const packs = (await readdir(packsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  const stale: StaleWorldSidecar[] = [];
  for (const pack of packs.sort()) {
    const authored = await readSidecarDir(join(repoRoot, "packs", pack, "sidecar"));
    if (authored === null) continue;
    const staged = await readSidecarDir(join(worldDir, "sidecars", pack));
    if (staged === null || sameFiles(authored, staged)) continue;
    stale.push({ name: pack, restage: restageCommand(repoRoot, pack, worldDir) });
  }
  return stale;
}

/** The boot warning for `stale`, or `null` when every staged pack is current. */
export function staleSidecarWarning(stale: readonly StaleWorldSidecar[]): string | null {
  if (stale.length === 0) return null;
  return [
    `lancer-vtt: WARNING: ${stale.length} world sidecar(s) differ from the repo's authored pack. ` +
      `Entries the server rejects or that are out of date do not run as authored. ` +
      `Stop the server, restage from the code checkout, and restart:`,
    ...stale.map((s) => `  - ${s.name}: ${s.restage}`),
  ].join("\n");
}
