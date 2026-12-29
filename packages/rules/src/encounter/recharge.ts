/**
 * **Recharge** (RAW Core p.281): the start-of-turn tick that
 * clears a discharged `tg_recharge`-tagged weapon. RAW: "roll 1d6 at the start of this
 * NPC's turn: if the [rules text omitted], the equipment
 * can be used again... Only one roll is required for each NPC, even if an NPC has multiple
 * Recharge systems or weapons. If this NPC has two Recharge systems with target numbers of
 * 4+ and 5+, a roll of 5 will recharge both." So {@link resolveRecharge} draws exactly
 * **one** d6 and recharges every currently-discharged frozen weapon whose `tg_recharge`
 * target is `<= that one roll` — never one roll per item (unlike `resolveSaveEnds`'s
 * per-status draw, the closest sibling shape).
 *
 * The roll itself carries **zero decision content** — it is an
 * automatic engine step, not a GM prompt: `tickRecharge` (`backend/src/encounterRoom.ts`)
 * joins the `applyActivation` start-of-turn hand-chain beside `tickSaveEnds`/`tickMeltdown`,
 * eager-logged, undoable, broadcast for visibility.
 */

import type { EncounterState, ResolvedStep } from "@lancer-vtt/domain";
import { weaponInstanceKey } from "@lancer-vtt/domain";
import type { DiceSource } from "../dice";

/** The result of a start-of-turn Recharge resolution. */
export type RechargeResult = {
  /** The grounded `discharge_set` (clear) steps to apply (an `apply_resolved`) — one per item that recharged. */
  steps: ResolvedStep[];
  /** Advisory notes: the roll, and which items cleared vs. stayed discharged. */
  warnings: string[];
}

/**
 * Resolve `combatantId`'s start-of-turn Recharge roll. Returns `null` — a true
 * no-op, no die drawn, nothing logged — unless `combatantId` is an **NPC** currently
 * carrying **at least one** discharged Recharge weapon OR granted action (the gate, read off the
 * one `current.affordanceState` ledger): a
 * mech's turn, and an NPC's turn with nothing discharged, are both inert so a routine
 * activation doesn't spam the play-by-play with an irrelevant roll. Otherwise draws **one**
 * d6 and emits a `discharge_set { discharged: false }` (the recharge/inverse) for every
 * discharged weapon AND every discharged granted action whose frozen recharge target is
 * `<= roll` — RAW's "only one roll is required... even with multiple Recharge systems" (see
 * file header) covers weapons and granted actions alike (`npc-features-fielded-roster`
 * Phase 3.1): a Cataphract with a discharged Ram Cannon-style weapon AND a discharged Impale
 * still draws exactly one d6.
 */
export function resolveRecharge(
  state: EncounterState,
  combatantId: string,
  dice: DiceSource,
): RechargeResult | null {
  const c = state.combatants[combatantId];
  if (!c || c.kind !== "npc") return null;
  // **ONE ledger for weapons and actions alike** (`affordance-table` Phase 2.2, `decisions/0176`
  // ruling 1): `current.affordanceState` carries the discharged flag for both — a weapon instance
  // keyed by `weaponInstanceKey`, a granted action by its affordance key — so this roll walks a
  // single table, which replaced the `current.discharged` map. The FROZEN sides stay two,
  // deliberately: a weapon's Recharge target lives on its own `WeaponProfile` and an action's on
  // the frozen affordance record's `recharge`, and ruling 1 leaves both untouched. Only the
  // state moved.
  const isDischarged = (key: string): boolean => c.current.affordanceState?.[key]?.discharged === true;
  if (Object.keys(c.current.affordanceState ?? {}).length === 0) return null;

  const rechargeableWeapons = (c.base.weapons ?? []).filter(
    (w) => w.recharge !== undefined && isDischarged(weaponInstanceKey(w)),
  );
  // Granted-action recharge targets ride the frozen affordance record's own `recharge` field,
  // keyed by the SAME affordance key the ledger uses — a disjoint id namespace from a weapon's
  // instance key, so the two lists below never double-count the same discharged key.
  const rechargeableActions: (readonly [string, number])[] = (c.base.affordances ?? [])
    .flatMap((a) => (a.recharge === undefined ? [] : [[a.key, a.recharge] as const]))
    .filter(([actionId]) => isDischarged(actionId));
  if (rechargeableWeapons.length === 0 && rechargeableActions.length === 0) return null;

  const roll = dice.roll(6);
  const steps: ResolvedStep[] = [];
  const cleared: string[] = [];
  const stayed: string[] = [];
  for (const w of rechargeableWeapons) {
    const target = w.recharge!;
    if (roll >= target) {
      steps.push({ op: "discharge_set", target: combatantId, key: weaponInstanceKey(w), discharged: false });
      cleared.push(`${w.name} (${target}+)`);
    } else {
      stayed.push(`${w.name} (${target}+)`);
    }
  }
  for (const [actionId, target] of rechargeableActions) {
    if (roll >= target) {
      steps.push({ op: "discharge_set", target: combatantId, key: actionId, discharged: false });
      cleared.push(`${actionId} (${target}+)`);
    } else {
      stayed.push(`${actionId} (${target}+)`);
    }
  }
  const warnings = [
    `${c.name}: Recharge roll 1d6 = ${roll}` +
      (cleared.length > 0 ? ` — recharged: ${cleared.join(", ")}` : "") +
      (stayed.length > 0 ? ` — still discharged: ${stayed.join(", ")}` : ""),
  ];
  return { steps, warnings };
}
