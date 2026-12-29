/**
 * **CHARACTERIZATION — two observer-list orders that change an outcome** (`event-engine-lifecycle`
 * 1.4). Both lists' headers call their order load-bearing; these pin that a reorder shows.
 *
 *   - **`attack_resolved`'s rules (`ATTACK_RESOLVED_RULES`, `POST_ATTACK_OBSERVERS` until
 *     `event-engine-lifecycle` 2.4): reveal-on-attack before cover-destroyed.** A Hidden attacker
 *     shoots out the wall a Hidden enemy was behind. Today the attacker's reveal lands as its own
 *     entry, then the cover sweep reveals the enemy. Swapped, the sweep runs first and reveals
 *     both in one entry (the attacker stood in the open too), and reveal-on-attack finds nothing.
 *   - **`MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS`: jockey before engagement.** A jockeyed carrier moves its rider
 *     next to a hostile. Today the rider is carried along first, then engagement sees it adjacent
 *     and lands Engaged. Swapped, engagement reads the rider's old cell and the rider ends
 *     adjacent but not Engaged.
 *
 * `event-engine-lifecycle` turns these lists into listeners: the post-attack observers became
 * `attack_resolved`'s rules (2.4), and the recomputes into a settle pass plus `moved` listeners (5.3, D15).
 * The order each list encodes has to survive that.
 *
 * Red witness (2026-10-11): swapping `revealOnAttackObserver` and `coverDestroyedObserver` in
 * `POST_ATTACK_OBSERVERS` (now `ATTACK_RESOLVED_RULES`) turns the first test red; swapping `jockeyRecomputer` and
 * `engagementRecomputer` in `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` turns the second red.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, HIDDEN_STATUS, squareCell, type Cell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import type { DiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import { JOCKEYED_STATUS, JOCKEYING_STATUS } from "./jockey";
import { refereeCommand } from "./referee/refereeCommand";
import { refereeIntent } from "./referee/refereeIntent";
import { ENGAGED_STATUS } from "./spatialRecompute";
import type { RefereePlan } from "./referee/types";

const GM = "gm";
const TOP_FACE: DiceSource = { roll: (sides) => sides };
const GUN: WeaponProfile = { id: "w_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

function unit(args: { id: string; kind?: Combatant["kind"]; allegiance: "pc" | "npc"; pos: Cell; size?: number; statuses?: Combatant["statuses"] }): Combatant {
  const { id, kind = "mech", allegiance, pos, size = 1, statuses = [] } = args;
  return {
    id,
    kind,
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size, saveTarget: 10, maxStructure: 4, maxStress: 4, attackBonus: 0, allegiance, weapons: [GUN] },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

function arena(cs: Combatant[], active: string): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  s = { ...s, activation: { ...s.activation, activeSide: cs.find((c) => c.id === active)!.base.allegiance } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: active })).state;
}

/** Each entry after the primary: its resolution kind with the moves and status changes its steps make, by target. */
function followups(plan: RefereePlan): string[] {
  expect(plan.rejection).toBeUndefined();
  return plan.entries.slice(1).flatMap((e) => {
    if (e.command.type !== "apply_resolved") return [];
    const marks = e.command.steps.flatMap((s: ResolvedStep) => {
      if (s.op === "status_remove") return [`-${s.status}:${s.target}`];
      if (s.op === "status_add") return [`+${s.status}:${s.target}`];
      return s.op === "move" ? [`move:${s.target}`] : [];
    });
    return marks.length === 0 ? [] : [`${e.command.kind}[${marks.join(",")}]`];
  });
}

const hidden: Combatant["statuses"] = [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }];

describe("CHARACTERIZATION: observer-list order", () => {
  test("attack_resolved: the Hidden attacker's own reveal lands before the cover sweep reveals the enemy behind the wall it destroyed", () => {
    const wall: Combatant = {
      ...unit({ id: "wall", kind: "object", allegiance: "npc", pos: squareCell(3, 2) }),
      base: { allegiance: "npc", maxHp: 1, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, destructionOutcome: "destroyOutright", objectProfile: { cover: "hard" } },
      current: { hp: 1, heat: 0 },
    };
    const state = arena([unit({ id: "A", allegiance: "pc", pos: squareCell(6, 2), statuses: hidden }), unit({ id: "H", kind: "npc", allegiance: "npc", pos: squareCell(2, 2), statuses: hidden }), wall], "A");
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "wall" }, weapon: GUN.id, accuracy: 0 };
    const plan = refereeIntent(state, intent, { actorId: GM, dice: TOP_FACE, overlay: SEED_OVERLAY, checkpointConsumers: [] });
    expect(plan.finalState.combatants["wall"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(followups(plan).filter((f) => f.startsWith("reveal_hidden"))).toEqual([`reveal_hidden[-${HIDDEN_STATUS}:A]`, `reveal_hidden[-${HIDDEN_STATUS}:H]`]);
  });

  test("MOVE_LISTENER_RECOMPUTERS/SETTLE_RECOMPUTERS: a jockeyed carrier's rider is carried before engagement re-syncs, so it ends Engaged", () => {
    const state = arena(
      [
        unit({ id: "C", kind: "npc", allegiance: "npc", pos: squareCell(2, 2), statuses: [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" }, partner: "R" }] }),
        unit({ id: "R", kind: "pilot", allegiance: "pc", pos: squareCell(2, 2), size: 0.5, statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "C" }] }),
        unit({ id: "N", kind: "npc", allegiance: "npc", pos: squareCell(7, 2) }),
      ],
      "C",
    );
    const plan = refereeCommand(state, { type: "move_token", actorId: GM, combatantId: "C", to: squareCell(6, 2) }, { actorId: GM, dice: TOP_FACE, overlay: SEED_OVERLAY });
    expect(plan.finalState.combatants["R"]!.pos).toEqual(squareCell(6, 2));
    expect(followups(plan)).toEqual(["spatial_jockey[move:R]", `spatial_engagement[+${ENGAGED_STATUS}:R]`]);
    expect(plan.finalState.combatants["R"]!.statuses.some((s) => s.name === ENGAGED_STATUS)).toBe(true);
  });
});
