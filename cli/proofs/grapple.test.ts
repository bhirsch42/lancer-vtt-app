/**
 * GRAPPLE over the `lvtt` command surface (grapple-action Phase 2, Lancer Core p.72,
 * `decisions/0054`): the bind and all three RAW ending conditions. Ported from
 * `cli/scripts/grapple.sh`.
 *
 *  - GRAPPLE (hit): both parties Grappled, mutually partner-stamped, plus a real Engaged on both.
 *    No Size gate and no weapon damage (the `act_ram` shape minus damage).
 *  - BREAK, a loss: the defender's contested-HULL Quick action loses and the grapple persists.
 *  - BREAK, a win: the defender wins and Grappled clears on both.
 *  - RELEASE: the defender's release is rejected (only the initiator may release); the attacker's
 *    release clears both as a free action, with no roll.
 *  - WALK-AWAY: the attacker moves out of adjacency and the post-move recomputer clears both.
 *
 * HULL: atk=0, def=2, deliberately mismatched so the higher-hull side loses the first break. Both
 * pilots stay LL0, where the HASE budget is 2 (RAW p.19); don't "restore" the old 1/3.
 *
 * Dice, in draw order (verbatim from the script):
 *   A  to-hit 18 (one d20; not yet Engaged)
 *   B  break loss: def 3+2=5 vs atk 15+0=15
 *   C  break win:  def 15+2=17 vs atk 5+0=5
 *   D  re-grapple to-hit 18 (Engaged's -1 is ranged-only, so a melee re-attack draws no d6)
 *   (release: no dice)
 *   E  re-grapple to-hit 18
 *   (walk-away: a move draws nothing)
 * The stream is exactly used up, so a release or move that drew a die would exhaust it and fail
 * E's attack: the implicit "no roll" assertion.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "grapple";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 3, 15, 15, 5, 18, 18] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

type Status = { name: string; partner?: string };

async function statuses(id: string): Promise<Status[]> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return state.combatants[id].statuses ?? [];
}

const grappled = (s: Status[]) => s.some((x) => x.name === "Grappled");

async function buildPilot({ callsign, name, hull, mechName }: { callsign: string; name: string; hull: number; mechName: string }): Promise<string> {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-skill", "--pilot", pilotId, "--skill", "hull", "--value", String(hull)));
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", mechName, "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));
  return pilotId;
}

test("grapple: mutual bind, break loss persists, break win clears, attacker-only free release, walk-away clears", async () => {
  const atk = await buildPilot({ callsign: "Grip", name: "Jane Doe", hull: 0, mechName: "Anchor" });
  const def = await buildPilot({ callsign: "Slip", name: "John Roe", hull: 2, mechName: "Wriggler" });

  // atk @ (0,0), def one cell east @ (1,0): adjacent, inside Grapple's threat-1 reach.
  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Atk", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Def", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "1,0"));

  // A. GRAPPLE (hit): both bound, Grappled partner-stamped both ways, Engaged on both.
  const a = expectOk(await enc("attack", "atk", "def", "--weapon", "act_grapple", "--json")).json!;
  const aAtk: Status[] = a.state.combatants.atk.statuses;
  const aDef: Status[] = a.state.combatants.def.statuses;
  expect(aAtk).toContainEqual(expect.objectContaining({ name: "Grappled", partner: "def" }));
  expect(aDef).toContainEqual(expect.objectContaining({ name: "Grappled", partner: "atk" }));
  expect(aAtk.map((s) => s.name)).toContain("Engaged");
  expect(aDef.map((s) => s.name)).toContain("Engaged");

  // Break Grapple is a Quick action, legal only on def's own turn; B and C fit one activation.
  expectOk(await enc("activate-unit", "def"));

  // B. BREAK, a loss: the grapple persists on both.
  const b = expectOk(await enc("grapple-break", "def", "--json")).json!;
  expect(b.won).toBe(false);
  expect(b.cleared).toBe(false);
  expect(grappled(await statuses("atk"))).toBe(true);
  expect(grappled(await statuses("def"))).toBe(true);

  // C. BREAK, a win: Grappled clears on both.
  const c = expectOk(await enc("grapple-break", "def", "--json")).json!;
  expect(c.won).toBe(true);
  expect(c.cleared).toBe(true);
  expect(grappled(await statuses("atk"))).toBe(false);
  expect(grappled(await statuses("def"))).toBe(false);

  // Back to an idle board so atk's re-Grapples aren't gated by def's turn.
  expectOk(await enc("end-turn", "def"));

  // D. Re-grapple, then the defender's release is rejected and the attacker's clears both.
  expectOk(await enc("attack", "atk", "def", "--weapon", "act_grapple"));
  expectRejected(await enc("grapple-release", "def"), "did not initiate");
  expect(await statuses("atk")).toContainEqual(expect.objectContaining({ name: "Grappled", partner: "def" }));
  expect(await statuses("def")).toContainEqual(expect.objectContaining({ name: "Grappled", partner: "atk" }));
  expectOk(await enc("grapple-release", "atk"));
  expect(grappled(await statuses("atk"))).toBe(false);
  expect(grappled(await statuses("def"))).toBe(false);

  // E. Re-grapple, then atk walks out of adjacency; the recomputer clears both.
  expectOk(await enc("attack", "atk", "def", "--weapon", "act_grapple"));
  expect(grappled(await statuses("def"))).toBe(true);
  expect(grappled(await statuses("atk"))).toBe(true);
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,4"));
  const moved = expectOk(await enc("show", "--json")).json!.state.combatants.atk;
  expect(moved.pos).toMatchObject({ x: 0, y: 4 });
  expect(grappled(moved.statuses ?? [])).toBe(false);
  expect(grappled(await statuses("def"))).toBe(false);
});
