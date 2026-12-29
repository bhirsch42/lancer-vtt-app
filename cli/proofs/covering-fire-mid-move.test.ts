/**
 * Covering Fire lands at a cell along the path, over the `lvtt` command surface
 * (`projects/landing-zone-full-automation.md` 5.1, Q5). RAW, Core p.97: "You can make this attack at
 * any point during their movement (e.g., waiting until they exit cover)."
 *
 * Beakman (Warbler's Everest, Heavy Gunner, the Anti-Materiel Rifle on its Heavy mount) marks the
 * Assault with Covering Fire. On the Assault's turn it moves (10,4) → (14,4):
 *   1. The move halts on Beakman's offer (exit 4), which lists every path cell after the start.
 *   2. Beakman answers `at:12,4`. The Assault walks to (12,4) and holds; the move halts again on the
 *      "take the shot now" prompt, whose echoed intent is the rest of the move.
 *   3. Beakman's AMR fires at the held Assault: the shot is Covering Fire's (halved, spends
 *      `covering_fire`), and the Mark is still on for it.
 *   4. The rest of the move is re-sent with `take`: the Assault walks on to (14,4), the Mark and
 *      Impaired clear once for the whole 4-space movement, and the hold record is gone.
 *   5. Undo is three steps: the rest of the move, the shot, the first half.
 *
 * Runs on the shipped core-rulebook sidecar as the GM. Dice: the cast draws nothing; the AMR shot
 * draws a to-hit d20 (12, a hit and no crit), its Accurate d6 (1), and its 2d6 (3, 3 = 6, halved to 3; the AMR is AP).
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const E = "covering-fire-mid-move";
const OFFER = "move_checkpoint:authored_move_reaction:beak";
const SHOT = "move_checkpoint:covering_fire_split:beak";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

async function stateOf(): Promise<JsonRecord> {
  return JSON.parse(await Bun.file(join(world!.dir, "encounters", `${E}.json`)).text()).state;
}

const hasStatus = (unit: JsonRecord, name: string): boolean => (unit.statuses as { name: string }[]).some((s) => s.name === name);

test("Beakman's Covering Fire holds the Assault at (12,4), shoots it there, then the move finishes as one movement", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [12, 1, 3, 3] });
  const gm = world.gm;
  const enc: Lvtt = (...args) => gm("encounter", ...args, "--encounter", E);

  // Warbler's Beakman: an Everest with Heavy Gunner and the Anti-Materiel Rifle on its Heavy mount.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Warbler", "--name", "Warbler", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_heavy_gunner", "--rank", "1"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Beakman", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "2", "--slot", "0", "--weapon", "mw_anti_materiel_rifle"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Beakman", "--combatant-id", "beak"));
  expectOk(await enc("place", "--combatant", "beak", "--to", "6,8"));
  expectOk(await enc("add", "--npc", "npcc_assault", "--name", "Assault", "--combatant-id", "assault"));
  expectOk(await enc("place", "--combatant", "assault", "--to", "10,4"));
  const amr = ((await stateOf()).combatants.beak.base.weapons as { id: string; instanceId?: string }[]).find((w) => w.id === "mw_anti_materiel_rifle");
  expect(amr).toBeDefined();

  // Beakman marks the Assault, then the Assault's turn starts.
  expectOk(await enc("set-activation", "--side", "pc"));
  expectOk(await enc("activate-unit", "beak"));
  expectOk(await enc("activate", "beak", "t_heavy_gunner:1", "--target", "assault"));
  expectOk(await enc("end-turn", "beak"));
  expectOk(await enc("activate-unit", "assault"));
  const before = (await stateOf()).combatants.assault;
  expect(hasStatus(before, "Covering Fire Mark")).toBe(true);
  expect(hasStatus(before, "Impaired")).toBe(true);
  const hp = before.current.hp as number;

  // 1. The offer lists the path cells after the start.
  const offer = expectNeedsDecision(await enc("move", "--combatant", "assault", "--to", "14,4", "--json")).json!.needsDecision as JsonRecord;
  expect(offer).toMatchObject({ who: "beak", promptId: OFFER });
  expect((offer.options as { id: string }[]).map((o) => o.id)).toEqual(["take", "decline", "at:11,4", "at:12,4", "at:13,4", "at:14,4"]);
  expect((await stateOf()).combatants.assault.pos).toMatchObject({ x: 10, y: 4 });

  // 2. Beakman picks (12,4): the Assault walks there and holds for the shot.
  const hold = expectNeedsDecision(await enc("move", "--combatant", "assault", "--to", "14,4", "--choice", `${OFFER}=at:12,4`, "--json")).json!.needsDecision as JsonRecord;
  expect(hold).toMatchObject({ who: "beak", promptId: SHOT, intent: { type: "request_move", combatantId: "assault" } });
  const held = await stateOf();
  expect(held.combatants.assault.pos).toMatchObject({ x: 12, y: 4 });
  expect(held.activation.splitMove).toMatchObject({ moverId: "assault", shooterId: "beak", at: 2 });
  expect(hasStatus(held.combatants.assault, "Covering Fire Mark")).toBe(true);

  // 3. The AMR fires at the held Assault as Covering Fire: 2d6 = 6, halved to 3. The Assault's own
  // reaction offer against the hit is declined up front.
  expectOk(await enc("attack", "beak", "assault", "--overwatch", "--weapon", amr!.instanceId ?? amr!.id, "--choice", "assault#0:assault=decline"));
  const shot = await stateOf();
  expect(shot.combatants.assault.current.hp).toBe(hp - 3);
  expect(shot.activation.reactionUses.beak).toEqual({ covering_fire: 1 });
  expect(shot.combatants.assault.pos).toMatchObject({ x: 12, y: 4 });

  // 4. The rest of the move: to (14,4), with the Mark and Impaired cleared once for the whole movement.
  expectOk(await enc("move", "--combatant", "assault", "--to", "14,4", "--choice", `${SHOT}=take`));
  const done = await stateOf();
  expect(done.combatants.assault.pos).toMatchObject({ x: 14, y: 4 });
  expect(done.activation.splitMove).toBeUndefined();
  expect(hasStatus(done.combatants.assault, "Covering Fire Mark")).toBe(false);
  expect(hasStatus(done.combatants.assault, "Impaired")).toBe(false);

  // 5. Undo is three steps: the rest of the move, the shot, the first half.
  expectOk(await enc("undo"));
  const undoRest = await stateOf();
  expect(undoRest.combatants.assault.pos).toMatchObject({ x: 12, y: 4 });
  expect(undoRest.activation.splitMove).toMatchObject({ moverId: "assault", at: 2 });
  expectOk(await enc("undo"));
  expect((await stateOf()).combatants.assault.current.hp).toBe(hp);
  expectOk(await enc("undo"));
  const undoFirst = await stateOf();
  expect(undoFirst.combatants.assault.pos).toMatchObject({ x: 10, y: 4 });
  expect(undoFirst.activation.splitMove).toBeUndefined();
});
