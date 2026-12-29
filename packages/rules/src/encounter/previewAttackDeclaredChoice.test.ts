/**
 * The engine-half proof that `previewAttackDeclaredChoice` (`resolve.ts`) still discovers an inner
 * `choose` prompt when the clause that carries it is gated behind `requiresOptIn`.
 *
 * The defect this guards: `t_walking_armory:1`'s real shape is ONE `on_attack_declared` clause
 * whose effect list IS the ammo `choose`, and that clause carries `requiresOptIn: true`.
 * `previewAttackDeclaredChoice` probes with a synthetic `request_attack` intent carrying NO
 * `choices`, so an ungrated probe would see the clause's `requiresOptIn` check (`triggerBus.ts`'s
 * `fireTrigger`) decline the whole clause, the inner `choose` would never run, and the preview
 * would silently return `undefined` — degrading the ammo pick from "preselect before target
 * selection" to a mid-resolution prompt. The probe therefore ASSUMES ACCEPTANCE of every
 * `requiresOptIn` rider the attacker+weapon carries (reusing `previewOptInRiders`'s own
 * enumeration), consistent with reading a checkbox as a standing conditional intent.
 *
 * This fixture is a SYNTHETIC overlay entry mirroring `t_walking_armory:1`'s real shape
 * (`packs/core-rulebook/sidecar/overlay/t_walking_armory-1.json`) — never the pack entry
 * itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hexCell, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { previewAttackDeclaredChoice } from "./resolve";
import { SEED_OVERLAY, parseOverlayEntry, type OverlayEntry, type EffectAtom, type TriggeredEffect } from "./effects";

/** Walking Armory's Ammo Case I as spawn freezes it: the talent offers a round only while the Case holds charges. */
const AMMO_CASE = {
  equippedSystems: [{ id: "ms_walking_armory_1", instanceId: "talentsystem:0", name: "Ammo Case", tags: [{ id: "tg_limited", val: 6 }] }],
  affordances: [{ key: "ms_walking_armory_1", source: { kind: "effect" as const, entityId: "ms_walking_armory_1" }, limited: { max: 6, pool: "ms_walking_armory_1" } }],
};

const RANGED_MAIN: WeaponProfile = {
  id: "mw_test_wa_rifle",
  name: "Test WA Rifle",
  type: "Rifle",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};
// A MELEE weapon (no `range` entry the `ranged` fact can read as ranged — a `threat`-only
// profile) — the negative control: the gated clause's own `match.ranged: true` must not admit it.
const MELEE_ONLY: WeaponProfile = {
  id: "mw_test_wa_melee",
  name: "Test WA Melee",
  type: "Melee",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "threat", val: 1 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

const TALENT_ID = "t_test_walking_armory:1";
const RIDER_NAME = "test_walking_armory_rider";
/** Mirrors `t_walking_armory:1`'s real shape: ONE `on_attack_declared` clause whose effect
 * IS a `choose` — but gated `requiresOptIn`, the shape the real entry carries. */
const GATED_ENTRY: OverlayEntry = {
  id: TALENT_ID,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared", ranged: true, mount: "Main" },
      requiresOptIn: true,
      name: RIDER_NAME,
      optInDefault: true,
      effect: [
        {
          op: "choose",
          prompt: "test_walking_armory:ammo",
          options: [
            { id: "thumper", label: "Thumper", effect: [] },
            { id: "shock", label: "Shock", effect: [] },
            { id: "mag", label: "Mag", effect: [] },
          ],
        },
      ],
    },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [TALENT_ID]: GATED_ENTRY };

