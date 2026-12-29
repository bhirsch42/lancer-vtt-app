/**
 * Entry test — `npcf_rampage_monstrosity` (Monstrosity, Trait, Recharge 5+, Quick Action, Core p.325).
 *
 * RAW: "[rules text omitted]
 *
 * ]." Rampage is an OPTIONAL mutation (no
 * `base: true` in the v3 fixture), so it fields only via `optionalFeatureIds` — the
 * `npcf_charge_cataphract` shape, not the `npcf_avalanche_charge_berserker` one.
 *
 * Mechanized as `move_self_toward_target {stat:"speed"} toward:"chosen"` → `for_each {origin:"site", size:1,
 * select:"character", where: not target_is self}` → `force_save {stat:"agility"}` → on fail
 * `{op:"damage", dtype:"kinetic", amount:{tier:[4,6,8]}}` → `advisory`. No `Trampling` or
 * `Disengaged` is planted: RAW scopes both exemptions to this one move, the statuses can't reach the
 * walk, and they'd over-grant for the rest of the turn.
 *
 * THREE gaps this file pins as ACTIVE assertions rather than comments, so each reddens the day the
 * engine closes it:
 *   1. Only the LANDING cell's neighbours are enumerated. A character the Monstrosity passed
 *      BESIDE en route is never saved (demand `enumerate_movement_path_cells`).
 *   2. The walk is stopped dead by an occupied space even though RAW walks through it (demand
 *      `per_walk_occupant_passthrough_override`: the walk has no per-move pass-through).
 *   3. The advisory fires verbatim and names both, so the un-built halves stay visibly un-built.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  findAffordance,
  grantedAffordanceKeys,
  squareCell,
  type Combatant,
  type DamageStep,
  type ForcedMoveStep,
  type SaveStep,
} from "@lancer-vtt/domain";
import {
  checkGrantedActionLegality,
  diceInputSource,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_rampage_monstrosity";
const ACTION_ID = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture. Rampage is an OPTIONAL mutation — it
 * only fields with `optionalFeatureIds` (`npcc_monstrosity` carries `optionalClassMin/Max: 1`).
 */
function spawnRealMonstrosity(
  combatantId: string,
  opts: { tier?: 1 | 2 | 3; pos?: Combatant["pos"]; rampage?: boolean } = {},
): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const monstrosityClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!monstrosityClass) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: monstrosityClass,
    tier: opts.tier ?? 1,
    compendium,
    ...(opts.rampage ? { optionalFeatureIds: [ENTITY_ID] } : {}),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return opts.pos !== undefined ? { ...r.value, pos: opts.pos } : r.value;
}

/** A bystander with no Armor, so a landed hit's number is the raw tier magnitude. */
function bystander(id: string, side: "pc" | "npc", pos: Combatant["pos"]): Combatant {
  return { ...combatant(id, { allegiance: side, armor: 0, pos }), id };
}

const ADVISORY =
  "RAMPAGE: two RAW halves are NOT automated. (1) PASS-THROUGH VICTIMS — RAW force-saves every character the Monstrosity PASSES THROUGH or ends adjacent to; only the characters adjacent to its LANDING cell are enumerated here, because nothing in the engine enumerates the cells a move swept. Roll an AGILITY save against the Monstrosity's save target BY HAND for every other character on or beside the path it just walked, and deal 4/6/8 kinetic on a failure. (2) MOVING THROUGH OCCUPIED SPACES — RAW moves freely through spaces occupied by other characters, but this walk is still stopped dead by an occupant, so a Rampage that halted short of its full SPEED must be walked the rest of the way BY HAND (it still may not END on an occupied space).";

