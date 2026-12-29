#!/usr/bin/env bun
/**
 * Replace the placeholder mech art with Massif Press's own, on your machine only.
 *
 *   bun run install-art                        # the core book, The Long Rim, and world/packs/*.lcp
 *   bun run install-art path/to/pack.lcp ...   # plus packs from anywhere else
 *   bun run install-art --out <dir>            # write somewhere other than frontend/public
 *
 * Official data packs carry a link to each frame's art (`image_url`), not the art itself. This
 * reads those links and saves the images over the placeholders in `frontend/public/frames/` and
 * `frontend/public/tokens/`. The images are Massif Press's: use them at your table, don't
 * redistribute them. The script hides them from `git status` so they can't be committed by accident.
 * NPC packs link no art, so NPCs keep their placeholders unless the GM uploads a token image.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadBasePacks, loadPackFromZip } from "../packages/compendium/src/index";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = resolve(outAt >= 0 ? args.splice(outAt, 2)[1]! : join(ROOT, "frontend/public"));
const dropped = [...new Bun.Glob("{world,backend/world}/packs/*.lcp").scanSync({ cwd: ROOT, absolute: true })];
const packs = [...loadBasePacks(), ...[...dropped, ...args].map((p) => loadPackFromZip(new Uint8Array(readFileSync(p))))];

/** Massif's file for the Everest is a "NO IMAGE DATA" card, so the placeholder stays. */
const NO_ART = new Set(["mf_standard_pattern_i_everest"]);
const links = new Map<string, string>();
for (const pack of packs) {
  for (const frame of pack.items.frame as { id: string; image_url?: unknown }[]) {
    if (typeof frame.image_url === "string" && /^https:\/\//.test(frame.image_url) && /^[\w-]+$/.test(frame.id) && !NO_ART.has(frame.id)) links.set(frame.id, frame.image_url);
  }
}

const written: string[] = [];
let failed = 0;
for (const [id, url] of links) {
  const res = await fetch(url).catch(() => undefined);
  if (!res?.ok || !res.headers.get("content-type")?.startsWith("image/")) {
    console.error(`  ${id}: no image at ${url} (${res?.status ?? "network error"}); keeping the placeholder`);
    failed++;
    continue;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  for (const kind of ["frames", "tokens"]) {
    mkdirSync(join(out, kind), { recursive: true });
    const file = join(out, kind, `${id}.png`);
    writeFileSync(file, bytes);
    written.push(file);
  }
}

// Keep the downloads out of git: tracked placeholders are marked skip-worktree, new files excluded.
const git = (...argv: string[]) => Bun.spawnSync(["git", ...argv], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
const inRepo = written.map((f) => relative(ROOT, f)).filter((f) => !f.startsWith(".."));
if (inRepo.length > 0 && git("rev-parse", "--git-dir").exitCode === 0) {
  const tracked = new Set(git("ls-files", "--", ...inRepo).stdout.toString().split("\n").filter(Boolean));
  if (tracked.size > 0) git("update-index", "--skip-worktree", "--", ...tracked);
  const fresh = inRepo.filter((f) => !tracked.has(f));
  if (fresh.length > 0) appendFileSync(resolve(ROOT, git("rev-parse", "--git-path", "info/exclude").stdout.toString().trim()), `${fresh.map((f) => `/${f}`).join("\n")}\n`);
}
console.log(`${links.size - failed} of ${links.size} frames now use Massif Press's art. Rebuild or reload the app to see it.`);
process.exit(failed > 0 ? 1 : 0);
