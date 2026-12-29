/**
 * Entry test — `t_black_thumb:1` "Flesh to Metal" (Black Thumb rank 1, Long Rim) and its companion
 * status `Personal Shield`. RAW (`@massif/long-rim-data@1.2.2`, `lib/talents.json`,
 * `t_black_thumb.ranks[0]`): *"You treat DISMOUNT as a quick action instead of a full action.
 * When you DISMOUNT, your pilot gains a personal shield. The next time your pilot would take
 * damage, reduce that damage to 0, then the shield disperses. Otherwise, it disperses at the end
 * of the scene."*
 *
 * **Both halves.** The DISMOUNT cost half is a standing `actionCost` modifier: `intentCost` prices the
 * carrier's Dismount as Quick, and the referee's `spend_action` charges 1 point (2 without the
 * talent).
 *
 * **This entry test carries a reachability bar the house template does not.** `t_ace:1`'s entry test
 * hand-sets `pilotEffectIds: [ENTITY_ID]` on a hand-built combatant, which is adequate for a core
 * talent whose freeze path is already proven. It is **not** adequate here: `t_black_thumb:1` is the
 * first entry ever authored against the **second base pack**, so "does a *Long Rim* talent rank
 * survive `set_talent_rank` → `spawnMech` into `base.pilotEffectIds`?" is a genuinely open
 * question, and a fixture-injected id would pass with the shipped pack deleted. The first describe
 * below answers it with a REAL `spawnMech` over the real merged compendium (`loadCoreCompendium()`
 * = `loadBasePacks()` = core **+** Long Rim).
 *
 * **And it asserts the SPEND beside the NULLIFY.** "The hit dealt 0" is green against a bug that
 * makes the pilot permanently immune. The proof is *0 on the first hit **and** full damage on the
 * second, from one grant* — that pair is what the shield actually is.
 *
 * Every clause under test is read from the **shipped sidecar** (`loadEntry`) — the sidecar is
 * what a booted server serves.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyRoster, emptyEncounter, emptyRoster, hasStatus, squareCell, type Combatant, type EncounterCommand, type EncounterState, type PilotData, type ResolvedStep } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  diceInputSource,
  intentCost,
  refereeCommand,
  refereeGmDamage,
  refereeSharedGateAction,
  resolve,
  scriptedDiceSource,
  spawnMech,
  SEED_OVERLAY,
} from "@lancer-vtt/rules";
import type { RequestAttack, RequestDismount } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const TALENT_ID = "t_black_thumb:1";
const SHIELD = "Personal Shield";
const EVEREST = "mf_standard_pattern_i_everest";

const shippedTalent = loadEntry(TALENT_ID);
const shippedShield = loadEntry(SHIELD);
const OVERLAY = { ...SEED_OVERLAY, [TALENT_ID]: shippedTalent, [SHIELD]: shippedShield };

// ── the shipped clause shapes ────────────────────────────────────────────────────────

describe(`entry test: ${TALENT_ID} — the shipped clauses`, () => {
  test("the talent re-prices Dismount as Quick and plants the shield on `target` from an action-family clause matched to act_dismount", () => {
    expect(shippedTalent).toEqual({
      id: TALENT_ID,
      effects: [
        { kind: "modifier", mod: { actionCost: { action: "dismount", activation: "quick" } } },
        {
          kind: "triggered",
          on: "action",
          match: { family: "action", actionId: "act_dismount" },
          effect: [{ op: "add_status", status: SHIELD, until: { kind: "scene" }, target: "target" }],
        },
      ],
    });
  });

  test("the shield is the immunity modifier PLUS the automatic on-damage self-clear", () => {
    expect(shippedShield).toEqual({
      id: SHIELD,
      effects: [
        { kind: "modifier", mod: { immunity: [{ kind: "damage" }] } },
        { kind: "triggered", on: "damage", effect: [{ op: "remove_status", status: SHIELD, target: "self" }] },
      ],
    });
  });

  test("the shield's on-damage clause is NOT `optional` — RAW's dispersal is mandatory, and an optional clause would route to a PROMPT instead of the automatic gather", () => {
    const clause = shippedShield.effects.find((e) => e.kind === "triggered");
    expect(clause).toBeDefined();
    expect((clause as { optional?: boolean }).optional).toBeUndefined();
  });

  test("the shield's immunity is the NARROW `damage` arm — not `damage_and_effects`, not the `all` blanket (decisions/0126: a status whose RAW never states movement/targeting bans doesn't earn them)", () => {
    const mod = shippedShield.effects.find((e) => e.kind === "modifier") as { mod: { immunity: { kind: string }[] } };
    expect(mod.mod.immunity).toEqual([{ kind: "damage" }]);
  });
});

// ── reachability: the REAL roster→spawn path, over the REAL merged compendium ─────────

describe(`${TALENT_ID} — reachability through the real set_talent_rank → spawnMech path`, () => {
  const compendium = loadCoreCompendium(); // loadBasePacks() = core + Long Rim

  /** A real pilot, built through the real roster reducer — never a hand-written PilotData literal. */
  function blackThumbPilot(rank: number): PilotData {
    let r = emptyRoster();
    r = unwrap(applyRoster(r, { type: "create_pilot", actorId: "gm", pilotId: "p1", name: "Aleera Nydan", callsign: "Blue Fox", owner: null }, { compendium })).state;
    r = unwrap(applyRoster(r, { type: "set_talent_rank", actorId: "gm", pilotId: "p1", talentId: "t_black_thumb", rank }, { compendium })).state;
    r = unwrap(applyRoster(r, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, { compendium })).state;
    r = unwrap(applyRoster(r, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, { compendium })).state;
    return r.pilots["p1"]!;
  }

  test("the merged compendium actually carries t_black_thumb — the Long Rim pack is loaded, not merely declared", () => {
    expect(compendium.getById("talent", "t_black_thumb")).toBeDefined();
  });

  test("set_talent_rank ACCEPTS the Long Rim talent id through the real roster reducer", () => {
    expect(blackThumbPilot(1).talents["t_black_thumb"]).toBe(1);
  });

  test("spawnMech freezes t_black_thumb:1 into base.pilotEffectIds — the gather vector the clause is fired off", () => {
    const pilot = blackThumbPilot(1);
    const r = spawnMech({ combatantId: "atk", pilotData: pilot, mechIdx: 0, compendium });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.base.pilotEffectIds).toContain(TALENT_ID);
  });

  test("CONTROL: a pilot WITHOUT the talent freezes no such id — the assertion above is not vacuous", () => {
    let r = emptyRoster();
    r = unwrap(applyRoster(r, { type: "create_pilot", actorId: "gm", pilotId: "p2", name: "Nobody", callsign: "Control", owner: null }, { compendium })).state;
    r = unwrap(applyRoster(r, { type: "create_mech", actorId: "gm", pilotId: "p2", mechId: "m2", loadoutId: "l2", name: "Everest Two" }, { compendium })).state;
    r = unwrap(applyRoster(r, { type: "select_frame", actorId: "gm", pilotId: "p2", mechId: "m2", frameId: EVEREST }, { compendium })).state;
    const pilot = r.pilots["p2"]!;
    const spawned = spawnMech({ combatantId: "atk", pilotData: pilot, mechIdx: 0, compendium });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) return;
    expect(spawned.value.base.pilotEffectIds ?? []).not.toContain(TALENT_ID);
  });
});

