/**
 * SMART over the `lvtt` command surface (weapon-tag-mechanics Phase 2, Lancer Core p.105): attacks
 * with a Smart weapon check the target's E-Defense instead of Evasion, and a target with no
 * E-Defense counts as having 8. Ported from `cli/scripts/weapon-smart.sh`.
 *
 * The attacker is a level-0 pilot's Everest (attack bonus 0, so the d20 face is the to-hit total)
 * with the real `mw_assault_rifle` (no Smart, spliced first: `manual:0`) and `mw_nexus_light`
 * (`tg_smart` only, spliced second: `manual:1`). Two synthetic NPC targets: GAUGE (evasion 3,
 * edef 14) and NOEDEF (evasion 3, `edef` omitted from its class stats, so it freezes to 0).
 *
 *   Round 1: Assault Rifle vs GAUGE, d20=5 -> HIT vs Evasion 3.
 *   Round 2: Nexus Light vs GAUGE, the same d20=5 -> MISS vs E-Def 14.
 *   Round 3: Nexus Light vs NOEDEF, d20=6 -> MISS vs E-Def 8 (the fallback, not the raw 0).
 *
 * Every combatant activates and ends its turn each round (R5 alternation), as in the script.
 *
 * Dice: R1 to-hit 5 and damage 4; R2 to-hit 5; R3 to-hit 6 (a miss draws no damage die).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there, as the
// script did by running its seeding from that directory.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "weapon-smart";
const RIFLE_KEY = "manual:0";
const SMART_KEY = "manual:1";
/** The script kept its synthetic pack outside the world's `packs/` and passed it with `--packs`. */
const SMART_PACKS = "smart-packs";

async function seedSmartPack(worldDir: string): Promise<void> {
  const stats = { hp: [20], evasion: [3], heatcap: [0], hull: [0], agility: [0], systems: [0], engineering: [0], size: [1], armor: [0], save: [10], speed: [4] };
  const npcClasses = [
    { id: "npcc_gauge", name: "Gauge", role: "Striker", stats: { ...stats, edef: [14] } },
    // `edef` deliberately omitted: it freezes to 0 through readNpcStat's fallback.
    { id: "npcc_noedef", name: "Noedef", role: "Striker", stats },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Smart-Proof Pack", author: "weapon-smart proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  const dir = join(worldDir, SMART_PACKS);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "weapon-smart.lcp"), zip);
}

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [5, 4, 5, 6], seed: seedSmartPack });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

async function hp(id: string): Promise<number> {
  return (await state()).combatants[id].current.hp;
}

/**
 * The printed `TO HIT` line. The attack's `--json` record carries the outcome but not the roll
 * breakdown, so which defense stat the roll checked (`to_hit.vs`/`defense`) surfaces only in the
 * render: here the render is the claim, and the port pins the whole line, not a substring.
 */
function toHitLine(stdout: string): string | undefined {
  return stdout.split("\n").find((l) => l.trimStart().startsWith("TO HIT"))?.trim().replace(/\s+/g, " ");
}

async function closeRound(): Promise<void> {
  expectOk(await enc("end-turn", "atk"));
  for (const id of ["gauge", "noedef"]) {
    expectOk(await enc("activate-unit", id));
    expectOk(await enc("end-turn", id));
  }
  expectOk(await enc("end-round"));
}

test("weapon-smart: the same d20 hits vs Evasion with a plain weapon, misses vs E-Defense with a Smart one, and absent E-Defense reads as 8", async () => {
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", "Scanner", "--name", "Jane Doe", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", "0"));
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", "Big Steve", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", "mf_standard_pattern_i_everest"));

  const packs = join(world.dir, SMART_PACKS);
  expectOk(await enc("add", "--pilot", pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "gauge", "--tier", "1", "--packs", packs, "--name", "Gauge", "--combatant-id", "gauge"));
  expectOk(await enc("add", "--npc", "noedef", "--tier", "1", "--packs", packs, "--name", "Noedef", "--combatant-id", "noedef"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_nexus_light"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "gauge", "--to", "3,0"));
  expectOk(await enc("place", "--combatant", "noedef", "--to", "6,0"));

  // The frozen loadout and defense stats the rounds rely on: only the Nexus Light is Smart,
  // Gauge's edef is a real 14, and Noedef's froze to 0 (its class never declared one).
  const setup = await state();
  const weapons = setup.combatants.atk.base.weapons.map((w: { instanceId: string; smart?: boolean }) => ({ key: w.instanceId, smart: w.smart ?? false }));
  expect(weapons).toEqual([{ key: RIFLE_KEY, smart: false }, { key: SMART_KEY, smart: true }]);
  expect(setup.combatants.gauge.base).toMatchObject({ evasion: 3, edef: 14 });
  expect(setup.combatants.noedef.base).toMatchObject({ evasion: 3, edef: 0 });

  // Round 1: the plain Assault Rifle resolves vs Evasion. d20=5 >= 3 hits for the d6=4.
  expectOk(await enc("activate-unit", "atk"));
  const r1 = expectOk(await enc("attack", "atk", "gauge", "--weapon", RIFLE_KEY));
  expect(toHitLine(r1.stdout)).toBe("TO HIT d20 5 = 5 beats Evasion 3");
  expect(await hp("gauge")).toBe(16);
  await closeRound();

  // Round 2: the Smart Nexus Light, the same d20=5 at the same target, checks E-Defense 14 and
  // misses. Only the weapon's tag changed.
  expectOk(await enc("activate-unit", "atk"));
  const r2 = expectOk(await enc("attack", "atk", "gauge", "--weapon", SMART_KEY));
  expect(toHitLine(r2.stdout)).toBe("TO HIT d20 5 = 5 short of E-Def 14");
  expect(await hp("gauge")).toBe(16);
  await closeRound();

  // Round 3: Smart vs Noedef's frozen edef 0 reads it as 8. d20=6 would hit a raw 0; it misses 8.
  expectOk(await enc("activate-unit", "atk"));
  const r3 = expectOk(await enc("attack", "atk", "noedef", "--weapon", SMART_KEY));
  expect(toHitLine(r3.stdout)).toBe("TO HIT d20 6 = 6 short of E-Def 8");
  expect(await hp("noedef")).toBe(20);
  await closeRound();

  expect((await state()).activation.round).toBe(4);
});
