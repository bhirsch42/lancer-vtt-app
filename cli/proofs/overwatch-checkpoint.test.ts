/**
 * The built-in Overwatch OFFER-TO-FIRE (`reaction-interrupt-window` Phase 1 acceptance), riding
 * `haltable-movement`'s real pre-move checkpoint against the PRODUCTION `MOVE_CHECKPOINT_CONSUMERS`
 * (no synthetic injection): a real hostile NPC watcher with a real weapon threat range. Ported
 * from `cli/scripts/overwatch-checkpoint.sh`.
 *
 * RAW (act_overwatch, `decisions/0088`): a watcher within threat of a hostile's declared move
 * may fire a SKIRMISH at it "before they move". Each eligible watcher is offered take/decline;
 * "take" routes into the existing manual `--overwatch` attack against the still-unmoved mover,
 * and only then does the parked move re-submit and re-validate fresh.
 *
 *   1. DECLINE resolves the move in one shot: no attack, no dice, the mover moves.
 *   2. (next round, since a decline holds for the rest of the turn) An unanswered move HALTS
 *      (exit 4, mover not displaced). The real Overwatch attack lands while the mover is still
 *      at `from`; the re-submitted `take` then applies the move.
 *   3. (next round, the watcher's per-round cap refreshes) The mover's HP is shrunk to 1; a
 *      fresh move re-raises the offer, a second real Overwatch attack drops it to 0 (on-foot
 *      pilot: Down and Out), and the re-submitted `take` is REJECTED (`voluntaryMoveBar`).
 *
 * Dice: each real attack draws a to-hit d20 (19, a non-crit hit against Evasion 10) then one
 * 1d6 damage draw (6). The decline beat and the halts draw nothing.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "owcp";
const PROMPT_ID = "move_checkpoint:overwatch:watcher";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [19, 6, 19, 6], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

async function mover(): Promise<{ hp: number; pos: unknown; downAndOut: boolean }> {
  const c = (await state()).combatants.mover;
  return {
    hp: c.current.hp,
    pos: c.pos ?? null,
    downAndOut: (c.statuses ?? []).some((s: { name: string }) => s.name === "Down and Out"),
  };
}

const at = (x: number, y: number) => ({ grid: "square", x, y });

/** End the mover's and the watcher's turns, end the round, and start the mover's next turn. */
async function cycleRound() {
  expectOk(await enc("end-turn", "mover"));
  expectOk(await enc("activate-unit", "watcher"));
  expectOk(await enc("end-turn", "watcher"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "mover"));
}

test("overwatch checkpoint: decline passes, an unanswered move halts, take's attack lands before displacement, a downed mover's move is rejected", async () => {
  // The mover: an on-foot pilot (no structure track, so 0 HP is RAW's Down and Out). edit-base
  // --max-hp only raises the ceiling, so set-hp fills it up to 20.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Jane Doe", "--json")).json!;
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--on-foot", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0"));
  expectOk(await enc("edit-base", "--combatant", "mover", "--max-hp", "20"));
  expectOk(await enc("set-hp", "--combatant", "mover", "--hp", "20"));

  // The watcher: a real NPC (hostile by allegiance), adjacent, armed with a known weapon
  // (mw_assault_rifle: 1d6 Kinetic, Reliable 2, default Threat 1). The instance key is read
  // back off live state, never assumed from the compendium id.
  expectOk(
    await enc("add", "--npc", "assault", "--tier", "1", "--packs", join(world.dir, "packs"), "--name", "Watcher", "--combatant-id", "watcher"),
  );
  expectOk(await enc("move", "--combatant", "watcher", "--to", "1,0"));
  expectOk(await enc("edit-base", "--combatant", "watcher", "--weapon", "mw_assault_rifle"));
  const rifle = ((await state()).combatants.watcher.base.weapons ?? []).find((w: { name: string }) => w.name === "Assault Rifle");
  expect(rifle).toBeDefined();
  const wkey: string = rifle.instanceId ?? rifle.id;

  expectOk(await enc("activate-unit", "mover"));

  // BEAT 1: decline lets the move through untouched.
  expectOk(await enc("move", "--combatant", "mover", "--to", "2,0", "--choice", `${PROMPT_ID}=decline`));
  const beat1 = await mover();
  expect(beat1.pos).toEqual(at(2, 0));
  expect(beat1.hp).toBe(20);

  // The decline holds for the rest of the turn; cycle so the watcher is asked again.
  await cycleRound();

  // BEAT 2: an unanswered move halts and reports the pending decision; the mover is parked.
  const halt = expectNeedsDecision(await enc("move", "--combatant", "mover", "--to", "0,0", "--json"));
  expect(halt.json!.needsDecision).toMatchObject({ who: "watcher", promptId: PROMPT_ID, intent: { type: "request_move", to: at(0, 0) } });
  const halted = await mover();
  expect(halted.pos).toEqual(at(2, 0));

  // The watcher's real Overwatch attack lands while the mover is still at `from`.
  expectOk(await enc("attack", "watcher", "mover", "--overwatch", "--weapon", wkey));
  const shot = await mover();
  expect(shot.hp).toBeLessThan(halted.hp);
  expect(shot.hp).toBe(14); // d6=6, no armor
  expect(shot.pos).toEqual(at(2, 0));

  // The re-submitted take: the cap is spent, nothing re-raises, the mover finally displaces.
  expectOk(await enc("move", "--combatant", "mover", "--to", "0,0", "--choice", `${PROMPT_ID}=take`));
  expect((await mover()).pos).toEqual(at(0, 0));

  // A fresh round refreshes the watcher's per-round overwatch cap.
  await cycleRound();

  // BEAT 3: shrink the mover to 1 HP; a fresh move re-raises the offer.
  expectOk(await enc("edit-base", "--combatant", "mover", "--max-hp", "1"));
  const halt2 = expectNeedsDecision(await enc("move", "--combatant", "mover", "--to", "2,2", "--json"));
  expect(halt2.json!.needsDecision).toMatchObject({ who: "watcher", promptId: PROMPT_ID, intent: { type: "request_move", to: at(2, 2) } });
  expect((await mover()).pos).toEqual(at(0, 0));

  // The second real Overwatch attack downs the mover through its own resolution.
  expectOk(await enc("attack", "watcher", "mover", "--overwatch", "--weapon", wkey));
  const downed = await mover();
  expect(downed.hp).toBe(0);
  expect(downed.downAndOut).toBe(true);

  // The re-submitted take re-validates fresh and is REJECTED (exit 1, not a second halt).
  const reject = await enc("move", "--combatant", "mover", "--to", "2,2", "--choice", `${PROMPT_ID}=take`, "--json");
  expectRejected(reject, "cannot voluntarily move");
  expect((await mover()).pos).toEqual(downed.pos);
});
