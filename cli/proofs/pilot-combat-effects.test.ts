/**
 * A pilot's ACTIVE / TRIGGERED effects (talent ranks + core bonuses) fire during a mech fight
 * through the same data path a weapon's effects use (pilot-combat-effects Phase 1 acceptance).
 * Ported from `cli/scripts/pilot-combat-effects.sh`.
 *
 * The spawn adapter freezes the pilot's cumulative talent-rank ids and core-bonus ids onto
 * `base.pilotEffectIds`; the resolver gathers them off the frozen combatant:
 *   A0  atk attacks def (not Impaired): d20=1 + grit 6 = 7 < evasion 8, MISS. No accuracy die.
 *   A1  d20=10 HIT, d6=3 damage; the TALENT rank-1 on-hit rider forces a Hull save (DC 16);
 *       def rolls d20=1, FAILS, gains Impaired. The pilot holds rank 2, so this proves the
 *       cumulative-rank freeze (a top-rank-only freeze would miss `t_combat_reflexes:1`).
 *   A2  def now Impaired: the CORE BONUS folds +1 accuracy (acc d6=2), so the SAME base d20=1
 *       becomes 9 >= 8, HIT, d6=4 damage. The talent save fires again with Impaired's own
 *       saveCheckBonus -1 as a Difficulty die: d20=20, diff d6=1, 19 >= 16, PASS, nothing lands.
 *   Undo A2 then A1: Impaired clears. Replay A1 in a fresh room: 10,3,1 reproduces Impaired.
 *
 * Synthetic content: no core talent or core bonus carries a combat-active effect in the free
 * data, so the world is seeded with a one-talent + one-core-bonus `.lcp` (so the allocations
 * validate) and a sidecar holding the two overlay entries those ids map to (the engine's
 * intrinsic seed entries were removed in `sidecar-runtime-loading` Phase 2.3).
 *
 * The defender's save bonus is 0 (a level-0 pilot's HULL), not the frame's `save: 10`, which is
 * the save target others roll against.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

/** The synthetic pack (so the talent + core bonus can be allocated) and the sidecar overlay that mechanizes them. */
async function seedWorld(worldDir: string): Promise<void> {
  const talents = [
    {
      id: "t_combat_reflexes",
      name: "Combat Reflexes",
      description: "A test-only talent whose ACTIVE effect (overlay id t_combat_reflexes:1): on a hit, the target must save (Hull) or be Impaired. Rank 2 here proves cumulative-rank freezing.",
      ranks: [
        { name: "Reflexes I", description: "On hit, the target saves (Hull) or is Impaired." },
        { name: "Reflexes II", description: "(no extra active effect — proves the rank-1 effect still fires at rank 2)." },
      ],
    },
  ];
  const coreBonuses = [
    {
      id: "cb_predators_instinct",
      name: "Predator’s Instinct",
      source: "GMS",
      description: "A test-only GMS core bonus whose ACTIVE effect (overlay id cb_predators_instinct): +1 Accuracy on your attacks while the target is Impaired.",
      effect: "+1 Accuracy vs an Impaired target.",
    },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Pilot Combat Effects Pack", author: "pilot-combat-effects proof", version: "1.0.0" })),
    "talents.json": strToU8(JSON.stringify(talents)),
    "core_bonuses.json": strToU8(JSON.stringify(coreBonuses)),
  });
  await mkdir(join(worldDir, "packs"), { recursive: true });
  await writeFile(join(worldDir, "packs", "pilot-combat-effects.lcp"), zip);

  const sc = join(worldDir, "sidecars", "pilot-combat-effects-fixture");
  await mkdir(join(sc, "overlay"), { recursive: true });
  await writeFile(join(sc, "overlay", "t_combat_reflexes-1.json"), JSON.stringify({ id: "t_combat_reflexes:1", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "force_save", stat: "hull", actor: "target", on_fail: [{ op: "add_status", status: "Impaired", target: "target", until: { kind: "turn", edge: "end", who: "target" } }] }] }] }));
  await writeFile(join(sc, "overlay", "cb_predators_instinct.json"), JSON.stringify({ id: "cb_predators_instinct", effects: [{ kind: "modifier", condition: { op: "has_status", who: "target", status: "Impaired" }, match: { family: "attack" }, mod: { attackerAccuracy: 1 } }] }));
  await writeFile(join(sc, "manifest.json"), JSON.stringify({ atomVocabVersion: 1, dependsOn: [], enriches: "pilot-combat-effects-fixture", entries: ["cb_predators_instinct", "t_combat_reflexes:1"], formatVersion: 1, id: "pilot-combat-effects-fixture", schemaVersion: 1 }));
}

