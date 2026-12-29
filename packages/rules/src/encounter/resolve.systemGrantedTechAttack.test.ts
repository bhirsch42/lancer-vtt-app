/**
 * The `resolve/` wiring for system-granted tech attacks, proven against a
 * REAL `resolve()` call, never a hand-built `AttackEvent` fixture (the same reachability
 * discipline the rest of this project holds itself to — a hand-fired `resolve()` on a
 * hand-written id proves the resolver works on an id nothing produces, not that the bar's
 * own row fires).
 *
 * Three things proved here, each independently red-witnessed by a targeted mutation:
 *
 *   1. **`AttackMatch.actionId` discriminates through a genuine resolution** (`resolve/attackTriggerFires.ts`'s
 *      `handlerId`/`attackHandlerId` threaded onto the
 *      `event: {...}` literals). A `match: { family: "attack", hit: true, actionId:
 *      "ms_markerlight:0" }` clause fires exactly once when the attack names that
 *      composite id, and zero times on an ORDINARY weapon attack by the same equipped
 *      carrier — the measured over-grant this project's `attack_action_id_match` demand
 *      exists to close: an unguarded clause fires on **every** attack the carrier makes, tech or
 *      not.
 *   2. **The `fireAttackDeclared` mis-derivation is fixed** — a tech attack
 *      (INVADE) no longer gathers the attacker's first FROZEN WEAPON's `on_attack_declared`
 *      clauses (a `selectWeapon` fallback artifact; latent today, since no shipped weapon
 *      carries one, but the same mis-derivation class as #3).
 *   3. **A tech attack's own clause reads live geometry** — a synthetic `if`-atom
 *      `adjacent_to` gate on `act_invade` itself (never touching the pack) answers from the
 *      map both ways. (This originally pinned a since-deleted spatial pre-answer block that
 *      scanned a different weapon's atoms than the real fire.)
 */
import { describe, expect, test } from "bun:test";
import { grantedAffordanceKeys, applyEncounter, emptyEncounter, squareCell, weaponInstanceKey, type Cell, type Combatant, type EncounterState, type PilotData, type ResolvedStep } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { scriptedDiceSource } from "../dice";
import { spawnMech } from "./spawn";
import { diceInputSource, resolve, type Resolved, type ResolveResult } from "./resolve";
import { SEED_OVERLAY, loadOverlay, mergeOverlays, type LoadedOverlay, type OverlayEntry } from "./effects";

const GM = "gm";
const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const MARKERLIGHT = "ms_markerlight";
const MARKERLIGHT_ACTION = `${MARKERLIGHT}:0`;
const RIFLE = "mw_assault_rifle";

/**
 * A real, level-2 GMS Everest pilot — spawned through the REAL `spawnMech` mint, never a
 * hand-injected `pilotEffectIds`/`actionIds`/`techAttackActions` fixture. `weapon` (Main
 * mount) and `systems` are both optional so the same helper builds every carrier shape this
 * file needs (weaponless INVADE-only, Markerlight-only, Markerlight + a real loadout weapon).
 */
function everestPilot(opts: { weapon?: string; systems?: string[] } = {}): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Test Mech",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [
          {
            id: "l1",
            name: "Default",
            mounts: opts.weapon ? [{ type: "Main", slots: [{ weaponId: opts.weapon }] }] : [],
            systems: opts.systems ?? [],
          },
        ],
      },
    ],
    owner: "actor-1",
  };
}

/** Spawn `everestPilot(opts)` as combatant `id`, placed at `squareCell(0, 0)` by default (`spawnMech`
 *  itself never sets `pos` — an unplaced combatant reads every geometry predicate `false`,
 *  which would mask the adjacent case #3 proves).
 *  Test setup, not the thing under test. */
