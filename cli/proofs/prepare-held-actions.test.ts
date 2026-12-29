/**
 * PREPARE (held actions) over the `lvtt` command surface (prepare-held-actions Phase 1, Lancer
 * Core pp. 71-72; `decisions/0069`). Ported from `cli/scripts/prepare-held-actions.sh`.
 *
 * Prepare is a quick action that readies another quick action against a trigger. It counts as
 * taking the readied action, so its restrictions apply at prepare time, and until the trigger
 * fires or the preparer's next turn it may not move, act, or react. Dropping the hold lifts the
 * lockout. Across six rounds:
 *
 *  1. Prepare Ram (weaponless synthetic verb): move, Skirmish and an Overwatch on foe's turn are
 *     all rejected while held; drop-prepare lifts the lockout and the same Overwatch lands.
 *  2. Move first, then Prepare Skirmish with the Ordnance Railgun: rejected by the turn-virgin
 *     window, checked at prepare time.
 *  3. Prepare Skirmish with the Rifle, drop it, then Skirmish: rejected by the once-per-turn
 *     ledger (drop lifts the lockout, not the ledger stamp).
 *  4. Open a Barrage, then Prepare Ram: rejected mid-attack.
 *  5. v1 scope (preparable === releasable): Boost and weaponless Quick Tech rejected, Ram allowed.
 *  6. A weaponless Skirmish prepare is rejected; move-then-Railgun is rejected by the window;
 *     Skirmish with the Rifle is allowed and records its weapon.
 *
 * Content: `mw_railgun` (Ordnance, no Loading) and `mw_assault_rifle` spliced onto a stock Everest
 * via `edit-base --weapon`, against a synthetic NPC "Foe" (evasion 8) from a minimal pack passed
 * with `--packs`. Pilot level 0, so the d20 face is the to-hit total: round 1's post-drop
 * Overwatch rolls 15 against evasion 8, a hit.
 *
 * Every move answers the Overwatch checkpoint inline (`move_checkpoint:overwatch:foe=decline`):
 * atk and foe start adjacent, and an unanswered move halts rather than applying.
 *
 * Everything runs as the GM (host key), as the script did. Dice, in draw order: round 1's
 * Overwatch draws its d20 (15) then its 1d6 damage (4); round 4's Railgun Barrage draws its two
 * d6 (4, 4) before its d20 (15, a hit). The eighteen `15,4` pairs after that are padding.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

// `fflate` is a dependency of packages/compendium, not of the cli; resolve it from there, as the
// script did by running its seeding from that directory.
const { zipSync, strToU8 } = createRequire(join(REPO_ROOT, "packages/compendium/package.json"))("fflate") as {
  zipSync: (files: Record<string, Uint8Array>) => Uint8Array;
  strToU8: (text: string) => Uint8Array;
};

const ENC = "prepare-held-actions";
const RAILGUN = "mw_railgun";
const ASSAULT_RIFLE = "mw_assault_rifle";
const RAIL_KEY = "manual:0"; // Ordnance, spliced first
const RIFLE_KEY = "manual:1"; // non-Ordnance, non-Loading, spliced second
const DECLINE_OVERWATCH = ["--choice", "move_checkpoint:overwatch:foe=decline"];

const DICE = [15, 4, 4, 4, ...Array.from({ length: 18 }, () => [15, 4]).flat()];

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  // The script staged its pack in a side directory passed via `--packs` (the server never loads it).
  packs = await mkdtemp(join(tmpdir(), "lvtt-prepare-held-actions-packs-"));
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
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Prepare-Proof Pack", author: "prepare-held-actions proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  await writeFile(join(packs, "prepare-held-actions.lcp"), zip);
  world = await ProofWorld.up({ dice: DICE });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

async function held(id: string): Promise<JsonRecord | undefined> {
  return (await state()).activation.heldActions[id];
}

/** Run a call that must be rejected with `reason`, and assert the encounter state is untouched. */
async function expectRejectedNoChange(reason: string, ...args: string[]): Promise<void> {
  const before = await state();
  expectRejected(await enc(...args), reason);
  expect(await state()).toEqual(before);
}

/**
 * A move rejected by the hold. Everything but the Overwatch-decline ledger is untouched: the
 * `--choice …=decline` answer is recorded as `record_move_reaction_decline` even though the move
 * itself is refused (observed on main; the script never looked at it).
 */
async function expectMoveRejectedNoChange(reason: string, ...args: string[]): Promise<void> {
  const withoutDeclines = (s: JsonRecord) => ({ ...s, activation: { ...s.activation, moveReactionDeclines: undefined } });
  const before = await state();
  expectRejected(await enc("move", ...args, ...DECLINE_OVERWATCH), reason);
  const after = await state();
  expect(before.combatants.atk.pos).toBeDefined();
  expect(after.combatants.atk.pos).toEqual(before.combatants.atk.pos);
  expect(withoutDeclines(after)).toEqual(withoutDeclines(before));
}

/** End atk's turn, run foe's turn, and close the round. */
async function passRound(): Promise<void> {
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));
  expectOk(await enc("end-turn", "foe"));
  expectOk(await enc("end-round"));
}

