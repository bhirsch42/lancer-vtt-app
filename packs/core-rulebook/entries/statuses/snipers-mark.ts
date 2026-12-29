import { and, modifier, not, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Sniper's Mark: the RAW status the Sniper's SNIPER'S MARK (Core p.309) plants,
 * `until_removed` (`npcf_snipers_mark_sniper` authors only the grant). "[rules text omitted]
 *
 *
 * ."
 *
 * The substitution lives here, not on the feature: `substituteStructureDamage` is a target-side
 * facet, gathered off the marked combatant's statuses. Cover and weapon identity are event facts,
 * so they go in `match` (`decisions/0112`); `cover: "none"` is a positive match on a settled degree,
 * not an absence check. `actionId` is the AMR's compendium weapon id, which `deriveAttackFacts`
 * sets for a weapon attack (not the frozen `npc:0` key); it keeps the Sniper's other weapons, and
 * everyone else's, ordinary. Prone is state, so it stays a `condition`, with `who: "target"`
 * explicit: the attack fold binds `self` to the attacker.
 *
 * The mark is tied to its own Sniper: `has_status { who: "target", source: { actor: "attacker" } }`
 * checks that the target's `Sniper's Mark` instance was planted by the firing attacker, so a second
 * Sniper's AMR deals ordinary damage against a mark the first Sniper placed. (`source: "carrier"`
 * reads a `carrierSource` the modifier fold never threads, and `source: { id }` compares a literal
 * string, so neither can express this.)
 *
 * The free Drop Prone is the marked combatant's own action (`lvtt encounter activate <marked>
 * "Sniper's Mark#Drop Prone"`), a "Drop Prone" row on its bar through `enumerateActions`' status vector. "On
 * your turn" is not gated. Prone is `until_removed` like every Prone grant; standing up removes it.
 */
export default {
  id: "Sniper's Mark",
  effects: [
    modifier(
      { substituteStructureDamage: true },
      {
        match: { actionId: "npcf_anti_materiel_rifle_sniper", cover: "none" },
        when: and(not(status("Prone").isOn("target")), {
          op: "has_status",
          who: "target",
          status: "Sniper's Mark",
          source: { actor: "attacker" },
        }),
      },
    ),
    { kind: "action", activation: "free", name: "Drop Prone", effect: [status("Prone").add("self", UNTIL_REMOVED)] },
  ],
} satisfies OverlayEntry;
