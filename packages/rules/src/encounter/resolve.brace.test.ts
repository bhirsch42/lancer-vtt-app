/**
 * **Brace** — the defender's-reaction interception window. Drives `resolve` against the built-in
 * reaction registry: Brace halves the
 * triggering attack via **Resistance** (the `mitigate` path, rounding up after Armor — RAW
 * Golden Rule II), applies the durational **`Braced`** status (+1 Difficulty to other attacks,
 * expiring at the end of the bracer's next turn), records the defender to spend a reaction
 * (`reactionSpentBy`), and reproduces a recorded `brace`/`decline` choice on replay. The registry
 * offers Brace only to an eligible **mech** target with its reaction **unspent**. `who` defaults
 * to the acting actor for every pre-existing same-actor prompt (preserved byte-for-byte).
 *
 * This is the resolver/reducer tier: the registry THROWS the `who = target` signal and the
 * resolver HANDLES the recorded brace/decline answers. The cross-actor prompt ROUTING (to the
 * defender + GM) and the `cli/proofs/brace.test.ts` CLI proof live elsewhere.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  hexCell,
  HIDDEN_STATUS,
  type Cell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type StatusAddStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { recordingDiceSource, scriptedDiceSource, type DiceSource } from "../dice";
import { resolve, diceInputSource, type NeedsDecision, type Resolved } from "./resolve";
import { statusCleanupSteps } from "./effects/cleanupListeners";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";
import { BRACED_STATUS } from "./reactionRegistry";

// ── fixtures ──────────────────────────────────────────────────────────────────

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function weaponed(over: Partial<WeaponProfile>): WeaponProfile {
  return { ...KINETIC_2D6, ...over };
}

/** A unit (mech by default; pass `kind: "npc"` for the NPC-can't-Brace case). attackBonus 0 ⇒ d20 IS the to-hit. */
function unit(
  id: string,
  opts: { kind?: Combatant["kind"]; base?: Partial<Combatant["base"]>; weapons?: WeaponProfile[] } = {},
): Combatant {
  const { kind = "mech", base = {}, weapons = [KINETIC_2D6] } = opts;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons,
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      ...base,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(attacker: Combatant, target: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/**
 * An arena with the attacker mid-turn (`turn.phase === "acting"`) — reactions only fire during
 * sequenced combat (the registry's gate), so a Brace offer needs a turn in progress. In real
 * combat every attack lands on someone's turn, so this is the realistic setup.
 */
function combat(attacker: Combatant, target: Combatant): EncounterState {
  const s = arena(attacker, target);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: attacker.id })).state;
}

/** Override the global reaction slot (to test "reaction slot already spent → no offer"). */
function withReactionSlot(s: EncounterState, reactionSlot: Record<string, number>): EncounterState {
  return { ...s, activation: { ...s.activation, reactionSlot } };
}

/** Override the named-reaction round cap (to test "already Braced this round → no offer"). */
function withReactionUses(s: EncounterState, reactionUses: Record<string, Record<string, number>>): EncounterState {
  return { ...s, activation: { ...s.activation, reactionUses } };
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

function dmgStep(r: Resolved): DamageStep {
  const d = r.steps.find((s) => s.op === "damage");
  if (!d || d.op !== "damage") throw new Error("no damage step");
  return d;
}

function bracedStep(r: Resolved): StatusAddStep | undefined {
  const s = r.steps.find((x) => x.op === "status_add" && x.status === BRACED_STATUS);
  return s && s.op === "status_add" ? s : undefined;
}

/**
 * Resolve a hit (d20=8 ≥ evasion 8, attackBonus 0) with the scripted damage dice. `brace` records
 * a `brace`/`decline` answer for target B; omit it for the un-answered (interactive) case.
 * `overlay: true` opts into the seed overlay (`effects: {}`) — needed only when a fixture puts a
 * status on a combatant (Shredded, …) whose modifier the overlay fold must read; the built-in
 * Brace mechanism itself needs no overlay, so every pre-existing test omits this.
 */
function hit(state: EncounterState, damageDice: number[], opts: { brace?: "brace" | "decline"; interactive?: boolean; overlay?: boolean; over?: Partial<RequestAttack> } = {}) {
  const choices = opts.brace ? { "brace:B": opts.brace } : undefined;
  return resolve({
    state,
    intent: ATTACK({ ...opts.over, ...(choices ? { choices } : {}) }),
    input: diceInputSource(scriptedDiceSource([8, ...damageDice])),
    ...(opts.interactive ? { effects: { interactive: true } } : opts.overlay ? { effects: {} } : {}),
  });
}

// ── Brace halves via Resistance (with rounding, after Armor) ─────────────────────

describe("Brace halves the triggering attack via Resistance (round up, after Armor)", () => {
  test("odd total rounds UP (Golden Rule II): 7 → 4", () => {
    const state = combat(unit("A"), unit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "brace" })); // 3+4 = 7
    const d = dmgStep(r);
    expect(d.resisted).toBe(true);
    expect(d.preMitigation).toBe(7);
    expect(d.final).toBe(4); // ceil(7/2) = 4
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.B!.current.hp).toBe(16); // 20 - 4
  });

  test("even total halves exactly: 6 → 3", () => {
    const state = combat(unit("A"), unit("B"));
    const r = resolved(hit(state, [3, 3], { brace: "brace" })); // 6
    expect(dmgStep(r).final).toBe(3);
  });

  test("Resistance is applied AFTER Armor: armor 2 on 7 → 5 → ceil(5/2)=3", () => {
    const state = combat(unit("A"), unit("B", { base: { armor: 2 } }));
    const r = resolved(hit(state, [3, 4], { brace: "brace" })); // 7 - armor 2 = 5, then halved up = 3
    const d = dmgStep(r);
    expect(d.armor).toBe(2);
    expect(d.final).toBe(3);
  });

  test("without Brace the same hit lands full (no Resistance)", () => {
    const state = combat(unit("A"), unit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "decline" }));
    const d = dmgStep(r);
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(7);
  });
});