// ── end to end: Dismount → shield → first hit 0 → second hit full ────────────────────

describe(`${TALENT_ID} — Dismount grants the shield; the next hit deals 0; the one after deals full`, () => {
  const compendium = loadCoreCompendium();

  /** The real spawnMech'd Black Thumb mech, placed, with a real attacker beside it. */
  function arena(withTalent: boolean): EncounterState {
    let roster = emptyRoster();
    roster = unwrap(applyRoster(roster, { type: "create_pilot", actorId: "gm", pilotId: "p1", name: "Aleera Nydan", callsign: "Blue Fox", owner: null }, { compendium })).state;
    if (withTalent) {
      roster = unwrap(applyRoster(roster, { type: "set_talent_rank", actorId: "gm", pilotId: "p1", talentId: "t_black_thumb", rank: 1 }, { compendium })).state;
    }
    roster = unwrap(applyRoster(roster, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, { compendium })).state;
    roster = unwrap(applyRoster(roster, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, { compendium })).state;
    const pilotData = roster.pilots["p1"]!;
    const spawned = spawnMech({ combatantId: "mech", pilotData, mechIdx: 0, compendium });
    if (!spawned.ok) throw new Error(`spawnMech failed: ${spawned.error}`);
    const mech: Combatant = { ...spawned.value, pos: squareCell(0, 0) };
    const attacker: Combatant = {
      id: "atk",
      kind: "mech",
      name: "Attacker",
      base: {
        allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
        weapons: [{ id: "w", name: "Rifle", damage: { count: 0, sides: 0, bonus: 5, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
      pos: squareCell(4, 0),
    };
    let s = emptyEncounter("enc", "Arena");
    for (const c of [mech, attacker]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    // The mech is mid-turn so its own Dismount is legal (Option A ends that turn as it resolves).
    return acting(s, "mech");
  }

  /**
   * Put `actor` mid-turn. Load-bearing twice over: Dismount's `end_turn` fold requires the
   * dismounting mech to BE the acting unit, and — separately — `gatherReaction` returns
   * `NO_REACTION` unless a turn is in progress, so the shield's dispersal clause is inert
   * outside sequenced combat (a disclosed approximation, see the module doc). Dismount ends
   * the mech's turn as it resolves, so the attacker's turn must be re-established before shooting.
   */
  function acting(s: EncounterState, actor: string): EncounterState {
    return { ...s, activation: { ...s.activation, turn: { phase: "acting", actor, budget: { actions: 2, move: 4 } } } } as EncounterState;
  }

  /** Dismount `mech` through the REAL referee — the production path, not a hand-built status_add. */
  function dismount(state: EncounterState): EncounterState {
    const plan = refereeSharedGateAction(
      state,
      { type: "request_dismount", actor: "mech", at: squareCell(1, 0) } as RequestDismount,
      { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY },
    );
    if (plan.rejection) throw new Error(`dismount rejected: ${plan.rejection.message}`);
    return plan.finalState;
  }

  /** One real attack on the on-foot pilot, applied. Returns the post-attack state + the HP delta. */
  function shootPilot(state: EncounterState): { state: EncounterState; hpDelta: number } {
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "mech:pilot" }, accuracy: 0 };
    const atkTurn = acting(state, "atk");
    const r = resolve({ state: atkTurn, intent, input: diceInputSource(scriptedDiceSource([18])), actorId: "gm", effects: { overlay: OVERLAY } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const steps = r.steps as ResolvedStep[];
    const applied = unwrap(applyEncounter(atkTurn, { type: "apply_resolved", actorId: "gm", steps, kind: "attack" })).state;
    const hpDelta = steps
      .filter((s): s is ResolvedStep & { op: "hp_delta"; target: string; delta: number } => s.op === "hp_delta" && (s as { target?: string }).target === "mech:pilot")
      .reduce((a, s) => a + s.delta, 0);
    return { state: applied, hpDelta };
  }

  const DISMOUNT: RequestDismount = { type: "request_dismount", actor: "mech", at: squareCell(1, 0) } as RequestDismount;
  const spentPoints = (state: EncounterState): number[] => {
    const plan = refereeSharedGateAction(state, DISMOUNT, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY });
    const flat = (c: EncounterCommand): EncounterCommand[] => (c.type === "batch" ? c.commands.flatMap(flat) : [c]);
    return plan.entries.flatMap((e) => flat(e.command)).flatMap((c) => (c.type === "spend_action" ? [c.points] : []));
  };

  test("Dismount is priced Quick for the carrier and Full without the talent", () => {
    expect(intentCost(DISMOUNT, OVERLAY, arena(true))).toMatchObject({ points: 1, reaction: false });
    expect(intentCost(DISMOUNT, OVERLAY, arena(true)).label).toContain(TALENT_ID);
    expect(intentCost(DISMOUNT, OVERLAY, arena(false))).toMatchObject({ points: 2 });
  });

  test("the referee's Dismount spends 1 action point for the carrier and 2 without the talent", () => {
    expect(spentPoints(arena(true))).toEqual([1]);
    expect(spentPoints(arena(false))).toEqual([2]);
  });

  test("Dismount plants Personal Shield on the SPAWNED PILOT (and not on the mech)", () => {
    const after = dismount(arena(true));
    expect(hasStatus(after.combatants["mech:pilot"]!.statuses, SHIELD)).toBe(true);
    expect(hasStatus(after.combatants["mech"]!.statuses, SHIELD)).toBe(false);
  });

  test("the shield's expiry is `scene` — RAW's 'otherwise, it disperses at the end of the scene'", () => {
    const after = dismount(arena(true));
    const inst = after.combatants["mech:pilot"]!.statuses.find((s) => s.name === SHIELD);
    expect(inst?.expiry).toEqual({ kind: "scene" });
  });

  test("THE PAIR: the first hit deals 0 AND consumes the shield; the second hit deals full damage", () => {
    const dismounted = dismount(arena(true));
    expect(hasStatus(dismounted.combatants["mech:pilot"]!.statuses, SHIELD)).toBe(true);

    const first = shootPilot(dismounted);
    expect(first.hpDelta).toBe(0); // nullified — no hp_delta step is emitted at all
    expect(hasStatus(first.state.combatants["mech:pilot"]!.statuses, SHIELD)).toBe(false); // dispersed

    const second = shootPilot(first.state);
    expect(second.hpDelta).toBe(-5); // the same weapon, now landing in full
  });

  test("CONTROL: the SAME pilot without the talent takes full damage on the FIRST hit — the nullify is the talent's, not the fixture's", () => {
    const dismounted = dismount(arena(false));
    expect(hasStatus(dismounted.combatants["mech:pilot"]!.statuses, SHIELD)).toBe(false);
    expect(shootPilot(dismounted).hpDelta).toBe(-5);
  });

  test("a MISS never disperses the shield — RAW gates on 'would take damage', and the reaction window only opens on a hit", () => {
    const dismounted = dismount(arena(true));
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "mech:pilot" }, accuracy: 0 };
    const atkTurn = acting(dismounted, "atk");
    const r = resolve({ state: atkTurn, intent, input: diceInputSource(scriptedDiceSource([1])), actorId: "gm", effects: { overlay: OVERLAY } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const applied = unwrap(applyEncounter(atkTurn, { type: "apply_resolved", actorId: "gm", steps: r.steps as ResolvedStep[], kind: "attack" })).state;
    expect(hasStatus(applied.combatants["mech:pilot"]!.statuses, SHIELD)).toBe(true);
  });

  // ── non-attack damage: the shield nullifies it too (RAW "the next time your pilot would take damage") ──

  const hpOf = (s: EncounterState) => s.combatants["mech:pilot"]!.current.hp;
  const shielded = (s: EncounterState) => hasStatus(s.combatants["mech:pilot"]!.statuses, SHIELD);

  /** One GM-adjudicated 3 kinetic on the pilot through the real referee. */
  function gmDamage(state: EncounterState): EncounterState {
    const plan = refereeGmDamage(state, { type: "request_gm_damage", target: "mech:pilot", amount: 3, damageType: "kinetic" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY });
    if (plan.rejection) throw new Error(`gm damage rejected: ${plan.rejection.message}`);
    return plan.finalState;
  }

  /** The pilot's real end-of-turn burn tick (`refereeCommand`'s `end_turn` chain) with a failed ENGINEERING check. */
  function burnTick(state: EncounterState): EncounterState {
    const burning = { ...state, combatants: { ...state.combatants, "mech:pilot": { ...state.combatants["mech:pilot"]!, current: { ...state.combatants["mech:pilot"]!.current, burn: 2 } } } };
    const plan = refereeCommand(acting(burning, "mech:pilot"), { type: "end_turn", actorId: "gm", combatantId: "mech:pilot" }, { actorId: "gm", dice: scriptedDiceSource([1, 1, 1, 1]), overlay: OVERLAY });
    if (plan.rejection) throw new Error(`end_turn rejected: ${plan.rejection.message}`);
    return plan.finalState;
  }

  test("GM damage: the first adjudication deals 0 AND disperses the shield; the second deals full", () => {
    const dismounted = dismount(arena(true));
    const hp = hpOf(dismounted);
    const first = gmDamage(dismounted);
    expect(hpOf(first)).toBe(hp);
    expect(shielded(first)).toBe(false);
    const second = gmDamage(first);
    expect(hpOf(second)).toBe(hp - 3);
  });

  test("burn tick: a failed tick deals 0 AND disperses the shield; the next failed tick deals full", () => {
    const dismounted = dismount(arena(true));
    const hp = hpOf(dismounted);
    const first = burnTick(dismounted);
    expect(hpOf(first)).toBe(hp);
    expect(shielded(first)).toBe(false);
    const second = burnTick(first);
    expect(hpOf(second)).toBe(hp - 2);
  });
});
