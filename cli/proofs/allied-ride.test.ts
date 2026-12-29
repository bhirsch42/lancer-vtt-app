/**
 * Allied MOUNT + DISMOUNT (`allied-mech-riding` Phases 2-3, Lancer Core p.70: "you can also MOUNT
 * or DISMOUNT willing allied mechs or vehicles. When you do so, move into the same space and then
 * move with them." / "when you DISMOUNT, you are placed in an adjacent space — if there are no
 * free spaces, you cannot DISMOUNT."). Ported from `cli/scripts/allied-ride.sh`.
 *
 * Ride is Jockey's sibling with the side gate inverted (same side required) and no contest: a
 * willing ally always attaches. Riding/Ridden pair up, the rider's position is assigned onto the
 * carrier's cell, and the Full action is spent. The carrier drags the rider when it moves; the
 * rider's own move off the cell detaches; `ride-dismount` lands the rider on a chosen adjacent
 * free cell for the Full action and zero movement, and is rejected when boxed in. Undo/redo
 * round-trip both batches.
 *
 * Each scene runs in its own encounter. No dice: neither Ride nor Ride-Dismount draws any.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;
let RIDER: string;
let SECOND: string;
let ALLY: string;

async function createPilot(callsign: string, name: string, level: number): Promise<string> {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", String(level)));
  return pilotId;
}

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
  RIDER = await createPilot("Rider", "On-Foot Rider", 2);
  SECOND = await createPilot("Second", "On-Foot Second", 0);
  // A stock Everest: the willing carrier.
  ALLY = await createPilot("Ally", "Ally Pilot", 0);
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", ALLY, "--name", "Ally Mech", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", ALLY, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));
});

afterEach(async () => {
  await world.down();
});

function enc(encounter: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", encounter);
}

async function show(e: ReturnType<typeof enc>): Promise<JsonRecord> {
  return expectOk(await e("show", "--json")).json!.state;
}

function has(state: JsonRecord, id: string, status: string): boolean {
  return (state.combatants[id].statuses ?? []).some((s: { name: string }) => s.name === status);
}

const sq = (x: number, y: number) => ({ grid: "square", x, y });

async function addRider(e: ReturnType<typeof enc>, id: string) {
  expectOk(await e("add", "--pilot", RIDER, "--on-foot", "--name", "Rider (foot)", "--combatant-id", id));
}
async function addAlly(e: ReturnType<typeof enc>, id: string) {
  expectOk(await e("add", "--pilot", ALLY, "--mech", "0", "--name", "Ally (mech)", "--combatant-id", id));
}
async function place(e: ReturnType<typeof enc>, id: string, to: string) {
  expectOk(await e("place", "--combatant", id, "--to", to));
}

/** A far-off hostile filler NPC that only exists to keep R5 cross-round alternation legal. */
async function addFiller(e: ReturnType<typeof enc>, id: string) {
  expectOk(await e("add", "--npc", "assault", "--tier", "1", "--name", "Filler", "--combatant-id", id));
  await place(e, id, "16,16");
}

/**
 * MOUNT, then cycle the whole round so the rider reopens a fresh full-budget turn: rider -> filler
 * -> ally -> end-round -> filler (R5, a pc acted last) -> rider.
 */
async function mountAndReopenRound(e: ReturnType<typeof enc>, { rider, ally, filler }: { rider: string; ally: string; filler: string }) {
  expectOk(await e("activate-unit", rider));
  expectOk(await e("ride", rider, ally));
  expectOk(await e("end-turn", rider));
  expectOk(await e("activate-unit", filler));
  expectOk(await e("end-turn", filler));
  expectOk(await e("activate-unit", ally));
  expectOk(await e("end-turn", ally));
  expectOk(await e("end-round"));
  expectOk(await e("activate-unit", filler));
  expectOk(await e("end-turn", filler));
  expectOk(await e("activate-unit", rider));
}

