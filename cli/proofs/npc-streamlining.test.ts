/**
 * NPC statline truth + streamlining (npc-turn-control Phase 1, Lancer Core p.281), driven through
 * the real intent → resolve → broadcast → undo pipeline against REAL NPC classes from the v3 Massif
 * fixture. Ported from `cli/scripts/npc-streamlining.sh`.
 *
 *  1. The frozen NPC base: npcc_scourer carries HASE, a real heat cap (8) and the missing-stat
 *     fallbacks maxStress 1 / maxStructure 1; npcc_human (Biological, heatcap 0) freezes no heat
 *     track. Both are noCrits.
 *  2. No heat cap → Energy damage: INVADE's "2 Heat" on npc-human becomes 2 damage. npc-human is
 *     Biological (immune to Invade), so the GM's `force attack` punches through, as the script did.
 *  3. Heat cap → 1 Stress: heat 5 + the Thermal Lance's Heat (Self) crosses cap 8, and the NPC
 *     gains Exposed instead of rolling the Overheating table.
 *  4. 1-Structure destroy: npc-scourer at 1 HP takes a hit and is destroyed outright; undo restores
 *     1 HP and clears Destroyed in one step.
 *
 * Dice, in draw order: INVADE's d20 (10); the heat-cap Thermal Lance's d20 (10 + 1 = 11 vs
 * Evasion 8, a hit); the noCrits Lance's d20 (19); the destroying strike's d20 (15) and 1d6 (6).
 * The Thermal Lance draws only its d20: its damage is fixed, and it draws no difficulty die
 * (Engaged −1 and the weapon's +1 cancel). The noCrits attack totals 19 + 1 = 20, exactly the
 * crit threshold, so it proves noCrits end to end: the outcome is a plain hit, not a crit.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-streamlining";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 10, 19, 15, 6] });
  gm = world.gm;
  // The script staged the pack into a throwaway dir outside the world and passed it as --packs:
  // only the CLI's compendium reads it (it freezes the NPC base before the round trip).
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-streamlining-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function combatants(): Promise<Record<string, any>> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

function statusNames(c: { statuses?: { name: string }[] }): string[] {
  return (c.statuses ?? []).map((s) => s.name);
}

test("npc-streamlining: frozen NPC statlines; no heat cap → energy damage; heat cap → Exposed; 1-structure destroy undoes", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--npc", "scourer", "--tier", "1", "--packs", packs, "--name", "Scourer", "--combatant-id", "npc-scourer"));
  expectOk(await enc("add", "--npc", "human", "--tier", "1", "--packs", packs, "--name", "Bystander", "--combatant-id", "npc-human"));
  for (const [id, name] of <const>[["atk", "Attacker"], ["target", "Target"], ["target2", "Target2"]]) {
    expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", name, "--combatant-id", id));
  }
  for (const [id, at] of <const>[["atk", "0,0"], ["npc-human", "1,0"], ["npc-scourer", "0,1"], ["target", "1,1"], ["target2", "2,1"]]) {
    expectOk(await enc("place", "--combatant", id, "--to", at));
  }

  // 1. The frozen NPC statlines (the script printed these; asserted here).
  const c0 = await combatants();
  const sc = c0["npc-scourer"].base;
  expect({ hull: sc.hull, agility: sc.agility, systems: sc.systems, engineering: sc.engineering }).toEqual({ hull: 1, agility: 0, systems: 0, engineering: 1 });
  expect(sc.maxHeat).toBe(8);
  expect(sc.maxStress).toBe(1);
  expect(sc.maxStructure).toBe(1);
  expect(sc.noCrits).toBe(true);
  const hu = c0["npc-human"].base;
  expect(hu.maxHeat ?? null).toBeNull();
  expect(hu.noCrits).toBe(true);
  expect(statusNames(c0["npc-human"])).toContain("Biological");
  expect(c0["npc-human"].current.hp).toBe(6);

  // 2. No heat cap → Energy damage: INVADE's 2 Heat lands as 2 damage on npc-human.
  const invade = expectOk(await enc("force", "attack", "atk", "npc-human", "--tech", "--weapon", "act_invade", "--choice", "invade_option=fragment_signal", "--json")).json!;
  expect(invade.hit).toBe(true);
  expect(invade.damage).toBe(2);
  const c1 = await combatants();
  expect(c1["npc-human"].current.hp).toBe(4);
  expect(c1["npc-human"].current.heat ?? 0).toBe(0);

  // 3. Heat cap → 1 Stress: heat 5 + Heat (Self) 4 = 9 > cap 8 grants Exposed, no Overheating roll.
  expectOk(await enc("set-heat", "--combatant", "npc-scourer", "--heat", "5"));
  expect((await combatants())["npc-scourer"].current.heat).toBe(5);
  const lance = expectOk(await enc("attack", "npc-scourer", "target", "--json")).json!;
  // Exposed stands in for the Overheating table: no table row is rolled.
  expect(lance.tableRow).toBeUndefined();
  const c2 = await combatants();
  expect(statusNames(c2["npc-scourer"])).toContain("Exposed");
  expect(c2["npc-scourer"].current.stress).toBe(0);
  // Heat cleared at the cap, the excess (9 − 8 = 1) re-taken.
  expect(c2["npc-scourer"].current.heat).toBe(1);

  // The script's noCrits step: d20 19 + 1 = 20 reaches the crit threshold, and noCrits gates it
  // to a plain hit (a PC would crit here). The Lance's fixed 6 damage lands either way.
  const noCrit = expectOk(await enc("attack", "npc-scourer", "target2", "--json")).json!;
  expect(noCrit.targets).toEqual([{ target: "target2", outcome: "hit", damage: 6 }]);

  // 4. 1-Structure destroy: at 1 HP, one hit destroys npc-scourer outright.
  expectOk(await enc("set-hp", "--combatant", "npc-scourer", "--hp", "1"));
  expect((await combatants())["npc-scourer"].current.hp).toBe(1);
  const strike = expectOk(await enc("attack", "atk", "npc-scourer", "--json")).json!;
  expect(strike.destroyed).toBe(true);
  // Destroyed outright: the Structure Damage table is never rolled.
  expect(strike.tableRow).toBeUndefined();
  const dead = (await combatants())["npc-scourer"];
  expect(dead.current.hp).toBe(0);
  expect(dead.current.structure).toBe(0);
  expect(statusNames(dead)).toContain("Destroyed");
  expect(statusNames(dead)).not.toContain("Impaired");

  // Undo the destroying hit: 1 HP back, Destroyed cleared, in one step.
  expectOk(await enc("undo"));
  const back = (await combatants())["npc-scourer"];
  expect(back.current.hp).toBe(1);
  expect(back.current.structure).toBe(1);
  expect(statusNames(back)).not.toContain("Destroyed");
});