function realCarrier(id: string, opts: { weapon?: string; systems?: string[]; pos?: Cell } = {}): Combatant {
  const r = spawnMech({ combatantId: id, pilotData: everestPilot(opts), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${JSON.stringify(r)}`);
  return { ...r.value, pos: opts.pos ?? squareCell(0, 0) };
}

/**
 * A hand-built, defenseless target — legitimate here (mirrors `aceReachability.test.ts`'s
 * `attacker()`) because the CARRIER under test is always the real `spawnMech`'d combatant;
 * this is just a deterministic backstop so a modest scripted d20 always hits regardless of
 * the real carrier's spawn-derived attack bonus.
 */
function target(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ResolveResult): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${JSON.stringify(r)}`);
  return r;
}

/** The spawned rifle's instance key — what an ordinary attack names (`selectWeapon` matches on it). */
function rifleKey(s: EncounterState): string {
  return weaponInstanceKey(s.combatants.atk!.base.weapons![0]!);
}

function heatDeltas(steps: ResolvedStep[]): Extract<ResolvedStep, { op: "heat_delta" }>[] {
  return steps.filter((s): s is Extract<ResolvedStep, { op: "heat_delta" }> => s.op === "heat_delta");
}

const ATTACK = (over: Partial<RequestAttack> & Pick<RequestAttack, "weapon">): RequestAttack => ({
  type: "request_attack",
  attacker: "atk",
  target: { kind: "unit", id: "tgt" },
  accuracy: 0,
  ...over,
});

// ── 1. AttackMatch.actionId discriminates through a genuine resolve() call ───────────────

describe("D8 — AttackMatch.actionId fires against a REAL resolution, not a hand-built fixture", () => {
  /** A test-only clause GUARDED by the composite action id — never authored on the pack. */
  const GUARDED_OVERLAY: LoadedOverlay = mergeOverlays(
    SEED_OVERLAY,
    loadOverlay([
      {
        id: MARKERLIGHT,
        effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true, actionId: MARKERLIGHT_ACTION }, effect: [{ op: "add_heat", amount: 2, target: "target" }] }],
      } satisfies OverlayEntry,
    ]),
  );

  /** The SAME clause shape, UNGUARDED (no `actionId`) — reproduces the over-grant live: the
   *  system vector reaches the carrier's overlay entry on EVERY attack the
   *  carrier makes, tech or not, which is exactly the over-grant `attack_action_id_match`
   *  exists to close. */
  const UNGUARDED_OVERLAY: LoadedOverlay = mergeOverlays(
    SEED_OVERLAY,
    loadOverlay([
      { id: MARKERLIGHT, effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_heat", amount: 2, target: "target" }] }] } satisfies OverlayEntry,
    ]),
  );

  function markerlightArena(): EncounterState {
    return arena([realCarrier("atk", { weapon: RIFLE, systems: [MARKERLIGHT] }), target("tgt", squareCell(1, 0))]);
  }

  test("guarded clause fires EXACTLY ONCE when the attack names ms_markerlight:0", () => {
    const s = markerlightArena();
    expect(grantedAffordanceKeys(s.combatants.atk?.base.affordances)).toEqual([MARKERLIGHT_ACTION]);
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: MARKERLIGHT_ACTION, tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay: GUARDED_OVERLAY },
    }));
    expect(heatDeltas(r.steps)).toEqual([{ op: "heat_delta", target: "tgt", delta: 2 }]);
  });

  test("guarded clause fires ZERO times on an ORDINARY weapon attack by the SAME equipped carrier — the over-grant negative, the whole point of D8", () => {
    const s = markerlightArena();
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: rifleKey(s) }),
      input: diceInputSource(scriptedDiceSource([15, 4])),
      effects: { overlay: GUARDED_OVERLAY },
    }));
    expect(heatDeltas(r.steps)).toEqual([]);
  });

  test("the SAME shape WITHOUT the actionId guard applies the 2 heat on that identical ordinary attack — the measured over-grant the guard closes (rot-check §1 fifth case, reproduced live)", () => {
    const s = markerlightArena();
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: rifleKey(s) }),
      input: diceInputSource(scriptedDiceSource([15, 4])),
      effects: { overlay: UNGUARDED_OVERLAY },
    }));
    expect(heatDeltas(r.steps)).toEqual([{ op: "heat_delta", target: "tgt", delta: 2 }]);
  });

  test("guarded clause fires ZERO times on the SAME carrier's tech attack naming a DIFFERENT (unequipped) composite id", () => {
    const s = markerlightArena();
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: "ms_aggressive_system_sync:0", tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay: GUARDED_OVERLAY },
    }));
    expect(heatDeltas(r.steps)).toEqual([]);
  });
});

// ── 2. Positive control: act_invade (tech:true, no system involved) still resolves e2e ───

