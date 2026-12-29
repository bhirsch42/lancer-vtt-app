/**
 * The attack-outcome reactions' **bystander compiler** (`compileBystanderOffers`, `ll1-granted-reactions` S1),
 * driven through its entry point `gatherBystanderReaction` against hand-built contexts and a
 * fixture overlay. Exemplar rank 2's golden (`packs/core-rulebook/entries/talents/exemplar.2.test.ts`)
 * proves the real carrier reaches it through a real attack.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type StatusInstance, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { TO_HIT_ACCEPT_OPTION, TO_HIT_DECLINE_OPTION, type ToHitReactionContext } from "./toHitReactionRegistry";
import { consultOutcome, consultReactions } from "./outcomeListeners.testing";
import { NeedsDecisionSignal } from "./effects/interpret";
import { diceInputSource, resolve } from "./resolve";
import type { LoadedOverlay, TriggeredEffect } from "./effects";

const CLAUSE: TriggeredEffect = { kind: "triggered", on: "attack", optional: true, bystander: true, effect: [{ op: "extra_damage", amount: 2, dtype: "kinetic", target: "target" }] };
const PICK: TriggeredEffect = { ...CLAUSE, name: "Pick", alsoSpends: ["overwatch"], effect: [{ op: "forced_attack", weapon: { pick: { reach: "range" } }, target: "attacker" }] };

/** One fixture entry per carrier vector, each carrying `clause`. */
function overlayOf(clause: TriggeredEffect): LoadedOverlay {
  const entry = (id: string) => ({ id, effects: [clause] });
  return { fx_talent: entry("fx_talent"), fx_system: entry("fx_system"), "Fx Status": entry("Fx Status"), mw_fx_gun: entry("mw_fx_gun") };
}

/** PICK on the talent alone, so the bystander's weapons are only what it fires. */
const PICK_OVERLAY: LoadedOverlay = { fx_talent: { id: "fx_talent", effects: [PICK] } };

