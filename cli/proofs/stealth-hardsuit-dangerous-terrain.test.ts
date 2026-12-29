/**
 * A Stealth Hardsuit pilot who walks into dangerous terrain and FAILS the ENGINEERING check stops
 * being Invisible (`decisions/0175`, Phase 2 of damage outside the reaction window). RAW, Core
 * p.106: "They cease to be Invisible if they take ANY damage." The notification site is the
 * post-move entry check, `tickDangerousTerrainInto` in `referee/moveFollowups.ts`. Nothing here is
 * an attack, so only the terrain check can disperse the Invisibility; step 2 asserts the pilot is
 * Invisible before the move. Ported from `cli/scripts/stealth-hardsuit-dangerous-terrain.sh`.
 *
 * Dice: 1 is the entry ENGINEERING check. An on-foot level-0 pilot rolls GRIT 0, so 1 < DC 10 fails
 * and deals 5 kinetic (armor 0). HP is padded to 30 so the hit cannot reach 0.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "stealth-hardsuit-terrain";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [1] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

type Unit = {
  kind: string;
  pos?: { x: number; y: number } | null;
  current: { hp: number };
  statuses: { name: string }[];
};
async function tgt(): Promise<Unit> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.tgt as Unit;
}
const invisible = (u: Unit) => u.statuses.some((s) => s.name === "Invisible");

test("a failed dangerous-terrain check damages a Stealth Hardsuit pilot and disperses Invisible", async () => {
  // Build a roster pilot wearing a Stealth Hardsuit.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Wisp", "--name", "Hardsuit Pilot", "--json")).json!;
  expectOk(await gm("roster", "add-gear", "--pilot", pilot.pilotId, "--gear", "pg_stealth_hardsuit"));

  // Paint a kinetic dangerous cell at (1,0) and deploy the pilot on foot beside it at (0,0).
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--dangerous"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--on-foot", "--name", "Wisp", "--combatant-id", "tgt"));
  expect((await tgt()).kind).toBe("pilot");
  expectOk(await enc("place", "--combatant", "tgt", "--to", "0,0"));
  expectOk(await enc("edit-base", "--combatant", "tgt", "--max-hp", "30"));
  expectOk(await enc("set-hp", "--combatant", "tgt", "--hp", "30"));

  // 1. The pilot's turn: activate the Stealth Hardsuit (Quick action) and go Invisible.
  expectOk(await enc("activate-unit", "tgt"));
  expectOk(await enc("activate", "tgt", "pg_stealth_hardsuit:0"));

  // 2. Before the move: Invisible, on open ground.
  const before = await tgt();
  expect(invisible(before)).toBe(true);
  const hp2 = before.current.hp;

  // 3. Walk into the dangerous cell: the check fails, 5 kinetic lands, and Invisible disperses.
  expectOk(await enc("move", "--combatant", "tgt", "--to", "1,0"));
  const after = await tgt();
  expect(after.pos).toMatchObject({ x: 1, y: 0 });
  expect(hp2 - after.current.hp).toBe(5);
  expect(invisible(after)).toBe(false);
});
