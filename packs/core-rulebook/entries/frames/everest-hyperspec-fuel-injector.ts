import { not, type OverlayEntry } from "@lancer-vtt/rules";
import { freeBoost, powerUp } from "./everest-hyperspec-fuel-injector-boost";

/**
 * Everest core system Hyperspec Fuel Injector, Power Up (`everest_hyperspec_fuel_injector`,
 * Protocol, 1/scene): "For the rest of this scene, you gain +1 Accuracy on all attacks, checks, and
 * saves; additionally, 1/turn, you can Boost as a free action."
 *
 * Two protocol clauses, both run by the one activation:
 * - adds the Power Up status until the scene ends. The status's own entry (`entries/statuses/power-up.ts`)
 *   carries the +1 Accuracy (`attackerAccuracy` and `saveCheckBonus`).
 * - grants this turn's free Boost, which `everest_hyperspec_fuel_injector_boost`'s turn-start
 *   trigger misses on the activation turn.
 *
 * The second clause is guarded by `not(has_status self "Power Up")`, so it only fires on a turn
 * when the trigger saw no Power Up and so granted nothing. Two other guards fail. Checking the
 * earmark counter would re-grant after the player spent the free Boost. Relying on the 1/scene cap
 * misses a Power Up applied out of band (a GM `apply_status`). Clause order doesn't matter:
 * `resolveActivate` evaluates every condition against the pre-activation state.
 *
 * The id and the Core Power pool come from the core-system freeze (`coreSystemEffectEntries` and
 * `CORE_POWER_LIMITED`, `packages/rules/src/encounter/spawn/effectFreeze.ts`). The activation spends the
 * mech's 1 Core Power, which persists across encounters until a Full Repair (Core p.263); proven in
 * `backend/src/corePowerPersistence.integration.test.ts`.
 */
export default {
  id: "everest_hyperspec_fuel_injector",
  effects: [
    { kind: "action", activation: "protocol", effect: [powerUp.add("self", { kind: "scene" })] },
    { kind: "action", activation: "protocol", condition: not(powerUp.isOn()), effect: freeBoost },
  ],
} satisfies OverlayEntry;