describe("Positive control — a real tech attack (INVADE) still resolves end-to-end, untouched by this session's changes", () => {
  test("act_invade hits, deals 2 heat, and offers the invasion menu — the REAL shipped SEED_OVERLAY content, no synthetic override", () => {
    const s = arena([realCarrier("atk"), target("tgt", squareCell(1, 0))]);
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: "act_invade", tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay: SEED_OVERLAY, interactive: false },
    }));
    expect(heatDeltas(r.steps)).toEqual([{ op: "heat_delta", target: "tgt", delta: 2 }]);
    const addedStatuses = r.steps.filter((x) => x.op === "status_add").map((x) => (x as { status: string }).status);
    expect(addedStatuses).toEqual(expect.arrayContaining(["Impaired", "Slowed"]));
    expect(r.steps.some((x) => x.op === "damage")).toBe(false); // tech attacks skip weapon damage
  });
});

// ── 3. The fireAttackDeclared mis-derivation is fixed ────────────────────────────────────

describe("fireAttackDeclared no longer gathers the attacker's first frozen WEAPON's on_attack_declared clauses for a tech attack", () => {
  /** A synthetic declared-phase clause keyed on the RIFLE — the wrong fallback `selectWeapon`
   *  used to resolve `intent.weapon="act_invade"` to (`weapons[0]`). Never touches the pack. */
  const RIFLE_DECLARED_OVERLAY: LoadedOverlay = mergeOverlays(
    SEED_OVERLAY,
    loadOverlay([
      { id: RIFLE, effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "add_heat", amount: 7, target: "self" }] }] } satisfies OverlayEntry,
    ]),
  );

  test("an INVADE attack by a rifle-carrying mech does NOT fire the rifle's declared-phase clause", () => {
    const s = arena([realCarrier("atk", { weapon: RIFLE }), target("tgt", squareCell(1, 0))]);
    expect(s.combatants.atk?.base.weapons?.[0]?.id).toBe(RIFLE); // sanity: this IS `weapons[0]`, the old fallback
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: "act_invade", tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay: RIFLE_DECLARED_OVERLAY, interactive: false },
    }));
    // Only INVADE's own real 2-heat on-hit clause (RIFLE_DECLARED_OVERLAY merges onto the
    // real SEED_OVERLAY, so `act_invade`'s shipped content is still live) — no 7-heat
    // self-application from the rifle's declared-phase clause.
    expect(heatDeltas(r.steps)).toEqual([{ op: "heat_delta", target: "tgt", delta: 2 }]);
  });
});

// ── 4. A tech attack's own clause reads live geometry ─────────────────────────────

describe("a live-geometry cond on a tech attack's own clause reads the map (act_invade isn't a loadout weapon)", () => {
  /** `act_invade`, overridden (test-only, the pack is untouched) with an `if`-gated on-hit
   *  clause whose condition is `adjacent_to(self, target)`. Originally this pinned a bug where
   *  the (since-deleted) spatial pre-answer block scanned `weapons[0]`'s atoms instead of
   *  `act_invade`'s; the geometry op now reads the live map at fire time, so this pins that
   *  the tech attack's own clause is the one that fires and that it answers both ways.
   */
  const SPATIAL_INVADE_OVERLAY: LoadedOverlay = mergeOverlays(
    SEED_OVERLAY,
    loadOverlay([
      {
        id: "act_invade",
        effects: [
          {
            kind: "triggered",
            on: "attack",
            match: { family: "attack", hit: true },
            effect: [
              {
                op: "if",
                cond: { op: "adjacent_to", who: "self", relativeTo: "target" },
                then: [{ op: "add_heat", amount: 5, target: "target" }],
                else: [],
              },
            ],
          },
        ],
      } satisfies OverlayEntry,
    ]),
  );

  test("adjacent attacker+target: adjacent_to resolves TRUE and the gated heat applies", () => {
    // atk at (0,0), tgt at (1,0) — genuinely adjacent on the 2d-square grid.
    const s = arena([realCarrier("atk", { weapon: RIFLE }), target("tgt", squareCell(1, 0))]);
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: "act_invade", tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay: SPATIAL_INVADE_OVERLAY, interactive: false },
    }));
    expect(heatDeltas(r.steps)).toEqual([{ op: "heat_delta", target: "tgt", delta: 5 }]);
  });

  test("non-adjacent attacker+target: the SAME clause correctly does NOT apply the gated heat (the predicate is genuinely answerable both ways, not just always-true)", () => {
    // atk at (0,0), tgt at (5,0) — far apart, NOT adjacent.
    const s = arena([realCarrier("atk", { weapon: RIFLE }), target("tgt", squareCell(5, 0))]);
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: "act_invade", tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay: SPATIAL_INVADE_OVERLAY, interactive: false },
    }));
    expect(heatDeltas(r.steps)).toEqual([]);
  });
});