// ── Shredded suppresses Resistance ───────────────────────────────────────────────

describe("Shredded suppresses Resistance even when Braced (RAW Core p.78 — 'don't benefit from ARMOR or RESISTANCE')", () => {
  test("Brace vs a Shredded target: final damage is UNHALVED (outcome flip from the Golden Rule II test above)", () => {
    const b = unit("B");
    b.statuses = [{ name: "Shredded", expiry: { kind: "until_removed" } }];
    const state = combat(unit("A"), b);
    // Same 7-total hit as "odd total rounds UP" above, which halves to 4 when Braced —
    // here the SAME brace answer produces NO halving at all: Shredded blocks it.
    const r = resolved(hit(state, [3, 4], { brace: "brace", overlay: true }));
    const d = dmgStep(r);
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(7);
  });
});

// ── the +1-Difficulty status + the reaction spend ────────────────────────────────

describe("Brace applies the durational +1-Difficulty status and spends a reaction", () => {
  test("on brace: a Braced status_add (target_next_turn_end) + reactionSpentBy = the defender", () => {
    const state = combat(unit("A"), unit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "brace" }));
    const step = bracedStep(r);
    expect(step).toBeDefined();
    expect(step!.target).toBe("B");
    expect(step!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(step!.source).toBe("B");
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "brace" }]);
  });

  test("on decline: no Braced status, no reaction spent", () => {
    const state = combat(unit("A"), unit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "decline" }));
    expect(bracedStep(r)).toBeUndefined();
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("the Braced status expires at the end of the BRACER's next turn (not the attacker's)", () => {
    const state = combat(unit("A"), unit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "brace" }));
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.B!.statuses.some((s) => s.name === BRACED_STATUS)).toBe(true);
    // Attacker A's turn ending does NOT clear it.
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "A", turnOrdinal: 0 }).some((s) => s.status === BRACED_STATUS)).toBe(false);
    // The bracer B's turn ending DOES.
    const removed = statusCleanupSteps(after, { kind: "turn_end", combatant: "B", turnOrdinal: 0 });
    expect(removed.some((s) => s.status === BRACED_STATUS && s.target === "B")).toBe(true);
  });

  test("the +1 Difficulty bites a SUBSEQUENT attack against the bracer (target accuracy −1)", () => {
    const state = combat(unit("A"), unit("B"));
    const braced = unwrap(applyEncounter(state, resolved(hit(state, [3, 4], { brace: "brace" })).command)).state;
    // A fresh attack against the now-Braced B reads the −1 target-accuracy off the status overlay.
    const next = resolved(
      resolve({ state: braced, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1, 1])), effects: { interactive: false } }),
    );
    const toHit = next.steps.find((s) => s.op === "to_hit");
    if (!toHit || toHit.op !== "to_hit") throw new Error("no to_hit");
    expect(toHit.statusAccuracy?.target).toBe(-1);
  });
});

// ── Brace reveals Hidden (RAW: "Hidden is lost if you… take a Reaction") ─────────
// A reaction is a reaction whether or not it fires an attack of its own; Overwatch already
// reveals via the shared post-attack observer (it IS an attack), but Brace produces no
// `to_hit`/`save` step of its own, so it needs its own reveal.

describe("Brace reveals Hidden (raw-fidelity-sweep item 6)", () => {
  function hiddenUnit(id: string, opts: Parameters<typeof unit>[1] = {}): Combatant {
    return { ...unit(id, opts), statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] };
  }

  test("on brace: the Hidden bracer's Hidden clears (a status_remove step, applied)", () => {
    const state = combat(unit("A"), hiddenUnit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "brace" }));
    const cleared = r.steps.find((s) => s.op === "status_remove" && s.status === HIDDEN_STATUS && s.target === "B");
    expect(cleared).toBeDefined();
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(hasStatus(applied.combatants.B!.statuses, HIDDEN_STATUS)).toBe(false);
  });

  test("on decline: Hidden is UNTOUCHED — declining the offer never took the reaction", () => {
    const state = combat(unit("A"), hiddenUnit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "decline" }));
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === HIDDEN_STATUS)).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(hasStatus(applied.combatants.B!.statuses, HIDDEN_STATUS)).toBe(true);
  });

  test("a non-Hidden bracer emits no extra step (idempotent — clearHiddenSteps is a no-op)", () => {
    const state = combat(unit("A"), unit("B")); // B is NOT Hidden
    const r = resolved(hit(state, [3, 4], { brace: "brace" }));
    expect(r.steps.some((s) => s.op === "status_remove" && s.status === HIDDEN_STATUS)).toBe(false);
  });

  test("undo restores Hidden along with the rest of the Brace outcome", () => {
    const state = combat(unit("A"), hiddenUnit("B"));
    const r = resolved(hit(state, [3, 4], { brace: "brace" }));
    const applied = unwrap(applyEncounter(state, r.command));
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(hasStatus(undone.combatants.B!.statuses, HIDDEN_STATUS)).toBe(true);
  });
});

