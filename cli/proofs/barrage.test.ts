/**
 * Sequential, roll-as-you-assign BARRAGE over the `lvtt` command surface
 * (`barrage-sequential-resolution`, `decisions/0049`; the Auxiliary rider, `barrage-aux-rider`,
 * Core p.71; the needs-decision report guard, `cli-attack-prompt-reporting`). Ported from
 * `cli/scripts/barrage.sh`.
 *
 * A Barrage is a sequence of independently committed shots under ONE charged Full action, held
 * together by the mid-attack lock (`activation.turn.attack`):
 *   - the opener resolves, charges the Full action and opens the lock;
 *   - mid-attack, the actor's own MOVE is exempt (quick-ordnance-move) but an ACTION (Overcharge)
 *     is blocked;
 *   - the continuation resolves without a second charge and closes the lock;
 *   - undo walks the Barrage back shot by shot (lock reopens, then the Full action refunds);
 *   - `end-attack` abandons after one weapon; a Superheavy fires alone (the opener auto-closes);
 *   - on a real frozen loadout, an unfired Auxiliary on an already-fired mount rides along as a
 *     THIRD shot, an already-fired weapon is rejected, and the rider undoes like any shot;
 *   - a HIT on a Brace-eligible mech with no pre-answered `--choice` halts (exit 4, needsDecision)
 *     having applied nothing; the same shot pre-answered resolves.
 *
 * Steps 3 and 5 pin the verb's narrated lines (`resolution-narration` 2.4/2.5, `decisions/0177`):
 * the render is the claim there, so those two shots run without `--json` and assert on stdout.
 *
 * Weapons are addressed by INSTANCE KEY (`weapon-instance-identity`). A weapon spliced with
 * `edit-base --weapon` keys on `manual:<base.weapons.length at splice time>`, so the Vulture is
 * `manual:0`, the Assault Rifle `manual:1`, the Superheavy (spliced in step 8) `manual:2`. A
 * loadout weapon keys on `<mount>:<slot>`.
 *
 * Dice: every shot draws its d20 then its damage dice, and every d20 is a 15, so every shot hits
 * without critting. The Vulture DMR is 1d6+1, the Assault Rifle 1d6, the Pistol 1d3 and the
 * Superheavy (Cyclone Pulse Rifle) 3d6+3. The Superheavy rolls [2, 2, 2] for 9 damage, under
 * Def One's 11 HP, so no structure check draws from the stream. A shot that halts on the Brace
 * decision (step 15) still draws its pair. The script this was ported from fed the Superheavy and
 * the Pistols faces their dice cannot roll (15 on a d6, 5 on a d3); the guard in
 * `scriptedDiceSource` now rejects those. The whole script shares one dice stream, so it stays
 * one test in one world.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "barrage";
const ENC2 = "barrage-aux";
const ENC3 = "barrage-prompt";

const VULTURE = "mw_vulture_dmr"; // Main, Range 15, Overkill, Accurate, heat-self 1
const RIFLE = "mw_assault_rifle"; // Main, Range 10, Reliable 2
const SUPERHEAVY = "mw_cyclone_pulse_rifle";
const VULTURE_KEY = "manual:0";
const RIFLE_KEY = "manual:1";
const SUPERHEAVY_KEY = "manual:2";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [
      15, 5, // 3. Vulture -> d1: 6 damage
      15, 4, // 5. Rifle -> d2: 4 damage
      15, 5, // 7. Vulture -> d1 (abandoned, then undone)
      15, 2, 2, 2, // 8. Superheavy -> d1: 9 damage
      15, 5, // 11. Rifle -> t1
      15, 3, // 11. Pistol -> t2
      15, 3, // 13. Pistol (the Aux rider) -> t3
      15, 5, // 15. Vulture -> def3, halted on the Brace decision
      15, 5, // 16. the same shot, pre-answered
    ],
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function room(id: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", id);
}

async function stateOf(id: string): Promise<JsonRecord> {
  return expectOk(await room(id)("show", "--json")).json!.state;
}

test("barrage: sequential shots under one Full action, the mid-attack lock, shot-by-shot undo, abandon, Superheavy, the Aux rider, and the pending-Brace report", async () => {
  const enc = room(ENC);

  // Roster pilot + Everest mech, the spawn source.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. An attacker + two defenders; atk armed with two spliced weapons.
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Def One", "--combatant-id", "d1"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Def Two", "--combatant-id", "d2"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", VULTURE));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "d1", "--to", "5,0"));
  expectOk(await enc("place", "--combatant", "d2", "--to", "6,0"));
  const armed = await stateOf(ENC);
  expect(armed.combatants.atk.base.weapons.map((w: JsonRecord) => w.instanceId)).toEqual([VULTURE_KEY, RIFLE_KEY]);

  // 2. Start atk's turn so the budget and the lock are live.
  expectOk(await enc("activate-unit", "atk"));
  const fresh = await stateOf(ENC);
  const hp0 = fresh.combatants.d1.current.hp;
  expect(fresh.combatants.d2.current.hp).toBe(hp0);
  expect(fresh.activation.turn.budget.actions).toBe(2);
  expect(fresh.activation.turn.attack).toBeUndefined();

  // 3. SHOT 1 (opener): Vulture -> d1. Narrated (heat_delta has a HEAT renderer since 2.5); charges
  //    the Full action; opens the lock on both committed mounts.
  const shot1 = expectOk(
    await enc("barrage", "atk", "--weapon", VULTURE_KEY, "--mounts", `${VULTURE_KEY},${RIFLE_KEY}`, "--target", "d1", "--choice", "brace:d1=decline"),
  ).stdout;
  expect(shot1).toContain("Attacker fires the Vulture DMR at Def One — HIT, 6 damage.");
  expect(shot1).toContain("  BARRAGE   one shot of the Barrage");
  expect(shot1).toContain("  HEAT      Attacker heat +1");
  expect(shot1).toContain("  CHAIN     mid-attack (1 fired on manual:0, manual:1; end-attack to abandon)");
  // The pre-2.4 ledger headline must be gone, not printed beside the narrated card.
  expect(shot1).not.toContain("barrage atk → Def One: HIT — 6 damage");
  const afterShot1 = await stateOf(ENC);
  expect(afterShot1.combatants.d1.current.hp).toBe(hp0 - 6);
  expect(afterShot1.combatants.atk.current.heat).toBe(1);
  expect(afterShot1.activation.turn.budget.actions).toBe(0);
  expect(afterShot1.activation.turn.attack).toMatchObject({ action: "barrage", weapons: [VULTURE_KEY], mounts: [VULTURE_KEY, RIFLE_KEY] });

  // 4. Mid-attack: the actor's own MOVE is exempt (quick-ordnance-move)...
  const moved = expectOk(await enc("move", "--combatant", "atk", "--to", "1,0", "--json")).json!.state;
  expect(moved.combatants.atk.pos).toMatchObject({ x: 1, y: 0 });
  expect(moved.activation.turn.attack).toMatchObject({ weapons: [VULTURE_KEY] });
  // ...undo the demonstration move so step 6's undo count stays scoped to the shots...
  expectOk(await enc("undo"));
  const unmoved = await stateOf(ENC);
  expect(unmoved.combatants.atk.pos).toMatchObject({ x: 0, y: 0 });
  expect(unmoved.activation.turn.attack).toMatchObject({ weapons: [VULTURE_KEY] });
  // ...but OVERCHARGE, an action, is blocked until the attack closes (the script tolerated it with
  // `|| true`; the port pins the rejection and that nothing moved).
  expectRejected(await enc("overcharge", "atk"), "must finish or end the attack before taking another action");
  const blocked = await stateOf(ENC);
  expect(blocked.combatants.atk.current.heat).toBe(1);
  expect(blocked.activation.turn.attack).toMatchObject({ weapons: [VULTURE_KEY] });

  // 5. SHOT 2 (continuation): Rifle -> d2. No second charge; two weapons fired, so it auto-closes.
  const shot2 = expectOk(await enc("barrage", "atk", "--weapon", RIFLE_KEY, "--target", "d2", "--choice", "brace:d2=decline")).stdout;
  for (const want of [
    "Attacker fires the Assault Rifle at Def Two — HIT, 4 damage.",
    "  BARRAGE   one shot of the Barrage",
    "  RESULT    Def Two takes 4 damage.",
    "  CHAIN     Barrage complete",
  ]) {
    expect(shot2).toContain(want);
  }
  // The old ledger headline must be gone for a narrated shot.
  expect(shot2).not.toMatch(/^barrage atk → /m);
  const afterShot2 = await stateOf(ENC);
  expect(afterShot2.combatants.d2.current.hp).toBe(hp0 - 4);
  expect(afterShot2.activation.turn.budget.actions).toBe(0);
  expect(afterShot2.activation.turn.budget.actionUses).toEqual({ barrage: 1 });
  expect(afterShot2.activation.turn.attack).toBeUndefined();

  // 6. UNDO x2: undo 1 reverses shot 2 (back to mid-attack)...
  expectOk(await enc("undo"));
  const undo1 = await stateOf(ENC);
  expect(undo1.combatants.d2.current.hp).toBe(hp0);
  expect(undo1.combatants.d1.current.hp).toBe(hp0 - 6);
  expect(undo1.activation.turn.attack).toMatchObject({ weapons: [VULTURE_KEY] });
  expect(undo1.activation.turn.budget.actions).toBe(0);
  // ...undo 2 reverses shot 1 and refunds the Full action.
  expectOk(await enc("undo"));
  const undo2 = await stateOf(ENC);
  expect(undo2.combatants.d1.current.hp).toBe(hp0);
  expect(undo2.combatants.atk.current.heat).toBe(0);
  expect(undo2.activation.turn.attack).toBeUndefined();
  expect(undo2.activation.turn.budget.actions).toBe(2);

  // 7. ABANDON AFTER ONE: fire the opener, end-attack, then the actor may move again.
  expectOk(await enc("barrage", "atk", "--weapon", VULTURE_KEY, "--mounts", `${VULTURE_KEY},${RIFLE_KEY}`, "--target", "d1", "--choice", "brace:d1=decline"));
  expect((await stateOf(ENC)).activation.turn.attack).toMatchObject({ weapons: [VULTURE_KEY] });
  expectOk(await enc("end-attack", "atk"));
  const ended = await stateOf(ENC);
  expect(ended.activation.turn.attack).toBeUndefined();
  expect(ended.combatants.d1.current.hp).toBe(hp0 - 6);
  expect(ended.combatants.d2.current.hp).toBe(hp0);
  expect(ended.activation.turn.budget.actions).toBe(0);
  const movedAgain = expectOk(await enc("move", "--combatant", "atk", "--to", "1,0", "--json")).json!.state;
  expect(movedAgain.combatants.atk.pos).toMatchObject({ x: 1, y: 0 });
  // Roll back to a full budget for the Superheavy: move, end-attack, opener.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  const rolledBack = await stateOf(ENC);
  expect(rolledBack.activation.turn.budget.actions).toBe(2);
  expect(rolledBack.activation.turn.attack).toBeUndefined();

  // 8. SUPERHEAVY fires alone: the opener auto-closes (no legal second weapon).
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", SUPERHEAVY));
  const heavy = expectOk(
    await enc("barrage", "atk", "--weapon", SUPERHEAVY_KEY, "--mounts", SUPERHEAVY_KEY, "--target", "d1", "--choice", "brace:d1=decline", "--json"),
  ).json!;
  console.error("HEAVY", JSON.stringify(heavy.resolution ?? heavy).slice(0, 4000));
  expect(heavy.targets).toEqual([expect.objectContaining({ target: "d1", outcome: "hit" })]);
  expect(heavy.midAttack).toBe(false);
  expect(heavy.state.activation.turn.attack).toBeUndefined();
  expect(heavy.state.activation.turn.budget.actions).toBe(0);
  expect(heavy.state.activation.turn.budget.actionUses).toEqual({ barrage: 1 });

  // 9. barrage-aux-rider: atk2 is a Raleigh (Aux/Aux + Flex) with a REAL frozen loadout.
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

  // 10. atk2 + three targets in a fresh room.
  const enc2 = room(ENC2);
  expectOk(await enc2("add", "--pilot", rpilot, "--mech", "0", "--name", "Atk2", "--combatant-id", "atk2"));
  expectOk(await enc2("add", "--pilot", pilot, "--mech", "0", "--name", "Tgt One", "--combatant-id", "t1"));
  expectOk(await enc2("add", "--pilot", pilot, "--mech", "0", "--name", "Tgt Two", "--combatant-id", "t2"));
  expectOk(await enc2("add", "--pilot", pilot, "--mech", "0", "--name", "Tgt Three", "--combatant-id", "t3"));
  expectOk(await enc2("place", "--combatant", "atk2", "--to", "0,1"));
  expectOk(await enc2("place", "--combatant", "t1", "--to", "3,1"));
  expectOk(await enc2("place", "--combatant", "t2", "--to", "4,1"));
  expectOk(await enc2("place", "--combatant", "t3", "--to", "5,1"));
  expectOk(await enc2("activate-unit", "atk2"));
  const t0 = (await stateOf(ENC2)).combatants.t3.current.hp;

  // 11. Opener (mount 1's only weapon), then mount 0's primary: two distinct mounts on the lock.
  expectOk(await enc2("barrage", "atk2", "--weapon", "1:0", "--mounts", "1:0,0:0", "--target", "t1", "--choice", "brace:t1=decline"));
  expectOk(await enc2("barrage", "atk2", "--weapon", "0:0", "--target", "t2", "--choice", "brace:t2=decline"));
  const twoFired = await stateOf(ENC2);
  expect(twoFired.activation.turn.attack.weapons).toEqual(["1:0", "0:0"]);
  const t2Hp = twoFired.combatants.t2.current.hp;

  // 12. GATE: the already-fired Pistol [0:0] is rejected, and nothing changes.
  expectRejected(await enc2("barrage", "atk2", "--weapon", "0:0", "--target", "t2", "--choice", "brace:t2=decline"), "already fired this Barrage");
  const gated = await stateOf(ENC2);
  expect(gated.activation.turn.attack.weapons).toEqual(["1:0", "0:0"]);
  expect(gated.combatants.t2.current.hp).toBe(t2Hp);

  // 13. THE RIDER: the second Pistol [0:1] on mount 0 fires as a THIRD shot; the lock auto-closes.
  expectOk(await enc2("barrage", "atk2", "--weapon", "0:1", "--target", "t3", "--choice", "brace:t3=decline"));
  const rider = await stateOf(ENC2);
  expect(rider.activation.turn.attack).toBeUndefined();
  expect(rider.combatants.t3.current.hp).toBeLessThan(t0);

  // 14. UNDO x3 walks the rider back shot by shot; the lock is fully cleared and the Full refunded.
  expectOk(await enc2("undo"));
  const riderUndone = await stateOf(ENC2);
  expect(riderUndone.combatants.t3.current.hp).toBe(t0);
  expect(riderUndone.activation.turn.attack.weapons).toEqual(["1:0", "0:0"]);
  expectOk(await enc2("undo"));
  expect((await stateOf(ENC2)).activation.turn.attack.weapons).toEqual(["1:0"]);
  expectOk(await enc2("undo"));
  const allUndone = await stateOf(ENC2);
  expect(allUndone.activation.turn.attack).toBeUndefined();
  expect(allUndone.activation.turn.budget.actions).toBe(2);
  for (const t of ["t1", "t2", "t3"]) expect(allUndone.combatants[t].current.hp).toBe(t0);

  // 15. A real HIT on a Brace-eligible mech with no pre-answered --choice halts on the pending
  //     decision (exit 4, ok:false + needsDecision), not a false ok:true no-op; nothing is applied.
  const enc3 = room(ENC3);
  expectOk(await enc3("add", "--pilot", pilot, "--mech", "0", "--name", "Atk3", "--combatant-id", "atk3"));
  expectOk(await enc3("add", "--pilot", pilot, "--mech", "0", "--name", "Def3", "--combatant-id", "def3"));
  expectOk(await enc3("edit-base", "--combatant", "atk3", "--weapon", VULTURE));
  expectOk(await enc3("place", "--combatant", "atk3", "--to", "0,0"));
  expectOk(await enc3("place", "--combatant", "def3", "--to", "5,0"));
  expectOk(await enc3("activate-unit", "atk3"));
  const def3Hp0 = (await stateOf(ENC3)).combatants.def3.current.hp;
  const pending = expectNeedsDecision(await enc3("barrage", "atk3", "--weapon", "manual:0", "--mounts", "manual:0", "--target", "def3", "--json"));
  const pendingRecord = pending.json ?? pending.error;
  expect(pendingRecord?.ok).toBe(false);
  expect(pendingRecord?.needsDecision).toMatchObject({ who: "def3", promptId: "brace:def3" });
  const halted = await stateOf(ENC3);
  expect(halted.combatants.def3.current.hp).toBe(def3Hp0);
  expect(halted.activation.turn.attack).toBeUndefined();
  expect(halted.activation.turn.budget.actions).toBe(2);

  // 16. The same shot with the pre-answered decline resolves and deals damage.
  expectOk(await enc3("barrage", "atk3", "--weapon", "manual:0", "--mounts", "manual:0", "--target", "def3", "--choice", "brace:def3=decline"));
  expect((await stateOf(ENC3)).combatants.def3.current.hp).toBeLessThan(def3Hp0);
});
