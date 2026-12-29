/**
 * Start-of-turn NPC Recharge (Lancer Core p.281) over the `lvtt encounter` command surface, across
 * three consecutive NPC turns. Ported from `cli/scripts/npc-recharge.sh`.
 *
 *   "Recharge N+: once this system or weapon has been used, it can't be used again until it is
 *   recharged. At the start of this NPC's turn, roll 1d6 ... Only ONE roll is required for each
 *   NPC ... a roll of 5 will recharge both."
 *
 *   Round 1: fire the Cannon (Recharge 4+): hit, and it becomes discharged.
 *   Round 2: the start-of-turn tick (riding `activate_unit`) rolls d6=1, too low for 4+, so the
 *            Cannon stays discharged and firing it is rejected. The Missile (Recharge 5+) fires and
 *            is now discharged too.
 *   Round 3: ONE d6=4 covers both: the Cannon clears (4 >= 4), the Missile does not (4 < 5), so
 *            the Missile is rejected and the Cannon fires. Undoing that shot restores the pre-shot
 *            state: the Cannon is un-fired again, the HP comes back.
 *
 * Each "should be blocked" shot is that turn's FIRST action, so the once-per-turn ledger
 * (`decisions/0052`) can't be the wall that rejects it; only `checkWeaponRecharge` can.
 *
 * Synthetic content: no shipped NPC data carries `tg_recharge`, so the test builds a one-class pack
 * with two flat-damage Recharge weapons and hands it to `encounter add --npc --packs` (client-side
 * compendium resolution; the server never reads it, as in the script).
 *
 * Dice: flat NPC damage draws no die, and rejected attempts draw nothing. Draws are: Cannon to-hit
 * d20=10 (vs evasion 8), round-2 tick d6=1, Missile to-hit 10, round-3 tick d6=4, Cannon to-hit 10.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there, as the
// script did by running its seeding from that directory.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "npc-recharge";
/** Outside `<world>/packs/`, so only the CLI's `--packs` sees it, as in the script. */
const PACKS_SUBDIR = "npc-recharge-packs";

async function seedRechargePack(worldDir: string): Promise<void> {
  const npcClasses = [
    {
      id: "npcc_recharge_test",
      name: "Recharge Test Hulk",
      role: "Striker",
      stats: {
        hp: [10], evasion: [8], edef: [8], heatcap: [0],
        hull: [0], agility: [0], systems: [0], engineering: [0],
        size: [1], armor: [0], save: [10], speed: [4],
      },
    },
  ];
  const npcFeatures = [
    {
      id: "npcf_recharge_cannon", name: "Recharge Cannon", type: "Weapon",
      origin: "npcc_recharge_test", base: true,
      damage: [{ type: "Kinetic", val: 3 }],
      attack_bonus: 0,
      range: [{ type: "Range", val: 10 }],
      tags: [{ id: "tg_recharge", val: 4 }],
      effect: "Recharge 4+ (test fixture).",
    },
    {
      id: "npcf_recharge_missile", name: "Recharge Missile", type: "Weapon",
      origin: "npcc_recharge_test", base: true,
      damage: [{ type: "Kinetic", val: 2 }],
      attack_bonus: 0,
      range: [{ type: "Range", val: 10 }],
      tags: [{ id: "tg_recharge", val: 5 }],
      effect: "Recharge 5+ (test fixture).",
    },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Recharge Test Pack", author: "npc-recharge proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify(npcFeatures)),
  });
  const dir = join(worldDir, PACKS_SUBDIR);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "npc-recharge.lcp"), zip);
}

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 1, 10, 4, 10], seed: seedRechargePack });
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

/** npc-atk's discharged affordance keys (sorted) and the target's HP. */
async function snapshot(): Promise<{ discharged: string[]; targetHp: number }> {
  const s = await state();
  const aff: Record<string, { discharged?: boolean }> = s.combatants["npc-atk"].current.affordanceState ?? {};
  return {
    discharged: Object.entries(aff).filter(([, v]) => v.discharged).map(([k]) => k).sort(),
    targetHp: s.combatants.target.current.hp,
  };
}