// ── the offer gate: eligible mech with unspent reaction only ─────────────────────

describe("the registry offers Brace only to an eligible mech with its reaction unspent", () => {
  test("interactive + unanswered + eligible ⇒ needs_decision (who = the TARGET, options brace/decline)", () => {
    const state = combat(unit("A"), unit("B"));
    const r = hit(state, [3, 4], { interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("B"); // the cross-actor field — the defender answers
    expect(r.promptId).toBe("brace:B");
    expect(r.options.map((o) => o.id)).toEqual(["brace", "decline"]);
    // The card's short title and its one-line PRICE (RAW Core p.73's next-turn lockout — the
    // Resistance is what the damage tiles already show).
    expect(r.title).toBe("Brace");
    expect(r.summary).toBe("Uses your reaction · next turn: 1 quick action, no reactions");
  });

  test("an NPC target gets NO offer (NPCs cannot Brace) — resolves full damage", () => {
    const state = combat(unit("A"), unit("B", { kind: "npc" }));
    const r = resolved(hit(state, [3, 4], { interactive: true }));
    expect(dmgStep(r).final).toBe(7);
    expect(bracedStep(r)).toBeUndefined();
  });

  test("the global reaction slot already spent this round ⇒ NO offer (resolves full damage)", () => {
    const state = withReactionSlot(combat(unit("A"), unit("B")), { B: 0 });
    const r = resolved(hit(state, [3, 4], { interactive: true }));
    expect(dmgStep(r).final).toBe(7);
    expect(bracedStep(r)).toBeUndefined();
  });

  // ── the named "brace" 1/round cap, independent of the slot ──
  test("already Braced this round (named cap exhausted) ⇒ NO offer even with an open slot", () => {
    const state = withReactionUses(combat(unit("A"), unit("B")), { B: { brace: 1 } });
    const r = resolved(hit(state, [3, 4], { interactive: true }));
    expect(dmgStep(r).final).toBe(7);
    expect(bracedStep(r)).toBeUndefined();
  });

  test("an open slot AND an unused named cap together ⇒ offered (both gates must pass)", () => {
    const state = withReactionUses(withReactionSlot(combat(unit("A"), unit("B")), { B: 1 }), { B: { overwatch: 1 } });
    const r = hit(state, [3, 4], { interactive: true });
    expect(r.kind).toBe("needs_decision"); // Brace is still offered — "overwatch" is a DIFFERENT named id
  });
});

// ── `who` defaults to the acting actor for an existing same-actor prompt ─────────

describe("who defaults to the acting actor (existing prompts preserved byte-for-byte)", () => {
  test("a variable-damage-type prompt still routes to the ATTACKER (who = actor)", () => {
    const a = unit("A", { weapons: [weaponed({ damage: { count: 2, sides: 6, bonus: 0, type: "variable" } })] });
    const state = arena(a, unit("B"));
    // Variable-damage-type resolves BEFORE any dice — interactive + unanswered ⇒ its own prompt.
    const r = resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 3, 4])), effects: { interactive: true } });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("A"); // the same-actor default — unchanged by the new `who` field
    expect(r.promptId).toBe("damage_type:w_kinetic");
  });
});

// ── the AREA fan-out records every caught target's reaction spend ────────────────

/**
 * **`area-attack-resource-cap-consume` Phase 2.** Every case above fires at a SINGLE target, so
 * none of them can see what an area attack does with a reaction. {@link resolveAreaAttack} calls
 * `resolveSingleTarget` once per caught target and — until this phase — kept only `command.steps`
 * and `warnings`, dropping each sub-resolution's `reactionSpentBy` on the floor. The `Braced`
 * status landed and the damage halved, but the room never got the `spend_reaction` sibling to
 * fold: **a defender who Braced against a Blast halved the damage and kept their reaction.**
 *
 * The collect is a **plain concat, deliberately NOT the (carrier, key) dedupe the cap step two
 * lines above it gets** — see `attack.ts`'s own comment at the collect site and `decisions/0173`
 * (which rules on frequency caps and says nothing about reaction spends). Brace is keyed on the
 * TARGET (`brace:<targetId>`), each caught target is its own sub-resolution, and each entry names
 * a DIFFERENT reactor spending their own reaction against their own damage — so the two-bracer
 * case below returns two entries, and collapsing them would silently refund one defender.
 *
 * **The fixture requirement, found the hard way:** the arena must `activate_unit` the attacker.
 * `gatherReaction` returns `NO_REACTION` outright when `activation.turn.phase !== "acting"`
 * (reactions only fire during sequenced combat), so without it there is no offer at all, no
 * `Braced` step, and "reactionSpentBy is what we expect" passes vacuously against `undefined` on
 * both sides of the fix. Every case below asserts the `Braced` `status_add` actually landed, so
 * the case cannot go vacuous if that gate ever moves again.
 */
