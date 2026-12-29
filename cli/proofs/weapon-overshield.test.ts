/**
 * OVERSHIELD over the `lvtt` command surface (weapon-tag-mechanics Phase 4, Lancer Core p.105).
 * Ported from `cli/scripts/weapon-overshield.sh`.
 *
 * Overshield rides the per-combatant `resources` bag as `overshield` (absent reads as 0). The GM
 * grants it with `encounter overshield`, which keeps the highest value (no stacking). Damage drains
 * the shield after mitigation and before HP; overflow reaches HP; undo round-trips shield and HP.
 *
 * The attacker is an Everest with `mw_assault_rifle` spliced on (no Loading/Ordnance, so nothing but
 * Overshield gates the shots). The target is a synthetic weaponless NPC (evasion 8, HP 30) from a
 * throwaway `.lcp` passed with `--packs`, so each round can close on the NPC side and reopen on the
 * attacker.
 *
 * Dice: three resolved shots, each a d20 (15, a hit) then a d6 damage die: 4, 4 (the re-fire after
 * undo), 6. Grants and undo draw nothing.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there, as the
// script did by running its seeding from that directory.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "weapon-overshield";
const RIFLE_KEY = "manual:0";

/** The weaponless Bystander NPC pack, written outside the world and passed with `--packs`. */
async function writeBystanderPack(dir: string): Promise<void> {
  const npcClasses = [
    {
      id: "npcc_bystander",
      name: "Bystander",
      role: "Striker",
      stats: {
        hp: [30], evasion: [8], edef: [8], heatcap: [0],
        hull: [0], agility: [0], systems: [0], engineering: [0],
        size: [1], armor: [0], save: [10], speed: [4],
      },
    },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Bystander Pack", author: "weapon-overshield proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  await writeFile(join(dir, "weapon-overshield.lcp"), zip);
}

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  packs = await mkdtemp(join(tmpdir(), "lvtt-weapon-overshield-packs-"));
  await writeBystanderPack(packs);
  world = await ProofWorld.up({ dice: [15, 4, 15, 4, 15, 6] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** tgt's overshield (undefined when truly absent) and HP. */
async function target(): Promise<{ shield: unknown; hp: number; maxHp: number }> {
  const tgt = expectOk(await enc("show", "--json")).json!.state.combatants.tgt;
  return { shield: (tgt.current.resources ?? {}).overshield, hp: tgt.current.hp, maxHp: tgt.base.maxHp };
}

test("overshield: keep-highest grants, absorb before HP, undo round-trips, overflow reaches HP", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Aegis", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Bulwark", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "bystander", "--tier", "1", "--packs", packs, "--name", "Target", "--combatant-id", "tgt"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "3,0"));

  const pristine = await target();
  const maxHp = pristine.maxHp;
  expect(maxHp).toBe(30);
  expect(pristine.shield).toBeUndefined(); // true absence, which reads as 0

  // Grant 5, then 3 (no stack: stays 5), then 7 (replaces: 7).
  expectOk(await enc("overshield", "tgt", "--value", "5"));
  expect((await target()).shield).toBe(5);
  expectOk(await enc("overshield", "tgt", "--value", "3"));
  expect((await target()).shield).toBe(5);
  expectOk(await enc("overshield", "tgt", "--value", "7"));
  expect((await target()).shield).toBe(7);

  // Round 1: a 4-damage hit is absorbed in full (7 -> 3); HP untouched.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("attack", "atk", "tgt", "--weapon", RIFLE_KEY));
  const absorbed = await target();
  expect(absorbed.shield).toBe(3);
  expect(absorbed.hp).toBe(maxHp);

  // Undo refunds the drain (3 -> 7); HP still untouched.
  expectOk(await enc("undo"));
  const undone = await target();
  expect(undone.shield).toBe(7);
  expect(undone.hp).toBe(maxHp);

  // The undo refunded the budget, so the re-fire lands and is absorbed again (7 -> 3).
  expectOk(await enc("attack", "atk", "tgt", "--weapon", RIFLE_KEY));
  expect((await target()).shield).toBe(3);

  // Close round 1; round 2 reopens on atk.
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "tgt"));
  expectOk(await enc("end-turn", "tgt"));
  expectOk(await enc("end-round"));

  // Round 2: a 6-damage hit overflows — 3 absorbed (3 -> 0), 3 reaches HP.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("attack", "atk", "tgt", "--weapon", RIFLE_KEY));
  const overflow = await target();
  expect(overflow.shield).toBe(0);
  expect(overflow.hp).toBe(maxHp - 3);

  // Keep-highest over a drained shield: max(0, 2) = 2.
  expectOk(await enc("overshield", "tgt", "--value", "2"));
  expect((await target()).shield).toBe(2);
});
