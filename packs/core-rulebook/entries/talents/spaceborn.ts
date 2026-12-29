import { modifier, status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Spaceborn rank 1 (Home in the Void): "All of your mechs that you build come with built-in EVA
 * capabilities ... As a quick action, you can shunt power into this component to fly 3 spaces".
 * No clauses: the rank integrates `ms_spaceborn_1`, which spawn freezes into `equippedSystems`, and
 * that system's entry carries both halves (`entries/systems/spaceborn-eva.ts`).
 */
const rank1 = {
  id: "t_spaceborn:1",
  effects: [],
} satisfies OverlayEntry;

/**
 * Spaceborn rank 2 (Sea Legs): "1/round, when your mech is involuntarily moved by another
 * character's attack or by failing a save forced by another character, you can choose the direction
 * you move. Additionally, when your mech clears Prone, you may move 2 spaces in any direction as a
 * free action. This movement ignores engagement and doesn't provoke reactions."
 *
 * - **Choosing the direction:** `chooseInvoluntaryHeading`. When another character's effect pushes
 *   or pulls the mech, it picks where it lands on the board among the spaces the same distance
 *   reaches in every direction; picking the space the push would have given it keeps the round's
 *   use. RAW's "attack or failed save" is read as any effect another character caused.
 * - **The free move:** standing up (`stand_up`, the one way the mech clears Prone itself) fires
 *   `on_action_taken` for `"stand_up"`, which plants the `Sea Legs` marker until the turn ends; its
 *   free action is the 2-space move (`entries/statuses/sea-legs.ts`).
 */
const rank2 = {
  id: "t_spaceborn:2",
  effects: [
    modifier({ chooseInvoluntaryHeading: true }),
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "stand_up" },
      effect: [status("Sea Legs").add("self", { kind: "this_turn" })],
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
