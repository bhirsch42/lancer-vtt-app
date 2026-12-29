import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Aggression (Berserker, Trait), Core p.293: "[rules text omitted]
 *
 * ."
 *
 * A non-optional `on: "damage"` clause (RAW says *must*, and a Trait never mints a prompt or spends
 * a reaction; `optional` is absent, not `false`) with `match: { family: "damage", dealt: true }`:
 * it runs in the settled-damage pass, so a hit Armor or Resistance reduces to 0 doesn't trigger it
 * ("after *taking* damage"). `choose_random` draws one character adjacent to the Berserker
 * (side-blind, self excluded) and `forced_attack` queues a real nested Chain Axe attack against
 * it: to-hit, damage and the Chain Axe's crit-Shredded rider, folded into the same resolution by
 * the referee (`referee/forcedAttacks.ts`). `ranged` is deliberately absent: any damage triggers it.
 *
 * "For the first time each round" is a round cap (`consumeResourceOnApply`, `event-engine-costs`
 * 6.2): the clause fires once a round, and the use is spent when it fires, so it burns even when
 * nobody is adjacent (RAW keys the cap on taking damage); the empty pick is a no-op with a warning.
 * The settled-damage pass (`gatherSettledDamageOutcome`, `reactionRegistry.ts`) checks and spends
 * it like the non-attack fire (`resolveDamageTrigger`) does (BC-012). The feature's row shows
 * "1/ROUND · SPENT" once it has fired (D12); no marker status is planted.
 *
 * Envelope. Attack damage fires it during sequenced combat only (`gatherSettledDamageOutcome` and
 * `gatherReaction` early-return outside an acting turn). Non-attack damage (burn, dangerous
 * terrain, mines, bulldoze, GM damage; meltdown and Jockey share the wiring, untested) fires it
 * through `resolveDamageTrigger` (`resolve/triggers.ts`) on the same `dealt` gate. Sniper's Mark's
 * structure substitution and Reliable damage on a miss don't reach the bus, so they fire nothing.
 *
 * Vocabulary demand `resource_cap_at_damage_window` closed by BC-012 (`event-engine-costs` 1.5).
 */
export default {
  id: "npcf_aggression_berserker",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", dealt: true },
      consumeResourceOnApply: { key: "aggression", max: 1 },
      effect: [
        {
          op: "choose_random",
          in: { shape: "disk", size: 1, origin: "self", select: "character" },
          as: "target",
          effect: [{ op: "forced_attack", weapon: "npcf_chain_axe_berserker" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
