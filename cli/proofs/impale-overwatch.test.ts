/**
 * Impale pauses for Overwatch over the `lvtt` command surface (`projects/landing-zone-full-automation.md`
 * Phase 4, Q7). Impale (Cataphract, Core p.297) has no "ignoring reactions" clause, and the
 * Cataphract's tactics say it "still provoke[s] reactions when [it] move[s]". Before Impale's walk the
 * room gathers the offers a move from the Cataphract's start cell would raise, and halts.
 *
 *   1. Take: Little Red Bus (Shotgun, Threat 3) stands 2 from the Prince. `activate prince Impale
 *      --toward 13,5` halts on LRB's Overwatch offer (exit 4) and nothing moves. LRB's Overwatch
 *      hits the Prince on his start cell, then the re-submitted `take` resolves Impale.
 *   2. Decline: the answer resolves Impale at once, and the decline holds for the rest of the
 *      Prince's turn: a later move from beside LRB is not offered to him again.
 *   3. Charge from the same start ignores reactions and never halts.
 *
 * Runs on the shipped core-rulebook sidecar as the GM. Dice: LRB's Overwatch draws a to-hit d20 (19,
 * a hit) and the Shotgun's 1d6 (4). Impale's walk ends beside nobody, so it draws nothing.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const IMPALE = "npcf_impale_cataphract:0";
const CHARGE = "npcf_charge_cataphract:0";
const OFFER = "move_checkpoint:overwatch:lrb";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

function enc(gm: Lvtt, id: string): Lvtt {
  return (...args) => gm("encounter", ...args, "--encounter", id);
}

async function stateOf(id: string): Promise<JsonRecord> {
  return JSON.parse(await Bun.file(join(world!.dir, "encounters", `${id}.json`)).text()).state;
}

/** The Prince (tier-1 Cataphract with Charge) at (5,5), LRB (an Everest with a Shotgun) 2 above him, the Prince's turn begun. */
async function board(gm: Lvtt, id: string): Promise<string> {
  const e = enc(gm, id);
  expectOk(await e("add", "--npc", "npcc_cataphract", "--feature", "npcf_charge_cataphract", "--name", "Prince", "--combatant-id", "prince"));
  expectOk(await e("place", "--combatant", "prince", "--to", "5,5"));
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "LRB", "--name", "Little Red Bus", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Little Red Bus", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await e("add", "--pilot", pilot, "--mech", "0", "--name", "Little Red Bus", "--combatant-id", "lrb"));
  expectOk(await e("place", "--combatant", "lrb", "--to", "5,3"));
  expectOk(await e("edit-base", "--combatant", "lrb", "--weapon", "mw_shotgun"));
  expectOk(await e("set-activation", "--side", "npc"));
  expectOk(await e("activate-unit", "prince"));
  const shotgun = ((await stateOf(id)).combatants.lrb.base.weapons as { id: string; instanceId?: string; name: string }[]).find((w) => w.name === "Shotgun");
  expect(shotgun).toBeDefined();
  return shotgun!.instanceId ?? shotgun!.id;
}

test("Impale halts for Little Red Bus's Overwatch; take shoots first, decline holds for the turn, Charge never halts", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [19, 4] });
  const gm = world.gm;

  // 1. Take.
  const E1 = "impale-take";
  const e1 = enc(gm, E1);
  const shotgun = await board(gm, E1);
  const hp = (await stateOf(E1)).combatants.prince.current.hp;
  const halt = expectNeedsDecision(await e1("activate", "prince", IMPALE, "--toward", "13,5", "--json")).json!;
  expect(halt.needsDecision).toMatchObject({ who: "lrb", promptId: OFFER, intent: { type: "request_activate", actor: "prince" } });
  expect((await stateOf(E1)).combatants.prince.pos).toMatchObject({ x: 5, y: 5 });

  expectOk(await e1("attack", "lrb", "prince", "--overwatch", "--weapon", shotgun));
  const shot = (await stateOf(E1)).combatants.prince;
  expect(shot.current.hp).toBeLessThan(hp);
  expect(shot.pos).toMatchObject({ x: 5, y: 5 });

  expectOk(await e1("activate", "prince", IMPALE, "--toward", "13,5", "--choice", `${OFFER}=take`));
  const after = (await stateOf(E1)).combatants.prince;
  expect(after.pos).toMatchObject({ x: 13, y: 5 });
  expect(after.current.affordanceState?.[IMPALE]?.discharged).toBeTruthy();

  // 2. Decline.
  const E2 = "impale-decline";
  const e2 = enc(gm, E2);
  await board(gm, E2);
  expectOk(await e2("activate", "prince", IMPALE, "--toward", "13,5", "--choice", `${OFFER}=decline`));
  const declined = await stateOf(E2);
  expect(declined.combatants.prince.pos).toMatchObject({ x: 13, y: 5 });
  expect(declined.combatants.lrb.current.hp).toBe((await stateOf(E1)).combatants.lrb.current.hp);
  expectOk(await e2("place", "--combatant", "prince", "--to", "5,4"));
  expectOk(await e2("move", "--combatant", "prince", "--to", "5,7"));
  expect((await stateOf(E2)).combatants.prince.pos).toMatchObject({ x: 5, y: 7 });

  // 3. Charge ignores reactions.
  const E3 = "charge-ignores";
  const e3 = enc(gm, E3);
  await board(gm, E3);
  expectOk(await e3("activate", "prince", CHARGE, "--toward", "13,5"));
  expect((await stateOf(E3)).combatants.prince.pos).toMatchObject({ x: 13, y: 5 });
});
