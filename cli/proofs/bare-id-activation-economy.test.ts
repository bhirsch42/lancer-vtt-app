/**
 * A BARE granted-action id reaches the SAME frozen affordance record a COMPOSITE one does: the same
 * discharge slot, the same scene-charge ledger slot, the same rejection on the second use. Ported
 * from `cli/scripts/bare-id-activation-economy.sh`.
 *
 * `request_activate` accepts two id shapes. The granted class (mech systems, pilot gear, NPC
 * features) freezes its record under the composite `<itemId>:<index>` key; one parser at the door,
 * `resolveAffordance` (`packages/rules/src/encounter/economy/carriedActions.ts`, `decisions/0176`
 * ruling 3), resolves either wire id to that one record. Each test is an A/B pair running the same
 * feature on two identical carriers, one firing bare and one composite; identical behaviour on both
 * arms is the proof. No assertion names an engine symbol: every check is on room state and
 * rejection text.
 *
 *   1. Recharge  — `npcf_pause_engine_bastion` (NPC System, Recharge 5+), key `npcf_pause_engine_bastion:0`.
 *   2. Frequency — `pg_patch` (pilot gear, Limited 1), key `pg_patch:0`.
 *
 * The dice are pinned to 1s and that is load-bearing: a start-of-turn recharge roll at or over 5
 * would clear the discharge between rounds and the second-use arm would read "not discharged".
 *
 * The turns are load-bearing too: the `spend_action_use` fold only lands inside an `acting` turn,
 * so every fire opens its actor's own turn first and asserts it opened; a fire out of turn would be
 * rejected for the wrong reason. Both sides are seeded before the first fire, since an all-NPC
 * encounter has no two-sided order and `activate-unit` would not open a turn.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt, type LvttResult } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "bare-id-econ";
/** PC, NPC, PC, NPC: the order the round walk steps through, so side alternation always works out. */
const ORDER = ["doc", "bare", "dup", "comp"] as const;

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: Array(40).fill(1), coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]): Promise<LvttResult> {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

async function actingNow(): Promise<string | undefined> {
  return (await state()).activation?.turn?.actor ?? undefined;
}

/** Two Bastions (NPC) and two on-foot pilots carrying Patch (PC), placed apart. */
async function setup(): Promise<void> {
  expectOk(await enc("add", "--npc", "npcc_bastion", "--name", "BareBast", "--combatant-id", "bare", "--feature", "Engine"));
  expectOk(await enc("add", "--npc", "npcc_bastion", "--name", "CompBast", "--combatant-id", "comp", "--feature", "Engine"));
  for (const [callsign, id] of [["Alpha", "doc"], ["Bravo", "dup"]] as const) {
    const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `${callsign} X`, "--json")).json!.pilotId;
    expectOk(await gm("roster", "add-gear", "--pilot", String(pilotId), "--gear", "pg_patch"));
    expectOk(await enc("add", "--pilot", String(pilotId), "--on-foot", "--name", callsign, "--combatant-id", id));
  }
  expectOk(await enc("place", "--combatant", "bare", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "comp", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "doc", "--to", "8,8"));
  expectOk(await enc("place", "--combatant", "dup", "--to", "10,8"));
}

// The round walk below is best-effort by design, as in the script (`|| true`): a unit that cannot
// activate is simply skipped. The one hard check is that the target's turn really opened.

async function endCurrentTurn(): Promise<void> {
  const cur = await actingNow();
  if (cur) await enc("end-turn", cur);
}

/** Burn whatever is left of the current round and start a fresh one. */
async function finishRound(): Promise<void> {
  await endCurrentTurn();
  for (const cand of ORDER) {
    if ((await enc("activate-unit", cand)).exitCode === 0) await enc("end-turn", cand);
  }
  await enc("end-round");
}

/** Open `who`'s own turn in a FRESH round: finish the current one, then walk ORDER up to `who`. */
async function openTurn(who: string): Promise<void> {
  await finishRound();
  for (const cand of ORDER) {
    if (cand === who) break;
    if ((await enc("activate-unit", cand)).exitCode === 0) await enc("end-turn", cand);
  }
  await endCurrentTurn();
  await enc("activate-unit", who);
  expect(await actingNow(), `could not open ${who}'s turn; a fire out of turn would reject for the wrong reason`).toBe(who);
}

