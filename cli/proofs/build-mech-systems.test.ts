/**
 * Mech systems over the `lvtt roster` command surface (mech-systems-mods Phase 2). Ported from
 * `cli/scripts/build-mech-systems.sh`.
 *
 * `equip-system` / `unequip-system` change the loadout, equipped-system SP flows into the computed
 * sheet's `spUsed`, and the reducer's SP-budget gate hard-rejects an equip that would exceed
 * `spMax`, leaving the loadout untouched. Core systems carry real `sp`, so no synthetic pack is
 * needed.
 *
 * Budget: an Everest pilot at level 2 has spMax 7 (frame.sp 6 + grit 1). The Deep Well Heat Sink
 * is sp 4 and Tokugawa-licensed at rank 2, so the pilot earns that license first.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest";
const SYS = "ms_deep_well_heat_sink"; // a core system, sp 4

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("build-mech-systems: equipped SP flows into spUsed, the SP gate rejects over budget as a no-op, unequip refunds", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Tinker", "--name", "Mara Voss", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Workhorse", "--json")).json!;
  const P = pilot.pilotId as string;
  const M = mech.mechId as string;
  const L = mech.loadoutId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", P, "--mech", M, "--frame", EVEREST));
  expectOk(await gm("roster", "set-level", "--pilot", P, "--level", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", P, "--license", "tokugawa", "--rank", "2"));

  /** The active mech's computed SP stats and the system ids equipped on its active loadout. */
  async function sheet(): Promise<{ spUsed: number; spMax: number; systems: string[] }> {
    const m = expectOk(await gm("roster", "show", "--pilot", P, "--json")).json!.pilot.mechs[0];
    return { spUsed: m.stats.spUsed, spMax: m.stats.spMax, systems: m.systems.map((s: { id: string }) => s.id) };
  }

  // 2. Baseline: no systems, spUsed 0 / spMax 7.
  const s0 = await sheet();
  expect(s0.spUsed).toBe(0);
  expect(s0.spMax).toBe(7);
  expect(s0.systems).toEqual([]);

  // 3. Equip within budget: spUsed 0 -> 4.
  const equip = ["roster", "equip-system", "--pilot", P, "--mech", M, "--loadout", L, "--system", SYS];
  expectOk(await gm(...equip));
  const s1 = await sheet();
  expect(s1.spUsed).toBe(4);
  expect(s1.systems).toEqual([SYS]);

  // 4. A second sp-4 system would reach 8 > 7: rejected, and a no-op.
  expectRejected(await gm(...equip), "sp used 8 would exceed budget 7");
  const s2 = await sheet();
  expect(s2.spUsed).toBe(4);
  expect(s2.systems).toEqual([SYS]);

  // 5. Unequip (the symmetric inverse): spUsed 4 -> 0.
  expectOk(await gm("roster", "unequip-system", "--pilot", P, "--mech", M, "--loadout", L, "--system", SYS));
  const s3 = await sheet();
  expect(s3.spUsed).toBe(0);
  expect(s3.systems).toEqual([]);
});
