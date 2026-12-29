/**
 * GRAPPLE DRAG over the `lvtt` command surface (grapple-drag-movement Phase 4, `decisions/0054`,
 * `decisions/0068`, Lancer Core p.69/p.78). Ported from `cli/scripts/grapple-drag.sh`.
 *
 * Grapple's movement half is hard-enforced, server-side:
 *  - A hit between unequal Sizes Immobilizes the smaller party, and its own move is rejected.
 *  - The dominant party's move drags its partner by the same displacement (the mirror), and when
 *    a wall blocks the mirror-ideal cell the partner clamps to the last legal cell short of it,
 *    staying adjacent.
 *  - Between equal Sizes, `grapple-contest` decides who drags whom; a repeat contest won by the
 *    other side flips dominance and reverses the drag direction.
 *  - `grapple-release` clears Grappled, Grapple Dominance and the partner-matched Immobilized on
 *    both parties.
 *
 * Two pairs: atk (Lancaster, Size 2) at (0,0) with def (Everest, Size 1) at (2,0), and c1/c2
 * (both Everest, Size 1) at (0,10)/(1,10).
 *
 * Dice, in draw order: atk->def grapple d20=18, c1->c2 grapple d20=18, contest 1 (c1 15 vs c2 5),
 * contest 2 (c2 18 vs c1 3). Moves, rejected moves and releases draw nothing.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "grapple-drag";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 18, 15, 5, 18, 3] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

type Status = { name: string; partner?: string };
type Combatant = { pos: { x: number; y: number }; statuses?: Status[] };

async function combatants(): Promise<Record<string, Combatant>> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

/** `c`'s cell, without the grid tag the pos record also carries. */
function xy(cs: Record<string, Combatant>, c: string): { x: number; y: number } {
  const { x, y } = cs[c]!.pos;
  return { x, y };
}

/** Does `c` carry a status named `name`, partner-stamped `partner` when given? */
function has(c: Combatant | undefined, name: string, partner?: string): boolean {
  return (c?.statuses ?? []).some((s) => s.name === name && (partner === undefined || s.partner === partner));
}

type MechPilot = { callsign: string; name: string; mechName: string; frame: string; license?: string };

async function pilotWithMech({ callsign, name, mechName, frame, license }: MechPilot) {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!.pilotId;
  if (license) {
    expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", "2"));
    expectOk(await gm("roster", "set-license", "--pilot", pilotId, "--license", license, "--rank", "2"));
  }
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", mechName, "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", frame));
  return pilotId as string;
}

async function deploy({ pilotId, name, id, to }: { pilotId: string; name: string; id: string; to: string }) {
  expectOk(await enc("add", "--pilot", pilotId, "--mech", "0", "--name", name, "--combatant-id", id));
  expectOk(await enc("place", "--combatant", id, "--to", to));
}

