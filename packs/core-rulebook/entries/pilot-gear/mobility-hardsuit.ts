import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Mobility Hardsuit (armor): "These hardsuits have integrated flight systems, allowing pilots to
 * fly when they move or Boost. Flying pilots must end their turn on the ground (or another
 * surface) or begin falling." Stat block: evasion 10, E-Defense 10, speed 5 (replace), folded at
 * construction (`compute.ts`, pinned by `compute.test.ts`).
 *
 * RAW says "allowing", so both arms ask before the pilot flies; neither is a silent "does".
 * - **"Fly when they move"** is a free action on the pilot's bar (`pg_mobility_hardsuit:0`): click
 *   Fly, then drag. The compendium record has no `actions[]`, so the row comes from the
 *   enumerate-time overlay mint, which walks pilot gear (`move-family-opt-in-surface` Phase 2).
 *   Only an on-foot pilot carries `base.pilotGearEffectIds`, so a mech never sees the row.
 * - **"Or Boost"** is an opt-in clause on the Boost action, the same shape as
 *   `ms_rapid_burst_jump_jet_system`, answered on the Boost card or a dragged Boost's drop card.
 *
 * **Both last `this_turn`.** RAW's rider grounds a pilot at the end of its turn, and in 2D falling
 * is losing Flying. A turn-end expiry would be wrong: the first-turn punt (`durationBus.ts`) skips
 * the turn the status was applied on, so a pilot who flew on turn 1 would stay Flying through every
 * enemy turn until the end of turn 2. `this_turn` ends with the turn it was applied in.
 */
export default {
  id: "pg_mobility_hardsuit",
  effects: [
    {
      kind: "triggered",
      name: "mobility_hardsuit_fly",
      on: "action",
      match: { family: "action", actionId: "boost" },
      requiresOptIn: true,
      optInDefault: false,
      effect: [status("Flying").add("self", { kind: "this_turn" })],
    },
    {
      kind: "action",
      activation: "free",
      effect: [status("Flying").add("self", { kind: "this_turn" })],
    },
  ],
} satisfies OverlayEntry;
