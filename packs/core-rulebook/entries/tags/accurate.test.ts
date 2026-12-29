/**
 * Entry test — `tg_accurate` (Anti-Materiel Rifle vertical slice, D1 — `projects/
 * session-one-combat-readiness.md`).
 *
 * Mirrors `tg_inaccurate`'s entry test (`entries/tags/inaccurate.test.ts`, the H3
 * reference shape) exactly, sign flipped: same fixture-weapon convention (no core LCP is
 * vendored in this pack — written before `packs/core-rulebook` took its
 * `@lancer-vtt/compendium` dependency (2fb59e48) — so the weapon stat block below is a
 * fixture, matching the real compendium `mw_anti_materiel_rifle`'s GMS stats verbatim:
 * 2d6 kinetic, `tags: [tg_accurate, tg_ap, tg_loading, tg_ordnance]`, all four val-less,
 * per `reference/lancer-data/lib/weapons.json`), same `SEED_OVERLAY`-merge shape, same
 * shipped-artifact + control-run structure.
 *
 * **This entry test proves the CLAUSE fires correctly given the frozen tag ref is real** — it
 * does NOT itself exercise `freezeTagRefs` (`weaponProfile.ts:198-206`), which is where
 * D1's defect actually lived (all 11 shipped `tg_accurate` occurrences carry no `val`, and a
 * hand-built fixture here can't prove the freeze path collapses them correctly). That proof
 * lives at the engine layer, split for the identical dependency-boundary reason
 * `pg_mobility_hardsuit`'s entry test splits its own proof (see that file's header comment):
 * `packages/rules/src/encounter/tgAccurateRealSpawn.test.ts` spawns a REAL mech carrying the
 * REAL compendium AMR via `spawnMech` (which needs a real `Compendium` this pack doesn't
 * depend on) and fires it through `resolve()` — proving the fix reaches a player's actual
 * attack, not a shortcut around it. This pack-level entry test picks up exactly where that
 * engine proof leaves off, the same split `pg_mobility_hardsuit`/`ms_rapid_burst_jump_jet_
 * system` already establish.
 */
import { describe, expect, test } from "bun:test";
import { type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

/** The Anti-Materiel Rifle's frozen profile (real GMS stats; the core LCP isn't vendored). */
const ANTI_MATERIEL_RIFLE: WeaponProfile = {
  id: "mw_anti_materiel_rifle",
  name: "Anti-Materiel Rifle",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: true,
  overkill: false,
  reliable: 0,
  loading: true,
  ordnance: true,
  // The exact freezeTagRefs collapse shape for a val-less tag: a bare `{ id }`, no `val` —
  // the real AMR carries all four of these tags val-less in lancer-data.
  tags: [{ id: "tg_accurate" }, { id: "tg_ap" }, { id: "tg_loading" }, { id: "tg_ordnance" }],
};

/** Fire the attacker's AMR at the target under a given overlay; return the to_hit step. */
function fireAmr(overlay: Record<string, OverlayEntry>): ToHitStep {
  const state = arena(combatant("A", { weapons: [ANTI_MATERIEL_RIFLE] }), combatant("B", { weapons: [ANTI_MATERIEL_RIFLE] }));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };
  // `effects` is an EffectsConfig — the overlay rides its `.overlay` field (a bare map falls
  // back to SEED_OVERLAY). Enough scripted dice to cover d20 + an accuracy die + damage rolls.
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 3, 3, 3, 3])), actorId: "authority", effects: { overlay } }));
  return toHitStepOf(r);
}

describe("tg_accurate — the AMR's ACCURATE folds +1 accuracy onto the attacker", () => {
  const shipped = loadEntry("tg_accurate");

  test("the shipped entry schema-validates and is the flat +1 modifier", () => {
    expect(shipped).toEqual({ id: "tg_accurate", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] });
  });

  test("firing the AMR with tg_accurate modeled records +1 attacker accuracy", () => {
    // The real load shape: the seed overlay merged with the authored entry — sidecar
    // entries win on an id clash over the intrinsic SEED_OVERLAY (backend/src/world/rooms.ts:89-91),
    // which is what a real booted world's merged overlay does.
    const toHit = fireAmr({ ...SEED_OVERLAY, tg_accurate: shipped });
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    // An accuracy die was actually rolled + added (end-state: the roll got better).
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("control: with the tag NOT modeled (bare SEED_OVERLAY — the pre-fix {VAL} template binds VAL ?? 0), the same AMR records 0 — the +1 comes from the authored entry", () => {
    const toHit = fireAmr({ ...SEED_OVERLAY });
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });
});