test("grapple drag: Immobilized smaller party, mirror + obstacle clamp, same-Size contest flip, release clears both", async () => {
  // atk's pilot levels to 2 and earns the rank-2 IPS-N Lancaster license first.
  const everest = "mf_standard_pattern_i_everest";
  const ap = await pilotWithMech({ callsign: "Anchor", name: "Big Rig", mechName: "Anchor", frame: "mf_lancaster", license: "lancaster" });
  const dp = await pilotWithMech({ callsign: "Slip", name: "Small Fry", mechName: "Wriggler", frame: everest });
  const c1p = await pilotWithMech({ callsign: "Cinch", name: "Cinch", mechName: "Cinch-Mech", frame: everest });
  const c2p = await pilotWithMech({ callsign: "Clamp", name: "Clamp", mechName: "Clamp-Mech", frame: everest });

  await deploy({ pilotId: ap, name: "Atk", id: "atk", to: "0,0" });
  await deploy({ pilotId: dp, name: "Def", id: "def", to: "2,0" });
  await deploy({ pilotId: c1p, name: "C1", id: "c1", to: "0,10" });
  await deploy({ pilotId: c2p, name: "C2", id: "c2", to: "1,10" });

  // 1 — unequal-Size grapple: size-derived dominance, def Immobilized, atk not.
  expectOk(await enc("attack", "atk", "def", "--weapon", "act_grapple"));
  let cs = await combatants();
  expect(has(cs.atk, "Grappled", "def") && has(cs.def, "Grappled", "atk")).toBe(true);
  expect(has(cs.def, "Immobilized", "atk")).toBe(true);
  expect(has(cs.atk, "Immobilized")).toBe(false);

  // 1a — def's own move is rejected, and def stays put.
  expectOk(await enc("activate-unit", "def"));
  expectRejected(await enc("move", "--combatant", "def", "--to", "2,5"), "Immobilized");
  cs = await combatants();
  expect(xy(cs, "def")).toEqual({ x: 2, y: 0 });
  expectOk(await enc("end-turn", "def"));

  // 2 — atk moves (0,0)->(3,0); def mirrors (+3,0) to (5,0).
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "3,0"));
  cs = await combatants();
  expect(xy(cs, "atk")).toEqual({ x: 3, y: 0 });
  expect(xy(cs, "def")).toEqual({ x: 5, y: 0 });
  expect(has(cs.def, "Grappled", "atk")).toBe(true);

  // 3 — wall at def's mirror-ideal (5,3); atk moves (3,0)->(3,3); def clamps to (5,2).
  expectOk(await enc("terrain", "set", "--cell", "5,3", "--solid"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "3,3"));
  cs = await combatants();
  expect(xy(cs, "atk")).toEqual({ x: 3, y: 3 });
  expect(xy(cs, "def")).toEqual({ x: 5, y: 2 });
  expect(has(cs.def, "Grappled", "atk")).toBe(true);
  expectOk(await enc("end-turn", "atk"));

  // 4 — same-Size grapple: both Grappled, neither Immobilized before a contest.
  expectOk(await enc("attack", "c1", "c2", "--weapon", "act_grapple"));
  cs = await combatants();
  expect(has(cs.c1, "Grappled", "c2") && has(cs.c2, "Grappled", "c1")).toBe(true);
  expect(has(cs.c1, "Immobilized") || has(cs.c2, "Immobilized")).toBe(false);

  // 4a — contest 1: c1 (15) beats c2 (5); c1 dominant, c2 Immobilized.
  expectOk(await enc("activate-unit", "c1"));
  expectOk(await enc("grapple-contest", "c1"));
  cs = await combatants();
  expect(has(cs.c1, "Grapple Dominance", "c2")).toBe(true);
  expect(has(cs.c2, "Immobilized", "c1")).toBe(true);
  expect(has(cs.c1, "Immobilized")).toBe(false);

  // 4b — c1 moves (0,10)->(3,10); c2 mirrors to (4,10).
  expectOk(await enc("move", "--combatant", "c1", "--to", "3,10"));
  cs = await combatants();
  expect(xy(cs, "c1")).toEqual({ x: 3, y: 10 });
  expect(xy(cs, "c2")).toEqual({ x: 4, y: 10 });
  expectOk(await enc("end-turn", "c1"));

  // 4c — contest 2: c2 (18) beats c1 (3); dominance flips.
  expectOk(await enc("activate-unit", "c2"));
  expectOk(await enc("grapple-contest", "c2"));
  cs = await combatants();
  expect(has(cs.c2, "Grapple Dominance", "c1")).toBe(true);
  expect(has(cs.c1, "Immobilized", "c2")).toBe(true);
  expect(has(cs.c2, "Immobilized")).toBe(false);
  expect(has(cs.c1, "Grapple Dominance")).toBe(false);

  // 4d — c2 moves (4,10)->(4,13); c1 mirrors to (3,13): the drag reversed.
  expectOk(await enc("move", "--combatant", "c2", "--to", "4,13"));
  cs = await combatants();
  expect(xy(cs, "c2")).toEqual({ x: 4, y: 13 });
  expect(xy(cs, "c1")).toEqual({ x: 3, y: 13 });
  expectOk(await enc("end-turn", "c2"));

  // 5 — c1 releases: Grappled, Grapple Dominance and Immobilized clear on both.
  expectOk(await enc("grapple-release", "c1"));
  cs = await combatants();
  // Both still on the board, so the absences below are about their statuses, not a missing record.
  expect(xy(cs, "c1")).toEqual({ x: 3, y: 13 });
  expect(xy(cs, "c2")).toEqual({ x: 4, y: 13 });
  expect(has(cs.c1, "Grappled") || has(cs.c2, "Grappled")).toBe(false);
  expect(has(cs.c1, "Grapple Dominance") || has(cs.c2, "Grapple Dominance")).toBe(false);
  expect(has(cs.c1, "Immobilized") || has(cs.c2, "Immobilized")).toBe(false);
});

/**
 * `projects/grapple-move-feel.md` Defects 1–3, against a hostile partner (an ally never obstructs,
 * so the first test's all-PC pairs can't show them). A Size 2 Lancaster pushes a Size 1 Assault one
 * cell, passes over it, and is refused a push into a wall; a Berserker that won the same-Size
 * contest pushes Lrb; and an undone release leaves a grapple that still drags.
 *
 * Dice, in draw order: big->ast grapple d20=18, ber->lrb grapple d20=18, contest (ber 18 vs lrb 3).
 */
