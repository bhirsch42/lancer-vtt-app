/**
 * Entry test — `tg_thrown` (mw_tactical_knife's Thrown{3}).
 *
 * Follows the `tg_heat_self` worked shape (`TESTING.md`) for a **recorded tag rider**:
 * **neither mechanism this tag names comes from the overlay at all.** `tag_extends_reach`
 * and `tag_forces_cover` both ride the frozen `WeaponProfile.tags` array INLINE —
 * `checkAttackRange` (`economy.ts`) and the cover-fold gate (`resolve.ts`) each read
 * `weapon.tags?.find/some(t => t.id === "tg_thrown")` directly, the same idiom `tg_seeking`'s
 * inline cover exemption uses (`authorable-tag-facets` Phase 3 generalized that special
 * case). So this entry test proves two things, in two halves:
 *
 *   1. **The shipped sidecar schema-validates as the recorded rider + advisory.** Loads
 *      this pack's own exported sidecar file (`../../../sidecar/overlay/tg_thrown.json`)
 *      through the schema gate (`parseOverlayEntry`) — the artifact we ship, not a TS
 *      copy — and asserts it is a single `modifier` clause carrying `mod.tag = { name:
 *      "thrown", val: {VAL} }` (the recorded rider, joining `RECORDED_TAG_RIDERS` in
 *      `coverage.ts`) PLUS `mod.advisory` (the drop-weapon-pending-retrieval honesty
 *      note — `LL0 DSL Primitives`'s DEFER tail: the engine does not stop an infinite
 *      re-throw, the GM enforces retrieval).
 *   2. **The behavioral proof — the engine's NATIVE path, bypassing the overlay
 *      entirely** (exactly like `tg_heat_self`'s entry test): a fixture `WeaponProfile`
 *      mirroring `mw_tactical_knife` (Threat-1 melee, `tags: [{ id: "tg_thrown", val: 3
 *      }]`) proves (a) `checkAttackRange` legalizes a throw at range ≤ 3 and rejects
 *      range 4 (mirrors `economy.test.ts`'s `tag_extends_reach` describe block fixture
 *      shape), and (b) the cover-fold gate in `resolve()` folds soft/hard cover onto the
 *      thrown attack, where a plain melee control with the SAME positions/terrain does
 *      not (mirrors `resolve.cover.test.ts`'s `THROWN_KNIFE` fixture shape). These two
 *      unit-level engine behaviors are already proven independently in `economy.test.ts`
 *      and `resolve.cover.test.ts` (Phase 3) — this entry test re-proves them against the
 *      SAME fixture shape as the authoring vertical slice, the way `tg_heat_self`'s
 *      entry test re-proves `selfHeat` against its own Thermal Lance fixture.
 *
 * Faithfulness (RAW Core p.105, mw_tactical_knife): "Thrown {VAL}: This melee weapon can
 * be thrown at targets within {VAL} spaces. Thrown attacks follow the rules for melee
 * attacks but are affected by cover..." — val 3 on the Tactical Knife, the only carrier
 * in the corpus.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
  thrownWeaponObjectId,
} from "@lancer-vtt/domain";
import { checkAttackRange, checkLoaded, diceInputSource, parseOverlayEntry, refereeIntent, resolve, scriptedDiceSource, SEED_OVERLAY, type GenericResolutionIntent } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** mw_tactical_knife's frozen profile (Threat-1 melee, Thrown{3}) — mirrors `economy.test.ts`/`resolve.cover.test.ts`'s own fixtures. */
const THROWN_KNIFE: WeaponProfile = {
  id: "mw_tactical_knife",
  name: "Tactical Knife",
  damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
  tags: [{ id: "tg_thrown", val: 3 }],
};

/** A plain (no `tg_thrown`) melee blade with identical range/damage — the cover-fold control. */
const PLAIN_BLADE: WeaponProfile = {
  id: "w_plain_blade",
  name: "Plain Blade",
  damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};

/** A placed Size-1 mech (attackBonus 0 — the d20 face IS the to-hit total pre-accuracy). */
function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A square arena with the given combatants + terrain (`{cell, cover}` pairs). */
function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

