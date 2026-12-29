/**
 * A PLAYER drives a HOSTILE NPC's whole turn, in a real NPC phase, entirely through `lvtt`
 * (`projects/unit-control-assignment.md` G.2.2, `decisions/0179`). Ported from
 * `cli/scripts/granted-npc-turn.sh`.
 *
 * The claim is G-D8: activation needs no engine change, because the fold, the gates,
 * `perUnitState`'s ready-in-the-NPC-phase, entitlement and sender attribution all read the
 * co-controller list already. `control-grant` proved the gate moves; this proves the turn runs:
 * activate, move, attack, end turn, every step issued by a slot that owns nothing.
 *
 *  - The unit is a genuine hostile NPC spawned from the world packs (`add --npc`). Its owner of
 *    record stays the GM and its allegiance stays "npc" after every mutation, so a grant that
 *    quietly re-homed the unit can't pass this for the wrong reason.
 *  - bob (a real player credential, granted nothing) issues the identical command at every
 *    step, so "alice can drive it" can't be a unit unlocked to every player.
 *  - A mid-turn `revoke --control-only` takes the drive away while the unit is acting, and the
 *    visibility grant survives it (ruling point 6: the two axes are independent).
 *
 * Not covered here: the cross-actor Brace fan-out (who a prompt was delivered to), which
 * `backend/src/grantedNpcTurn.integration.test.ts` owns. The hostile fires at an allied NPC
 * (`grunt`), which cannot Brace, so the attack resolves in one pass. The attack asserts the
 * action budget decreased, not that damage landed: real dice miss.
 *
 * A denied COMMAND (`activate-unit`, `end-turn`) comes back as a permission rejection. A denied
 * INTENT (`move`, `attack`) is logged and dropped by `EncounterRoom.handle` without a rejection
 * frame, so its exit code proves nothing and the unchanged state is the whole assertion.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type LvttResult, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "granted-npc-turn";

let world: ProofWorld;
let gm: Lvtt;
let alice: Lvtt;
let bob: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    playerSlots: ["alice", "bob"],
    worldName: "Granted NPC Turn Proof World",
    packs: [NPC_PACK_FIXTURE],
  });
  gm = world.gm;
  alice = world.as("alice");
  bob = world.as("bob");
});

afterEach(async () => {
  await world.down();
});

function enc(who: Lvtt, ...args: string[]): Promise<LvttResult> {
  return who("encounter", ...args, "--encounter", ENC);
}

/** The authoritative facts every step asserts on, off one fresh GM snapshot. */
async function readAll() {
  const s = expectOk(await enc(gm, "show", "--json")).json!.state;
  const h = s.combatants.hostile;
  const turn = s.activation.turn;
  return {
    ctrl: h.coControllerSlotIds ?? [],
    eyes: h.visibilityGrantSlotIds ?? [],
    owner: h.controllerSlotId ?? null,
    side: h.base.allegiance,
    activeSide: s.activation.activeSide,
    phase: turn.phase,
    actor: turn.phase === "acting" ? turn.actor : "-",
    actions: turn.phase === "acting" ? (turn.budget?.actions ?? "-") : "-",
    pos: h.pos ?? null,
    activated: s.activation.activated,
  };
}

/** A grant must never be a re-home in disguise: owner stays the GM (null), side stays npc. */
function expectNotARehome(f: { owner: unknown; side: unknown }) {
  expect({ owner: f.owner, side: f.side }).toEqual({ owner: null, side: "npc" });
}

/** A denied command: exit 1, `<verb> denied (not controller)`, `rejected: true`, `category: "permission"`. */
function expectDenied(r: LvttResult, verb: string) {
  expectRejected(r, `${verb} denied (not controller)`);
  expect(r.json?.rejected).toBe(true);
  expect(r.json?.category).toBe("permission");
}