test("prepare: lockout, drop, prepare-time gates, v1 attack-shaped scope, and the weaponless-Skirmish bypass closure", async () => {
  // A level-0 pilot (attackBonus 0) in an Everest, and the synthetic Foe, adjacent.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Preparer", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "0"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "foe", "--tier", "1", "--packs", packs, "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "1,0"));

  // ROUND 1 — Prepare Ram, then move / action / reaction are all locked out.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("prepare", "atk", "--readied", "ram", "--trigger", "when foe moves adjacent, ram"));
  expect((await held("atk"))?.readiedActionId).toBe("ram");

  await expectMoveRejectedNoChange("holding a prepared", "--combatant", "atk", "--to", "0,1");
  await expectRejectedNoChange("holding a prepared", "attack", "atk", "foe");

  // Ending the turn is not blocked; on foe's turn atk's Overwatch is (the direct reaction-legality read).
  expectOk(await enc("end-turn", "atk"));
  expectOk(await enc("activate-unit", "foe"));
  await expectRejectedNoChange("holding a prepared", "attack", "atk", "foe", "--overwatch");

  // drop-prepare clears the hold, and the same Overwatch now lands (d20 15 vs evasion 8).
  expectOk(await enc("drop-prepare", "atk"));
  const dropped = await state();
  expect(dropped.activation.heldActions.atk ?? null).toBeNull();
  const foeHp = dropped.combatants.foe.current.hp;
  expectOk(await enc("attack", "atk", "foe", "--overwatch"));
  expect((await state()).combatants.foe.current.hp).toBeLessThan(foeHp);
  expectOk(await enc("end-turn", "foe"));
  expectOk(await enc("end-round"));

  // ROUND 2 — splice the Railgun + Rifle, move (dirties the window), then Prepare the Railgun: rejected.
  // Move away from foe: move_token recomputes Engagement, and an engaged Ordnance target is a separate reject.
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RAILGUN));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", ASSAULT_RIFLE));
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "3,0", ...DECLINE_OVERWATCH));
  await expectRejectedNoChange("ordnance", "prepare", "atk", "--readied", "skirmish", "--weapon", RAIL_KEY, "--trigger", "when foe attacks, fire back");
  expect(await held("atk")).toBeUndefined();
  await passRound();

  // ROUND 3 — Prepare Skirmish (Rifle), drop it, then Skirmish: rejected by the once-per-turn ledger.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", RIFLE_KEY, "--trigger", "when foe moves adjacent, fire"));
  expectOk(await enc("drop-prepare", "atk"));
  expect(await held("atk")).toBeUndefined();
  await expectRejectedNoChange("already used this action", "attack", "atk", "foe");
  await passRound();

  // ROUND 4 — open a Barrage, then Prepare Ram: rejected mid-attack.
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("barrage", "atk", "--weapon", RAIL_KEY, "--mounts", `${RAIL_KEY},${RIFLE_KEY}`, "--target", "foe"));
  await expectRejectedNoChange("mid-attack", "prepare", "atk", "--readied", "ram", "--trigger", "when foe moves adjacent, ram");
  expect(await held("atk")).toBeUndefined();
  expectOk(await enc("end-attack", "atk"));
  await passRound();

  // ROUND 5 — preparable === releasable: Boost and weaponless Quick Tech rejected, Ram allowed.
  expectOk(await enc("activate-unit", "atk"));
  await expectRejectedNoChange("not releasable", "prepare", "atk", "--readied", "boost", "--trigger", "when hit, boost away");
  await expectRejectedNoChange("not releasable", "prepare", "atk", "--readied", "quick_tech", "--trigger", "when foe is exposed, scan");
  expect(await held("atk")).toBeUndefined();
  expectOk(await enc("prepare", "atk", "--readied", "ram", "--trigger", "when foe closes in, ram"));
  expect((await held("atk"))?.readiedActionId).toBe("ram");
  expectOk(await enc("drop-prepare", "atk"));
  await passRound();

  // ROUND 6 — a fresh turn. A weaponless Skirmish prepare is rejected (it must name its weapon).
  expectOk(await enc("activate-unit", "atk"));
  await expectRejectedNoChange("Skirmish requires naming the weapon", "prepare", "atk", "--readied", "skirmish", "--trigger", "when foe is in the open, fire");
  expect(await held("atk")).toBeUndefined();

  // Move (the only thing dirtying this turn's window), then Prepare the Railgun: rejected by the window.
  expectOk(await enc("move", "--combatant", "atk", "--to", "5,0", ...DECLINE_OVERWATCH));
  await expectRejectedNoChange("ordnance", "prepare", "atk", "--readied", "skirmish", "--weapon", RAIL_KEY, "--trigger", "when foe attacks, fire back");
  expect(await held("atk")).toBeUndefined();

  // The positive path: Skirmish with the non-Ordnance Rifle is allowed and records its weapon.
  expectOk(await enc("prepare", "atk", "--readied", "skirmish", "--weapon", RIFLE_KEY, "--trigger", "when foe is in the open, fire"));
  const armed = await held("atk");
  expect(armed?.readiedActionId).toBe("skirmish");
  expect(armed?.weapon).toBe(RIFLE_KEY);
  expectOk(await enc("drop-prepare", "atk"));
});
