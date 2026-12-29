import { onStartTurn, status, type EffectAtom, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Everest core system Hyperspec Fuel Injector, Power Up's rider (`everest_hyperspec_fuel_injector_boost`,
 * the core system's `active_actions[0]`): "additionally, 1/turn, you can Boost as a free action."
 *
 * A RAW free action is both a zero cost and an exemption from the once-per-turn wall (Core p.60,
 * p.62), so the grant is two atoms: `grant_free_action_use{verb:"boost"}` (the cost earmark) and
 * `grant_action_allowance{actionId:"boost"}` (the bonus use). `verb` names a RAW verb, not a
 * ledger id (`decisions/0119` §3); Boost is the one verb where the two coincide.
 *
 * The cadence is automatic, so this is a turn-start trigger while the carrier holds Power Up, not a
 * pressable row (a row would put a second BOOST affordance on the bar). `driveActivation`
 * (`packages/rules/src/encounter/referee/refereeCommand.ts`) sweeps last turn's earmark before
 * turn-start triggers fire, so exactly one free Boost is held per turn. The frozen 1/turn cap on
 * this id is inert: nothing activates it.
 *
 * A turn-start trigger misses the turn Power Up is activated on, so `everest_hyperspec_fuel_injector`
 * grants the same pair on activation; its doc explains the guard that keeps the two from stacking.
 */
export const powerUp = status("Power Up");

/** One free Boost this turn: the cost earmark plus the bonus use. */
export const freeBoost: EffectAtom[] = [
  { op: "grant_free_action_use", verb: "boost" },
  { op: "grant_action_allowance", actionId: "boost" },
];

export default {
  id: "everest_hyperspec_fuel_injector_boost",
  effects: [onStartTurn(freeBoost, { when: powerUp.isOn() })],
} satisfies OverlayEntry;
