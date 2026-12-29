import { cap, saveUnlessAlly, status, turnEnd, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Stasis Generator (`ms_stasis_generator`), [rules text omitted]
 *  line of sight and range 5: until the end of their next turn, they become
 * Stunned, gain Immunity to all damage and effects, and can't be moved, targeted, or affected by
 * any other character or effect. This can be used on each character 1/scene. Hostile characters
 * can succeed on an Engineering save to ignore this effect."
 *
 * A hostile target makes an Engineering save and is affected only on a fail; an ally gets no save.
 * The effect is Stunned plus the "Stasis" status, both until the end of the target's next turn.
 * Stasis's own entry (`entries/statuses/stasis.ts`) carries the blanket `{ kind: "all" }` immunity,
 * which every immunity read site honors: statuses, damage, tech actions, forced moves and
 * targeting. Stunned is added first, because the blanket immunity would block it.
 *
 * "Within line of sight and range 5": `reach: 5`, frozen onto the mech's `actionRanges` at spawn, so
 * the activate unit wall (`checkActivateUnitReach`) refuses a target beyond 5 or out of sight.
 *
 * "This can be used on each character 1/scene": a per-target scene cap on the user
 * (`event-engine-costs` 6.3). Every use spends it before the save (a passed save still spends the
 * use), and the action's condition refuses a target the user has already used it on this scene,
 * so the cap is per user and per target; another generator's user is unaffected.
 */
const stasis = [status("Stunned"), status("Stasis")].map((s) => s.add("target", turnEnd("target")));
const used = cap({ key: "stasis_generator", max: 1, per: "scene" }, "target");

export default {
  id: "ms_stasis_generator",
  effects: [
    {
      kind: "action",
      activation: "quick",
      reach: 5,
      condition: used.open,
      effect: [used.use, saveUnlessAlly("engineering", stasis)],
    },
  ],
} satisfies OverlayEntry;
