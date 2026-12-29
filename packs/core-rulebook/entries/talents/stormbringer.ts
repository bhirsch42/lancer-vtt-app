import { choice, onHit, push, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Stormbringer rank 1 ([rules text omitted] Launcher
 * and consume Lock On, you may also knock your target Prone."
 *
 * A Launcher hit rider gated on `match.consumes: "Lock On"` (the wielder's pre-roll consume
 * answer; keeping Lock On fires nothing), adding Prone until removed (standing up
 * removes it). "You may" is an opt-in (`requiresOptIn`, `decisions/0127`): the attacker's intent
 * must carry `optIn:stormbringer_prone = "true"`, anything else declines, and the check sits above
 * the 1/round cap, so declining doesn't spend it. `optInDefault: true` pre-ticks the box, since
 * knocking the target Prone is almost always wanted.
 *
 * **Stormbringer rank 2 (Stormbending):** "1/round, when you hit a character or object with a
 * Launcher, you can choose one of the following effects: Lightning: ... They must succeed on a Hull
 * save or be knocked away from you by 3 spaces; the force of firing then knocks you back by 3
 * spaces, away from the direction of fire. Thunder: You fire a spray of missiles at a Burst 2 area
 * around that target. Characters in the area must succeed on an Agility save or be knocked back by
 * 1 space, away from the target. The primary target is unaffected."
 *
 * A Launcher hit rider with its own 1/round key (each rank has its own budget), opt-in with
 * `optInDefault: false`: Lightning always pushes the caster, and Thunder's burst has no allegiance
 * filter. The opt-in gates the whole rider; once in, a `choose` picks the branch.
 * - **Lightning:** a Hull save or the target is pushed 3 from the attacker, then the caster is
 *   pushed 3 away from the target whatever the save. Both pushes measure from the starting cells.
 * - **Thunder:** each character within 2 of the target, excluding the target, makes an Agility save
 *   or is pushed 1 away from the target. The `for_each` binds each caught character to `partner`
 *   (`as: "partner"`), which keeps `target` the primary target the push measures from, on any
 *   Launcher, area or not.
 *
 * Both saves carry `cause: "knockback"` (no branch adds Prone), which `ms_stable_structure`'s
 * knockback-scoped +1 reads.
 */
const launcher = { weaponType: "Launcher" } as const;
const launcherConsumingLockOn = { ...launcher, consumes: "Lock On" } as const;

const rank1 = {
  id: "t_stormbringer:1",
  effects: [
    onHit([status("Prone").add("target", UNTIL_REMOVED)], {
      match: launcherConsumingLockOn,
      name: "stormbringer_prone",
      requiresOptIn: true,
      optInDefault: true,
      consumeResourceOnApply: { key: "t_stormbringer:1", max: 1 },
    }),
  ],
} satisfies OverlayEntry;

const stormbending = choice("t_stormbringer:2:effect", { lightning: "Lightning", thunder: "Thunder" });

const rank2 = {
  id: "t_stormbringer:2",
  effects: [
    onHit(
      [
        stormbending.choose({
          lightning: [
            { op: "force_save", actor: "target", stat: "hull", cause: "knockback", on_fail: [push(3)] },
            push(3, "self", "target"),
          ],
          thunder: [
            {
              op: "for_each",
              in: { shape: "disk", size: 2, origin: "target", select: "character", exclude_origin: true },
              as: "partner",
              effect: [{ op: "force_save", actor: "partner", stat: "agility", cause: "knockback", on_fail: [push(1, "partner", "target")] }],
            },
          ],
        }),
      ],
      {
        match: launcher,
        name: "stormbringer_stormbending",
        requiresOptIn: true,
        optInDefault: false,
        consumeResourceOnApply: { key: "t_stormbringer:2", max: 1 },
      },
    ),
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