/** Fire `action` from `who` inside its own freshly opened turn. */
async function fire(who: string, action: string): Promise<LvttResult> {
  await openTurn(who);
  return enc("activate", who, action);
}

test("recharge: a bare and a composite id discharge the same composite slot and hit the same Recharge wall", async () => {
  await setup();

  // The premise: the frozen record really IS keyed by the COMPOSITE id. The table holds a record
  // for every granted affordance the Bastion carries, so this checks for THIS one among them.
  const spawn = await state();
  expect(spawn.combatants.bare.base.affordances).toContainEqual({
    key: "npcf_pause_engine_bastion:0",
    source: { kind: "granted", itemId: "npcf_pause_engine_bastion", index: 0 },
    name: "“Pause” Engine",
    recharge: 5,
  });
  expect(spawn.combatants.bare.current.affordanceState ?? undefined).toBeUndefined();
  expect(spawn.combatants.comp.current.affordanceState ?? undefined).toBeUndefined();

  // FIRST USE: bare fires `npcf_pause_engine_bastion`, composite fires `npcf_pause_engine_bastion:0`.
  expectOk(await fire("bare", "npcf_pause_engine_bastion"));
  expectOk(await fire("comp", "npcf_pause_engine_bastion:0"));
  const discharged = { "npcf_pause_engine_bastion:0": { discharged: true } };
  const first = await state();
  expect(first.combatants.bare.current.affordanceState).toEqual(discharged);
  expect(first.combatants.comp.current.affordanceState).toEqual(discharged);

  // SECOND USE (a later round): both arms are still discharged, since no recharge roll of 1 clears 5+.
  expectRejected(await fire("bare", "npcf_pause_engine_bastion"), "discharged (Recharge 5+)");
  expectRejected(await fire("comp", "npcf_pause_engine_bastion:0"), "discharged (Recharge 5+)");
  const second = await state();
  expect(second.combatants.bare.current.affordanceState).toEqual(discharged);
  expect(second.combatants.comp.current.affordanceState).toEqual(discharged);
});

test("frequency: a bare and a composite id write the same Limited 1 ledger slot and hit the same cap", async () => {
  await setup();

  expect((await state()).combatants.doc.base.affordances).toContainEqual({
    key: "pg_patch:0",
    source: { kind: "granted", itemId: "pg_patch", index: 0 },
    name: "Patch",
    limited: { max: 1 },
  });

  const wound = async (id: string) => expectOk(await enc("set-hp", "--combatant", id, "--hp", "1"));

  // FIRST USE: doc fires `pg_patch` bare, dup fires `pg_patch:0` composite.
  await wound("doc");
  await wound("dup");
  expectOk(await fire("doc", "pg_patch"));
  expectOk(await fire("dup", "pg_patch:0"));
  const first = await state();
  expect(first.combatants.doc.current.affordanceState?.["pg_patch:0"]?.uses).toBe(1);
  expect(first.combatants.dup.current.affordanceState?.["pg_patch:0"]?.uses).toBe(1);
  // ...and NOT a second, bare-keyed slot beside it.
  expect(first.combatants.doc.current.affordanceState?.pg_patch ?? undefined).toBeUndefined();

  // SECOND USE (a later round): the one scene charge is spent on both arms.
  await wound("doc");
  await wound("dup");
  expectRejected(await fire("doc", "pg_patch"), "already spent this action for the encounter");
  expectRejected(await fire("dup", "pg_patch:0"), "already spent this action for the encounter");
  const second = await state();
  // The gate stood: neither arm healed, and the ledger did not move.
  expect(second.combatants.doc.current.hp).toBe(1);
  expect(second.combatants.dup.current.hp).toBe(1);
  expect(second.combatants.doc.current.affordanceState?.["pg_patch:0"]?.uses).toBe(1);
  expect(second.combatants.dup.current.affordanceState?.["pg_patch:0"]?.uses).toBe(1);
});
