/**
 * DIRECT HIT landing through an OVERWATCH reaction attack during the DEFENDER'S OWN turn keeps its
 * Stunned for one full round (`expiry-matcher-collapse` Phase 2.3, `decisions/0132`). Ported from
 * `cli/scripts/direct-hit-overwatch.sh`.
 *
 * `tables.ts`'s Structure Damage rows build `StatusAddStep`s directly, bypassing the shared
 * `add_status` choke point, so they need their own `appliedTurn` stamp. Direct Hit (Core p.80:
 * "STUNNED until the end of your next turn") applied mid-way through def's own turn must survive
 * that same turn's end, survive the other combatants' turn-ends, survive def's next turn START, and
 * clear only at def's genuinely next turn END. Undo re-adds the exact instance, stamp included;
 * redo clears it again.
 *
 * `decoy` (pc, def's side) exists so round 1 closes unambiguously with three combatants.
 *
 * Dice: d20=15 (hit), damage 1d6=4 (drops def from 1 HP to 0 → 1 structure marked), structure
 * check 1d6=1 (single 1) → DIRECT HIT at remaining structure 3 → STUNNED, no save.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "directhit";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 1], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

const stunnedIn = (statuses: JsonRecord[] | undefined) => (statuses ?? []).find((s) => s.name === "Stunned");

/** def's Stunned instance, or undefined. */
async function stunned(): Promise<JsonRecord | undefined> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return stunnedIn(state.combatants.def.statuses);
}

async function everest(callsign: string, name: string, mechName: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return pilot.pilotId;
}

test("direct-hit-overwatch: Stunned from a Direct Hit during def's own turn clears at def's genuinely next turn-end, undoably", async () => {
  const defPilot = await everest("Anvil", "R. Stone", "Bastion");
  const decoyPilot = await everest("Bystander", "J. Doe", "Sidecar");

  expectOk(await enc("add", "--pilot", defPilot, "--mech", "0", "--name", "Bastion", "--combatant-id", "def"));
  expectOk(await enc("add", "--pilot", decoyPilot, "--mech", "0", "--name", "Sidecar", "--combatant-id", "decoy"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Shooter", "--combatant-id", "shooter"));
  expectOk(await enc("place", "--combatant", "def", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "decoy", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "shooter", "--to", "0,1"));
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "1"));
  expect(await stunned()).toBeUndefined();

  // 1. def's own turn is active; shooter's Overwatch hit lands mid-turn → Direct Hit → Stunned.
  expectOk(await enc("activate-unit", "def"));
  expectOk(await enc("attack", "shooter", "def", "--overwatch", "--weapon", "npc:0", "--choice", "brace:def=decline"));
  const applied = await stunned();
  expect(applied, "def should carry Stunned after the Overwatch Direct Hit").toBeDefined();
  expect(applied!.appliedTurn).toBe(1);

  // 2. def's own turn ends (the same turn Direct Hit fired during): Stunned must survive.
  expectOk(await enc("end-turn", "def"));
  expect(await stunned(), "first-turn punt: Stunned cleared at the end of the turn it was applied during").toBeDefined();

  // 3. shooter's and decoy's turn-ends are not def's: Stunned survives both.
  expectOk(await enc("activate-unit", "shooter"));
  expectOk(await enc("end-turn", "shooter"));
  expect(await stunned(), "Stunned should not clear on shooter's turn-end").toBeDefined();
  expectOk(await enc("activate-unit", "decoy"));
  expectOk(await enc("end-turn", "decoy"));
  expect(await stunned(), "Stunned should not clear on decoy's turn-end").toBeDefined();

  // 4. Round 2 opens npc-first (decoy, a pc, went last); shooter's turn-end still isn't def's.
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "shooter"));
  expectOk(await enc("end-turn", "shooter"));
  expect(await stunned(), "Stunned should still stand ahead of def's genuinely next turn").toBeDefined();

  // 5a. def's genuinely next turn STARTS: the expiry edge is 'end', so Stunned still stands.
  expectOk(await enc("activate-unit", "def"));
  const beforeClear = await stunned();
  expect(beforeClear, "Stunned cleared at def's next turn START, not its end").toBeDefined();

  // 5b. def's genuinely next turn ENDS: Stunned clears.
  expectOk(await enc("end-turn", "def"));
  expect(await stunned(), "Stunned should have cleared at def's genuinely next turn-end").toBeUndefined();

  // 6. Undo re-adds the exact instance, appliedTurn:1 stamp included.
  const undone = expectOk(await enc("undo", "--json")).json!;
  const restored = stunnedIn(undone.state.combatants.def.statuses);
  expect(restored, "undo should have restored Stunned").toBeDefined();
  expect(restored!.appliedTurn).toBe(1);
  expect(restored).toEqual(beforeClear);
  expect(await stunned()).toEqual(beforeClear);

  // 6b. Redo clears it again.
  expectOk(await enc("redo"));
  expect(await stunned(), "redo should have re-cleared Stunned").toBeUndefined();
});
