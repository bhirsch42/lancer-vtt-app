/**
 * Entry test — `t_hunter:1` (Hunter rank 1, "Lunge").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_hunter.ranks[0]): "1/round, when you attack
 * with an Auxiliary melee weapon, you may fly up to 3 spaces directly towards the targeted
 * character before the attack. This movement ignores engagement and doesn't provoke reactions."
 * Mechanized (LL0 DSL Primitives III, P2): a `triggered` clause bound to `on_attack_declared`
 * (fires before the to-hit roll), gated `and(weapon_mount_class:"Auxiliary",
 * weapon_type:"Melee")`, emitting `move_self_toward_target{dist:3, upTo:true, as:"flying"}`
 * (self, toward the attack's own target — `toward` stays at its engine-derived default, never a
 * player pick). **The '1/round' cap IS authored (LL0 DSL Primitives III, batched P2.5+P3
 * pack-writer session)** — `consumeResourceOnApply:{key:"t_hunter:1", max:1}`, now functional
 * on this trigger point since the P2.5 engine fix (commit `1bb2ed8`) closed the
 * `fireAttackDeclared`/`consumedCaps` gap this entry's demand used to record. `demands` is now
 * empty.
 *
 * **`upTo`/`as` — `granted-movement-allowances` Phase 3.1.** The magnitude-pick (D1) and
 * per-walk flight (D2) primitives themselves shipped in Phase 2.1/2.2, proven generically against
 * synthetic fixtures (`interpret.test.ts`, `spatialAnswerer.test.ts`, `flight.test.ts`) and a
 * synthetic declared-phase carrier (`lungeDeclaredHalt.test.ts`). This re-author is what makes
 * THIS shipped entry actually use them — Lunge now genuinely lets the pilot choose how far to fly
 * (down to the nearest ray cell, up to the authored ceiling of 3) instead of always firing the
 * fixed 3, and the walk actually flies (clears a wall/edge/occupant a ground move can't) instead
 * of silently walking on the ground. The disclosed approximation this replaced (`ll0-dsl-
 * primitives-7`'s prose-honesty sweep, 2026-07-25 — "AUTOMATIC and FIXED-DISTANCE… a disclosed
 * APPROXIMATION") is gone from the prose because it's gone from the mechanization.
 *
 * **Why the behavioural tests below don't just assert `upTo === true`/`as === "flying"` on the
 * shipped entry.** That would read back the exact fields this session just authored — it can
 * only fail if the file doesn't parse, not a real proof the fields DO anything (the first test
 * below, the schema pin, does exactly this and is deliberately scoped to structure only). The
 * tests that follow it instead run the REAL shipped entry through `resolve()` and assert on
 * OBSERVABLE resolution behaviour — a genuine `needs_decision` halt, an answered cell landing
 * exactly there with a travelled (not authored) `distance`, and a walk that clears an obstacle a
 * ground move can't — each paired with a control that mutates the ENTRY (strips `upTo`/`as` from
 * a copy of the exact same shipped entry) and shows the assertion goes the OTHER way, proving
 * it's discriminating on the field rather than on unrelated resolve() plumbing.
 *
 * This pack has no dependency on `backend` (no `EncounterRoom` reachable here — the same
 * boundary the compendium gotcha established), so the tests below prove the STRUCTURAL shape
 * (schema, mount/type gate), the magnitude/flight behaviour, and the cap's GATE half (via a
 * pre-seeded cap resource, which needs no room-layer persistence to observe) — the REAL
 * once-per-ROUND persistence proof (fire once, a second qualifying attack the same round doesn't
 * re-fire, a new round resets) lives in `backend/src/encounterRoom.test.ts`'s "EncounterRoom —
 * t_hunter:1 Lunge's 1/round cap" describe block, since `resourceCapConsumeSteps` is only folded
 * into the applied command (and `resolveResourceCapReset` only swept) by the room, never by a
 * bare `resolve()`/`applyEncounter` pair.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  resourceCapKey,
  setCellTerrain,
  type Cell,
  type Combatant,
  type EncounterState,
  type ForcedMoveStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { hexSpace, type Space } from "@lancer-vtt/space";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, parseOverlayEntry, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

// Hex terrain for the flight test, bound to the production hex space (mirrors
// `spatialAnswerer.test.ts`'s own `HS` binding).
const HS = hexSpace as unknown as Space<Cell>;

const ENTITY_ID = "t_hunter:1";

/** Auxiliary-mounted Melee weapon — every fact matches. */
const AUX_MELEE: WeaponProfile = {
  id: "mw_aux_melee",
  name: "Aux Melee Weapon",
  type: "Melee",
  mount: "Auxiliary",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Correct mount, wrong class (Rifle) — isolates the `weapon_type` conjunct. */
const AUX_RIFLE: WeaponProfile = {
  id: "mw_aux_rifle",
  name: "Aux Rifle",
  type: "Rifle",
  mount: "Auxiliary",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** Correct class, wrong mount (Main) — isolates the `weapon_mount_class` conjunct. */
const MAIN_MELEE: WeaponProfile = {
  id: "mw_main_melee_hunter",
  name: "Main Melee Weapon",
  type: "Melee",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(
  id: string,
  pos: ReturnType<typeof hexCell> | null,
  opts: { weapons?: WeaponProfile[]; pilotEffectIds?: string[]; resources?: Record<string, number> } = {},
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 30, // punishingly high — irrelevant, the entry test only checks the pre-roll declared steps
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: opts.weapons ?? [],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/**
 * `interactive`/`reactionToward` are optional and default to the pre-Phase-3.1 shape (no
 * interactivity, no recorded answer) so every pre-existing call site below is unaffected.
 */
function fireAt(opts: {
  state: EncounterState;
  attackerId: string;
  targetId: string;
  weapon: WeaponProfile;
  overlay: Record<string, OverlayEntry>;
  dice?: number[];
  interactive?: boolean;
  reactionToward?: Cell;
}): Resolved {
  const { state, attackerId, targetId, weapon, overlay, dice, interactive, reactionToward } = opts;
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: attackerId,
    target: { kind: "unit", id: targetId },
    weapon: weapon.id,
    accuracy: 0,
    ...(reactionToward !== undefined ? { reactionToward } : {}),
  };
  return resolved(
    resolve({
      state,
      intent,
      input: diceInputSource(scriptedDiceSource(dice ?? [10, 3])),
      actorId: "authority",
      effects: { overlay, ...(interactive !== undefined ? { interactive } : {}) },
    }),
  );
}

/** The same `fireAt` shape, but for a call expected to HALT rather than resolve. */
function fireAtNeedsDecision(opts: {
  state: EncounterState;
  attackerId: string;
  targetId: string;
  weapon: WeaponProfile;
  overlay: Record<string, OverlayEntry>;
}) {
  const { state, attackerId, targetId, weapon, overlay } = opts;
  const intent: RequestAttack = { type: "request_attack", attacker: attackerId, target: { kind: "unit", id: targetId }, weapon: weapon.id, accuracy: 0 };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay, interactive: true } });
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

/**
 * A control entry: a deep copy of `entry`'s FIRST effect's FIRST atom with `field` deleted —
 * everything else byte-identical. Used to prove a behavioural assertion is discriminating on
 * that ONE field rather than passing for some unrelated reason (mutate what the assertion
 * claims to observe, per the session brief's bar on suspect vs. replacement assertions).
 */
function withoutAtomField(entry: OverlayEntry, field: "upTo" | "as"): OverlayEntry {
  const clone = JSON.parse(JSON.stringify(entry)) as { id: string; effects: { effect: Record<string, unknown>[] }[] };
  delete clone.effects[0]!.effect[0]![field];
  const gate = parseOverlayEntry(clone);
  if (!gate.success) throw new Error(`control entry (without ${field}) failed the schema gate: ${gate.error}`);
  return gate.data;
}

describe("t_hunter:1 — Lunge's pre-attack fly-toward-target with an Auxiliary melee weapon", () => {
  const shipped = loadEntry(ENTITY_ID);

  // Structural pin only (see the header comment above) — this reads back the exact `upTo`/`as`
  // fields Phase 3.1 just authored, so it can only fail if the file doesn't parse. The behavioural
  // weight lives in the tests below, which run the shipped entry through `resolve()` and
  // assert on resolution OUTCOMES.
  test("the shipped entry schema-validates as a capped on_attack_declared move_self_toward_target clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared", mount: "Auxiliary", weaponType: "Melee" },
          consumeResourceOnApply: { key: "t_hunter:1", max: 1 },
          effect: [{ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" }],
        },
      ],
    });
    // The '1/round' frequency cap IS authored this session (batched P2.5+P3 pack-writer
    // session) — the P2.5 engine fix made its CONSUME half real. Zero demands left open.
  });

  test("a non-interactive resolve (CLI replay, a scripted fixture) degrades to the fixed authored dist:3 — unchanged pre-Phase-3.1 behavior", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay });
    const fm = r.command.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(fm).toBeDefined();
    expect(fm).toMatchObject({ target: "A", from: hexCell(0, 0, 0), to: hexCell(3, 0, -3), distance: 3 });
    // The move step precedes the to_hit step — "before the attack".
    const ops = r.command.steps.map((s) => s.op);
    expect(ops.indexOf("forced_move")).toBeLessThan(ops.indexOf("to_hit"));
  });

  test("an INTERACTIVE resolve with no recorded answer halts for a magnitude decision — on the REAL shipped entry, not a synthetic fixture", () => {
    // `lungeDeclaredHalt.test.ts` already proves this halt mechanism in general, against a
    // synthetic `toward:"chosen"` carrier. This test is what proves the mechanism actually
    // REACHES this shipped entry now that it's re-authored with `upTo:true` — `toward` is still
    // `"target"` (unchanged), so `needsAnswer` is true only because of `upTo`, not `toward`.
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    const r = fireAtNeedsDecision({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay });
    expect(r.who).toBe("A"); // the ATTACKER, not the target — the mover
    expect(r.promptId).toBe("move_toward:A");
    expect(r.answerKind).toBe("direction");
    expect(r.options).toEqual([]);

    // Discrimination control: strip `upTo` from a copy of the exact same shipped entry (`toward`,
    // `as`, everything else untouched) and rerun. Without `upTo`, `needsAnswer` is false (`toward`
    // is still `"target"`, never `"chosen"`), so the SAME interactive resolve now goes straight to
    // `resolved` instead of halting — proving the halt above is caused by `upTo:true`, not by
    // `effects.interactive` alone.
    const withoutUpTo = withoutAtomField(shipped, "upTo");
    const r2 = resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: AUX_MELEE.id, accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([10, 3])),
      actorId: "authority",
      effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: withoutUpTo }, interactive: true },
    });
    expect(r2.kind).toBe("resolved");
  });

  test("an answered re-submit with a cell NEARER than the authored dist:3 lands the attacker exactly there — `distance` is the TRAVELLED figure, not the authored 3", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    // (1,0,-1) is the nearest ray cell toward B — 1 space, well short of the authored dist:3.
    const nearerCell = hexCell(1, 0, -1);
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay, interactive: true, reactionToward: nearerCell });
    const fm = r.command.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    // An exact-value pin against the AUTHORED constant (`distance: 3`) would be vacuous here in
    // exactly the shape Phase 2.3 already found twice — this asserts the TRAVELLED figure (1),
    // which only matches if the answered cell is genuinely governing the walk.
    expect(fm).toEqual({ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: nearerCell, distance: 1 });

    // Discrimination control: strip `upTo` from a copy of the exact same shipped entry and
    // re-run the IDENTICAL answered intent. Without `upTo`, the magnitude answer is never read
    // (the atom's `upToCell` gate is `atom.upTo === true`) — the walk fires the full authored
    // dist:3 regardless of the recorded `reactionToward`, proving the test above is discriminating
    // on `upTo`, not on `resolve()`'s `reactionToward` plumbing in general.
    const withoutUpTo = withoutAtomField(shipped, "upTo");
    const r2 = fireAt({
      state,
      attackerId: "A",
      targetId: "B",
      weapon: AUX_MELEE,
      overlay: { ...SEED_OVERLAY, [ENTITY_ID]: withoutUpTo },
      interactive: true,
      reactionToward: nearerCell,
    });
    const fm2 = r2.command.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(fm2).toMatchObject({ to: hexCell(3, 0, -3), distance: 3 });
  });

  test("the walk genuinely FLIES — clears an ordinary wall an identical ground move can't, proven against the REAL shipped entry", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const wallCell = hexCell(2, 0, -2); // one cell short of the halfway point on the A→B ray
    const base = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    const state: EncounterState = { ...base, terrain: setCellTerrain({ space: HS, terrain: base.terrain, cell: wallCell, entry: customTerrainCell({ blocksMovement: true }) }) };

    // FLYING (the real shipped entry, `as:"flying"`): the wall doesn't stop the Lunge — same
    // full-dist:3 landing as the wall-free test above.
    const flying = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay });
    const flyingMove = flying.command.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(flyingMove).toMatchObject({ to: hexCell(3, 0, -3), distance: 3 });

    // Discrimination control: strip `as` from a copy of the exact same shipped entry (`upTo`,
    // everything else untouched) and re-run on the IDENTICAL walled board. The walk now stops one
    // cell short of the wall, exactly like an ordinary ground walk — proving the FLYING assertion
    // above is caused by `as:"flying"` on the entry, not by the wall being inert, a leaked status,
    // or some other unrelated reason.
    const withoutAs = withoutAtomField(shipped, "as");
    const ground = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay: { ...SEED_OVERLAY, [ENTITY_ID]: withoutAs } });
    const groundMove = ground.command.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(groundMove).toMatchObject({ to: hexCell(1, 0, -1), distance: 1 });
  });

  test("control: correct mount, wrong weapon class (Rifle, not Melee) — no Lunge move", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_RIFLE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_RIFLE, overlay });
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("control: correct weapon class, wrong mount (Main, not Auxiliary) — no Lunge move", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [MAIN_MELEE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: MAIN_MELEE, overlay });
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("the 1/round cap's GATE half: with the cap resource already at max, a qualifying attack does NOT Lunge", () => {
    // A pre-seeded `consume_cap:t_hunter:1` resource simulates "already fired this round" —
    // this proves the GATE half purely at the interpreter layer (no room-level persistence
    // needed to observe a gate read). The CONSUME half (does firing ACTUALLY increment this
    // resource and does a round boundary reset it?) needs a real `EncounterRoom` — see
    // `backend/src/encounterRoom.test.ts`'s "EncounterRoom — t_hunter:1 Lunge's 1/round cap".
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(
      mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE], pilotEffectIds: [ENTITY_ID], resources: { [resourceCapKey("t_hunter:1")]: 1 } }),
      mech("B", hexCell(5, 0, -5)),
    );
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay });
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });

  test("the 1/round cap does not block a qualifying attack with a FRESH (un-seeded) cap resource", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE], pilotEffectIds: [ENTITY_ID] }), mech("B", hexCell(5, 0, -5)));
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay });
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(true);
  });

  test("control: without the entity in the overlay, an Auxiliary melee attack never Lunges (honest degrade)", () => {
    const state = arena(mech("A", hexCell(0, 0, 0), { weapons: [AUX_MELEE] }), mech("B", hexCell(5, 0, -5)));
    const r = fireAt({ state, attackerId: "A", targetId: "B", weapon: AUX_MELEE, overlay: SEED_OVERLAY });
    expect(r.command.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
