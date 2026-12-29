import { onStartTurn, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Swift (Monstrosity, Trait, optional mutation), Core p.325: "[rules text omitted]
 * ."
 *
 * One clause at the Monstrosity's own turn start, capped once per round by
 * `consumeResourceOnApply` (which resets at the round boundary, the grain RAW prints). It grants
 * TWO things, because RAW's "as a free action" is two facts in this engine (`actionEconomy.ts`,
 * `FREE_ACTION_USE_PREFIX`): `grant_free_action_use` zeroes the Boost's cost, and
 * `grant_action_allowance` lifts the once-per-turn wall (Core p.61, p.65), so a Monstrosity that
 * already Boosted this turn can still take its Swift Boost. `everest_hyperspec_fuel_injector_boost`
 * is the same shape.
 *
 * The cap is load-bearing: both namespaces are swept at every turn start, and an `npct_ultra`
 * Monstrosity takes two turns a round, so without it the second turn would grant again. The grant
 * survives only because `driveActivation` (`referee/refereeCommand.ts`) runs the per-turn resets
 * before the turn-start triggers. The fixture's `frequency: "1/round"` freezes onto the minted row,
 * which has no body to activate, so this cap is the one that works.
 *
 * Fully mechanized, so no advisory. Optional mutation: it fields only via `optionalFeatureIds`.
 *
 * Open vocabulary demand: `passive_grant_row_disposition` (cosmetic). The fixture's `actions[0]`
 * mints a granted affordance row that this entry gives no `kind: "action"` body, so the action bar
 * shows Swift as a "GM adjudicates" row even though the free Boost is already granted. Wanted: a
 * way to mark a minted row as satisfied by a passive clause. `npcf_hunker_down_assault` and
 * `npcf_rebound_ronin` raise the same demand.
 */
export default {
  id: "npcf_swift_monstrosity",
  effects: [
    onStartTurn([{ op: "grant_free_action_use", verb: "boost" }, { op: "grant_action_allowance", actionId: "boost" }], {
      consumeResourceOnApply: { key: "npcf_swift_monstrosity", max: 1 },
    }),
  ],
} satisfies OverlayEntry;
