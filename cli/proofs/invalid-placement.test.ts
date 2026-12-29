/**
 * INVALID PLACEMENT fails loudly (`projects/cli-invalid-action-errors.md`). Ported from
 * `cli/scripts/invalid-placement.sh`.
 *
 * An invalid `place` exits exactly 1 with the reason on stderr (`lvtt encounter: REJECTED — …`),
 * so the `>/dev/null` idiom still shows it, while stdout keeps the board render and not the
 * reason. The reason names the actual cause (off-map, occupied by <id>, solid terrain), never the
 * old two-cause guess. `place_token` is GM-only, so its occupied reject names the occupant; a
 * `move` deploy onto an occupied cell stays generic (fog of war) and points at place_token.
 *
 * The stream split is the claim here, so the rejected calls run in human mode and the test
 * asserts on stdout/stderr text; positions come from `encounter show --json`.
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "invalid-placement";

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

async function posOf(combatantId: string): Promise<unknown> {
  const shown = expectOk(await enc("show", "--json")).json!;
  return shown.state.combatants[combatantId]?.pos ?? null;
}

/** A placement that must be rejected: exit 1, the actual cause on stderr, the board on stdout, bravo unmoved. */
async function expectBadPlace(to: string, want: string): Promise<void> {
  const before = await posOf("bravo");
  const r = await enc("place", "--combatant", "bravo", "--to", to);
  const ctx = `place bravo --to ${to}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`;
  expect(r.exitCode, ctx).toBe(1);
  expect(r.stderr.trim().length, `stderr is empty (the silent failure): ${ctx}`).toBeGreaterThan(0);
  expect(r.stderr).toContain(`REJECTED — place_token: combatant bravo cannot be placed at ${to}`);
  expect(r.stderr).toContain(want);
  expect(r.stderr).not.toContain("off-map or overlapping another token");
  expect(r.stdout, ctx).toContain(`encounter ${ENC}`);
  expect(r.stdout).not.toContain("REJECTED");
  expect(await posOf("bravo")).toEqual(before);
}

test("invalid placements exit 1 naming the actual cause on stderr, the board on stdout; a move deploy stays generic", async () => {
  // A roster pilot + Everest, fielded twice (alpha, bravo).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "Mark Test", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Target", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  const field = (name: string, id: string) =>
    enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", id);
  expectOk(await field("Alpha", "alpha"));
  expectOk(await field("Bravo", "bravo"));

  // A 10x10 grid: alpha at 1,1, bravo at 8,8, solid terrain at 5,5.
  expectOk(await enc("resize-grid", "--width", "10", "--height", "10"));
  expectOk(await enc("place", "--combatant", "alpha", "--to", "1,1"));
  expectOk(await enc("place", "--combatant", "bravo", "--to", "8,8"));
  expectOk(await enc("terrain", "set", "--cell", "5,5", "--solid"));
  expect(await posOf("alpha")).toMatchObject({ x: 1, y: 1 });
  expect(await posOf("bravo")).toMatchObject({ x: 8, y: 8 });

  await expectBadPlace("50,50", "(footprint off-map at 50,50)");
  await expectBadPlace("1,1", "(occupied by alpha at 1,1)");
  await expectBadPlace("5,5", "(solid terrain at 5,5)");

  // A move deploy onto an occupied cell: generic cause (no occupant named), place_token pointer.
  expectOk(await field("Charlie", "charlie"));
  const r = await enc("move", "--combatant", "charlie", "--to", "1,1");
  const ctx = `move charlie --to 1,1\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`;
  expect(r.exitCode, ctx).toBe(1);
  expect(r.stderr).toContain(
    "REJECTED — move_token: combatant charlie cannot be placed at 1,1 (overlapping another token; deploy it to a clear cell, or place it out of turn via place_token, whose --nearest picks the closest clear cell)",
  );
  expect(r.stderr).not.toContain("alpha");
  expect(await posOf("charlie")).toBeNull();
});
