/**
 * Personal Shield (`t_black_thumb` rank 1, Long Rim) nullifies NON-attack damage through the real
 * server (`projects/pack-entry-rules-fixes.md` 2.C1). RAW: "The next time your pilot would take
 * damage, reduce that damage to 0, then the shield disperses." An on-foot pilot carrying the status
 * takes 0 from the first GM-adjudicated hit or failed burn tick and loses the shield.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "shield";
const SHIELD = "Personal Shield";

let world: ProofWorld;
let gm: Lvtt;

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

type Unit = { current: { hp: number; burn?: number }; statuses: { name: string }[] };
async function pilot(): Promise<Unit> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.p as Unit;
}
const shielded = (u: Unit) => u.statuses.some((s) => s.name === SHIELD);

/** An on-foot pilot `p`, carrying Personal Shield. */
async function field(): Promise<void> {
  const created = expectOk(await gm("roster", "create-pilot", "--callsign", "Blue Fox", "--name", "Aleera Nydan", "--json")).json!;
  expectOk(await enc("add", "--pilot", created.pilotId, "--on-foot", "--combatant-id", "p"));
  expectOk(await enc("status", "add", "--combatant", "p", "--status", SHIELD));
  expect(shielded(await pilot())).toBe(true);
}

test("GM damage: the first hit deals 0 and disperses the shield; the second deals full", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
  await field();
  const hp = (await pilot()).current.hp;

  expectOk(await enc("damage", "p", "--amount", "2", "--type", "kinetic", "--ap"));
  const first = await pilot();
  expect(first.current.hp).toBe(hp);
  expect(shielded(first)).toBe(false);

  expectOk(await enc("damage", "p", "--amount", "2", "--type", "kinetic", "--ap"));
  expect((await pilot()).current.hp).toBe(hp - 2);
});

// The "next tick deals full" leg is `black-thumb.1.test.ts`'s: a lone PC cannot open a second turn
// here (round 2 opens on the NPC side), and the GM-damage test above already proves the spend.
test("burn tick: a failed ENGINEERING check deals 0 and disperses the shield", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [1] });
  gm = world.gm;
  await field();
  expectOk(await enc("set-burn", "--combatant", "p", "--burn", "2"));
  const hp = (await pilot()).current.hp;

  expectOk(await enc("activate-unit", "p"));
  expectOk(await enc("end-turn", "p"));
  const first = await pilot();
  expect(first.current.burn).toBe(2); // the check failed: the mark persists
  expect(first.current.hp).toBe(hp);
  expect(shielded(first)).toBe(false);
});