test("granted-npc-turn: a granted player activates, moves, fires and ends a hostile NPC's turn; an ungranted one is refused; a mid-turn revoke bites", async () => {
  const packs = join(world.dir, "packs");

  // 1. Deploy a real hostile NPC, plus an allied NPC on the PC side for it to shoot at.
  expectOk(await enc(gm, "add", "--npc", "ace", "--tier", "1", "--packs", packs, "--name", "Hostile Ace", "--combatant-id", "hostile"));
  expectOk(await enc(gm, "add", "--npc", "ace", "--tier", "1", "--packs", packs, "--name", "Allied Scout", "--combatant-id", "grunt"));
  // The ally sits in the PC bucket (Core p.280) and stays GM-owned.
  expectOk(await enc(gm, "set-controller", "grunt", "--gm", "--side", "pc"));
  // GM placement, so alice's step-6 move is a real in-budget move with a `from`.
  expectOk(await enc(gm, "place", "--combatant", "hostile", "--to", "0,0"));
  expectOk(await enc(gm, "place", "--combatant", "grunt", "--to", "2,0"));
  let f = await readAll();
  expectNotARehome(f);
  expect({ ctrl: f.ctrl, eyes: f.eyes }).toEqual({ ctrl: [], eyes: [] });

  // 2. The grant, no flags: control and visibility.
  expectOk(await enc(gm, "grant", "hostile", "--slot", "alice"));
  f = await readAll();
  expectNotARehome(f);
  expect({ ctrl: f.ctrl, eyes: f.eyes }).toEqual({ ctrl: ["alice"], eyes: ["alice"] });

  // 3. Open the NPC phase, deliberately without --activating (which would bypass activation).
  expectOk(await enc(gm, "set-activation", "--side", "npc"));
  f = await readAll();
  expect({ activeSide: f.activeSide, phase: f.phase }).toEqual({ activeSide: "npc", phase: "idle" });

  // 4. bob (granted nothing) tries to activate it.
  expectDenied(await enc(bob, "activate-unit", "hostile", "--json"), "activate_unit");
  f = await readAll();
  expect(f.phase).toBe("idle");

  // 5. Alice activates it.
  expect(expectOk(await enc(alice, "activate-unit", "hostile", "--json")).json!.ok).toBe(true);
  f = await readAll();
  expectNotARehome(f);
  expect({ phase: f.phase, actor: f.actor }).toEqual({ phase: "acting", actor: "hostile" });

  // 6. Movement: bob's intent is dropped (state is the verdict); alice moves it.
  const posBefore = f.pos;
  await enc(bob, "move", "--combatant", "hostile", "--to", "1,0", "--json");
  f = await readAll();
  expect(f.pos).toEqual(posBefore);
  expectOk(await enc(alice, "move", "--combatant", "hostile", "--to", "1,0"));
  f = await readAll();
  expectNotARehome(f);
  expect(f.pos).not.toEqual(posBefore);

  // 7. The attack: bob's is dropped; alice's spends the unit's action budget.
  const actionsBefore = f.actions;
  await enc(bob, "attack", "hostile", "grunt", "--json");
  f = await readAll();
  expect(f.actions).toBe(actionsBefore);
  expect(expectOk(await enc(alice, "attack", "hostile", "grunt", "--json")).json!.ok).toBe(true);
  f = await readAll();
  expectNotARehome(f);
  expect(typeof actionsBefore).toBe("number");
  expect(typeof f.actions).toBe("number");
  expect(f.actions).toBeLessThan(actionsBefore);

  // 8. bob can't end the turn.
  expectDenied(await enc(bob, "end-turn", "hostile", "--json"), "end_turn");
  f = await readAll();
  expect({ phase: f.phase, actor: f.actor }).toEqual({ phase: "acting", actor: "hostile" });

  // 9. Mid-turn revoke of control only; visibility survives, and alice is now refused.
  expectOk(await enc(gm, "revoke", "hostile", "--slot", "alice", "--control-only"));
  f = await readAll();
  expectNotARehome(f);
  expect({ ctrl: f.ctrl, eyes: f.eyes }).toEqual({ ctrl: [], eyes: ["alice"] });
  expectDenied(await enc(alice, "end-turn", "hostile", "--json"), "end_turn");
  f = await readAll();
  expect({ phase: f.phase, actor: f.actor }).toEqual({ phase: "acting", actor: "hostile" });

  // 10. Re-grant control only, and alice finishes the turn she started.
  expectOk(await enc(gm, "grant", "hostile", "--slot", "alice", "--control-only"));
  f = await readAll();
  expect(f.ctrl).toEqual(["alice"]);
  expect(expectOk(await enc(alice, "end-turn", "hostile", "--json")).json!.ok).toBe(true);
  f = await readAll();
  expectNotARehome(f);
  expect({ phase: f.phase, activated: f.activated }).toEqual({ phase: "idle", activated: ["hostile"] });
});
