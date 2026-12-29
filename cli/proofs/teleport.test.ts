/**
 * TELEPORT over the `lvtt` command surface (`projects/teleport-and-flight-lite.md`, Lancer Core
 * p.63 TELEPORTATION). Ported from `cli/scripts/teleport.sh`.
 *
 * `teleport_token` is the third movement peer to `move_token`/`place_token`: an instant move to a
 * free space within the combatant's frozen `base.teleport.range`. It needs no path and no line of
 * sight, fails if the destination is occupied, is barred by Immobilized (RAW: "still counts as
 * movement"), and charges a flat 1 space of move budget however far it travels. The range lives on
 * the frozen base (seeded here with the GM's `edit-base --teleport-range`), never on the command.
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "tp";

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

/** Mover's position and the acting unit's remaining move budget, read from room state. */
async function moverState(): Promise<{ pos: unknown; move: number; speed: number }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const turn = state.activation.turn;
  expect(turn.phase).toBe("acting");
  expect(turn.actor).toBe("mover");
  return { pos: state.combatants.mover.pos, move: turn.budget.move, speed: state.combatants.mover.base.speed };
}

const at = (x: number, y: number) => ({ grid: "square", x, y });

test("teleport: capability and range walls, occupied reject, unseen landing for a flat 1, undo/redo, Immobilized bar", async () => {
  // Two Everests (Size 1, Speed 4) on one pilot: `mover` teleports, `blocker` holds (4,1).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  for (const name of ["Mover", "Blocker"]) {
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", name, "--json")).json!;
    expectOk(
      await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
    );
  }
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "1", "--name", "Blocker", "--combatant-id", "blocker"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "blocker", "--to", "4,1"));
  expectOk(await enc("activate-unit", "mover"));
  expect(await moverState()).toEqual({ pos: at(0, 0), move: 4, speed: 4 });

  // 1. No frozen capability yet: any teleport is rejected.
  expectRejected(await enc("teleport", "--combatant", "mover", "--to", "1,0"), "has no teleport capability");
  expect(await moverState()).toEqual({ pos: at(0, 0), move: 4, speed: 4 });

  // Seed the frozen range on the combatant's base.
  expectOk(await enc("edit-base", "--combatant", "mover", "--teleport-range", "5"));

  // 2. (10,0) is distance 10, beyond range 5.
  expectRejected(await enc("teleport", "--combatant", "mover", "--to", "10,0"), "out of teleport range (10 > 5)");
  expect(await moverState()).toEqual({ pos: at(0, 0), move: 4, speed: 4 });

  // 3. (4,1) is in range but blocker occupies it.
  expectRejected(await enc("teleport", "--combatant", "mover", "--to", "4,1"), "cannot teleport to 4,1 (occupied)");
  expect(await moverState()).toEqual({ pos: at(0, 0), move: 4, speed: 4 });

  // A sight-blocking cell at (2,0) makes (4,0) unseen from (0,0); teleport needs no LoS.
  const sight = expectOk(await enc("terrain", "set", "--cell", "2,0", "--blocks-sight", "--json")).json!;
  expect(sight.terrain["2,0"].properties.blocksSight).toBe(true);

  // 4. Teleport 4 spaces to the unseen (4,0): lands there, charged a flat 1 (4 -> 3), not 4.
  expectOk(await enc("teleport", "--combatant", "mover", "--to", "4,0"));
  expect(await moverState()).toEqual({ pos: at(4, 0), move: 3, speed: 4 });

  // 5. A second teleport to (1,0) charges another flat 1; undo and redo round-trip position AND budget.
  expectOk(await enc("teleport", "--combatant", "mover", "--to", "1,0"));
  expect(await moverState()).toEqual({ pos: at(1, 0), move: 2, speed: 4 });
  expectOk(await enc("undo"));
  expect(await moverState()).toEqual({ pos: at(4, 0), move: 3, speed: 4 });
  expectOk(await enc("redo"));
  expect(await moverState()).toEqual({ pos: at(1, 0), move: 2, speed: 4 });

  // 6. Immobilized bars teleporting like any other voluntary movement.
  expectOk(await enc("status", "add", "--combatant", "mover", "--status", "Immobilized"));
  expectRejected(await enc("teleport", "--combatant", "mover", "--to", "0,0"), "cannot voluntarily move");
  expect(await moverState()).toEqual({ pos: at(1, 0), move: 2, speed: 4 });
});
