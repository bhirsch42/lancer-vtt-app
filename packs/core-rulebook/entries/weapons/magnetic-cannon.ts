import { modifier, type EffectAtom, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Magnetic Cannon (`mw_magnetic_cannon`), Main Cannon, Line 8, [rules text omitted]
 *  a Hull save or be pulled 1d3+1 spaces toward you, or as close as
 * possible."
 *
 * One weapon-own facet, `areaOnHit`: once the attack hits any character, every character the Line
 * attacked, hit or missed, makes a Hull save, and on a fail is pulled toward the attacker
 * (`forced_move` with `toward: "attacker"`, which stops adjacent when the space runs out). A miss on
 * everyone is no hit, so nobody saves. `forced_move.dist` is a number, so 1d3+1 is two `roll`
 * branches with the same odds: a d3 of 3 pulls 4; otherwise a d2 picks 3 or 2. Each failing
 * character rolls its own distance. Each pull is measured on the board as it stood before the attack.
 */
const pull = (dist: number): EffectAtom => ({ op: "forced_move", dist, target: "target", toward: "attacker" });

const hullSaveOrPull: EffectAtom = {
  op: "force_save",
  actor: "target",
  stat: "hull",
  on_fail: [
    {
      op: "roll",
      count: 1,
      sides: 3,
      cmp: "==",
      threshold: 3,
      on_hit: [pull(4)],
      on_miss: [{ op: "roll", count: 1, sides: 2, cmp: "==", threshold: 2, on_hit: [pull(3)], on_miss: [pull(2)] }],
    },
  ],
};

export default {
  id: "mw_magnetic_cannon",
  effects: [modifier({ areaOnHit: { effect: [hullSaveOrPull] } })],
} satisfies OverlayEntry;
