/**
 * The "must be done first" window is COST-KEYED (action-ordering-audit Phase 1), on a real
 * Everest with a real `mw_howitzer` and the shipped core-rulebook sidecar. Ported from
 * `cli/scripts/ordnance-window.sh`.
 *
 * Ordnance (Core p.105, "before the user moves or takes any other actions on their turn,
 * excepting PROTOCOLS") and Protocol timing (p.62, "at the start of their turn") share one
 * predicate, `turnBudgetVirgin`, keyed on `TurnBudget.spent` (a counter from 0), not on the
 * remaining budget. Initiative and Overcharge GRANT a point and spend nothing, so the window stays
 * open; a Skirmish or a move spends, so it closes. Every acceptance is paired with a refusal from
 * the same fixture, so a predicate wired open or shut fails half of this:
 *
 *   R1  atk: Initiative → Howitzer ACCEPTED  |  pu: Skirmish → Power Up REJECTED
 *   R2  atk: Overcharge → Howitzer ACCEPTED  |  pu: Initiative → Power Up ACCEPTED
 *   R3  atk: Skirmish → Howitzer (Barrage) REJECTED  |  pu: move → Howitzer REJECTED
 *
 * Two Everests because Initiative is 1/scene. Each accepted Howitzer shot (Loading) is followed
 * by a Stabilize/reload so R3's refusal can only be the Ordnance window. R3 fires the Howitzer as a
 * Barrage so the once-per-turn Skirmish ledger isn't the wall.
 *
 * Synthetic content: a one-class NPC pack (distant target, evasion 5, 400 HP, no features) for the
 * round alternation, handed to `encounter add --npc --packs` as in the script.
 *
 * Dice: a long "4,3" run, verbatim. Accept-vs-reject is under test, never damage; every value is
 * ≤ 4 so Overcharge's 1d3 can't draw an overheat. Every shot misses (4 vs Evasion 5), which still
 * spends the point and the Loading charge.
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

const ENC = "ordnance-window";
const HOWITZER = "mw_howitzer"; // spliced 1st → manual:0
const RIFLE = "mw_assault_rifle"; // spliced 2nd → manual:1 (the Skirmish weapon)
const HOW_KEY = "manual:0";
const RIFLE_KEY = "manual:1";
const INITIATIVE = "everest_initiative";
const POWER_UP = "everest_hyperspec_fuel_injector";
/** Outside `<world>/packs/`, so only the CLI's `--packs` sees it, as in the script. */
const PACKS_SUBDIR = "ordnance-window-packs";

const DICE: number[] = Array.from({ length: 60 }, () => [4, 3]).flat();

async function seedTargetPack(worldDir: string): Promise<void> {
  const npcClasses = [
    {
      id: "npcc_target",
      name: "Target",
      role: "Striker",
      stats: {
        hp: [400], evasion: [5], edef: [5], heatcap: [0],
        hull: [0], agility: [0], systems: [0], engineering: [0],
        size: [1], armor: [0], save: [10], speed: [4],
      },
    },
  ];
  const zip = zipSync({
    "lcp_manifest.json": strToU8(JSON.stringify({ name: "Ordnance-Window Proof Pack", author: "ordnance-window proof", version: "1.0.0" })),
    "npc_classes.json": strToU8(JSON.stringify(npcClasses)),
    "npc_features.json": strToU8(JSON.stringify([])),
  });
  const dir = join(worldDir, PACKS_SUBDIR);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "ordnance-window.lcp"), zip);
}

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: DICE, coreRulebookSidecar: true, seed: seedTargetPack });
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

async function budget() {
  return (await state()).activation.turn.budget;
}

/** The acting unit's spend counter (the script's `assert_spent`). */
async function spent() {
  return (await budget()).spent;
}

/** The NPC's throwaway turn: activation alternates sides, so R1 lands it mid-round, R2/R3 open with it. */
async function npcTurn() {
  expectOk(await enc("activate-unit", "tgt"));
  expectOk(await enc("end-turn", "tgt"));
}

