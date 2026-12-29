/**
 * Custom Paint Job over the `lvtt` command surface (`ms_custom_paint_job`, real system data):
 * "When you take structure damage, roll 1d6. On a 6, you return to 1 HP and ignore the damage.
 * Once per Full Repair." Ported from `cli/scripts/custom-paint-job.sh`.
 *
 * The carrier is a real Everest that EQUIPS the system and is deployed with `encounter add`, which
 * threads the world's sidecar overlay into `spawnMech` (`projects/cli-spawn-overlay-threading.md`).
 * That overlay freezes the `{grain:"scene", max:1, limited:true}` cap on `ms_custom_paint_job:0`,
 * so the charge lands on the engine ledger `affordanceState["ms_custom_paint_job:0"].uses`.
 *
 * Two paths:
 * - **Direct activation** (the script's steps): `activate hero ms_custom_paint_job:0 --choice
 *   custom_paint_job=use` runs the authored choose → roll → set_hp DSL. It never enters the
 *   interception window, so it emits no `intercept` step. The ported steps run on nobody's turn, as
 *   the script did, where the referee folds no economy and the ledger stays unset; a second test
 *   activates on the Hero's own turn, where the charge is spent. Activate the minted composite id,
 *   not the bare entry id: the bare id keys the economy on the literal intent id and skips the ledger.
 * - **The structure-loss interception**: a GM-adjudicated lethal hit (`encounter damage`) offers
 *   the interception to a capped carrier. Answering `use` on a 6 records the `intercept` step,
 *   ignores the damage and burns the charge; a later hit with the charge spent offers nothing.
 *
 * The retired phantom key `resources.custom_paint_job` is read only to prove nothing writes it.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { findAffordance } from "@lancer-vtt/domain";
import { structureInterceptPromptId } from "@lancer-vtt/rules";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "cpj";
const ACTION = "ms_custom_paint_job:0";

let world: ProofWorld;
let gm: Lvtt;

async function up(dice: number[]): Promise<void> {
  world = await ProofWorld.up({ dice, coreRulebookSidecar: true });
  gm = world.gm;
}

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function hero(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.hero;
}

/** The Hero's HP, structure, the retired phantom key, and the engine ledger's consumed count. */
async function heroState(): Promise<{ hp: number; structure: number; phantom: unknown; uses: unknown }> {
  const h = await hero();
  return { hp: h.current.hp, structure: h.current.structure, phantom: h.current.resources?.custom_paint_job, uses: h.current.affordanceState?.[ACTION]?.uses };
}

/** An Everest that equips Custom Paint Job (sp 1, GMS, no rank needed), deployed as `hero` at 3 HP. */
async function deployHero(): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ace", "--name", "Ace", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Survivor", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_custom_paint_job"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Hero", "--combatant-id", "hero"));
  expectOk(await enc("set-hp", "--combatant", "hero", "--hp", "3"));
}

test("direct activation out of combat: choose 'use' + d6=6 sets 1 HP, undo restores 3, 'save' is a no-op", async () => {
  await up([6]);
  await deployHero();
  // The overlay reached the spawn: the minted composite row carries its frozen cap.
  expect(findAffordance((await hero()).base.affordances, ACTION)?.limited).toEqual({ max: 1 });

  // Nobody's turn, so the referee folds no economy (`acting` is false) and the ledger stays unset.
  expectOk(await enc("activate", "hero", ACTION, "--choice", "custom_paint_job=use"));
  expect(await heroState()).toMatchObject({ hp: 1, phantom: undefined, uses: undefined });

  expectOk(await enc("undo"));
  expect((await heroState()).hp).toBe(3);

  expectOk(await enc("activate", "hero", ACTION, "--choice", "custom_paint_job=save"));
  expect(await heroState()).toMatchObject({ hp: 3, phantom: undefined });
});

test("direct activation on the Hero's turn spends the charge; undo refunds it", async () => {
  await up([6]);
  await deployHero();
  expectOk(await enc("activate-unit", "hero"));

  expectOk(await enc("activate", "hero", ACTION, "--choice", "custom_paint_job=use"));
  expect(await heroState()).toMatchObject({ hp: 1, phantom: undefined, uses: 1 });

  expectOk(await enc("undo"));
  expect(await heroState()).toMatchObject({ hp: 3, uses: undefined });
});

test("interception: a lethal GM hit offers Custom Paint Job; 'use' on a 6 records the intercept, ignores the damage and burns the charge; a spent charge offers nothing", async () => {
  // The interception d6 (6), then the second hit's structure pool (5 ⇒ Glancing Blow, no pick).
  await up([6, 5]);
  await deployHero();
  const before = await heroState();
  const promptId = structureInterceptPromptId("custom_paint_job", "hero", before.structure - 1);

  const halted = expectNeedsDecision(await enc("damage", "hero", "--amount", "3", "--type", "kinetic", "--json"));
  expect(halted.json!.needsDecision.promptId).toBe(promptId);
  expect(halted.json!.needsDecision.options.map((o: JsonRecord) => o.id)).toEqual(["use", "save"]);
  expect(await heroState()).toEqual(before);

  const used = expectOk(await enc("damage", "hero", "--amount", "3", "--type", "kinetic", "--choice", `${promptId}=use`, "--json")).json!;
  expect(used.resolutionSteps.some((s: JsonRecord) => s.op === "intercept")).toBe(true);
  expect(await heroState()).toMatchObject({ hp: 1, structure: before.structure, phantom: undefined, uses: 1 });

  // Non-vacuity control: the same kind of hit with the charge spent goes straight to the structure check.
  const spent = expectOk(await enc("damage", "hero", "--amount", "1", "--type", "kinetic", "--json")).json!;
  expect(spent.resolutionSteps.some((s: JsonRecord) => s.op === "intercept")).toBe(false);
  expect((await heroState()).structure).toBe(before.structure - 1);
});

test("the narrated GM hit a Paint Job ignored reads the PAINT JOB row (narration-ledger-retirement 4.2)", async () => {
  // The interception d6 (6): the hit is ignored and the charge spent.
  await up([6]);
  await deployHero();
  const before = await heroState();
  const promptId = structureInterceptPromptId("custom_paint_job", "hero", before.structure - 1);

  const lines = expectOk(await enc("damage", "hero", "--amount", "3", "--type", "kinetic", "--choice", `${promptId}=use`)).stdout.split("\n");
  expect(lines[0]).toBe("GM deals 3 kinetic to Hero. Custom Paint Job shrugs off the structure loss.");
  expect(lines.some((line) => line.startsWith("  PAINT JOB ") && line.includes("charge spent, d6 rolls 6"))).toBe(true);
});
