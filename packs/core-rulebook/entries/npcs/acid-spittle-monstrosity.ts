import { onHit, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Acid Spittle (Monstrosity, optional mutation, Weapon), Core p.325: "Acid Spittle — Main Cannon,
 * +1/+2/+3 | [Range 10][3/4/5 energy] — [rules text omitted]
 * ."
 *
 * One on-hit rider. The to-hit, damage and range freeze into the weapon profile at spawn, so the
 * entry carries only the rider; the compendium's own `on_hit.add_status` is inert display data.
 * The carrier is the frozen weapon (`base.weapons`, gathered off `overlay[weapon.id]` when it
 * fires), never `npcFeatureEffectIds`.
 *
 * `hit: true`, not `crit: true`: a crit is also a hit, and a plain NPC can't crit (`base.noCrits`),
 * so a crit gate would never fire without a Veteran/Ultra template. The expiry's `who: "target"`
 * ends it at the end of the target's next turn, not the Monstrosity's.
 */
export default {
  id: "npcf_acid_spittle_monstrosity",
  effects: [onHit([status("Shredded").add("target", { kind: "turn", edge: "end", who: "target" })])],
} satisfies OverlayEntry;
