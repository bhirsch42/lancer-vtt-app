/**
 * An overlay entry whose id no loaded pack provides is skipped BY ITSELF, and the rest of the
 * sidecar still loads (`decisions/0135`'s 2026-09-03 amendment):
 *
 *   sidecar + NPC .lcp staged   →  boot  →  every declared entry accepted, unresolvable []
 *   remove the .lcp, restart    →  boot  →  declared − N accepted, the manifest's N npcf_* ids listed
 *   put the .lcp back, restart  →  boot  →  every declared entry accepted, unresolvable []  (control)
 *
 * The whole rail end to end through a real booted server: the loader partition, the `load` field
 * on `GET /api/world/sidecars`, and `lvtt world sidecars --json` reading it. The regression this
 * catches is a return to the pack-level throw, which shows up as accepted 0 rather than
 * declared − N. Both counts are derived at runtime from the load report, never hard-coded.
 *
 * A world missing a purchased .lcp is the ordinary state of a deployment that has not bought
 * that content: it must boot, and it must say what it is missing. Both halves are asserted.
 *
 * Ported from cli/scripts/sidecar-unresolvable-skip.sh.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { access, cp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// The `npcf_*` ids the shipped `packs/core-rulebook/sidecar` declares, derived from its
// `manifest.json` so a new NPC feature entry needs no edit here (roadmap
// `npcf-id-list-single-source`). A display-name status an NPC entry plants, such as
// `"Crush Targeting Target"`, carries no `npcf_` prefix and resolves against the base packs, so it is not in this set.
const NPCF_IDS = (
  JSON.parse(readFileSync(join(REPO_ROOT, "packs/core-rulebook/sidecar/manifest.json"), "utf8")) as { entries: string[] }
).entries
  .filter((id) => id.startsWith("npcf_"))
  .sort();

let world: ProofWorld;
let gm: Lvtt;
beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});
afterEach(async () => {
  await world.down();
});

/** The core-rulebook sidecar's row in `lvtt world sidecars --json`. */
async function coreRulebook(): Promise<JsonRecord> {
  const r = expectOk(await gm("world", "sidecars", "--json"));
  const sidecar = (r.json!.sidecars ?? []).find((s: JsonRecord) => s.name === "core-rulebook");
  expect(sidecar, "no core-rulebook sidecar in the load report").toBeDefined();
  return sidecar as JsonRecord;
}

/** What the manifest declares: accepted + schema-rejected + unresolvable. */
const declared = (s: JsonRecord): number => s.accepted + s.rejected.length + s.unresolvable.length;

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

test("an unresolvable overlay entry is skipped by itself; the rest of the sidecar loads", async () => {
  const npcPack = join(world.dir, "packs", basename(NPC_PACK_FIXTURE));

  // 1. BASELINE — sidecar staged WITH its NPC .lcp: everything resolves.
  expectOk(await gm("world", "sidecars"));
  const baseline = await coreRulebook();
  const DECLARED = declared(baseline);
  const EXPECTED_ACCEPTED = DECLARED - NPCF_IDS.length;
  expect(NPCF_IDS.length, "the derived npcf_* set is non-empty").toBeGreaterThan(0);
  expect(baseline.accepted, "every declared entry accepted with the pack present").toBe(DECLARED);
  expect(baseline.unresolvable, "nothing unresolvable with the pack present").toHaveLength(0);
  expect(baseline.rejected, "nothing schema-rejected (the shipped pack is clean)").toHaveLength(0);

  // 2. REMOVE the NPC .lcp and restart — a deployment that has not purchased that content. The
  //    world must still BOOT, minus the npcf_* entries.
  await rm(npcPack, { force: true });
  expect(await exists(npcPack), "the NPC pack was removed").toBe(false);
  await world.restart();
  expectOk(await gm("world", "sidecars"));
  const partial = await coreRulebook();
  expect(partial.accepted, "the OTHER entries still loaded (not a whole-sidecar drop)").toBe(EXPECTED_ACCEPTED);
  expect(partial.unresolvable, "every npcf_* entry counted unresolvable").toHaveLength(NPCF_IDS.length);
  expect(
    partial.unresolvable.map((u: JsonRecord) => u.id).sort(),
    "the unresolvable ids are exactly the npcf_* set, by name",
  ).toEqual([...NPCF_IDS].sort());
  expect(partial.rejected, "an unresolvable entry is NOT a schema rejection (separate buckets)").toHaveLength(0);
  expect(declared(partial), "the pack still declares every entry — only the LOAD changed").toBe(DECLARED);

  // 3. The verb exits 0 on a partial load: it reports a state, it does not judge one (D6/D7: the
  //    strict ship/no-ship gate is `overlay validate`, not this).
  const verb = await gm("world", "sidecars");
  expect(verb.exitCode, `world sidecars exits 0 even with ${NPCF_IDS.length} entries skipped`).toBe(0);

  // 4. CONTROL — put the .lcp back and restart: the skip is caused by the MISSING PACK, not by
  //    anything sticky in the world folder or the sidecar bytes.
  await cp(NPC_PACK_FIXTURE, npcPack);
  await world.restart();
  expectOk(await gm("world", "sidecars"));
  const restored = await coreRulebook();
  expect(restored.accepted, "every entry accepted again once the pack is back").toBe(DECLARED);
  expect(restored.unresolvable, "nothing unresolvable again").toHaveLength(0);
});
