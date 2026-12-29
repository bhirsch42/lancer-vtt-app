/**
 * NPC MULTI-ATTACK WEAPONS over the `lvtt` command surface (`npc-gaps` 1.3). The Goliath's Drum
 * Shotgun, Core p.299: "[rules text omitted]
 * ."
 *
 *   - A tier-3 Goliath Skirmishes with it three times for one Quick action: the first attack opens
 *     the attack lock, the second and third fire free as continuations (two at one target, one at
 *     another), and the third closes the lock. The second rolls a 1 and misses, the others hit. A fourth attack is a second Skirmish and is refused.
 *   - A tier-1 Goliath's one attack opens no lock, so a second attack is refused the same way.
 *
 * Through the real room, so the pre-dice gate ladder (budget, once-per-turn ledger, mid-attack
 * lock) is what's under test. Dice: every attack draws one d20 (15 + 6 or + 2 hits Evasion 8, 1 + 6 misses); the
 * NPC's damage is flat 5 kinetic, so no damage dice. Targets decline Brace.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-multi-attack";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 1, 15, 15] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** A Goliath at `tier` on 1,1 with two Everest targets in Range 5 (not adjacent); returns the Drum Shotgun's key. */
async function setup(tier: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "Target Pilot", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Bullseye", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--npc", "goliath", "--tier", tier, "--packs", packs, "--name", "Goliath", "--combatant-id", "g"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "One", "--combatant-id", "t1"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Two", "--combatant-id", "t2"));
  expectOk(await enc("place", "--combatant", "g", "--to", "1,1"));
  expectOk(await enc("place", "--combatant", "t1", "--to", "5,1"));
  expectOk(await enc("place", "--combatant", "t2", "--to", "5,3"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "g"));
  const weapons = (await state()).combatants.g.base.weapons as { id: string; instanceId?: string }[];
  const drum = weapons.find((w) => w.id === "npcf_drum_shotgun_goliath")!;
  return drum.instanceId ?? drum.id;
}

const shoot = (drum: string, at: string) => enc("attack", "g", at, "--weapon", drum, "--choice", `brace:${at}=decline`);

test("a tier-3 Drum Shotgun makes three attacks for one Quick action; a fourth is refused", async () => {
  const drum = await setup("3");
  const start = await state();
  const actions: number = start.activation.turn.budget.actions;
  const hp = (s: JsonRecord) => [s.combatants.t1.current.hp, s.combatants.t2.current.hp];
  const [hp1, hp2] = hp(start);

  for (const [i, at] of ["t1", "t1", "t2"].entries()) {
    expectOk(await shoot(drum, at));
    const s = await state();
    expect(s.activation.turn.budget.actions).toBe(actions - 1);
    expect(s.activation.turn.attack?.weapons ?? null).toEqual(i < 2 ? Array(i + 1).fill(drum) : null);
  }
  // The second attack at t1 rolled a 1 and missed (an Everest has 10 HP; a second hit would cost it structure).
  expect(hp(await state())).toEqual([hp1 - 5, hp2 - 5]);

  expectRejected(await shoot(drum, "t2"), "skirmish");
  expect(hp(await state())).toEqual([hp1 - 5, hp2 - 5]);
});

test("a tier-1 Drum Shotgun makes one attack: no lock opens, and a second is refused", async () => {
  const drum = await setup("1");
  const hp1 = (await state()).combatants.t1.current.hp;
  expectOk(await shoot(drum, "t1"));
  const after = await state();
  expect(after.activation.turn.attack ?? null).toBeNull();
  expect(after.combatants.t1.current.hp).toBe(hp1 - 5);
  expectRejected(await shoot(drum, "t1"), "skirmish");
  expect((await state()).combatants.t1.current.hp).toBe(hp1 - 5);
});
