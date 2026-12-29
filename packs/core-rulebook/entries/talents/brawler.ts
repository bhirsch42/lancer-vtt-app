import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Brawler rank 1 (Hold and Lock):** "You gain +1 Accuracy on all melee attacks against targets
 * you are Grappling."
 *
 * An attacker-side modifier matched on `weaponType: "Melee"` (positive, so a tech attack never
 * matches) and gated on `target_is partner`. For a talent modifier, `partner` resolves to the
 * carrier's own grapple partner (`grapplePartner`), so an attack on someone grappled by a third
 * character gets nothing; a bare `has_status(target, "Grappled")` would over-grant there.
 *
 * **Brawler rank 2 ([rules text omitted]+2
 * Kinetic damage." No clauses: the spawn reads the rank's own weapon-scoped `bonuses` rows into
 * the mech's Improvised Attack profile (`base.improvisedAttack`, `spawn/loadoutFreeze.ts`'s
 * `freezeImprovisedAttack`), which `selectWeapon` fires in place of the built-in one.
 */
const rank1 = {
  id: "t_brawler:1",
  effects: [modifier({ attackerAccuracy: 1 }, { when: { op: "target_is", who: "partner" }, match: { weaponType: "Melee" } })],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_brawler:2",
  effects: [],
} satisfies OverlayEntry;

export default [rank1, rank2];
