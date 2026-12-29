/**
 * **Boot-time sidecar auto-sync** — keeps the default dev world's `core-rulebook` sidecar copy
 * from drifting out of sync with the repo's authored `packs/core-rulebook/sidecar`.
 *
 * **The drift this fixes:** a world's sidecar copy is made once at seed time; without this, it is
 * never refreshed, so every authoring change after that seed silently drifts. A *malformed* entry
 * is already loud at boot; this closes the other half — a *stale-but-schema-valid* entry — by
 * re-copying the authored pack into the world on every boot, before it's ever read.
 *
 * **Non-negotiables (settled; do not redesign):**
 *
 * 1. **Default world ONLY.** Fires iff `LVTT_WORLD` is unset/blank — i.e. the world IS
 *    `<repo-root>/world` (mirrors {@link resolveWorldDir}'s own default-vs-explicit split in
 *    `boot.ts`). An explicit `LVTT_WORLD` (a saved repro, an e2e world, prod, a CLI throwaway) is
 *    NEVER touched — this is a deliberate, existing opt-out seam, not a new flag. **There is no
 *    `--no-sync` override; a pinned world is already safe on this line.**
 * 2. **One pack, one direction.** The sync is a single fixed edge — `packs/core-rulebook/sidecar`
 *    → `<world>/sidecars/core-rulebook` — never a directory-tree mirror, never a new sidecar dir
 *    invented in the world. Any OTHER sidecar dir the world holds (a GM-supplied one) is never
 *    touched, because this function only ever reads/writes the one `core-rulebook` subdirectory.
 * 3. **Absent repo source = silent no-op.** A deployed server ships no `packs/` dir at all
 *    (`scripts/deploy.sh` rsyncs only `frontend/dist/` + `build/server.js` + `build/RELEASE`) —
 *    that must never warn or fail, it's the expected shape of a production box.
 * 4. **Validate before overwrite.** The incoming repo pack is parsed through the gated
 *    `parseSidecar` (`@lancer-vtt/rules`) before anything on disk changes. Any rejected
 *    entry (or a structural parse failure) refuses loudly, names the reason, and leaves the
 *    world's existing copy completely untouched — a stale-but-working world beats a freshly
 *    synced broken one.
 * 5. **Exactly `manifest.json` + `overlay/*.json`, never a raw directory copy.** `parseSidecar`
 *    throws on any file it doesn't recognize, and the pack's own source (`pack.ts`, `entries/`)
 *    sits OUTSIDE `sidecar/` — but reading by an explicit allowlist here (rather than a blind
 *    `readdir` recurse) means a stray file dropped into the pack's `sidecar/` dir can't poison a
 *    world even before `parseSidecar` would catch it.
 *
 * This module does its own tiny `fs` read/write rather than importing `cli/src/sidecar.ts`'s
 * `readSidecarDir`/`writeSidecarDir` — `backend` deliberately doesn't depend on `@lancer-vtt/cli`
 * (see `store.ts`'s note on the same split for `WorldSidecar` reads).
 *
 * ────────────────────────────────────────────────────────────────────────────────────────
 * **DO NOT GENERALIZE THIS INTO A `for (const pack of packs/*)` LOOP.** `packs/` holds two
 * packs (`core-rulebook` and `session-one`), so the one-pack premise this was built on has
 * genuinely dissolved, and the loop is the obvious next move. It is a trap, and half-doing it is
 * **actively worse than leaving this alone**. The mechanism, so you don't have to re-derive it:
 *
 * 1. This function syncs **sidecars only** — it never writes `<world>/packs/`. `core-rulebook`
 *    needs no `.lcp` because core/Long-Rim data is compiled into the app. **`session-one` does**:
 *    its overlay entry `npcf_terraforming_treads` enriches an `npc_feature` that exists ONLY in
 *    `session-one.lcp`. That artifact is **gitignored and build-only** (`.gitignore`'s blanket
 *    `*.lcp`), so it is absent from a fresh clone entirely.
 * 2. **(Updated for `decisions/0135`'s 2026-09-03 amendment — per-entry, not whole-sidecar.)**
 *    Sync a sidecar whose `.lcp` is missing and `partitionSidecarContent` (`world/rooms.ts`)
 *    now returns `session-one`'s ONE entry (`npcf_terraforming_treads`) in `unresolvable`
 *    instead of the pack-level `requireSidecarContent` throwing. The entry is logged
 *    individually and skipped; `sidecarAcceptedEntryCount` omits only that one entry's
 *    contribution, not the whole sidecar's — but `session-one`'s sidecar carries exactly this
 *    one entry today, so in practice its accepted count still lands at zero either way.
 * 3. `core-rulebook` still contributes a positive count regardless, so `index.ts`'s
 *    content-less-world hard-exit (`sidecarlessBootError`) **cannot fire** — unchanged by the
 *    per-entry amendment, since that backstop was never reading `session-one` alone.
 *
 * Net: the server boots clean, the rig spawns and looks right, one boot line names the
 * skipped entry, and **the bulldoze silently never fires** — found at the table, mid-session.
 * That is the exact silent-wrong failure class this feature exists to prevent, manufactured
 * *inside* the fix. Per-entry skip makes the boot line more precise (it names
 * `npcf_terraforming_treads` by id, not the whole `session-one` sidecar) but does not change
 * the outcome: without `session-one.lcp` staged, the treads' real content still never loads.
 *
 * **Measured, three ways, rather than argued** (real spawned servers, pre-per-entry-skip
 * baseline — the SHAPE of each result is unchanged by the amendment; only the exact boot-line
 * text for the first case moved from a pack-level "failed to load and was skipped" line to a
 * per-entry "entry \"npcf_terraforming_treads\" references content no loaded pack provides and
 * was skipped" line, per `world/rooms.ts`'s new per-entry log):
 *   - **core-rulebook sidecar + session-one sidecar, no `.lcp`** — boots **UP**. One skip line
 *     naming `npcf_terraforming_treads` among a handful of total stderr lines. Backstop silent.
 *   - **CONTROL, the same world minus core-rulebook** — boots **REFUSED**, backstop fires
 *     (`contributed zero sidecar overlay entries`). This is the control that matters: it
 *     proves the silence above is caused *specifically* by core-rulebook holding the count
 *     above zero, not by the check being broken. It also means the **throwaway proof worlds
 *     cannot see this bug** — they stage only session-one, so they fail loudly; only a real
 *     dev world, which has core-rulebook auto-synced, is quiet.
 *   - **CONTROL, both halves staged** — boots UP, no session-one skip line at all.
 *
 * Doing it **correctly** means also building and staging a gitignored `.lcp` into `<world>/packs/`
 * — the GM's *purchased third-party* content dir (`store.ts`), which `deploy.sh` deliberately
 * rsyncs into without `--delete` for that reason — from the boot path of every default-world
 * start. That reverses this module's deliberate scope: **`world/packs/*.lcp` drift is explicitly
 * out of scope; this sync stays sidecar-only.** The one-pack premise is re-openable; **the
 * sidecar-only scope is the constraint that binds here.**
 *
 * The local-dev gap is closed **outside the boot path**, by an explicit one-command staging step:
 * `packs/session-one/scripts/stage-into-world.sh [<world-dir>]`, which builds and stages BOTH
 * halves. See that script and `packs/session-one/README.md`.
 * ────────────────────────────────────────────────────────────────────────────────────────
 */
