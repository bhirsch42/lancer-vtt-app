/**
 * The SKIRMISH AUX RIDER over the `lvtt` command surface (`barrage-aux-rider` Phase 2, Core p.70:
 * "you may also attack with a different Auxiliary weapon on the same mount. That weapon doesn't
 * deal bonus damage."). Ported from `cli/scripts/skirmish-aux-rider.sh`.
 *
 * A Skirmish shares the mid-attack lock a Barrage uses (`decisions/0049`), but only opens it when
 * the skirmished weapon's mount carries an eligible, not-yet-fired Auxiliary:
 *   - Scenario A: the Aux/Aux primary (0:0) charges one Quick action and opens the lock; the
 *     standard move stays legal mid-lock (quick-ordnance-move) while Boost is walled off; the
 *     rider (0:1) fires charge-free, narrates an `AUX RIDER  no bonus damage` row (and no
 *     BARRAGE row), and auto-closes the lock; undo x3 walks it all back.
 *   - Scenario B: `end-attack` declines the rider and closes the lock, freeing the move.
 *   - Scenario C: the Flex mount's lone Assault Rifle (1:0) has no eligible rider, so the lock
 *     never opens.
 *
 * The attacker is a Raleigh with a real frozen loadout (`decisions/0078`): mount 0 (Aux/Aux)
 * holds two Pistols, mount 1 (Flex) an Assault Rifle. Step 4's render is the claim, so the rider
 * shot runs without `--json` and asserts on stdout.
 *
 * Dice: each shot draws d20 (15 hits Evasion 8) then its damage die. The first three shots are
 * Pistols (1d3: 3, 2, 3), the fourth the Assault Rifle (1d6: 1). The targets decline Brace via
 * `--choice`. Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "skirmish-aux";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 3, 15, 2, 15, 3, 15, 1] });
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

test("skirmish aux rider: conditional lock, mid-lock move vs Boost, charge-free capped rider, undo, decline, zero-overhead no-rider Skirmish", async () => {
  // A target pilot + Everest mech (evasion 8).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // The attacker: a Raleigh with a real loadout (Pistol 0:0 + Pistol 0:1, Assault Rifle 1:0).
  const rpilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Vex", "--name", "Rae Vex", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", rpilot, "--level", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", rpilot, "--license", "raleigh", "--rank", "2"));
  const rmech = expectOk(await gm("roster", "create-mech", "--pilot", rpilot, "--name", "Foxfire", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", rpilot, "--mech", rmech.mechId, "--frame", "mf_raleigh"));
  const equip = (mount: string, slot: string, weapon: string) =>
    gm("roster", "equip", "--pilot", rpilot, "--mech", rmech.mechId, "--loadout", rmech.loadoutId, "--mount", mount, "--slot", slot, "--weapon", weapon);
  expectOk(await equip("1", "0", "mw_assault_rifle"));
  expectOk(await equip("0", "0", "mw_pistol"));
  expectOk(await equip("0", "1", "mw_pistol"));

  // 1. Deploy atk + three targets, start atk's turn.
  expectOk(await enc("add", "--pilot", rpilot, "--mech", "0", "--name", "Atk", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Tgt One", "--combatant-id", "d1"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Tgt Two", "--combatant-id", "d2"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Tgt Three", "--combatant-id", "d3"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "d1", "--to", "3,0"));
  expectOk(await enc("place", "--combatant", "d2", "--to", "4,0"));
  expectOk(await enc("place", "--combatant", "d3", "--to", "5,0"));
  expectOk(await enc("activate-unit", "atk"));

  // ── SCENARIO A ──
  // 2. Skirmish the Aux/Aux primary: the lock opens, tagged skirmish, holding just 0:0.
  const before: number = (await state()).activation.turn.budget.actions;
  expectOk(await enc("attack", "atk", "d1", "--weapon", "0:0", "--choice", "brace:d1=decline"));
  const lock = (await state()).activation.turn.attack;
  expect(lock).toMatchObject({ action: "skirmish" });
  expect(lock.weapons).toEqual(["0:0"]);

  // 3. Mid-lock: the standard move is legal, Boost (an action) is not.
  expectOk(await enc("move", "--combatant", "atk", "--to", "1,0"));
  const moved = await state();
  expect(moved.combatants.atk.pos).toEqual({ grid: "square", x: 1, y: 0 });
  expectRejected(await enc("boost", "--combatant", "atk"), "mid-attack");
  const unboosted = await state();
  expect(unboosted.activation.turn.budget.actions).toBe(moved.activation.turn.budget.actions);
  expect(unboosted.activation.turn.attack).toEqual(moved.activation.turn.attack);
  expect(unboosted.combatants.atk.pos).toEqual({ grid: "square", x: 1, y: 0 });

  // 4. The rider (0:1): charge-free, narrated as an AUX RIDER row, no BARRAGE row, lock auto-closes.
  const riderOut = expectOk(await enc("attack", "atk", "d2", "--weapon", "0:1", "--choice", "brace:d2=decline")).stdout;
  expect(riderOut).toMatch(/^  AUX RIDER +no bonus damage$/m);
  expect(riderOut).not.toMatch(/^  BARRAGE/m);
  const afterRider = await state();
  expect(afterRider.activation.turn.budget.actions).toBe(before - 1);
  expect(afterRider.activation.turn.attack ?? null).toBeNull();

  // 5. Undo x3: the rider (lock reopens with just the primary), the mid-lock move, the primary.
  expectOk(await enc("undo"));
  expect((await state()).activation.turn.attack.weapons).toEqual(["0:0"]);
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  const rewound = await state();
  expect(rewound.activation.turn.budget.actions).toBe(before);
  expect(rewound.activation.turn.attack ?? null).toBeNull();

  // ── SCENARIO B ──
  // 6-7. Re-fire the primary, then decline the rider with end-attack; the move is free again.
  expectOk(await enc("attack", "atk", "d1", "--weapon", "0:0", "--choice", "brace:d1=decline"));
  expect((await state()).activation.turn.attack).toMatchObject({ action: "skirmish" });
  expectOk(await enc("end-attack", "atk"));
  expect((await state()).activation.turn.attack ?? null).toBeNull();
  expectOk(await enc("move", "--combatant", "atk", "--to", "1,0"));

  // Roll back to a fresh turn: the move, end-attack, the primary.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));

  // ── SCENARIO C ──
  // 8. The Flex mount's lone Assault Rifle has no eligible rider: the lock never opens.
  expectOk(await enc("attack", "atk", "d3", "--weapon", "1:0", "--choice", "brace:d3=decline"));
  expect((await state()).activation.turn.attack ?? null).toBeNull();
});
