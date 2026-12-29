/**
 * RELEASE of a prepared (held) action over the `lvtt encounter release` surface
 * (prepare-held-actions Phase 2, Lancer Core pp. 71-72: "when the trigger occurs, you may take the
 * readied action as a reaction"). Ported from `cli/scripts/prepare-held-actions-release.sh`.
 *
 * `release <preparer> <target>` sends a `request_attack` intent carrying `releasedBy`. The room
 * validates it against the armed hold (readied verb + weapon must match), then resolves it out of
 * turn, skipping every gate `prepare` already charged (no action point, no once-per-turn stamp, no
 * Ordnance re-check, no reaction spend) while re-checking fire-time legality (range, target,
 * loaded). A successful release folds `drop_prepare` into the same batch, so undo re-arms the hold.
 *
 *   Round 1: release with nothing held is rejected; the wrong weapon is rejected and the hold stays
 *            armed; the right weapon resolves out of turn and clears the hold; the preparer then
 *            Overwatches the same foe turn (release did not spend the reaction slot).
 *   Round 2: an out-of-range release is rejected, the hold stays armed, and the retry in range hits.
 *   Round 3: a release at a mech composes with the defender's Brace; undo reverses the whole batch
 *            (hold re-armed, HP/Braced/reaction restored); redo re-applies it without fresh dice.
 *   Round 4: a hold on the Loading Hand Cannon lapses at the preparer's next activation, and the
 *            weapon's `loaded:*` key is still absent (nothing consumed).
 *   Round 5: a release against a Brace-eligible target without `--choice` halts on the pending
 *            decision (exit 4) with HP and hold untouched; the pre-answered retry resolves.
 *
 * Every release runs as the GM (host key), which is the GM-release path this proves.
 *
 * Dice: every resolving attack draws to-hit d20=15, one Engaged difficulty d6 (atk and foe start
 * adjacent, so atk is Engaged throughout), then damage. Rejected attempts and undo/redo draw
 * nothing. Order: R1 release (dmg 4), R1 overwatch (4), R2 release (4), R3 release at def (6,
 * braced to 3), then the two Round 5 shots (4, 4). Verbatim from the script.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectNeedsDecision, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there, as the
// script did by running its seeding from that directory.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "prepare-held-actions-release";
const HC_KEY = "manual:0"; // mw_hand_cannon: Auxiliary, Loading, no Ordnance (spliced first)
const RIFLE_KEY = "manual:1"; // mw_assault_rifle: Main, Range 10, no Loading (spliced second)
const HC_RESOURCE_KEY = "loaded:manual:0";

let world: ProofWorld;
let gm: Lvtt;
let packsDir: string;

/**
 * The synthetic Foe NPC class (evasion 8). The script wrote it to a throwaway dir outside the world
 * and passed `--packs`; this keeps that shape (the dir sits inside the world folder only so
 * teardown removes it), so the server never loads it.
 */
async function writeFoePack(dir: string): Promise<void> {
  const npcClasses = [
    {
      id: "npcc_foe",
      name: "Foe",
      role: "Striker",
      stats: {
        hp: [300], evasion: [8], edef: [8], heatcap: [0],
        hull: [0], agility: [0], systems: [0], engineering: [0],
        size: [1], armor: [0], save: [10], speed: [4],
      },
    },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Release-Proof Pack", author: "prepare-held-actions Phase 2 proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "prepare-held-actions-release.lcp"), zip);
}

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 1, 4, 15, 1, 4, 15, 1, 4, 15, 1, 6, 15, 1, 4, 15, 1, 4] });
  gm = world.gm;
  packsDir = join(world.dir, "release-proof-packs");
  await writeFoePack(packsDir);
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

async function held(id: string): Promise<any> {
  return (await state()).activation.heldActions?.[id];
}

async function hp(id: string): Promise<number> {
  return (await state()).combatants[id].current.hp;
}

