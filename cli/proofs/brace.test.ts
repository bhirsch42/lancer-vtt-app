/**
 * BRACE over the `lvtt` command surface (reactive-defenses Phase 1, Lancer Core p.73). Ported from
 * `cli/scripts/brace.sh`.
 *
 * A defender hit by an attack whose damage has been rolled may Brace: it counts as having
 * Resistance to that attack (halve after Armor, round up), gains the `Braced` status, and spends
 * its 1/round reaction as a `spend_reaction` sibling in the attacker's batch. Undoing the attack
 * reverses the whole batch in one step. Declining takes the full hit, no status, no spend.
 *
 * The GM pre-records the brace answer with `--choice`, so this proves the resolver + reducer +
 * spend/refund path; cross-actor prompt routing is proven in the backend integration tests.
 *
 * Dice: each attack draws a to-hit d20 (15, a non-crit hit) then one damage d6 (6).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "brace";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 6, 15, 6] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The defender's HP, whether it is Braced, and its reaction-ledger entry. */
async function defender(): Promise<{ hp: number; braced: boolean; reaction: unknown }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const def = state.combatants.def;
  return {
    hp: def.current.hp,
    braced: (def.statuses ?? []).some((s: { name: string }) => s.name === "Braced"),
    reaction: state.activation.reactionSlot?.def,
  };
}

test("brace: halves the rolled hit, applies Braced, spends the reaction; undo refunds all; decline takes the full hit", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // Both combatants are mechs (NPCs cannot Brace), placed adjacent.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "1,0"));
  const before = await defender();
  expect(before.braced).toBe(false);
  expect(before.reaction).not.toBe(0);

  // The attacker's turn is `acting`, so the reaction registry is live.
  expectOk(await enc("activate-unit", "atk"));

  // Brace: d6=6 halved to 3, Braced lands, the reaction is spent.
  expectOk(await enc("attack", "atk", "def", "--choice", "brace:def=brace"));
  const braced = await defender();
  expect(braced.hp).toBe(before.hp - 3);
  expect(braced.braced).toBe(true);
  expect(braced.reaction).toBe(0);

  // Undo reverses the whole batch: HP, status, and the reaction refund.
  expectOk(await enc("undo"));
  const undone = await defender();
  expect(undone.hp).toBe(before.hp);
  expect(undone.braced).toBe(false);
  expect(undone.reaction).not.toBe(0);
  expect(undone.reaction).toEqual(before.reaction);

  // Decline: the full 6 lands, no status, no spend.
  expectOk(await enc("attack", "atk", "def", "--choice", "brace:def=decline"));
  const declined = await defender();
  expect(declined.hp).toBe(before.hp - 6);
  expect(declined.braced).toBe(false);
  expect(declined.reaction).not.toBe(0);
  expect(declined.reaction).toEqual(before.reaction);
});
