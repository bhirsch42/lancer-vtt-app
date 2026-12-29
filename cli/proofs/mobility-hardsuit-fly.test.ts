/**
 * MOBILITY HARDSUIT over the `lvtt` command surface (`projects/move-family-opt-in-surface.md` 3.3,
 * Core p.106): "These hardsuits have integrated flight systems, allowing pilots to fly when they
 * move or Boost. Flying pilots must end their turn on the ground (or another surface) or begin
 * falling."
 *
 * The golden asserts RAW behaviour, not the clause shape: an on-foot pilot flies over a low wall a
 * grounded pilot can't cross, and lands at the end of its own turn. Both arms:
 *   - "when they move": `lvtt encounter activate <pilot> pg_mobility_hardsuit:0` (the free Fly
 *     action on the bar), then `lvtt encounter move --combatant <pilot> --to <q,r>`.
 *   - "or Boost": `lvtt encounter boost <pilot> --choice optIn:mobility_hardsuit_fly=true`, then
 *     `move`. (A single `move` that folds the Boost can't fly over the wall: the fold decides it
 *     needs a Boost from the grounded route, before the rider grants Flying.)
 * The land-at-turn-end check is what catches a turn-end expiry: the first-turn punt would carry
 * Flying through the end of the pilot's first turn and every enemy turn after it.
 *
 * Everything runs as the GM (host key). No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt, type LvttResult } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "hardsuit";
const FLY = "pg_mobility_hardsuit:0";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]): Promise<LvttResult> {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** An on-foot pilot wearing the Mobility Hardsuit (Speed 5), fielded as `combatantId` at `at`. */
async function fieldPilot(callsign: string, combatantId: string, at: string): Promise<void> {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId;
  expectOk(await gm("roster", "add-gear", "--pilot", String(pilotId), "--gear", "pg_mobility_hardsuit"));
  expectOk(await enc("add", "--pilot", String(pilotId), "--on-foot", "--name", callsign, "--combatant-id", combatantId));
  expectOk(await enc("place", "--combatant", combatantId, "--to", at));
}

async function combatant(id: string) {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id];
}

const flying = async (id: string): Promise<boolean> => ((await combatant(id)).statuses as { name: string }[]).some((s) => s.name === "Flying");

/** A low wall (ground-blocking, not full-height) between x=1 and x=2 for every y in -8..8. */
async function lowWall(): Promise<void> {
  for (let y = -8; y <= 8; y++) expectOk(await enc("edge", "set", "--a", `1,${y}`, "--b", `2,${y}`, "--solid"));
}

test("move arm: Fly on the bar lifts the pilot over a low wall, and it lands at the end of its turn", async () => {
  await fieldPilot("Hopper", "hop", "0,0");
  await lowWall();
  expectOk(await enc("activate-unit", "hop"));

  // Grounded, the wall stops the move, and nothing changes.
  expectRejected(await enc("move", "--combatant", "hop", "--to", "3,0", "--no-boost"), "cannot reach 3,0");
  expect((await combatant("hop")).pos).toEqual({ grid: "square", x: 0, y: 0 });
  expect(await flying("hop")).toBe(false);

  // Fly (a free action), then the same move is accepted.
  expectOk(await enc("activate", "hop", FLY));
  expect(await flying("hop")).toBe(true);
  expectOk(await enc("move", "--combatant", "hop", "--to", "3,0", "--no-boost"));
  expect((await combatant("hop")).pos).toEqual({ grid: "square", x: 3, y: 0 });

  // RAW's rider: Flying ends with the pilot's own turn.
  expectOk(await enc("end-turn", "hop"));
  expect(await flying("hop")).toBe(false);
});

test("Boost arm: Boost answering the opt-in lifts the pilot over the wall, and it is grounded for the next unit's turn", async () => {
  await fieldPilot("Jet", "jet", "0,0");
  await fieldPilot("Next", "next", "0,1");
  await lowWall();

  expectOk(await enc("activate-unit", "jet"));
  expectOk(await enc("boost", "jet", "--choice", "optIn:mobility_hardsuit_fly=true"));
  expect(await flying("jet")).toBe(true);
  expectOk(await enc("move", "--combatant", "jet", "--to", "8,0", "--no-boost"));
  expect((await combatant("jet")).pos).toEqual({ grid: "square", x: 8, y: 0 });

  // RAW's rider: grounded once its own turn ends, so not Flying through the next unit's turn.
  expectOk(await enc("end-turn", "jet"));
  expectOk(await enc("activate-unit", "next"));
  expect(await flying("jet")).toBe(false);

  // Control: the same Boost without the answer declines, and the wall stops the same move.
  expectOk(await enc("boost", "next"));
  expect(await flying("next")).toBe(false);
  expectRejected(await enc("move", "--combatant", "next", "--to", "3,1", "--no-boost"), "cannot reach 3,1");
  expect((await combatant("next")).pos).toEqual({ grid: "square", x: 0, y: 1 });
});
