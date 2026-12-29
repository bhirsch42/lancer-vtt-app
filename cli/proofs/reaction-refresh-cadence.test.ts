/**
 * The RAW reaction cadence (Core pp. 61, 73; `decisions/0056`): at most one reaction per turn,
 * anyone's turn, reopened at the start of every turn, not at the round boundary.
 * Ported from `cli/scripts/reaction-refresh-cadence.sh`.
 *
 * Two independent ledgers enforce it:
 *  - a global per-combatant reaction SLOT (`activation.reactionSlot`), consumed by any reaction
 *    and reopened by every `activate`, anyone's;
 *  - a per-named-reaction CAP (`activation.reactionUses[id][name]`): a used Overwatch or Brace
 *    refreshes only when X's own next turn starts, however often the slot reopens.
 *
 * All three combatants are mechs on the pc side, so the GM's free choice of who activates next
 * stands in for "hostile A" and "hostile B". Every call is the GM (host key), as in the script.
 *
 * Dice: in each test two attacks resolve (X's Overwatch on A, B's attack that X Braces), each a
 * to-hit d20=15 (a non-crit hit) then one damage d6=4. Everything else is rejected before any dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "reaction-cadence";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 15, 4] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The slice of room state this proof reads: X's two ledgers, X's Braced status, and HP. */
async function snapshot() {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const x = state.combatants.x;
  return {
    // A missing key reads as open (`REACTION_SLOT_ALLOWANCE`); every turn start clears the ledger.
    slot: state.activation.reactionSlot?.x ?? 1,
    overwatch: state.activation.reactionUses?.x?.overwatch,
    brace: state.activation.reactionUses?.x?.brace,
    braced: (x.statuses ?? []).some((s: { name: string }) => s.name === "Braced"),
    hp: { x: x.current.hp, a: state.combatants.a.current.hp, b: state.combatants.b.current.hp },
  };
}

/** X (the reactor under test) between A and B, all adjacent (threat/weapon range 1). Returns the start snapshot. */
async function setup() {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  for (const [id, name] of [["x", "X"], ["a", "A"], ["b", "B"]] as const) {
    expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", id));
  }
  expectOk(await enc("move", "--combatant", "x", "--to", "1,0"));
  expectOk(await enc("move", "--combatant", "a", "--to", "2,0"));
  expectOk(await enc("move", "--combatant", "b", "--to", "0,0"));
  return snapshot();
}

test("reaction cadence: the slot reopens every turn, a named reaction only at X's own turn start", async () => {
  const start = await setup();

  // 1. A's turn: X Overwatches on A -> accepted. A is a mech and would be offered Brace too;
  //    the pre-recorded decline keeps this about X's reaction.
  expectOk(await enc("activate-unit", "a"));
  expectOk(await enc("attack", "x", "a", "--overwatch", "--choice", "brace:a=decline"));
  const s1 = await snapshot();
  expect(s1.slot).toBe(0);
  expect(s1.overwatch).toBe(1);

  // 2. X reacts again inside A's turn -> rejected by the SLOT gate, spending nothing.
  expectRejected(await enc("attack", "x", "a", "--overwatch"), "no reaction available");
  const s2 = await snapshot();
  expect(s2.slot).toBe(0);
  expect(s2.overwatch).toBe(1);
  expect(s2.hp).toEqual(s1.hp);

  // 3. B's turn reopens X's slot, but Overwatch waits for X's own turn -> rejected by the NAMED CAP.
  expectOk(await enc("end-turn", "a"));
  expectOk(await enc("activate-unit", "b"));
  expectRejected(await enc("attack", "x", "a", "--overwatch"), "already used overwatch (it refreshes when its own next turn starts)");
  const s3 = await snapshot();
  expect(s3.slot).toBe(1);
  expect(s3.overwatch).toBe(1);
  expect(s3.hp).toEqual(s2.hp);

  // 4. B attacks X; X Braces (a different named reaction) off the reopened slot -> accepted.
  expectOk(await enc("attack", "b", "x", "--choice", "brace:x=brace"));
  const s4 = await snapshot();
  expect(s4.braced).toBe(true);
  expect(s4.slot).toBe(0);
  expect(s4.brace).toBe(1);
  expect(s4.overwatch).toBe(1);
  // Resistance halves the d6=4 hit to 2 (the script checked only that HP dropped).
  expect(s4.hp.x).toBeLessThan(start.hp.x);
  expect(s4.hp.x).toBe(start.hp.x - 2);

  // 5. X reacts again right after Bracing -> rejected by the slot gate again, spending nothing.
  expectRejected(await enc("attack", "x", "b", "--overwatch"), "no reaction available");
  expect((await snapshot()).hp).toEqual(s4.hp);

  // 6. X's own turn starts: the slot and both named reactions refresh (Core p.73).
  expectOk(await enc("end-turn", "b"));
  expectOk(await enc("activate-unit", "x"));
  const s6 = await snapshot();
  expect(s6.slot).toBe(1);
  expect(s6.overwatch).toBeUndefined();
  expect(s6.brace).toBeUndefined();
});

// session-stable 1.5 (rehearsal 2026-10-10 finding 2): X never takes its own turn in between.
test("reaction cadence: a reaction on A's turn leaves X free to react on B's turn, but only once within it", async () => {
  const start = await setup();

  // A's turn: X Overwatches -> accepted.
  expectOk(await enc("activate-unit", "a"));
  expectOk(await enc("attack", "x", "a", "--overwatch", "--choice", "brace:a=decline"));
  expect((await snapshot()).slot).toBe(0);
  expectOk(await enc("end-turn", "a"));

  // B's turn: a new turn reopens X's slot. X Braces B's attack -> accepted.
  expectOk(await enc("activate-unit", "b"));
  expect((await snapshot()).slot).toBe(1);
  expectOk(await enc("attack", "b", "x", "--choice", "brace:x=brace"));
  const s1 = await snapshot();
  expect(s1.braced).toBe(true);
  expect(s1.slot).toBe(0);
  expect(s1.brace).toBe(1);
  expect(s1.overwatch).toBe(1);
  expect(s1.hp.x).toBe(start.hp.x - 2);

  // A second reaction inside B's turn -> rejected by the slot gate, spending nothing.
  expectRejected(await enc("attack", "x", "b", "--overwatch"), "no reaction available");
  expect((await snapshot()).hp).toEqual(s1.hp);
});