let world: ProofWorld;
let gm: Lvtt;
beforeEach(async () => {
  // A0: 1 | A1: 10,3,1 | A2: 1,2,4,20,1 | replay A1: 10,3,1 (one stream across both rooms).
  world = await ProofWorld.up({ dice: [1, 10, 3, 1, 1, 2, 4, 20, 1, 10, 3, 1], seed: seedWorld });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

const ENC = "pce";
const ENC2 = "pce-replay";

/** The defender's HP and status names in a room, from the typed `encounter show` record. */
async function defender(encounter: string): Promise<{ hp: number; statuses: string[] }> {
  const def = expectOk(await gm("encounter", "show", "--encounter", encounter, "--json")).json!.state.combatants.def;
  return { hp: def.current.hp, statuses: (def.statuses ?? []).map((s: { name: string }) => s.name) };
}

test("pilot-combat-effects: talent on-hit rider lands Impaired, core-bonus +1 vs Impaired turns a miss into a hit, undo reverses, replay reproduces", async () => {
  // The attacker: level 12 (grit 6, save target 16), talent rank 2 + the GMS core bonus.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "12"));
  expectOk(await gm("roster", "set-talent", "--pilot", atk, "--talent", "t_combat_reflexes", "--rank", "2"));
  expectOk(await gm("roster", "set-core-bonus", "--pilot", atk, "--bonus", "cb_predators_instinct"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Hammerfall", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech, "--frame", "mf_standard_pattern_i_everest"));

  // The defender: a level-0 Everest (evasion 8, Hull save bonus 0).
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", def, "--level", "0"));
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sunderheart", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy both; spawnMech freezes the attacker's cumulative talent-rank ids + core-bonus id.
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", ENC));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", ENC));
  const start = await defender(ENC);
  expect(start.statuses).toEqual([]);

  // 2. A0: the control. Target not Impaired, so the +1 does not fold: base d20=1 MISSES.
  const a0 = expectOk(await gm("encounter", "attack", "atk", "def", "--encounter", ENC, "--json")).json!;
  expect(a0.hit).toBe(false);
  expect(a0.targets).toEqual([{ target: "def", outcome: "miss", damage: 0 }]);
  expect(await defender(ENC)).toEqual(start);

  // 3. A1: the talent's on-hit rider forces a Hull save; def fails it and gains Impaired. The
  // narrated SAVE and STATUS rows are the render claim (resolution-narration 3.1), so they are
  // asserted on the human output, in recorded order.
  const a1 = expectOk(await gm("encounter", "attack", "atk", "def", "--encounter", ENC)).stdout;
  const saveFail = a1.indexOf("SAVE      Defender Hull save   d20 1   = 1   short of DC 16 — FAIL");
  const statusRow = a1.indexOf("STATUS    Defender gains Impaired");
  expect(saveFail).toBeGreaterThanOrEqual(0);
  expect(statusRow).toBeGreaterThan(saveFail);
  const afterA1 = await defender(ENC);
  expect(afterA1.statuses).toEqual(["Impaired"]);
  expect(afterA1.hp).toBe(start.hp - 3);

  // 4. A2: def now Impaired, so the core bonus folds +1 accuracy and the same base d20=1 HITS.
  // The talent save fires again, with Impaired's own -1 as a Difficulty die, and PASSES: the
  // SAVE row is the only witness it fired, and no STATUS row follows.
  const a2 = expectOk(await gm("encounter", "attack", "atk", "def", "--encounter", ENC)).stdout;
  expect(a2).toMatch(/— HIT, [0-9]+ damage\./);
  expect(a2).toContain("SAVE      Defender Hull save   d20 20  − 1 Difficulty die   = 19   beats DC 16 — PASS");
  expect(a2).toContain("1 Difficulty net:  Impaired −1");
  expect(a2).not.toContain("STATUS    Defender gains");
  const afterA2 = await defender(ENC);
  expect(afterA2.hp).toBe(afterA1.hp - 4);
  expect(afterA2.statuses).toEqual(["Impaired"]);

  // 5. Undo A2, then A1: Impaired clears and HP returns to its pre-A1 value.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expect(await defender(ENC)).toEqual(start);

  // 6. Replay A1 in a fresh room with the same dice (10,3,1): the save fails again, Impaired lands.
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", ENC2));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", ENC2));
  expectOk(await gm("encounter", "attack", "atk", "def", "--encounter", ENC2));
  const replay = await defender(ENC2);
  expect(replay.statuses).toEqual(["Impaired"]);
  expect(replay.hp).toBe(start.hp - 3);
});
