/**
 * Entry test — `t_gunslinger:2` (Gunslinger rank 2, "From the Hip", Core p.96).
 *
 * RAW: "[rules text omitted]
 * . [rules text omitted] ranged
 * weapon if they are within RANGE."
 *
 * Authored as an optional damage-window clause (`on: "damage"`, `match: { ranged, hit }`) whose
 * effect is a weapon-picked `forced_attack` against the attacker (`ll1-granted-reactions` 2.2, seam
 * S3). The offer's options are the Gunslinger's Auxiliary ranged weapons that reach the attacker
 * with line of sight, plus Decline; with none there is no offer. The picked weapon's attack is
 * resolved by the referee in the same resolution, so the counter-attack's hit is observed through
 * `refereeIntent`.
 *
 * Reachability: a talent rides `base.pilotEffectIds` (the pilot vector `compileAuthoredOffers`
 * walks), so the fixture carries the entry there and `verifyEntryCarrier` pins it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type DamageStep, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, Resolved } from "@lancer-vtt/rules";
import { diceInputSource, refereeIntent, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_gunslinger:2";

/**
 * `Resolved.reactionSpentBy` is deliberately NOT folded into `r.command` — the room applies it as a
 * sibling `spend_reaction` command per entry (`refereeIntent.ts`). A test driving `resolve()`
 * directly does the same fold by hand or `activation.reactionSlot`/`reactionUses` never move.
 */
function applyResolved(state: EncounterState, r: Resolved): EncounterState {
  let s = unwrap(applyEncounter(state, r.command)).state;
  for (const spent of r.reactionSpentBy ?? []) {
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: "authority", combatantId: spent.combatantId, name: spent.name })).state;
  }
  return s;
}

/** A ranged weapon (range 10) — the attacker's, so the hit is "a ranged attack." */
const RIFLE: WeaponProfile = {
  id: "mw_test_rifle", name: "Rifle", mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0,
};

/** A MELEE weapon (no `range` — `isRangedAttack` reads that absence as melee, the corpus convention). */
const BLADE: WeaponProfile = {
  id: "mw_test_blade", name: "Blade", mount: "Main", type: "Melee",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false, overkill: false, reliable: 0,
};

/** The Gunslinger's Auxiliary ranged weapon (Range 5), what Return Fire fires. */
const AUX_PISTOL: WeaponProfile = {
  id: "mw_test_aux_pistol", name: "Aux Pistol", mount: "Auxiliary",
  damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 5 }], ap: false, overkill: false, reliable: 0,
};

/** A Main ranged weapon in range of the attacker: never a Return Fire option (RAW "AUXILIARY"). */
const MAIN_RIFLE: WeaponProfile = { ...RIFLE, id: "mw_test_main_rifle", name: "Main Rifle" };

/** An Auxiliary MELEE weapon whose Threat reaches the attacker: never an option (RAW "ranged"). */
const AUX_SPEAR: WeaponProfile = { ...AUX_PISTOL, id: "mw_test_aux_spear", name: "Aux Spear", type: "Melee", range: [{ kind: "threat", val: 3 }] };

/** The defender: a mech carrying the talent in `pilotEffectIds` — the REAL talent carrier. */
function gunslinger(id: string, opts: { withTalent?: boolean; weapons?: WeaponProfile[] } = {}): Combatant {
  return combatant(id, {
    weapons: opts.weapons ?? [AUX_PISTOL],
    ...(opts.withTalent === false ? {} : { pilotEffectIds: [ENTITY_ID] }),
    pos: squareCell(0, 0),
  });
}

/**
 * The attacker, `x` cells away (1 by default: adjacent, legal for both the ranged and the melee weapon). Spawned on
 * the `pc` side, exactly as `npcf_rebound_ronin`'s entry test does: `activate_unit` enforces strict
 * side alternation starting with `pc`, and `request_attack` never gates on allegiance, so this is
 * the cheapest way to get the attacker's turn `acting` (the reaction window's own precondition).
 */
function hostile(id: string, weapon: WeaponProfile, x = 1): Combatant {
  return combatant(id, { weapons: [weapon], pos: squareCell(x, 0) });
}

/** Arena + activate the ATTACKER's turn — reactions gate on `activation.turn.phase === "acting"`. */
function fightArena(attackerId: string, ...cs: Combatant[]): EncounterState {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
}

/** The hostile H attacks the gunslinger G with `weapon`; `choices` carries the recorded prompt answers, if any. */
function attackIntent(weapon: WeaponProfile, choices?: Record<string, string>): RequestAttack {
  return { type: "request_attack", attacker: H, target: { kind: "unit", id: G }, weapon: weapon.id, accuracy: 0, ...(choices ? { choices } : {}) };
}