import { join } from "node:path";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { MANIFEST_FILE, OVERLAY_DIR, parseSidecar, type SidecarFiles } from "@lancer-vtt/rules";
import { errorMessage } from "@lancer-vtt/shared";

/** The one fixed sync edge's world-side subdirectory name (one pack, one direction). */
export const CORE_RULEBOOK_SIDECAR_NAME = "core-rulebook";

/** Why the sync did or didn't touch the world, for logging + tests. */
export type SidecarSyncResult =
  | { readonly kind: "skipped-explicit-world" }
  | { readonly kind: "skipped-source-absent" }
  | { readonly kind: "refused"; readonly reasons: readonly string[] }
  | { readonly kind: "synced" };

/**
 * Read exactly `manifest.json` + `overlay/*.json` out of a sidecar directory `dir` — never a
 * blind `readdir` recurse of the whole tree, so a stray sibling file can never be picked up (see
 * this module's doc, point 5). Returns `null` if `dir` (or its `manifest.json`) doesn't exist —
 * the "repo source absent" case, which is a silent no-op, not an error.
 */
async function readPackSidecarSourceDir(dir: string): Promise<SidecarFiles | null> {
  let manifestRaw: string;
  try {
    manifestRaw = await readFile(join(dir, MANIFEST_FILE), "utf8");
  } catch {
    return null;
  }
  const files: SidecarFiles = { [MANIFEST_FILE]: manifestRaw };
  const overlayDir = join(dir, OVERLAY_DIR);
  let names: string[] = [];
  try {
    names = (await readdir(overlayDir)).filter((n) => n.endsWith(".json")).sort();
  } catch {
    // No overlay/ dir — parseSidecar's own integrity check will report the mismatch against the
    // manifest's declared entries, same as `store.ts`'s readSidecars does for a world sidecar.
  }
  for (const name of names) {
    files[`${OVERLAY_DIR}/${name}`] = await readFile(join(overlayDir, name), "utf8");
  }
  return files;
}

