/**
 * **Why didn't that work?** — a gated activation's unmet `condition`, phrased for the table
 * (`projects/failed-activation-costs-nothing.md` Phase 2, `decisions/0162`). The server rejects an
 * activation whose every clause gated out, and the rejection has to say which requirement failed
 * in words a player reads ("Bob is Down and Out"), never predicate syntax.
 */

import { ENCOUNTER_ENVIRONMENTS } from "@lancer-vtt/domain";
import { evaluatePredicate, gmRulingPrompt, resolveActorId, type Predicate, type PredicateContext } from "./predicate";
import type { CmpOp } from "./compare";

/**
 * The part of `pred` that failed under `ctx`, as a requirement sentence. An `and` names its first
 * failing conjunct rather than the whole conjunction, so Patch on a non-adjacent ally reads as the
 * adjacency it lacks, not as every clause of its gate.
 */
export function unmetRequirement(pred: Predicate, ctx: PredicateContext): string {
  if (pred.op === "and") {
    const failing = pred.preds.find((p) => !evaluatePredicate(p, ctx));
    if (failing) return unmetRequirement(failing, ctx);
  }
  return requirement(pred, { ctx, negated: false });
}

type PhraseCtx = { ctx: PredicateContext; negated: boolean };

function requirement(pred: Predicate, pc: PhraseCtx): string {
  const { ctx, negated } = pc;
  const who = (ref: string) => nameOf(ref, ctx);
  const is = negated ? "is not" : "is";
  switch (pred.op) {
    case "and":
      return pred.preds.map((p) => requirement(p, pc)).join(negated ? " or " : " and ");
    case "or":
      return pred.preds.map((p) => requirement(p, pc)).join(negated ? " and " : " or ");
    case "not":
      return requirement(pred.pred, { ctx, negated: !negated });
    case "has_status": {
      const { source } = pred;
      const since = pred.appliedBefore === "this_turn" ? " from before this turn" : "";
      if (source === undefined) return `${who(pred.who)} ${is} ${pred.status}${since}`;
      const from = source === "carrier" ? "this system" : "id" in source ? source.id : who(source.actor);
      return `${who(pred.who)} ${is} ${pred.status} from ${from}${since}`;
    }
    case "has_effect_id":
      return `${who(pred.who)} ${negated ? "does not have" : "has"} ${pred.id}`;
    case "has_capability":
      // Read under "requires:", so name the requirement, then what the referenced combatant is instead.
      if (pred.capability === "downAndOut") return negated ? `a non-pilot — ${who(pred.who)} is a pilot` : `a pilot — ${who(pred.who)} is not a pilot`;
      return `${who(pred.who)} ${negated ? "has no" : "has a"} ${words(pred.capability)}`;
    case "resource":
      return `${who(pred.who)}'s ${words(pred.key)} ${cmpText(pred.cmp, negated)} ${pred.value}`;
    case "cap_open": {
      const on = pred.on === undefined ? "" : ` on ${who(pred.on)}`;
      const per = pred.cap.per === "scene" ? "this scene" : pred.cap.per === "turn" || pred.cap.per === "own_turn" ? "this turn" : "this round";
      return `${negated ? "already used" : "not yet used"}${on} ${per}`;
    }
    case "limited_charges":
      return `${who(pred.who)}'s charges left ${cmpText(pred.cmp, negated)} ${pred.value}`;
    case "stat":
      return `${who(pred.who)}'s ${words(pred.stat)} ${cmpText(pred.cmp, negated)} ${pred.value}`;
    case "gm_ruling":
      return `the GM ${negated ? "rules no on" : "rules yes on"} "${gmRulingPrompt(pred.prompt, ctx)}"`;
    case "attacker_is":
      return `the attacker ${is} ${who(pred.who)}`;
    case "target_is":
      return `the target ${is} ${who(pred.who)}`;
    case "loadout_has_weapon_type":
      return `${who(pred.who)} ${negated ? "carries no" : "carries a"} ${pred.value}`;
    case "exists_ally":
      return `${who(pred.relativeTo)} ${negated ? "has no" : "has an"} ally`;
    case "danger_zone":
      return `${who(pred.who)} ${is} in the Danger Zone`;
    case "on_turn":
      return `it ${is} ${who(pred.who)}'s turn`;
    case "collided":
      return `${who(pred.who)} ${negated ? "was not" : "was"} pushed into ${pred.with === "character" ? "another character" : "an obstruction"}`;
    case "moved_this_turn":
      return `${who(pred.who)} ${negated ? "has not moved" : "has moved"} this turn`;
    case "acted_this_turn":
      return `${who(pred.who)} ${negated ? "has not acted or moved" : "has acted or moved"} this turn`;
    case "scene_environment":
      return `the scene ${is} ${ENCOUNTER_ENVIRONMENTS.find((e) => e.value === pred.value)?.label ?? pred.value}`;
    case "hostile_to":
      return `${who(pred.who)} ${is} hostile to ${who(pred.relativeTo)}`;
    case "adjacent_to":
      return `${who(pred.who)} ${is} adjacent to ${who(pred.relativeTo)}`;
    case "adjacent_to_deployed":
      return `${who(pred.who)} ${is} adjacent to a drone or deployable`;
    case "size_vs":
      return `${who(pred.who)}'s Size ${cmpText(pred.cmp, negated)} ${who(pred.relativeTo)}'s`;
    case "can_swap":
      return `${who(pred.who)} ${negated ? "can't" : "can"} swap places with ${who(pred.relativeTo)}`;
    case "line_of_sight":
      return `${who(pred.who)} ${negated ? "has no" : "has"} line of sight to ${who(pred.relativeTo)}`;
    case "range_to":
      return `${who(pred.who)} ${is} ${rangeText(pred.min, pred.max)} of ${who(pred.relativeTo)}`;
    case "is_closest_hostile":
      return `${who(pred.who)} ${is} the closest hostile to ${who(pred.relativeTo)}`;
    case "in_area":
      return `${who(pred.who)} ${is} inside ${who(pred.source)}'s ${pred.grants === "outside_attack_difficulty" ? "dome" : "area"}`;
    case "object_group_deployed":
      return `${who(pred.who)}'s ${words(pred.groupId)} ${negated ? "are not" : "are"} deployed`;
    case "chose":
      return `"${pred.value}" ${negated ? "was not" : "was"} chosen`;
  }
}

const CMP_TEXT: Record<CmpOp, [string, string]> = {
  ">=": ["is at least", "is below"],
  ">": ["is above", "is at most"],
  "<=": ["is at most", "is above"],
  "<": ["is below", "is at least"],
  "==": ["is", "is not"],
};

function cmpText(cmp: CmpOp, negated: boolean): string {
  return CMP_TEXT[cmp][negated ? 1 : 0];
}

function rangeText(min: number | undefined, max: number | "sensors" | undefined): string {
  if (max === "sensors") return min !== undefined ? `at least ${min} spaces and within Sensors` : "within Sensors";
  if (min !== undefined && max !== undefined) return `between ${min} and ${max} spaces`;
  if (max !== undefined) return `within ${max} spaces`;
  return `at least ${min ?? 0} spaces`;
}

/** `ms_hunter_lock_committed` → `hunter lock committed`: an authored key, readable enough to act on. */
function words(key: string): string {
  return key.replace(/^(ms|pg|cb|t|mf|npcf)_/, "").replace(/_/g, " ");
}

function nameOf(ref: string, ctx: PredicateContext): string {
  const id = resolveActorId(ref, ctx.actors);
  return (id !== undefined ? ctx.state.combatants[id]?.name : undefined) ?? id ?? ref;
}
