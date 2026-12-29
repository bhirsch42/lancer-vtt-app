/**
 * Destructible objects over the `lvtt` command surface (projects/destructible-objects, `decisions/0057`).
 * Ported from `cli/scripts/destructible-objects.sh`.
 *
 * A wall is a plain `object`-kind combatant (`add --object`, no compendium lookup) targetable through
 * the existing attack path, and its destruction is spatially live:
 *  - while alive it gives hard cover on the `encounter los` sightline (the same `terrainVisibility`
 *    seam the to-hit fold reads) and blocks occupancy of its cell (`decisions/0059`);
 *  - it is not an actor: `activate-unit` on it is rejected;
 *  - tech attacks against it are kind-rejected (objects have no E-DEFENSE), alive or destroyed;
 *  - weapon attacks hit its 5 Evasion, lose 2 to Armor (6 raw -> 4 net), never roll the structure
 *    table (`maxStructure` null), and the third hit destroys it at 0 HP;
 *  - once destroyed the same sightline reports no cover and its cell can be occupied, with no event;
 *  - it folds to the npc side but never blocks `end-round` once every PC-side unit has acted.
 *
 * The `perUnitState` exclusion is a client-side selector, proven in
 * `packages/domain/src/encounter/reducer.test.ts` ("isActor exclusion"), not here.
 *
 * Dice: each weapon attack draws a d20 (10: a hit vs Evasion 5, not a crit) and one d6 damage (6,
 * the FALLBACK_WEAPON's 1d6 kinetic; the attackers carry no weapon). Tech attacks draw nothing.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "destructible-objects";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 6, 10, 6, 10, 6] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** The cover degree `encounter los` reports from `from` to `to`. */
async function losCover(from: string, to: string): Promise<string> {
  return expectOk(await enc("los", "--from", from, "--to", to, "--json")).json!.result.cover;
}

async function mkmech(callsign: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}-mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return pilot.pilotId;
}

test("destructible objects: spawn, live cover and occupancy, actor exclusion, tech kind-reject, armor-mitigated destruction, spatially-live aftermath, round-end unaffected", async () => {
  const atkPilot = await mkmech("Attacker");
  const obsPilot = await mkmech("Observer");
  const m3Pilot = await mkmech("Mover");

  // 1. Spawn: three mechs and a SIZE-1 wall with 2 Armor, hard cover, blocking movement.
  expectOk(await enc("add", "--pilot", atkPilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", obsPilot, "--mech", "0", "--name", "Observer", "--combatant-id", "obs"));
  expectOk(await enc("add", "--pilot", m3Pilot, "--mech", "0", "--name", "Mover", "--combatant-id", "m3"));
  expectOk(await enc("add", "--object", "Wall", "--size", "1", "--armor", "2", "--blocks-movement", "--cover", "hard", "--combatant-id", "wall"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "obs", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "wall", "--to", "1,0"));

  // 2. The wall between atk (0,0) and obs (2,0) gives hard cover.
  expect(await losCover("atk", "obs")).toBe("hard");

  // 3. A live object blocks occupancy of its cell; m3 stays unplaced.
  expectRejected(await enc("place", "--combatant", "m3", "--to", "1,0"), "occupied by wall");
  expect((await state()).combatants.m3.pos).toBeNull();

  // 4. An object is not an actor; nothing activates.
  const actBefore = (await state()).activation;
  expectRejected(await enc("activate-unit", "wall"), "not an actor");
  expect((await state()).activation).toEqual(actBefore);

  // 5. A tech attack kind-rejects the living wall; its HP is untouched.
  expectRejected(await enc("attack", "atk", "wall", "--tech"), "E-DEFENSE");
  expect((await state()).combatants.wall.current.hp).toBe(10);

  // 6. Attack 1: hit vs Evasion 5, 6 raw - 2 Armor = 4, no structure-table row, not destroyed.
  const r1 = expectOk(await enc("attack", "atk", "wall", "--json")).json!;
  expect(r1.hit).toBe(true);
  expect(r1.damage).toBe(4);
  expect(r1.destroyed).toBe(false);
  expect(r1.tableRow).toBeUndefined();
  expect((await state()).combatants.wall.current.hp).toBe(6);

  // Attack 2: the wall is at 2 HP, still standing.
  const r2 = expectOk(await enc("attack", "atk", "wall", "--json")).json!;
  expect(r2.destroyed).toBe(false);
  expect((await state()).combatants.wall.current.hp).toBe(2);

  // Attack 3: destroyed.
  const r3 = expectOk(await enc("attack", "atk", "wall", "--json")).json!;
  expect(r3.destroyed).toBe(true);

  // 7. Tech attacks still kind-reject the destroyed wall (a kind gate, not an HP check).
  const wallDestroyed = (await state()).combatants.wall;
  expectRejected(await enc("attack", "atk", "wall", "--tech"), "E-DEFENSE");
  expect((await state()).combatants.wall).toEqual(wallDestroyed);

  // 8. The same sightline now reports no cover, and m3 can take the wall's former cell.
  expect(await losCover("atk", "obs")).toBe("none");
  expectOk(await enc("place", "--combatant", "m3", "--to", "1,0"));
  expect((await state()).combatants.m3.pos).toMatchObject({ x: 1, y: 0 });

  // 9. With every PC-side unit's turn ended, the wall (npc side by `sideOf`) does not block end-round.
  for (const c of ["atk", "obs", "m3"]) {
    expectOk(await enc("activate-unit", c));
    expectOk(await enc("end-turn", c));
  }
  expect((await state()).activation.round).toBe(1);
  const round = expectOk(await enc("end-round", "--json")).json!;
  expect(round.ok).toBe(true);
  expect((await state()).activation.round).toBe(2);
});
