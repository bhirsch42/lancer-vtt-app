/**
 * Entry test — `tg_smart` (Nexus Hunter-Killer vertical slice).
 *
 * Smart is a **frozen-profile mechanic, not an overlay-gathered one** (`weapon-tag-
 * mechanics` Phase 2, decisions 10-11, RAW Core p.105): "all attacks with this weapon —
 * including melee and ranged attacks — use the target's E-DEFENSE instead of EVASION.
 * Targets with no E-DEFENSE count as having 8 E-DEFENSE." `resolve.ts`'s to-hit branch
 * reads `weapon.smart` — a boolean the weapon-freeze pipeline (`weaponProfile.ts`'s
 * `freezeProfileCore`) already flattens from `tagById("tg_smart") !== undefined` at
 * spawn/equip time, exactly like AP/Overkill/Reliable. The defense-stat SELECTION
 * (`vs`/`defense` on the `ToHitStep`) is engine-native math — it does not run through the
 * overlay's modifier-fold at all (`tag` is not in `FOLDED_MODIFIER_FACETS`).
 *
 * So unlike `tg_inaccurate` (whose −1 Difficulty IS gathered from the overlay), this
 * entry is a **recorded `tag` rider ONLY** (`{ mod: { tag: { name: "smart" } } }`)
 * — the AP/Overkill pattern: the authored *source* of the frozen flag, never a second
 * copy of the mechanism (which would double-apply — there is nothing left to double, since
 * the swap is already unconditional on `weapon.smart`). Consequently the "control" this
 * entry test isolates is **not** entry-present vs. entry-absent (both resolve identically,
 * proven below) but **Smart-tagged weapon vs. a plain weapon** — the actual variable the
 * RAW rule swaps on.
 *
 *   1. **Load the SHIPPED pure data**, schema-gate it (`parseOverlayEntry`) — the entry test
 *      validates the artifact we ship, not a TS copy.
 *   2. **Setup.** A fixture Nexus Hunter-Killer (real GMS stats: 1d6 kinetic, Range 10,
 *      `smart: true` + `tags: [{ id: "tg_smart" }]`, the weapon-freeze precedent — no core
 *      LCP is vendored, so the stat block is a fixture) vs. a target whose Evasion (16) and
 *      E-Defense (8) DIFFER so the swap is observable: a total of 12 (d20 10 + Grit 2) HITS
 *      E-Defense (8) but MISSES Evasion (16) — the swap changes the actual outcome, not
 *      just the recorded label.
 *   3. **Scripted dice + fixed intent.** Fire with a scripted d20.
 *   4. **End-state assertion.** The resolved `to_hit` step records `vs: "edef"` and
 *      `defense` = the target's E-Defense (8, not Evasion's 16) when the weapon carries
 *      Smart — and this holds identically whether or not `tg_smart` is authored in the
 *      overlay (the two "WITH entry" / "WITHOUT entry" runs below are byte-identical,
 *      proving the swap is NOT overlay-driven). The **true** control — a plain (non-Smart)
 *      weapon on the identical roll — checks Evasion instead and MISSES, isolating Smart's
 *      actual mechanical effect from the overlay's (inert, record-only) presence.
 *
 * Faithfulness (RAW Core p.105): both GMS Nexus mounts (`mw_nexus_hunter_killer`,
 * `mw_nexus_light`) carry a bare `tg_smart` (no `{VAL}`) — Smart is a flag tag in 100% of
 * published Lancer content, so the entry is authored flat, matching AP/Overkill/Reliable's
 * `{ VAL }`-less recorded-rider shape.
 */
import { describe, expect, test } from "bun:test";
import { type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

/** The Nexus (Hunter-Killer)'s frozen profile (real GMS stats; the core LCP isn't vendored). */
const NEXUS_HUNTER_KILLER: WeaponProfile = {
  id: "mw_nexus_hunter_killer",
  name: "Nexus (Hunter-Killer)",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  smart: true,
  tags: [{ id: "tg_smart" }],
  range: [{ kind: "range", val: 10 }],
};

/** A plain rifle carrying NO Smart tag — the true control: same math, checks Evasion. */
const PLAIN_RIFLE: WeaponProfile = {
  id: "w_plain_rifle",
  name: "Plain Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** Fire A's given weapon at B (Evasion 16, E-Defense 8 — the two defenses DIFFER) and return the to_hit step. */
function fireAt(weapon: WeaponProfile, overlay: Record<string, OverlayEntry>): ToHitStep {
  const state = arena(combatant("A", { weapons: [weapon], evasion: 8, edef: 8 }), combatant("B", { weapons: [], evasion: 16, edef: 8 }));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay } }));
  return toHitStepOf(r);
}

describe("tg_smart — the Nexus Hunter-Killer's SMART checks E-Defense, not Evasion", () => {
  const shipped = loadEntry("tg_smart");

  test("the shipped entry schema-validates and is the flag-tag recorded rider", () => {
    expect(shipped).toEqual({ id: "tg_smart", effects: [{ kind: "modifier", mod: { tag: { name: "smart" } } }] });
  });

  test("firing the Smart Nexus resolves to_hit vs E-Defense (8), not Evasion (16)", () => {
    const toHit = fireAt(NEXUS_HUNTER_KILLER, { ...SEED_OVERLAY, tg_smart: shipped });
    expect(toHit.vs).toBe("edef");
    expect(toHit.defense).toBe(8);
  });

  test("Smart's defense-stat swap is engine-native — identical WITH or WITHOUT tg_smart authored in the overlay", () => {
    // Unlike tg_inaccurate, Smart's mechanism rides `weapon.smart` (frozen at weapon-freeze
    // time from the `tg_smart` tag, `weaponProfile.ts`), not the overlay's modifier-fold —
    // `tag` is a record-only facet (not in FOLDED_MODIFIER_FACETS). Proving the two runs are
    // byte-identical is the load-bearing claim this entry test makes for this entity.
    const withEntry = fireAt(NEXUS_HUNTER_KILLER, { ...SEED_OVERLAY, tg_smart: shipped });
    const withoutEntry = fireAt(NEXUS_HUNTER_KILLER, { ...SEED_OVERLAY });
    expect(withEntry).toEqual(withoutEntry);
  });

  test("control: the identical roll on a PLAIN (non-Smart) weapon checks Evasion (16) instead", () => {
    const toHit = fireAt(PLAIN_RIFLE, { ...SEED_OVERLAY, tg_smart: shipped });
    expect(toHit.vs).toBe("evasion");
    expect(toHit.defense).toBe(16);
    // Same d20 + bonus (12) beats E-Defense (8, a hit above) but misses Evasion (16) —
    // the swap changes the actual outcome, not just the recorded label.
    expect(toHit.result).toBe("miss");
  });
});
