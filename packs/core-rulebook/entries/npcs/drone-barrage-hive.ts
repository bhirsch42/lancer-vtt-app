import { onHit, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Drone Barrage (Hive, base Tech, Quick Tech, +2/+4/+6), Core p.301: "[rules text omitted]
 *
 *
 * ."
 *
 * Tear Down's shape (`tear-down-witch.ts`): the fixture's top-level `attack: "tech"` freezes
 * `techAttackActions["npcf_drone_barrage_hive:0"]` with the feature's +2/+4/+6, and one `onHit`
 * clause gated by `match.actionId` acts on a hit, reached through the Tech feature's carrier
 * (`npcFeatureEffectIds`). On a hit the TARGET picks (`choose` with `actor: "target"`, SNOW_CRASH's
 * routing):
 *   - `status`: Immobilized and Impaired until the end of the target's next turn.
 *   - `move`: a `forced_move` of 5 toward a heading the Hive picks (`chooser: "attacker"`).
 *     Forced movement ignores engagement and provokes no reactions, and a blanket "can't be
 *     moved" immunity refuses it (`interpretForcedMove`).
 *
 * Not automated, named in an advisory on the `move` branch: "up to 5" — the walk goes the full 5
 * unless blocked, so a shorter move is placed back by hand.
 */
export default {
  id: "npcf_drone_barrage_hive",
  effects: [
    onHit(
      [
        {
          op: "choose",
          prompt: "npcf_drone_barrage_hive:choice",
          actor: "target",
          options: [
            {
              id: "status",
              label: "Become Immobilized and Impaired until the end of your next turn",
              effect: [
                { op: "add_status", status: "Immobilized", target: "target", until: { kind: "turn", edge: "end", who: "target" } },
                { op: "add_status", status: "Impaired", target: "target", until: { kind: "turn", edge: "end", who: "target" } },
              ],
            },
            {
              id: "move",
              label: "Move up to 5 spaces in a direction the Hive chooses",
              effect: [
                { op: "forced_move", target: "target", dist: 5, toward: "chosen", chooser: "attacker" },
                { op: "advisory", message: "DRONE BARRAGE: RAW moves the target up to 5 spaces; the engine moves the full 5 (or until blocked). Place it back by hand for a shorter move." },
              ],
            },
          ],
        },
      ],
      { match: { actionId: "npcf_drone_barrage_hive:0" } },
    ),
  ],
} satisfies OverlayEntry;
