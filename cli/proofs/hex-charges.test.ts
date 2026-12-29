/**
 * A THROWN HEX CHARGE RESOLVES ITS AREA ENTIRELY THROUGH THE DATA PATH (area-effects v1 acceptance,
 * the `for_each` North Star). Ported from `cli/scripts/hex-charges.sh`.
 *
 * `ms_pattern_b_hex_charges:0` is a `for_each` over a `disk` Blast 1 at the thrown site,
 * `select: character`. The spatial-query seam enumerates the characters the blast covers (id-order),
 * each `force_save`s AGILITY, and a fail lands the rolled 1d6 explosive in full. The `for_each` atom
 * vanishes into flat per-target grounded steps, so undo reverses the whole blast and a fresh room with
 * the same dice reproduces it (the enumerated set is baked into the recorded steps, D4).
 *
 * Scene: a PC-side Everest thrower at (0,3), outside its own blast but within throw reach; three
 * real NPC grunts, e1@(0,0) on the site, e2@(1,0) inside Blast 1, e3@(5,0) outside.
 *
 * The `:0` offset is load-bearing: `:1` is the Explosive Mine `deploy_mine` clause (`hex-mine`), and a
 * bare entry id resolves that one and fails on the occupied site.
 *
 * No narration is asserted: `encounter activate` prints its own line, not the narrator's. The thrown
 * charge's narrated story is pinned off a real capture (`headless.fixtures.ts` `hex_charges_throw`).
 *
 * Dice (verbatim): per covered grunt in id-order a save d20 then a damage d6. e1: 1 (fail) → 6;
 * e2: 1 (fail) → 6. Each grunt's Armor 1 takes 1 off (BC-019), so each loses 5. The stream
 * repeats for the replay room.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [1, 6, 1, 6, 1, 6, 1, 6], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type Hp = { e1: number; e2: number; e3: number };

function hpOf(state: Record<string, any>): Hp {
  const hp = (id: string) => state.combatants[id].current.hp as number;
  return { e1: hp("e1"), e2: hp("e2"), e3: hp("e3") };
}

async function deployBlast(enc: string, pilot: string): Promise<void> {
  const e = (...args: string[]) => gm("encounter", ...args, "--encounter", enc);
  // The thrower must be on the map for the throw's range check; (0,3) is 3 cells from the site and
  // outside the Blast 1 disk, so `select: character` does not enumerate it.
  expectOk(await e("add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk"));
  expectOk(await e("place", "--combatant", "atk", "--to", "0,3"));
  for (const n of [1, 2, 3]) {
    expectOk(await e("add", "--npc", "assault", "--tier", "1", "--name", `Grunt ${n}`, "--combatant-id", `e${n}`));
  }
  expectOk(await e("move", "--combatant", "e1", "--to", "0,0"));
  expectOk(await e("move", "--combatant", "e2", "--to", "1,0"));
  expectOk(await e("move", "--combatant", "e3", "--to", "5,0"));
}

test("hex charges: a thrown Blast saves-or-suffers per covered grunt, undoes whole, and replays identically", async () => {
  // The thrower: a level-6 roster Everest that genuinely equips HEX Charges (carrier ownership).
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "6"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_pattern_b_hex_charges"));

  // 1. Deploy; the three grunts start at the same HP.
  const ENC = "hex";
  await deployBlast(ENC, pilot);
  const shown = expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state;
  const hp0 = hpOf(shown);
  expect(hp0.e2).toBe(hp0.e1);
  expect(shown.combatants.e1.base.armor, "the grunts carry Armor 1").toBe(1);

  // 2. Throw at (0,0): e1 and e2 fail AGILITY and each take 6 less Armor 1; e3 is outside and untouched.
  const after = hpOf(expectOk(await gm("encounter", "activate", "atk", "ms_pattern_b_hex_charges:0", "--site", "0,0", "--encounter", ENC, "--json")).json!.state);
  expect(after.e1, "e1 (on the site) takes 6 - 1 Armor").toBe(hp0.e1 - 5);
  expect(after.e2, "e2 (inside Blast 1) takes 6 - 1 Armor").toBe(hp0.e1 - 5);
  expect(after.e3, "e3 (outside the blast) is untouched").toBe(hp0.e3);

  // 3. Undo reverses the whole blast.
  const undone = hpOf(expectOk(await gm("encounter", "undo", "--encounter", ENC, "--json")).json!.state);
  expect(undone.e1).toBe(hp0.e1);
  expect(undone.e2).toBe(hp0.e2);

  // 4. Replay: the same throw in a fresh room with the same scripted dice lands identically.
  const ENC2 = "hex-replay";
  await deployBlast(ENC2, pilot);
  const replay = hpOf(expectOk(await gm("encounter", "activate", "atk", "ms_pattern_b_hex_charges:0", "--site", "0,0", "--encounter", ENC2, "--json")).json!.state);
  expect(replay.e1).toBe(after.e1);
  expect(replay.e2).toBe(after.e2);
  expect(replay.e3).toBe(after.e3);
});
