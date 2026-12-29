/**
 * Entry test — `pg_frag_grenades` (Frag Grenades, pilot gear — a thrown-area save-or-damage action).
 *
 * Follows the `tg_inaccurate`/`tg_heat_self` worked shape (`TESTING.md`), and reuses the
 * `ms_pattern_b_hex_charges` (HEX Charges) area-effects North Star (`seedEntries.ts`,
 * `forEach.test.ts`): a `quick` action whose body is a single `for_each` over a `disk`
 * selector anchored at the thrown `site`, each enumerated combatant forced onto an AGILITY
 * `force_save`, on-fail dealing flat 2 Explosive `extra_damage`. Unlike HEX Charges
 * (`select: "enemy"`, half-damage-on-pass, 1d6 explosive), Frag Grenades' prose says
 * "**Affected characters** must succeed on an Agility save or take 2 Explosive damage" — no
 * ally/enemy carve-out and no half-on-pass clause — so this entry authors `select: "character"`
 * (catches the thrower's own allies too) and a flat `amount: 2` with no `on_pass` branch.
 *
 * **The addressing gap this entry test documented as a PINNED regression is now CLOSED
 * (`sidecar-runtime-loading` Phase 1.2)** — kept below as the regression net, assertions
 * flipped. The entry is keyed by the bare pilot_gear compendium id
 * `pg_frag_grenades` — but the ENGINE's real runtime address for a
 * gear-granted action is the composite `<gearId>:<actionIndex>` id
 * (`spawn/pilot.ts`'s `freezePilotGearActionIds` mints `${gearId}:${i}` as the affordance key, pinned
 * by the pre-existing `spawn.test.ts:1599`). `loader.ts`'s `gatherActions` (the SAME lookup
 * `resolve.ts`'s `resolveActivate` calls) now falls back from an exact-match miss on a composite
 * `<bare>:<index>` id to the bare id — so the shipped entry below, keyed
 * `pg_frag_grenades`, DOES answer a real pilot's frozen
 * frozen affordance key (`pg_frag_grenades:0`) via that fallback. Part 3 below proves this is now a
 * live, present-tense fact: a pilot spawned with this gear is granted `pg_frag_grenades:0`, and
 * `gatherActions`/`enumerateActions` resolve it against the SAME shipped overlay that part 2
 * proves the atom content is fully correct under. This entry test is therefore both the content proof
 * AND the addressing-gap regression net: if the loader's fallback is ever removed or narrowed,
 * part 3's assertions are the ones that catch it.
 *
 *   1. **Load the SHIPPED pure data.** Reads this pack's own exported sidecar file
 *      (`../../../sidecar/overlay/pg_frag_grenades.json`) and runs it through the schema gate
 *      (`parseOverlayEntry`) — validates the artifact we ship, not a TS copy.
 *   2. **Content proof (isolated from addressing).** Activate the shipped entry DIRECTLY by its
 *      own id (`intent.action: "pg_frag_grenades"`) against a fixture arena — a thrower with a
 *      high `saveTarget` (DC 16) throws at a `site`; an ALLY and an ENEMY both sit inside Blast 1
 *      with a low save bonus (both FAIL, both take 2 Explosive) while a THIRD combatant outside
 *      Blast 1 is untouched, and a FOURTH inside the blast with a high save bonus PASSES and
 *      takes no damage. Control: the SAME arena with no `pg_frag_grenades` overlay entry present
 *      throws (`ResolveError`) — the effect is not free-floating engine behavior.
 *   3. **The addressing-gap regression net (now green — the loader fallback closed it).** A real
 *      pilot carrying this gear freezes one granted affordance keyed `"pg_frag_grenades:0"`, the
 *      composite `<gearId>:<actionIndex>` scheme (`spawn/pilot.ts`'s `freezePilotGearActionIds`, pinned
 *      independently by the pre-existing `spawn.test.ts:1599` — not re-proven here, just relied
 *      on). `gatherActions` (the SAME lookup `resolveActivate`/`enumerateActions` both call) is
 *      run directly against the shipped overlay with `entityId: "pg_frag_grenades:0"` (the real
 *      granted id) and now resolves ONE action — the composite→bare fallback finds the shipped
 *      entry, keyed by the bare id `pg_frag_grenades` — and the SAME call
 *      with `entityId: "pg_frag_grenades"` (this entry's own id) still resolves it directly (the
 *      fallback never shadows the exact match). Deliberately avoids
 *      `@lancer-vtt/compendium`/`spawnPilot` (not a dependency of this pack) — `gatherActions`
 *      needs only an `overlay`, so it isolates the addressing claim precisely without new package
 *      deps.
 *
 * Faithfulness (`reference/lancer-data/lib/pilot_gear.json` `pg_frag_grenades`): "Frag Grenade
 * (Grenade, Range 5, Blast 1): Affected characters must succeed on an Agility save or take 2
 * Explosive damage." Range 5 is gated by `checkActivateSiteRange` off the pilot's frozen
 * `actionRanges`, pinned in `packages/rules/src/encounter/spawn.test.ts`, not here.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  parseOverlayEntry,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  type EffectsConfig,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

// `agility` is the save ROLL BONUS the grenade's AGILITY save reads (`decisions/0163` —
// `saveBonusFor(c, "agility")`); `saveTarget` is the DC this actor IMPOSES when IT forces one.
// They were one overloaded `save` field until 2026-08-28, which is the defect that decision
// records.
type ActorSpec = { id: string; pos: ReturnType<typeof hexCell>; allegiance: "pc" | "npc"; agility: number; saveTarget?: number };

function actor({ id, pos, allegiance, agility, saveTarget }: ActorSpec): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, agility, saveTarget, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("pg_frag_grenades — thrown Blast 1 Agility save-or-2-Explosive, any character caught", () => {
  const shipped = loadEntry("pg_frag_grenades");

  test("the shipped entry schema-validates and is the HEX-Charges-shaped quick action", () => {
    expect(shipped).toEqual({
      id: "pg_frag_grenades",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "for_each",
              in: { shape: "disk", size: 1, origin: "site", select: "character" },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "agility",
                  on_fail: [{ op: "extra_damage", amount: 2, dtype: "explosive", target: "target" }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("catches ally AND enemy inside Blast 1 (no ally/enemy carve-out — RAW 'affected characters'), leaves the untouched combatant outside the blast alone", () => {
    const state = arena(
      // The grenade forces an AGILITY save, and since `decisions/0163` that is the axis the
      // defender's bonus is read from — so each fixture carries `agility`, not the deleted
      // flat `save`. The thrower keeps its `saveTarget` (the DC it imposes: 16).
      actor({ id: "A", pos: hexCell(0, 0, 0), allegiance: "pc", agility: 10, saveTarget: 16 }), // thrower — DC 16
      actor({ id: "ENEMY", pos: hexCell(2, 0, -2), allegiance: "npc", agility: 2 }), // in blast, low agility -> fails
      actor({ id: "ALLY", pos: hexCell(3, 0, -3), allegiance: "pc", agility: 2 }), // in blast, low agility -> fails, SAME side as thrower
      actor({ id: "TOUGH", pos: hexCell(1, 0, -1), allegiance: "npc", agility: 20 }), // in blast, high agility -> passes, no damage
      actor({ id: "FAR", pos: hexCell(6, 0, -6), allegiance: "npc", agility: 2 }), // outside Blast 1 of the site — untouched
    );
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "pg_frag_grenades", site: hexCell(2, 0, -2) };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, pg_frag_grenades: shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([1, 1, 1])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const saves = r.steps.filter((s) => s.op === "save") as { actor: string; result: string }[];
    expect(saves.map((s) => [s.actor, s.result]).sort()).toEqual([
      ["ALLY", "fail"],
      ["ENEMY", "fail"],
      ["TOUGH", "pass"],
    ]);
    // FAR (outside the disk) never appears at all.
    expect(saves.some((s) => s.actor === "FAR")).toBe(false);

    const hpDeltas = r.steps.filter((s) => s.op === "hp_delta") as { target: string; delta: number }[];
    expect(hpDeltas.map((h) => ({ target: h.target, delta: h.delta })).sort((a, b) => a.target.localeCompare(b.target))).toEqual([
      { target: "ALLY", delta: -2 },
      { target: "ENEMY", delta: -2 },
    ]);
    expect(hpDeltas.some((h) => h.target === "TOUGH" || h.target === "FAR")).toBe(false);
  });

  test("control: the SAME arena/intent with NO pg_frag_grenades overlay entry throws (not free-floating engine behavior)", () => {
    const state = arena(actor({ id: "A", pos: hexCell(0, 0, 0), allegiance: "pc", agility: 10, saveTarget: 16 }), actor({ id: "ENEMY", pos: hexCell(2, 0, -2), allegiance: "npc", agility: 2 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "pg_frag_grenades", site: hexCell(2, 0, -2) };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([1])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
  });

  test("REGRESSION NET (the addressing gap, now closed): the shipped entry (keyed pg_frag_grenades) resolves BOTH its own id AND the composite pg_frag_grenades:0 a real pilot's frozen base.actionIds actually carries", () => {
    const overlay = { ...SEED_OVERLAY, pg_frag_grenades: shipped };
    // The address a real pilot carrying this gear freezes (spawn.ts freezePilotGearActionIds's
    // `${gearId}:${i}` scheme, independently pinned by spawn.test.ts:1599) — gatherActions is the
    // SAME lookup resolveActivate/enumerateActions both call, and now falls back from an
    // exact-match miss on `<bare>:<index>` to the bare id (loader.ts, Phase 1.2).
    expect(gatherActions({ ownerId: "c1", entityId: "pg_frag_grenades:0", overlay })).toHaveLength(1);
    // The entry is STILL reachable under the bare id it is authored under — the
    // fallback only fires on a miss, it never shadows the exact match.
    expect(gatherActions({ ownerId: "c1", entityId: "pg_frag_grenades", overlay })).toHaveLength(1);
  });
});
