/**
 * SELF-DESTRUCT's full arm → survive → tick → detonate cycle (Core Book pp.71-72) and the
 * end-of-turn detonation timing (shutdown-bootup-selfdestruct Phase 3, decision 7). Ported from
 * `cli/scripts/self-destruct-cycle.sh`.
 *
 * Arming pre-turn (economy inert) sets the countdown and undo refunds it. Armed for real at 1
 * during M's turn, M survives that turn's end. On M's next activation the countdown ticks 1 → 0 at
 * turn START, but the blast is checked at turn END: M is destroyed there, T (inside BURST 2) takes a
 * halved blast, and N (outside BURST 2) is unharmed. N is the NPC alternation partner (RAW strict
 * alternation, decisions/0034), so round 2 opens on the PC side.
 *
 * Dice: only the blast draws. N is outside the burst (no roll); T rolls d20=20 (passes vs DC 10),
 * then 4d6 = 3,3,3,2 = 11, halved rounded up = 6 (T: 10 → 4).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "self-destruct-cycle";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [20, 3, 3, 3, 2], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<any> {
  return expectOk(await enc("show", "--json")).json!.state;
}

function destroyedIds(s: any): string[] {
  return Object.entries(s.combatants)
    .filter(([, c]: [string, any]) => (c.statuses ?? []).some((st: { name: string }) => st.name === "Destroyed"))
    .map(([id]) => id);
}

test("self-destruct: undo refunds the arm; countdown ticks at turn start and detonates at that turn's end", async () => {
  // The melting-down mech M: a level-0 Everest.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reactor", "--name", "Reactor Pilot", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Melter", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // M at (0,0); N (hostile NPC, outside BURST 2) at (5,0); T (object bystander, inside BURST 2) at (2,0).
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Melter", "--combatant-id", "M"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Watcher", "--combatant-id", "N"));
  expectOk(await enc("add", "--object", "Drone", "--size", "1", "--combatant-id", "T"));
  expectOk(await enc("place", "--combatant", "M", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "N", "--to", "5,0"));
  expectOk(await enc("place", "--combatant", "T", "--to", "2,0"));

  // 2. Arm pre-turn (economy inert) to 2, then undo refunds it to 0.
  expectOk(await enc("self-destruct", "M", "--at", "2"));
  expect((await state()).combatants.M.current.resources.meltdown_countdown).toBe(2);
  expectOk(await enc("undo"));
  expect((await state()).combatants.M.current.resources.meltdown_countdown).toBe(0);

  // 3. Arm for real during M's turn: countdown 1 ("the end of your next turn").
  expectOk(await enc("activate-unit", "M"));
  expectOk(await enc("self-destruct", "M", "--at", "1"));
  expect((await state()).combatants.M.current.resources.meltdown_countdown).toBe(1);

  // 4. M survives its own turn's end: the check runs at turn end, but the countdown is 1, not 0.
  expectOk(await enc("end-turn", "M"));
  expect(destroyedIds(await state())).toEqual([]);

  // 5. N's no-op turn flips sides.
  expectOk(await enc("activate-unit", "N"));
  expectOk(await enc("end-turn", "N"));

  // 6. N acted last, so round 2 opens on the PC side.
  expectOk(await enc("end-round"));
  const r2 = (await state()).activation;
  expect(r2.round).toBe(2);
  expect(r2.activeSide).toBe("pc");

  // 7. M's next activation ticks the countdown 1 → 0; M is still standing mid-turn.
  expectOk(await enc("activate-unit", "M"));
  const mid = await state();
  expect(mid.combatants.M.current.resources.meltdown_countdown).toBe(0);
  expect(destroyedIds(mid)).toEqual([]);

  // 8. That same turn's end detonates: M destroyed, T takes the halved 6 (10 → 4), N untouched.
  expectOk(await enc("end-turn", "M"));
  const after = await state();
  expect(destroyedIds(after)).toContain("M");
  expect(after.combatants.T.current.hp).toBe(4);
  expect(after.combatants.N.current.hp).toBe(after.combatants.N.base.maxHp);
});