/** def's HP, whether it is Braced, and its reaction-ledger entry. */
async function defender(): Promise<{ hp: number; braced: boolean; reaction: unknown }> {
  const s = await state();
  const def = s.combatants.def;
  return {
    hp: def.current.hp,
    braced: (def.statuses ?? []).some((x: { name: string }) => x.name === "Braced"),
    reaction: s.activation.reactionSlot?.def,
  };
}

async function hcLoaded(): Promise<unknown> {
  return ((await state()).combatants.atk.current.resources ?? {})[HC_RESOURCE_KEY];
}

/** def and foe2 (fillers, never targeted) take their turns, then the round closes. */
async function closeRound() {
  expectOk(await enc("activate-unit", "def"));
  expectOk(await enc("end-turn", "def"));
  expectOk(await enc("activate-unit", "foe2"));
  expectOk(await enc("end-turn", "foe2"));
  expectOk(await enc("end-round"));
}

test("prepare-held-actions-release: out-of-turn release, fire-time re-checks, Brace composition, atomic undo/redo, lapse, pending-decision guard", async () => {
  // Setup: a level-0 pilot (attackBonus 0) and an Everest, spawned as atk and def, plus two Foes.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Preparer", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "0"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("resize-grid", "--width", "32", "--height", "8"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("add", "--npc", "foe", "--tier", "1", "--packs", packsDir, "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("add", "--npc", "foe", "--tier", "1", "--packs", packsDir, "--name", "Foe2", "--combatant-id", "foe2"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_hand_cannon"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "0,1"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "1,0"));
  expectOk(await enc("place", "--combatant", "foe2", "--to", "31,7"));
  const defHp0 = await hp("def");

  // ── Round 1 ──
  // 1. Release with nothing held is rejected, and nothing changes.
  const foeHpPre = await hp("foe");
  expectRejected(await enc("release", "atk", "foe", "--weapon", RIFLE_KEY), "not holding a prepared action");
  expect(await held("atk") ?? null).toBeNull();
  expect(await hp("foe")).toBe(foeHpPre);

  // 2. Prepare Skirmish with the Rifle.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", RIFLE_KEY, "--trigger", "when foe is in the open, fire"));
  expect((await held("atk"))?.readiedActionId).toBe("skirmish");

  // 3. On foe's turn, releasing with the wrong weapon is rejected; the hold stays armed.
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));
  expectRejected(await enc("release", "atk", "foe", "--weapon", HC_KEY), "doesn't match the readied weapon");
  expect((await held("atk"))?.readiedActionId).toBe("skirmish");
  expect(await hp("foe")).toBe(foeHpPre);

  // 4. The right weapon resolves out of turn: a 4-damage hit, narrated, and the hold clears.
  const foeHp0 = await hp("foe");
  const rel = expectOk(await enc("release", "atk", "foe", "--weapon", RIFLE_KEY));
  expect(rel.stdout).toContain("fires the Assault Rifle at Foe — HIT, 4 damage.");
  expect(rel.stdout).toContain("  RESULT    Foe takes 4 damage.");
  expect(rel.stdout).toContain("  HOLD      cleared");
  expect(rel.stdout).not.toContain("(hold cleared)");
  const foeHp1 = await hp("foe");
  expect(foeHp1).toBe(foeHp0 - 4);
  expect(await held("atk") ?? null).toBeNull();

  // 5. Release did not spend the reaction slot: atk Overwatches the same foe on the same turn.
  expectOk(await enc("attack", "atk", "foe", "--overwatch", "--weapon", RIFLE_KEY));
  expect(await hp("foe")).toBe(foeHp1 - 4);

  expectOk(await enc("end-turn", "foe"));
  await closeRound();

  // ── Round 2 ──
  // 6. Prepare Skirmish with the Rifle again.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", RIFLE_KEY, "--trigger", "when foe is in the open, fire"));
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));

  // 7. Foe out of the Rifle's range 10: the release is rejected and the hold stays armed.
  expectOk(await enc("place", "--combatant", "foe", "--to", "24,0"));
  const foeHpFar = await hp("foe");
  expectRejected(await enc("release", "atk", "foe", "--weapon", RIFLE_KEY), "outside");
  expect((await held("atk"))?.readiedActionId).toBe("skirmish");
  expect(await hp("foe")).toBe(foeHpFar);

  // 8. Back in range, the same release hits.
  expectOk(await enc("place", "--combatant", "foe", "--to", "1,0"));
  const foeHp3 = await hp("foe");
  expectOk(await enc("release", "atk", "foe", "--weapon", RIFLE_KEY));
  expect(await hp("foe")).toBe(foeHp3 - 4);
  expect(await held("atk") ?? null).toBeNull();

  expectOk(await enc("end-turn", "foe"));
  await closeRound();

  // ── Round 3 ──
  // 9. Prepare Skirmish with the Rifle, aimed at def (a mech, so Brace-eligible).
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", RIFLE_KEY, "--trigger", "when def drops its guard, fire"));
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));

  // 10. Release at def with Brace pre-answered: 6 halved to 3, Braced lands, reaction spent.
  expectOk(await enc("release", "atk", "def", "--weapon", RIFLE_KEY, "--choice", "brace:def=brace"));
  const braced = await defender();
  expect(braced.hp).toBe(defHp0 - 3);
  expect(braced.braced).toBe(true);
  expect(braced.reaction).toBe(0);
  expect(await held("atk") ?? null).toBeNull();

  // 11. Undo reverses the whole batch: def's HP, Braced and reaction, and atk's hold re-arms.
  expectOk(await enc("undo"));
  const undone = await defender();
  expect(undone.hp).toBe(defHp0);
  expect(undone.braced).toBe(false);
  expect(undone.reaction).not.toBe(0);
  const rearmed = await held("atk");
  expect(rearmed ?? null).not.toBeNull();
  expect(rearmed.readiedActionId).toBe("skirmish");

  // 12. Redo re-applies all of it without drawing fresh dice.
  expectOk(await enc("redo"));
  const redone = await defender();
  expect(redone.hp).toBe(defHp0 - 3);
  expect(redone.braced).toBe(true);
  expect(redone.reaction).toBe(0);
  expect(await held("atk") ?? null).toBeNull();

  expectOk(await enc("end-turn", "foe"));
  await closeRound();

  // ── Round 4 ──
  // 13. Prepare Skirmish with the Loading Hand Cannon; pristine, so no loaded:* key exists.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", HC_KEY, "--trigger", "when foe reloads, fire"));
  expect(await hcLoaded()).toBeUndefined();

  // 14. Never release; cycle to atk's own next activation.
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));
  expectOk(await enc("end-turn", "foe"));
  await closeRound();
  expectOk(await enc("activate-unit", "atk"));

  // 15. The hold lapsed, and the Hand Cannon is still loaded (nothing consumed).
  expect(await held("atk") ?? null).toBeNull();
  expect(await hcLoaded()).toBeUndefined();

  // ── Round 5 ──
  // 16. A release at def without --choice halts on the pending Brace decision; nothing applies.
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", RIFLE_KEY, "--trigger", "when def drops its guard again, fire"));
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));
  const defHp5 = await hp("def");
  const prompt = expectNeedsDecision(await enc("release", "atk", "def", "--weapon", RIFLE_KEY, "--json"));
  expect(prompt.json?.ok).toBe(false);
  expect(prompt.json?.needsDecision).toBeDefined();
  expect(await hp("def")).toBe(defHp5);
  expect((await held("atk"))?.readiedActionId).toBe("skirmish");

  // 17. The same release with Brace declined resolves and clears the hold.
  expectOk(await enc("release", "atk", "def", "--weapon", RIFLE_KEY, "--choice", "brace:def=decline"));
  expect(await hp("def")).toBeLessThan(defHp5);
  expect(await held("atk") ?? null).toBeNull();
});
