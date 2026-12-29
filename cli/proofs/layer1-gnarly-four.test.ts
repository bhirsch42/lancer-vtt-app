/**
 * `typescript-pack-sdk` 2.5's live-mechanic check for the four "gnarly" entries hand-ported to the
 * Layer-1 authoring helpers (`choice`, `status`, `modifier`, `onHit`, `onAttack`, `push`). A green
 * validate proves nothing on its own (`decisions/0151` property 5), so each test fires one
 * mechanic on real encounter state, through the real server, from the REAL built core-rulebook
 * sidecar. Ported from `cli/scripts/layer1-gnarly-four.sh`.
 *
 *   1. `npcf_tempered_hide_monstrosity`: the free action's pick plants the markers, and a kinetic
 *      hit on the Monstrosity loses half the HP a control hit did. A hit after "Hide Breached"
 *      lands whole again.
 *   2. `t_walking_armory:2`: an opted-in MAIN ranged attack picking JAGER knocks the target back
 *      2 spaces, directly away from the attacker. Control: the same attack not opted in.
 *   3. `t_nuclear_cavalier:2`: the first ranged attack of the turn, from the Danger Zone, deals
 *      +1d6 energy bonus damage. Control: the same attack at heat 0.
 *
 * Every scene is its own encounter room, so each carrier starts clean and each control differs
 * from its witness in exactly one input.
 *
 * Dice: every draw is a literal 4 (`scriptedDiceSource` ignores a die's sides). Every attacker is a
 * level-12 pilot (Grit +6), so a d20 of 4 totals 10: it hits the Everest's Evasion 8 and the
 * tier-1 Monstrosity's Evasion 10, never crits, and every d6 is 4. The Assault Rifle (1d6 Kinetic,
 * Reliable 2) always deals 4:
 *   - Monstrosity (tier 1, Armor 1): control 4 - 1 = 3 HP; resisted ceil(3 / 2) = 2 HP.
 *   - Everest target (Armor 0): Nuclear Cavalier control 4 HP; Danger Zone 4 + 4 = 8 HP.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const RIFLE = "mw_assault_rifle"; // 1d6 Kinetic, Range 10, Main, Reliable 2

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: Array.from({ length: 60 }, () => 4), coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function combatant(enc: string, id: string): Promise<Record<string, any>> {
  return expectOk(await gm("encounter", "show", "--encounter", enc, "--json")).json!.state.combatants[id];
}

async function hpOf(enc: string, id: string): Promise<number> {
  return (await combatant(enc, id)).current.hp;
}

async function posOf(enc: string, id: string): Promise<{ x: number; y: number }> {
  const { x, y } = (await combatant(enc, id)).pos;
  return { x, y };
}

async function statusNames(enc: string, id: string): Promise<string[]> {
  return ((await combatant(enc, id)).statuses ?? []).map((s: { name: string }) => s.name);
}

/** A level-12 Everest pilot carrying at most one talent, the Assault Rifle on its Main mount. */
async function buildGunner(callsign: string, talent?: string, rank?: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `${callsign} Pilot`, "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "12"));
  if (talent) expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", talent, "--rank", rank!));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${callsign} Mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", RIFLE));
  return pilot;
}

