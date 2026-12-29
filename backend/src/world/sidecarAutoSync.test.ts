/**
 * The core-rulebook sidecar sync MECHANICS, not the behavioral proof. Pins: fires for the default
 * world; does NOT fire for an explicit `LVTT_WORLD`; silent no-op when the repo source is absent;
 * refuses and leaves the world intact when the incoming pack has a rejected entry; copies only
 * `manifest.json` + `overlay/*.json` (imports no sibling file); leaves an unrelated GM sidecar dir
 * alone.
 *
 * **What this file deliberately does NOT prove:** "the files are equal after boot" is
 * near-tautological on its own. The behavioral proof is `sidecarAutoSync.integration.test.ts`,
 * which drives a real smoke-grenade activation through a real `WorldRooms` over a real
 * `FsWorldStore` and asserts on `state.areaEffects` — engine BEHAVIOR, not file bytes. This file
 * only pins that the sync function does the right file-level thing under each condition above.
 *
 * Every world/repo dir here is a throwaway `mkdtemp` — this suite must never touch
 * `worktrees/main/world` or point a server at it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MANIFEST_FILE, OVERLAY_DIR, type SidecarFiles } from "@lancer-vtt/rules";
import { CORE_RULEBOOK_SIDECAR_NAME, syncCoreRulebookSidecar } from "./sidecarAutoSync";

// ── throwaway-dir bookkeeping ─────────────────────────────────────────────────────────

let cleanupDirs: string[] = [];
beforeEach(() => {
  cleanupDirs = [];
});
afterEach(async () => {
  await Promise.all(cleanupDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function tmp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

async function writeFilesUnder(root: string, files: SidecarFiles): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

/** A fake "repo root" + "server module dir" pair, matching the real `backend/src` ↔ repo-root shape `resolveWorldDir`/`syncCoreRulebookSidecar` both rely on (`moduleDir/../.. === repoRoot`). */
async function makeFakeRepo(): Promise<{ repoRoot: string; moduleDir: string }> {
  const repoRoot = await tmp("lvtt-sync-repo-");
  const moduleDir = join(repoRoot, "backend", "src");
  await mkdir(moduleDir, { recursive: true });
  return { repoRoot, moduleDir };
}

function sourceSidecarDir(repoRoot: string): string {
  return join(repoRoot, "packs", "core-rulebook", "sidecar");
}

// ── fixture data (reuses the tracked drifted-sidecar fixture) ──

/** The tracked fixture, byte-for-byte: 1 schema-rejected entry (`ms_pattern_a_smoke_charges`) + 3 clean siblings. */
function fullDriftedFixtureFiles(): SidecarFiles {
  const dir = join(import.meta.dir, "fixtures", "drifted-sidecar");
  const files: SidecarFiles = { [MANIFEST_FILE]: readFileSync(join(dir, MANIFEST_FILE), "utf8") };
  for (const name of readdirSync(join(dir, OVERLAY_DIR)).filter((n) => n.endsWith(".json")).sort()) {
    files[`${OVERLAY_DIR}/${name}`] = readFileSync(join(dir, OVERLAY_DIR, name), "utf8");
  }
  return files;
}

/** The same fixture MINUS its one rejected entry — a genuinely schema-valid pack, derived (not hand-authored) from the tracked fixture. */
function validSubsetFiles(): SidecarFiles {
  const all = fullDriftedFixtureFiles();
  const badPath = `${OVERLAY_DIR}/ms_pattern_a_smoke_charges.json`;
  const manifest = JSON.parse(all[MANIFEST_FILE]!) as { entries: string[] };
  const files: SidecarFiles = {
    [MANIFEST_FILE]: JSON.stringify({ ...manifest, entries: manifest.entries.filter((id) => id !== "ms_pattern_a_smoke_charges") }),
  };
  for (const [path, content] of Object.entries(all)) {
    if (path === MANIFEST_FILE || path === badPath) continue;
    files[path] = content;
  }
  return files;
}

// ── tests ──────────────────────────────────────────────────────────────────────────────

describe("syncCoreRulebookSidecar — default-world gate (D6)", () => {
  test("fires when LVTT_WORLD is unset (the default world)", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await writeFilesUnder(sourceSidecarDir(repoRoot), validSubsetFiles());
    const worldDir = await tmp("lvtt-sync-world-");

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("synced");
    const targetDir = join(worldDir, "sidecars", CORE_RULEBOOK_SIDECAR_NAME);
    expect((await readdir(targetDir)).sort()).toEqual(["manifest.json", "overlay"]);
  });

  test("fires when LVTT_WORLD is blank/whitespace (mirrors resolveWorldDir's own unset-vs-blank treatment)", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await writeFilesUnder(sourceSidecarDir(repoRoot), validSubsetFiles());
    const worldDir = await tmp("lvtt-sync-world-");

    const result = await syncCoreRulebookSidecar("   ", worldDir, moduleDir);

    expect(result.kind).toBe("synced");
  });

  test("does NOT fire for an explicit LVTT_WORLD, and never touches that world's sidecars/ dir", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await writeFilesUnder(sourceSidecarDir(repoRoot), validSubsetFiles());
    const worldDir = await tmp("lvtt-sync-world-");

    const result = await syncCoreRulebookSidecar("/some/pinned/repro/world", worldDir, moduleDir);

    expect(result.kind).toBe("skipped-explicit-world");
    await expect(readdir(join(worldDir, "sidecars"))).rejects.toThrow(); // never even created
  });
});

describe("syncCoreRulebookSidecar — absent repo source (a deployed box ships no packs/)", () => {
  test("is a SILENT no-op when packs/core-rulebook/sidecar doesn't exist", async () => {
    const { moduleDir } = await makeFakeRepo(); // no packs/ dir written at all
    const worldDir = await tmp("lvtt-sync-world-");

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("skipped-source-absent");
    await expect(readdir(join(worldDir, "sidecars"))).rejects.toThrow();
  });
});

