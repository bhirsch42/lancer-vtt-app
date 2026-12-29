/**
 * The sidecar pack toolchain is driveable through the local `lvtt overlay` verbs, with no world
 * and no server: `overlay export` writes the seed corpus as a deterministic sidecar pack (a
 * manifest plus one `overlay/<slug>.json` per entity), a second export is byte-identical,
 * `overlay validate` flags the seed's one synthetic id while resolving real compendium tags and
 * engine-intrinsic statuses, and the shipped `packs/core-rulebook/sidecar` validates clean
 * against the base packs plus the NPC v3 fixture.
 *
 * Ported from cli/scripts/sidecar-roundtrip.sh.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, REPO_ROOT, expectOk, expectRejected, localLvtt as lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lvtt-sidecar-roundtrip-"));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** Every file under `dir`, relative path → bytes, for a byte-identical comparison. */
async function snapshot(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const rel of (await readdir(dir, { recursive: true })).sort()) {
    const path = join(dir, rel);
    if (statSync(path).isFile()) files.set(rel, (await readFile(path)).toString("base64"));
  }
  return files;
}

const exportSeed = (out: string) =>
  lvtt("overlay", "export", "--out", out, "--id", "core-rulebook-effects", "--enriches", "Lancer Core Book", "--json");

test("export is deterministic and validate flags only the synthetic id", async () => {
  const dir = join(tmp, "a/sidecar");
  const dir2 = join(tmp, "b/sidecar");

  // export: a manifest plus one overlay file per entity (DH4).
  const exported = expectOk(await exportSeed(dir));
  expect(existsSync(join(dir, "manifest.json"))).toBe(true);
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  expect(manifest.id).toBe("core-rulebook-effects");
  expect(manifest.enriches).toBe("Lancer Core Book");
  const overlayFiles = await readdir(join(dir, "overlay"));
  expect(overlayFiles.length).toBe(exported.json!.entries);
  expect(overlayFiles.length).toBe(manifest.entries.length);
  // The ids the validate checks below are about are really in the seed, so they can't pass vacuously.
  expect(manifest.entries).toEqual(expect.arrayContaining(["fx_turn_start_demo", "tg_ap", "Impaired"]));

  // re-export: byte-identical (the H1 determinism invariant).
  expectOk(await exportSeed(dir2));
  const first = await snapshot(dir);
  expect(await snapshot(dir2)).toEqual(first);

  // validate: the missing-content gate (DH1) rejects the synthetic id and resolves the real ones.
  const validated = expectRejected(await lvtt("overlay", "validate", dir, "--json"), "reference content no loaded pack provides");
  const missing: string[] = validated.error!.missing.map((m: { id: string }) => m.id);
  const rejected: string[] = validated.error!.rejected.map((r: { id: string }) => r.id);
  expect(missing).toContain("fx_turn_start_demo");
  expect([...missing, ...rejected]).not.toContain("tg_ap");
  expect([...missing, ...rejected]).not.toContain("Impaired");
  expect(missing).toEqual(["fx_turn_start_demo"]);
  expect(rejected).toEqual([]);
  // validate is read-only: the sidecar is unchanged.
  expect(await snapshot(dir)).toEqual(first);
});

test("the shipped core-rulebook sidecar validates clean against base + NPC v3", async () => {
  const realSidecar = join(REPO_ROOT, "packs/core-rulebook/sidecar");
  expect(existsSync(realSidecar) && statSync(realSidecar).isDirectory()).toBe(true);
  const npcPacks = join(tmp, "packs");
  await mkdir(npcPacks, { recursive: true });
  await cp(NPC_PACK_FIXTURE, join(npcPacks, "lancer-npc-data-v3.lcp"));

  const r = expectOk(await lvtt("overlay", "validate", realSidecar, "--packs", npcPacks, "--json"));
  expect(r.json!.ok).toBe(true);
});
