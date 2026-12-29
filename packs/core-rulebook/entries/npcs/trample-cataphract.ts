import { not, onStartTurn, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Trample (Cataphract, base Trait), Core p.297: "[rules text omitted]
 *  to
 * those characters."
 *
 * The movement half is engine code keyed on the "Trampling" status (`TRAMPLING_STATUS`,
 * `packages/domain/src/encounter/movement.ts`: pass-through-but-no-stop, no engagement stop). Two
 * clauses feed it:
 *   - at each turn start, plant "Trampling" on self until removed, unless already there. It
 *     persists because Trample is always on; a turn-scoped expiry would drop it before a later move
 *     in the same turn. `npcf_terraforming_treads` (session-one) is the same shape.
 *   - on the `trample` trigger (fired once per crossed character, `target` = that character),
 *     `damage` of `{ tier: [2, 3, 4] }` kinetic, off the Cataphract's own tier. `damage`, not
 *     `extra_damage`, because a standalone hit needs armor mitigation and the structure cascade.
 *
 * RAW's "1/turn" is the engine's `TRAMPLE_SWEEP_RESOURCE` cap, reset at every turn start (not
 * round start) so an Elite with extra activations gets one sweep per turn. Fully mechanized.
 */
const trampling = status("Trampling");

export default {
  id: "npcf_trample_cataphract",
  effects: [
    onStartTurn([trampling.add("self", UNTIL_REMOVED)], { when: not(trampling.isOn()) }),
    { kind: "triggered", on: "trample", effect: [{ op: "damage", target: "target", amount: { tier: [2, 3, 4] }, dtype: "kinetic" }] },
  ],
} satisfies OverlayEntry;
