/**
 * NPC features whose RAW action is a tech attack, fired from the GM's action row through
 * `lvtt encounter attack --tech` (`npc-feature-tech-attack-rows`). `spawnNpc` freezes
 * `base.techAttackActions` for every feature action with a top-level `attack: "tech"`, so the
 * composite id is admitted by the tech-attack legality wall, `show` lists it, and the roll uses
 * the feature's own printed bonus and Accuracy rather than the Witch's Systems (+3 at tier 1).
 *
 * - Tear Down (Core p.320: Quick Tech, +2/+4/+6, +1 Accuracy). The shipped entry is a hit-gated
 *   `onHit` clause, so the hit lands the tier-1 Heat and the marker, and the one Quick Tech costs
 *   one action. Dice: the d20 (3), then the +1 Accuracy d6 (3): 3 + 2 + 3 = 8 against the Ace's
 *   tier-1 E-Defense 8, a hit. Systems with no Accuracy would roll 3 + 3 = 6, a miss.
 * - Predatory Logic (Quick Tech, +2/+4/+6, Recharge 6+). Firing it through the attack row
 *   discharges its affordance, and the next turn's fire is refused while the recharge roll (1)
 *   misses 6+. Its effect (the forced reaction attack) is unauthored and stays GM-applied.
 * - Petrify (optional, Full Tech, +2/+4/+6, Recharge 6+). The attack row spends the Witch's full
 *   action (2 → 0) and discharges it.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt, type LvttResult } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-tech";
const TEAR_DOWN = "npcf_tear_down_witch:0";
const PREDATORY_LOGIC = "npcf_predatory_logic_witch:0";
const PETRIFY = "npcf_petrify_witch:0";

let world: ProofWorld;
let gm: Lvtt;

async function up(dice: number[]): Promise<void> {
  world = await ProofWorld.up({ dice, coreRulebookSidecar: true, packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
}

afterEach(async () => {
  await world.down();
});

function enc(...args: string[]): Promise<LvttResult> {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** A tier-1 Witch at 0,0 (plus `extra` add flags) and a tier-1 Ace on the PC side at 5,0. */
async function setup(...extra: string[]): Promise<void> {
  const packs = join(world.dir, "packs");
  expectOk(await enc("add", "--npc", "witch", "--tier", "1", "--packs", packs, "--name", "Witch", "--combatant-id", "witch", ...extra));
  expectOk(await enc("add", "--npc", "ace", "--tier", "1", "--packs", packs, "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("set-controller", "target", "--gm", "--side", "pc"));
  expectOk(await enc("place", "--combatant", "witch", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));
  expectOk(await enc("set-activation", "--side", "npc"));
}

test("npc-feature-tech-attack: a Witch fires Tear Down via attack --tech, rolling the feature's own +2 and +1 Accuracy and landing its on-hit Heat", async () => {
  await up([3, 3, 1, 1, 1, 1]);
  await setup();

  // Discovery: `show` lists the frozen tech-attack id.
  expect(expectOk(await enc("show")).stdout).toContain(`${TEAR_DOWN} (quick tech)`);

  expectOk(await enc("activate-unit", "witch"));
  const out = expectOk(await enc("attack", "witch", "target", "--weapon", TEAR_DOWN, "--tech")).stdout;
  expect(out).toContain("Witch makes a tech attack on Target — HIT.");
  // The feature's printed +2 and +1 Accuracy, not the Witch's Systems (+3).
  expect(out).toMatch(/d20 3\s+\+ 2 attack bonus\s+\+ 3 Accuracy die\s+= 8\s+meets E-Def 8/);

  const s = await state();
  // The hit applied the tier-1 Heat and the marker (the entry's `onHit` clause).
  expect(s.combatants.target.current.heat).toBe(1);
  expect(s.combatants.target.statuses.map((x: { name: string }) => x.name)).toContain("Tear Down");
  // The Quick Tech spent ONE of the Witch's two actions — the attack row is the whole payment.
  expect(s.activation.turn.budget.actions).toBe(1);
  // There is no second, activate-shaped payment for the same Quick Tech.
  expectRejected(await enc("activate", "witch", TEAR_DOWN, "--target", "target"), "no overlay action");
  expect((await state()).activation.turn.budget.actions).toBe(1);
});

test("npc-feature-tech-attack: Predatory Logic fired via attack --tech discharges (Recharge 6+) and is refused next turn", async () => {
  // d20 15 to hit (15 + 2 = 17 vs 8); every later roll, the start-of-turn recharge d6 included, is 1.
  await up([15, ...Array(20).fill(1)]);
  await setup();

  expectOk(await enc("activate-unit", "witch"));
  expect(expectOk(await enc("attack", "witch", "target", "--weapon", PREDATORY_LOGIC, "--tech")).stdout).toContain("Witch makes a tech attack on Target — HIT.");
  expect((await state()).combatants.witch.current.affordanceState?.[PREDATORY_LOGIC]).toEqual({ discharged: true });

  // Next round: the Witch's start-of-turn recharge roll (1) misses 6+, so the attack row is refused.
  expectOk(await enc("end-turn", "witch"));
  expectOk(await enc("activate-unit", "target"));
  expectOk(await enc("end-turn", "target"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "witch"));
  expect((await state()).activation.turn.actor).toBe("witch");
  expectRejected(await enc("attack", "witch", "target", "--weapon", PREDATORY_LOGIC, "--tech"), "discharged (Recharge 6+)");
  // The activate path reads the same ledger slot.
  expectRejected(await enc("activate", "witch", PREDATORY_LOGIC, "--target", "target"), "discharged (Recharge 6+)");
  const s = await state();
  expect(s.combatants.witch.current.affordanceState?.[PREDATORY_LOGIC]).toEqual({ discharged: true });
  expect(s.activation.turn.budget.actions).toBe(2);
});

test("npc-feature-tech-attack: Petrify (Full Tech) via attack --tech spends the Witch's full action and discharges", async () => {
  await up([15, ...Array(20).fill(1)]);
  await setup("--feature", "Petrify");
  expect(expectOk(await enc("show")).stdout).toContain(`${PETRIFY} (full tech)`);

  expectOk(await enc("activate-unit", "witch"));
  expect(expectOk(await enc("attack", "witch", "target", "--weapon", PETRIFY, "--tech")).stdout).toContain("Witch makes a tech attack on Target — HIT.");
  const s = await state();
  expect(s.activation.turn.budget.actions).toBe(0);
  expect(s.combatants.witch.current.affordanceState?.[PETRIFY]).toEqual({ discharged: true });
});

test("npc-feature-tech-attack: a Hive's Drone Barrage hit, the target choosing 'status', lands Immobilized and Impaired (`npc-gaps` 2.2)", async () => {
  // d20 15 to hit (15 + 2 = 17 vs E-Def 8); spare 1s for anything after.
  await up([15, ...Array(10).fill(1)]);
  const packs = join(world.dir, "packs");
  expectOk(await enc("add", "--npc", "hive", "--tier", "1", "--packs", packs, "--name", "Hive", "--combatant-id", "hive"));
  expectOk(await enc("add", "--npc", "ace", "--tier", "1", "--packs", packs, "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("set-controller", "target", "--gm", "--side", "pc"));
  expectOk(await enc("place", "--combatant", "hive", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "hive"));
  const out = expectOk(await enc("attack", "hive", "target", "--weapon", "npcf_drone_barrage_hive:0", "--tech", "--choice", "npcf_drone_barrage_hive:choice=status")).stdout;
  expect(out).toContain("Hive makes a tech attack on Target — HIT.");
  const names = (await state()).combatants.target.statuses.map((x: { name: string }) => x.name);
  expect(names).toEqual(expect.arrayContaining(["Immobilized", "Impaired"]));
});

test("npc-feature-tech-attack: a Witch's Blind (attack: \"tech\" nested in its add_special) fires via attack --tech and its hit plants Blinded (`npc-gaps` 2.14)", async () => {
  // d20 15 to hit (15 + 1 = 16 vs E-Def 8), then the +1 Accuracy d6.
  await up([15, ...Array(10).fill(1)]);
  await setup();
  expect(expectOk(await enc("show")).stdout).toContain("npcf_blind_witch:0 (quick tech)");
  expectOk(await enc("activate-unit", "witch"));
  expect(expectOk(await enc("attack", "witch", "target", "--weapon", "npcf_blind_witch:0", "--tech")).stdout).toContain("Witch makes a tech attack on Target — HIT.");
  expect((await state()).combatants.target.statuses.map((x: { name: string }) => x.name)).toContain("Blinded");
  // Recharge 4+ rides the frozen affordance: the fired Blind is discharged.
  expectRejected(await enc("activate", "witch", "npcf_blind_witch:0", "--target", "target"), "discharged (recharge 4+)");
});
