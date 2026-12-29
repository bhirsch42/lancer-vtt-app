/**
 * A deployed NPC arrives ARMED (`npc-spawn-loadout` Phase 1.5). Ported from
 * `cli/scripts/npc-loadout.sh`.
 *
 * `encounter add --npc ace --tier 1` freezes the class `base_features` at spawn: Weapon features
 * into the resolvable `base.weapons` (flat tier damage at the weapon's own to-hit), the rest into
 * the display-only `base.npcFeatures`. The Ace then attacks with its frozen Missile Launcher and
 * the authority resolves it at +1 to-hit for the whole flat 4. The Launcher's Blast 1 entry routes
 * even this single-target attack through the area-fanout path, which halves nothing
 * (`decisions/0051` D2 as amended 2026-07-29). Undo restores the target's HP.
 *
 * The NPC `.lcp` is staged in its own packs dir passed via `--packs`, as the script did.
 * Everything runs as the GM. d20=15 is a hit (+1, <20 so no crit); the flat profile draws no
 * damage dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-loadout";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 15, 15] });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function hpOf(id: string): Promise<number> {
  const show = expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!;
  return show.state.combatants[id].current.hp;
}

test("a spawned Ace freezes its Missile Launcher and features, fires it for a whole flat 4, and undo restores HP", async () => {
  // 1. Deploy Ace (tier 1) and inspect the frozen loadout.
  const added = expectOk(
    await gm(
      "encounter", "add", "--npc", "ace", "--tier", "1", "--packs", packs,
      "--name", "Ace", "--combatant-id", "ace", "--encounter", ENC, "--json",
    ),
  ).json!;
  const base = added.added.base;
  const launcher = (base.weapons ?? []).find((w: { id: string }) => w.id === "npcf_missile_launcher_ace");
  expect(launcher).toBeDefined();
  expect(launcher.damage).toMatchObject({ count: 0, sides: 0, bonus: 4, type: "explosive" });
  expect(launcher.attackBonus).toBe(1);
  expect(launcher.range).toHaveLength(2);
  expect(launcher.range[0]).toMatchObject({ kind: "range", val: 10 });
  expect(launcher.range[1]).toMatchObject({ kind: "blast", val: 1 });
  const featNames = (base.npcFeatures ?? []).map((f: { name: string }) => f.name);
  expect(featNames).toContain("SSC Flight System");
  expect(featNames).toContain("Barrel Roll");

  // 2. A roster Everest target.
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "Target Pilot", "--json")).json!.pilotId;
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", "Bullseye", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("encounter", "add", "--pilot", pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "tgt", "--encounter", ENC));

  // 2b. Distance 4: within Range 10 and non-adjacent, so no engagement difficulty die.
  expectOk(await gm("encounter", "place", "--combatant", "ace", "--to", "0,0", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "tgt", "--to", "4,0", "--encounter", ENC));
  const hpBefore = await hpOf("tgt");

  // 3. The attack with the frozen Launcher: a hit for the whole flat 4.
  const atk = expectOk(
    await gm("encounter", "attack", "ace", "tgt", "--weapon", "npcf_missile_launcher_ace", "--encounter", ENC, "--json"),
  ).json!;
  expect(atk.hit).toBe(true);
  expect(atk.damage).toBe(4);
  expect(atk.beforeHp - atk.afterHp).toBe(4);

  // 4. The synced state agrees.
  expect(await hpOf("tgt")).toBe(hpBefore - 4);

  // 5. Undo restores the target's HP.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expect(await hpOf("tgt")).toBe(hpBefore);
});
