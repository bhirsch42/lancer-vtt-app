import type { PROTOCOL_VERSION } from "./endpoints";
import type { PackRef, Participant, PingMessage, PongMessage, UndoStateMessage } from "./room-core";

// ── Roster room protocol (shared mode) ───────────────────────────────────────
//
// The roster room is the roster domain's analogue of the encounter
// room: server-authoritative `RosterState`, optimistic client, last-write-wins.
// Its wire messages mirror the encounter shapes (`command`/`undo`/`redo`/`ping`
// in, `welcome`/`change`/`undo_state`/`pong` out) but live in their own unions
// so the two rooms never cross. Per the core rule, every roster intent IS a
// roster command — the wire carries the **raw command/delta only**, never the
// computed stats; every client recomputes locally so all screens
// show identical numbers.
//
// The roster command and the roster reducer's event are **opaque here** (typed
// `unknown`): `shared/` cannot import `@lancer-vtt/domain` (domain depends on
// shared — that would be circular), so the domain narrows these at the boundary
// (a `RosterCommand` / `RosterEvent`). Keeping them opaque is deliberate: the
// wire shape is fixed in `shared/` (no ad-hoc JSON elsewhere) while the command
// vocabulary stays owned by the domain.

/**
 * The opening client→server message on `/ws/roster`: authenticate the socket by
 * presenting the **reclaim token** the
 * client already holds from its `/ws/game` login. The room verifies it against the
 * active game's slots and **binds the connection to the verified slot id** — which
 * is the `actorId` every roster command is then attributed to. An absent/invalid
 * token is rejected (`roster_reject`) and the socket closed; there is no tokenless
 * fallback (that would be a worse ownership regression than a self-assigned id).
 *
 * This is the roster analogue of `game_hello`/`encounter_join`'s token: the roster
 * room is **hello-gated** — the socket binds only after the token verifies.
 */
export type RosterHelloMessage = {
  type: "roster_hello";
  /** The reclaim token from the `/ws/game` login — the credential the room verifies. */
  token: string;
}

/**
 * Submit a roster command to the shared room for the server to apply
 * authoritatively. Identity is **server-authoritative**: the command is attributed
 * to the socket's verified slot id (bound by `roster_hello`),
 * NOT a client-asserted id — the wire envelope carries no `actorId`. `command` is a
 * raw `RosterCommand` (opaque to `shared/`); the server stamps its `command.actorId`
 * from the bound id before applying (the command-object `actorId` is server-authored).
 *
 * `seq` is a **per-connection monotonic counter** — NOT an identity claim (identity
 * stays server-bound above) and NOT a wire-protocol version. It lets the server track
 * "the highest command
 * this SOCKET has processed" (advancing on both apply and reject, echoed back as a
 * per-socket `watermark` on {@link RosterChangeMessage}/the reject path) so an
 * optimistic client can drop its own already-processed commands from an unacked
 * queue on reconcile instead of clobbering them (the rebase).
 */
export type RosterCommandMessage = {
  type: "roster_command";
  command: unknown;
  /** Per-connection monotonic send counter. */
  seq: number;
}

/**
 * Undo this actor's last roster command (server pops their inverse, re-applies,
 * broadcasts). Attributed to the socket's bound slot id. The optional `scope` selects
 * the sub-partition to walk back — a MECH.app sends its `mech:<id>`, the PILOT editor
 * its `pilot:<id>`; absent/`""` is the single default scope (the whole-actor stack).
 */
export type RosterUndoMessage = {
  type: "roster_undo";
  scope?: string;
}

/** Redo this actor's last undone roster command in `scope` (default `""`). Attributed to the socket's bound slot id. */
export type RosterRedoMessage = {
  type: "roster_redo";
  scope?: string;
}

export type RosterClientMessage =
  | RosterHelloMessage
  | RosterCommandMessage
  | RosterUndoMessage
  | RosterRedoMessage
  | PingMessage;

/**
 * Sent once on connect to a roster room: who you are and the **full authoritative
 * raw `RosterState`** (opaque here — the domain narrows it), plus the room's
 * pack set so a joining client confirms it loaded the same compendium the server
 * validates against (the advertise-on-join handshake). The client seeds its
 * local `RosterHistory` from `state` and recomputes stats locally.
 */
