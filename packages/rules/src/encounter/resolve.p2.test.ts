/**
 * The pending-damage transforms, driven
 * end-to-end through `resolve()` against the REAL seed content (`SEED_OVERLAY`):
 *   - **Inspiring Presence** (`t_leader`, Leadership Die) — `reduce_pending_damage`: a recorded
 *     1d6 draw subtracted from the target's own POST-mitigation damage, floored at 0.
 *   - **Argonaut Shield** (`ms_argonaut_shield`) — `split_pending_damage`: `ceil(pre/2)` to the
 *     bound partner (never a second independent halving), the remainder to the target, each
 *     side mitigating its own share with its own defenses.
 *   - **Multi-offer composition** — Brace AND an
 *     authored `on_damage_taken` offer both apply to the SAME hit, each keyed by its own
 *     `promptId`, composed rather than the first eligible offer shadowing the rest.
 *
 * This is the resolver tier (mirrors `resolve.brace.test.ts`'s shape); the CLI proofs
 * (`inspiring-presence.test.ts`, `argonaut.test.ts`) exercise the same mechanisms end-to-end over the wire.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ResourceDeltaStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { BRACED_STATUS } from "./reactionRegistry";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

/**
 * "Leadership Die" / "Argonaut Shield" live in `packs/core-rulebook`; these local literals are
 * byte-identical copies, kept here so this pending-damage-transform test stays hermetic (it
 * exercises the ENGINE reaction-window mechanism, not content faithfulness — that's the pack's own
 * entry tests' job). Both markers are attached directly to fixture combatants (bypassing their
 * planting actions), so only the STATUS entries are needed here.
 */
