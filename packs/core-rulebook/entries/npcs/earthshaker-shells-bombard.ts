import { onAttack, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Earthshaker Shells (Bombard, System, Recharge 6+, Free Action), Core p.294: "[rules text omitted]
 *
 *  ⬤[rules text omitted]
 *
 * )."
 *
 * Two clauses on the one System entry, both gathered off `base.equippedSystems`:
 *   - `:0`, the free action: loads `Earthshaker Loaded` until the end of this turn (the shell
 *     accompanies an attack this turn, it doesn't keep).
 *   - The shell, a triggered clause on a Bombard Cannon attack (`match.actionId`, an identity, not
 *     `weaponType`, so the optional Repeater Cannon never fires it) while loaded: every character
 *     in a Burst 3 around the targeted space makes a HULL save or goes Prone (`until_removed`;
 *     Prone ends by standing up). Then the marker is removed, one shell per load. No exclusions:
 *     the aimed target, allies and the Bombard itself all save, as RAW says.
 *
 * Two readings are load-bearing, and the entry test pins both:
 * - `phase: "declared"`: the saves land hit or miss, and a Blast fires on-hit triggers once per
 *   caught target, which would re-run the sweep for each one (measured: 7 saves instead of 3, and
 *   a bystander swept).
 * - `origin: "site"`: the area template's anchor, i.e. RAW's "targeted space" for both cell- and
 *   unit-aimed shots (`resolve()` threads it to the declared fire as `declaredSite`).
 *   `origin: "target"` would silently re-centre a cell-aimed shot on the Bombard itself.
 *
 * The save DC is the Bombard's own save target (the declared fire sets `defaultSaveDc`), so no
 * `dc` is authored (`decisions/0163`). Recharge 6+ is frozen onto the `:0` affordance at spawn
 * (`decisions/0176`). The compendium action's own `add_status` is inert display data.
 *
 * The debris is a `deploy_object` of two Size 1 hard-cover segments (`blocksMovement`, `cover:
 * "hard"`, not Jericho's `blocksSight`, which would block the shot outright) at cells the Bombard
 * picks anywhere in the same Burst 3 around the targeted space (`within`, answered through the
 * attack's `sites` channel, or one `"cell"` prompt per section that the browser answers on the board). Placement is required, not optional: an unanswered or illegal site
 * halts the attack on a per-section prompt (interactive) or records a no-op with a warning
 * (non-interactive); RAW makes the choice the Bombard's, so there's no auto-placed default.
 * `repeatable: true` makes a second shell mint a fresh pair instead of no-opping against the
 * first shell's live debris (`deploy_object` is otherwise idempotent by `groupId`).
 */
const loaded = status("Earthshaker Loaded");

export default {
  id: "npcf_earthshaker_shells_bombard",
  effects: [
    {
      kind: "action",
      activation: "free",
      effect: [loaded.add("self", { kind: "turn", edge: "end", who: "source" })],
    },
    onAttack(
      { phase: "declared", actionId: "npcf_bombard_cannon_bombard" },
      [
        {
          op: "for_each",
          as: "target",
          in: { origin: "site", select: "character", shape: "disk", size: 3 },
          effect: [
            {
              op: "force_save",
              actor: "target",
              cause: "prone",
              stat: "hull",
              on_fail: [status("Prone").add("target", UNTIL_REMOVED)],
            },
          ],
        },
        {
          op: "deploy_object",
          kind: "object",
          name: "Debris",
          groupId: "earthshaker_debris",
          armor: 0,
          sectionCount: 2,
          repeatable: true,
          objectProfile: { blocksMovement: true, cover: "hard" },
          within: { origin: "site", shape: "disk", size: 3 },
        },
        loaded.remove(),
      ],
      { when: loaded.isOn() },
    ),
  ],
} satisfies OverlayEntry;