test("grapple-move-feel: push, pass over, a walled push refused, a same-Size push, and an undone release that still drags", async () => {
  await world.down();
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [18, 18, 18, 3] });
  gm = world.gm;
  const big = await pilotWithMech({ callsign: "Anchor", name: "Big Rig", mechName: "Anchor", frame: "mf_lancaster", license: "lancaster" });
  const lrb = await pilotWithMech({ callsign: "Bus", name: "Brin", mechName: "Little Red Bus", frame: "mf_standard_pattern_i_everest" });
  await deploy({ pilotId: big, name: "Big", id: "big", to: "4,4" });
  await deploy({ pilotId: lrb, name: "Lrb", id: "lrb", to: "3,12" });
  for (const [npc, id, to] of [["npcc_assault", "ast", "6,4"], ["npcc_berserker", "ber", "4,12"]] as const) {
    expectOk(await enc("add", "--npc", npc, "--name", id, "--combatant-id", id));
    expectOk(await enc("place", "--combatant", id, "--to", to));
  }

  expectOk(await enc("attack", "big", "ast", "--weapon", "act_grapple"));
  expectOk(await enc("attack", "ber", "lrb", "--weapon", "act_grapple"));
  expectOk(await enc("set-activation", "--side", "pc"));
  expectOk(await enc("activate-unit", "big"));

  // Push: big steps one cell into ast, which mirrors one cell on. The forecast says so first.
  expect(expectOk(await enc("forecast-move", "--combatant", "big", "--to", "5,4")).stdout).toContain("Drags ast along");
  expectOk(await enc("move", "--combatant", "big", "--to", "5,4"));
  let cs = await combatants();
  expect([xy(cs, "big"), xy(cs, "ast")]).toEqual([{ x: 5, y: 4 }, { x: 7, y: 4 }]);

  // Pass over: big (5..6) moves to (8,4), over ast at (7,4), which mirrors to (10,4).
  expectOk(await enc("move", "--combatant", "big", "--to", "8,4"));
  cs = await combatants();
  expect([xy(cs, "big"), xy(cs, "ast")]).toEqual([{ x: 8, y: 4 }, { x: 10, y: 4 }]);

  // A push whose mirrored cell is walled is refused, and nothing moves.
  expectOk(await enc("terrain", "set", "--cell", "11,4", "--solid"));
  expectRejected(await enc("move", "--combatant", "big", "--to", "9,4"), "cannot reach");
  cs = await combatants();
  expect([xy(cs, "big"), xy(cs, "ast")]).toEqual([{ x: 8, y: 4 }, { x: 10, y: 4 }]);
  expectOk(await enc("end-turn", "big"));

  // Same Size: ber wins the contest, then pushes lrb west.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "ber"));
  expectOk(await enc("grapple-contest", "ber"));
  expectOk(await enc("move", "--combatant", "ber", "--to", "3,12"));
  cs = await combatants();
  expect([xy(cs, "ber"), xy(cs, "lrb")]).toEqual([{ x: 3, y: 12 }, { x: 2, y: 12 }]);

  // Release, then undo it: the restored grapple still names its partner, so ber's next move drags lrb.
  expectOk(await enc("grapple-release", "ber"));
  expectOk(await enc("undo"));
  cs = await combatants();
  expect(has(cs.ber, "Grappled", "lrb") && has(cs.lrb, "Grappled", "ber")).toBe(true);
  expect(has(cs.lrb, "Immobilized", "ber")).toBe(true);
  expectOk(await enc("move", "--combatant", "ber", "--to", "3,14"));
  cs = await combatants();
  expect([xy(cs, "ber"), xy(cs, "lrb")]).toEqual([{ x: 3, y: 14 }, { x: 2, y: 14 }]);

  // The GM relocates ast away from big: the grapple ends. The drags and the end each post a feed card.
  expectOk(await enc("place", "--combatant", "ast", "--to", "15,4"));
  cs = await combatants();
  expect(has(cs.ast, "Grappled") || has(cs.big, "Grappled")).toBe(false);
  const feed = (expectOk(await gm("chat", "tail", "--json")).json!.feed as { text: string }[]).map((e) => e.text);
  expect(feed.filter((t) => t === "combat resolution — grapple_drag").length).toBe(4);
  expect(feed.filter((t) => t === "combat resolution — grapple_end").length).toBe(1);
});