/** A plain Everest target pilot. */
async function buildTarget(): Promise<string> {
  const tgt = expectOk(await gm("roster", "create-pilot", "--callsign", "Sandbag", "--name", "Sandbag Pilot", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", tgt, "--name", "Sandbag Mech", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", tgt, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  return tgt;
}

/** Deploy `pilot` as atk@(0,0) and `target` as tgt@(3,0) in a fresh room. */
async function duelRoom(enc: string, pilot: string, target: string): Promise<void> {
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk", "--encounter", enc));
  expectOk(await gm("encounter", "add", "--pilot", target, "--mech", "0", "--name", "Target", "--combatant-id", "tgt", "--encounter", enc));
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", enc));
  expectOk(await gm("encounter", "place", "--combatant", "tgt", "--to", "3,0", "--encounter", enc));
}

test("Tempered Hide: the pick halves a kinetic hit; 'Hide Breached' drops the Resistance", async () => {
  const ENC = "hide";
  const plain = await buildGunner("Plain");
  expectOk(await gm("encounter", "add", "--npc", "npcc_monstrosity", "--tier", "1", "--feature", "npcf_tempered_hide_monstrosity",
    "--name", "Hidebeast", "--combatant-id", "beast", "--encounter", ENC));
  expectOk(await gm("encounter", "add", "--pilot", plain, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "beast", "--to", "3,0", "--encounter", ENC));
  expect((await combatant(ENC, "beast")).base.npcFeatureEffectIds).toContain("npcf_tempered_hide_monstrosity");

  // Control, before the pick.
  const hp0 = await hpOf(ENC, "beast");
  expectOk(await gm("encounter", "attack", "atk", "beast", "--weapon", RIFLE, "--encounter", ENC));
  const hp1 = await hpOf(ENC, "beast");
  const control = hp0 - hp1;
  expect(control).toBeGreaterThan(0);
  expect(control).toBe(3); // 4 kinetic - Armor 1

  // The GM fires the free action and picks KINETIC + ENERGY.
  expectOk(await gm("encounter", "activate", "beast", "npcf_tempered_hide_monstrosity",
    "--choice", "npcf_tempered_hide_monstrosity=kinetic_energy", "--encounter", ENC));
  expect(await statusNames(ENC, "beast")).toContain("Tempered Hide: Kinetic");

  expectOk(await gm("encounter", "attack", "atk", "beast", "--weapon", RIFLE, "--encounter", ENC));
  const hp2 = await hpOf(ENC, "beast");
  expect(hp1 - hp2).toBe(Math.ceil(control / 2));

  // "Hide Breached" drops the Resistance: the hit lands whole again.
  expectOk(await gm("encounter", "status", "add", "--combatant", "beast", "--status", "Hide Breached", "--encounter", ENC));
  expectOk(await gm("encounter", "attack", "atk", "beast", "--weapon", RIFLE, "--encounter", ENC));
  const hp3 = await hpOf(ENC, "beast");
  expect(hp2 - hp3).toBe(control);
});

test("Walking Armory II: an opted-in JAGER hit knocks the target back 2; declined, it stays put", async () => {
  const armory = await buildGunner("Armory", "t_walking_armory", "2");
  const target = await buildTarget();

  // Control: the Main ranged attack hits with JAGER named, but NOT opted in.
  const DECLINE = "armory-decline";
  await duelRoom(DECLINE, armory, target);
  const dhp0 = await hpOf(DECLINE, "tgt");
  expectOk(await gm("encounter", "attack", "atk", "tgt", "--weapon", RIFLE, "--choice", "walking_armory:ammo=jager", "--encounter", DECLINE));
  expect(await hpOf(DECLINE, "tgt")).toBeLessThan(dhp0);
  expect(await posOf(DECLINE, "tgt")).toEqual({ x: 3, y: 0 });

  // The same attack, opted in, JAGER picked.
  const JAGER = "armory-jager";
  await duelRoom(JAGER, armory, target);
  const jhp0 = await hpOf(JAGER, "tgt");
  expectOk(await gm("encounter", "attack", "atk", "tgt", "--weapon", RIFLE, "--choice", "optIn:walking_armory_expend=true",
    "--choice", "walking_armory:ammo=jager", "--encounter", JAGER));
  expect(await hpOf(JAGER, "tgt")).toBeLessThan(jhp0);
  expect(await posOf(JAGER, "tgt")).toEqual({ x: 5, y: 0 });
});

test("Nuclear Cavalier II: the first ranged hit from the Danger Zone deals +1d6 energy", async () => {
  const cavalier = await buildGunner("Cavalier", "t_nuclear_cavalier", "2");
  const target = await buildTarget();

  // Control: the first ranged attack of the turn at heat 0.
  const COOL_ENC = "cavalier-cool";
  await duelRoom(COOL_ENC, cavalier, target);
  expectOk(await gm("encounter", "set-heat", "--combatant", "atk", "--heat", "0", "--encounter", COOL_ENC));
  const chp0 = await hpOf(COOL_ENC, "tgt");
  expectOk(await gm("encounter", "attack", "atk", "tgt", "--weapon", RIFLE, "--encounter", COOL_ENC));
  const cool = chp0 - (await hpOf(COOL_ENC, "tgt"));
  expect(cool).toBeGreaterThan(0);
  expect(cool).toBe(4);

  // The same attack with the gunner in the Danger Zone (heat at half its cap, rounded up).
  const HOT_ENC = "cavalier-hot";
  await duelRoom(HOT_ENC, cavalier, target);
  const heatCap: number = (await combatant(HOT_ENC, "atk")).base.maxHeat;
  const hotHeat = Math.floor((heatCap + 1) / 2);
  expectOk(await gm("encounter", "set-heat", "--combatant", "atk", "--heat", String(hotHeat), "--encounter", HOT_ENC));
  const hhp0 = await hpOf(HOT_ENC, "tgt");
  expectOk(await gm("encounter", "attack", "atk", "tgt", "--weapon", RIFLE, "--encounter", HOT_ENC));
  expect(hhp0 - (await hpOf(HOT_ENC, "tgt"))).toBe(cool + 4);
});