const GUN: WeaponProfile = { id: "mw_fx_gun", name: "Fx Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
const SHORT_GUN: WeaponProfile = { ...GUN, id: "mw_fx_short", name: "Short Gun", range: [{ kind: "range", val: 2 }] };

type UnitArgs = { id: string; x?: number; pilotEffectIds?: string[]; systems?: string[]; statuses?: StatusInstance[]; weapons?: WeaponProfile[]; allegiance?: "pc" | "npc"; unplaced?: boolean };

function unit(a: UnitArgs): Combatant {
  return {
    id: a.id,
    kind: "mech",
    name: a.id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      allegiance: a.allegiance ?? "pc",
      ...(a.pilotEffectIds ? { pilotEffectIds: a.pilotEffectIds } : {}),
      ...(a.systems ? { equippedSystems: a.systems.map((id, i) => ({ id, instanceId: `system:${i}`, name: id })) } : {}),
      ...(a.weapons ? { weapons: a.weapons } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: a.statuses ?? [],
    ...(a.unplaced ? {} : { pos: squareCell(a.x ?? 0, 0) }),
  };
}

/** A (attacker, 0) attacks E (enemy, 6) and F (enemy, 8); B, the bystander, stands at 3. A is mid-turn. */
function scene(bystander: Omit<UnitArgs, "id"> = { pilotEffectIds: ["fx_talent"] }, extra: Combatant[] = []): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [unit({ id: "A" }), unit({ id: "E", x: 6, allegiance: "npc" }), unit({ id: "F", x: 8, allegiance: "npc" }), unit({ id: "B", x: 3, ...bystander }), ...extra]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

function ctx(state: EncounterState, over: Partial<ToHitReactionContext> = {}): ToHitReactionContext {
  return { state, attacker: state.combatants["A"]!, target: state.combatants["E"]!, isHit: true, isCrit: false, choices: undefined, interactive: true, dice: scriptedDiceSource([]), overlay: overlayOf(CLAUSE), ...over };
}

/** The halt the context raises, or `undefined` when it compiles no offer. */
function offerOf(c: ToHitReactionContext): NeedsDecisionSignal | undefined {
  try {
    consultReactions(c);
    return undefined;
  } catch (sig) {
    if (sig instanceof NeedsDecisionSignal) return sig;
    throw sig;
  }
}

describe("compileBystanderOffers — the gather", () => {
  test("each carrier vector is gathered: status, pilot effect, system and weapon, each routed to the bystander", () => {
    const vectors: [Omit<UnitArgs, "id">, string][] = [
      [{ statuses: [{ name: "Fx Status", expiry: { kind: "until_removed" } }] }, "Fx Status"],
      [{ pilotEffectIds: ["fx_talent"] }, "fx_talent"],
      [{ systems: ["fx_system"] }, "fx_system"],
      [{ weapons: [GUN] }, "mw_fx_gun"],
    ];
    for (const [carrier, key] of vectors) {
      const sig = offerOf(ctx(scene(carrier)));
      expect(sig?.who).toBe("B");
      expect(sig?.promptId).toMatch(/^B#E#\d+:B$/);
      expect(sig?.title).toBe(key); // an unnamed clause is titled by its budget key, the entity id
    }
  });

  test("a clause without `bystander` is never gathered, though everything else matches", () => {
    const { bystander: _drop, ...plain } = CLAUSE;
    void _drop;
    expect(offerOf(ctx(scene(), { overlay: overlayOf(plain) }))).toBeUndefined();
    expect(offerOf(ctx(scene()))).toBeDefined();
  });

  test("the attacker and the target are not scanned as bystanders, and no other compiler offers their bystander clause", () => {
    const attackerCarries = scene({}, []);
    const withCarrier = (id: "A" | "E") => {
      const s = attackerCarries;
      const c = s.combatants[id]!;
      return { ...s, combatants: { ...s.combatants, [id]: { ...c, base: { ...c.base, pilotEffectIds: ["fx_talent"] } } } };
    };
    for (const id of ["A", "E"] as const) {
      const state = withCarrier(id);
      expect(offerOf(ctx(state, { attacker: state.combatants["A"]!, target: state.combatants["E"]! }))).toBeUndefined();
      // The target-side hit compiler skips a bystander clause too (it would otherwise read it as Hunker Down).
      expect(consultOutcome(ctx(state, { attacker: state.combatants["A"]!, target: state.combatants["E"]! }))).toEqual({ steps: [] });
    }
  });

  test("the target-side and turret compilers skip a bystander clause on each of their vectors", () => {
    const miss = { ...CLAUSE, match: { family: "attack" as const, hit: false } };
    const run = (s: EncounterState, clause: TriggeredEffect, isHit: boolean) =>
      (["replacements", "reactions"] as const).map((scope) => consultOutcome(ctx(s, { overlay: overlayOf(clause), isHit }), scope)); // interactive: an offer would throw
    // The missed target's own pilot effect (the self-routed miss compiler's vector).
    const targetTalent = scene({}, []);
    const e = targetTalent.combatants["E"]!;
    const withTalent = { ...targetTalent, combatants: { ...targetTalent.combatants, E: { ...e, base: { ...e.base, pilotEffectIds: ["fx_talent"] } } } };
    expect(run(withTalent, miss, false)).toEqual([{ steps: [] }, { steps: [] }]);
    // A sourced status on the missed target (Valiant Aid's vector), sourced by B.
    const withStatus = { ...targetTalent, combatants: { ...targetTalent.combatants, E: { ...e, statuses: [{ name: "Fx Status", expiry: { kind: "until_removed" as const }, source: "B" }] } } };
    expect(run(withStatus, miss, false)).toEqual([{ steps: [] }, { steps: [] }]);
    // A turret deployer's own system (the turret compiler's vector), D's drone 2 from A.
    const turret = scene({}, [unit({ id: "D", x: 1, systems: ["fx_system"] }), { ...unit({ id: "T", x: 2 }), kind: "object", objectGroupId: "D:turret_drones" }]);
    // The turret compiler skips it, so the only offer is D's own bystander clause, not a Turret Attack.
    expect(offerOf(ctx(turret, { overlay: overlayOf(CLAUSE) }))?.title).not.toBe("Turret Attack");
  });

  test("an unplaced or Destroyed bystander, or a destroyed weapon, offers nothing", () => {
    expect(offerOf(ctx(scene({ pilotEffectIds: ["fx_talent"], unplaced: true })))).toBeUndefined();
    expect(offerOf(ctx(scene({ pilotEffectIds: ["fx_talent"], statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] })))).toBeUndefined();
    const s = scene({ weapons: [GUN] });
    const b = s.combatants["B"]!;
    const wrecked = { ...s, combatants: { ...s.combatants, B: { ...b, current: { ...b.current, resources: { "destroyed:mw_fx_gun": 1 } } } } };
    expect(offerOf(ctx(wrecked))).toBeUndefined();
  });

  test("`match` and `condition` read the bystander as self and the attack's facts", () => {
    const missOnly: TriggeredEffect = { ...CLAUSE, match: { family: "attack", hit: false } };
    expect(offerOf(ctx(scene(), { overlay: overlayOf(missOnly) }))).toBeUndefined();
    expect(offerOf(ctx(scene(), { overlay: overlayOf(missOnly), isHit: false }))).toBeDefined();
    const near: TriggeredEffect = { ...CLAUSE, condition: { op: "range_to", who: "target", relativeTo: "self", max: 3 } };
    expect(offerOf(ctx(scene(), { overlay: overlayOf(near) }))).toBeDefined(); // E at 6, B at 3
    expect(offerOf(ctx(scene(), { overlay: overlayOf(near), target: scene().combatants["F"]! }))).toBeUndefined(); // F at 8
    const lockOn: TriggeredEffect = { ...CLAUSE, match: { family: "attack", consumes: "Lock On" } };
    expect(offerOf(ctx(scene(), { overlay: overlayOf(lockOn) }))).toBeUndefined();
    expect(offerOf(ctx(scene(), { overlay: overlayOf(lockOn), consumes: ["Lock On"] }))).toBeDefined();
  });
});

describe("compileBystanderOffers — the budget", () => {
  const spent = (s: EncounterState, uses: Record<string, number>, slot?: number): EncounterState => ({
    ...s,
    activation: { ...s.activation, reactionUses: { B: uses }, ...(slot !== undefined ? { reactionSlot: { ...s.activation.reactionSlot, B: slot } } : {}) },
  });

  test("a spent global slot, a spent own key, or a spent `alsoSpends` key gives no offer", () => {
    const pick = (s: EncounterState) => offerOf(ctx(s, { overlay: PICK_OVERLAY }));
    const s = scene({ pilotEffectIds: ["fx_talent"], weapons: [GUN] });
    expect(pick(s)).toBeDefined();
    expect(pick(spent(s, {}, 0))).toBeUndefined();
    expect(pick(spent(s, { fx_talent: 1 }))).toBeUndefined();
    expect(pick(spent(s, { overwatch: 1 }))).toBeUndefined();
  });

  test("`frequency: unlimited` skips the own key, not the slot", () => {
    const free = overlayOf({ ...CLAUSE, frequency: "unlimited" });
    expect(offerOf(ctx(spent(scene(), { fx_talent: 1 }), { overlay: free }))).toBeDefined();
    expect(offerOf(ctx(spent(scene(), {}, 0), { overlay: free }))).toBeUndefined();
  });

  test("accepting spends the own key and every `alsoSpends` key; applied, the slot lands at 0 and each key at 1", () => {
    const s = scene({ pilotEffectIds: ["fx_talent"], weapons: [GUN] });
    const sig = offerOf(ctx(s, { overlay: PICK_OVERLAY }))!;
    const out = consultReactions(ctx(s, { overlay: PICK_OVERLAY, choices: { [sig.promptId]: GUN.id } }));
    expect(out.spendReactionBy).toEqual([
      { combatantId: "B", name: "fx_talent" },
      { combatantId: "B", name: "overwatch" },
    ]);
    let after = s;
    for (const sp of out.spendReactionBy ?? []) after = unwrap(applyEncounter(after, { type: "spend_reaction", actorId: "authority", combatantId: sp.combatantId, name: sp.name })).state;
    expect(after.activation.reactionSlot["B"]).toBe(0);
    expect(after.activation.reactionUses["B"]).toEqual({ fx_talent: 1, overwatch: 1 });
  });

  test("an area attack namespaces the offer per target, and the in-flight ledger closes the second once the first is spent", () => {
    const s = scene();
    const onE = offerOf(ctx(s))!;
    const onF = offerOf(ctx(s, { target: s.combatants["F"]! }))!;
    expect(onE.promptId).not.toBe(onF.promptId);
    expect(onF.promptId).toMatch(/^B#F#\d+:B$/);
    expect(offerOf(ctx(s, { target: s.combatants["F"]!, spentReactions: new Set(["B"]) }))).toBeUndefined();
  });
});

describe("compileBystanderOffers — the outcome", () => {
  test("a plain clause offers Use/Decline and its effect's steps splice in on Use", () => {
    const sig = offerOf(ctx(scene()))!;
    expect(sig.options).toEqual([
      { id: TO_HIT_ACCEPT_OPTION, label: "Use" },
      { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
    ]);
    const used = consultReactions(ctx(scene(), { choices: { [sig.promptId]: TO_HIT_ACCEPT_OPTION } }));
    expect(used.steps.length).toBeGreaterThan(0);
    expect(consultReactions(ctx(scene(), { choices: { [sig.promptId]: TO_HIT_DECLINE_OPTION } }))).toEqual({ steps: [] });
  });

  test("a weapon-picked forced attack offers each eligible weapon plus Decline, and the answer binds the queued attack", () => {
    const s = scene({ pilotEffectIds: ["fx_talent"], weapons: [GUN, SHORT_GUN] }); // B at 3 → A at 0: only GUN reaches
    const sig = offerOf(ctx(s, { overlay: PICK_OVERLAY }))!;
    expect(sig.title).toBe("Pick");
    expect(sig.options).toEqual([
      { id: GUN.id, label: GUN.name },
      { id: TO_HIT_DECLINE_OPTION, label: "Decline" },
    ]);
    const out = consultReactions(ctx(s, { overlay: PICK_OVERLAY, choices: { [sig.promptId]: GUN.id } }));
    expect(out.forcedAttacks).toEqual([{ attacker: "B", target: "A", weapon: GUN.id }]);
    expect(offerOf(ctx(scene({ pilotEffectIds: ["fx_talent"], weapons: [SHORT_GUN] }), { overlay: PICK_OVERLAY }))).toBeUndefined();
  });

  test("non-interactive with no answer declines, and nothing opens outside a turn or on a closed window", () => {
    expect(consultReactions(ctx(scene(), { interactive: false }))).toEqual({ steps: [] });
    expect(offerOf(ctx(scene(), { offersClosed: true }))).toBeUndefined();
    const s = scene();
    expect(offerOf(ctx({ ...s, activation: { ...s.activation, turn: { phase: "idle" } } }))).toBeUndefined();
  });
});

describe("the bystander pass reads the settled verdict", () => {
  const ROLL: TriggeredEffect = { kind: "triggered", on: "attack", optional: true, causesMiss: true, name: "Roll", match: { family: "attack", hit: true }, effect: [] };
  const overlay: LoadedOverlay = { fx_roll: { id: "fx_roll", effects: [ROLL] }, fx_talent: { id: "fx_talent", effects: [{ ...CLAUSE, match: { family: "attack", hit: true } }] } };

  test("a hit the target's reaction turns into a miss offers no hit-only bystander clause; declined, it does", () => {
    const s0 = scene();
    const e = s0.combatants["E"]!;
    const a = s0.combatants["A"]!;
    const state = { ...s0, combatants: { ...s0.combatants, A: { ...a, base: { ...a.base, weapons: [GUN] } }, E: { ...e, base: { ...e.base, pilotEffectIds: ["fx_roll"] } } } };
    const attack = (answer: string) =>
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "E" }, weapon: GUN.id, accuracy: 0, choices: { "E#0:E": answer, "brace:E": "decline" } },
        input: diceInputSource(scriptedDiceSource([15, 3])), // 15 vs Evasion 8 hits; the hit's damage 3 lands before the bystander is asked (R4)
        actorId: "authority",
        effects: { overlay, interactive: true },
      });
    const rolled = attack(TO_HIT_ACCEPT_OPTION);
    expect(rolled.kind).toBe("resolved");
    const declined = attack(TO_HIT_DECLINE_OPTION);
    expect(declined.kind === "needs_decision" ? declined.who : declined.kind).toBe("B");
  });
});