test("ride: mounting a willing adjacent ally co-locates, pairs Riding/Ridden, spends the Full action; undo/redo round-trip it", async () => {
  // Scene A: MOUNT.
  const a = enc("ride-mount");
  await addRider(a, "rider");
  await addAlly(a, "ally");
  await place(a, "rider", "0,0");
  await place(a, "ally", "1,0");
  expectOk(await a("activate-unit", "rider"));
  expectOk(await a("ride", "rider", "ally"));
  const sA = await show(a);
  expect(has(sA, "rider", "Riding")).toBe(true);
  expect(has(sA, "ally", "Ridden")).toBe(true);
  expect(sA.combatants.rider.pos).toEqual(sA.combatants.ally.pos);
  expect(sA.activation.turn.budget.actions).toBe(0);

  // Scene F: UNDO reverses markers + position + budget together; REDO re-applies all three.
  const f = enc("ride-undo");
  await addRider(f, "rider6");
  await addAlly(f, "ally6");
  await place(f, "rider6", "0,0");
  await place(f, "ally6", "1,0");
  expectOk(await f("activate-unit", "rider6"));
  const prior = (await show(f)).combatants.rider6.pos;
  expectOk(await f("ride", "rider6", "ally6"));
  const posBefore = (await show(f)).combatants.rider6.pos;

  expectOk(await f("undo"));
  const sUndo = await show(f);
  expect(has(sUndo, "rider6", "Riding")).toBe(false);
  expect(has(sUndo, "ally6", "Ridden")).toBe(false);
  expect(sUndo.combatants.rider6.pos).not.toEqual(posBefore);
  expect(sUndo.combatants.rider6.pos).toEqual(prior);
  expect(sUndo.activation.turn.budget.actions).toBe(2);

  expectOk(await f("redo"));
  const sRedo = await show(f);
  expect(has(sRedo, "rider6", "Riding")).toBe(true);
  expect(has(sRedo, "ally6", "Ridden")).toBe(true);
  expect(sRedo.combatants.rider6.pos).toEqual(posBefore);
  expect(sRedo.activation.turn.budget.actions).toBe(0);
});

test("ride: rejects a hostile mech, a non-adjacent target, a non-mech target, and a second rider", async () => {
  /** Reject `ride rider target`, and assert neither side changed and no action was spent. */
  async function expectRideRejected(e: ReturnType<typeof enc>, { rider, target }: { rider: string; target: string }, reason: string) {
    const before = await show(e);
    expectRejected(await e("ride", rider, target), reason);
    const after = await show(e);
    expect(has(after, rider, "Riding")).toBe(false);
    expect(has(after, target, "Ridden")).toBe(has(before, target, "Ridden"));
    expect(after.combatants[rider].pos).toEqual(before.combatants[rider].pos);
    expect(after.activation.turn.budget.actions).toBe(before.activation.turn.budget.actions);
    expect(after.activation.turn.budget.actions).toBe(2);
  }

  // Scene B: a hostile mech is `kind: "npc"`, which Ride's carrier-kind gate drops entirely.
  const b = enc("ride-hostile");
  await addRider(b, "rider2");
  expectOk(await b("add", "--npc", "assault", "--tier", "1", "--name", "Foe", "--combatant-id", "foe"));
  await place(b, "rider2", "0,0");
  await place(b, "foe", "1,0");
  expectOk(await b("activate-unit", "rider2"));
  await expectRideRejected(b, { rider: "rider2", target: "foe" }, "is not a mech");

  // Scene C: non-adjacent.
  const c = enc("ride-nonadj");
  await addRider(c, "rider3");
  await addAlly(c, "ally3");
  await place(c, "rider3", "0,0");
  await place(c, "ally3", "5,0");
  expectOk(await c("activate-unit", "rider3"));
  await expectRideRejected(c, { rider: "rider3", target: "ally3" }, "must be adjacent");

  // Scene D: an on-foot pilot can't be Ridden.
  const d = enc("ride-nonmech");
  await addRider(d, "rider4");
  expectOk(await d("add", "--pilot", SECOND, "--on-foot", "--name", "Second (foot)", "--combatant-id", "second4"));
  await place(d, "rider4", "0,0");
  await place(d, "second4", "1,0");
  expectOk(await d("activate-unit", "rider4"));
  await expectRideRejected(d, { rider: "rider4", target: "second4" }, "is not a mech");

  // Scene E: no stacking onto an already-Ridden carrier.
  const e = enc("ride-stack");
  await addRider(e, "rider5");
  expectOk(await e("add", "--pilot", SECOND, "--on-foot", "--name", "Second (foot)", "--combatant-id", "second5"));
  await addAlly(e, "ally5");
  await place(e, "rider5", "0,0");
  await place(e, "second5", "2,0");
  await place(e, "ally5", "1,0");
  expectOk(await e("activate-unit", "rider5"));
  expectOk(await e("ride", "rider5", "ally5"));
  expectOk(await e("end-turn", "rider5"));
  expectOk(await e("activate-unit", "second5"));
  await expectRideRejected(e, { rider: "second5", target: "ally5" }, "already has a rider");
  const sE = await show(e);
  expect(has(sE, "rider5", "Riding")).toBe(true);
  expect(sE.combatants.second5.pos).toEqual(sq(2, 0));
});

