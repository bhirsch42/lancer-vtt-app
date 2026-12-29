/**
 * FLAGSHIP vertical — the whole-point demo, end-to-end on the REAL Jericho deploy overlay through
 * the enforced activate rail:
 *
 *   1. A caster DEPLOYS two Size-1 hard-cover sections via `resolveActivate` on the authored
 *      overlay (the rail the universal mint surfaces) — the deploy half.
 *   2. A section standing between an attacker and a target BLOCKS line of sight (the section's
 *      `blocksSight` contribution folds into the production LoS gate `checkLineOfSight`, which reads
 *      `objectContributions` via `terrainVisibility`) — the target can't be seen through it.
 *   3. That section is ATTACKED through the normal attack path until destroyed.
 *   4. The destroyed section DROPS OUT of contributions LIVE — the very next LoS query already
 *      reaches the target (the `objectContributions` Destroyed-gate).
 *
 * **Engine-observable note:** a Jericho section carries `blocksSight: true`, and the engine's
 * center-to-center visibility model (`packages/space/los.ts`) renders a solid Size-1 object between
 * attacker and target as a full LoS *block*, not a to-hit *cover degree*. So the faithful
 * table-observable of a deployed Jericho section is line-of-sight / occupancy blocking (and its
 * live removal on destruction) — NOT a −2 to-hit cover term. To-hit cover degrees come from
 * non-sight-blocking cover (terrain, or smoke's Soft Cover), not a wall.
 *
 * Geometry (2d-square): caster C(5,5) deploys sections at (6,5) [S0] and (6,6) [S1]. Attacker
 * A(9,5) and target B(3,5) sit on row y=5; S0 is the only sight-blocker on that line (C is a mech —
 * mechs carry no `objectProfile`, so they don't block; S1 is off the row). Destroying S0 clears it.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hasStatus,
  squareCell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveActivate, diceInputSource, type Resolved } from "./resolve";
import { checkLineOfSight } from "./search";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const GM = "gm";
const JERICHO = "ms_pattern_a_jericho_deployable_cover";
const S0 = "C:jericho_cover:0";

/** The real Jericho deploy/recall toggle clause (byte-equal to the pack entry — hermetic engine fixture). */
const JERICHO_ENTRY: OverlayEntry = {
  id: JERICHO,
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: { op: "object_group_deployed", who: "self", groupId: "jericho_cover" },
          then: [{ op: "recall_object", groupId: "jericho_cover" }],
          else: [
            {
              op: "deploy_object",
              name: "Jericho Deployable Cover",
              sectionCount: 2,
              kind: "object",
              armor: 0,
              objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
              groupId: "jericho_cover",
            },
          ],
        },
      ],
    },
  ],
};
const overlay = { ...SEED_OVERLAY, [JERICHO]: JERICHO_ENTRY };

/** A Seeking breaching shot: ignores cover + doesn't require LoS, 20+ damage → a 10-HP section dies in one hit. */
const BREACH: WeaponProfile = {
  id: "w_breach",
  name: "Seeking Breacher",
  damage: { count: 1, sides: 6, bonus: 20, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
  tags: [{ id: "tg_seeking" }],
};

function caster(pos: Combatant["pos"]): Combatant {
  return {
    id: "C",
    kind: "mech",
    name: "C",
    pos,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [],
      equippedSystems: [{ id: JERICHO, instanceId: "system:0", name: "Jericho Deployable Cover" }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function placed(id: string, pos: Combatant["pos"], weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function add(state: EncounterState, c: Combatant): EncounterState {
  return unwrap(applyEncounter(state, { type: "add_combatant", actorId: GM, combatant: c })).state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitAgainst(r: Resolved, target: string): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit" && x.target === target);
  if (!s) throw new Error(`no to_hit step against ${target}`);
  return s;
}

/**
 * Deploy Jericho off the enforced rail (the minted affordance's engine path) and apply it —
 * directed placement supplies the SAME two cells an auto-placer picks here (both pairwise
 * Chebyshev distances from C(5,5) are 1, so this is a gesture restatement, not a re-derived
 * geometry).
 */
function deployJericho(state: EncounterState): EncounterState {
  const intent: RequestActivate = {
    type: "request_activate",
    actor: "C",
    action: JERICHO,
    sites: [squareCell(6, 5), squareCell(6, 6)],
  };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`deploy not resolved: ${r.kind}`);
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: GM, steps: r.steps, kind: "action" })).state;
}

const ATTACK = (attacker: string, targetId: string, weapon: string): RequestAttack => ({
  type: "request_attack",
  attacker,
  target: { kind: "unit", id: targetId },
  weapon,
  accuracy: 0,
});

describe("FLAGSHIP: deploy Jericho → blocks line of sight → attack section → destroyed → LoS restored", () => {
  function scene(): EncounterState {
    let state = emptyEncounter("enc", "Arena", "2d-square");
    state = add(state, caster(squareCell(5, 5)));
    state = deployJericho(state);
    state = add(state, placed("A", squareCell(9, 5), [BREACH]));
    state = add(state, placed("B", squareCell(3, 5)));
    return state;
  }

  test("the rail deploys two live hard-cover sections", () => {
    const state = scene();
    const sections = Object.values(state.combatants).filter((c) => c.kind === "object");
    expect(sections).toHaveLength(2);
    for (const s of sections) {
      expect(s.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
      expect(s.base.maxHp).toBe(10);
      expect(hasStatus(s.statuses, "Destroyed")).toBe(false);
    }
  });

  test("a live section between A and B blocks line of sight", () => {
    const state = scene();
    const los = checkLineOfSight({ state, viewer: "A", target: "B", verb: "attack" });
    expect(los.ok).toBe(false); // S0 at (6,5) sits on the A(9,5)→B(3,5) row and blocks sight
  });

  test("attacking S0 through the normal attack path destroys it; LoS to B is then restored LIVE", () => {
    let state = scene();
    expect(checkLineOfSight({ state, viewer: "A", target: "B", verb: "attack" }).ok).toBe(false);

    // Kill S0 with the Seeking breacher (ignores cover + doesn't require LoS ⇒ dice are just [d20, damage]).
    const kill = resolved(resolve({ state, intent: ATTACK("A", S0, "w_breach"), input: diceInputSource(scriptedDiceSource([15, 6])) }));
    expect(toHitAgainst(kill, S0).result).not.toBe("miss");
    state = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: GM, steps: kill.steps, kind: "attack" })).state;

    // S0 is destroyed (HP floored to 0, Destroyed status stamped by the destruction pipeline).
    const s0 = state.combatants[S0]!;
    expect(s0.current.hp).toBe(0);
    expect(hasStatus(s0.statuses, "Destroyed")).toBe(true);

    // The destroyed section dropped out of contributions live — the very next LoS query reaches B.
    expect(checkLineOfSight({ state, viewer: "A", target: "B", verb: "attack" }).ok).toBe(true);
  });
});