const LEADERSHIP_DIE_ENTRY: OverlayEntry = {
  id: "Leadership Die",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      optional: true,
      effect: [
        { op: "add_resource", key: "leadership_die", delta: -1, target: "self" },
        { op: "remove_status", status: "Leadership Die", target: "self" },
        { op: "reduce_pending_damage", dice: { count: 1, sides: 6 } },
      ],
    },
  ],
};
const ARGONAUT_SHIELD_ENTRY: OverlayEntry = {
  id: "Argonaut Shield",
  effects: [
    { kind: "modifier", mod: { resistance: "all" } },
    { kind: "triggered", on: "damage", effect: [{ op: "split_pending_damage" }] },
  ],
};
const OVERLAY_WITH_P2_FIXTURES = {
  ...SEED_OVERLAY,
  [LEADERSHIP_DIE_ENTRY.id]: LEADERSHIP_DIE_ENTRY,
  [ARGONAUT_SHIELD_ENTRY.id]: ARGONAUT_SHIELD_ENTRY,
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
    resources?: Record<string, number>;
    weapons?: WeaponProfile[];
  } = {},
): Combatant {
  const { x, y, base = {}, statuses = [], resources, weapons = [KINETIC_2D6] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...base },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** An arena with the attacker mid-turn — the reaction window only fires during "acting". */
function combat(...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function dmgSteps(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

type HitArgs = {
  state: EncounterState;
  damageDice: number[];
  choices: Record<string, string>;
  interactive?: boolean;
  over?: Partial<RequestAttack>;
};

function hit(args: HitArgs) {
  const { state, damageDice, choices, interactive, over } = args;
  return resolve({
    state,
    intent: ATTACK({ ...over, choices }),
    input: diceInputSource(scriptedDiceSource([8, ...damageDice])), // d20=8 hits exactly (evasion 8), no crit.
    effects: { interactive: interactive === true, overlay: OVERLAY_WITH_P2_FIXTURES },
  });
}

// ── Inspiring Presence (Leadership Die) — reduce_pending_damage ──────────────────────

describe("Inspiring Presence — the Leadership Die reduce offer (decision 9)", () => {
  function ally(overrides: Partial<Combatant> = {}): Combatant {
    return unit("B", {
      statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }],
      resources: { leadership_die: 1 },
      ...overrides,
    });
  }

  test("accepting expends the die, rolls 1d6, and subtracts POST-mitigation (7 - 5 = 2)", () => {
    const state = combat(unit("A"), ally());
    const choices = { "brace:B": "decline", "B#0:B": "use" };
    const r = resolved(hit({ state, damageDice: [3, 4, /* reduce roll */ 5], choices })); // 3+4=7 pre-mit, no armor/AP
    const d = dmgSteps(r)[0]!;
    expect(d.preMitigation).toBe(7);
    expect(d.final).toBe(2); // 7 - 5 = 2

    const consumed = r.steps.find((s): s is ResourceDeltaStep => s.op === "resource_delta" && s.key === "leadership_die");
    expect(consumed).toBeDefined();
    expect(consumed!.delta).toBe(-1);
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === "Leadership Die")).toBe(true);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(18); // 20 - 2
  });

  test("floors at 0 — a big roll never REFUNDS the excess as healing", () => {
    const state = combat(unit("A"), ally());
    const choices = { "brace:B": "decline", "B#0:B": "use" };
    const r = resolved(hit({ state, damageDice: [1, 1, /* reduce roll */ 6], choices })); // pre-mit 2, reduce 6 → floor 0
    const d = dmgSteps(r)[0]!;
    expect(d.final).toBe(0);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(20); // untouched
  });

  test("the reduce comes off the packet once, spilling across its instances in order (Core p.67 step 3, R5)", () => {
    // A 1d6 kinetic primary and a flat 5 explosive rider; the primary rolls 2 and the die rolls 3.
    // 2 of the 3 zero the primary and the last 1 comes off the rider: 0 + 4.
    const weapon: WeaponProfile = { ...KINETIC_2D6, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, riders: [{ count: 0, sides: 0, bonus: 5, type: "explosive" }] };
    const state = combat(unit("A", { weapons: [weapon] }), ally());
    const r = resolved(hit({ state, damageDice: [2, /* reduce roll */ 3], choices: { "brace:B": "decline", "B#0:B": "use" } }));
    expect(dmgSteps(r).map((d) => d.final)).toEqual([0, 4]);
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.B!.current.hp).toBe(16);
  });

  test("declining the offer takes the hit in full — the die + status are untouched", () => {
    const state = combat(unit("A"), ally());
    const choices = { "brace:B": "decline", "B#0:B": "decline" };
    const r = resolved(hit({ state, damageDice: [3, 4], choices }));
    expect(dmgSteps(r)[0]!.final).toBe(7);
    expect(r.steps.some((s) => s.op === "resource_delta")).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.resources?.leadership_die).toBe(1);
    expect(applied.combatants.B!.statuses.some((s) => s.name === "Leadership Die")).toBe(true);
  });

  test("replay-stable: re-running with the identical recorded choices + dice reproduces the identical reduce", () => {
    const state = combat(unit("A"), ally());
    const choices = { "brace:B": "decline", "B#0:B": "use" };
    const r1 = resolved(hit({ state, damageDice: [3, 4, 5], choices }));
    const r2 = resolved(hit({ state, damageDice: [3, 4, 5], choices }));
    expect(r2.steps).toEqual(r1.steps);
    expect(dmgSteps(r2)[0]!.final).toBe(dmgSteps(r1)[0]!.final);
  });

  test("undo refunds the die + the HP in ONE step (the batch is atomic)", () => {
    const state = combat(unit("A"), ally());
    const choices = { "brace:B": "decline", "B#0:B": "use" };
    const r = resolved(hit({ state, damageDice: [3, 4, 5], choices }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(18);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.combatants.B!.current.hp).toBe(20);
    expect(undone.combatants.B!.current.resources?.leadership_die).toBe(1);
    expect(undone.combatants.B!.statuses.some((s) => s.name === "Leadership Die")).toBe(true);
  });
});

// ── Argonaut Shield — split_pending_damage ────────────────────────────────────────────