async function makeEverest(callsign: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign} Frame`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  return pilot.pilotId;
}

/** `isWeaponLoaded`: `current.resources["loaded:<key>"]`, absent = loaded. */
function howitzerLoaded(c: any): boolean {
  return (c.current.resources?.[`loaded:${HOW_KEY}`] ?? 1) >= 1;
}

function weapon(c: any, key: string) {
  return c.base.weapons.find((w: any) => (w.instanceId ?? w.id) === key);
}

test("ordnance-window: Initiative/Overcharge leave the window open; Skirmish and move close it, for Ordnance and Protocols alike", async () => {
  // ── setup: two real Everests with a Howitzer + Assault Rifle spliced on, and a distant NPC ──
  const pilotAtk = await makeEverest("Gunner");
  const pilotPu = await makeEverest("Sparks");
  expectOk(await enc("add", "--pilot", pilotAtk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilotPu, "--mech", "0", "--name", "Presser", "--combatant-id", "pu"));
  expectOk(await enc("add", "--npc", "target", "--tier", "1", "--packs", join(world.dir, PACKS_SUBDIR), "--name", "Target", "--combatant-id", "tgt"));
  for (const c of ["atk", "pu"]) {
    expectOk(await enc("edit-base", "--combatant", c, "--weapon", HOWITZER));
    expectOk(await enc("edit-base", "--combatant", c, "--weapon", RIFLE));
  }
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "pu", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "0,9")); // in range of both weapons, clear of Blast 2

  // The real frozen content (the script printed this; the port asserts it): the Howitzer is
  // Ordnance + Loading at manual:0, the Assault Rifle at manual:1 is not Ordnance.
  const s0 = await state();
  for (const id of ["atk", "pu"]) {
    const c = s0.combatants[id];
    expect(weapon(c, HOW_KEY)?.ordnance).toBe(true);
    expect(weapon(c, HOW_KEY)?.loading).toBe(true);
    expect(weapon(c, RIFLE_KEY)?.ordnance ?? false).toBe(false);
  }

  // ── ROUND 1 / atk: Initiative (grants +1 Quick, spends nothing), then the Howitzer FIRES ──
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", INITIATIVE));
  const afterInitiative = await budget();
  expect(afterInitiative.spent).toEqual({ actions: 0, move: 0 });
  expect(afterInitiative.actions).toBe(3);
  expectOk(await enc("attack", "atk", "tgt", "--weapon", HOW_KEY)); // the reported defect: this was refused
  expect(await spent()).toEqual({ actions: 1, move: 0 });
  expect(howitzerLoaded((await state()).combatants.atk)).toBe(false); // the shot really fired
  // Reload (Full action) so R3's refusal can never be a Loading reject.
  expectOk(await enc("stabilize", "atk", "--primary", "cool", "--secondary", "reload"));
  expect(howitzerLoaded((await state()).combatants.atk)).toBe(true);
  expectOk(await enc("end-turn", "atk"));
  await npcTurn(); // R1 opens PC-first, so the NPC falls between the two PCs

  // ── ROUND 1 / pu: Skirmish first, then Power Up is REJECTED (the paired Protocol refusal) ──
  expectOk(await enc("activate-unit", "pu"));
  expectOk(await enc("attack", "pu", "tgt", "--weapon", RIFLE_KEY));
  expect(await spent()).toEqual({ actions: 1, move: 0 });
  const puBefore = (await state()).combatants.pu;
  expectRejected(await enc("activate", "pu", POWER_UP), "can only activate this Protocol at the start of its turn");
  const puAfterReject = (await state()).combatants.pu;
  expect(puAfterReject.statuses.map((s: { name: string }) => s.name)).not.toContain("Power Up");
  expect(puAfterReject.statuses).toEqual(puBefore.statuses);
  expect(await spent()).toEqual({ actions: 1, move: 0 });
  expectOk(await enc("end-turn", "pu"));
  expectOk(await enc("end-round"));

  // ── ROUND 2 / atk: Overcharge (costs heat, not an action), then the Howitzer FIRES ──
  await npcTurn(); // R2 opens NPC-first
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("overcharge", "atk"));
  expect(await spent()).toEqual({ actions: 0, move: 0 });
  expectOk(await enc("attack", "atk", "tgt", "--weapon", HOW_KEY));
  expect(await spent()).toEqual({ actions: 1, move: 0 });
  expectOk(await enc("stabilize", "atk", "--primary", "cool", "--secondary", "reload"));
  expectOk(await enc("end-turn", "atk"));

  // ── ROUND 2 / pu: Initiative, then Power Up is ACCEPTED (the defect from the Protocol end) ──
  expectOk(await enc("activate-unit", "pu"));
  expectOk(await enc("activate", "pu", INITIATIVE));
  expect(await spent()).toEqual({ actions: 0, move: 0 });
  expectOk(await enc("activate", "pu", POWER_UP));
  expect((await state()).combatants.pu.statuses.map((s: { name: string }) => s.name)).toContain("Power Up");
  expectOk(await enc("end-turn", "pu"));
  expectOk(await enc("end-round"));

  // ── ROUND 3 / atk: Overcharge (window still open), Skirmish (closes it), then the Howitzer as
  //    a Barrage is REJECTED — loaded, in range, a different ledger id from the Skirmish ──
  await npcTurn(); // R3 opens NPC-first
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("overcharge", "atk"));
  expect(await spent()).toEqual({ actions: 0, move: 0 });
  expectOk(await enc("attack", "atk", "tgt", "--weapon", RIFLE_KEY));
  expect(await spent()).toEqual({ actions: 1, move: 0 });
  const r3Before = await state();
  expect(howitzerLoaded(r3Before.combatants.atk)).toBe(true); // so the wall can't be Loading
  expectRejected(
    await enc("barrage", "atk", "--weapon", HOW_KEY, "--mounts", HOW_KEY, "--target", "tgt"),
    "is Ordnance — can only be fired before",
  );
  const r3After = await state();
  expect(r3After.activation.turn.budget).toEqual(r3Before.activation.turn.budget);
  expect(r3After.combatants.tgt.current).toEqual(r3Before.combatants.tgt.current);
  expect(r3After.combatants.atk).toEqual(r3Before.combatants.atk);
  expectOk(await enc("end-turn", "atk"));

  // ── ROUND 3 / pu: MOVEMENT closes it too: move one cell, then the Howitzer is REJECTED ──
  expectOk(await enc("activate-unit", "pu"));
  expectOk(await enc("move", "--combatant", "pu", "--to", "3,0"));
  expect(await spent()).toEqual({ actions: 0, move: 1 });
  const puMoveBefore = await state();
  expectRejected(await enc("attack", "pu", "tgt", "--weapon", HOW_KEY), "is Ordnance — can only be fired before");
  const puMoveAfter = await state();
  expect(puMoveAfter.activation.turn.budget).toEqual(puMoveBefore.activation.turn.budget);
  expect(puMoveAfter.combatants.tgt.current).toEqual(puMoveBefore.combatants.tgt.current);
  expect(puMoveAfter.combatants.pu).toEqual(puMoveBefore.combatants.pu);
});
