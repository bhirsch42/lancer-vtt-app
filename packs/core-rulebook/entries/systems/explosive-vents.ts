import type { EffectAtom, OverlayEntry } from "@lancer-vtt/rules";

/** The vents' Burst 1: every other character in it takes 2 heat and 2 burn. */
const vent: EffectAtom[] = [
  {
    op: "for_each",
    as: "target",
    in: { shape: "disk", size: 1, origin: "self", select: "character", exclude_origin: true },
    effect: [
      { op: "add_heat", amount: 2, target: "target" },
      { op: "damage", amount: 2, dtype: "burn", target: "target" },
    ],
  },
];
const oncePerRound = { key: "ms_explosive_vents", max: 1 } as const;

/**
 * Explosive Vents (`ms_explosive_vents`, 1/round): "When you clear all heat or take stress, your
 * mech's cooling vents open and unleash a burst 1 explosion. Characters within the affected area take
 * 2 heat and 2 burn."
 *
 * Two clauses on the referee's track observer (`referee/trackObserver.ts`): taking Stress
 * (`track_damage`, `track: "stress"`) and heat going to 0 (`heat`, `cleared: true`). They share one
 * 1/round cap, so an overheat that takes stress and clears heat vents once. Each other character in
 * Burst 1 takes 2 heat and 2 burn (the burn dealt and marked); the mech itself is not caught.
 */
export default {
  id: "ms_explosive_vents",
  effects: [
    { kind: "triggered", on: "track_damage", match: { family: "track_damage", track: "stress" }, consumeResourceOnApply: oncePerRound, effect: vent },
    { kind: "triggered", on: "heat", match: { family: "heat", cleared: true }, consumeResourceOnApply: oncePerRound, effect: vent },
  ],
} satisfies OverlayEntry;
