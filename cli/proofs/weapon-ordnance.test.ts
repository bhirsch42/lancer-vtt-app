/**
 * ORDNANCE (Lancer Core p.105: "This weapon can only be fired before the user moves or takes any
 * other actions on their turn, excepting PROTOCOLS ... this weapon can't be used against targets in
 * engagement with the user's mech, and cannot be used for OVERWATCH.") over the `lvtt` command
 * surface, across six rounds. Ported from `cli/scripts/weapon-ordnance.sh`.
 *
 * The firing window is a derived, cost-keyed predicate (`checkOrdnanceWindow` → `turnBudgetVirgin`):
 * open until the actor spends action or move points. Protocols and Overcharge cost no points, so
 * they leave it open. A Barrage continuation reads the window snapshot captured on the lock at
 * `open_attack`, not a live re-derive. The engaged-target reject is pairwise, and Overwatch is a
 * flat ban.
 *
 *   (stateless) Overwatch with the Railgun: rejected, no reaction spent.
 *   Round 1: the Railgun as the first action: accepted.
 *   Round 2: Boost first (spends an action point): the Railgun is rejected by the window.
 *   Round 3: Overcharge first (heat, no points): the Railgun fires.
 *   Round 4: a Protocol first (Active Camouflage): the Railgun fires.
 *   Round 5: a Barrage opened with the Assault Rifle, continued with the Railgun: both land.
 *   Round 6: the Railgun at the adjacent NPC is rejected (engagement); at the distant one it fires.
 *
 * Content: `mw_railgun` (Line 20, AP + Ordnance + Heat(Self) 2, no Loading) spliced first →
 * `manual:0`, `mw_assault_rifle` (no Ordnance) second → `manual:1`. The two NPCs are a synthetic
 * weaponless pack passed client-side with `--packs`, as the script did. Active Camouflage comes from
 * the shipped core-rulebook sidecar and is genuinely equipped (Metalmark LL3), after which the pilot
 * drops back to level 0 so attackBonus stays 0.
 *
 * Dice: a long "15,4" run, verbatim, so every draw is harmless regardless of how many a Line shot
 * pulls. Rejections draw nothing.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "weapon-ordnance";
const RAILGUN = "mw_railgun"; // Heavy, AP + Ordnance + Heat(Self) 2, no Loading: spliced first -> manual:0
const ASSAULT_RIFLE = "mw_assault_rifle"; // Main, Reliable 2, no Ordnance: spliced second -> manual:1
const RAIL_KEY = "manual:0";
const RIFLE_KEY = "manual:1";
const CAMO = "ms_active_camouflage";
// `scriptedDiceSource` throws on a face its die cannot roll, so the stream is hand-matched to the
// draws. A Railgun shot (Line 20 makes it an AREA weapon) draws its shared pool (base + crit d6),
// then its d20, then one Difficulty d6: 4,4,15,4.
//   rounds 1, 3 — one Railgun shot each                                   → 4,4,15,4 ×2
//   round 4 — Active Camouflage's 2 Heat (Self) crosses the cap (heat 5 → 7 of 6), so it overheats
//             as the protocol resolves, before the shot: the Overheating-table d6 (4 ⇒ Exposed),
//             then the Railgun shot                                        → 4, 4,4,15,4
//   round 5 Barrage — the Assault Rifle's d20, Difficulty d6, 1d6 damage → 15,4,4
//                     then the Railgun continuation                       → 4,4,15,4
//   round 6 — the Railgun at Target (the rejected shot draws nothing)    → 4,4,15,4
// followed by a 4,4,15,4 padding run.
const DICE = [
  ...[4, 4, 15, 4, 4, 4, 15, 4, 4, 4, 4, 15, 4, 15, 4, 4],
  ...Array.from({ length: 30 }, () => [4, 4, 15, 4]).flat(),
];

let world: ProofWorld;
let gm: Lvtt;
let packsDir: string;

/** Two weaponless NPC classes (evasion 8, hp 300): Target (placed far) and Close (placed adjacent). */
async function writeOrdnancePack(dir: string): Promise<void> {
  const stats = {
    hp: [300], evasion: [8], edef: [8], heatcap: [0],
    hull: [0], agility: [0], systems: [0], engineering: [0],
    size: [1], armor: [0], save: [10], speed: [4],
  };
  const npcClasses = [
    { id: "npcc_target", name: "Target", role: "Striker", stats },
    { id: "npcc_close", name: "Close", role: "Striker", stats },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Ordnance-Proof Pack", author: "weapon-ordnance proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "weapon-ordnance.lcp"), zip);
}

