/**
 * Prototype dual reach (`ll1-readiness` 2.11): the Engineer's Prototype Weapon I is printed
 * `[Threat 1, Range 10]` — "either Threat 1 (melee) or Range 10 (all other types)" (Core p.93). With
 * no weapon type recorded (`roster prototype --type`), an attack with it is melee within Threat 1 and
 * ranged beyond it, so soft cover counts only on the ranged shot.
 *
 * Two encounters, because the printed weapon freezes Limited 1. In each, the defender stands in a
 * Soft Cover status and the GM's attack misses (d20 1): adjacent, the TO HIT row carries no
 * Difficulty die (melee ignores cover); 5 spaces off, it carries soft cover's one Difficulty die.
 *
 * Dice, in draw order: adjacent d20 1; ranged d20 1, then soft cover's Difficulty d6 1.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [1, 1, 1] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function pilotWithMech(callsign: string, engineer: boolean): Promise<string> {
  const p = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", p, "--level", "1"));
  if (engineer) expectOk(await gm("roster", "set-talent", "--pilot", p, "--talent", "t_engineer", "--rank", "1"));
  const m = expectOk(await gm("roster", "create-mech", "--pilot", p, "--name", `${callsign} Mech`, "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", p, "--mech", m, "--frame", "mf_standard_pattern_i_everest"));
  return p;
}

/** The TO HIT row the GM's prototype attack prints, with the defender `distance` spaces off in Soft Cover. */
async function toHitRow(args: { room: string; engineer: string; defender: string; distance: number }): Promise<string> {
  const { room, engineer, defender, distance } = args;
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", room);
  expectOk(await enc("add", "--pilot", engineer, "--mech", "0", "--name", "Tinker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", defender, "--mech", "0", "--name", "Mark", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", `${distance},0`));
  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Soft Cover", "--expiry", "scene"));
  const out = expectOk(await enc("attack", "atk", "def", "--weapon", "mw_prototype_1", "--choice", "damage_type:mw_prototype_1=kinetic")).stdout;
  return out.split("\n").find((l) => l.startsWith("  TO HIT ")) ?? "";
}

test("prototype dual reach: melee within Threat 1 ignores soft cover, ranged beyond it doesn't", async () => {
  const engineer = await pilotWithMech("Tinker", true);
  const defender = await pilotWithMech("Mark", false);

  const adjacent = await toHitRow({ room: "adjacent", engineer, defender, distance: 1 });
  expect(adjacent).toContain("d20 1");
  expect(adjacent).not.toContain("Difficulty");

  const ranged = await toHitRow({ room: "ranged", engineer, defender, distance: 5 });
  expect(ranged).toContain("1 Difficulty die");
});