test("ride: the carrier drags its rider on a multi-hex move; the rider's own move off the cell detaches", async () => {
  // Scene G: CARRIER-DRAG.
  const g = enc("ride-drag");
  await addRider(g, "rider7");
  await addAlly(g, "ally7");
  await place(g, "rider7", "0,0");
  await place(g, "ally7", "1,0");
  expectOk(await g("activate-unit", "rider7"));
  expectOk(await g("ride", "rider7", "ally7"));
  expectOk(await g("end-turn", "rider7"));
  expectOk(await g("activate-unit", "ally7"));
  expectOk(await g("move", "--combatant", "ally7", "--to", "4,0"));
  const sG = await show(g);
  expect(sG.combatants.ally7.pos).toEqual(sq(4, 0));
  expect(sG.combatants.rider7.pos).toEqual(sG.combatants.ally7.pos);

  // Scene H: JUMP-OFF, same turn as MOUNT (Ride spends actions, not movement).
  const h = enc("ride-jumpoff");
  await addRider(h, "rider8");
  await addAlly(h, "ally8");
  await place(h, "rider8", "0,0");
  await place(h, "ally8", "1,0");
  expectOk(await h("activate-unit", "rider8"));
  expectOk(await h("ride", "rider8", "ally8"));
  expectOk(await h("move", "--combatant", "rider8", "--to", "2,0"));
  const sH = await show(h);
  expect(has(sH, "rider8", "Riding")).toBe(false);
  expect(has(sH, "ally8", "Ridden")).toBe(false);
  expect(sH.combatants.rider8.pos).not.toEqual(sH.combatants.ally8.pos);
  expect(sH.combatants.rider8.pos).toEqual(sq(2, 0));
});

test("ride-dismount: lands on an adjacent free cell for the Full action and zero movement; rejected when boxed in; undo/redo round-trip it", async () => {
  // Scene I: RIDE-DISMOUNT.
  const i = enc("ride-dismount");
  await addRider(i, "rider9");
  await addAlly(i, "ally9");
  await addFiller(i, "filler9");
  await place(i, "rider9", "0,0");
  await place(i, "ally9", "1,0");
  await mountAndReopenRound(i, { rider: "rider9", ally: "ally9", filler: "filler9" });
  const moveBefore = (await show(i)).activation.turn.budget.move;
  expectOk(await i("ride-dismount", "rider9", "--to", "2,0"));
  const sI = await show(i);
  expect(has(sI, "rider9", "Riding")).toBe(false);
  expect(has(sI, "ally9", "Ridden")).toBe(false);
  expect(sI.combatants.rider9.pos).toEqual(sq(2, 0));
  expect(sI.activation.turn.budget.actions).toBe(0);
  expect(sI.activation.turn.budget.move).toEqual(moveBefore);

  // Scene J: boxed in, every neighbour of the shared cell (5,5) occupied.
  const j = enc("ride-boxed");
  await addRider(j, "rider10");
  await addAlly(j, "ally10");
  await addFiller(j, "filler10");
  await place(j, "rider10", "4,5");
  await place(j, "ally10", "5,5");
  await mountAndReopenRound(j, { rider: "rider10", ally: "ally10", filler: "filler10" });
  const cells = ["4,4", "5,4", "6,4", "4,5", "6,5", "4,6", "5,6", "6,6"];
  for (const [n, cell] of cells.entries()) {
    expectOk(await j("add", "--pilot", SECOND, "--on-foot", "--name", `Blocker ${n}`, "--combatant-id", `blocker_j${n}`));
    await place(j, `blocker_j${n}`, cell);
  }
  const posBeforeJ = (await show(j)).combatants.rider10.pos;
  expectRejected(await j("ride-dismount", "rider10", "--to", "6,6"), "no free adjacent space");
  const sJ = await show(j);
  expect(has(sJ, "rider10", "Riding")).toBe(true);
  expect(has(sJ, "ally10", "Ridden")).toBe(true);
  expect(sJ.combatants.rider10.pos).toEqual(posBeforeJ);
  expect(sJ.combatants.rider10.pos).toEqual(sq(5, 5));
  expect(sJ.activation.turn.budget.actions).toBe(2);

  // Scene K: UNDO/REDO of the dismount's detach + move + budget.
  const k = enc("ride-dismount-undo");
  await addRider(k, "rider11");
  await addAlly(k, "ally11");
  await addFiller(k, "filler11");
  await place(k, "rider11", "0,0");
  await place(k, "ally11", "1,0");
  await mountAndReopenRound(k, { rider: "rider11", ally: "ally11", filler: "filler11" });
  const posBeforeK = (await show(k)).combatants.rider11.pos;
  expectOk(await k("ride-dismount", "rider11", "--to", "2,0"));

  expectOk(await k("undo"));
  const sUndo = await show(k);
  expect(has(sUndo, "rider11", "Riding")).toBe(true);
  expect(has(sUndo, "ally11", "Ridden")).toBe(true);
  expect(sUndo.combatants.rider11.pos).toEqual(posBeforeK);
  expect(sUndo.activation.turn.budget.actions).toBe(2);

  expectOk(await k("redo"));
  const sRedo = await show(k);
  expect(has(sRedo, "rider11", "Riding")).toBe(false);
  expect(has(sRedo, "ally11", "Ridden")).toBe(false);
  expect(sRedo.combatants.rider11.pos).toEqual(sq(2, 0));
  expect(sRedo.activation.turn.budget.actions).toBe(0);
});