/** Close the NPC's turn, run the target's uneventful turn, and open the next round. */
async function closeRound() {
  expectOk(await enc("end-turn", "npc-atk"));
  expectOk(await enc("activate-unit", "target"));
  expectOk(await enc("end-turn", "target"));
  expectOk(await enc("end-round"));
}

test("npc-recharge: discharge on fire, a low tick keeps it spent, ONE tick roll covers every discharged weapon, undo restores", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. The synthetic NPC and a mech target, 5 apart: in Range 10, not adjacent (no Engaged).
  expectOk(await enc("add", "--npc", "recharge_test", "--tier", "1", "--packs", join(world.dir, PACKS_SUBDIR), "--name", "Recharge Hulk", "--combatant-id", "npc-atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("place", "--combatant", "npc-atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "5,0"));

  // The frozen loadout: two weapons, recharge targets 4 and 5, neither discharged.
  const weapons = (await state()).combatants["npc-atk"].base.weapons as { name: string; id: string; instanceId?: string; recharge?: number }[];
  expect(weapons.map((w) => [w.name, w.recharge])).toEqual([["Recharge Cannon", 4], ["Recharge Missile", 5]]);
  const cannon = weapons[0]!.instanceId ?? weapons[0]!.id;
  const missile = weapons[1]!.instanceId ?? weapons[1]!.id;
  const start = await snapshot();
  expect(start.discharged).toEqual([]);
  expect(start.targetHp).toBe(10);

  // 2-3. Round 1: activate (nothing discharged, so the tick draws no die), fire the Cannon: HIT, discharged.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "npc-atk"));
  expectOk(await enc("attack", "npc-atk", "target", "--weapon", cannon, "--choice", "brace:target=decline"));
  expect(await snapshot()).toEqual({ discharged: [cannon], targetHp: 7 });

  await closeRound();

  // 4. Round 2: the tick draws d6=1, too low for 4+: the Cannon stays discharged.
  expectOk(await enc("activate-unit", "npc-atk"));
  expect(await snapshot()).toEqual({ discharged: [cannon], targetHp: 7 });

  // 5. The turn's first action is the still-discharged Cannon: rejected by the Recharge wall, nothing applied.
  expectRejected(await enc("attack", "npc-atk", "target", "--weapon", cannon), "Recharge Cannon is discharged");
  expect(await snapshot()).toEqual({ discharged: [cannon], targetHp: 7 });

  // 6. The never-used Missile fires: HIT, now both are discharged.
  expectOk(await enc("attack", "npc-atk", "target", "--weapon", missile, "--choice", "brace:target=decline"));
  expect(await snapshot()).toEqual({ discharged: [cannon, missile].sort(), targetHp: 5 });

  await closeRound();

  // 7. Round 3: ONE d6=4 covers both: the Cannon clears (4 >= 4), the Missile does not (4 < 5).
  expectOk(await enc("activate-unit", "npc-atk"));
  expect(await snapshot()).toEqual({ discharged: [missile], targetHp: 5 });

  // 8. The turn's first action is the still-discharged Missile: rejected, nothing applied.
  expectRejected(await enc("attack", "npc-atk", "target", "--weapon", missile), "Recharge Missile is discharged");
  expect(await snapshot()).toEqual({ discharged: [missile], targetHp: 5 });

  // 9. The recharged Cannon fires again: HIT (5 -> 2), discharged again.
  expectOk(await enc("attack", "npc-atk", "target", "--weapon", cannon, "--choice", "brace:target=decline"));
  expect(await snapshot()).toEqual({ discharged: [cannon, missile].sort(), targetHp: 2 });

  // 10. Undo that shot: the discharge is an inverted resolved step, so the Cannon is back to
  // recharged (as the tick left it) and the HP is refunded.
  expectOk(await enc("undo"));
  expect(await snapshot()).toEqual({ discharged: [missile], targetHp: 5 });
});
