import { onAttack, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * **Hunter rank 1 ([rules text omitted] weapon, you may fly
 * up to 3 spaces directly towards the targeted character before the attack. This movement ignores
 * engagement and doesn't provoke reactions."
 *
 * A declared-phase trigger (before the roll) on an Auxiliary melee attack, capped 1/round by
 * `consumeResourceOnApply` (the room resets `consume_cap:` counters at round start). It emits
 * `move_self_toward_target` toward the attack's target with `dist: 3`, `upTo: true` (an interactive
 * resolve asks how far; a non-interactive one moves the full 3) and `as: "flying"` (a flight
 * override for this walk only, not a `Flying` status). The walk runs no engagement or reaction
 * checks, which is RAW's "ignores engagement". The persisted 1/round cap is tested in
 * `backend/src/encounterRoom.test.ts`, since a pack test can't reach the room.
 *
 * **Hunter rank 2 ([rules text omitted] they don't
 * have this property already - if they already have Thrown, it increases to Thrown 5. At the end
 * of your turn, all weapons you have thrown this turn automatically return to you." No clauses:
 * the spawn reads the rank's own weapon-scoped `bonuses` row (`thrown` 5 on Auxiliary Melee) into
 * each matching frozen weapon's Thrown (`spawn/loadoutFreeze.ts`'s `resolveTalentWeaponBonuses`).
 * The return is bookkeeping: the engine never takes a thrown weapon away (`tg_thrown`'s retrieval
 * advisory).
 */
const rank1 = {
  id: "t_hunter:1",
  effects: [
    onAttack({ phase: "declared", mount: "Auxiliary", weaponType: "Melee" }, [{ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" }], {
      consumeResourceOnApply: { key: "t_hunter:1", max: 1 },
    }),
  ],
} satisfies OverlayEntry;

const rank2 = {
  id: "t_hunter:2",
  effects: [],
} satisfies OverlayEntry;

export default [rank1, rank2];
