import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * HA Blackwall System (Aegis, optional System, Limited 1, Full Action), Core p.287: "[rules text omitted]
 *
 *
 *
 *
 *
 *
 * ."
 *
 * Advisory-only by necessity. Two action clauses match the feature's two compendium `actions[]`
 * rows: `:0` (Generate, full) carries the wall and blinkspace advisories, `:1` (Dismiss, quick) the
 * end-of-wall one. The composite `<id>:<index>` addresses one clause each; the bare id fires both,
 * so the split is load-bearing. Without this entry either row is refused outright.
 *
 * No `deploy_object` is authored because it could never place: `legalDirectedDeployCells`
 * (`packages/rules/src/encounter/deploy.ts`) requires every section to be adjacent to the deployer
 * and to the previous section, capping a Size-1 deployer at 8 sections, so a RAW `sectionCount:
 * 10` has zero legal cells (the entry test re-measures this). `create_area` offers only a
 * soft-cover disk.
 *
 * `limitedUses: { max: 1 }` sits on Generate only, and `spawnNpc` reads it to cap Generate alone:
 * the feature's `tg_limited 1` would otherwise cap both actions on one pool, and Dismiss ending the
 * wall would be refused once the charge is spent.
 *
 * Open vocabulary demands: `line_deploy_at_range` (a Line N placed within Range M),
 * `deployed_group_transit_trigger` (start turn in / enter a deployed group's footprint; Defense
 * Net wants the same), `remove_from_play_until` (suspend a live combatant and restore it later).
 */
export default {
  id: "npcf_ha_blackwall_system_aegis",
  effects: [
    {
      kind: "action",
      activation: "full",
      limitedUses: {
        max: 1,
      },
      effect: [
        {
          op: "advisory",
          message: "HA BLACKWALL SYSTEM — the wall is NOT placed by the engine; put it on the map by hand. RAW (Core p.287): a pitch-black wall of blinkspace 5 spaces high covering a Line 10 area starting within Range 5, all spaces free; it blocks line of sight, effects and attacks, and provides hard cover. No `deploy_object` clause is authored because one could NEVER fire: `deploy_object`'s placement wall (`legalDirectedDeployCells`/`checkDirectedDeployPlacement`) requires EVERY section to be adjacent to the deployer AND to the previous section, which caps a Size-1 deployer at its 8-cell neighbour ring and forbids any section out at Range 5 — measured: a 10-section deploy has ZERO legal first picks. Place 10 chain-adjacent Size-1 hard-cover, sight-blocking sections with the terrain-objects tool instead (demand line_deploy_at_range).",
        },
        {
          op: "advisory",
          message: "BLACKWALL / BLINKSPACE — adjudicate by hand: every character that starts its turn in the wall, or enters it on its turn, rolls 1d6; on a 4+ it is removed from play until the end of its next turn, when it reappears in a free space of its choice within Range 10 of the wall (if no space is free, it returns when one becomes free). Neither half is engine-modelled — nothing fires when a character starts its turn in, or enters, a deployed object group's footprint, and no atom removes a combatant from play and restores it later (demands deployed_group_transit_trigger, remove_from_play_until).",
        },
      ],
    },
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "advisory",
          message: "BLACKWALL ENDED — by hand: remove the wall's terrain sections from the map, and every character still in blinkspace reappears NOW (RAW p.287: \"When it ends, characters remaining in blinkspace reappear\"). The wall also ends when the Aegis is destroyed, which nothing watches for either — see the Generate Blackwall advisories for the two demands behind this.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
