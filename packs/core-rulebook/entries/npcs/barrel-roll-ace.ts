import { status, turnEnd, type EffectAtom, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Barrel Roll (Ace, base Reaction, Recharge 5+), Core p.295. [rules text omitted]
 * : "[rules text omitted]
 * ."
 *
 * Chaff Launchers (`npcf_chaff_launchers_ace`, optional [rules text omitted]
 *
 * ." It has no clause of its own; this entry reads it by id
 * (`has_effect_id`, the carrier's frozen `npcFeatureEffectIds`), so it is authored as `effects: []`
 * beside this file.
 *
 * Two optional hit-side clauses on the attack outcome (`compileHitOffers`,
 * `toHitReactionRegistry.ts`), both `causesMiss` (accepting turns the hit into a miss before the
 * hit/miss branch, so no damage, no on-hit riders):
 *   - the ordinary attack (`tech: false`);
 *   - a tech attack, only while the Ace carries Chaff Launchers.
 * On accept the effect flies the Ace 6 spaces toward a chosen cell (`as: "flying"`, never
 * `provokesReactions`, and the walk ignores engagement), then, with Chaff Launchers, plants Soft
 * Cover until the end of the Ace's next turn. The offer is routed to the Ace, spends its reaction,
 * and discharges the `:0` Recharge 5+ record (skipped while discharged); the start-of-turn recharge
 * roll clears it.
 */
const chaff = { op: "has_effect_id", who: "self", id: "npcf_chaff_launchers_ace" } as const;

const roll: EffectAtom[] = [
  { op: "move_self_toward_target", dist: 6, toward: "chosen", upTo: true, as: "flying" },
  { op: "if", cond: chaff, then: [status("Soft Cover").add("self", turnEnd("target"))] },
];

export default {
  id: "npcf_barrel_roll_ace",
  effects: [
    { kind: "triggered", name: "Barrel Roll", on: "attack", match: { family: "attack", hit: true, tech: false }, optional: true, causesMiss: true, effect: roll },
    {
      kind: "triggered",
      name: "Barrel Roll",
      on: "attack",
      match: { family: "attack", hit: true, tech: true },
      condition: chaff,
      optional: true,
      causesMiss: true,
      effect: roll,
    },
  ],
} satisfies OverlayEntry;
