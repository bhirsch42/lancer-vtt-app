/**
 * THE `lvtt encounter` AGENT-DRIVABILITY PROOF (I1): a scripted manual fight against a
 * server-authoritative encounter room. Every `lvtt encounter` call opens its own short-lived ws,
 * submits one command and reads back the room's authoritative state, so a coding agent or a GM
 * can build and run a synced fight entirely from the CLI, and undo works across invocations
 * because the CLI attributes every command to a stable actor (the GM on this gated world).
 * Ported from `cli/scripts/run-encounter.sh`.
 *
 * Combatants are spawned from a roster mech (the mech spawn adapter): a level-2, Hull-2 pilot's
 * Everest, deployed twice. The GM sets HP and heat and applies a status, runs the Attacker's turn
 * (RAW two-phase, decisions/0034: activate, then end), and undoes the end-turn.
 *
 * The script asserted nothing beyond each command succeeding; this port also pins the state each
 * step claims. Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "fight";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<Record<string, any>> {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("a synced manual fight: deploy from the roster, adjudicate, run a turn, undo across invocations", async () => {
  // Build a roster pilot + Everest mech (the spawn source).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  expectOk(await gm("roster", "set-skill", "--pilot", pilot.pilotId, "--skill", "hull", "--value", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy two combatants from the roster mech.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  const deployed = await state();
  expect(deployed.order).toEqual(["atk", "def"]);
  for (const [id, name] of [["atk", "Attacker"], ["def", "Defender"]] as const) {
    const unit = deployed.combatants[id];
    expect(unit.name).toBe(name);
    expect(unit.kind).toBe("mech");
    expect(unit.sourceRef).toBe("mf_standard_pattern_i_everest");
    expect(unit.pilotId).toBe(pilot.pilotId);
    // 15 = Everest 10 + grit 1 (LL2) + Hull 2 x 2; a level-0, Hull-0 Everest is 10, so the pilot's level and Hull reach the spawned unit.
    expect(unit.base.maxHp).toBe(15);
    expect(unit.current.hp).toBe(15);
    expect(unit.current.heat).toBe(0);
    expect(unit.statuses).toEqual([]);
  }

  // 2. The GM adjudicates a hit: set the Defender's HP and the Attacker's heat, apply a status.
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "5"));
  expectOk(await enc("set-heat", "--combatant", "atk", "--heat", "3"));
  expectOk(await enc("status", "add", "--combatant", "def", "--status", "Impaired"));
  const adjudicated = await state();
  expect(adjudicated.combatants.def.current.hp).toBe(5);
  expect(adjudicated.combatants.atk.current.heat).toBe(3);
  expect(adjudicated.combatants.def.statuses.map((s: { name: string }) => s.name)).toEqual(["Impaired"]);
  expect(adjudicated.activation.turn).toEqual({ phase: "idle" });
  expect(adjudicated.activation.activated).toEqual([]);

  // 3. Run a turn (RAW two-phase, decisions/0034): activate the Attacker, then end its turn.
  expectOk(await enc("activate-unit", "atk"));
  const midTurn = (await state()).activation;
  expect(midTurn.turn.phase).toBe("acting");
  expect(midTurn.turn.actor).toBe("atk");
  expect(midTurn.turn.budget.actions).toBe(2);
  expect(midTurn.turn.budget.move).toBe(4);
  expect(midTurn.activated).toEqual([]);

  expectOk(await enc("end-turn", "atk"));

  // 4. The synced authoritative state, read by a fresh connection: the Attacker has acted.
  const ended = await state();
  expect(ended.activation.turn).toEqual({ phase: "idle" });
  expect(ended.activation.activated).toEqual(["atk"]);
  expect(ended.combatants.def.current.hp).toBe(5);
  expect(ended.combatants.atk.current.heat).toBe(3);

  // 5. Undo the last command (the end-turn) from a new invocation: the GM's per-actor undo stack
  //    lives in the room, so it rewinds across connections.
  expectOk(await enc("undo"));

  // 6. The rewound authoritative state: the Attacker is mid-turn again, the adjudication stands.
  const rewound = await state();
  expect(rewound.activation).toEqual(midTurn);
  expect(rewound.combatants.def.current.hp).toBe(5);
  expect(rewound.combatants.atk.current.heat).toBe(3);
  expect(rewound.combatants.def.statuses.map((s: { name: string }) => s.name)).toEqual(["Impaired"]);
});
