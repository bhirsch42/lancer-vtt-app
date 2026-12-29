/**
 * The plain-data hand-off from the animator (`pixiAnimator.ts`, which knows tokens and anchors) to
 * the board renderer (`pixiCombatBoard.ts`, which draws): an attack's travel and one target's
 * outcome, resolved to world-px points (`attack-animations` Phase 3). They ride the same React
 * queue-bridge as every other VFX item, so they stay JSON-shaped.
 */
import type { AttackFx } from "@lancer-vtt/domain";
import type { AttackOutcome } from "./presentationDirector";

/** A point in board world px. */
export type FxPoint = { x: number; y: number };

/** A unit on the board: its id, its centre in world px and its half-width (`r`). */
export type FxUnit = FxPoint & { id: string; r: number };

/** One attack's travel: from the attacker toward `to`, at every target, in the family `fx` names. */
export type AttackTravelItem = {
  fx: AttackFx;
  attacker: FxUnit;
  /** Where the shot is aimed: the target's centre, or an area attack's template anchor. */
  to: FxPoint;
  targets: FxUnit[];
  /** The page asks for reduced motion: one short, still flash instead of the travel. */
  reduced: boolean;
};

/** One target's outcome, or an area attack's `land` (a Blast's detonation at `at`). */
export type AttackOutcomeItem = {
  fx: AttackFx;
  outcome: AttackOutcome | "land";
  attacker: FxUnit;
  /** The target hit or missed, or for `land` the template anchor (its id is `""`). */
  at: FxUnit;
  /** A target caught in an area template: a short burst rather than the family's own impact. */
  area: boolean;
  reduced: boolean;
};
