/**
 * The protector-gather direction + Bondmate/Type-3 nomination, driven end-to-end through
 * `resolve()` against the REAL seed content
 * (`SEED_OVERLAY`):
 *   - **Intercede** (`t_bonded:2` "Sundance", carried by the "Bondmate" status) —
 *     `redirect_pending_damage`: the THIRD prompt-routing case (`who` = the protector, neither
 *     attacker nor target), condition-gated on adjacency + line of sight + the protector's own
 *     `"intercede"`-named 1/round cap; on accept the hit's FULL pre-mitigation damage moves to the
 *     protector (their own Armor/Resistance applies), the Bondmate takes nothing.
 *   - **Type-3 Projected Shield** (`ms_type_3_projected_shield`) — the `attacker_is`/`target_is`
 *     identity predicates: two condition-gated ±2 Difficulty modifiers covering BOTH directions of
 *     a nominated pair, third parties unaffected, expiring at the nominator's next turn START
 *     (`source_next_turn_start`, the duration bus's first `turn_start`-keyed variant).
 *
 * This is the resolver tier (mirrors `resolve.brace.test.ts`/`resolve.p2.test.ts`'s shape); the CLI
 * proofs (`intercede.test.ts`, `cli/proofs/type3.test.ts`) exercise the same mechanisms end-to-end over the wire
 * (including the GM backstop, which is a room-level routing concern this tier doesn't drive).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { statusCleanupSteps } from "./effects/cleanupListeners";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

/**
 * "Bondmate" / "Projected Shield" live in `packs/core-rulebook`; these local literals are
 * byte-identical copies, kept here so this protector-gather test stays hermetic (it exercises the
 * ENGINE reaction-window mechanism, not content faithfulness — that's the pack's own entry tests'
 * job). Both markers are attached directly to fixture combatants (bypassing their planting
 * actions), so only the STATUS entries are needed.
 */