beforeEach(async () => {
  world = await ProofWorld.up({ dice: DICE, coreRulebookSidecar: true });
  gm = world.gm;
  packsDir = join(world.dir, "client-packs");
  await writeOrdnancePack(packsDir);
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

const hp = (s: JsonRecord, id: string): number => s.combatants[id].current.hp;

/** End atk's turn, run both NPCs' turns, and close the round so the next opens on atk. */
async function closeRound() {
  expectOk(await enc("end-turn", "atk"));
  for (const npc of ["tgt", "close"]) {
    expectOk(await enc("activate-unit", npc));
    expectOk(await enc("end-turn", npc));
  }
  expectOk(await enc("end-round"));
}

/**
 * Assert an attack record resolved against `target`. The script claims ACCEPT vs REJECT, not a hit
 * (atk is Engaged, so hits depend on how many dice a Line shot pulls), so this checks the target
 * got an outcome, not which one.
 */
function resolvedAgainst(r: JsonRecord, target: string) {
  expect(r.ok).toBe(true);
  expect(r.targets.map((t: JsonRecord) => t.target)).toContain(target);
  expect(["hit", "miss", "crit"]).toContain(r.targets.find((t: JsonRecord) => t.target === target).outcome);
}

/** Fire the Railgun at `target` and assert the shot was accepted and resolved. */
async function railgunFires(target: string) {
  resolvedAgainst(expectOk(await enc("attack", "atk", target, "--weapon", RAIL_KEY, "--json")).json!, target);
}

test("ordnance: first-action window (cost-keyed, protocols and overcharge exempt), Barrage snapshot, pairwise engagement, no Overwatch", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Gunner", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  // Earn the license and equip Active Camouflage at level 6, then drop both back to 0: the pilot
  // must be level 0 (attackBonus 0) at encounter time, and the equipped system survives.
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "metalmark", "--rank", "3"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", CAMO));
  expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "metalmark", "--rank", "0"));
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "0"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "target", "--tier", "1", "--packs", packsDir, "--name", "Target", "--combatant-id", "tgt"));
  expectOk(await enc("add", "--npc", "close", "--tier", "1", "--packs", packsDir, "--name", "Close", "--combatant-id", "close"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RAILGUN));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", ASSAULT_RIFLE));
  // tgt due north and far (never engaged), close due east and adjacent (engaged with atk). Neither
  // is on the other's line from atk, so a Line-20 shot at tgt never sweeps close.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "0,10"));
  expectOk(await enc("place", "--combatant", "close", "--to", "1,0"));

  // The frozen loadout: the Railgun carries ordnance:true, the Assault Rifle omits it.
  const start = await state();
  expect(start.combatants.atk.base.weapons.map((w: JsonRecord) => w.ordnance ?? false)).toEqual([true, false]);

  // Overwatch with Ordnance is a flat ban, checked before range, and spends no reaction.
  expectRejected(await enc("attack", "atk", "tgt", "--weapon", RAIL_KEY, "--overwatch"), "can never be used for Overwatch");
  const afterOverwatch = await state();
  expect(afterOverwatch.activation.reactionSlot?.atk).toEqual(start.activation.reactionSlot?.atk);
  expect(hp(afterOverwatch, "tgt")).toBe(hp(start, "tgt"));

  // ROUND 1: the Railgun as the turn's first action: the window is virgin.
  expectOk(await enc("activate-unit", "atk"));
  await railgunFires("tgt");
  await closeRound();

  // ROUND 2: Boost spends an action point, so the Railgun is rejected by the window.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("boost", "atk"));
  const boosted = await state();
  expectRejected(await enc("attack", "atk", "tgt", "--weapon", RAIL_KEY), "can only be fired before");
  const refused = await state();
  expect(hp(refused, "tgt")).toBe(hp(boosted, "tgt"));
  expect(refused.activation.turn.budget).toEqual(boosted.activation.turn.budget);
  await closeRound();

  // ROUND 3: Overcharge costs heat, not points, so the window stays open.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("overcharge", "atk"));
  await railgunFires("tgt");
  await closeRound();

  // ROUND 4: a Protocol costs no points, so the window stays open ("excepting Protocols").
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", `${CAMO}:0`));
  expect((await state()).combatants.atk.statuses.map((st: JsonRecord) => st.name)).toContain("Invisible");
  await railgunFires("tgt");
  await closeRound();

  // ROUND 5: the Assault Rifle opens a Barrage (the Full action spends the whole budget, closing the
  // live window); the Railgun continuation still fires off the lock's turn-virgin snapshot.
  expectOk(await enc("activate-unit", "atk"));
  const opener = expectOk(
    await enc("barrage", "atk", "--weapon", RIFLE_KEY, "--mounts", `${RIFLE_KEY},${RAIL_KEY}`, "--target", "tgt", "--json"),
  ).json!;
  resolvedAgainst(opener, "tgt");
  const opened = await state();
  expect(opened.activation.turn.attack).toMatchObject({ action: "barrage", weapons: [RIFLE_KEY], mounts: [RIFLE_KEY, RAIL_KEY] });
  // The opener's Full action is spent, so a live re-derive of the window would now read closed.
  expect(opened.activation.turn.budget.actionUses).toEqual({ barrage: 1 });
  expect(opened.activation.turn.budget.spent.actions).toBe(2);
  const continuation = expectOk(await enc("barrage", "atk", "--weapon", RAIL_KEY, "--target", "tgt", "--json")).json!;
  resolvedAgainst(continuation, "tgt");
  const closed = await state();
  // Both mounts fired, so the Barrage auto-closed.
  expect(closed.activation.turn.attack ?? null).toBeNull();
  await closeRound();

  // ROUND 6: the Railgun at the adjacent NPC is rejected (pairwise engagement, the window is
  // still virgin); the rejection costs nothing, so the same weapon then fires at the distant one.
  expectOk(await enc("activate-unit", "atk"));
  const virgin = await state();
  expectRejected(await enc("attack", "atk", "close", "--weapon", RAIL_KEY), "which is in engagement with");
  const afterEngaged = await state();
  expect(hp(afterEngaged, "close")).toBe(hp(virgin, "close"));
  expect(afterEngaged.activation.turn.budget).toEqual(virgin.activation.turn.budget);
  await railgunFires("tgt");
});