describe("an area attack records the reaction its caught targets spent (the fan-out drop, Phase 2)", () => {
  /** Blast 2 — the template catches BOTH B and C, each resolved by its own `resolveSingleTarget`. */
  const BLAST: WeaponProfile = weaponed({
    id: "mw_brace_blast",
    name: "Test Brace Mortar",
    damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
    range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
  });

  /** This file's own `unit` builds an UNPLACED combatant; an area template needs cells. */
  function placed(c: Combatant, pos: Cell): Combatant {
    return { ...c, pos };
  }
  /** A far-off attacker and two mechs on opposite sides of the aim point, blast centered between. */
  function blastArena(): EncounterState {
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    const cs = [
      placed(unit("A", { weapons: [BLAST] }), hexCell(6, -6, 0)),
      placed(unit("B"), hexCell(1, 0, -1)),
      placed(unit("C"), hexCell(-1, 0, 1)),
    ];
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    // Load-bearing — see the describe header. Without it `turn.phase` is never `"acting"`, no
    // reaction offer is ever compiled, and every assertion below goes vacuous.
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  }

  const blastAt = (choices: Record<string, string>): RequestAttack => ({
    type: "request_attack",
    attacker: "A",
    target: { kind: "cell", cell: hexCell(0, 0, 0) as never },
    weapon: BLAST.id,
    accuracy: 0,
    choices,
  });
  // The shared pool is rolled ONCE upfront — 2d6 base [3,4] then its crit extension [1,1] (drawn
  // even though nobody crits) — then one d20 per caught target in id order (B, then C). d20 8 +
  // attackBonus 0 >= evasion 8 ⇒ both hit; 8 < 20 ⇒ neither crits. Pool total 7.
  const FAN_DICE = [3, 4, 1, 1, 8, 8];
  const fire = (choices: Record<string, string>) =>
    resolved(resolve({ state: blastArena(), intent: blastAt(choices), input: diceInputSource(scriptedDiceSource(FAN_DICE)) }));

  const bracedOn = (r: Resolved, id: string) =>
    r.steps.some((s) => s.op === "status_add" && s.status === BRACED_STATUS && s.target === id);
  /**
   * A `damage` step carries no `target` of its own — the fan-out emits one per-target block
   * (`to_hit` → `damage` → `hp_delta` → any status), so the owning combatant is named by the
   * `hp_delta` that follows it. Walk back from that combatant's `hp_delta` rather than filtering
   * `damage` by a field it doesn't have (which silently matches nothing and reads as "no damage").
   */
  const dmgOn = (r: Resolved, id: string): DamageStep => {
    const at = r.steps.findIndex((s) => s.op === "hp_delta" && s.target === id);
    if (at < 0) throw new Error(`no hp_delta for ${id} — the fan-out never damaged it`);
    for (let i = at - 1; i >= 0; i--) {
      const s = r.steps[i]!;
      if (s.op === "damage") return s;
    }
    throw new Error(`no damage step preceding ${id}'s hp_delta`);
  };

  test("a Blast catching TWO with a recorded brace answer for ONE reports that defender's spend", () => {
    const r = fire({ "brace:B": "brace" });
    // Positive control #1: the fan-out really caught two characters.
    expect(r.steps.filter((s) => s.op === "to_hit").map((s) => (s as { target?: string }).target).sort()).toEqual(["B", "C"]);
    // Positive control #2 — the anti-vacuity assertion. The Brace genuinely FIRED: B carries the
    // durational `Braced` and took Resistance-halved damage (ceil(7/2) = 4) where C, who has no
    // recorded answer and therefore declined, took the full 7. Without this, a fixture whose offer
    // was never compiled would satisfy the `reactionSpentBy` assertion by being undefined for the
    // wrong reason — which is exactly what this file's `activate_unit` requirement guards.
    expect(bracedOn(r, "B")).toBe(true);
    expect(dmgOn(r, "B").resisted).toBe(true);
    expect(dmgOn(r, "B").final).toBe(4);
    expect(dmgOn(r, "C").final).toBe(7);
    // The drop itself: `undefined` before this phase, so the room folded no `spend_reaction` and
    // B kept a reaction it had just used.
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "brace" }]);
  });

  test("BOTH caught targets bracing reports BOTH — a per-reactor concat, not a collapse", () => {
    // This is the case that says the collect must not borrow the cap step's (carrier, key)
    // dedupe: two DIFFERENT defenders each spent their own reaction against their own damage
    // instance, and collapsing to one entry would refund whichever one lost the coin flip.
    const r = fire({ "brace:B": "brace", "brace:C": "brace" });
    expect(bracedOn(r, "B")).toBe(true);
    expect(bracedOn(r, "C")).toBe(true);
    expect(dmgOn(r, "B").final).toBe(4);
    expect(dmgOn(r, "C").final).toBe(4);
    expect(r.reactionSpentBy).toEqual([
      { combatantId: "B", name: "brace" },
      { combatantId: "C", name: "brace" },
    ]);
  });

  test("nobody bracing leaves the field absent — the guard matches the single-target spine's", () => {
    const r = fire({ "brace:B": "decline", "brace:C": "decline" });
    expect(r.steps.filter((s) => s.op === "to_hit")).toHaveLength(2); // the attack still happened
    expect(bracedOn(r, "B")).toBe(false);
    expect(dmgOn(r, "B").final).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  /**
   * **The interactive fan-out** (`area-attack-reaction-offers` Phase 1). The cases above all
   * pre-record their answers; these drive the path where nobody has answered yet, which is what a
   * real table hits. `resolveAreaAttack` used to force `interactive: false` onto every
   * sub-resolution and `continue` past any `needs_decision` a sub returned, so a caught mech was
   * declined for silently. Now the halt propagates out of the fan-out and the room round-trips it.
   *
   * `fireRaw` is `fire` without the `resolved()` narrowing, because the whole point is the
   * `needs_decision` arm. `effects: { interactive: true }` is what the room passes for every
   * intent (`refereeIntent.ts`'s `cfg`).
   */
  const fireRaw = (choices: Record<string, string>, state: EncounterState = blastArena(), dice: readonly number[] = FAN_DICE) =>
    resolve({ state, intent: blastAt(choices), input: diceInputSource(scriptedDiceSource(dice)), effects: { interactive: true } });

  const halted = (r: ReturnType<typeof resolve>): NeedsDecision => {
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    return r;
  };

  test("(a) an unanswered Blast halts on the FIRST caught mech instead of declining for it", () => {
    const d = halted(fireRaw({}));
    expect(d.who).toBe("B");
    expect(d.promptId).toBe("brace:B");
    // The damage is already rolled when the window opens (Core p.73), so the preview is populated:
    // the shared pool totals 7, armor 0, and Brace's Resistance halves it to ceil(7/2) = 4.
    expect(d.incomingDamage).toMatchObject({ type: "explosive", rolled: 7, ifDeclined: 7, ifReacted: 4 });
  });

  test("(b) with the first mech's answer recorded, the re-run halts on the SECOND", () => {
    const d = halted(fireRaw({ "brace:B": "brace" }));
    expect(d.who).toBe("C");
    expect(d.promptId).toBe("brace:C");
    expect(d.incomingDamage).toMatchObject({ rolled: 7, ifDeclined: 7, ifReacted: 4 });
  });

  test("(c) with BOTH answers recorded the fan-out resolves — B halved, C full, one spend", () => {
    const r = fireRaw({ "brace:B": "brace", "brace:C": "decline" });
    const res = resolved(r);
    expect(bracedOn(res, "B")).toBe(true);
    expect(bracedOn(res, "C")).toBe(false);
    expect(dmgOn(res, "B").final).toBe(4);
    expect(dmgOn(res, "C").final).toBe(7);
    expect(res.reactionSpentBy).toEqual([{ combatantId: "B", name: "brace" }]);
  });

  test("(d) an NPC caught target raises NO prompt — 'NPCs can't Overcharge or Brace' (Core p.85)", () => {
    // Positive control for the storm bound (rot-check item 6): only caught PC mechs can prompt, so
    // a Blast that catches one mech and one NPC asks exactly once. B's answer is pre-recorded, so
    // if the NPC could prompt this would halt on C rather than resolving.
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    const cs = [
      placed(unit("A", { weapons: [BLAST] }), hexCell(6, -6, 0)),
      placed(unit("B"), hexCell(1, 0, -1)),
      placed(unit("C", { kind: "npc" }), hexCell(-1, 0, 1)),
    ];
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const res = resolved(fireRaw({ "brace:B": "decline" }, s));
    expect(res.steps.filter((x) => x.op === "to_hit")).toHaveLength(2); // the NPC really was caught
    expect(bracedOn(res, "C")).toBe(false);
    expect(dmgOn(res, "C").final).toBe(7);
  });

  // ── the re-entry pin (Phase 1.3) ──────────────────────────────────────────────

  /**
   * A fresh source that also reports what was actually drawn FROM IT. The chain below shares one
   * of these across all three round trips, so "the pool was never re-rolled" is an assertion about
   * this list rather than a claim about the implementation.
   */
  type CountingSource = DiceSource & { readonly drawn: () => number[] };
  function countingSource(values: readonly number[]): CountingSource {
    const inner = scriptedDiceSource(values);
    const out: number[] = [];
    return {
      roll(sides: number): number {
        const v = inner.roll(sides);
        out.push(v);
        return v;
      },
      drawn: () => [...out],
    };
  }

  /**
   * Drive the halt → answer → halt → answer → resolve chain exactly the way the room does
   * (`refereeIntent.ts`: `recordingDiceSource(intent.recordedDice ?? [], dice)` going in, the
   * echoed `{ ...intent, recordedDice: recordingDice.log() }` coming out of the `needs_decision`
   * arm). One `fresh` source is shared by every round, so a re-roll of an already-drawn position
   * shows up as an extra entry in `fresh.drawn()` — or, past position 6, as `scriptedDiceSource`
   * throwing "exhausted". `mangle` exists for the negative control below and is identity here.
   */
  function driveChain(fresh: CountingSource, mangle: (log: readonly number[]) => number[] = (l) => [...l]) {
    const go = (recorded: readonly number[], choices: Record<string, string>) => {
      const rec = recordingDiceSource(recorded, fresh);
      const result = resolve({ state: blastArena(), intent: blastAt(choices), input: diceInputSource(rec), effects: { interactive: true } });
      // Snapshot the fresh source PER ROUND — `fresh` is shared and keeps growing, so reading it
      // after the whole chain would say nothing about which round drew what.
      return { result, log: rec.log(), freshAfter: fresh.drawn() };
    };
    const one = go([], {});
    const two = go(mangle(one.log), { "brace:B": "brace" });
    const three = go(two.log, { "brace:B": "brace", "brace:C": "decline" });
    return { one, two, three };
  }

  const BOTH_ANSWERED = { "brace:B": "brace", "brace:C": "decline" };

  test("mid-fan-out re-entry replays byte-identically, and never re-rolls a drawn position", () => {
    const fresh = countingSource(FAN_DICE);
    const { one, two, three } = driveChain(fresh);

    // Round 1 draws the shared pool (base [3,4] + its crit extension [1,1]) and B's d20, then
    // halts in B's damage window — five positions, all fresh.
    expect(halted(one.result).promptId).toBe("brace:B");
    expect(one.log).toEqual([3, 4, 1, 1, 8]);
    expect(one.freshAfter).toEqual([3, 4, 1, 1, 8]);

    // Round 2 REPLAYS those five from `recordedDice` and draws exactly one new value — C's d20.
    // If the fan-out re-rolled the shared pool per re-entry, `fresh.drawn()` would have grown by
    // five here instead of one (and the six-value script would have exhausted).
    expect(halted(two.result).promptId).toBe("brace:C");
    expect(two.log).toEqual(FAN_DICE);
    expect(two.freshAfter).toEqual(FAN_DICE);

    // Round 3 replays all six and draws nothing new.
    const chain = resolved(three.result);
    expect(three.log).toEqual(FAN_DICE);
    expect(three.freshAfter).toEqual(FAN_DICE); // exactly once per position, across the whole chain
    expect(fresh.drawn()).toEqual(FAN_DICE);

    // And the steps the two-halt chain lands on are byte-identical to resolving ONCE with both
    // answers already recorded — the property `decisions/0094`'s whole-resolution re-run mode
    // rests on (rot-check item 5: `overshields` and the `ResolutionLedger` are rebuilt per call,
    // so the replay cannot carry stale fan-out state forward).
    const oneShot = resolved(
      resolve({ state: blastArena(), intent: blastAt(BOTH_ANSWERED), input: diceInputSource(scriptedDiceSource(FAN_DICE)), effects: { interactive: true } }),
    );
    expect(JSON.stringify(chain.steps)).toBe(JSON.stringify(oneShot.steps));
  });

  test("the re-entry pin is sensitive: a shuffled replay log diverges from the one-shot", () => {
    // The negative control for the byte-equality assertion above. Reordering the shared pool's
    // base and crit dice ([3,4,1,1] → [1,1,3,4]) leaves both d20s in place (so both targets still
    // hit and no throw path changes) but drops the pool total from 7 to 2 — so if the chain's
    // steps still matched the honest one-shot, the assertion above would be reading nothing.
    const shuffle = (log: readonly number[]) => [1, 1, 3, 4, ...log.slice(4)];
    const { three } = driveChain(countingSource(FAN_DICE), shuffle);
    const mangled = resolved(three.result);
    const oneShot = resolved(
      resolve({ state: blastArena(), intent: blastAt(BOTH_ANSWERED), input: diceInputSource(scriptedDiceSource(FAN_DICE)), effects: { interactive: true } }),
    );
    expect(JSON.stringify(mangled.steps)).not.toBe(JSON.stringify(oneShot.steps));
    expect(dmgOn(mangled, "C").final).toBe(2); // the shuffled pool really did change the outcome
  });
});

