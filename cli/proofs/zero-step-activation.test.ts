/**
 * A zero-step activation that RAN is charged, over the `lvtt` command surface
 * (`projects/failed-activation-costs-nothing.md`, `decisions/0162`). HEX Charges thrown at empty
 * ground emits no steps, and used to cost nothing: no Quick action, no Limited charge, no
 * once-per-turn stamp. Now the throw spends all three inside its own zero-step resolution batch, so a
 * second throw in the same turn is refused and one undo refunds the lot.
 *
 * Paired with the same throw at an occupied cell, which costs exactly the same, once. Runs on the
 * shipped core-rulebook sidecar (the real `ms_pattern_b_hex_charges` entry, Limited 3), with the
 * thrower's turn open so the economy is live.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "zero-step";
const HEX = "ms_pattern_b_hex_charges:0";
const POOL = "ms_pattern_b_hex_charges";
const NPC_FIXTURE = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  // The grunt's AGILITY save, then the 1d6 explosive, for the occupied-cell throw.
  world = await ProofWorld.up({ dice: [1, 6], coreRulebookSidecar: true });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-zero-step-packs-"));
  await cp(NPC_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** An Everest carrying HEX Charges at (0,3), one grunt at (0,0), the thrower's turn open. */
async function field(): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_pattern_b_hex_charges"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,3"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Grunt", "--combatant-id", "e1"));
  expectOk(await enc("move", "--combatant", "e1", "--to", "0,0"));
  expectOk(await enc("activate-unit", "atk"));
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** Charges spent, on the Limited pool the frozen cap bills (the entry id, shared by its clauses). */
function charges(s: JsonRecord): number {
  return s.combatants.atk.current.affordanceState?.[POOL]?.uses ?? 0;
}

test("HEX Charges at empty ground spends the Quick action, the charge and the turn's slot, as one undoable resolution", async () => {
  await field();
  const before = await state();
  expect(before.activation.turn.budget.actions).toBe(2);
  expect(charges(before)).toBe(0);

  const thrown = expectOk(await enc("activate", "atk", HEX, "--site", "4,4", "--json")).json!.state;
  expect(thrown.activation.turn.budget.actions).toBe(1);
  expect(thrown.activation.turn.budget.actionUses).toEqual({ [HEX]: 1 });
  expect(charges(thrown)).toBe(1);

  expectRejected(await enc("activate", "atk", HEX, "--site", "5,5"), "already used this action this turn");
  expect(charges(await state())).toBe(1);

  // The cost rode the resolution's own batch: one undo refunds all of it.
  const undone = expectOk(await enc("undo", "--json")).json!.state;
  expect(undone.activation.turn.budget.actions).toBe(2);
  expect(undone.activation.turn.budget.actionUses ?? {}).toEqual({});
  expect(charges(undone)).toBe(0);
});

test("paired: HEX Charges at an occupied cell costs exactly the same, once", async () => {
  await field();
  const before = await state();
  const hp = before.combatants.e1.current.hp as number;
  // The grunt's Armor 1 comes off the 6 explosive (BC-019, Core p.67).
  expect(before.combatants.e1.base.armor).toBe(1);

  const after = expectOk(await enc("activate", "atk", HEX, "--site", "0,0", "--json")).json!.state;
  expect(after.combatants.e1.current.hp).toBe(hp - 5);
  expect(after.activation.turn.budget.actions).toBe(1);
  expect(after.activation.turn.budget.actionUses).toEqual({ [HEX]: 1 });
  expect(charges(after)).toBe(1);
});
