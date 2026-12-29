import { and, not, onEndTurn, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Regenerator (Monstrosity, Trait, optional), Core p.325: "[rules text omitted]
 *
 * ." (Not the identically-named Exotic template feature, a separate entry.)
 *
 * Two clauses:
 * - On taking energy damage that survives mitigation (`match: { dtype: "energy", dealt: true }`,
 *   `npc-gaps` 2.6), the Monstrosity gains {@link REGENERATOR_SUPPRESSED} until the end of the round.
 *   The damage family reaches it from an attack's settled-damage pass and from every non-attack
 *   emitter's bus fire (burn, a mine, GM damage, …).
 * - At its own turn end, unless suppressed, it heals `maxHp × 0.25`, read live at interpret time and
 *   rounded up (`resolveMagnitude`, Golden Rule II), so 4 at T1 and 5 at T3. It is gated on the
 *   carrier being alive: `hp > 0` and not `Destroyed`, the two facts `isAble` reads, since structure
 *   damage refills HP and a destroyed unit can sit above 0. The turn-end trigger fires after burn
 *   and the other end-of-turn hooks, so a Monstrosity that burns to death does not regenerate.
 *
 * Not seen: heat a Biological target takes as energy damage (`heatAsEnergyDamage`), which fires no
 * damage-family clause (`resolveDamageTrigger`'s site audit excludes it).
 */
export const REGENERATOR_SUPPRESSED = "Regenerator Suppressed";

export default {
  id: "npcf_regenerator_monstrosity",
  effects: [
    onEndTurn([{ op: "heal", target: "self", amount: { stat: "maxHp", who: "self", mult: 0.25 } }], {
      when: and({ op: "stat", who: "self", stat: "hp", cmp: ">", value: 0 }, not(status("Destroyed").isOn()), not(status(REGENERATOR_SUPPRESSED).isOn())),
    }),
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", dtype: "energy", dealt: true },
      effect: [status(REGENERATOR_SUPPRESSED).add("self", { kind: "end_of_round" })],
    },
  ],
} satisfies OverlayEntry;
