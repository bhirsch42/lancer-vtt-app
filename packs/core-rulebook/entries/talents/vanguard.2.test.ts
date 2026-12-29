/**
 * Entry test — `t_vanguard:2` (Vanguard rank 2 "See-Through Seeker"): "As long as you have line of
 * sight, you ignore both soft and hard cover when using CQB weapons to attack targets within
 * Range 3."
 *
 * A modifier gated like rank 1 (a CQB weapon, the target within Range 3) grants `ignoreCover`, and
 * the attack drops the cover term. Pinned: through soft and hard cover at Range 2 the to-hit carries
 * no cover penalty; at Range 4, with a non-CQB weapon, or with the entry out of the overlay, the
 * real penalty stands.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, applyEncounter, squareCell, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "t_vanguard:2";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

const CQB: WeaponProfile = { id: "mw_plain_cqb", name: "Plain CQB Weapon", type: "CQB", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] };
const RIFLE: WeaponProfile = { ...CQB, id: "mw_plain_rifle", name: "Plain Rifle", type: "Rifle" };

/** A fires at B `at` spaces off, a cover cell beside B on the line. */
function fire(args: { cover: "soft" | "hard"; at?: number; weapon?: WeaponProfile; overlay?: Record<string, OverlayEntry> }): ToHitStep {
  const weapon = args.weapon ?? CQB;
  let state = arena(combatant("A", { weapons: [weapon], pos: squareCell(0, 0), pilotEffectIds: [ENTITY_ID] }), combatant("B", { pos: squareCell(args.at ?? 2, 0) }));
  state = unwrap(applyEncounter(state, { type: "set_terrain", actorId: "gm", cell: squareCell((args.at ?? 2) - 1, 0), terrain: customTerrainCell({ cover: args.cover }) })).state;
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 };
  return toHitStepOf(resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3, 3, 3])), actorId: "authority", effects: { overlay: args.overlay ?? OVERLAY } })));
}

describe("t_vanguard:2 — a CQB attack within Range 3 ignores cover", () => {
  test("the shipped entry is the CQB/Range-3-gated ignoreCover modifier", () => {
    expect(loadEntry(ENTITY_ID)).toEqual({
      id: ENTITY_ID,
      effects: [{ kind: "modifier", match: { family: "attack", weaponType: "CQB" }, condition: { op: "range_to", who: "target", relativeTo: "self", max: 3 }, mod: { ignoreCover: true } }],
    });
  });

  test("through soft and hard cover at Range 2, no cover penalty", () => {
    for (const cover of ["soft", "hard"] as const) expect(fire({ cover }).statusAccuracy?.cover ?? 0).toBe(0);
  });

  test("at Range 4, with a Rifle, or with the entry out of the overlay, the cover penalty stands", () => {
    expect(fire({ cover: "hard", at: 4 }).statusAccuracy?.cover).toBe(-2);
    expect(fire({ cover: "soft", weapon: RIFLE }).statusAccuracy?.cover).toBe(-1);
    expect(fire({ cover: "hard", overlay: SEED_OVERLAY }).statusAccuracy?.cover).toBe(-2);
  });
});