export type RosterWelcomeMessage = {
  type: "roster_welcome";
  protocol: typeof PROTOCOL_VERSION;
  you: Participant;
  /** The full authoritative `RosterState` (opaque to `shared/`). */
  state: unknown;
  /** The content packs the room's authority loaded; advertised, not sent. */
  packs: PackRef[];
}

/**
 * Broadcast to every client after an authoritative roster change (a command,
 * undo, or redo committed on the server). Carries the **resulting raw
 * `RosterState`** (opaque here) — the last-write-wins authoritative truth the
 * client reconciles to — and the reducer's events. The client replaces its local
 * raw state with `state` and recomputes stats from it + the local compendium; it
 * never receives computed stats over the wire.
 *
 * Sending the whole state (rather than a delta) keeps reconciliation trivial and
 * LWW exact: the optimistic client simply snaps to the authoritative state. The
 * roster is small (a handful of pilots); a delta protocol is a later optimization.
 */
export type RosterChangeMessage = {
  type: "roster_change";
  /** The new authoritative `RosterState` (opaque to `shared/`). */
  state: unknown;
  /** The roster reducer's events for this change (opaque; the domain narrows). */
  events: unknown[];
  /**
   * **The recipient socket's own watermark** — the highest `RosterCommandMessage.seq` the server has
   * PROCESSED from THIS connection (advancing on apply or reject). Per-socket, not
   * per-slot: a slot may hold several live sockets (a GM on the CLI and in a
   * browser), each with its own independent seq counter, so this is stamped fresh
   * per recipient rather than shared across a broadcast. A client's unacked queue
   * drops queued commands with `seq <= watermark` on reconcile.
   */
  watermark: number;
}

/**
 * Why a roster/encounter `*_hello`/`*_join` token handshake was rejected — a
 * closed-but-explained failure, mirroring
 * `game_reject`'s shape. `missing_token` = none presented; `bad_token` = presented
 * but it verifies to no live slot.
 */
export type RoomAuthRejectReason = "missing_token" | "bad_token";

/**
 * Sent when a `roster_hello`'s token fails to verify (absent or unknown): the socket
 * did not bind to a slot. The server closes the socket right after — there is no
 * tokenless fallback. Mirrors `game_reject`.
 */
export type RosterRejectMessage = {
  type: "roster_reject";
  reason: RoomAuthRejectReason;
}

/**
 * The coarse, machine-branchable class of a rejected `roster_command` — the roster
 * analogue of the encounter's finer `EncounterRejectionCategory` (roster has no
 * pre-dice intent ladder, so it only ever produces the two categories the shared
 * `CommandRoom.applyCommand` loop itself can raise).
 *
 *  - `permission` — the ownership gate denied it (not owner of the pilot).
 *  - `illegal`    — the reducer hard-rejected it (an illegal transition, an
 *                   invariant, a stale/nonexistent target).
 */
export type RosterRejectionCategory = "permission" | "illegal";

/**
 * Sent to the **originating socket only** when its `roster_command` was rejected
 * before it could change state — the roster analogue of `encounter_command_rejected`.
 * Without it an optimistic client would have neither an ack nor a reject to reconcile
 * against, so a silently-dropped command would wedge its unacked queue forever.
 * `reason`/`category` are a separable UX relay (mirroring the encounter room's shape);
 * `watermark` is the mechanism every processed command must
 * eventually deliver, traffic or not — see {@link RosterChangeMessage.watermark}'s doc
 * for the per-socket-not-per-slot rule this also observes.
 */
export type RosterCommandRejectedMessage = {
  type: "roster_command_rejected";
  /** The precise, human-readable reason the server computed at the gate/reducer. */
  reason: string;
  /** The coarse class of the rejection, for machine branching. */
  category: RosterRejectionCategory;
  /** This socket's own watermark (see {@link RosterChangeMessage.watermark}). */
  watermark: number;
}

export type RosterServerMessage =
  | RosterWelcomeMessage
  | RosterRejectMessage
  | RosterChangeMessage
  | RosterCommandRejectedMessage
  | UndoStateMessage
  | PongMessage;