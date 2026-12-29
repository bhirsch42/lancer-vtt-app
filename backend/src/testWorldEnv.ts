/**
 * **Test-only: isolate the default world folder per test file.**
 *
 * The server *always* boots a durable world folder — an unset `LVTT_WORLD` defaults to
 * `<repo-root>/world` (see `resolveWorldDir`). Integration tests that re-serve the real
 * `backend/src/index` default export would otherwise all boot that **same** on-disk
 * `<repo-root>/world` and pollute each other (and the dev folder).
 *
 * Importing this module for its side effect — **before** importing `backend/src/index` —
 * points `LVTT_WORLD` at a fresh, unique temp dir. **NOTE: this is NOT actually
 * one-per-test-file in practice** — when `bun test` is given several file paths in one
 * invocation (as the `shared+frontend+packages` shard's `bun test shared frontend packages
 * packs` does), `backend/src/index`'s module — and its top-level-await world boot — is a
 * genuine process-wide **singleton**: only the FIRST file to import it runs the boot, and
 * every other co-scheduled file importing `testWorldEnv`/`backend/src/index` shares that SAME
 * live server + world (confirmed empirically: only one "booted world folder" log line prints
 * for a multi-file run). Don't rely on isolation between co-scheduled files; only on the world
 * being *empty of persisted GM authoring* (nobody's called a mutating command yet) and seeded
 * with the shipped **core-rulebook** sidecar (below).
 *
 * **Seeds the shipped `packs/core-rulebook` sidecar into the fresh world.** That content
 * (`ms_custom_paint_job` and its siblings) is not in the engine's `SEED_OVERLAY` — it lives in
 * an opt-in pack a real GM installs at `<world>/sidecars/<name>/`. Given the singleton behavior
 * above, seeding conditionally per-file wouldn't help (whichever file's import wins the race
 * decides what's live for EVERYONE in the process) — so this shim seeds it unconditionally.
 * `WorldRooms.boot` treats an installed-but-unused sidecar as inert for tests that never
 * reference its content, so this is safe for every consumer, not just the ones that need it.
 *
 * **Also seeds the purchased v3 NPC fixture into `<world>/packs/`, as of `npc-features-fielded-
 * roster` Phase 3.5.** The core-rulebook sidecar keys `npcf_*` entries on ids the purchased NPC
 * `.lcp` provides, so a world with no such pack cannot resolve them. **What that costs changed
 * with `decisions/0135`'s 2026-09-03 amendment**: it used to fail `requireSidecarContent` and
 * drop the ENTIRE core-rulebook sidecar via the pack-level catch in `rooms.ts`, tripping the
 * sidecarless-boot backstop into refusing to boot AT ALL — a hard crash for every co-scheduled
 * test sharing this singleton. The loader now skips each unresolvable entry BY ITSELF and
 * reports it (`sidecarLoadReport`, `lvtt world sidecars`), so the same omission would cost only
 * the `npcf_*` entries and the world still boots. Staging the fixture here (the SAME bytes
 * `packages/compendium/test/fixtures/lancer-npc-data-v3.lcp` every NPC-content test already
 * uses) is still correct: this shared world mirrors production, which carries the pack, and
 * NPC-content tests need those entries actually loaded rather than merely reported missing.
 *
 * This is the thin shim for tests that re-serve the singleton. New integration tests should
 * prefer the explicit `WorldRooms.boot(new InMemoryWorldStore(...))` + own-`Bun.serve` pattern
 * (e.g. `ownershipGate.integration.test.ts`), which never touches the default path (and never
 * inherits the core-rulebook seed below — inject a sidecar explicitly there if needed).
 */
import { existsSync, mkdtempSync, rmSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "lvtt-test-world-"));
process.env.LVTT_WORLD = dir;

const srcSidecarDir = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
const dstSidecarDir = join(dir, "sidecars", "core-rulebook");
mkdirSync(join(dstSidecarDir, "overlay"), { recursive: true });
writeFileSync(join(dstSidecarDir, "manifest.json"), readFileSync(join(srcSidecarDir, "manifest.json")));
for (const name of readdirSync(join(srcSidecarDir, "overlay")).filter((n) => n.endsWith(".json"))) {
  writeFileSync(join(dstSidecarDir, "overlay", name), readFileSync(join(srcSidecarDir, "overlay", name)));
}

const srcV3Lcp = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const dstPacksDir = join(dir, "packs");
mkdirSync(dstPacksDir, { recursive: true });
// Absent in a fresh clone: the pack is paid content (packages/compendium/test/fixtures/README.md).
if (existsSync(srcV3Lcp)) writeFileSync(join(dstPacksDir, "lancer-npc-data-v3.lcp"), readFileSync(srcV3Lcp));

process.on("exit", () => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup — a leftover temp dir is harmless.
  }
});
