import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Avalanche Charge (Berserker, Trait, Recharge 5+, Quick Action), Core p.293: "[rules text omitted]
 *
 * ."
 *
 * One action clause, `npcf_charge_cataphract`'s move plus a random forced attack. The spawn mints
 * the granted affordance `npcf_avalanche_charge_berserker:0` with `recharge: 5`
 * (`decisions/0176`), and `gatherActions` binds it to this clause; the compendium action carries
 * only a `detail` string.
 * - "Ignoring reactions and engagement" needs no atom: the charge is a `forced_move`, which never
 *   checks engagement or reactions. No `Disengaged` is planted; it would over-grant for the rest of
 *   the turn, where RAW scopes the exemption to this move.
 * - `move_self_toward_target` walks the Berserker's own `base.speed` in a GM-chosen direction
 *   ("in a straight line"). `upTo` is inert when `toward` is `"chosen"`.
 * - `choose_random` draws one character (side-blind, self excluded) adjacent to the LANDING cell,
 *   and `forced_attack` queues a real nested Chain Axe attack against it (to-hit, damage, the
 *   crit-Shredded rider). `origin: "site"` is load-bearing: the move stamps its endpoint into
 *   `ctx.site`, while `origin: "self"` would read the frozen pre-charge position and pick from
 *   the wrong cell. `targetingFromOverlay` (`actionRegistry.ts`) still reads this body as
 *   direction-first (`"self"`) because a move precedes the pick.
 *
 * `activation: "quick"` isn't enforced; action economy is advisory. Juggernaut (optional, Core
 * p.293) modifies this feature with HULL saves for every character adjacent to the charge path;
 * that isn't authorable (no path-adjacency selector; `passed_through` unions the crossed
 * characters, not cells beside the path), so a GM resolves those saves by hand.
 *
 * Open vocabulary demand: `path_and_landing_adjacency_area` (Juggernaut).
 */
export default {
  id: "npcf_avalanche_charge_berserker",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "move_self_toward_target",
          dist: { stat: "speed" },
          toward: "chosen",
          upTo: true,
        },
        {
          op: "choose_random",
          in: { shape: "disk", size: 1, origin: "site", select: "character" },
          as: "target",
          effect: [{ op: "forced_attack", weapon: "npcf_chain_axe_berserker" }],
        },
      ],
    },
  ],
} satisfies OverlayEntry;
