/**
 * RAM over the `lvtt` command surface (melee-control-actions Phase 1, Lancer Core p.70). Ported
 * from `cli/scripts/ram.sh`.
 *
 * `encounter attack <atk> <tgt> --weapon act_ram [--push]` resolves Ram through the attack spine:
 * a melee attack vs Evasion against an adjacent character the same Size or smaller that emits no
 * weapon damage. On a hit the target is knocked Prone (no save); with `--push` it is also moved
 * one space directly away from the attacker.
 *
 *   A. hit, no `--push`: Prone lands, position unchanged.
 *   B. hit, `--push`: still Prone, pushed one cell away (x=1 to x=2).
 *   C. a Size-2 NPC placed adjacent: rejected by the Size gate before any dice.
 *   D. push into an equal-Size hostile's cell (movement-pass-through Phase 3): zero progress,
 *      the target never stacks onto the hostile.
 *
 * Dice: A rolls one to-hit d20 (18). Def is Prone from A on, and Prone's +1 targetAccuracy (Core
 * p.77) makes B and D each draw the d20 (18) plus one accuracy d6 (1). C is rejected before any
 * roll. Order: A(18) B(18,1) D(18,1).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "ram";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 18, 1, 18, 1], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

const prone = (c: any) => (c.statuses ?? []).some((s: { name: string }) => s.name === "Prone");

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("ram: hit knocks Prone; --push shoves one cell away; a larger target is rejected; a push into a hostile makes no progress", async () => {
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", atk.pilotId, "--level", "2"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk.pilotId, "--name", "Bulldozer", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk.pilotId, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def.pilotId, "--name", "Sandbag", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", def.pilotId, "--mech", dmech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // atk at (0,0), def one cell east at (1,0): adjacent, inside Ram's threat-1 reach.
  expectOk(await enc("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Rammer", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "1,0"));

  // A: hit without --push. Prone, not moved.
  const ar = expectOk(await enc("attack", "atk", "def", "--weapon", "act_ram", "--json")).json!;
  expect(ar.hit).toBe(true);
  const a = ar.state;
  expect(prone(a.combatants.def)).toBe(true);
  expect(a.combatants.def.pos).toMatchObject({ x: 1, y: 0 });

  // B: hit with --push. Pushed directly away to (2,0), still Prone.
  const br = expectOk(await enc("attack", "atk", "def", "--weapon", "act_ram", "--push", "--json")).json!;
  expect(br.hit).toBe(true);
  const b = br.state;
  expect(b.combatants.def.pos).toMatchObject({ x: 2, y: 0 });
  expect(prone(b.combatants.def)).toBe(true);

  // C: a Size-2 demolisher whose footprint touches atk, so only the Size gate can reject.
  expectOk(await enc("add", "--npc", "demolisher", "--tier", "1", "--name", "Demolisher", "--combatant-id", "big"));
  expectOk(await enc("place", "--combatant", "big", "--to", "0,1"));
  const beforeC = await state();
  expectRejected(await enc("attack", "atk", "big", "--weapon", "act_ram"), "same Size or smaller");
  const afterC = await state();
  expect(prone(afterC.combatants.big)).toBe(false);
  expect(afterC.combatants.big.pos).toEqual(beforeC.combatants.big.pos);
  expect(afterC.combatants).toEqual(beforeC.combatants);
  // "Before any dice" is witnessed by D's hit below: had C consumed the 18, D's d20 would draw 1 and miss.

  // D: atk re-placed at (1,0); an equal-Size hostile at (3,0) sits where a push of def@(2,0) would land.
  expectOk(await enc("place", "--combatant", "atk", "--to", "1,0"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Blocker", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "3,0"));
  const dr = expectOk(await enc("attack", "atk", "def", "--weapon", "act_ram", "--push", "--json")).json!;
  // D must hit, or a miss (which also leaves def at x=2) would pass for the push gate.
  expect(dr.hit).toBe(true);
  const d = dr.state;
  expect(d.combatants.def.pos).toMatchObject({ x: 2, y: 0 });
  expect(d.combatants.foe.pos).toMatchObject({ x: 3, y: 0 });
});
