/**
 * Entry test — `tg_archaic` (Core p.105): "This weapon is old-fashioned and can't harm mechs."
 * Engine-native (`ll1-readiness` 3.1): the entry is empty and the attack spine reads the frozen tag
 * (`archaicCantHarm`).
 *
 * The weapon is `pg_archaic_ranged`'s frozen profile (Range 5, 1 kinetic, Archaic). A hit on a mech
 * (a Structure track) deals nothing and says why; the same hit on a pilot on foot (no Structure
 * track) and on a Biological NPC (a monstrosity is no mech) deals its 1. The control: the same
 * weapon without the tag hurts the mech.
 */
import { describe, expect, test } from "bun:test";
import { BIOLOGICAL_STATUS, squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, forecastAttack, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ARCHAIC_RANGED: WeaponProfile = { id: "pg_archaic_ranged", name: "Archaic Ranged", damage: { count: 0, sides: 0, bonus: 1, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }], tags: [{ id: "tg_archaic" }, { id: "tg_pilot_weapon" }] };
const PLAIN: WeaponProfile = { ...ARCHAIC_RANGED, id: "pg_plain_ranged", name: "Plain Ranged", tags: [] };

/** B as a mech (Structure track), a pilot (none), or a Biological NPC (a Structure track, but no mech). */
function target(as: "mech" | "pilot" | "biological"): Combatant {
  const b = combatant("B", { allegiance: "npc", kind: as === "pilot" ? "pilot" : as === "mech" ? "mech" : "npc", pos: squareCell(3, 0), evasion: 5 });
  return {
    ...b,
    base: { ...b.base, ...(as === "pilot" ? {} : { maxStructure: 4 }) },
    current: { ...b.current, ...(as === "pilot" ? {} : { structure: 4 }) },
    statuses: as === "biological" ? [{ name: BIOLOGICAL_STATUS, expiry: { kind: "until_removed" } }] : [],
  };
}

function hit(as: "mech" | "pilot" | "biological", weapon = ARCHAIC_RANGED) {
  const state = arena(combatant("A", { kind: "pilot", pos: squareCell(0, 0), weapons: [weapon] }), target(as));
  return resolvedOrThrow(resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([15])), actorId: "A", effects: { overlay: SEED_OVERLAY } }));
}
const hpLoss = (r: ReturnType<typeof hit>) => r.steps.flatMap((s) => (s.op === "hp_delta" && s.target === "B" ? [-s.delta] : [])).reduce((a, b) => a + b, 0);

describe("tg_archaic — can't harm mechs", () => {
  test("the shipped entry is empty: the rule is the engine's", () => {
    expect(loadEntry("tg_archaic")).toEqual({ id: "tg_archaic", effects: [] });
  });

  test("a hit on a mech deals nothing, and the resolution says why", () => {
    const r = hit("mech");
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "hit" });
    expect(hpLoss(r)).toBe(0);
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
    expect(r.warnings.some((w) => w.includes("can't harm mechs"))).toBe(true);
  });

  test("the same hit on a pilot on foot and on a Biological NPC deals its 1", () => {
    expect(hpLoss(hit("pilot"))).toBe(1);
    expect(hpLoss(hit("biological"))).toBe(1);
  });

  test("the forecast against a mech shows no damage, and against a pilot it does", () => {
    const forecast = (as: "mech" | "pilot") => {
      const state = arena(combatant("A", { kind: "pilot", pos: squareCell(0, 0), weapons: [ARCHAIC_RANGED] }), target(as));
      const f = forecastAttack(state, { attackerId: "A", targetId: "B", weapon: ARCHAIC_RANGED.id, overlay: SEED_OVERLAY });
      if ("illegal" in f) throw new Error(f.illegal);
      return f;
    };
    expect(forecast("mech").damage).toBeNull();
    expect(forecast("pilot").damage).not.toBeNull();
  });

  test("control: the same weapon without the tag hurts the mech", () => {
    expect(hpLoss(hit("mech", PLAIN))).toBe(1);
  });
});
