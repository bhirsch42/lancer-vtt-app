/**
 * The attack-outcome reactions driven end-to-end through `resolve()`, mirroring
 * `resolve.p3.test.ts`'s shape (the precedent for pinning a cross-actor `who` — a CLI proof
 * can't observe it, only a resolver-tier test can). Proves:
 *   - the halt shape: `needs_decision`, `who` = the turret's DEPLOYER (neither attacker nor
 *     target — the third routing case, same as Intercede's protector);
 *   - the answered re-submit re-runs the WHOLE resolution `recordedDice`-pure (iterate-pure,
 *     identical scripted dice replayed from the top reproduce the
 *     identical result);
 *   - accept splices the turret's damage in (composed alongside the attacker's own weapon
 *     damage) and spends the deployer's reaction as a batch sibling (undo reverses both in
 *     one step);
 *   - decline / the non-interactive default leave the deployer and drone untouched.
 *
 * Fixture overlay (see `toHitReactionRegistry.test.ts`'s header note): this is NOT the real
 * `ms_turret_drones` entry — authoring that, plus its entry test and the
 * `carrierVectorReach.pin.test.ts` fire-site entry that actually proves the real content reaches
 * this window, is a separate pack-half slice.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const TURRET_SYSTEM_ID = "ms_turret_drones";

/** The synthetic stand-in for the not-yet-authored Turret Attack clause. */
const TURRET_ENTRY: OverlayEntry = {
  id: TURRET_SYSTEM_ID,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      optional: true,
      name: "turret_attack",
      match: { family: "attack", hit: true },
      effect: [{ op: "extra_damage", amount: 3, dtype: "kinetic" }],
    },
  ],
};
const OVERLAY_WITH_TURRET_FIXTURE = { ...SEED_OVERLAY, [TURRET_SYSTEM_ID]: TURRET_ENTRY };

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
    kind?: Combatant["kind"];
    base?: Partial<Combatant["base"]>;
    statuses?: Combatant["statuses"];
    weapons?: WeaponProfile[];
    objectGroupId?: string;
  } = {},
): Combatant {
  const { x, y, kind = "mech", base = {}, statuses = [], weapons = [KINETIC_2D6], objectGroupId } = opts;
  return {
    id,
    kind,
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...base },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
    ...(objectGroupId !== undefined ? { objectGroupId } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function combat(activeId: string, ...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

/** A(attacker/ally, 4,0) attacks E(enemy/npc, 10,0); D(deployer, 0,0) has a live drone T(2,0). */
function scene(): EncounterState {
  return combat(
    "A",
    unit("A", { x: 4, y: 0 }),
    unit("E", { x: 10, y: 0, kind: "npc", base: { allegiance: "npc" } }), // npc target: Brace-ineligible, so the damage window's own Brace offer never interposes a SECOND halt.
    unit("D", { x: 0, y: 0, base: { equippedSystems: [{ id: TURRET_SYSTEM_ID, instanceId: "system:0", name: "Turret Drones" }] } }),
    unit("T", { x: 2, y: 0, kind: "object", objectGroupId: "D:turret_drones" }),
  );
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

type HitArgs = { state: EncounterState; choices: Record<string, string>; interactive?: boolean };

function hit(args: HitArgs) {
  const { state, choices, interactive } = args;
  return resolve({
    state,
    intent: attackIntent("A", "E", { choices }),
    input: diceInputSource(scriptedDiceSource([8, 3, 4])), // d20=8 hits exactly (evasion 8); 2d6 damage = 3,4.
    effects: { interactive: interactive === true, overlay: OVERLAY_WITH_TURRET_FIXTURE },
  });
}

describe("resolve() — the attack-outcome reactions, proven by Turret Attack (D1/D2/D3)", () => {
  test("interactive + unanswered: the offer halts on the DEPLOYER's prompt — mode 2 (no entries at this layer, needs_decision only)", () => {
    const state = scene();
    const r = hit({ state, choices: {}, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("D"); // neither the attacker (A) nor the target (E)
    expect(r.promptId).toBe("D#E#0:D");
  });

  test("accept: the turret's 3 Kinetic splices in alongside the attacker's own weapon damage; the deployer's reaction is spent", () => {
    const state = scene();
    const choices = { "D#E#0:D": "use" };
    const r = resolved(hit({ state, choices }));
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(2); // A's own 2d6 kinetic hit, then the turret's flat 3: a reaction lands after the attack's own consequences (R4, BC-052).
    const [primary, turret] = steps;
    expect(turret).toEqual({ op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "E" });
    expect(primary!.preMitigation).toBe(7); // 3 + 4, this weapon's own damage.
    expect(r.reactionSpentBy).toEqual([{ combatantId: "D", name: "turret_attack" }]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.E!.current.hp).toBe(20 - 7 - 3); // both instances landed on the SAME target.
  });

  test("undo reverses the WHOLE thing (attacker's hit + turret's bonus damage + the spent reaction) in ONE step", () => {
    const state = scene();
    const choices = { "D#E#0:D": "use" };
    const r = resolved(hit({ state, choices }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.E!.current.hp).toBe(10);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone.combatants.E!.current.hp).toBe(20);
  });

  test("decline: only the attacker's own weapon damage lands; nothing spent", () => {
    const state = scene();
    const choices = { "D#E#0:D": "decline" };
    const r = resolved(hit({ state, choices }));
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.preMitigation).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("GM backstop / no answer at all (non-interactive default): declines, exactly like an unanswered offer elsewhere", () => {
    const state = scene();
    const r = resolved(hit({ state, choices: {} }));
    expect(dmgSteps(r)).toHaveLength(1);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("iterate-pure re-run: the SAME scripted dice replayed from the top (an unanswered halt, then the answered re-submit) reproduce the identical resolution", () => {
    const state = scene();
    const halted = hit({ state, choices: {}, interactive: true });
    expect(halted.kind).toBe("needs_decision");

    const r1 = resolved(hit({ state, choices: { "D#E#0:D": "use" } }));
    const r2 = resolved(hit({ state, choices: { "D#E#0:D": "use" } }));
    expect(r2.steps).toEqual(r1.steps); // byte-identical across two independent, freshly-scripted resolutions.
  });

  test("range/LoS/ally gates still hold at the resolve() layer: an enemy deployer's turret never offers (no halt at all)", () => {
    const state = combat(
      "A",
      unit("A", { x: 4, y: 0 }),
      unit("E", { x: 10, y: 0, kind: "npc", base: { allegiance: "npc" } }),
      unit("D", { x: 0, y: 0, base: { allegiance: "npc", equippedSystems: [{ id: TURRET_SYSTEM_ID, instanceId: "system:0", name: "Turret Drones" }] } }),
      unit("T", { x: 2, y: 0, kind: "object", objectGroupId: "D:turret_drones" }),
    );
    const r = resolved(hit({ state, choices: {}, interactive: true })); // would throw if a halt were (wrongly) raised.
    expect(dmgSteps(r)).toHaveLength(1);
  });

  test("REGRESSION — an `optional: true` clause on the deployer's OWN system does NOT double-fire through the production on_hit bus when the deployer attacks someone else", () => {
    // D is a turret deployer who ALSO, independently, attacks a third mech M this turn — the
    // exact scenario the on_hit/on_miss (`resolve/attackTriggerFires.ts`) and on_attack_declared
    // (`resolve/attack.ts`) exclusion
    // guards against. Without the `optional !== true` filter on
    // those production gathers, D's own hit would ALSO auto-fire the Turret Attack clause as an
    // unprompted on-hit rider (D carries `ms_turret_drones` as an equipped system), dealing a
    // spurious extra 3 Kinetic with no offer, no prompt, and no reaction spent.
    const state = combat(
      "D",
      unit("D", { x: 0, y: 0, base: { equippedSystems: [{ id: TURRET_SYSTEM_ID, instanceId: "system:0", name: "Turret Drones" }] } }),
      unit("M", { x: 4, y: 0, kind: "npc", base: { allegiance: "npc" } }),
    );
    const r = resolved(
      resolve({
        state,
        intent: attackIntent("D", "M", { choices: {} }),
        input: diceInputSource(scriptedDiceSource([8, 3, 4])),
        effects: { interactive: false, overlay: OVERLAY_WITH_TURRET_FIXTURE },
      }),
    );
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1); // ONLY D's own weapon damage — no spurious Turret Attack rider.
    expect(steps[0]!.preMitigation).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });
});

/**
 * **The attack-outcome reactions' half of the fan-out's spent-reaction gate**
 * (`area-attack-reaction-offers` Phase 2.3, D5 — the sibling of `resolve.brace.test.ts`'s
 * protector case).
 *
 * `compileTurretOffers` gates the deployer through `turretDeployerAvailable`, which reads
 * `state.activation` — pre-resolution state that no sub-resolution mutates. So a Blast catching
 * two enemies offered the deployer's ONE Turret Attack twice, once per caught target, and two
 * accepts spent one reaction for two drone volleys. Both windows read the same `spentReactions`
 * set the fan-out threads, so the second caught target compiles no offer at all.
 */
describe("an area attack offers a deployer's Turret Attack ONCE across the whole fan-out (Phase 2.3)", () => {
  const BLAST: WeaponProfile = {
    id: "w_blast",
    name: "Blast 2d6",
    damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
  };

  /** A(4,0) drops a Blast on (10,0), catching E1(9,0) and E2(11,0); D(0,0)'s drone T(2,0) is in the attacker's Range 10. */
  function scene(): EncounterState {
    return combat(
      "A",
      unit("A", { x: 4, y: 0, weapons: [BLAST] }),
      unit("E1", { x: 9, y: 0, kind: "npc", base: { allegiance: "npc" } }),
      unit("E2", { x: 11, y: 0, kind: "npc", base: { allegiance: "npc" } }),
      unit("D", { x: 0, y: 0, base: { equippedSystems: [{ id: TURRET_SYSTEM_ID, instanceId: "system:0", name: "Turret Drones" }] } }),
      unit("T", { x: 2, y: 0, kind: "object", objectGroupId: "D:turret_drones" }),
    );
  }

  // Shared pool [3,4] + its crit extension [1,1], then one d20 per caught target in id order.
  const FAN_DICE = [3, 4, 1, 1, 8, 8];
  const fire = (choices: Record<string, string>) =>
    resolve({
      state: scene(),
      intent: {
        type: "request_attack",
        attacker: "A",
        target: { kind: "cell", cell: squareCell(10, 0) as never },
        weapon: BLAST.id,
        accuracy: 0,
        choices,
      },
      input: diceInputSource(scriptedDiceSource(FAN_DICE)),
      effects: { interactive: true, overlay: OVERLAY_WITH_TURRET_FIXTURE },
    });

  const hpMoved = (r: Resolved, id: string): number =>
    r.steps.reduce((a, s) => (s.op === "hp_delta" && s.target === id ? a + Math.abs(s.delta) : a), 0);

  test("positive control: the deployer IS offered against the first caught target", () => {
    const r = fire({});
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("D");
    expect(r.promptId).toBe("D#E1#0:D"); // the offer id folds the target in — a DIFFERENT id per caught target.
  });

  test("with the deployer's ONE reaction spent on the first caught target, the second raises no offer", () => {
    const res = resolved(fire({ "D#E1#0:D": "use" }));
    expect(hpMoved(res, "E1")).toBe(10); // the pool's 7 + the turret's flat 3
    expect(hpMoved(res, "E2")).toBe(7); // no second volley
  });

  test("the deployer's reaction is spent exactly ONCE, even with BOTH offers answered 'use'", () => {
    const res = resolved(fire({ "D#E1#0:D": "use", "D#E2#0:D": "use" }));
    expect(res.reactionSpentBy).toEqual([{ combatantId: "D", name: "turret_attack" }]);
    expect(dmgSteps(res).filter((s) => s.bonus === 3 && s.dice.length === 0)).toHaveLength(1);
  });
});
