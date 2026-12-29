/**
 * Heavy Gunner 2 (Hammerbeat) over the `lvtt` command surface. RAW: "If you successfully hit your
 * Covering Fire target with the attack reaction granted by that talent, your target is Immobilized
 * until the end of their next turn."
 *
 * Beakman (an Everest with Heavy Gunner 2 and the Anti-Materiel Rifle on its Heavy mount) marks the
 * Assault with Covering Fire. Two worlds, because the AMR is Loading and fires once:
 *   1. An ordinary hit on Beakman's own turn at the marked Assault, with the Assault Rifle on its
 *      Main mount (the AMR is Ordnance and can't fire after the cast): no Immobilized.
 *   2. The Covering Fire shot, held mid-move at (12,4): the Assault is Immobilized.
 *
 * Runs on the shipped core-rulebook sidecar as the GM. Dice: the AMR shot draws a to-hit d20 (12, a
 * hit), its Accurate d6 (1) and 2d6 (3, 3); the Assault Rifle a d20 (12) and 1d6 (3).
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const E = "heavy-gunner-hammerbeat";
const OFFER = "move_checkpoint:authored_move_reaction:beak";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

async function stateOf(): Promise<JsonRecord> {
  return JSON.parse(await Bun.file(join(world!.dir, "encounters", `${E}.json`)).text()).state;
}

const statusNamed = (unit: JsonRecord, name: string) => (unit.statuses as { name: string }[]).find((s) => s.name === name);

/** Beakman (Heavy Gunner 2) at (6,8) and an Assault at (10,4); Beakman has cast Covering Fire on it. Returns the weapon refs. */
async function markTheAssault(enc: Lvtt): Promise<{ amr: string; rifle: string }> {
  const gm = world!.gm;
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Warbler", "--name", "Warbler", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "1"));
  expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_heavy_gunner", "--rank", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Beakman", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "2", "--slot", "0", "--weapon", "mw_anti_materiel_rifle"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Beakman", "--combatant-id", "beak"));
  expectOk(await enc("place", "--combatant", "beak", "--to", "6,8"));
  expectOk(await enc("add", "--npc", "npcc_assault", "--name", "Assault", "--combatant-id", "assault"));
  expectOk(await enc("place", "--combatant", "assault", "--to", "10,4"));
  const weapons = (await stateOf()).combatants.beak.base.weapons as { id: string; instanceId?: string }[];
  const ref = (id: string): string => {
    const w = weapons.find((x) => x.id === id);
    expect(w).toBeDefined();
    return w!.instanceId ?? w!.id;
  };
  expectOk(await enc("set-activation", "--side", "pc"));
  expectOk(await enc("activate-unit", "beak"));
  expectOk(await enc("activate", "beak", "t_heavy_gunner:1", "--target", "assault"));
  expect(statusNamed((await stateOf()).combatants.assault, "Covering Fire Mark")).toBeDefined();
  return { amr: ref("mw_anti_materiel_rifle"), rifle: ref("mw_assault_rifle") };
}

test("an ordinary hit on the marked Assault does not Immobilize it", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [12, 3] });
  const enc: Lvtt = (...args) => world!.gm("encounter", ...args, "--encounter", E);
  const { rifle } = await markTheAssault(enc);
  const hp = (await stateOf()).combatants.assault.current.hp as number;

  expectOk(await enc("attack", "beak", "assault", "--weapon", rifle, "--choice", "assault#0:assault=decline"));
  const after = (await stateOf()).combatants.assault;
  // The hit landed on a target still carrying Beakman's Mark.
  expect(after.current.hp).toBeLessThan(hp);
  expect(statusNamed(after, "Covering Fire Mark")).toBeDefined();
  expect(statusNamed(after, "Immobilized")).toBeUndefined();
});

test("the Covering Fire shot at the held Assault Immobilizes it until the end of its next turn", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [12, 1, 3, 3] });
  const enc: Lvtt = (...args) => world!.gm("encounter", ...args, "--encounter", E);
  const { amr } = await markTheAssault(enc);
  expectOk(await enc("end-turn", "beak"));
  expectOk(await enc("activate-unit", "assault"));
  const hp = (await stateOf()).combatants.assault.current.hp as number;

  expectNeedsDecision(await enc("move", "--combatant", "assault", "--to", "14,4", "--json"));
  expectNeedsDecision(await enc("move", "--combatant", "assault", "--to", "14,4", "--choice", `${OFFER}=at:12,4`, "--json"));
  expectOk(await enc("attack", "beak", "assault", "--overwatch", "--weapon", amr, "--choice", "assault#0:assault=decline"));
  const shot = await stateOf();
  // Covering Fire's shot: halved (6 → 3) and spent from `covering_fire`.
  expect(shot.combatants.assault.current.hp).toBe(hp - 3);
  expect(shot.activation.reactionUses.beak).toEqual({ covering_fire: 1 });
  expect(statusNamed(shot.combatants.assault, "Immobilized")).toMatchObject({ source: "beak", expiry: { kind: "turn", edge: "end", who: "target" } });
});