describe("syncCoreRulebookSidecar — validate before overwrite (D8)", () => {
  test("refuses loudly and leaves the world's existing copy INTACT when the incoming pack has a rejected entry", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await writeFilesUnder(sourceSidecarDir(repoRoot), fullDriftedFixtureFiles()); // includes the bad entry
    const worldDir = await tmp("lvtt-sync-world-");
    const targetDir = join(worldDir, "sidecars", CORE_RULEBOOK_SIDECAR_NAME);
    const staleManifest = JSON.stringify({ marker: "pre-existing-stale-but-working-copy" });
    await writeFilesUnder(targetDir, { [MANIFEST_FILE]: staleManifest, [`${OVERLAY_DIR}/keep.json`]: '{"id":"keep","effects":[]}' });

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.reasons.join(" ")).toContain("ms_pattern_a_smoke_charges");
    }
    // The pre-existing world copy is untouched, byte-for-byte.
    expect(await readFile(join(targetDir, MANIFEST_FILE), "utf8")).toBe(staleManifest);
    expect((await readdir(join(targetDir, OVERLAY_DIR))).sort()).toEqual(["keep.json"]);
  });

  test("a structurally malformed incoming pack (bad manifest JSON) also refuses rather than throwing out to the caller", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await mkdir(sourceSidecarDir(repoRoot), { recursive: true });
    await writeFile(join(sourceSidecarDir(repoRoot), MANIFEST_FILE), "not json {{{");
    const worldDir = await tmp("lvtt-sync-world-");

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("refused");
    await expect(readdir(join(worldDir, "sidecars"))).rejects.toThrow(); // never wrote a broken copy
  });
});

describe("syncCoreRulebookSidecar — exactly manifest.json + overlay/*.json, no sibling import (D7/point 6)", () => {
  test("a stray file INSIDE sidecar/ (top-level) and a non-.json file inside overlay/ are both ignored, never copied into the world", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    const srcDir = sourceSidecarDir(repoRoot);
    await writeFilesUnder(srcDir, validSubsetFiles());
    // A stray top-level file (like a README) and a non-json overlay file (like editor notes).
    await writeFile(join(srcDir, "README.md"), "not part of the pack");
    await writeFile(join(srcDir, OVERLAY_DIR, "notes.txt"), "not part of the pack either");
    // The pack's own source sits OUTSIDE sidecar/, one level up — confirm a sibling file there
    // doesn't even get a chance to be read.
    await writeFile(join(repoRoot, "packs", "core-rulebook", "pack.ts"), "export default {};");
    const worldDir = await tmp("lvtt-sync-world-");

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("synced");
    const targetDir = join(worldDir, "sidecars", CORE_RULEBOOK_SIDECAR_NAME);
    expect((await readdir(targetDir)).sort()).toEqual(["manifest.json", "overlay"]); // no README.md
    expect((await readdir(join(targetDir, OVERLAY_DIR))).sort()).toEqual(["argonaut-shield.json", "power-up.json", "stasis.json"]); // no notes.txt
  });
});

describe("syncCoreRulebookSidecar — one pack, one direction (D7)", () => {
  test("leaves an unrelated GM-supplied sidecar dir in the world completely untouched", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await writeFilesUnder(sourceSidecarDir(repoRoot), validSubsetFiles());
    const worldDir = await tmp("lvtt-sync-world-");
    const gmDir = join(worldDir, "sidecars", "gm-homebrew-pack");
    const gmManifest = JSON.stringify({ marker: "gm's own pack, never touched by this sync" });
    await writeFilesUnder(gmDir, { [MANIFEST_FILE]: gmManifest, [`${OVERLAY_DIR}/x.json`]: '{"id":"x","effects":[]}' });

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("synced");
    expect(await readFile(join(gmDir, MANIFEST_FILE), "utf8")).toBe(gmManifest);
    expect((await readdir(join(gmDir, OVERLAY_DIR))).sort()).toEqual(["x.json"]);
  });

  test("copied bytes are IDENTICAL to the repo source (a real re-sync, not a placeholder write)", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    const source = validSubsetFiles();
    await writeFilesUnder(sourceSidecarDir(repoRoot), source);
    const worldDir = await tmp("lvtt-sync-world-");

    await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    const targetDir = join(worldDir, "sidecars", CORE_RULEBOOK_SIDECAR_NAME);
    for (const [rel, content] of Object.entries(source)) {
      expect(await readFile(join(targetDir, rel), "utf8")).toBe(content);
    }
  });

  test("re-running the sync over a STALE core-rulebook world copy replaces it with the fresh, valid pack (the actual self-heal)", async () => {
    const { repoRoot, moduleDir } = await makeFakeRepo();
    await writeFilesUnder(sourceSidecarDir(repoRoot), validSubsetFiles());
    const worldDir = await tmp("lvtt-sync-world-");
    const targetDir = join(worldDir, "sidecars", CORE_RULEBOOK_SIDECAR_NAME);
    // Seed a stale (but structurally-fine) prior copy — a different entry set entirely.
    await writeFilesUnder(targetDir, {
      [MANIFEST_FILE]: JSON.stringify({ entries: ["stale"] }),
      [`${OVERLAY_DIR}/stale.json`]: '{"id":"stale","effects":[]}',
    });

    const result = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);

    expect(result.kind).toBe("synced");
    expect((await readdir(join(targetDir, OVERLAY_DIR))).sort()).toEqual(["argonaut-shield.json", "power-up.json", "stasis.json"]);
  });
});
