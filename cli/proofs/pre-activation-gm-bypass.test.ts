/**
 * The GM's off-activation bypass is DELIBERATE (`projects/pre-activation-affordances.md` 1.6, D2,
 * D8 row 3). Ported from `cli/scripts/pre-activation-gm-bypass.sh`.
 *
 * With nobody activated, the room decides an intent whose source unit is not the active actor
 * three ways (`backend/src/encounterActivationFold.ts`). One arm waves through a GM-attributed
 * caller acting through a unit it does not itself control. The carve-out is keyed on CONTROL, not
 * role (`controlsCombatant` is strict identity), so the pair below is the proof:
 *
 *  - The GM fires through a unit owned by nobody: WAVED THROUGH. It resolves, nothing activates,
 *    no turn ordinal is burned. The turn stays idle, so `gatherReaction` is inert and no Brace is
 *    offered: no `--choice` is passed, and the HP drop is the assertion that no prompt was raised.
 *  - The same GM fires the same verb through the same unit, now assigned to the GM's own slot:
 *    the room folds a REAL `activate_unit` first (Brace is now offered, hence the pre-decline).
 *  - A second Skirmish inside that folded activation is REJECTED by the once-per-turn cap
 *    (decisions/0052): the folded activation is a real, costed turn.
 *
 * The player half (auto-activate a ready unit, reject one that isn't) is proven at the room in
 * `backend/src/preActivationFold.integration.test.ts`.
 *
 * Dice: two real attacks, each a to-hit d20 (15 beats Everest's evasion 8, not a crit) then the
 * Assault Rifle's 1d6 (3). The rejected third attack is a wall before any dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "preact";
/** 1d6 kinetic, spliced as atk's sole weapon so it auto-selects. */
const RIFLE = "mw_assault_rifle";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 3, 15, 3] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function snapshot() {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return {
    phase: state.activation.turn.phase as string,
    actor: state.activation.turn.actor as string | undefined,
    ordinal: state.activation.turnOrdinal as number,
    activated: state.activation.activated as unknown[],
    defHp: state.combatants.def.current.hp as number,
  };
}

test("pre-activation GM bypass: waved through on an uncontrolled unit, folds a real activation on the GM's own unit", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy atk and def adjacent; arm atk with a single Assault Rifle.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "def", "--to", "1,0"));

  // 2. The pre-state: nobody has activated and the turn is idle.
  const s0 = await snapshot();
  expect(s0.phase).toBe("idle");
  expect(s0.activated).toEqual([]);

  // 3. THE CARVE-OUT: atk is owned by nobody, so the GM does not control it; the attack is waved
  //    through with no activation folded in front, and no Brace prompt is raised.
  expectOk(await enc("attack", "atk", "def", "--json"));
  const s1 = await snapshot();
  expect(s1.defHp).toBe(7);
  expect(s1.phase).toBe("idle");
  expect(s1.activated).toEqual([]);
  expect(s1.ordinal).toBe(s0.ordinal);

  // 4. PAIRED OPPOSITE: hand atk to the GM's own slot; the same verb now folds a real activation.
  expectOk(await enc("set-controller", "atk", "--slot", "gm", "--side", "pc"));
  expectOk(await enc("attack", "atk", "def", "--choice", "brace:def=decline", "--json"));
  const s2 = await snapshot();
  expect(s2.phase).toBe("acting");
  expect(s2.actor).toBe("atk");
  expect(s2.ordinal).not.toBe(s1.ordinal);
  expect(s2.defHp).toBe(4);

  // 5. The folded activation is a real turn: a second Skirmish is rejected by the once-per-turn cap.
  expectRejected(await enc("attack", "atk", "def", "--choice", "brace:def=decline", "--json"), "already used this action this turn (once per turn)");
  const s3 = await snapshot();
  expect(s3.defHp).toBe(s2.defHp);
  expect(s3.phase).toBe("acting");
  expect(s3.actor).toBe("atk");
  expect(s3.ordinal).toBe(s2.ordinal);
});
