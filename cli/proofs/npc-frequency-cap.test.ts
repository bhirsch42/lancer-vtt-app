/**
 * An NPC action's RAW `1/round` (`npc-frequency-caps` Phase 1) over the `lvtt encounter` surface.
 *
 * An Elite Ace (`--template elite`, two turns a round) with its optional Strafe (Quick, 1/round, Core
 * p.295) flies once on its first turn. On its second turn in the same round `activate` exits 1 with
 * the round-cap reason and leaves the Ace where it landed; after `end-round` the next Strafe is
 * accepted. A one-activation Ace would never reach the cap: its once-per-turn walls refuse first.
 *
 * The world stages the core-rulebook sidecar (Strafe's shipped entry) with the NPC pack it resolves
 * against. Everything runs as the GM; Strafe draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-frequency-cap";
const STRAFE = "npcf_strafe_ace:0";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function ace(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.ace;
}

test("an Elite Ace's second Strafe in a round is refused and changes nothing; the next round's is accepted", async () => {
  const added = expectOk(
    await enc("add", "--npc", "ace", "--tier", "1", "--template", "elite", "--feature", "npcf_strafe_ace", "--name", "Elite Ace", "--combatant-id", "ace", "--json"),
  ).json!;
  expect(added.added.base.extraActivations).toBe(1);
  expectOk(await enc("place", "--combatant", "ace", "--to", "0,0"));
  expectOk(await enc("set-activation", "--side", "npc"));

  // Turn 1: Strafe flies the Ace off its start cell.
  expectOk(await enc("activate-unit", "ace"));
  expectOk(await enc("activate", "ace", STRAFE, "--toward", "20,0"));
  const landed = (await ace()).pos;
  expect(landed).not.toMatchObject({ x: 0, y: 0 });
  expectOk(await enc("end-turn", "ace"));

  // Turn 2, same round: refused on the round cap, nothing moves.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "ace"));
  const before = await ace();
  expectRejected(await enc("activate", "ace", STRAFE, "--toward", "0,0"), "already used this action this round");
  const after = await ace();
  expect(after.pos).toEqual(landed);
  expect(after.current).toEqual(before.current);
  expectOk(await enc("end-turn", "ace"));

  // Round 2: the cap has reset.
  expectOk(await enc("end-round"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "ace"));
  expectOk(await enc("activate", "ace", STRAFE, "--toward", "0,0"));
  expect((await ace()).pos).not.toEqual(landed);
});