/**
 * Land `files` at `targetDir` via a **write-to-temp-then-rename** swap (both paths sit under the
 * same parent, so the final `rename` is a single filesystem op) rather than writing over the live
 * directory in place — a mid-write crash then leaves the OLD `targetDir` untouched instead of a
 * half-overwritten one. Any pre-existing `targetDir` is removed only after the new content is
 * fully staged.
 */
async function swapInSidecarDir(targetDir: string, files: SidecarFiles): Promise<void> {
  const tmpDir = `${targetDir}.sync-tmp-${process.pid}-${Date.now()}`;
  await mkdir(join(tmpDir, OVERLAY_DIR), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await writeFile(join(tmpDir, rel), content);
  }
  await rm(targetDir, { recursive: true, force: true });
  await rename(tmpDir, targetDir);
}

/**
 * **The sync itself.** Call once at boot, before {@link WorldStore.readSidecars} /
 * {@link WorldRooms.boot} ever reads the world's sidecar copy (wired at `index.ts`, right before
 * `WorldRooms.boot`) — so a stale world self-heals before anything reads the stale copy.
 *
 * @param rawWorld  the raw `LVTT_WORLD` env value (`undefined`/blank means the default world —
 *                  mirrors {@link resolveWorldDir}'s own gate exactly, deliberately, so the two
 *                  can never disagree about which world is "the default").
 * @param worldDir  the resolved world directory (`resolveWorldDir`'s return value) — the sync
 *                  target is `<worldDir>/sidecars/core-rulebook`.
 * @param moduleDir the server module's directory (`import.meta.dir` from `index.ts`) — the sync
 *                  source is resolved from it exactly how `resolveWorldDir` resolves the default
 *                  world dir: `<moduleDir>/../../packs/core-rulebook/sidecar`.
 */
export async function syncCoreRulebookSidecar(
  rawWorld: string | undefined,
  worldDir: string,
  moduleDir: string,
): Promise<SidecarSyncResult> {
  const explicit = rawWorld?.trim();
  if (explicit !== undefined && explicit !== "") {
    return { kind: "skipped-explicit-world" }; // an operator-pinned world is never touched.
  }

  const repoRoot = join(moduleDir, "..", "..");
  const sourceDir = join(repoRoot, "packs", "core-rulebook", "sidecar");
  const incoming = await readPackSidecarSourceDir(sourceDir);
  if (incoming === null) {
    return { kind: "skipped-source-absent" }; // a deployed box ships no packs/ — expected, silent.
  }

  let reasons: string[];
  try {
    const parsed = parseSidecar(incoming);
    reasons = parsed.rejected.map((r) => `"${r.id}": ${r.reason}`);
  } catch (err) {
    reasons = [errorMessage(err)];
  }
  if (reasons.length > 0) {
    console.error(
      `lancer-vtt: refusing to sync packs/core-rulebook/sidecar into the world — the incoming pack ` +
        `has ${reasons.length} problem(s); the world's existing sidecar copy is left untouched:\n` +
        reasons.map((r) => `  - ${r}`).join("\n"),
    );
    return { kind: "refused", reasons };
  }

  const targetDir = join(worldDir, "sidecars", CORE_RULEBOOK_SIDECAR_NAME);
  await swapInSidecarDir(targetDir, incoming);
  return { kind: "synced" };
}
