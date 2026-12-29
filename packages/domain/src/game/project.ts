/**
 * The Game-room **wire projection**. `GameState` carries `passwordHash` — an argon2id
 * hash of the room password — which must never cross a websocket to any client, GM
 * included: one uniform payload for every recipient, no per-viewer variation.
 * `projectGame` is the single allowlist that both wire emission sites (`GameRoom`'s
 * `game_welcome` and `broadcastChange()`) must go through.
 *
 * **Allowlist, not denylist.** Every field is named explicitly. Never `{...state}` minus
 * `passwordHash` — that lets a future `GameState` field reach every socket by default,
 * which is the exact leak-by-default shape this exists to prevent. `project.test.ts`'s
 * exact-key-set pin is what keeps this from silently drifting: a field added to
 * `GameState` fails the pin until someone makes a conscious wire-or-not decision here.
 *
 * **`passwordSet` replaces `passwordHash`.** Every real consumer of the hash field only
 * ever derived a boolean from it (`passwordSetFromState` on the frontend, `lvtt game
 * show` on the CLI) — nobody needs the hash itself.
 */
import type { GameState, SlotId, Slot, SavedRuling, SavedRulingId } from "./types";
import type { TableScene } from "./tableScene";

/**
 * The Game-room state as it may legally cross the wire — everything a connected
 * client (player or GM) may see. Built field-by-field from {@link GameState} in
 * {@link projectGame}; never spread. See the module doc for why this exists.
 *
 * **"May see" is a WIRE-VISIBILITY statement, not a secrecy boundary.** Membership here
 * says a field is allowed to leave the server, not that every recipient has a UI for it
 * — some fields are GM-authored and simply unread by player clients (`savedRulings` is
 * the first). The one true exclusion is `passwordHash`, which is a credential.
 *
 * That distinction is why this projection is **role-blind and stays that way**: one
 * uniform payload for every recipient, with no per-viewer variation. Role-derived
 * divergence is a silent-bug generator, and a file structurally incapable of that class
 * should stay incapable absent a real threat model — and there isn't one here: access is
 * granted only to socially-trusted, authenticated friends, so a GM's ruling *name*
 * reaching a player's socket is a non-event. Do not add a role parameter to
 * {@link projectGame} to "hide" a field; if something genuinely must not reach a
 * player, it is a credential and belongs excluded outright, like the hash.
 */
export type PublicGameState = {
  schemaVersion: number;
  id: string;
  name: string;
  slots: Record<SlotId, Slot>;
  tableScene: TableScene;
  /** The GM's saved-ruling library — projected unconditionally, see the type doc. */
  savedRulings: Record<SavedRulingId, SavedRuling>;
  /** The codex entry pinned as the narrative backdrop, or null. */
  backdrop: string | null;
  /** Whether a room password is currently set — never the hash itself. */
  passwordSet: boolean;
};

/** Project a {@link GameState} down to the {@link PublicGameState} allowlist for the wire. */
export function projectGame(state: GameState): PublicGameState {
  return {
    schemaVersion: state.schemaVersion,
    id: state.id,
    name: state.name,
    slots: state.slots,
    tableScene: state.tableScene,
    savedRulings: state.savedRulings,
    backdrop: state.backdrop,
    passwordSet: state.passwordHash !== null,
  };
}
