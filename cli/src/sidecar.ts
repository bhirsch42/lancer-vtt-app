/**
 * The CLI's **disk layer** for engine-logic sidecar packs — the thin `fs` wrapper around the
 * pure format/exporter in `@lancer-vtt/rules` (`sidecar.ts`). Mirrors the project's split: the
 * pure pack *parsing* lives in `@lancer-vtt/compendium`, pack *loading-from-disk* lives in
 * `cli/src/roster.ts`; likewise the pure sidecar *format/export* lives in `@lancer-vtt/rules`
 * and the directory read/write lives here. Keeping `fs` out of `@lancer-vtt/rules` matters
 * because the frontend bundle imports it.
 *
 * A sidecar on disk is a directory: `manifest.json` + `overlay/<slug>.json` (one per entity).
 */
import { join } from "node:path";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { MANIFEST_FILE, OVERLAY_DIR, type SidecarFiles } from "@lancer-vtt/rules";

/**
 * Write a {@link SidecarFiles} map to `dir` (creating `dir` + `dir/overlay`). The map's keys
 * are relative paths the exporter already made deterministic; this loop just lands the bytes.
 */
export async function writeSidecarDir(dir: string, files: SidecarFiles): Promise<void> {
  await mkdir(join(dir, OVERLAY_DIR), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await writeFile(join(dir, rel), content);
  }
}

/**
 * Read a sidecar directory back into a {@link SidecarFiles} map: `manifest.json` plus every
 * `overlay/*.json`. The pure {@link import("@lancer-vtt/rules").parseSidecar} then validates +
 * parses it. A missing manifest or overlay dir surfaces as the natural `fs` error (the caller
 * reports it).
 */
export async function readSidecarDir(dir: string): Promise<SidecarFiles> {
  const files: SidecarFiles = {};
  files[MANIFEST_FILE] = await readFile(join(dir, MANIFEST_FILE), "utf8");
  const overlayDir = join(dir, OVERLAY_DIR);
  const names = (await readdir(overlayDir)).filter((n) => n.endsWith(".json")).sort();
  for (const name of names) {
    files[`${OVERLAY_DIR}/${name}`] = await readFile(join(overlayDir, name), "utf8");
  }
  return files;
}