describe("tg_thrown — mw_tactical_knife's Thrown{3} extends reach past melee range AND folds cover", () => {
  const shipped = loadEntry("tg_thrown");

  test("the shipped entry schema-validates as the recorded thrown-tag rider + the owner's Retrieve action", () => {
    const VAL: number = "{VAL}" as unknown as number;
    expect(shipped).toEqual({
      id: "tg_thrown",
      effects: [
        { kind: "modifier", mod: { tag: { name: "thrown", val: VAL } } },
        { kind: "action", activation: "free", name: "Retrieve", usableBy: { side: "owner", within: 1 }, effect: [{ op: "despawn" }] },
      ],
    });
  });

  test("tag_extends_reach: a range-3 throw is LEGAL, a range-4 throw is REJECTED — Thrown{3} past the Threat-1 melee reach", () => {
    const s = arena([placed("A", squareCell(0, 0), [THROWN_KNIFE]), placed("B", squareCell(3, 0))]);
    expect(checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "mw_tactical_knife" })).toEqual({ ok: true, value: undefined });

    const sTooFar = arena([placed("A", squareCell(0, 0), [THROWN_KNIFE]), placed("B", squareCell(4, 0))]);
    const v = checkAttackRange({ state: sTooFar, attacker: "A", target: "B", weapon: "mw_tactical_knife" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("outside");
  });

  test("tag_forces_cover: a soft-cover cell folds -1 Difficulty onto the thrown attack (RAW carve-out from the melee-ignores-cover default)", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [THROWN_KNIFE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    const r = resolve({ state: s, intent: ATTACK("mw_tactical_knife"), input: diceInputSource(scriptedDiceSource([12, 5])) });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const toHit = r.steps.find((st): st is ToHitStep => st.op === "to_hit" && st.target === "B");
    expect(toHit?.cover).toBe("soft");
    expect(toHit?.statusAccuracy?.cover).toBe(-1);
  });

  test("control: an otherwise-identical plain melee weapon (no tg_thrown) still ignores the SAME cover cell", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [PLAIN_BLADE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    // No cover means no Difficulty d6: the d20 (12) hits, then the 1d3 damage (3).
    const r = resolve({ state: s, intent: ATTACK("w_plain_blade"), input: diceInputSource(scriptedDiceSource([12, 3])) });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const toHit = r.steps.find((st): st is ToHitStep => st.op === "to_hit" && st.target === "B");
    expect(toHit?.cover).toBeUndefined();
  });
});

describe("tg_thrown — the weapon lands downrange and must be retrieved (ll1-readiness 3.1)", () => {
  const overlay = { ...SEED_OVERLAY, tg_thrown: loadEntry("tg_thrown") };
  const KNIFE = "mw_tactical_knife";
  const OBJ = thrownWeaponObjectId("A", KNIFE);
  const ctx = (dice: number[] = []) => ({ actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });

  /** A (the knife) at (0,0) on its turn, B 3 spaces east; a throw that misses (d20 1). */
  function thrown(): EncounterState {
    let s = arena([placed("A", squareCell(0, 0), [THROWN_KNIFE]), { ...placed("B", squareCell(3, 0)), base: { ...placed("B", squareCell(3, 0)).base, allegiance: "npc" } }]);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const plan = refereeIntent(s, ATTACK(KNIFE) as GenericResolutionIntent, ctx([1]));
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  }

  test("a throw past Threat 1 lands the knife on the free space beside B nearest A, on A's side", () => {
    const s = thrown();
    expect(s.combatants[OBJ]).toMatchObject({ name: "Tactical Knife (thrown)", pos: squareCell(2, 0), deployedFrom: { combatantId: "A", entryId: "tg_thrown" } });
  });

  test("while it lies downrange the knife can't attack again", () => {
    const s = thrown();
    const plan = refereeIntent(s, ATTACK(KNIFE) as GenericResolutionIntent, ctx([1]));
    expect(plan.rejection?.message).toContain("lies downrange");
  });

  test("an adjacent melee swing is not a throw: nothing lands", () => {
    let s = arena([placed("A", squareCell(0, 0), [THROWN_KNIFE]), { ...placed("B", squareCell(1, 0)), base: { ...placed("B", squareCell(1, 0)).base, allegiance: "npc" } }]);
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const plan = refereeIntent(s, ATTACK(KNIFE) as GenericResolutionIntent, ctx([1]));
    expect(plan.finalState.combatants[OBJ]).toBeUndefined();
  });

  test("Retrieve is A's, only while adjacent; it clears the knife and the knife attacks again", () => {
    let s = thrown();
    const retrieve = (state: EncounterState) => refereeIntent(state, { type: "request_activate", actor: "A", action: "tg_thrown#Retrieve", target: OBJ } as RequestActivate as GenericResolutionIntent, ctx());
    expect(retrieve(s).rejection).toBeDefined(); // A is 2 spaces from the knife
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "A", to: squareCell(1, 0) })).state;
    const plan = retrieve(s);
    expect(plan.rejection).toBeUndefined();
    s = plan.finalState;
    expect(s.combatants[OBJ]).toBeUndefined();
    expect(checkLoaded({ state: s, attacker: "A", weapon: KNIFE }).ok).toBe(true);
  });
});
