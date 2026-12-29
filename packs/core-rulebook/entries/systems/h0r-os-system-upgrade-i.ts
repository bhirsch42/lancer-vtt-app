import { cap, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * H0R_OS System Upgrade I (`ms_h0r_os_system_upgrade_i`), two Invade options.
 *
 * PUPPET SYSTEM: "Your target moves its maximum Speed in a direction of your choice. They can be
 * moved into hazardous areas and other obstacles, but are still affected by difficult terrain,
 * obstructions, and so on. This movement is involuntary, but provokes reactions and Engagement as
 * normal and doesn't count as Knockback, pushing, or pulling." (Ruling 9.) The invader answers the
 * direction halt on the board; the target walks its Speed along that heading as a move
 * (`asMove`): difficult terrain costs, an obstruction stops it, engagement ends it, and the
 * referee runs the move checkpoint (Overwatch) and the move hazards. `involuntary`: immunity to
 * involuntary movement (Stasis) stops it, Heavy Frame's push immunity doesn't, and Banish's
 * "voluntarily move" ignores it.
 *
 * EJECT POWER CORES: "Your target becomes Jammed until the end of their next turn ... Characters
 * adjacent to your target take 2 energy damage. This can only be used 1/scene on each character."
 * (Ruling 7.) The 1/scene cap is per invader per target: a per-target scene cap on the invader
 * (`event-engine-costs` 6.3), spent when the option runs and not offered once spent on that target.
 * "Characters adjacent" is everyone adjacent, the invader included. Adjacency is a Burst 1 around
 * the target's anchor, the `for_each` precedent, so it is exact for a Size 1 target only.
 */
const used = cap({ key: "eject_power_cores", max: 1, per: "scene" }, "target");

export default {
  id: "ms_h0r_os_system_upgrade_i",
  effects: [
    {
      kind: "invade_option",
      key: "puppet_system",
      label: "Puppet System",
      effect: [
        {
          op: "move_self_toward_target",
          who: "target",
          dist: { stat: "speed", who: "target" },
          toward: "chosen",
          chooser: "self",
          asMove: true,
          involuntary: true,
          provokesReactions: true,
        },
      ],
    },
    {
      kind: "invade_option",
      key: "eject_power_cores",
      label: "Eject Power Cores",
      when: used.open,
      effect: [
        used.use,
        status("Jammed").add("target", turnEnd("target")),
        {
          op: "for_each",
          in: { shape: "disk", size: 1, origin: "target", select: "character", exclude_origin: true },
          as: "target",
          effect: [{ op: "damage", target: "target", amount: 2, dtype: "energy" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