function mech(id: string, weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
      weapons,
      pilotEffectIds: [TALENT_ID],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("previewAttackDeclaredChoice — discovers a choose INSIDE a requiresOptIn-gated clause (optional-effect-prompts Phase 3 Slice B)", () => {
  test("a MAIN ranged weapon: the gated clause's inner choose is still projected, full option list intact", () => {
    const s = arena(mech("A", [RANGED_MAIN]));
    const found = previewAttackDeclaredChoice({ state: s, attackerId: "A", weapon: RANGED_MAIN.id, overlay: OVERLAY });
    expect(found).toBeDefined();
    expect(found!.promptId).toBe("test_walking_armory:ammo");
    expect(found!.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    expect(found!.options.map((o) => o.label)).toEqual(["Thumper", "Shock", "Mag"]);
  });

  test("NEGATIVE CONTROL — a melee weapon the gated clause's own match.ranged doesn't admit: still undefined, proving this isn't 'always return something'", () => {
    const s = arena(mech("A", [MELEE_ONLY]));
    const found = previewAttackDeclaredChoice({ state: s, attackerId: "A", weapon: MELEE_ONLY.id, overlay: OVERLAY });
    expect(found).toBeUndefined();
  });
});

/**
 * **No pin here for `resolve/preview.ts`'s `answerKind !== "options"` scope guard, deliberately.** A
 * fixture whose SOLE declared-phase clause is a spatial (`"direction"`-answered) self-move can no
 * longer reach that guard at all: `previewAttackDeclaredChoice`'s probe intent pre-answers the
 * direction question via `reactionToward` (so a mover-only clause can't halt the probe), and the
 * probe then returns `undefined` via the EARLIER `!("kind" in declared)` branch — "no unanswered
 * choose at all". Verified, not assumed: with the guard mutated to `if (false) return undefined;`
 * such a test stays GREEN, so it would be a pin that survives the exact mutation it exists to
 * catch. The guard itself is KEPT in `resolve/preview.ts` as honest, deliberately unpinned belt-and-braces
 * (see the comment directly above it there for why).
 *
 * The regression the `reactionToward` pre-answer exists for is real and IS covered, by the two
 * describe blocks below: two independently-authored, mutually-legal talents —
 * `t_siege_specialist:2` (a declared-phase self-push, `toward:"chosen"`) and
 * `t_walking_armory:1` (a declared-phase ammo `choose`) — can both gather on one attacker, and if
 * Siege Specialist's *unanswered* direction halt fires FIRST (a real, data-dependent
 * `pilotEffectIds` order), it aborts the whole probe before traversal ever reaches Walking
 * Armory's sibling `choose`, silently dropping a REAL prompt.
 */

/**
 * Reads a SHIPPED sidecar overlay entry straight off disk and schema-gates it through
 * `parseOverlayEntry` — the same discipline `packs/core-rulebook/entries/_helpers/
 * test-helpers.ts`'s `loadEntry` follows. Not reused directly: that helper lives inside
 * the `@lancer-vtt/pack-core-rulebook` package, which *depends on* `@lancer-vtt/rules` —
 * importing it from here would invert the dependency. Asserting against the real shipped
 * content (not a hand-written stand-in) is the point: a synthetic fixture proves nothing
 * about whether the two ACTUAL talents collide the way the regression claims.
 */
function loadRealSidecarEntry(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped sidecar entry "${slug}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const SIEGE_2 = loadRealSidecarEntry("t_siege_specialist-2"); // id "t_siege_specialist:2"
const WALKING_ARMORY_1 = loadRealSidecarEntry("t_walking_armory-1"); // id "t_walking_armory:1"
const SIEGE_WA_OVERLAY = { ...SEED_OVERLAY, [SIEGE_2.id]: SIEGE_2, [WALKING_ARMORY_1.id]: WALKING_ARMORY_1 };

/** A ranged Main-mount CANNON — satisfies both carriers' gates with ONE weapon: Walking
 * Armory's `match.mount:"Main"` + `match.ranged:true`, and Siege Specialist's
 * `condition: loadout_has_weapon_type(self,'Cannon')` (a loadout scan, but firing the
 * Cannon itself is the ordinary, RAW-legal case this regression report describes). */
const CANNON_MAIN: WeaponProfile = {
  id: "mw_test_siege_wa_cannon",
  name: "Test Siege/WA Cannon",
  type: "Cannon",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

describe("previewAttackDeclaredChoice — the REAL t_siege_specialist:2 + t_walking_armory:1 order hazard (granted-movement-allowances Phase 1.1 fix)", () => {
  test("LOSING gather order [siege, WA], no adjacent characters: the ammo choose still surfaces", () => {
    const s = arena({
      id: "A",
      kind: "mech",
      name: "A",
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
        weapons: [CANNON_MAIN],
        // ORDER IS LOAD-BEARING — do not "tidy" this to alphabetical or WA-first. This is
        // the LOSING order: `fireTrigger`'s tie-break falls back to `pilotEffectIds` array
        // order (`freezePilotEffectIds`, `spawn.ts`, builds it unsorted off
        // `Object.entries(pilot.talents)`, so a real pilot's order is arbitrary data, never
        // authored intent), and `[siege, WA]` is the order that made Siege Specialist's
        // handler gather — and its unanswered direction halt fire — BEFORE traversal ever
        // reached Walking Armory's sibling `choose`. `[WA, siege]` never exhibited the bug at all
        // and would prove nothing here.
        pilotEffectIds: [SIEGE_2.id, WALKING_ARMORY_1.id],
        ...AMMO_CASE,
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
      // No `pos` — nobody adjacent, so Siege's `for_each` disk-1 scan (origin "self",
      // exclude_origin) finds zero targets and its `force_save` never fires — this
      // fixture never exercises the dice-drawing hazard at all. See the adjacency describe
      // block below for the companion fixture that DOES place a target adjacent and so DOES
      // force the save.
    });
    const found = previewAttackDeclaredChoice({ state: s, attackerId: "A", weapon: CANNON_MAIN.id, overlay: SIEGE_WA_OVERLAY });
    expect(found).toBeDefined();
    expect(found?.promptId).toBe("walking_armory:ammo");
    expect(found?.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    expect(found?.options.map((o) => o.label)).toEqual(["Thumper", "Shock", "Mag"]);
  });
});

/**
 * The adjacency case: a Siege Specialist 2 + Walking Armory 1 pilot with a Main ranged Cannon and
 * ONE adjacent character. Unlike the "LOSING gather order, no adjacent characters" fixture above,
 * THIS fixture places a second character inside Siege's `for_each` disk-1 (origin "self",
 * exclude_origin, size 1) scan, so its `force_save` actually fires and draws a d20 — the exact
 * shape that threw `scriptedDiceSource: exhausted after 0 draw(s)` against an empty probe dice
 * source, silently dropping the ammo checkbox for the losing `pilotEffectIds` order. The probe uses
 * `projectionDiceSource()` (`packages/rules/src/dice.ts`) instead of an empty dice source, so the
 * save crosses cleanly instead of throwing.
 *
 * **Both `pilotEffectIds` orders are pinned, each with a comment saying why** — the array
 * is unsorted insertion order (`freezePilotEffectIds`, `spawn.ts`, built off
 * `Object.entries(pilot.talents)`), arbitrary data never authored intent, so an unpinned
 * fixture would pass or fail by coin flip depending on which order a real pilot happened to
 * serialize in.
 */
describe("previewAttackDeclaredChoice — Phase 2: the probe survives the dice-drawing declared clause with a real adjacent target", () => {
  function arenaWithAdjacentTarget(pilotEffectIds: string[]): EncounterState {
    return arena(
      {
        id: "A",
        kind: "mech",
        name: "A",
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
          weapons: [CANNON_MAIN],
          pilotEffectIds,
          ...AMMO_CASE,
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
        pos: squareCell(0, 0),
      },
      {
        id: "T",
        kind: "npc",
        name: "T",
        base: {
          maxHp: 10, maxHeat: 0, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc",
          weapons: [],
        },
        current: { hp: 10, heat: 0 },
        statuses: [],
        // Adjacent to A (Chebyshev distance 1) — squarely inside Siege's disk-1 scan, so
        // its `force_save` actually forces a save on "T" and draws a d20, rather than
        // finding zero targets and short-circuiting like the no-adjacent fixture above.
        pos: squareCell(1, 0),
      },
    );
  }

  test("LOSING order [siege, WA] — throws today (pre-Phase-2); after Phase 2, the ammo choose surfaces exactly like the winning order", () => {
    // ORDER IS LOAD-BEARING — do not "tidy" this to alphabetical or WA-first. `fireTrigger`'s
    // tie-break falls back to `pilotEffectIds` array order, and Siege processed FIRST is what
    // makes its `force_save` draw a die BEFORE traversal ever reaches Walking Armory's sibling
    // `choose` — the shape that threw against an empty probe dice source. This is the order the
    // bug depends on; do not swap it for the control order below.
    const s = arenaWithAdjacentTarget([SIEGE_2.id, WALKING_ARMORY_1.id]);
    const found = previewAttackDeclaredChoice({ state: s, attackerId: "A", weapon: CANNON_MAIN.id, overlay: SIEGE_WA_OVERLAY });
    expect(found).toBeDefined();
    expect(found?.promptId).toBe("walking_armory:ammo");
    expect(found?.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    expect(found?.options.map((o) => o.label)).toEqual(["Thumper", "Shock", "Mag"]);
  });

  test("CONTROL — winning order [WA, siege] already passed before Phase 2 and must keep passing (WA's choose halts before Siege's clause ever gathers)", () => {
    // The control: Walking Armory processed FIRST raises its unanswered `choose` as a
    // `NeedsDecisionSignal` before Siege Specialist's clause is ever reached, so this order
    // never drew a die at all — it exists here to prove the dice-source swap didn't change this
    // (already-correct) order's outcome.
    const s = arenaWithAdjacentTarget([WALKING_ARMORY_1.id, SIEGE_2.id]);
    const found = previewAttackDeclaredChoice({ state: s, attackerId: "A", weapon: CANNON_MAIN.id, overlay: SIEGE_WA_OVERLAY });
    expect(found).toBeDefined();
    expect(found?.promptId).toBe("walking_armory:ammo");
    expect(found?.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    expect(found?.options.map((o) => o.label)).toEqual(["Thumper", "Shock", "Mag"]);
  });
});

/**
 * Crash-safety proof for the `reactionToward` fix's grid-aware tagging (`resolve/preview.ts`'s
 * `tagCell(gridMode, …)`, replacing what would otherwise be a bare, always-square
 * `{ x: 0, y: 0 }`). A HEX-mode encounter with the attacker placed AWAY from the origin —
 * so `travelDestination`'s `world.line()` walks a real multi-cell hex ray instead of
 * short-circuiting on `world.equals(mover.pos, towardCell)` — exercises the exact
 * codepath a mismatched `{ grid: "square", … }` cell would have degraded through (traced
 * safe today — see the comment above `reactionToward`'s definition in `resolve/preview.ts` — but
 * "degrades safely by accident of NaN arithmetic" is not a contract worth depending on).
 * `previewAttackDeclaredChoice` must complete without throwing regardless of what
 * `travelDestination` computes, because this fixture's declared clause (Siege Specialist
 * alone, no Walking Armory) has nothing after the move — the correct outcome is a clean
 * `undefined`, same as "nothing to project."
 */
describe("previewAttackDeclaredChoice — the reactionToward probe cell survives a HEX-mode encounter (granted-movement-allowances Phase 1.1 fix)", () => {
  test("t_siege_specialist:2 alone, attacker placed away from the grid origin, hex-mode encounter: no throw, clean undefined", () => {
    let s = emptyEncounter("enc", "Hex Arena", "2d-hex");
    s = unwrap(
      applyEncounter(s, {
        type: "add_combatant",
        actorId: "gm",
        combatant: {
          id: "A",
          kind: "mech",
          name: "A",
          base: {
            maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
            weapons: [CANNON_MAIN],
            pilotEffectIds: [SIEGE_2.id],
          },
          current: { hp: 20, heat: 0 },
          statuses: [],
          pos: hexCell(2, 0), // away from the (0,0,0) origin `reactionToward` now resolves to
        },
      }),
    ).state;
    const found = previewAttackDeclaredChoice({ state: s, attackerId: "A", weapon: CANNON_MAIN.id, overlay: { ...SEED_OVERLAY, [SIEGE_2.id]: SIEGE_2 } });
    expect(found).toBeUndefined();
  });
});

/**
 * Fixture-integrity guard — the "LOSING
 * gather order" test above only proves what it claims to prove for as long as the two REAL
 * shipped sidecar entries it loads off disk still carry the specific shapes the regression
 * depends on: a declared-phase atom on `t_siege_specialist:2` that can actually raise a
 * direction (`"chosen"`) halt, and a declared-phase `choose` on `t_walking_armory:1` for that
 * halt to bury. If a future re-author drops Siege Specialist's `toward:"chosen"` (e.g.
 * "simplify the push to a fixed knockback"), the "LOSING gather order" test above would keep
 * passing — `previewAttackDeclaredChoice` would just walk the atom straight through with no
 * halt at all, silently no longer exercising the hazard — while reading as a green regression
 * pin for it. These two assertions make that drift fail loudly, at the fixture, before the
 * regression test itself would ever have a chance to go quietly meaningless.
 */
describe("fixture-integrity — SIEGE_2 / WALKING_ARMORY_1 still carry the shapes the order-hazard regression depends on", () => {
  /** Recurse into every nested atom body (mirrors `lint.ts`'s/`coverage.ts`'s own atom-tree walkers — not reused directly, since neither is exported past this package's internal modules; duplicated narrowly, for THIS check only). */
  function someAtom(atoms: readonly EffectAtom[], pred: (a: EffectAtom) => boolean): boolean {
    for (const a of atoms) {
      if (pred(a)) return true;
      switch (a.op) {
        case "force_save":
          if (a.on_fail && someAtom(a.on_fail, pred)) return true;
          if (a.on_pass && someAtom(a.on_pass, pred)) return true;
          break;
        case "roll":
          if (a.on_hit && someAtom(a.on_hit, pred)) return true;
          if (a.on_miss && someAtom(a.on_miss, pred)) return true;
          break;
        case "if":
          if (someAtom(a.then, pred)) return true;
          if (a.else && someAtom(a.else, pred)) return true;
          break;
        case "choose":
          if (a.options.some((o) => someAtom(o.effect, pred))) return true;
          break;
        case "for_each":
          if (someAtom(a.effect, pred)) return true;
          break;
        default:
          break;
      }
    }
    return false;
  }

  /** Every `triggered` clause on the entry whose `on:"attack"` fact-pattern names `phase:"declared"`. */
  function declaredPhaseAttackClauses(entry: OverlayEntry): TriggeredEffect[] {
    return entry.effects.filter(
      (e): e is TriggeredEffect => e.kind === "triggered" && e.on === "attack" && e.match !== undefined && "phase" in e.match && e.match.phase === "declared",
    );
  }

  test("SIEGE_2 still carries a declared-phase atom that can raise a direction halt (move_self_toward_target with toward:\"chosen\")", () => {
    const declared = declaredPhaseAttackClauses(SIEGE_2);
    expect(declared.length).toBeGreaterThan(0); // the entry still has SOME declared-phase attack clause at all
    const raisesDirectionHalt = declared.some((clause) =>
      someAtom(clause.effect, (a) => a.op === "move_self_toward_target" && a.toward === "chosen"),
    );
    expect(raisesDirectionHalt).toBe(true);
  });

  /**
   * Companion to the direction-halt guard above, for the adjacency regression instead of the
   * gather-order hazard. The "LOSING order" adjacency test only proves what it claims for as long
   * as SIEGE_2
   * still carries a dice-drawing atom (`force_save`) BEFORE the move in its declared clause.
   * Without this guard, a future re-author that drops the `force_save` (e.g. "simplify the
   * push to an unconditional knockback, no save") would leave the adjacency test passing —
   * `previewAttackDeclaredChoice` would just never draw a die at all — while reading as a
   * green regression pin for `projectionDiceSource` crossing a dice draw it no longer needs
   * to cross.
   */
  test("SIEGE_2 still carries a dice-drawing atom (force_save) ahead of the move in its declared clause", () => {
    const declared = declaredPhaseAttackClauses(SIEGE_2);
    expect(declared.length).toBeGreaterThan(0);
    const isDiceDrawing = (a: EffectAtom): boolean => a.op === "force_save" || a.op === "roll";
    const isTheMove = (a: EffectAtom): boolean => a.op === "move_self_toward_target" && a.toward === "chosen";
    const clauseWithDiceBeforeMove = declared.find((clause) => {
      const diceIndex = clause.effect.findIndex((a) => someAtom([a], isDiceDrawing));
      const moveIndex = clause.effect.findIndex((a) => someAtom([a], isTheMove));
      return diceIndex >= 0 && moveIndex >= 0 && diceIndex < moveIndex;
    });
    expect(clauseWithDiceBeforeMove).toBeDefined();
  });

  test("WALKING_ARMORY_1 still carries a declared-phase choose (the ammo prompt the direction halt can bury)", () => {
    const declared = declaredPhaseAttackClauses(WALKING_ARMORY_1);
    expect(declared.length).toBeGreaterThan(0);
    const hasChoose = declared.some((clause) => someAtom(clause.effect, (a) => a.op === "choose"));
    expect(hasChoose).toBe(true);
  });
});
