import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Lotus Projector (`ms_lotus_projector`, Swallowtail LL1, tag `tg_invisible`): "This scout drone can
 * be deployed to a space within Sensors and line of sight, where it emits a Burst 2 field … You can
 * recall and redeploy your scout drone as a quick action." The deployable: a Size ½ Drone with 5 HP,
 * 10 Evasion and 10 E-Defense (lancer-data).
 *
 * One Quick `action` clause, the Hive Drone's toggle (`object_group_deployed` with `live`):
 * - home: `deploy_object` places a `kind: "drone"` within Sensors and line of sight. RAW says "a
 *   space", read as a free one because the drone occupies it. The system's `tg_invisible` ("This
 *   unit is Invisible") deploys on the drone as an `Invisible` status.
 * - out: Recall (`recall_object`) or Redeploy (`redeploy_object`, a board-cell pick).
 *
 * The field is the drone's `aura`, a Burst 2 that moves with it:
 * - "Hostile characters cannot Hide in the area" is the `deny_hide` facet (the Hide action's gate).
 * - "Hostile characters can't benefit from being Invisible while in the affected area" is
 *   `deny_invisible` (the attack's miss-chance fold).
 *
 * A destroyed drone destroys this system until it is repaired (`droneDestruction.ts`).
 *
 * Two `on:"aura"` clauses (`decisions/0201`), `self` = the deployer, `target` = a hostile in the field:
 * - "You know the current location, HP, Evasion, E-Defense, and Heat of all characters within the
 *   affected area" raises the hostile's disclosure to `full` (`reveal`, raise-only) when the field
 *   lands on it, when it enters, and at its turn start. Allies are already known. Disclosure stays
 *   raised after the hostile leaves; nothing re-masks a stat block once seen.
 * - "if they end their turn in the affected area they cease to be Hidden" removes Hidden at its turn
 *   end. The Hide refusal stays the `deny_hide` facet.
 */
export default {
  id: "ms_lotus_projector",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: { op: "object_group_deployed", who: "self", groupId: "lotus_projector", live: true },
          then: [
            {
              op: "choose",
              prompt: "ms_lotus_projector",
              options: [
                { id: "recall", label: "Recall the scout drone", effect: [{ op: "recall_object", groupId: "lotus_projector" }] },
                { id: "redeploy", label: "Redeploy it to a different space", effect: [{ op: "redeploy_object", groupId: "lotus_projector", placement: "sensors" }] },
              ],
            },
          ],
          else: [
            {
              op: "deploy_object",
              kind: "drone",
              placement: "sensors",
              name: "Lotus Projector",
              groupId: "lotus_projector",
              sectionCount: 1,
              size: 0.5,
              evasion: 10,
              edef: 10,
              aura: { radius: 2, facets: ["deny_hide", "deny_invisible"] },
              statuses: ["Invisible"],
            },
          ],
        },
      ],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: ["arrive", "enter", "turn_start"] },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "reveal", level: "full", target: "target" }],
    },
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: "turn_end" },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "remove_status", status: "Hidden", target: "target" }],
    },
  ],
} satisfies OverlayEntry;