describe("npcf_rampage_monstrosity — walks SPEED toward a chosen heading, then force-saves every character (allied included) adjacent to the LANDING cell for tier kinetic", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the authored Quick action", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "chosen", upTo: true },
            {
              op: "for_each",
              in: {
                shape: "disk",
                size: 1,
                origin: "site",
                select: "character",
                where: { op: "not", pred: { op: "target_is", who: "self" } },
              },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "agility",
                  actor: "target",
                  cause: "rampage",
                  on_fail: [{ op: "damage", target: "target", dtype: "kinetic", amount: { tier: [4, 6, 8] } }],
                },
              ],
            },
            { op: "advisory", message: ADVISORY },
          ],
        },
      ],
    });
  });

  test("reachability: Rampage is an OPTIONAL mutation — a base-spawned Monstrosity carries neither the feature nor the action without optionalFeatureIds", () => {
    const bare = spawnRealMonstrosity("mon");
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(grantedAffordanceKeys(bare.base.affordances)).not.toContain(ACTION_ID);
  });

  test("reachability: fielded WITH optionalFeatureIds, a real Monstrosity carries Rampage in npcFeatureEffectIds (Trait — never equippedSystems) and verifyEntryCarrier ACCEPTS it", () => {
    const mon = spawnRealMonstrosity("mon", { rampage: true });
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(mon.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
    const state = arena(mon);
    expect(verifyEntryCarrier({ state, combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("reachability CONTROL: the pilotEffectIds shortcut FAILS — verifyEntryCarrier rejects it and it mints no affordance, so it could never activate", () => {
    // The named false-clear shape (`ms_type_i_flight_system`'s own shipped mistake): an
    // `npcf_*` entry injected via `pilotEffectIds` instead of the vector it really rides.
    const fake = combatant("fake", { allegiance: "npc", pilotEffectIds: [ENTITY_ID] });
    const state = arena(fake);
    const verdict = verifyEntryCarrier({ state, combatantId: "fake", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe("npc_feature");
    expect(verdict.ok === false && verdict.reason).toContain("is not carried by combatant");
    expect(grantedAffordanceKeys(fake.base.affordances)).not.toContain(ACTION_ID);
  });

  test("the frozen affordance record carries the tg_recharge target (5) at EVERY tier, and Speed/Save scale 6/7/8 and 10/12/15 — which is why the clause authors {stat:\"speed\"} and no literal DC", () => {
    const expected = { 1: { speed: 6, save: 10 }, 2: { speed: 7, save: 12 }, 3: { speed: 8, save: 15 } } as const;
    for (const tier of [1, 2, 3] as const) {
      const mon = spawnRealMonstrosity("mon", { tier, rampage: true });
      // `decisions/0176`: the target rides the RECORD; `base.actionRecharge` was deleted.
      expect(findAffordance(mon.base.affordances, ACTION_ID)).toEqual({
        key: ACTION_ID,
        source: { kind: "granted", itemId: ENTITY_ID, index: 0 },
        name: "Rampage",
        recharge: 5,
      });
      expect(mon.base.speed).toBe(expected[tier].speed);
      expect(mon.base.saveTarget).toBe(expected[tier].save);
      expect(mon.base.size).toBe(1);
    }
  });

  test("interactive activation with no answer halts on a DIRECTION prompt naming the mover", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    const state = arena(mon);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("mon");
    expect(r.answerKind).toBe("direction");
  });

  test("THE MAIN VECTOR — answered re-submit: no Trampling or Disengaged outlives the move, the Monstrosity walks its full Speed 6, and the LANDING cell's neighbours (hostile AND allied) each roll an Agility save vs the Monstrosity's own save target; the failure takes 4 kinetic", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    // Landing cell for a Speed-6 walk from (0,0) toward (20,0) is (6,0).
    const landingFoe = bystander("landingFoe", "pc", squareCell(7, 0)); //   adjacent to the LANDING cell
    const landingAlly = bystander("landingAlly", "npc", squareCell(6, 1)); // adjacent to the LANDING cell, SAME side as the Monstrosity
    const state = arena(mon, landingFoe, landingAlly);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID, toward: squareCell(20, 0) };
    // Enumeration walks combatant ids in sorted order: landingAlly, landingFoe, mon. The
    // Monstrosity itself is excluded by the `where`, so exactly two saves are rolled.
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([2, 19])), actorId: "authority", effects: { overlay, interactive: true } }),
    );

    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);

    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!;
    expect(move.from).toEqual(squareCell(0, 0));
    expect(move.to).toEqual(squareCell(6, 0)); // Speed 6 at tier 1 — {stat:"speed"}, never a literal
    expect(move.distance).toBe(6);

    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    // `select:"character"` (NOT `"enemy"`): RAW says "Characters", so the Monstrosity's OWN
    // ally is a victim too. This is the assertion that discriminates the two selectors.
    expect(saves.map((s) => s.actor).sort()).toEqual(["landingAlly", "landingFoe"]);
    for (const s of saves) expect(s.against).toBe("agility");
    // The DC is the ACTIVATING actor's own saveTarget (tier-1 Monstrosity: 10), never the
    // bare fallback and never the victim's.
    for (const s of saves) expect(s.dc).toBe(10);
    expect(saves.find((s) => s.actor === "landingAlly")).toMatchObject({ d20: 2, result: "fail" });
    expect(saves.find((s) => s.actor === "landingFoe")).toMatchObject({ d20: 19, result: "pass" });

    // Only the failure is damaged, and for the TIER-1 magnitude read off the MONSTROSITY's
    // tier (`resolveMagnitude`'s `who ?? "self"`; `for_each` binds only `target`).
    const damages = r.steps.filter((s): s is DamageStep => s.op === "damage");
    expect(damages.map((d) => d.target)).toEqual(["landingAlly"]);
    expect(damages[0]).toMatchObject({ dtype: "kinetic", preMitigation: 4, armor: 0, final: 4, crit: false });

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["mon"]!.pos).toEqual(squareCell(6, 0));
    // "Biological" is the Monstrosity's spawn-time ROLE marker (`npcc_monstrosity.role`), already
    // on the sheet before this action fires; the clause adds nothing, so it's the whole list.
    expect(applied.combatants["mon"]!.statuses.map((s) => s.name).sort()).toEqual(["Biological"]);
    expect(applied.combatants["landingFoe"]!.current.hp).toBe(landingFoe.current.hp);
    expect(applied.combatants["landingAlly"]!.current.hp).toBe(landingAlly.current.hp - 4);
    expect(r.warnings).toContain(ADVISORY);
  });

  test("GAP 1 (demand enumerate_movement_path_cells) — the selector enumerates the LANDING cell's neighbours and NOT the START cell's, and a character passed BESIDE en route is never saved at all", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    const startNeighbour = bystander("startNeighbour", "pc", squareCell(0, 1)); // adjacent to the START cell
    const pathNeighbour = bystander("pathNeighbour", "pc", squareCell(3, 1)); //   adjacent to a SWEPT cell, RAW victim
    const landingFoe = bystander("landingFoe", "pc", squareCell(7, 0)); //         adjacent to the LANDING cell
    const state = arena(mon, startNeighbour, pathNeighbour, landingFoe);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: { overlay, interactive: true } }),
    );

    expect(r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!.to).toEqual(squareCell(6, 0));
    // EXACTLY one save, and it is the landing-adjacent one. `origin:"self"` would have picked
    // `startNeighbour` instead (`enumerateArea` resolves `"self"` off the FROZEN pre-move
    // `ctx.state` position); `origin:"site"` reads the endpoint `move_self_toward_target`
    // stashed. This assertion is what discriminates the two.
    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves.map((s) => s.actor)).toEqual(["landingFoe"]);

    // The un-built half stays visibly un-built: the swept-path victim is untouched by every
    // step, and the advisory says so out loud.
    expect(r.steps.some((s) => "target" in s && s.target === "pathNeighbour")).toBe(false);
    expect(r.steps.some((s) => "actor" in s && s.actor === "pathNeighbour")).toBe(false);
    expect(r.steps.some((s) => "target" in s && s.target === "startNeighbour")).toBe(false);
    expect(r.warnings.some((w) => w.includes("PASS-THROUGH VICTIMS") && w.includes("BY HAND"))).toBe(true);
  });

  test("GAP 2 (demand per_walk_occupant_passthrough_override) — an occupied space STOPS the walk dead (distance 0): RAW moves freely through it, but the walk has no per-move pass-through", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    const blocker = bystander("blocker", "pc", squareCell(1, 0)); // squarely on the ray, one step out
    const state = arena(mon, blocker);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([4])), actorId: "authority", effects: { overlay, interactive: true } }),
    );

    // `walkAndBackoff` backs off to the start.
    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!;
    expect(move.to).toEqual(squareCell(0, 0));
    expect(move.distance).toBe(0);

    // Landing == start, so the `where: not target_is self` guard is load-bearing here: the
    // Monstrosity sits inside its own disk-1 and must NOT force-save itself.
    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves.map((s) => s.actor)).toEqual(["blocker"]);
    expect(r.warnings.some((w) => w.includes("MOVING THROUGH OCCUPIED SPACES"))).toBe(true);
  });

  test("control: no character within 1 of the landing cell — the walk happens, no save fires, no dice are drawn for it", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    const far = bystander("far", "pc", squareCell(20, 20));
    const state = arena(mon, far);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    expect(r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!.distance).toBe(6);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
  });

  test("tier 3: the walk is Speed 8, the save DC is 15, and a failure takes the tier-3 magnitude (8 kinetic) — the {stat:\"speed\"} and {tier:[...]} reads are the MONSTROSITY's, not literals", () => {
    const mon = spawnRealMonstrosity("mon", { tier: 3, pos: squareCell(0, 0), rampage: true });
    const foe = bystander("foe", "pc", squareCell(9, 0)); // adjacent to the tier-3 landing cell (8,0)
    const state = arena(mon, foe);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([2])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    expect(r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!.distance).toBe(8);
    const save = r.steps.find((s): s is SaveStep => s.op === "save")!;
    expect(save).toMatchObject({ actor: "foe", against: "agility", dc: 15, result: "fail" });
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")).toMatchObject({ target: "foe", dtype: "kinetic", preMitigation: 8 });
  });

  test("the Recharge 5+ gate is REAL: legal before the activation, discharged into the affordance ledger by it, and REJECTED after — the checkWeaponRecharge-style wording", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    const state = arena(mon);
    expect(checkGrantedActionLegality({ state, actor: "mon", action: ACTION_ID, overlay })).toEqual({ ok: true, value: undefined });

    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["mon"]!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });

    const after = checkGrantedActionLegality({ state: applied, actor: "mon", action: ACTION_ID, overlay });
    expect(after.ok).toBe(false);
    expect(after.ok === false && after.error).toContain("discharged (Recharge 5+)");
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const mon = spawnRealMonstrosity("mon", { pos: squareCell(0, 0), rampage: true });
    const state = arena(mon);
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
