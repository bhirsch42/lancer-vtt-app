/**
 * A granted `request_activate` (Pattern-A Smoke Charges) is once per turn, independent of its
 * scene-wide Limited{3} charge pool — the developer's reported bug "I was allowed to use it twice
 * in a turn" (`granted-action-usage-limits` Phase 2).
 *
 * 1. The first throw of the turn is accepted (non-vacuity).
 * 2. A second throw the same turn, with an action point still open and 2 of 3 charges left, is
 *    rejected by the once-per-turn wall, not by the budget or the Limited wall.
 * 3. The rejection is a true no-op: no charge, no action point, no second stamp.
 * 4. After the round turns over, a throw at a fresh site is legal again.
 *
 * The two ledgers key differently (`decisions/0123` D4): the scene charge counter sits on the pool
 * name `ms_pattern_a_smoke_charges`, the per-turn `actionUses` stamp on the composite id `…:0`.
 * Each accepted throw lands at a fresh site, because `create_area` at an already-live site is an
 * idempotent no-op that would look like the wall firing.
 *
 * No dice: Smoke Charges is a pure area-create. Everything runs as the GM.
 *
 * Ported from cli/scripts/smoke-charges-once-per-turn.sh.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const POOL = "ms_pattern_a_smoke_charges";
const ACTION = `${POOL}:0`;
const ENC = "smoke-oncepert";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function state(): Promise<JsonRecord> {
  return expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state;
}

/** The three ledgers the proof reads, plus which area records are live. */
async function ledgers() {
  const s = await state();
  return {
    sceneUses: s.combatants.atk.current.affordanceState?.[POOL]?.uses,
    turnUses: s.activation.turn?.budget?.actionUses?.[ACTION],
    actionsLeft: s.activation.turn?.budget?.actions,
    areas: Object.keys(s.areaEffects ?? {}).sort(),
  };
}

test("Smoke Charges: once per turn, rejected same-turn with charges and budget left, legal again next turn", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Cloudbank", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", POOL));

  // The thrower is placed (engages the site-range gate); each NPC sits Range 5 away at its own site.
  const packs = join(world.dir, "packs");
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "atk", "--to", "10,10", "--encounter", ENC));
  expectOk(await gm("encounter", "add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "N1", "--combatant-id", "n1", "--encounter", ENC));
  expectOk(await gm("encounter", "add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "N2", "--combatant-id", "n2", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "n1", "--to", "15,10", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "n2", "--to", "5,10", "--encounter", ENC));

  // Round 1: throw #1 at n1's site is accepted.
  expectOk(await gm("encounter", "activate-unit", "atk", "--encounter", ENC));
  expectOk(await gm("encounter", "activate", "atk", ACTION, "--site", "15,10", "--encounter", ENC));
  const after1 = await ledgers();
  expect(after1.sceneUses).toBe(1);
  expect(after1.turnUses).toBe(1);
  expect(after1.actionsLeft).toBe(1);
  expect(after1.areas).toContain("atk:area:15,10");

  // Throw #2, same turn, one action point still open and 2 of 3 charges left: rejected once-per-turn.
  expectRejected(
    await gm("encounter", "activate", "atk", ACTION, "--site", "15,10", "--encounter", ENC),
    "already used this action this turn",
  );

  // True no-op: nothing spent, nothing stamped, no second area record.
  const after2 = await ledgers();
  expect(after2.sceneUses).toBe(1);
  expect(after2.turnUses).toBe(1);
  expect(after2.actionsLeft).toBe(after1.actionsLeft);
  expect(after2.areas).toEqual(after1.areas);

  // Close the round: every able unit acts (bare activate/end-turn for the NPCs), then end-round.
  expectOk(await gm("encounter", "end-turn", "atk", "--encounter", ENC));
  for (const n of ["n1", "n2"]) {
    expectOk(await gm("encounter", "activate-unit", n, "--encounter", ENC));
    expectOk(await gm("encounter", "end-turn", n, "--encounter", ENC));
  }
  expectOk(await gm("encounter", "end-round", "--encounter", ENC));

  // Round 2: fresh turn, fresh once-per-turn ledger; a throw at n2's fresh site is accepted.
  expectOk(await gm("encounter", "activate-unit", "atk", "--encounter", ENC));
  expect((await ledgers()).turnUses).toBeUndefined();
  expectOk(await gm("encounter", "activate", "atk", ACTION, "--site", "5,10", "--encounter", ENC));
  const after3 = await ledgers();
  expect(after3.sceneUses).toBe(2);
  expect(after3.turnUses).toBe(1);
  expect(after3.areas).toContain("atk:area:5,10");
});
