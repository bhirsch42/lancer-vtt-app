import { not, onHit, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Hunter Lock (`ms_hunter_lock`), [rules text omitted]
 * the scene, your first successful ranged or melee attack against them each round deals +3 bonus
 * damage. You cannot choose a new target until your current target is destroyed or the scene ends."
 *
 * The action plants "Hunter Lock Mark" (a bare marker, `entries/statuses/hunter-lock-mark.ts`) on
 * the target for the scene. Two on-hit clauses, one ranged (`ranged: true`, which excludes tech)
 * and one melee (`weaponType: "Melee"`, never `ranged: false`, which would catch tech), add +3
 * bonus damage against a marked target. They share one `consumeResourceOnApply` key, which resets
 * at round start: one bonus per round, whichever attack lands first. The +3 has no printed type, so
 * it takes the `extra_damage` default.
 *
 * "You cannot choose a new target until your current target is destroyed or the scene ends": the
 * action requires that no combatant still standing carries this carrier's mark (`has_status` with
 * `scope: "any_live"`, `ll1-features` 9.2). A Destroyed target releases the lock; the mark's
 * `scene` expiry ends with the encounter, which releases it too.
 *
 * The bonus reads only the carrier's own mark: `has_status` with `source: { actor: "self" }`
 * (`decisions/0183`, the Sniper's Mark precedent), so a second Hunter Lock carrier gets nothing
 * against the first one's target.
 *
 * "Within Sensors": `reach: "sensors"`, frozen onto the mech's `actionRanges` at spawn, so the
 * activate unit wall (`checkActivateUnitReach`) refuses a target beyond Sensors or out of line of
 * sight (RAW Core p.64's default for any action against a target).
 */
const mark = status("Hunter Lock Mark");
/** The lock is held while this carrier's mark sits on any combatant still standing. */
const LOCKED = { op: "has_status", who: "self", status: "Hunter Lock Mark", source: { actor: "self" }, scope: "any_live" } as const;

export default {
  id: "ms_hunter_lock",
  effects: [
    {
      kind: "action",
      activation: "quick",
      reach: "sensors",
      condition: not(LOCKED),
      effect: [mark.add("target", { kind: "scene" })],
    },
    ...[{ ranged: true }, { weaponType: "Melee" }].map((match) =>
      onHit([{ op: "extra_damage", target: "target", amount: 3, bonusDamage: true }], {
        match,
        when: mark.isOn("target", { actor: "self" }),
        consumeResourceOnApply: { key: "ms_hunter_lock", max: 1 },
      }),
    ),
  ],
} satisfies OverlayEntry;
