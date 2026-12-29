import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Drain Systems (Specter, optional Tech, Full Tech, +2/+4/+6), Core p.315: "[rules text omitted]
 *
 *
 * ."
 *
 * A real tech attack (`npc-gaps` 2.14): the fixture nests `attack: "tech"` in its `add_status`,
 * which `isTechAttackAction` reads, so the row routes `"attack"` as a Full Tech. On a hit one
 * `onHit` clause lands Stunned `until_removed` and an advisory.
 *
 * Not automated: the end condition, a character other than the Specter starting its turn adjacent
 * to the target or moving adjacent to it. Also GM-checked: "adjacent" (the tech-attack range wall is
 * Sensors). Open demand: `status_ends_on_other_adjacent`.
 */
export default {
  id: "npcf_drain_systems_specter",
  effects: [
    onHit(
      [
        { op: "add_status", status: "Stunned", target: "target", until: { kind: "until_removed" } },
        {
          op: "advisory",
          message: "DRAIN SYSTEMS: the target is Stunned until a character other than the Specter starts its turn adjacent to it or moves adjacent to it. Remove STUNNED by hand then (demand: status_ends_on_other_adjacent). RAW targets an ADJACENT character only.",
        },
      ],
      { match: { actionId: "npcf_drain_systems_specter:0" } },
    ),
  ],
} satisfies OverlayEntry;
