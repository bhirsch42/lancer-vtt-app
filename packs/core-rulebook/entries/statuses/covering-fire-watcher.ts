import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Covering Fire Watcher: not a RAW status. `t_heavy_gunner:1` plants it on the caster, beside the
 * `Covering Fire Mark` on the target and with the same expiry, for the clause's last half: "...and
 * it immediately ends if your target damages you." It is a separate status because this half fires
 * off the caster's damage and the mark's half off the mover's move; one status can't be gathered
 * off both combatants.
 *
 * One automatic damage clause (RAW's "immediately ends" is not a choice), gated on the attacker
 * carrying a Covering Fire Mark sourced from this watcher's own source (`has_status` with `source: "carrier"`),
 * so two Heavy Gunners never clear each other's marks. That predicate reads the per-handler
 * `carrierSource` that `compileAutomaticOutcome` (`reactionRegistry.ts`) threads; without it the
 * clause would never fire.
 *
 * Both `remove_status_from_source` atoms scope by the watcher's carrier (the caster) as source, so
 * one firing clears the mark on the mover and the watcher on the caster.
 */
const clearedByDamage = ["Covering Fire Mark", "Covering Fire Watcher"];

export default {
  id: "Covering Fire Watcher",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      condition: { op: "has_status", status: "Covering Fire Mark", who: "attacker", source: "carrier" },
      effect: clearedByDamage.map((status) => ({ op: "remove_status_from_source" as const, status })),
    },
  ],
} satisfies OverlayEntry;