// ── the protector's once-per-resolution gate (Phase 2.3, D5) ──────────────────────

/**
 * **A protector bonded to TWO caught targets is offered ONCE, not twice**
 * (`area-attack-reaction-offers` Phase 2.3, D5; rot-check item 7).
 *
 * `compileProtectorOffers` gates on `reactionAvailable`, which reads `state.activation` — and the
 * fan-out's sub-resolutions are all handed the SAME pre-resolution state (nothing is committed
 * until the whole `resolve()` returns). So a carrier bonded to both caught targets cleared the
 * 1/round cap twice and, if it accepted twice, appeared twice in `reactionSpentBy` — one reaction
 * paying for two redirects. The fix is a `spentReactions` set the fan-out threads into both
 * interception windows' contexts, filled from each sub-resolution's own `reactionSpentBy`.
 *
 * The `Bondmate` overlay entry below is a hermetic byte-copy of `packs/core-rulebook`'s, the same
 * local-literal convention `resolve.p3.test.ts` uses and for the same reason: this exercises the
 * ENGINE's gate, not content faithfulness.
 */
describe("an area attack offers a protector ONCE across the whole fan-out (the spent-reaction set, Phase 2.3)", () => {
  const BLAST: WeaponProfile = weaponed({
    id: "mw_intercede_blast",
    name: "Test Intercede Mortar",
    damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
    range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
  });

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
  const OVERLAY_WITH_BONDMATE = { ...SEED_OVERLAY, [BONDMATE_ENTRY.id]: BONDMATE_ENTRY };

  function placed(c: Combatant, pos: Cell): Combatant {
    return { ...c, pos };
  }

  /**
   * B and C sit adjacent to each other at distance 2 from the aim point (both caught by Blast 2);
   * P sits at distance 3 — adjacent to BOTH of them, outside the template, with clear LoS back to
   * the attacker. That geometry is the whole fixture: P satisfies `compileProtectorOffers`'s
   * relationship + adjacency + LoS gates for each caught target in turn, and is never a caught
   * target itself (which would give it its own sub-resolution and confuse the spend count).
   */
  function scene(): EncounterState {
    let s = emptyEncounter("enc", "Arena", "2d-hex");
    const cs = [
      placed(unit("A", { weapons: [BLAST] }), hexCell(6, -6, 0)),
      placed(unit("B"), hexCell(2, 0, -2)),
      placed(unit("C"), hexCell(1, 1, -2)),
      placed(
        unit("P", {
          base: {},
        }),
        hexCell(2, 1, -3),
      ),
    ];
    // P is bonded to BOTH caught targets — two `Bondmate` instances, so `gatherStatusHandlers`
    // yields two handlers and the offer ids differ by handler index (`P#0` for B, `P#1` for C).
    cs[3] = {
      ...cs[3]!,
      statuses: [
        { name: "Bondmate", expiry: { kind: "until_removed" }, partner: "B" },
        { name: "Bondmate", expiry: { kind: "until_removed" }, partner: "C" },
      ],
    };
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  }

  const FAN_DICE = [3, 4, 1, 1, 8, 8]; // pool [3,4] + crit extension [1,1], then a d20 per caught target.
  const fire = (choices: Record<string, string>) =>
    resolve({
      state: scene(),
      intent: {
        type: "request_attack",
        attacker: "A",
        target: { kind: "cell", cell: hexCell(0, 0, 0) as never },
        weapon: BLAST.id,
        accuracy: 0,
        choices,
      },
      input: diceInputSource(scriptedDiceSource(FAN_DICE)),
      effects: { interactive: true, overlay: OVERLAY_WITH_BONDMATE },
    });

  const halted = (r: ReturnType<typeof resolve>): NeedsDecision => {
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    return r;
  };
  /** Total HP moved on `id` across the whole fan-out (a redirect leaves the target a 0-damage step). */
  const hpMoved = (r: Resolved, id: string): number =>
    r.steps.reduce((a, s) => (s.op === "hp_delta" && s.target === id ? a + Math.abs(s.delta) : a), 0);

  const DECLINE_BOTH_BRACES = { "brace:B": "decline", "brace:C": "decline" };

  test("positive control: the protector IS offered for the first caught target (who = P, the third routing case)", () => {
    const d = halted(fire({ ...DECLINE_BOTH_BRACES }));
    expect(d.who).toBe("P");
    expect(d.promptId).toBe("P#0:P"); // `<offerId>:<protectorId>`, offer id `<carrier>#<handlerIdx>`
  });

  test("with the protector's ONE Intercede spent on B, the second caught target's window offers it NOTHING", () => {
    const res = resolved(fire({ ...DECLINE_BOTH_BRACES, "P#0:P": "use" }));
    // B's damage redirected in full to P; C takes its own, because P has nothing left to spend.
    expect(hpMoved(res, "P")).toBe(7);
    expect(hpMoved(res, "B")).toBe(0);
    expect(hpMoved(res, "C")).toBe(7);
  });

  test("the reaction is spent exactly ONCE across the fan-out, even with BOTH offers answered 'use'", () => {
    // The second answer is recorded but can never be consulted: the offer is no longer compiled,
    // so the gate is at compile time, not at the answer fork. One reaction, one redirect.
    const res = resolved(fire({ ...DECLINE_BOTH_BRACES, "P#0:P": "use", "P#1:P": "use" }));
    expect(res.reactionSpentBy).toEqual([{ combatantId: "P", name: "intercede" }]);
    expect(hpMoved(res, "P")).toBe(7);
    expect(hpMoved(res, "C")).toBe(7);
  });
});

