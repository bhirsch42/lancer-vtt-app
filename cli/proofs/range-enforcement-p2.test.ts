/**
 * The weapon-range gate, Phase 2: the rest of the attack vocabulary is distance-gated before any
 * dice are drawn. Each kind is rejected out of range (with the range category, and no state
 * change) and resolves in range. Ported from `cli/scripts/range-enforcement-p2.sh`.
 *
 *   1. MELEE: a Tactical Knife (Threat 1, Thrown 3) is bounded by its reach, the same
 *      `primaryReach` gate as a ranged skirmish, widened by `tg_thrown` (`attackGates.ts`).
 *   2. TECH: a `--tech` attack is bounded by the attacker's frozen Sensors range (Everest, 10),
 *      not a weapon's reach.
 *   3. AREA: a Mortar (Range 15, Blast 1) aimed at a bare origin cell is bounded by its reach to
 *      that cell, before the template fans out.
 *
 * One change from the script: its out-of-threat melee swing stood the defender 3 away. The knife
 * carries Thrown 3, so that swing is legal and resolved; the script's `|| echo` swallowed it. The
 * port stands the defender 4 away, just outside max(Threat 1, Thrown 3), so the rejection it
 * claimed is actually exercised.
 *
 * Each encounter stays in setup (no `activate-unit`), so the action economy is inert and range is
 * the only gate that can reject. Board setup uses `place`, never `move`. Everything runs as the
 * GM, as the script did.
 *
 * Dice: each test boots its own world with only the faces its one resolving attack draws. Every
 * d20 reads 10 (a hit on Evasion/E-Defense 8 at attack bonus 0) and every damage die reads 1:
 *   - melee: the knife's d20 (10), then its 1d3 damage (1) → 1 + 1 = 2 damage;
 *   - tech: the lone d20 (10), no damage dice;
 *   - area: the Mortar's area pool (base d6 1 + crit-extension d6 1) BEFORE its d20 (10) →
 *     1 + 1 = 2 damage.
 * The world is sidecarless, as the script's was, so the Mortar's `tg_inaccurate` (+1 Difficulty,
 * Core p.105) is inert and no Difficulty die is drawn. With the core-rulebook sidecar staged,
 * Inaccurate's Difficulty d6 is drawn after the d20, so the area stream would need a fourth face
 * (any face of 2 or less still hits: 10 − 2 = 8). The script claimed only RESOLVED vs NO
 * RESOLUTION for the in-range attacks; the port asserts that and, since the faces are now all
 * legal, the hit and the damage each attack deals.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const KNIFE = "mw_tactical_knife";
const MORTAR = "mw_mortar";

let world: ProofWorld | undefined;
let gm: Lvtt;
let pilot: string;

/** Boot a world scripted with `dice` and create the roster every combatant spawns from. */
async function up(dice: number[]) {
  world = await ProofWorld.up({ dice });
  gm = world.gm;
  // The roster pilot + Everest mech every combatant spawns from (an Everest has Sensors 10).
  pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
}

afterEach(async () => {
  await world?.down();
  world = undefined;
});

function encounter(name: string) {
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", name);
  const combatants = async (): Promise<JsonRecord> => expectOk(await enc("show", "--json")).json!.state.combatants;
  const add = async (id: string, displayName: string) =>
    expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", displayName, "--combatant-id", id));
  const place = async (id: string, cell: string) => expectOk(await enc("place", "--combatant", id, "--to", cell));
  /** Attack that must be rejected on range, and must leave every combatant untouched. */
  const expectOutOfRange = async (args: string[], reason: string) => {
    const before = await combatants();
    const r = expectRejected(await enc("attack", ...args, "--json"), reason);
    expect(r.error!.category).toBe("range");
    expect(await combatants()).toEqual(before);
  };
  return { enc, combatants, add, place, expectOutOfRange };
}

test("melee: a Threat-1 knife is rejected past its reach and resolves adjacent", async () => {
  await up([10, 1]);
  const e = encounter("rangep2-melee");
  await e.add("matk", "Knifer");
  await e.add("mdef", "Defender");
  expectOk(await e.enc("edit-base", "--combatant", "matk", "--weapon", KNIFE));
  await e.place("matk", "0,0");
  await e.place("mdef", "0,4");

  // Out of reach: 4 away, outside max(Threat 1, Thrown 3).
  await e.expectOutOfRange(["matk", "mdef", "--weapon", KNIFE], "mdef is 4 away — outside matk's weapon reach (3)");

  // Adjacent: the same swing resolves and lands for 1d3 (1) + 1 = 2.
  await e.place("mdef", "1,0");
  const before = (await e.combatants()).mdef.current;
  const hit = expectOk(await e.enc("attack", "matk", "mdef", "--weapon", KNIFE, "--json")).json!;
  expect(hit.hit).toBe(true);
  expect(hit.targets).toEqual([{ target: "mdef", outcome: "hit", damage: 2 }]);
  const after = (await e.combatants()).mdef.current;
  expect({ hp: after.hp, structure: after.structure }).toEqual({ hp: before.hp - 2, structure: before.structure });
});

test("tech: a tech attack is rejected past the attacker's Sensors range and resolves within it", async () => {
  await up([10]);
  const e = encounter("rangep2-tech");
  await e.add("tatk", "Invader");
  await e.add("tdef", "Target");
  await e.place("tatk", "0,0");
  await e.place("tdef", "11,0");
  // Invade needs a hostile target (the willing-ally wall rejects PC-on-PC), so move tdef to the NPC side.
  expectOk(await e.enc("set-controller", "tdef", "--gm", "--side", "npc"));
  expect((await e.combatants()).tatk.base.sensors).toBe(10);

  // Out of Sensors: 11 away, one past the boundary.
  await e.expectOutOfRange(["tatk", "tdef", "--tech"], "tdef is 11 away — outside tatk's Sensors range (10)");

  // Within Sensors: 6 away, the tech attack resolves as a hit with no weapon damage.
  await e.place("tdef", "6,0");
  const hit = expectOk(await e.enc("attack", "tatk", "tdef", "--tech", "--json")).json!;
  expect(hit.hit).toBe(true);
  expect(hit.targets).toEqual([{ target: "tdef", outcome: "hit", damage: 0 }]);
});

test("area: a Blast aimed at an origin cell past the weapon's reach is rejected before fan-out", async () => {
  await up([1, 1, 10]);
  const e = encounter("rangep2-area");
  await e.add("aatk", "Gunner");
  await e.add("adef", "Defender");
  expectOk(await e.enc("edit-base", "--combatant", "aatk", "--weapon", MORTAR));
  await e.place("aatk", "0,0");
  // 16,0 is the farthest in-bounds cell of the default 17-wide square grid.
  await e.place("adef", "16,0");

  // Out of range: origin 16 away, outside reach 15. adef stands on the cell and is never hit.
  await e.expectOutOfRange(["aatk", "--cell", "16,0", "--weapon", MORTAR], "target cell is 16 away — outside aatk's weapon reach (15)");

  // In range: origin 6 away, the Blast resolves with adef as its one target and hits for 1d6 (1) + 1.
  await e.place("adef", "6,0");
  const hit = expectOk(await e.enc("attack", "aatk", "--cell", "6,0", "--weapon", MORTAR, "--json")).json!;
  expect(hit.targets).toHaveLength(1);
  expect(hit.targets[0].target).toBe("adef");
  expect(hit.targets).toEqual([{ target: "adef", outcome: "hit", damage: 2 }]);
});