describe("Argonaut Shield — the automatic split (decision 9)", () => {
  function shieldedAlly(): Combatant {
    return unit("B", { x: 0, y: 0, statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] });
  }

  test("ceil(pre/2) to the Drake, the remainder to the target — NEVER two independent halvings", () => {
    // pre-mitigation 7 (odd): protector share = ceil(7/2) = 4, target remainder = 3 (NOT
    // floor(7/2)=3 twice — the double-count trap this pins). The Drake carries no
    // Resistance grant of its own, so its share mitigates straight; the ally's OWN Argonaut
    // Shield status ALSO grants it Resistance unconditionally (a separate, always-on facet —
    // see the next test), so its remainder additionally halves: ceil(3/2) = 2.
    const state = combat(unit("A"), shieldedAlly(), unit("D", { x: 1, y: 0 }));
    const choices = { "brace:B": "decline" }; // B is a mech — Brace is always offered, always declined here.
    const r = resolved(hit({ state, damageDice: [3, 4], choices }));
    const [targetDamage, protectorDamage] = dmgSteps(r);
    expect(targetDamage!.preMitigation).toBe(3); // remainder — never floor(7/2)=3 rolled TWICE
    expect(protectorDamage!.preMitigation).toBe(4); // ceil(7/2)
    expect(targetDamage!.resisted).toBe(true);
    expect(targetDamage!.final).toBe(2); // ceil(3/2), the granted Resistance
    expect(protectorDamage!.resisted).toBe(false);
    expect(protectorDamage!.final).toBe(4); // no grant of its own — the full share
  });

  test("each side mitigates its OWN share with its OWN Armor — no cross-contamination", () => {
    const state = combat(
      unit("A"),
      unit("B", { x: 0, y: 0, base: { armor: 2 }, statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] }),
      unit("D", { x: 1, y: 0, base: { armor: 0 } }),
    );
    const choices = { "brace:B": "decline" };
    const r = resolved(hit({ state, damageDice: [3, 4], choices })); // pre-mit 7 → share 4 (Drake, armor 0) / remainder 3 (ally, armor 2)
    const [targetDamage, protectorDamage] = dmgSteps(r);
    expect(targetDamage!.armor).toBe(2);
    expect(targetDamage!.final).toBe(1); // (3 - 2 armor) then ceil(1/2) resisted = 1 (the granted Resistance)
    expect(protectorDamage!.armor).toBe(0);
    expect(protectorDamage!.final).toBe(4); // no armor, no Resistance grant of its own
  });

  test("a Shredded protector's share gets no Armor and no Resistance (Core p.78, R6)", () => {
    // D, Armor 2 and resistant to all, is Shredded: its 4 lands in full, not (4 − 2) / 2 = 1.
    const state = combat(
      unit("A"),
      shieldedAlly(),
      unit("D", { x: 1, y: 0, base: { armor: 2 }, statuses: [{ name: "Shredded", expiry: { kind: "until_removed" } }, { name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "B" }] }),
    );
    const r = resolved(hit({ state, damageDice: [3, 4], choices: { "brace:B": "decline" } }));
    const protectorDamage = dmgSteps(r).find((d) => d.target === "D")!;
    expect(protectorDamage).toMatchObject({ preMitigation: 4, armor: 0, resisted: false, final: 4 });
  });

  test("the ally's granted Resistance ALSO applies to its own (already-split) remainder", () => {
    // Argonaut Shield grants the ally Resistance to all damage — folded into the SAME mitigate
    // call as its remainder share (the unified resistant read), independent of Brace.
    const state = combat(unit("A"), shieldedAlly(), unit("D", { x: 1, y: 0 }));
    const choices = { "brace:B": "decline" };
    const r = resolved(hit({ state, damageDice: [3, 4], choices })); // remainder 3 → resisted → ceil(3/2) = 2
    const [targetDamage] = dmgSteps(r);
    expect(targetDamage!.resisted).toBe(true);
    expect(targetDamage!.final).toBe(2);
  });

  test("adjacency is re-checked at fire time: NOT adjacent ⇒ no split (the ally still keeps its Resistance)", () => {
    const state = combat(unit("A"), shieldedAlly(), unit("D", { x: 9, y: 9 })); // far away
    const choices = { "brace:B": "decline" };
    const r = resolved(hit({ state, damageDice: [3, 4], choices }));
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1); // no protector damage step at all
    expect(steps[0]!.preMitigation).toBe(7); // the FULL hit, not split
    expect(steps[0]!.resisted).toBe(true); // Resistance still applies (unconditional facet)
    expect(steps[0]!.final).toBe(4); // ceil(7/2)
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.D!.current.hp).toBe(20); // the Drake took nothing
  });

  test("the split composes with an accepted Brace on the SAME hit (both mitigation paths on the target's share)", () => {
    const state = combat(unit("A"), shieldedAlly(), unit("D", { x: 1, y: 0 }));
    const choices = { "brace:B": "brace" };
    const r = resolved(hit({ state, damageDice: [3, 4], choices })); // remainder 3, resistant (Brace ∨ facet either way) → ceil(3/2)=2
    const [targetDamage] = dmgSteps(r);
    expect(targetDamage!.resisted).toBe(true);
    expect(targetDamage!.final).toBe(2);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "brace" }]); // Brace still spends B's reaction; the split is automatic/free.
  });

  test("undo refunds BOTH the target's and the protector's HP in ONE step (the crown-jewel invariant)", () => {
    const state = combat(unit("A"), shieldedAlly(), unit("D", { x: 1, y: 0 }));
    const choices = { "brace:B": "decline" };
    const r = resolved(hit({ state, damageDice: [3, 4], choices }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBeLessThan(20);
    expect(applied.state.combatants.D!.current.hp).toBeLessThan(20);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.combatants.B!.current.hp).toBe(20);
    expect(undone.combatants.D!.current.hp).toBe(20);
  });
});

