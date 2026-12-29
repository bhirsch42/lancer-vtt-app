import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hardlight Cover System (Aegis, optional System, Deployable, Recharge 5+, Shield, Quick Action),
 * Core p.287: "As a quick action, [rules text omitted]
 *
 * ."
 *
 * One quick action: `deploy_object` places 3 player-picked, chain-adjacent Size-1 hard-cover
 * sections at the DEPLOYABLE tag's defaults (10 HP and 5 Evasion per Size, Core p.106, which
 * `spawnObject`'s defaults already match), plus an advisory naming the gaps. A re-activation while
 * the wall stands is `interpretDeployObject`'s idempotent no-op. The chain rule doesn't enforce
 * collinearity, so a player can bend the wall; that widens RAW's Line 3 rather than narrowing it.
 *
 * No recall, deliberately: the print never ends the wall (HA Blackwall, in the same column, does),
 * the v3 fixture's deployable has no `recall`/`redeploy` key, and `tg_deployable` has no recall
 * sentence (`tg_drone` does). Jericho's deployable cover earns its recall toggle from its own
 * printed line; this one doesn't. The entry test pins the absence.
 *
 * Advisory, not automated: the wall's immunity (the fixture's `deployables[0].add_resist` states it,
 * but no engine code reads it) and the Resistance for covered characters. Recharge 5+ is enforced:
 * `spawnNpc` freezes the deploy affordance `:0` off `deployables[0]` with the feature's
 * `tg_recharge` (`npc-gaps` 1.2).
 *
 * Open vocabulary demands: `deployed_object_immunity`, `cover_conditioned_aoe_resistance`.
 */
export default {
  id: "npcf_hardlight_cover_system_aegis",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          kind: "deployable",
          op: "deploy_object",
          name: "Hardlight Wall",
          groupId: "hardlight_wall",
          objectProfile: {
            blocksMovement: true,
            blocksSight: true,
            cover: "hard",
          },
          sectionCount: 3,
        },
        {
          op: "advisory",
          message: "HARDLIGHT COVER SYSTEM: the wall is modelled ONLY as 3 chain-adjacent Size-1 hard-cover sections (10 HP / 5 Evasion each), and once deployed it STAYS deployed — RAW gives this wall no pick-up and no recall (contrast HA Blackwall two entries below it, which \"lasts until the Aegis ends it as a quick action\", and the Jericho cover, whose print says sections \"can be picked up again as a full action\"), so re-activating this system deploys nothing and a GM who wants the wall gone removes the sections by hand. Two printed halves are NOT automated — (1) \"the wall is immune to damage and effects\": deploy_object has no immunity field, so these sections can be shot, Impaired, and destroyed like any object — rule them immune by hand (demand deployed_object_immunity); (2) \"characters that receive this cover gain RESISTANCE to damage from Line, Blast, Burst, and Cone attacks\": no cover-conditioned AoE-Resistance mechanism exists — halve that damage by hand (demand cover_conditioned_aoe_resistance).",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
