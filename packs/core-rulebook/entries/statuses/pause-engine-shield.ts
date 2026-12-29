import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Pause Engine Shield: not a RAW status. `npcf_pause_engine_bastion` (the Bastion's "Pause" Engine,
 * Core p.292) plants it on the Bastion itself: "…[rules text omitted]
 *
 *
 * ."
 *
 * `damage_and_effects`, not `all`: `all` would add the movement and targeting immunity RAW doesn't
 * grant (`decisions/0126`). The ally half is advisory: no atom can name an ally chosen at resolve
 * time.
 *
 * The status-borne shape is the fiction (the Bastion gains and loses the shield on a turn cadence),
 * not a reachability workaround: a system-carried immunity would fold too (`seed.ts`'s immunity
 * read-sites all use the wide gather).
 *
 * The Stun rides the shield's own loss (the Stay of Execution shape): the shield expires at the
 * start of the Bastion's next turn, and the referee fires turn-start losses after that expiry, so
 * the immunity is already gone and can't block the Stun. A plain `turn/start` trigger can't work:
 * the shield is gone before turn-start triggers gather.
 *
 * RAW's "they become STUNNED" is read as covering the Bastion; the ally's Stun sits in the
 * advisory with the rest of the unauthored ally half.
 */
export default {
  id: "Pause Engine Shield",
  effects: [
    modifier({
      advisory:
        "Pause Engine: RAW also shields ONE adjacent allied character (who loses it on breaking adjacency, and is Stunned at the start of the Bastion's next turn) — not authored, no atom can name a resolve-time chosen ally; apply by GM ruling",
      immunity: [{ kind: "damage_and_effects" }],
    }),
    {
      kind: "triggered",
      on: "status",
      match: { family: "status", change: "lost", reason: "expired" },
      effect: [status("Stunned").add("self", { kind: "turn", edge: "start", who: "target" })],
    },
  ],
} satisfies OverlayEntry;
