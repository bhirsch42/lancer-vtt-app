import { not, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Rampage (Monstrosity, Trait, optional mutation, Recharge 5+, Quick Action), Core p.325: "[rules text omitted]
 *
 *
 * ]."
 *
 * The action clause (the fixture's `actions[0]`, whose own damage/save fields are inert display
 * data) runs in order:
 * 1. "Ignoring reactions and engagement and moving freely through occupied spaces" is scoped to
 *    this move, so no `Trampling` or `Disengaged` is planted (either would over-grant for the rest
 *    of the turn). The walk is a `forced_move`, which never consults engagement or reactions; an
 *    occupant still stops it (the entry test pins this, demand
 *    `per_walk_occupant_passthrough_override`).
 * 2. Move up to `{stat: "speed"}` (6/7/8 by tier) toward a GM-chosen cell, RAW's straight line.
 *    `upTo` is inert with `toward: "chosen"`.
 * 3. Every character within 1 of the landing cell except the Monstrosity makes an Agility save
 *    against the Monstrosity's save target (`resolveActivate`'s default DC), taking `{tier:
 *    [4,6,8]}` kinetic (the Monstrosity's tier) on a failure. `origin: "site"` is the landing cell;
 *    `"self"` would read the frozen pre-move cell. `exclude_origin` is a no-op for a site origin,
 *    hence the `where`. `select: "character"` because RAW names no side, so allies save too.
 * 4. An advisory naming what the GM does by hand.
 *
 * Recharge 5+ is frozen by `spawnNpc` onto the affordance record, and the activate path enforces
 * it; nothing is authored for it.
 *
 * GM-driven: characters passed through or beside on the path, and the rest of a walk an occupant
 * cut short.
 *
 * Open vocabulary demands: `enumerate_movement_path_cells` (shared with
 * `npcf_avalanche_charge_berserker`'s `path_and_landing_adjacency_area`) and
 * `per_walk_occupant_passthrough_override` (e.g. `as: "trampling"` on the walk, like
 * `t_hunter:1`'s per-walk `"flying"`).
 */
export default {
  id: "npcf_rampage_monstrosity",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "chosen", upTo: true },
        {
          op: "for_each",
          as: "target",
          in: { origin: "site", select: "character", shape: "disk", size: 1, where: not({ op: "target_is", who: "self" }) },
          effect: [
            {
              op: "force_save",
              actor: "target",
              cause: "rampage",
              stat: "agility",
              on_fail: [{ op: "damage", target: "target", amount: { tier: [4, 6, 8] }, dtype: "kinetic" }],
            },
          ],
        },
        {
          op: "advisory",
          message:
            "RAMPAGE: two RAW halves are NOT automated. (1) PASS-THROUGH VICTIMS — RAW force-saves every character the Monstrosity PASSES THROUGH or ends adjacent to; only the characters adjacent to its LANDING cell are enumerated here, because nothing in the engine enumerates the cells a move swept. Roll an AGILITY save against the Monstrosity's save target BY HAND for every other character on or beside the path it just walked, and deal 4/6/8 kinetic on a failure. (2) MOVING THROUGH OCCUPIED SPACES — RAW moves freely through spaces occupied by other characters, but this walk is still stopped dead by an occupant, so a Rampage that halted short of its full SPEED must be walked the rest of the way BY HAND (it still may not END on an occupied space).",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
