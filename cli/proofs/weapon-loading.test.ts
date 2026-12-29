/**
 * LOADING (Lancer Core p.105: "This weapon must be reloaded after each use. Mechs can reload with
 * STABILIZE and some systems.") over the `lvtt` command surface, across four rounds. Ported from
 * `cli/scripts/weapon-loading.sh`.
 *
 * Loading state rides the combatant's `resources` bag as `loaded:<weaponInstanceKey>`, with
 * ABSENT = loaded (`decisions/0036`). Firing sets it to 0, Stabilize's `reload` secondary sets it
 * to 1, and undoing a shot restores true absence (no key at all, not a stored 1).
 *
 *   Round 1: fire the Hand Cannon (hit, unloaded), undo (key absent, HP refunded), re-fire.
 *   Round 2: first action is a Hand Cannon shot, rejected by the Loading wall; Stabilize reloads.
 *   Round 3: the Hand Cannon fires again and is unloaded again.
 *   Round 4: opening a Barrage with the unloaded Hand Cannon is rejected; opening with the Assault
 *            Rifle fires once and the Barrage auto-closes (the unloaded cannon is never offered).
 *
 * Every should-be-blocked call is the turn's first action, so the once-per-turn ledger
 * (`decisions/0052`) can't be the gate that rejects it. The target is a synthetic weaponless NPC
 * so R5 side-alternation reopens each round on the attacker; its `.lcp` is passed client-side
 * with `--packs`, as the script did.
 *
 * Dice: four resolved shots, each d20=15 (hits evasion 8) then 1d6=4. Rejections draw nothing.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "weapon-loading";
const HAND_CANNON = "mw_hand_cannon"; // Auxiliary, Loading + Reliable 1: spliced first -> manual:0
const ASSAULT_RIFLE = "mw_assault_rifle"; // Main, no Loading: spliced second -> manual:1
const HC_KEY = "manual:0";
const RIFLE_KEY = "manual:1";
const HC_RESOURCE_KEY = "loaded:manual:0";

let world: ProofWorld;
let gm: Lvtt;
let packsDir: string;

/** A weaponless Bystander NPC class (evasion 8, hp 30), outside the world's own packs folder. */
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
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Bystander Pack", author: "weapon-loading proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "weapon-loading.lcp"), zip);
}

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4, 15, 4, 15, 4, 15, 4] });
  gm = world.gm;
  packsDir = join(world.dir, "client-packs");
  await writeBystanderPack(packsDir);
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

/** The Hand Cannon's `loaded:` resource value, or `undefined` when the key is absent. */
function loaded(s: any): unknown {
  const resources = s.combatants.atk.current.resources ?? {};
  return Object.hasOwn(resources, HC_RESOURCE_KEY) ? resources[HC_RESOURCE_KEY] : undefined;
}

/** End atk's turn, run tgt's, and close the round so the next opens on atk. */
async function closeRound() {
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "tgt"));
  expectOk(await enc("end-turn", "tgt"));
  expectOk(await enc("end-round"));
}

test("loading: fire unloads, undo restores absence, Stabilize reloads, an unloaded weapon can't attack or open a Barrage", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "bystander", "--tier", "1", "--packs", packsDir, "--name", "Target", "--combatant-id", "tgt"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", HAND_CANNON));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", ASSAULT_RIFLE));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "3,0"));
  const start = await state();
  const maxHp: number = start.combatants.tgt.base.maxHp;
  // The frozen loadout: the cannon is Loading, the rifle is not, and no loaded:* key exists yet.
  const weapons = start.combatants.atk.base.weapons;
  expect(weapons.map((w: any) => w.loading ?? false)).toEqual([true, false]);
  expect(loaded(start)).toBeUndefined();

  // ROUND 1: fire -> hit, unloaded.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("attack", "atk", "tgt", "--weapon", HC_KEY));
  const after1 = await state();
  expect(loaded(after1)).toBe(0);
  expect(after1.combatants.tgt.current.hp).toBe(maxHp - 4);

  // Undo: true absence (no key), HP refunded.
  expectOk(await enc("undo"));
  const undone = await state();
  expect(Object.keys(undone.combatants.atk.current.resources ?? {})).not.toContain(HC_RESOURCE_KEY);
  expect(undone.combatants.tgt.current.hp).toBe(maxHp);

  // The undo refunded the action and the ledger: re-fire.
  expectOk(await enc("attack", "atk", "tgt", "--weapon", HC_KEY));
  expect(loaded(await state())).toBe(0);
  await closeRound();

  // ROUND 2: the turn's first action is a Hand Cannon shot, rejected by the Loading wall.
  expectOk(await enc("activate-unit", "atk"));
  const beforeReject = await state();
  expectRejected(await enc("attack", "atk", "tgt", "--weapon", HC_KEY), "is not loaded (Loading)");
  const afterReject = await state();
  expect(afterReject.combatants.tgt.current.hp).toBe(beforeReject.combatants.tgt.current.hp);
  expect(loaded(afterReject)).toBe(0);
  expect(afterReject.activation).toEqual(beforeReject.activation);

  // Stabilize (cool + reload) reloads the cannon.
  const stab = expectOk(await enc("stabilize", "atk", "--primary", "cool", "--secondary", "reload", "--json")).json!;
  expect(loaded(stab.state)).toBe(1);
  await closeRound();

  // ROUND 3: the reloaded cannon fires and is unloaded again.
  expectOk(await enc("activate-unit", "atk"));
  const beforeFire3 = await state();
  expectOk(await enc("attack", "atk", "tgt", "--weapon", HC_KEY));
  const after3 = await state();
  expect(loaded(after3)).toBe(0);
  expect(after3.combatants.tgt.current.hp).toBe(beforeFire3.combatants.tgt.current.hp - 4);
  await closeRound();

  // ROUND 4: an unloaded Loading weapon can't open a Barrage.
  expectOk(await enc("activate-unit", "atk"));
  const beforeBarrage = await state();
  expectRejected(
    await enc("barrage", "atk", "--weapon", HC_KEY, "--mounts", `${HC_KEY},${RIFLE_KEY}`, "--target", "tgt"),
    "is not loaded (Loading)",
  );
  const afterBarrageReject = await state();
  expect(afterBarrageReject.combatants.tgt.current.hp).toBe(beforeBarrage.combatants.tgt.current.hp);
  expect(afterBarrageReject.activation).toEqual(beforeBarrage.activation);

  // Opening with the rifle alone fires once and leaves no mid-attack lock. Only the rifle's mount is
  // committed, so this doesn't exercise the Loading exclusion in the auto-close predicate; that is
  // covered by the hasLegalBarrageContinuation Loading test in packages/rules/src/encounter/economy.test.ts.
  expectOk(await enc("barrage", "atk", "--weapon", RIFLE_KEY, "--mounts", RIFLE_KEY, "--target", "tgt"));
  const final = await state();
  expect(final.combatants.tgt.current.hp).toBe(beforeBarrage.combatants.tgt.current.hp - 4);
  expect(final.activation.turn?.attack ?? null).toBeNull();
});
