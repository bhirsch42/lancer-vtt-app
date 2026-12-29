import { and, not, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Type-3 Projected Shield (`ms_type_3_projected_shield`), Protocol: "Nominate a character within
 * line of sight: all ranged or melee attacks that they make against you or that you make against
 * them gain +2 Difficulty until the start of your next turn." (Core p.121)
 *
 * The planting half: plants the "Projected Shield" status on the nominee with the user as
 * `partner`, until the start of the user's next turn. The status's own entry
 * (`entries/statuses/projected-shield.ts`) carries the Difficulty. Then the user takes the printed
 * 1 Heat (Self): `resolveActivate` charges no system `tg_heat_self` by itself (Blinkshield's
 * precedent).
 *
 * The action's `condition` enforces the nomination: the target must be another character (a
 * missing target falls back to the user itself) that the user has line of sight to. The system has
 * no range, so `checkActivateUnitReach` has no frozen reach to gate on; `line_of_sight` does it
 * here. An unmet condition is `gated` (`decisions/0162`): rejected by name, no Heat, no Protocol
 * spent.
 */
export default {
  id: "ms_type_3_projected_shield",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      condition: and(not({ op: "target_is", who: "self" }), { op: "line_of_sight", who: "self", relativeTo: "target" }),
      effect: [
        {
          op: "add_status",
          status: "Projected Shield",
          target: "target",
          partner: "self",
          until: {
            kind: "turn",
            edge: "start",
            who: "source",
          },
        },
        { op: "add_heat", target: "self", amount: 1 },
      ],
    },
  ],
} satisfies OverlayEntry;
