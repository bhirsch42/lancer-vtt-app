/**
 * A Trampler's route over the `lvtt` command surface (`projects/landing-zone-full-automation.md`
 * Phase 2, Q1 and Q2). Trample (Core p.297) lets the Cataphract pass through occupied spaces and
 * damages "those characters", 1/turn. The engine never picks a route that crosses anyone: a
 * crossing is chosen with `move --via`.
 *
 *   1. Through the Armiger: `forecast-move --via 3,5` names him (`TRAMPLE: Armiger`), then
 *      `move prince --to 5,5 --via 3,5` walks (2,5) (3,5) (4,5) (5,5), costs 3, and tramples him for
 *      the tier-1 2 kinetic.
 *   2. Past an ally Berserker at (3,5): a plain `move prince --to 5,5` bends round him, still 3
 *      spaces, and he takes nothing.
 *   3. A one-wide corridor with the Berserker in it: the drop past him is refused by name, and
 *      nothing moves.
 *
 * Runs on the shipped core-rulebook sidecar (the real `npcf_trample_cataphract`) as the GM. The
 * Armiger starts adjacent, so his Overwatch offer is declined up front with `--choice`. Movement
 * and Trample draw no dice.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

function enc(gm: Lvtt, id: string): Lvtt {
  return (...args) => gm("encounter", ...args, "--encounter", id);
}

/** The encounter's authoritative state, off the server's durable through-write. */
async function stateOf(id: string): Promise<JsonRecord> {
  return JSON.parse(await Bun.file(join(world!.dir, "encounters", `${id}.json`)).text()).state;
}

async function moveLeft(id: string): Promise<number> {
  return (await stateOf(id)).activation.turn.budget.move;
}

/** A Prince (tier-1 Cataphract) at (2,5), mid-turn with Trampling granted by its real turn start. */
async function princeAt(e: Lvtt): Promise<void> {
  expectOk(await e("add", "--npc", "npcc_cataphract", "--name", "Prince", "--combatant-id", "prince"));
  expectOk(await e("place", "--combatant", "prince", "--to", "2,5"));
}

async function activatePrince(e: Lvtt, id: string): Promise<void> {
  expectOk(await e("set-activation", "--side", "npc"));
  expectOk(await e("activate-unit", "prince"));
  expect(((await stateOf(id)).combatants.prince.statuses as { name: string }[]).map((s) => s.name)).toContain("Trampling");
}

test("a Trampler crosses only whom its route is sent through", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  const gm = world.gm;

  // 1. Through the Armiger.
  const E1 = "trample-through";
  const e1 = enc(gm, E1);
  await princeAt(e1);
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Armiger", "--name", "Armiger Pilot", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Armiger", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await e1("add", "--pilot", pilot, "--mech", "0", "--name", "Armiger", "--combatant-id", "armiger"));
  expectOk(await e1("edit-base", "--combatant", "armiger", "--max-hp", "20", "--armor", "0"));
  expectOk(await e1("set-hp", "--combatant", "armiger", "--hp", "20"));
  expectOk(await e1("place", "--combatant", "armiger", "--to", "3,5"));
  await activatePrince(e1, E1);
  const budget1 = await moveLeft(E1);
  // The forecast names who the route tramples before anything commits (Q3's drag chip, in CLI words).
  expect(expectOk(await e1("forecast-move", "--combatant", "prince", "--to", "5,5", "--via", "3,5")).stdout).toContain("TRAMPLE: Armiger");
  expect(expectOk(await e1("forecast-move", "--combatant", "prince", "--to", "5,5")).stdout).not.toContain("TRAMPLE");
  expectOk(await e1("move", "--combatant", "prince", "--to", "5,5", "--via", "3,5", "--choice", "move_checkpoint:overwatch:armiger=decline"));
  const s1 = await stateOf(E1);
  expect(s1.combatants.prince.pos).toMatchObject({ x: 5, y: 5 });
  expect(budget1 - s1.activation.turn.budget.move).toBe(3);
  expect(s1.combatants.armiger.current.hp).toBe(18);

  // 2. Past an ally: the route bends, nobody is hit.
  const E2 = "trample-around";
  const e2 = enc(gm, E2);
  await princeAt(e2);
  expectOk(await e2("add", "--npc", "npcc_berserker", "--name", "Berserker", "--combatant-id", "berserker"));
  expectOk(await e2("place", "--combatant", "berserker", "--to", "3,5"));
  await activatePrince(e2, E2);
  const hp2 = (await stateOf(E2)).combatants.berserker.current.hp;
  const budget2 = await moveLeft(E2);
  expectOk(await e2("move", "--combatant", "prince", "--to", "5,5"));
  const s2 = await stateOf(E2);
  expect(s2.combatants.prince.pos).toMatchObject({ x: 5, y: 5 });
  expect(budget2 - s2.activation.turn.budget.move).toBe(3);
  expect(s2.combatants.berserker.current.hp).toBe(hp2);

  // 3. A one-wide corridor on row 5 (walls on both long sides): the drop past the Berserker is refused by name.
  const E3 = "trample-corridor";
  const e3 = enc(gm, E3);
  await princeAt(e3);
  expectOk(await e3("add", "--npc", "npcc_berserker", "--name", "Berserker", "--combatant-id", "berserker"));
  expectOk(await e3("place", "--combatant", "berserker", "--to", "3,5"));
  for (let x = 1; x <= 7; x++) {
    expectOk(await e3("edge", "set", "--a", `${x},5`, "--b", `${x},4`, "--solid"));
    expectOk(await e3("edge", "set", "--a", `${x},5`, "--b", `${x},6`, "--solid"));
  }
  expectOk(await e3("edge", "set", "--a", "1,5", "--b", "2,5", "--solid"));
  await activatePrince(e3, E3);
  const hp3 = (await stateOf(E3)).combatants.berserker.current.hp;
  expectRejected(
    await e3("move", "--combatant", "prince", "--to", "6,5"),
    "Prince's routes to 6,5 all cross Berserker. Drag over their token (or --via 3,5) to trample them, or pick another cell",
  );
  const s3 = await stateOf(E3);
  expect(s3.combatants.prince.pos).toMatchObject({ x: 2, y: 5 });
  expect(s3.combatants.berserker.current.hp).toBe(hp3);
});
