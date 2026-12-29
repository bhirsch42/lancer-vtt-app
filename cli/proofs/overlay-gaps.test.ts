/**
 * `lvtt overlay gaps`, the compendium → overlay diagnostic (the mirror of `overlay validate`),
 * against the REAL shipped `packs/core-rulebook/sidecar` and the real core + Long Rim compendium
 * (`unmechanized-content-diagnostic` Phase 1 item 3). Ported from `cli/scripts/overlay-gaps.sh`.
 *
 * Proves: the four-verdict census sums to the whole walked corpus; the unclassified-kind bucket is
 * its own non-empty line, a subset of nothing-to-mechanize; `t_black_thumb:3` (unauthored) is
 * listed while `t_black_thumb:1` and `:2` (authored) are not, so the classifier drains as
 * content lands; `pg_extra_rations`, every weapon tag and the five real pilots' 14 fielded mech
 * weapons are not listed; and the no-`--pack` default names itself and reports strictly more gaps.
 *
 * WHEN `t_black_thumb:3` IS AUTHORED the "live gap" expect fails. That is intended: re-point it at
 * any id from `lvtt overlay gaps --pack <sidecar> --json`'s `unmechanized` list and move the closed
 * one into the NOT-listed checks.
 *
 * `gaps` is local and read-only: it never talks to the server. The world only supplies the call
 * path; its `packs/` dir is absent, so the compendium is core + Long Rim, as in the bash script.
 */
import { join } from "node:path";
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const SIDECAR = join(REPO_ROOT, "packs/core-rulebook/sidecar");

/** The five real pilots' 14 fielded mech weapons (`mechanizationCensus.pin.test.ts`'s FIELDED_INVENTORY). */
const FIELDED_WEAPONS = [
  "mw_shotgun",
  "mw_charged_blade",
  "mw_anti_materiel_rifle",
  "mw_thermal_rifle",
  "mw_thermal_pistol",
  "mw_nexus_hunter_killer",
  "mw_nexus_light",
  "mw_howitzer",
  "mw_pistol",
  "mw_tactical_melee_weapon",
  "mw_mortar",
  "mw_heavy_machine_gun",
  "mw_missile_rack",
  "mw_assault_rifle",
];

let world: ProofWorld;
let gm: Lvtt;

beforeAll(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterAll(async () => {
  await world.down();
});

async function gaps(...args: string[]): Promise<JsonRecord> {
  return expectOk(await gm("overlay", "gaps", ...args, "--json")).json!;
}

test("overlay gaps: the human census over the shipped sidecar renders", async () => {
  const r = expectOk(await gm("overlay", "gaps", "--pack", SIDECAR));
  expect(r.stdout).toContain(`SEED_OVERLAY ∪ ${SIDECAR}`);
  expect(r.stdout).toContain("<- the reported gap");
});

test("overlay gaps --pack <sidecar> --json: the exit-criteria census", async () => {
  const out = await gaps("--pack", SIDECAR);
  expect(out.ok).toBe(true);
  expect(out.pack).toBe(SIDECAR);

  // The four verdicts sum to the whole corpus: nothing double-counted or dropped.
  const c = out.counts;
  expect(c.mechanized + c["nothing-to-mechanize"] + c["ruled-narrative"] + c.unmechanized).toBe(out.entries);
  expect(out.entries).toBeGreaterThan(0);

  // unclassified-kind is a real, non-empty subset of nothing-to-mechanize.
  expect(out.unclassifiedKind).toBeGreaterThan(0);
  expect(out.unclassifiedKind).toBeLessThanOrEqual(c["nothing-to-mechanize"]);

  const unmechanized: string[] = out.unmechanized;
  expect(unmechanized).toHaveLength(c.unmechanized);

  // Two-sided on the same talent: rank 3 is a live gap, ranks 1 (18dd89b0) and 2 (ll1-features 4.1) are authored.
  expect(unmechanized).toContain("t_black_thumb:3");
  expect(unmechanized).not.toContain("t_black_thumb:1");
  expect(unmechanized).not.toContain("t_black_thumb:2");

  // A gear item with no mechanical footprint appears nowhere in the report.
  expect(JSON.stringify(out)).not.toContain("pg_extra_rations");

  // Every weapon tag resolves mechanized through the structural-tag vector, never the overlay.
  expect(unmechanized.filter((id) => id.startsWith("tg_"))).toEqual([]);

  // Every fielded mech weapon resolves mechanized through the frozen WeaponProfile.
  for (const w of FIELDED_WEAPONS) expect(unmechanized, `fielded weapon ${w} reported unmechanized`).not.toContain(w);
});

test("overlay gaps (no --pack): the intrinsics-only default names itself and reports strictly more gaps", async () => {
  const withPack = await gaps("--pack", SIDECAR);
  const noPack = await gaps();
  expect(noPack.pack).toBeNull();
  expect(noPack.counts.unmechanized).toBeGreaterThan(withPack.counts.unmechanized);
});
