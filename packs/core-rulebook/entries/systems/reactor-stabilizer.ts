import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Reactor Stabilizer (`ms_reactor_stabilizer`): "You may reroll overheating checks, but must keep the
 * second result, even if it's worse."
 *
 * A reroll replacement on the overheating check: after the Overheating table's roll, the mech is
 * asked keep-or-reroll (`reroll:ms_reactor_stabilizer:<id>:overheating`), and a reroll stands. It asks on any overheat whose resolution can
 * carry the answer back: an Overcharge, an attack's own Heat (Self) or Overkill heat (the attacker is
 * asked), and Heat damage that overheats a target (the target is asked). `add_heat` from an effect
 * never overheats (it clamps at the cap), so there is nothing to ask there.
 */
export default {
  id: "ms_reactor_stabilizer",
  effects: [{ kind: "replacement", name: "Reactor Stabilizer", on: "check", check: "overheating", instead: { op: "reroll" } }],
} satisfies OverlayEntry;
