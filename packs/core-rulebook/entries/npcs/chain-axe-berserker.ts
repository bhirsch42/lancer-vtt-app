import { onAttack, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Chain Axe (Berserker, Weapon), Core p.293: "Heavy Melee, +1/+2/+3 | [1][7/9/11] — [rules text omitted]
 *  turn."
 *
 * One attack-triggered rider: on a crit, Shredded on the target until the end of the TARGET's
 * next turn (`who: "target"` is load-bearing; the entry test expires it at each side's turn end).
 * The compendium item's own `on_crit.add_status` is inert display data; this clause is what makes
 * the rider real.
 *
 * A plain Berserker never crits, and that is RAW (Core p.281): `spawnNpc` sets `base.noCrits`
 * unless a Veteran or Ultra template is applied (`spawn/npc.ts`), so the rider fires only for
 * those. The flat 7/9/11 kinetic still lands beside it; `decisions/0172` isn't engaged, since
 * there's no damage die for an NPC crit to double.
 *
 * Reachability: a Weapon-typed feature rides `base.weapons` (instance `npc:0`), not
 * `npcFeatureEffectIds` or `equippedSystems`; the attack path gathers it off the firing weapon's
 * base id. So only `on: "attack"` clauses reach it: a Weapon-typed `npcf_*` clause on
 * `turn`/`round`/`save` would lint clean and never fire.
 */
export default {
  id: "npcf_chain_axe_berserker",
  effects: [onAttack({ crit: true }, [status("Shredded").add("target", { kind: "turn", edge: "end", who: "target" })])],
} satisfies OverlayEntry;
