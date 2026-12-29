import { not, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * EMP Pulse (`ms_emp_pulse`), Quick action: "You become Stunned until the end of your next turn and
 * all characters within burst 1 without the Biological tag must succeed on a Systems save or also
 * become Stunned until the end of their next turn. Characters other than yourself can only be
 * Stunned 1/scene by this effect."
 *
 * The self-Stun is the cost: unconditional and outside the `for_each`, so it lands even with nobody
 * adjacent. The burst is a `for_each` over every character within 1 of the activator, allies
 * included (no side carve-out in print), the activator excluded. The Biological tag is the
 * intrinsic `Biological` status spawned onto biological NPCs
 * (`packages/rules/src/encounter/spawn/npc.ts`), so the `where` filter drops them from the
 * enumeration and they draw no save. Each remaining character saves on Systems against the
 * activator's save target and is Stunned until the end of its own next turn on a fail.
 *
 * GM-driven, through an advisory on every activation: the 1/scene cap per character (the
 * activator's own Stun is exempt).
 *
 * Open vocabulary demand: `per_target_scene_use_cap` (step, shared with `ms_stasis_generator`): a
 * per-character, per-scene ledger. `consumeResourceOnApply` is one global per-round cap and
 * `limitedUses` a per-item charge, so neither fits.
 */
const stunned = status("Stunned");

export default {
  id: "ms_emp_pulse",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        stunned.add("self", turnEnd("target")),
        {
          op: "for_each",
          as: "target",
          in: {
            exclude_origin: true,
            origin: "self",
            select: "character",
            shape: "disk",
            size: 1,
            where: not(status("Biological").isOn("target")),
          },
          effect: [{ op: "force_save", actor: "target", stat: "systems", on_fail: [stunned.add("target", turnEnd("target"))] }],
        },
        {
          op: "advisory",
          message: "EMP PULSE: 'Characters other than yourself can only be Stunned 1/scene by this effect' is NOT automated — no per-target/per-scene ledger exists (demand per_target_scene_use_cap). If a character caught in this burst was already Stunned by this EMP Pulse earlier this scene, undo that character's Stunned by hand (their Systems save still rolls above). The activator's own Stun is exempt from the cap and always applies.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