// ── Multi-offer composition ──────────────────────────────────────────────────────────

describe("multi-offer composition — Brace AND an authored offer both apply to ONE hit", () => {
  test("Brace's Resistance + the Leadership Die's reduce BOTH fold into the same hit, each keyed by its own promptId", () => {
    const state = combat(
      unit("A"),
      unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }),
    );
    const choices = { "brace:B": "brace", "B#0:B": "use" };
    // pre-mit 3+4=7 → Brace resists → ceil(7/2)=4 → Leadership Die reduces by the rolled 3 → final 1.
    const r = resolved(hit({ state, damageDice: [3, 4, /* reduce roll */ 3], choices }));
    const d = dmgSteps(r)[0]!;
    expect(d.resisted).toBe(true);
    expect(d.final).toBe(1); // 4 - 3
    expect(r.steps.some((s) => s.op === "status_add" && s.status === BRACED_STATUS)).toBe(true);
    expect(r.steps.some((s) => s.op === "resource_delta" && s.key === "leadership_die")).toBe(true);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "brace" }]); // Brace's reaction spend; Leadership Die spends none.
  });

  test("declining Brace but accepting the Leadership Die still composes (only the reduce applies)", () => {
    const state = combat(
      unit("A"),
      unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }),
    );
    const choices = { "brace:B": "decline", "B#0:B": "use" };
    const r = resolved(hit({ state, damageDice: [3, 4, 5], choices })); // 7, no resist, reduce 5 → final 2
    const d = dmgSteps(r)[0]!;
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(2);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("one undo refunds BOTH offers' consequences (Braced status, the reaction spend, the die, and the HP)", () => {
    const state = combat(
      unit("A"),
      unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }),
    );
    const choices = { "brace:B": "brace", "B#0:B": "use" };
    const r = resolved(hit({ state, damageDice: [3, 4, 3], choices }));
    const applied = unwrap(applyEncounter(state, r.command));
    const after = applied.state;
    expect(after.combatants.B!.current.hp).toBe(19); // 20 - 1
    expect(after.combatants.B!.statuses.some((s) => s.name === BRACED_STATUS)).toBe(true);
    expect(after.combatants.B!.current.resources?.leadership_die).toBe(0);
    expect(after.combatants.B!.statuses.some((s) => s.name === "Leadership Die")).toBe(false);

    const undone = unwrap(applyEncounter(after, applied.inverse)).state;
    expect(undone.combatants.B!.current.hp).toBe(20);
    expect(undone.combatants.B!.statuses.some((s) => s.name === BRACED_STATUS)).toBe(false);
    expect(undone.combatants.B!.current.resources?.leadership_die).toBe(1);
    expect(undone.combatants.B!.statuses.some((s) => s.name === "Leadership Die")).toBe(true);
  });

  test("interactive + both unanswered: the FIRST eligible offer (Brace) halts first — one prompt at a time", () => {
    const state = combat(
      unit("A"),
      unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }),
    );
    const r = hit({ state, damageDice: [3, 4], choices: {}, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.promptId).toBe("brace:B");
  });

  test("Brace answered, Leadership Die unanswered: the SECOND offer now halts (its own promptId)", () => {
    const state = combat(
      unit("A"),
      unit("B", { statuses: [{ name: "Leadership Die", expiry: { kind: "until_removed" } }], resources: { leadership_die: 1 } }),
    );
    const r = hit({ state, damageDice: [3, 4], choices: { "brace:B": "decline" }, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.promptId).toBe("B#0:B");
  });
});
