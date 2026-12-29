/**
 * The Hidden targeting gate over the `lvtt` command surface (hide-search Phase 1). Ported from
 * `cli/scripts/hidden-gate.sh`.
 *
 * RAW: a Hidden character can't be targeted directly by attacks or hostile actions, only by area
 * effects. A direct unit-targeted `attack` on a Hidden combatant is a hard reject in the
 * rules-following tier, before any dice. The two sanctioned ways through still land:
 *   - `force attack`, the separate GM override command (decisions/0028, 0034), skips the gate;
 *   - `attack --cell` with a Blast weapon is an area intent, not unit-targeted, so it still catches
 *     the Hidden unit standing in the template.
 *
 * Weapons: atk gets an Assault Rifle (Range 10) for the direct shots and a Mortar (Range 15,
 * Blast 1) for the area shot, spliced onto its combat base with `edit-base --weapon`.
 *
 * No unit is activated, so the encounter stays in setup (turn idle) where the action-economy budget
 * is inert and the Hidden gate is the only thing that can reject. Board setup uses `place`.
 *
 * Dice: the rejected attack draws nothing. The force attack draws a to-hit d20 (15) and a damage d6
 * (2): Everest HP 10 -> 8. An area attack rolls its shared damage pool before any to-hit: the
 * Mortar's damage d6 (2) and the crit-extension d6 (2, unused), then def's to-hit d20 (15) and,
 * because the Mortar is tg_inaccurate in lancer-data, a difficulty d6 (2). `Mortar 1d6+1 explosive`
 * deals 3, so def ends at 5 HP with its structure untouched. The test asserts HP unchanged on the
 * reject, strictly dropped on each land, and structure still at 4 after the Blast, never a die face.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "hidden-gate";
const RIFLE = "mw_assault_rifle";
const MORTAR = "mw_mortar";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [
      15, 2, // force attack: Assault Rifle to-hit d20, damage d6
      2, 2, 15, 2, // Blast: damage d6, crit-extension d6, to-hit d20, Inaccurate difficulty d6
    ],
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The defender's HP, structure and whether it is Hidden. */
async function defender(): Promise<{ hp: number; structure: number; hidden: boolean }> {
  const def = expectOk(await enc("show", "--json")).json!.state.combatants.def;
  return {
    hp: def.current.hp,
    structure: def.current.structure,
    hidden: (def.statuses ?? []).some((s: { name: string }) => s.name === "Hidden"),
  };
}

test("hidden gate: a direct attack on a Hidden target is rejected; force attack and a Blast on its cell both land", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", MORTAR));

  // Distance 3: inside both weapons' reach.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));

  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Hidden"));
  const start = await defender();
  const hp0 = start.hp;
  expect(start.hidden).toBe(true);

  // A normal direct attack is rejected by the Hidden gate: no dice, HP unchanged, still Hidden.
  const rejected = expectRejected(await enc("attack", "atk", "def", "--weapon", RIFLE), "Hidden");
  expect(`${rejected.stdout}\n${rejected.stderr}`).toContain("REJECTED");
  const afterReject = await defender();
  expect(afterReject.hp).toBe(hp0);
  expect(afterReject.hidden).toBe(true);

  // The same shot as force attack: the GM override skips the gate and resolves.
  expectOk(await enc("force", "attack", "atk", "def", "--weapon", RIFLE));
  const hp6 = (await defender()).hp;
  expect(hp6).toBeLessThan(hp0);

  // A Blast on def's cell is an area intent, not unit-targeted: it still catches the Hidden def.
  expectOk(await enc("attack", "atk", "--cell", "3,0", "--weapon", MORTAR));
  // The Blast's damage stays small (3 against def's 8 HP), so the drop is its own and not a
  // structure reset.
  const afterBlast = await defender();
  expect(afterBlast.hp).toBeLessThan(hp6);
  expect(afterBlast.structure).toBe(4);
});