// ll1-readiness 1.13: RAW Brace resists "all damage, heat, and burn from the triggering attack".
// Heat an on-hit clause adds (Nuclear Cavalier 1's +2, Markerlight's 2) is heat from that attack, so
// the Brace halves it too, rounding up; a Shredded bracer gets no Resistance from any source.
describe("Brace halves heat the triggering attack's on-hit clauses add", () => {
  const HOT: OverlayEntry = { id: "t_test_hot_hit", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_heat", amount: 3, target: "target" }] }] };
  const overlay = { ...SEED_OVERLAY, [HOT.id]: HOT };
  const heatOn = (r: Resolved, id: string) => r.steps.filter((s) => s.op === "heat_delta" && s.target === id).reduce((a, s) => a + (s.op === "heat_delta" ? s.delta : 0), 0);
  const fire = (state: EncounterState, brace: "brace" | "decline") =>
    resolved(resolve({ state, intent: ATTACK({ choices: { "brace:B": brace } }), input: diceInputSource(scriptedDiceSource([8, 1, 1])), effects: { overlay } }));
  const attacker = unit("A", { base: { pilotEffectIds: [HOT.id] } });

  test("braced: the on-hit 3 heat lands as 2 (halved, rounded up)", () => {
    expect(heatOn(fire(combat(attacker, unit("B")), "brace"), "B")).toBe(2);
  });

  test("declined: the full 3 lands", () => {
    expect(heatOn(fire(combat(attacker, unit("B")), "decline"), "B")).toBe(3);
  });

  test("Shredded and braced: the full 3 lands (no Resistance from any source, RAW p.78)", () => {
    const shredded: Combatant = { ...unit("B"), statuses: [{ name: "Shredded", expiry: { kind: "until_removed" } }] };
    expect(heatOn(fire(combat(attacker, shredded), "brace"), "B")).toBe(3);
  });
});

// event-engine-baseline 1.3: the same RAW reaches damage an on-hit clause deals (`extra_damage`,
// Walking Armory's HELLFIRE, Cluster Munitions): it is damage from the triggering attack, so the
// Brace halves it too, rounding up, after the weapon's own instances are halved.
describe("Brace halves damage the triggering attack's on-hit clauses deal", () => {
  const RIDER: OverlayEntry = { id: "t_test_rider_hit", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }] }] };
  const overlay = { ...SEED_OVERLAY, [RIDER.id]: RIDER };
  const riderFinal = (r: Resolved) => r.steps.filter((s): s is DamageStep => s.op === "damage" && s.target === "B" && s.dtype === "explosive").map((s) => s.final);
  const fire = (state: EncounterState, brace: "brace" | "decline") =>
    resolved(resolve({ state, intent: ATTACK({ choices: { "brace:B": brace } }), input: diceInputSource(scriptedDiceSource([8, 1, 1])), effects: { overlay } }));
  const attacker = unit("A", { base: { pilotEffectIds: [RIDER.id] } });

  test("braced: the on-hit 5 explosive lands as 3 (halved, rounded up)", () => {
    expect(riderFinal(fire(combat(attacker, unit("B")), "brace"))).toEqual([3]);
  });

  test("declined: the full 5 lands", () => {
    expect(riderFinal(fire(combat(attacker, unit("B")), "decline"))).toEqual([5]);
  });

  test("Shredded and braced: the full 5 lands (no Resistance from any source, RAW p.78)", () => {
    const shredded: Combatant = { ...unit("B"), statuses: [{ name: "Shredded", expiry: { kind: "until_removed" } }] };
    expect(riderFinal(fire(combat(attacker, shredded), "brace"))).toEqual([5]);
  });

  // BC-016 with BC-014: the halved rider still lands on what the halved hit left, and cascades.
  test("braced at 3 HP: the hit's 2 lands as 1, the rider's 5 as 3, which crosses 0 HP into structure and undoes exactly", () => {
    const low: Combatant = { ...unit("B", { base: { maxStructure: 4, maxStress: 4 } }), current: { hp: 3, heat: 0, structure: 4, stress: 4 } };
    const s = combat(attacker, low);
    // d20 8, the 2d6 hit 1+1, then the structure check's d6 (6: Glancing Blow).
    const r = resolved(resolve({ state: s, intent: ATTACK({ choices: { "brace:B": "brace" } }), input: diceInputSource(scriptedDiceSource([8, 1, 1, 6])), effects: { overlay } }));
    expect(riderFinal(r)).toEqual([3]);
    const applied = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", steps: [...r.steps], kind: "attack" }));
    // 3 - 1 = 2; the rider's 3 takes 2 to 0 and carries 1 past the structure point: 20 - 1.
    expect(applied.state.combatants["B"]!.current).toMatchObject({ hp: 19, structure: 3 });
    expect(unwrap(applyEncounter(applied.state, applied.inverse)).state.combatants).toEqual(s.combatants);
  });
});

// ll1-readiness 1.13: "you cannot take reactions until the end of your next turn". A mech still
// Braced from an earlier Brace is offered no second Brace even with its reaction slot and the named
// 1/round cap both open (a new round, its own turn started). Overwatch's lockout is pinned in
// `overwatchCheckpoint.test.ts`.
describe("a still-Braced mech is offered no Brace, even with its slot and named cap open", () => {
  test("interactive hit on a Braced mech with a fresh slot: no prompt, the full hit lands", () => {
    const braced: Combatant = { ...unit("B"), statuses: [{ name: BRACED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 }] };
    const s = withReactionUses(withReactionSlot(combat(unit("A"), braced), {}), {});
    // d20 20, the +1 Difficulty d6, then the 2d6 damage.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([20, 1, 3, 4])), effects: { interactive: true } }));
    expect(dmgStep(r)).toMatchObject({ resisted: false, final: 7 });
  });
});
