/**
 * NPC COMPOSITION over the `lvtt` command surface (`npc-deploy-composition` Phase 2). Ported from
 * `cli/scripts/npc-composition.sh`.
 *
 * `encounter add --npc` takes repeatable `--template <ref>` / `--feature <ref>` flags that resolve
 * into `spawnNpc`'s `templateIds` / `optionalFeatureIds`. The budget and prohibit checks are
 * ADVISORY: an over-budget deploy succeeds with a warning (`decisions/0063`). An unresolvable
 * template, or a real feature id that isn't offered as optional, is a hard fail.
 *
 * `encounter npc-info` is read-only and packs-local: it resolves with no server running.
 *
 * The NPC `.lcp` is staged in its own packs dir passed via `--packs`, as the script did, so it
 * outlives the world folder that the npc-info test tears down first. Everything runs as the GM.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-composition";

let world: ProofWorld;
let gm: Lvtt;

/**
 * The composition/budget advisories alone. This world boots with no core-rulebook sidecar, so
 * `add --npc` also (truthfully) names every fielded feature as "not automated — GM rules this";
 * those markers are proven in `prove-npc-features.test.ts` §12, not here.
 */
const compositionWarnings = (warnings: string[] | undefined): string[] => (warnings ?? []).filter((w) => !w.endsWith("not automated — GM rules this"));
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function addNpc(...args: string[]) {
  return gm("encounter", "add", "--npc", ...args, "--packs", packs, "--encounter", ENC, "--json");
}

async function combatantIds(): Promise<string[]> {
  const show = expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!;
  return Object.keys(show.state.combatants).sort();
}

test("add --npc composes templates and optional features; budgets only warn; bad refs hard-fail", async () => {
  // 1. Veteran Ace, tier 1: 2 class optionals + 1 Veteran-own optional, every budget satisfied.
  const vet = expectOk(
    await addNpc(
      "ace",
      "--tier",
      "1",
      "--template",
      "veteran",
      "--feature",
      "npcf_bombing_bay_ace",
      "--feature",
      "npcf_strafe_ace",
      "--feature",
      "npcf_acrobat_veteran",
      "--name",
      "Veteran Ace",
      "--combatant-id",
      "vet-ace",
    ),
  ).json!;
  expect(compositionWarnings(vet.warnings)).toEqual([]);
  // Ace has no structure/stress stat of its own, so the fallback is 1; Veteran's always-on
  // Reinforced adds +1/+1.
  expect(vet.added.base.maxStructure).toBe(2);
  expect(vet.added.base.maxStress).toBe(2);
  expect(vet.added.templateIds ?? []).toContain("npct_veteran");
  const featNames = (vet.added.base.npcFeatures ?? []).map((f: JsonRecord) => f.name);
  expect(featNames).toEqual(expect.arrayContaining(["Bombing Bay", "Strafe", "Acrobat", "Reinforced", "Veterancy"]));

  // 2. Ace, 3 class optionals against the default max-2 budget: deploys, with an advisory warning.
  const over = expectOk(
    await addNpc(
      "ace",
      "--tier",
      "1",
      "--feature",
      "npcf_bombing_bay_ace",
      "--feature",
      "npcf_strafe_ace",
      "--feature",
      "npcf_missile_swarm_ace",
      "--name",
      "Overloaded Ace",
      "--combatant-id",
      "ace-overbudget",
    ),
  ).json!;
  expect(over.ok).toBe(true);
  const warnings: string[] = over.warnings ?? [];
  expect(warnings.some((w) => w.includes("class optional picks (3)") && w.includes("max 2")), JSON.stringify(warnings)).toBe(
    true,
  );

  // 3. Human + Grunt: Chaff/Weak overwrite hp/structure/stress to 1 over the class's base values.
  const grunt = expectOk(
    await addNpc("human", "--tier", "1", "--template", "grunt", "--name", "Grunt", "--combatant-id", "grunt"),
  ).json!;
  expect(compositionWarnings(grunt.warnings)).toEqual([]);
  expect(grunt.added.base.maxHp).toBe(1);
  expect(grunt.added.base.maxStructure).toBe(1);
  expect(grunt.added.base.maxStress).toBe(1);

  // The synced authoritative state holds the three NPCs.
  const deployed = ["ace-overbudget", "grunt", "vet-ace"];
  expect(await combatantIds()).toEqual(deployed);

  // Structural fails: an unresolvable --template, and a real feature id not offered as optional.
  const badTemplate = await addNpc("ace", "--template", "no_such_template_xyz");
  expectRejected(badTemplate, "no NPC template matching");
  expect(badTemplate.error?.error).toContain('"no_such_template_xyz"');
  expect(await combatantIds()).toEqual(deployed);

  const baseFeature = await addNpc("ace", "--feature", "npcf_ssc_flight_system_ace");
  expectRejected(baseFeature, "isn't offered as an optional feature by Ace");
  expect(baseFeature.error?.error).toContain('"npcf_ssc_flight_system_ace"');
  expect(await combatantIds()).toEqual(deployed);
});

test("npc-info resolves from packs alone, with no server running", async () => {
  // Kill the backend (and delete the world) first; npc-info needs neither.
  await world.down();
  const info = expectOk(await gm("encounter", "npc-info", "ace", "--packs", packs, "--json")).json!;
  expect(info.classId).toBe("npcc_ace");
  expect(info.baseFeatures.map((f: JsonRecord) => f.id)).toContain("npcf_missile_launcher_ace");
  expect(info.optionalFeatures.map((f: JsonRecord) => f.id)).toContain("npcf_bombing_bay_ace");
  expect(info.classBudget).toEqual({ sourceId: "npcc_ace", min: 0, max: 2 });
  const veteran = info.templates.find((t: JsonRecord) => t.id === "npct_veteran");
  expect(veteran?.ownBudget.min).toBe(1);
  expect(veteran?.ownBudget.max).toBe(1);
});

test("npc-info never offers a deprecated v3 feature as a pick, and add --npc refuses one (`npc-gaps` 2.5)", async () => {
  const info = expectOk(await gm("encounter", "npc-info", "archer", "--packs", packs, "--json")).json!;
  const optional = info.optionalFeatures.map((f: JsonRecord) => f.id);
  expect(optional).toContain("npcf_impending_threat_archer");
  expect(optional).not.toContain("npcf_moving_target_archer");
  const added = await addNpc("archer", "--name", "Archer", "--combatant-id", "arch", "--feature", "npcf_moving_target_archer");
  expect(added.exitCode).not.toBe(0);
  expect(`${added.stderr}${added.stdout}`).toContain("npcf_moving_target_archer");
});

test("add --npc with the Vehicle or Ship template tags the unit (`npc-gaps` 2.4)", async () => {
  const vehicle = expectOk(await addNpc("assault", "--template", "npct_vehicle", "--name", "Truck", "--combatant-id", "truck")).json!;
  expect(vehicle.added.base.npcTag).toBe("vehicle");
  const ship = expectOk(await addNpc("assault", "--template", "npct_ship", "--name", "Cutter", "--combatant-id", "cutter")).json!;
  expect(ship.added.base.npcTag).toBe("ship");
  const plain = expectOk(await addNpc("assault", "--name", "Plain", "--combatant-id", "plain")).json!;
  expect(plain.added.base.npcTag).toBeUndefined();
});
