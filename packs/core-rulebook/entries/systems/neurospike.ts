import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Neurospike (`ms_neurospike`), two Invade options.
 *
 * [rules text omitted], they first take 2 heat whenever they
 * attack." The `Shrike Code` status (`statuses/shrike-code.ts`) carries the attacker-side clause.
 *
 * MIRAGE: "Choose yourself or an allied character: your systems relay blurred, illusory images over
 * their actual silhouette. Your target treats you, or the character you chose, as Invisible until
 * the end of their next turn." The pick is a board pick (`choose_from_area`, `include_self`) over
 * the invader's allies, bound as `partner` so the invaded target stays `target`. The `Mirage` status
 * lands on the pick with the invaded target as its `partner` and lasts until the end of the
 * partner's next turn (`who: "partner"`). `statuses/mirage.ts` rolls Invisible's coin for that
 * partner's attacks only (ruling 5). RAW gives the pick no range, so the disk spans any board.
 */
export default {
  id: "ms_neurospike",
  effects: [
    {
      kind: "invade_option",
      key: "shrike_code",
      label: "Shrike Code",
      effect: [status("Shrike Code").add("target", { kind: "turn", edge: "end", who: "target" })],
    },
    {
      kind: "invade_option",
      key: "mirage",
      label: "Mirage",
      effect: [
        {
          op: "choose_from_area",
          prompt: "ms_neurospike:mirage",
          in: { shape: "disk", size: 999, origin: "self", select: "ally" },
          as: "partner",
          include_self: true,
          effect: [{ op: "add_status", status: "Mirage", target: "partner", partner: "target", until: { kind: "turn", edge: "end", who: "partner" } }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