const G = "gunslinger";
const H = "hostile";
const RETURN_FIRE_PROMPT = `${G}#0:${G}`; // `<carrier>#<handlerIdx>:<target>` — the sole damage-family handler on a status-less carrier is idx 0.
const BRACE_PROMPT = `brace:${G}`;
const PISTOL = AUX_PISTOL.id; // the option id: the weapon's instance key (no `instanceId` on this fixture).

describe("t_gunslinger:2 — Return Fire, a 1/round damage-window offer that fires a picked Auxiliary ranged weapon back", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
  // d20 = 10 (+2 attack bonus vs EVA 8 → hit), damage d6 = 5. `resolve()` only queues the counter-attack, so it draws nothing more.
  const HIT_DICE = [10, 5];

  /** Interactive, Brace declined: the next halt (if any) is Return Fire's. */
  const offerFor = (state: EncounterState, weapon: WeaponProfile) =>
    resolve({ state, intent: attackIntent(weapon, { [BRACE_PROMPT]: "decline" }), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: true, overlay } });

  test("the entry is an optional, ranged-hit damage-window offer whose body is a picked Auxiliary ranged forced attack on the attacker", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "damage",
          name: "Return Fire",
          optional: true,
          match: { family: "damage", ranged: true, hit: true },
          effect: [{ op: "forced_attack", weapon: { pick: { mount: "Auxiliary", ranged: true, reach: "range" } }, target: "attacker" }],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it", () => {
    const state = bareArena(gunslinger(G), hostile(H, RIFLE));
    expect(verifyEntryCarrier({ state, combatantId: G, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("a RANGED hit offers the DEFENDER its Auxiliary ranged weapon by name, plus Decline", () => {
    const r = offerFor(fightArena(H, gunslinger(G), hostile(H, RIFLE)), RIFLE);
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("unreachable");
    expect(r.promptId).toBe(RETURN_FIRE_PROMPT);
    expect(r.who).toBe(G);
    expect(r.prompt).toContain("Return Fire");
    expect(r.options).toEqual([
      { id: PISTOL, label: "Aux Pistol" },
      { id: "decline", label: "Decline" },
    ]);
  });

  test("ACCEPT: the picked Aux Pistol attacks the attacker in the same resolution, and the reaction is spent under the talent id", () => {
    const state = fightArena(H, gunslinger(G), hostile(H, RIFLE));
    const choices = { [BRACE_PROMPT]: "decline", [RETURN_FIRE_PROMPT]: PISTOL, [`brace:${H}`]: "decline" };
    // The hostile's hit (d20 10, d6 5), then the counter-attack (d20 10 + 2 vs EVA 8 → hit, Aux Pistol d3 = 2).
    const plan = refereeIntent(state, attackIntent(RIFLE, choices) as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([10, 5, 10, 2]), overlay, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const after = plan.finalState;
    expect(after.combatants[G]!.current.hp).toBe(20 - 5);
    expect(after.combatants[H]!.current.hp).toBe(20 - 2);
    expect(after.activation.reactionSlot[G]).toBe(0);
    expect(after.activation.reactionUses[G]?.[ENTITY_ID]).toBe(1);
    // The counter-attack is G's own to_hit, after H's.
    const steps = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(steps) : []);
    const toHits = plan.entries.flatMap((e) => steps(e.command)).filter((st): st is ToHitStep => st.op === "to_hit");
    expect(toHits.map((t) => [t.attacker, t.target])).toEqual([[H, G], [G, H]]);
  });

  test("ACCEPT queues exactly one forced attack with the picked weapon; Return Fire grants no mitigation", () => {
    const state = fightArena(H, gunslinger(G), hostile(H, RIFLE));
    const r = resolvedOrThrow(resolve({ state, intent: attackIntent(RIFLE, { [RETURN_FIRE_PROMPT]: PISTOL }), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(r.forcedAttacks).toEqual([{ attacker: G, target: H, weapon: PISTOL }]);
    expect(r.reactionSpentBy).toEqual([{ combatantId: G, name: ENTITY_ID }]);
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(5);
    expect(r.warnings.some((w) => w.includes("RETURN FIRE"))).toBe(false); // the old advisory is gone.
  });

  test("DECLINE: no forced attack, no reaction spent, the hit resolves exactly as it would without the talent", () => {
    const state = fightArena(H, gunslinger(G), hostile(H, RIFLE));
    const r = resolvedOrThrow(resolve({ state, intent: attackIntent(RIFLE, { [RETURN_FIRE_PROMPT]: "decline" }), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(r.forcedAttacks).toBeUndefined();
    expect(r.reactionSpentBy ?? []).toEqual([]);
    const applied = applyResolved(state, r);
    expect(applied.activation.reactionSlot[G] ?? 1).toBe(1);
    expect(applied.activation.reactionUses[G]?.[ENTITY_ID]).toBeUndefined();
    expect(applied.combatants[G]!.current.hp).toBe(20 - 5);
  });

  test("non-interactive with no recorded answer (CLI replay) defaults to DECLINE — nothing fires, nothing is spent", () => {
    const state = fightArena(H, gunslinger(G), hostile(H, RIFLE));
    const r = resolvedOrThrow(resolve({ state, intent: attackIntent(RIFLE), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(r.forcedAttacks).toBeUndefined();
    expect(r.reactionSpentBy ?? []).toEqual([]);
  });

  test("wrong trigger: a MELEE hit never offers Return Fire (interactive, Brace answered, still resolves)", () => {
    const r = offerFor(fightArena(H, gunslinger(G), hostile(H, BLADE)), BLADE);
    expect(r.kind).toBe("resolved");
    expect(resolvedOrThrow(r).forcedAttacks).toBeUndefined();
  });

  test("wrong trigger: a ranged MISS whose Reliable floor lands never offers Return Fire — RAW 'hits you'", () => {
    const reliableRifle: WeaponProfile = { ...RIFLE, reliable: 2 };
    const state = fightArena(H, gunslinger(G), hostile(H, reliableRifle));
    // d20 = 1 misses EVA 8; the Reliable floor draws no die. Interactive with no answers: any offer would halt.
    const r = resolve({ state, intent: attackIntent(reliableRifle), input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: { interactive: true, overlay } });
    expect(r.kind).toBe("resolved");
    const rr = resolvedOrThrow(r);
    expect(rr.steps.find((st) => st.op === "damage")).toMatchObject({ target: G, final: 2 }); // the floor really landed.
    expect(rr.forcedAttacks).toBeUndefined();
  });

  test("wrong carrier: a carrier with only a Main ranged weapon (and an Auxiliary MELEE one) in reach gets no offer", () => {
    const r = offerFor(fightArena(H, gunslinger(G, { weapons: [MAIN_RIFLE, AUX_SPEAR] }), hostile(H, RIFLE)), RIFLE);
    expect(r.kind).toBe("resolved");
    expect(resolvedOrThrow(r).forcedAttacks).toBeUndefined();
  });

  test("wrong range: the attacker beyond the Aux Pistol's Range 5 gets no offer, while at 5 it does", () => {
    const at = (x: number) => offerFor(fightArena(H, gunslinger(G), hostile(H, RIFLE, x)), RIFLE).kind;
    expect(at(5)).toBe("needs_decision");
    expect(at(6)).toBe("resolved");
  });

  test("wrong carrier: without the talent, a ranged hit raises no Return Fire offer", () => {
    const r = offerFor(fightArena(H, gunslinger(G, { withTalent: false }), hostile(H, RIFLE)), RIFLE);
    expect(r.kind).toBe("resolved");
    expect(resolvedOrThrow(r).forcedAttacks).toBeUndefined();
  });

  test("1/round: after Return Fire is used, a SECOND ranged hit in the same round raises no offer", () => {
    const state = fightArena(H, gunslinger(G), hostile(H, RIFLE));
    const first = resolvedOrThrow(resolve({ state, intent: attackIntent(RIFLE, { [RETURN_FIRE_PROMPT]: PISTOL }), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: false, overlay } }));
    const after = applyResolved(state, first);
    expect(after.activation.reactionUses[G]?.[ENTITY_ID]).toBe(1);
    // Interactive, no choices at all: an eligible offer of ANY kind would halt. Brace is also
    // gone (the slot is spent — RAW's one-reaction rule), so this resolves outright.
    const second = resolve({ state: after, intent: attackIntent(RIFLE), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: true, overlay } });
    expect(second.kind).toBe("resolved");
    expect(resolvedOrThrow(second).forcedAttacks).toBeUndefined();
  });

  test("envelope pin: outside sequenced combat (no turn in progress) the window never opens", () => {
    const state = bareArena(gunslinger(G), hostile(H, RIFLE)); // no activate_unit
    const r = resolve({ state, intent: attackIntent(RIFLE), input: diceInputSource(scriptedDiceSource(HIT_DICE)), actorId: "authority", effects: { interactive: true, overlay } });
    expect(r.kind).toBe("resolved");
    expect(resolvedOrThrow(r).forcedAttacks).toBeUndefined();
  });
});
