import { modifier, onAttack, type EffectAtom, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * Black ICE Module (`ms_black_ice_module`): "Tech attacks against you or adjacent allied characters
 * receive +1 difficulty. Each subsequent tech attack against you or an adjacent allied character
 * receives an additional +1 difficulty, to a maximum of +3 difficulty. Your Black ICE definitions
 * roll over – resetting to +1 difficulty – when it would increase to +4 difficulty or at the end
 * of the scene. [rules text omitted]
 *
 *  carrier's `black_ice_definitions` counter is the difficulty the next tech attack receives
 * (lancer-data's `ctr_black_ice_module`: default 1, min 1, max 3). An unwritten key reads 0, so the
 * first tier gates on `<= 1` and a fresh spawn already has the +1 floor. The three tiers partition
 * the counter, so exactly one `-N` `targetAccuracy` applies per fold.
 *
 * - The carrier's own tiers read `who: "target"`: the attack fold binds `self` to the attacker
 *   (`attackPredicateContext`, `packages/rules/src/encounter/effects/modifiers.ts`).
 * - The ally tiers are `confer: "adjacent_allies_only"` and read the granting carrier's counter
 *   through `who: "partner"`. Additive `adjacent_allies` would be wrong: in the carrier's own
 *   gather `partner` is its grapple partner or nothing. The confer gather re-checks adjacency at
 *   every fold, which is "lose this benefit when they break adjacency".
 * - The escalation is a defender-side `triggered` clause gated `target_is: self`, so the carrier's
 *   own outgoing tech attacks never advance it. It counts every tech attack, hit or miss, and
 *   writes absolute `set_resource` values (`>= 3 → 1`, `2 → 3`, else `→ 2`). The fold runs before
 *   the roll and the trigger after it, so the Nth attack reads what the (N-1)th wrote.
 *
 * The scene-end reset needs no clause: the counter lives in the encounter's `current.resources`,
 * which a fresh encounter never carries. No advisory rides the target-side modifiers, since
 * `foldModifiers` surfaces advisories only on the attacker's side.
 *
 * Open vocabulary demands, both under-grants; the GM corrects the counter with `lvtt encounter
 * resource set --key black_ice_definitions`:
 * - `defender_side_attack_hit_handler_gather`: the hit fire gathers no defender-side handlers, so
 *   today only a tech attack that MISSES the carrier advances the counter.
 * - `confer_triggered_to_adjacent_allies`: a tech attack on an adjacent ally gets the difficulty
 *   but can't advance the counter; there is no conferred-handler gather.
 */
const DEFS = "black_ice_definitions";
const TIERS = [["<=", 1], ["==", 2], [">=", 3]] as const;

const defs = (cmp: (typeof TIERS)[number][0], value: number, who: "self" | "target" | "partner"): Predicate => ({ op: "resource", cmp, key: DEFS, value, who });
const setDefs = (val: number): EffectAtom => ({ op: "set_resource", target: "self", key: DEFS, val });
const tiers = (who: "target" | "partner") => TIERS.map(([cmp, n]) => modifier({ targetAccuracy: -n }, { match: { tech: true }, when: defs(cmp, n, who) }));

export default {
  id: "ms_black_ice_module",
  effects: [
    ...tiers("target"),
    ...tiers("partner").map((clause) => ({ ...clause, confer: "adjacent_allies_only" as const })),
    onAttack(
      { tech: true },
      [{ op: "if", cond: defs(">=", 3, "self"), then: [setDefs(1)], else: [{ op: "if", cond: defs("==", 2, "self"), then: [setDefs(3)], else: [setDefs(2)] }] }],
      { when: { op: "target_is", who: "self" } },
    ),
  ],
} satisfies OverlayEntry;
