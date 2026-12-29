/**
 * Smoke Charges' item-level `Limited 3` reaches the scene-wide usage wall over the real ws path
 * (`granted-action-usage-limits` Phase 1). Ported from `cli/scripts/smoke-charges-limited.sh`.
 *
 * RAW's `tg_limited: 3` lives on the SYSTEM item, not on `actions[]`; `spawn.ts`'s
 * `freezeActionCaps`/`actionLimited` read it and freeze a pooled
 * `limited: {max: 3, pool}` on `ms_pattern_a_smoke_charges:0` (`decisions/0202`). The spend lands
 * on the pool slot (the bare item id, `decisions/0123` D4).
 *
 *  1. Three throws succeed, one per turn across rounds 1-3 (staying clear of the separate
 *     once-per-turn wall), each at a fresh site so each mints a real `AreaEffect` (a repeat at a
 *     live site is an idempotent no-op that spends nothing).
 *  2. The fourth throw, first activation of a fresh turn with 2/2 actions open, is rejected with
 *     the scene-grain wall's wording.
 *  3. The rejection spends neither a charge nor an action point.
 *
 * No dice: Smoke Charges is a pure area-create. Everything runs as the GM.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "smoke-limited";
const POOL = "ms_pattern_a_smoke_charges";
const ACTION = `${POOL}:0`;

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [], coreRulebookSidecar: true });
  gm = world.gm;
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

async function sceneUses(): Promise<unknown> {
  return (await state()).combatants.atk.current.affordanceState?.[POOL]?.uses;
}

async function actionsLeft(): Promise<unknown> {
  return (await state()).activation.turn.budget.actions;
}

/** The deterministic AreaEffect id is `atk:area:<site>` (`expiring-cell-effects` D8). */
async function areaLanded(site: string): Promise<boolean> {
  const area = (await state()).areaEffects?.[`atk:area:${site}`];
  return area !== undefined && area !== null;
}

/** `end_round` needs every able unit to have acted, so the NPCs take a bare turn each round. */
async function closeRound(): Promise<void> {
  expectOk(await enc("end-turn", "atk"));
  for (const n of ["n1", "n2", "n3"]) {
    expectOk(await enc("activate-unit", n));
    expectOk(await enc("end-turn", n));
  }
  expectOk(await enc("end-round"));
}

test("smoke charges: Limited 3 allows three throws, rejects the fourth on a fresh turn, and the rejection spends nothing", async () => {
  const packs = join(world.dir, "packs");
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Sam Vale", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Cloudbank", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", POOL));

  // The thrower is placed (the composite id's frozen actionRanges engages the site-range gate),
  // with one NPC per throw site, each Range 5 away and outside the other throws' Blast 2.
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Thrower", "--combatant-id", "atk"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "10,10"));
  for (const [id, name] of [["n1", "N1"], ["n2", "N2"], ["n3", "N3"]] as const) {
    expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", name, "--combatant-id", id));
  }
  expectOk(await enc("move", "--combatant", "n1", "--to", "15,10"));
  expectOk(await enc("move", "--combatant", "n2", "--to", "5,10"));
  expectOk(await enc("move", "--combatant", "n3", "--to", "10,15"));

  // The real freeze put a scene-grain Limited{3} cap on the shipped system's action.
  const affordance = ((await state()).combatants.atk.base.affordances ?? []).find((a: JsonRecord) => a.key === ACTION);
  expect(affordance?.limited).toMatchObject({ max: 3 });

  // Round 1: throw #1 at (15,10).
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", ACTION, "--site", "15,10"));
  expect(await sceneUses()).toBe(1);
  expect(await actionsLeft()).toBe(1);
  expect(await areaLanded("15,10")).toBe(true);
  await closeRound();

  // Round 2: throw #2 at (5,10).
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", ACTION, "--site", "5,10"));
  expect(await sceneUses()).toBe(2);
  expect(await areaLanded("5,10")).toBe(true);
  await closeRound();

  // Round 3: throw #3, the final charge, at (10,15).
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("activate", "atk", ACTION, "--site", "10,15"));
  expect(await sceneUses()).toBe(3);
  expect(await areaLanded("10,15")).toBe(true);
  await closeRound();

  // Round 4: a fresh turn with the whole budget open, so neither the once-per-turn wall nor an
  // over-budget wall can be what rejects the fourth throw.
  expectOk(await enc("activate-unit", "atk"));
  const budgetBefore = await actionsLeft();
  expect(budgetBefore).toBe(2);
  const areasBefore = (await state()).areaEffects;
  expectRejected(await enc("activate", "atk", ACTION, "--site", "15,10"), "already spent this action for the encounter");

  // The rejection is a true no-op: no charge, no action point, no area record touched.
  expect(await sceneUses()).toBe(3);
  expect(await actionsLeft()).toBe(budgetBefore);
  expect((await state()).areaEffects).toEqual(areasBefore);
});