const BONDMATE_ENTRY: OverlayEntry = {
  id: "Bondmate",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      optional: true,
      protector: true,
      name: "intercede",
      effect: [{ op: "redirect_pending_damage" }],
    },
  ],
};
const PROJECTED_SHIELD_ENTRY: OverlayEntry = {
  id: "Projected Shield",
  effects: [
    { kind: "modifier", condition: { op: "target_is", who: "partner" }, mod: { attackerAccuracy: -2 } },
    { kind: "modifier", condition: { op: "attacker_is", who: "partner" }, mod: { targetAccuracy: -2 } },
  ],
};
const OVERLAY_WITH_P3_FIXTURES = {
  ...SEED_OVERLAY,
  [BONDMATE_ENTRY.id]: BONDMATE_ENTRY,
  [PROJECTED_SHIELD_ENTRY.id]: PROJECTED_SHIELD_ENTRY,
};

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function unit(
  id: string,
  opts: {
    x?: number;
    y?: number;
    base?: Partial<Combatant["base"]>;
    statuses?: Combatant["statuses"];
    weapons?: WeaponProfile[];
  } = {},
): Combatant {
  const { x, y, base = {}, statuses = [], weapons = [KINETIC_2D6] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...base },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** An arena with `activeId` mid-turn — the reaction window / a Protocol only fires during "acting". */
function combat(activeId: string, ...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

/** Override the named-reaction round cap (to test "already used this round → no offer"). */
function withReactionUses(s: EncounterState, reactionUses: Record<string, Record<string, number>>): EncounterState {
  return { ...s, activation: { ...s.activation, reactionUses } };
}

function attackIntent(attacker: string, target: string, over: Partial<RequestAttack> = {}): RequestAttack {
  return { type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0, ...over };
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function dmgSteps(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

type HitArgs = {
  state: EncounterState;
  attacker: string;
  target: string;
  damageDice: number[];
  choices: Record<string, string>;
  interactive?: boolean;
};

function hit(args: HitArgs) {
  const { state, attacker, target, damageDice, choices, interactive } = args;
  return resolve({
    state,
    intent: attackIntent(attacker, target, { choices }),
    input: diceInputSource(scriptedDiceSource([8, ...damageDice])), // d20=8 hits exactly (evasion 8), no crit.
    effects: { interactive: interactive === true, overlay: OVERLAY_WITH_P3_FIXTURES },
  });
}

// ── Intercede — the protector-gather direction + redirect_pending_damage ────────────────────

describe("Intercede — Bondmate's protector-gathered redirect", () => {
  /** A(attacker, 5,0) hits B(bondmate/target, 0,0); C(protector, 1,0) is adjacent to B, LoS to A. */
  function scene(): EncounterState {
    return combat(
      "A",
      unit("A", { x: 5, y: 0 }),
      unit("B", { x: 0, y: 0 }),
      unit("C", { x: 1, y: 0, statuses: [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }] }),
    );
  }

  test("interactive + unanswered: the offer halts on the PROTECTOR's prompt, who = C (the third routing case)", () => {
    const state = scene();
    const r = hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices: { "brace:B": "decline" }, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("C"); // neither the attacker (A) nor the target (B)
    expect(r.promptId).toBe("C#0:C"); // the decider-carrying convention: <offerId>:<protectorId>
  });

  test("a MUTUAL Bondmate stamp (both sides pointing at each other) does NOT create a spurious target-side offer — the target's OWN copy is excluded by its `protector: true` flag", () => {
    // The GM/player convention stamps Bondmate on EACH side — B also
    // carries a Bondmate marker (pointing back at C). Without `compileAuthoredOffers` excluding
    // `protector: true` handlers, B's own copy would be misread as a target-class offer
    // ("B#0:B"), shadowing the REAL protector offer ("C#0:C") since it's gathered FIRST in the
    // offers list — a regression this test pins (caught by `intercede.test.ts`).
    const base = scene();
    const mutual: EncounterState = {
      ...base,
      combatants: {
        ...base.combatants,
        B: {
          ...base.combatants.B!,
          statuses: [...base.combatants.B!.statuses, { name: "Bondmate", expiry: { kind: "until_removed" }, partner: "C" }],
        },
      },
    };
    const r = hit({ state: mutual, attacker: "A", target: "B", damageDice: [3, 4], choices: { "brace:B": "decline" }, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("C");
    expect(r.promptId).toBe("C#0:C");
  });

  test("accept: the FULL pre-mitigation damage redirects to the protector, who mitigates with its OWN armor; the Bondmate takes NOTHING", () => {
    const state = scene();
    const choices = { "brace:B": "decline", "C#0:C": "use" };
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices })); // pre-mit 7
    const [targetDamage, protectorDamage] = dmgSteps(r);
    expect(targetDamage!.preMitigation).toBe(0); // NOT ceil(7/2) — the full amount moved, never a split
    expect(targetDamage!.final).toBe(0);
    expect(protectorDamage!.preMitigation).toBe(7);
    expect(protectorDamage!.final).toBe(7); // C's own armor 0, no resistance grant
    expect(r.reactionSpentBy).toEqual([{ combatantId: "C", name: "intercede" }]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(20); // the Bondmate takes nothing
    expect(applied.combatants.C!.current.hp).toBe(13); // 20 - 7
  });

  test("decline: the Bondmate takes the hit in full, the protector is untouched", () => {
    const state = scene();
    const choices = { "brace:B": "decline", "C#0:C": "decline" };
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1); // no protector damage step at all
    expect(steps[0]!.final).toBe(7);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(13);
    expect(applied.combatants.C!.current.hp).toBe(20);
  });

  test("GM backstop / no answer at all (non-interactive default): declines, exactly like an unanswered Brace", () => {
    const state = scene();
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices: {} }));
    expect(dmgSteps(r)[0]!.final).toBe(7);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(13);
  });

  test("the 1/round cap holds — a SECOND Intercede in the same round is refused (the offer is never even eligible)", () => {
    // C already spent its "intercede" reaction once this round.
    const state = withReactionUses(scene(), { C: { intercede: 1 } });
    const choices = { "brace:B": "decline", "C#0:C": "use" };
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    // No redirect fired — the offer was filtered out at `eligible()` before the recorded answer
    // was ever consulted, so B takes the hit in full and C is untouched.
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.final).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("adjacency is condition-gated: C NOT adjacent to B ⇒ no offer at all", () => {
    const state = combat(
      "A",
      unit("A", { x: 5, y: 0 }),
      unit("B", { x: 0, y: 0 }),
      unit("C", { x: 9, y: 9, statuses: [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }] }),
    );
    const choices = { "brace:B": "decline", "C#0:C": "use" };
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    expect(dmgSteps(r)).toHaveLength(1); // no protector damage step — the offer never compiled
    expect(dmgSteps(r)[0]!.final).toBe(7);
  });

  test("line of sight is condition-gated: LoS blocked by intervening terrain ⇒ no offer at all", () => {
    const arenaState = arena(
      unit("A", { x: 5, y: 0 }),
      unit("B", { x: 0, y: 0 }),
      unit("C", { x: 1, y: 0, statuses: [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" }] }),
    );
    // A wall blocking the sightline between A (5,0) and C (1,0).
    const blocked = unwrap(
      applyEncounter(arenaState, { type: "set_terrain", actorId: "gm", cell: squareCell(3, 0), terrain: customTerrainCell({ blocksSight: true }) }),
    ).state;
    const state = unwrap(applyEncounter(blocked, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const choices = { "brace:B": "decline", "C#0:C": "use" };
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    expect(dmgSteps(r)).toHaveLength(1);
    expect(dmgSteps(r)[0]!.final).toBe(7);
  });

  test("undo refunds the FULL redirect in ONE step (the crown-jewel invariant) — the protector's hp_delta is a grounded step inside the attacker's resolution", () => {
    const state = scene();
    const choices = { "brace:B": "decline", "C#0:C": "use" };
    const r = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(20);
    expect(applied.state.combatants.C!.current.hp).toBe(13);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.combatants.B!.current.hp).toBe(20);
    expect(undone.combatants.C!.current.hp).toBe(20);
  });

  test("replay-stable: identical recorded choices + dice reproduce the identical redirect", () => {
    const state = scene();
    const choices = { "brace:B": "decline", "C#0:C": "use" };
    const r1 = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    const r2 = resolved(hit({ state, attacker: "A", target: "B", damageDice: [3, 4], choices }));
    expect(r2.steps).toEqual(r1.steps);
  });
});

// ── Type-3 Projected Shield — the attacker_is/target_is identity predicates ──────────────────

describe("Type-3 Projected Shield — the nomination's ±2 Difficulty in both directions", () => {
  /** N (nominee) carries the planted marker, partner = P (the Protocol user); E is a bystander. */
  function combatants(): Combatant[] {
    return [
      // `source` (who applied it — drives `source_next_turn_start` expiry timing) is auto-stamped
      // by the real `add_status` atom at resolve time (`selfId(ctx)` = the Protocol user); this
      // hand-built fixture sets it explicitly to match what real play produces. `partner` is the
      // separate relationship pointer the identity predicates read.
      unit("N", { statuses: [{ name: "Projected Shield", expiry: { kind: "turn", edge: "start", who: "source" }, source: "P", partner: "P" }] }),
      unit("P"),
      unit("E"), // a third party — unaffected either way.
    ];
  }

  /** An arena with `activeId` mid-turn (the shared `combat` helper needs the active id first). */
  function nominated(activeId: string): EncounterState {
    return combat(activeId, ...combatants());
  }

  function toHitOf(r: Resolved): ToHitStep {
    const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    if (!step) throw new Error("expected a to_hit step");
    return step;
  }

  test("direction 1 — the nominee's OWN attack against the Protocol user gets attackerAccuracy -2", () => {
    const state = nominated("N");
    const r = resolved(hit({ state, attacker: "N", target: "P", damageDice: [3, 4], choices: { "brace:P": "decline" } }));
    expect(toHitOf(r).statusAccuracy!.attacker).toBe(-2);
    expect(toHitOf(r).statusAccuracy!.target).toBe(0);
  });

  test("direction 2 — the Protocol user's OWN attack against the nominee gets targetAccuracy -2", () => {
    const state = nominated("P");
    const r = resolved(hit({ state, attacker: "P", target: "N", damageDice: [3, 4], choices: { "brace:N": "decline" } }));
    expect(toHitOf(r).statusAccuracy!.target).toBe(-2);
    expect(toHitOf(r).statusAccuracy!.attacker).toBe(0);
  });

  test("third parties are unaffected in EITHER direction", () => {
    const state1 = nominated("N");
    const r1 = resolved(hit({ state: state1, attacker: "N", target: "E", damageDice: [3, 4], choices: { "brace:E": "decline" } }));
    expect(toHitOf(r1).statusAccuracy!.attacker).toBe(0);
    expect(toHitOf(r1).statusAccuracy!.target).toBe(0);

    const state2 = nominated("E");
    const r2 = resolved(hit({ state: state2, attacker: "E", target: "N", damageDice: [3, 4], choices: { "brace:N": "decline" } }));
    expect(toHitOf(r2).statusAccuracy!.attacker).toBe(0);
    expect(toHitOf(r2).statusAccuracy!.target).toBe(0);
  });

  test("expires at the START of the Protocol user's next turn (source_next_turn_start) — the duration bus's first turn_start variant", () => {
    const state = arena(...combatants());
    // Not yet — P's turn hasn't started.
    expect(statusCleanupSteps(state, { kind: "turn_start", combatant: "N", turnOrdinal: 0 })).toHaveLength(0); // wrong combatant
    expect(statusCleanupSteps(state, { kind: "turn_end", combatant: "P", turnOrdinal: 0 })).toHaveLength(0); // wrong lifecycle moment
    const removed = statusCleanupSteps(state, { kind: "turn_start", combatant: "P", turnOrdinal: 0 });
    expect(removed).toHaveLength(1);
    expect(removed[0]!.status).toBe("Projected Shield");
    expect(removed[0]!.target).toBe("N");
  });
});
