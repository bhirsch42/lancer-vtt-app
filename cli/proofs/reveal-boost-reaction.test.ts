/**
 * Hidden is revealed by Boost and by taking a Reaction (RAW p.69: "Hidden is lost if you… take a
 * hostile action, force a save, Boost, or take a Reaction", `raw-fidelity-sweep` item 6). Ported
 * from `cli/scripts/reveal-boost-reaction.sh`.
 *
 *   A. A Hidden unit BOOSTS: Hidden clears.
 *   B. A Hidden unit BRACES: Hidden clears (the reaction registry's `brace` outcome folds a
 *      clear-Hidden step in beside the Braced status).
 *   C. A Hidden unit DECLINES Brace: Hidden stays, since it never took the reaction.
 *
 * `force hide` (the GM override) seeds Hidden with no cover geometry; it needs the unit on the map,
 * so A places its hider too. In B and C both mechs are placed: the post-attack cover-destroyed sweep re-checks cover for every Hidden combatant and
 * treats an unplaced hider as "cover destroyed", which would mask C's claim. Both mechs are the
 * same side, so once placed there is no hostile watcher and the cover check passes vacuously.
 * `force attack` punches through the Hidden targeting gate so the Brace offer can fire.
 *
 * Dice: each attack draws a to-hit d20 (15) then a damage die (2); B and C draw a pair each.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 2, 15, 2] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** Create a pilot with one Everest mech; returns the pilot id. */
async function everestPilot(callsign: string, name: string, mechName: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", EVEREST));
  return pilot.pilotId;
}

async function combatant(encounter: string, id: string) {
  const state = expectOk(await gm("encounter", "show", "--json", "--encounter", encounter)).json!.state;
  const c = state.combatants[id];
  const names = (c.statuses ?? []).map((s: { name: string }) => s.name);
  return { hidden: names.includes("Hidden"), braced: names.includes("Braced"), reaction: state.activation.reactionSlot?.[id] };
}

test("A: a Hidden unit that Boosts is revealed", async () => {
  const ENC = "reveal-boost";
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);
  const pilot = await everestPilot("Reaper", "Jane Doe", "Ghost");
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Hider", "--combatant-id", "H"));
  // A forced Hide still needs the unit on the map (structure, `decisions/0209`).
  expectOk(await enc("place", "--combatant", "H", "--to", "0,0"));
  expectOk(await enc("force", "hide", "H"));
  expectOk(await enc("activate-unit", "H"));
  expect((await combatant(ENC, "H")).hidden).toBe(true);

  expectOk(await enc("boost", "H"));
  expect((await combatant(ENC, "H")).hidden).toBe(false);
});

/** Two placed Everests (atk at 0,0, def at 3,0), def force-hidden, atk's turn active. */
async function braceRoom(encounter: string, atkPilot: string, defPilot: string) {
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", encounter);
  expectOk(await enc("add", "--pilot", atkPilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", defPilot, "--mech", "0", "--name", "Bracer", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));
  expectOk(await enc("force", "hide", "def"));
  expectOk(await enc("activate-unit", "atk"));
  return enc;
}

test("B/C: bracing reveals a Hidden defender; declining the Brace leaves it Hidden", async () => {
  const atkPilot = await everestPilot("Striker", "Sam Roe", "Anvil");
  const defPilot = await everestPilot("Ghost2", "Jamie Roe", "Wraith");

  // B: accept the Brace, which takes the reaction and reveals.
  const encB = await braceRoom("reveal-brace", atkPilot, defPilot);
  const beforeB = await combatant("reveal-brace", "def");
  expect(beforeB.hidden).toBe(true);
  expectOk(await encB("force", "attack", "atk", "def", "--choice", "brace:def=brace"));
  const braced = await combatant("reveal-brace", "def");
  expect(braced.hidden).toBe(false);
  expect(braced.braced).toBe(true);
  expect(braced.reaction).toBe(0);

  // C: decline the Brace, so no reaction is taken and Hidden stays.
  const encC = await braceRoom("reveal-decline", atkPilot, defPilot);
  const beforeC = await combatant("reveal-decline", "def");
  expect(beforeC.hidden).toBe(true);
  expectOk(await encC("force", "attack", "atk", "def", "--choice", "brace:def=decline"));
  const declined = await combatant("reveal-decline", "def");
  expect(declined.hidden).toBe(true);
  expect(declined.braced).toBe(false);
  expect(declined.reaction).toEqual(beforeC.reaction);
});
