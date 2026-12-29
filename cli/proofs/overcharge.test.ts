/**
 * OVERCHARGE over the `lvtt` command surface (Lancer Core p.78; NPC block p.280). Ported from
 * `cli/scripts/overcharge.sh`.
 *
 * Once per turn a mech may take +1 Quick action by paying escalating self-heat: 1 -> 1d3 -> 1d6 ->
 * 1d6+4, advancing each use. The heat flows through the ordinary heat / Overheating path, so a
 * step-4 Overcharge from the Heat Cap overheats (a stress point). A second Overcharge in the same
 * turn is rejected, and NPCs cannot Overcharge at all.
 *
 * Dice: none scripted, as in the script. Steps 2-4 roll real dice, so those checks assert ranges
 * and effects, never an exact total.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "overcharge";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** End m's turn, run n's, close the round, and reopen on m. */
async function nextTurnForM() {
  expectOk(await enc("end-turn", "m"));
  expectOk(await enc("activate-unit", "n"));
  expectOk(await enc("end-turn", "n"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "m"));
}

test("overcharge: escalating self-heat 1 / 1d3 / 1d6 / 1d6+4, +1 Quick action, once per turn, overheats at the cap, NPC-blocked", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Surge", "--name", "Max Power", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Reactor", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Reactor", "--combatant-id", "m"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Grunt", "--combatant-id", "n"));
  const heatCap: number = (await state()).combatants.m.base.maxHeat;
  expect(heatCap).toBeGreaterThan(0);

  // A. step 1: exactly 1 heat, +1 Quick action (2 -> 3), counter 0 -> 1.
  expectOk(await enc("activate-unit", "m"));
  const a = expectOk(await enc("overcharge", "m", "--json")).json!.state;
  expect(a.combatants.m.current.heat).toBe(1);
  expect(a.combatants.m.current.resources.overcharge_count).toBe(1);
  expect(a.activation.turn.budget.actions).toBe(3);

  // B. a second Overcharge the same turn is rejected by the dedicated once-per-turn gate, before any dice.
  expectRejected(await enc("overcharge", "m"), "has already Overcharged this turn");
  const b = await state();
  expect(b.combatants.m.current.resources.overcharge_count).toBe(1);
  expect(b.combatants.m.current.heat).toBe(1);
  expect(b.activation.turn.budget.actions).toBe(3);

  // C. step 2 (next turn): 1d3 heat.
  expectOk(await enc("set-heat", "--combatant", "m", "--heat", "0"));
  await nextTurnForM();
  const c = expectOk(await enc("overcharge", "m", "--json")).json!.state;
  expect(c.combatants.m.current.heat).toBeGreaterThanOrEqual(1);
  expect(c.combatants.m.current.heat).toBeLessThanOrEqual(3);
  expect(c.combatants.m.current.resources.overcharge_count).toBe(2);

  // D. step 3 (next turn): 1d6 heat.
  expectOk(await enc("set-heat", "--combatant", "m", "--heat", "0"));
  await nextTurnForM();
  const d = expectOk(await enc("overcharge", "m", "--json")).json!.state;
  expect(d.combatants.m.current.heat).toBeGreaterThanOrEqual(1);
  expect(d.combatants.m.current.heat).toBeLessThanOrEqual(6);
  expect(d.combatants.m.current.resources.overcharge_count).toBe(3);

  // E. step 4 (next turn) from the Heat Cap: 1d6+4 crosses it and Overheating fires (a stress point).
  await nextTurnForM();
  expectOk(await enc("set-heat", "--combatant", "m", "--heat", String(heatCap)));
  const stress0: number = (await state()).combatants.m.current.stress;
  const e = expectOk(await enc("overcharge", "m", "--json")).json!;
  expect(e.state.combatants.m.current.resources.overcharge_count).toBe(4);
  expect(e.overheated).toBe(true);
  expect(e.state.combatants.m.current.stress).toBeLessThan(stress0);

  // F. an NPC cannot Overcharge.
  expectOk(await enc("end-turn", "m"));
  expectOk(await enc("activate-unit", "n"));
  const f0 = (await state()).combatants.n;
  expectRejected(await enc("overcharge", "n"), "only mechs can Overcharge");
  const f1 = (await state()).combatants.n;
  expect(f1.current.heat).toEqual(f0.current.heat);
  expect(f1.current.resources?.overcharge_count).toBeUndefined();
  expect(f1.current).toEqual(f0.current);
});
