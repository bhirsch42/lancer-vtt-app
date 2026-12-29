/**
 * FLIGHT's HEADING LOCK over the `lvtt` command surface (`projects/teleport-and-flight-lite.md`,
 * `decisions/0079`, Lancer Core p.63 FLIGHT: "Flight movement must follow a straight line; however,
 * if a character takes additional movement actions, such as BOOST, these can be used to move in a
 * different direction"). Ported from `cli/scripts/flight-heading.sh`.
 *
 * The first flight `move_token` segment of an activation locks `turn.heading`; every later flight
 * segment must lie on that heading's line from its own origin. `boost` clears the lock, and the
 * next flight segment locks a new one. A walker (no Flying) is never constrained. Undo round-trips
 * the heading through the `move_token`/`boost` inverses.
 *
 * Everything runs as the GM (host key), as the script did. Movement and Boost draw no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "flh";
const OFF_HEADING = "isn't on that straight line";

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

const cell = (x: number, y: number) => ({ grid: "square", x, y });

/** The combatant's position, the acting turn's remaining move budget and Speed, and its heading. */
async function snapshot(combatantId: string): Promise<{ pos: unknown; move: number; speed: number; heading: unknown }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const turn = state.activation.turn;
  expect(turn.phase).toBe("acting");
  expect(turn.actor).toBe(combatantId);
  return {
    pos: state.combatants[combatantId].pos,
    move: turn.budget.move,
    speed: state.combatants[combatantId].base.speed,
    heading: turn.heading,
  };
}

test("flight heading: first segment locks it, off-line rejects, Boost unlocks a new one, undo restores it, walkers are free", async () => {
  // A level-0 pilot's Everest (Size 1, Speed 4).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Icarus", "--name", "Jamie Wing", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "0"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Flyer", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Flyer", "--combatant-id", "flyer"));
  expectOk(await enc("place", "--combatant", "flyer", "--to", "0,0"));
  expectOk(await enc("status", "add", "--combatant", "flyer", "--status", "Flying"));
  expectOk(await enc("activate-unit", "flyer"));

  // 1+2. Segment 1 (0,0)->(1,0) is unconstrained and locks an East heading.
  expectOk(await enc("move", "--combatant", "flyer", "--to", "1,0"));
  const s1 = await snapshot("flyer");
  expect(s1.pos).toEqual(cell(1, 0));
  expect(s1.move).toBe(3);
  expect(s1.speed).toBe(4);
  const eastHeading = s1.heading;
  expect(eastHeading).toEqual({ origin: cell(0, 0), dest: cell(1, 0) });

  // Off the East line with budget to spare: only the heading lock can reject it.
  expectRejected(await enc("move", "--combatant", "flyer", "--to", "1,1"), OFF_HEADING);
  expect(await snapshot("flyer")).toEqual(s1);

  // On the East line: still legal, heading unchanged.
  expectOk(await enc("move", "--combatant", "flyer", "--to", "3,0"));
  const s2 = await snapshot("flyer");
  expect(s2.pos).toEqual(cell(3, 0));
  expect(s2.move).toBe(1);
  expect(s2.heading).toEqual(eastHeading);

  // 3. Boost: +Speed move, and the lock is cleared.
  expectOk(await enc("boost", "flyer"));
  const s3 = await snapshot("flyer");
  expect(s3.move).toBe(5);
  expect(s3.heading).toBeUndefined();

  // North, rejected before the Boost, now succeeds and locks a North heading.
  expectOk(await enc("move", "--combatant", "flyer", "--to", "3,2"));
  const s4 = await snapshot("flyer");
  expect(s4.pos).toEqual(cell(3, 2));
  expect(s4.move).toBe(3);
  expect(s4.heading).toEqual({ origin: cell(3, 0), dest: cell(3, 2) });

  // The lock re-armed on the North line: off-North rejects with budget to spare.
  expectRejected(await enc("move", "--combatant", "flyer", "--to", "5,2"), OFF_HEADING);
  expect(await snapshot("flyer")).toEqual(s4);

  // An on-North continuation succeeds.
  expectOk(await enc("move", "--combatant", "flyer", "--to", "3,4"));
  const s5 = await snapshot("flyer");
  expect(s5.pos).toEqual(cell(3, 4));
  expect(s5.move).toBe(1);

  // 5. Undo the continuation, the North-establishing segment, and the Boost: the original East
  // heading comes back, not merely a cleared lock.
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  expectOk(await enc("undo"));
  const undone = await snapshot("flyer");
  expect(undone.pos).toEqual(cell(3, 0));
  expect(undone.move).toBe(1);
  expect(undone.heading).toEqual(eastHeading);

  // North is rejected again (budget 1 covers the cost-1 step, so it's the heading).
  expectRejected(await enc("move", "--combatant", "flyer", "--to", "3,1"), OFF_HEADING);
  expect(await snapshot("flyer")).toEqual(undone);

  // East is still legal.
  expectOk(await enc("move", "--combatant", "flyer", "--to", "4,0"));
  const final = await snapshot("flyer");
  expect(final.pos).toEqual(cell(4, 0));
  expect(final.move).toBe(0);
  expectOk(await enc("end-turn", "flyer"));

  // 4. A walker (no Flying) changes direction mid-activation with no Boost.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Walker", "--combatant-id", "walker"));
  expectOk(await enc("place", "--combatant", "walker", "--to", "10,10"));
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "walker"));
  expectOk(await enc("move", "--combatant", "walker", "--to", "12,10"));
  expectOk(await enc("move", "--combatant", "walker", "--to", "12,12"));
  const walker = await snapshot("walker");
  expect(walker.pos).toEqual(cell(12, 12));
  expect(walker.move).toBe(0);
  expect(walker.speed).toBe(4);
});
