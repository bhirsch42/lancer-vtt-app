import type { PROTOCOL_VERSION } from "./endpoints";
import type { PackRef, Participant, PingMessage, PongMessage, UndoStateMessage } from "./room-core";
import type { RoomAuthRejectReason } from "./roster";
import type { EncounterIntent, WireCell } from "./encounter-intents";

// ── Encounter room protocol (the manual combat tracker) ──────────────────────
//
// The encounter room is the *third* state domain's
// realtime surface, mirroring the roster room shape-for-shape: server-authoritative
// `EncounterState`, optimistic client, last-write-wins. Its wire messages mirror
// the roster shapes (`encounter_command`/`encounter_undo`/`encounter_redo`/`ping`
// in, `encounter_welcome`/`encounter_change`/`undo_state`/`pong` out) but live in
// their own unions so the three rooms never cross. Per the core rule, every
// encounter intent IS an encounter command today — the wire carries the **raw
// command and the whole raw state** (broadcast whole state, LWW).
//
// The encounter command, state, and event are **opaque here** (typed `unknown`):
// `shared/` cannot import `@lancer-vtt/domain` (domain depends on shared — that
// would be circular), so the domain narrows these at the boundary (an
// `EncounterCommand` / `EncounterState` / `EncounterEvent`). The wire shape is
// fixed here (no ad-hoc JSON elsewhere) while the command vocabulary stays owned
// by the domain — the exact pattern the roster established.
//
// **Two seams left deliberately open:**
//  1. *Per-encounter rooms.* The join handshake names an `encounterId`
//     (`EncounterJoinMessage`); the server resolves/creates the room by id. This
//     is the groundwork for room management.
//  2. *Intent vs command.* An **intent** message class is distinct from a bare
//     `Command` (a resolver sits between intent and the resolved command). The
//     client→server union below is therefore **open** — `encounter_command` is one
//     variant, not the only conceivable one; a further variant slots in alongside
//     it without reshaping the protocol.

/**
 * The opening client→server message: join (or create) the encounter room named
 * by `encounterId`. The server resolves the room from its registry (creating it
 * if absent — minimal routing) and replies with `encounter_welcome`. This is the
 * per-room seam: a single ws path, the room selected by id, no room-management
 * surface yet.
 *
 * Sending a `join` is the encounter analogue of *opening* the roster ws (where
 * the single global room needed no id). It must be the first message a client
 * sends; messages received before a join name a room are ignored by the server.
 */
export type EncounterJoinMessage = {
  type: "encounter_join";
  /** Which encounter room to join/create (the per-room seam). */
  encounterId: string;
  /**
   * The reclaim token from the `/ws/game` login: the room verifies it and **binds
   * this connection to the verified slot id** — the `actorId` every encounter
   * command/intent is attributed to. An
   * absent/invalid token is rejected (`encounter_reject`) and the socket closed;
   * there is no tokenless fallback. Folds identity into the existing join handshake.
   */
  token: string;
}

/**
 * Submit an encounter command to the joined room for the server to apply
 * authoritatively. Identity is **server-authoritative**: the command is attributed
 * to the socket's verified slot id (bound by `encounter_join`'s
 * token), NOT a client-asserted id — the wire envelope carries no `actorId`. The
 * server stamps `command.actorId` from the bound id before applying. `command` is a
 * raw `EncounterCommand` (opaque to `shared/`).
 *
 * NB: this is *a* client→server variant, deliberately not the *only* one — see
 * the section note on the `encounter_intent` seam.
 *
 * `seq` is a **per-connection monotonic counter** — see
 * {@link RosterCommandMessage.seq}'s doc for the full
 * rationale (identity claim it is NOT; the server tracks/echoes a per-socket
 * `watermark` off it). `encounter_intent` (below) deliberately stays OFF this
 * mechanism — resolution intents are non-optimistic, so they carry no `seq`.
 */
export type EncounterCommandMessage = {
  type: "encounter_command";
  command: unknown;
  /** Per-connection monotonic send counter. */
  seq: number;
}

/**
 * Submit a **resolution intent** to the joined room. The authority resolves it
 * (`resolve`) into an `apply_resolved` command, applies that, appends it to the
 * retained log, and broadcasts — the client never resolves it itself.
 * `intent` is an opaque `EncounterIntent` here only so the wire shape stays fixed;
 * its concrete `RequestAttack` shape is exported above for the resolver to consume.
 *
 * This is the **`encounter_intent` seam** the section note reserved — added now,
 * but the client→authority *roundtrip* the resolver uses (the in-process CLI path
 * and the future ws path) is the driver's job; this is just the wire envelope.
 */
export type EncounterIntentMessage = {
  type: "encounter_intent";
  intent: EncounterIntent;
}

/** Undo this actor's last encounter command (server pops their inverse, re-applies, broadcasts). Attributed to the socket's bound slot id. */
export type EncounterUndoMessage = {
  type: "encounter_undo";
}

/** Redo this actor's last undone encounter command. Attributed to the socket's bound slot id. */
export type EncounterRedoMessage = {
  type: "encounter_redo";
}

/**
 * **A map ping** — a player (or GM) directing everyone's attention at a board spot
 * (the long-press-on-the-map gesture). Deliberately **NOT a command**: a ping mutates
 * no encounter state, so it never touches the reducer, the retained log, or undo. It is
 * a purely **ephemeral, fire-and-forget broadcast** — the encounter analogue of the
 * Game room's `game_fx` channel, but player-initiable (any connected socket may ping;
 * there is no ownership gate). The server attributes it to the socket's bound slot and
 * re-broadcasts it as {@link EncounterPingEventMessage}; nothing is persisted or replayed.
 *
 * `at` is a **board world point** in scale-1 px (the same coordinate space tokens/terrain
 * live in — `cell * CELL`), so the ping lands at the same board location on every client
 * regardless of each viewer's independent pan/zoom.
 */
export type EncounterPingMessage = {
  type: "encounter_ping";
  /** The board world point (scale-1 px) the ping was dropped at. */
  at: { x: number; y: number };
}

/**
 * **Roll it** — release a held roll in a chained resolution's playback (`chained-resolution-sequence`
 * Phase 3, `decisions/0210` items 3-5). Every client's board pauses before a high-stakes roll (the
 * Elite Cataphract's structure check) under a stakes banner; the GM or the controller of the unit
 * making the roll presses Roll it. Like {@link EncounterPingMessage} it is **not a command**: the
 * dice were drawn when the resolution committed, so nothing in encounter state changes; the room
 * re-broadcasts it as {@link EncounterSequenceReleaseEventMessage} and each client's latch opens.
 *
 * `key` names the hold (`<resolutionId>#hold#<segment>`, computed identically on every client);
 * `roller` is the unit making the roll, which the room's gate reads: the GM may release any hold, a
 * player only one whose `roller` it controls.
 */
export type EncounterSequenceReleaseMessage = {
  type: "encounter_sequence_release";
  key: string;
  roller: string;
}

/**
 * **Hold next** — the GM arms (or disarms) a hold before the next resolution every board plays, for
 * a beat the auto-holds don't cover (`decisions/0210` item 3). GM-only. The room keeps it and stamps
 * the next resolution it broadcasts (`resolution.holds.start`), then disarms; every client reads the
 * room's {@link EncounterSequenceStateMessage}. Not a command and not persisted.
 */
export type EncounterSequenceHoldNextMessage = {
  type: "encounter_sequence_hold_next";
  armed: boolean;
}

/**
 * **Auto-hold** — the GM turns this encounter's holds before structure and overheat checks on or
 * off (`decisions/0210` item 3, `chained-resolution-sequence` 4.4). GM-only; the room keeps it while
 * it runs (a server restart returns to its default, `LVTT_AUTO_HOLD`) and stamps each resolution.
 */
export type EncounterSequenceAutoHoldMessage = {
  type: "encounter_sequence_auto_hold";
  on: boolean;
}

/**
 * **A live cursor update** — where this participant's pointer is hovering over the board,
 * streamed continuously so every other client can render a labelled "presence cursor" at
 * that spot (the shared-pointer affordance: "no, *that* hex"). Like {@link EncounterPingMessage}
 * it is deliberately **NOT a command**: a cursor mutates no encounter state, so it never
 * touches the reducer, the retained log, or undo — a purely ephemeral, fire-and-forget
 * stream the server re-broadcasts as {@link EncounterCursorEventMessage}; nothing is
 * persisted or replayed. Any connected socket may stream its cursor (no ownership gate).
 *
 * `at` is a **board world point** in scale-1 px (the same space tokens/terrain live in), so a
 * cursor lands at the same board location on every client regardless of each viewer's pan/zoom.
 * `at: null` clears this participant's cursor (the pointer left the board) — the explicit hide.
 */
export type EncounterCursorMessage = {
  type: "encounter_cursor";
  /** The board world point (scale-1 px) the pointer is over, or `null` to clear (pointer left the board). */
  at: { x: number; y: number } | null;
}

/**
 * **A live move-path preview** — while this participant is click-dragging a token, the cells its
 * footprint would sweep through if it dropped now (the same `movePathCells` trail the dragger sees
 * locally), streamed so every other client renders a ghost of the impending move. Like
 * {@link EncounterCursorMessage} it is deliberately **NOT a command**: a preview mutates no encounter
 * state (no command commits until the drop), so it never touches the reducer, the retained log, or
 * undo — a purely ephemeral, fire-and-forget stream the server re-broadcasts as
 * {@link EncounterMovePreviewEventMessage}. Any connected socket may stream its drag (no ownership
 * gate — it is presence, not a mutation).
 *
 * `cells` are board cell keys (`"x,y"`) in the same grid space tokens live in, so the trail lands on
 * the same cells on every client regardless of pan/zoom. `preview: null` clears this participant's
 * trail (the drag ended or was cancelled) — the explicit hide. One drag per participant at a time, so
 * the stream is keyed only by who sent it (no per-token id needed).
 */
export type EncounterMovePreviewMessage = {
  type: "encounter_move_preview";
  /** The cell keys (`"x,y"`) the dragged footprint sweeps to its hovered drop, or `null` to clear. */
  preview: { cells: string[] } | null;
}

/** One end of a shared Measure ruler: a unit (its whole footprint, the ruler anchored on the pointed cell `at`) or a bare cell. */
export type WireMeasureEnd = { unit: string; at?: WireCell } | { cell: WireCell };

/**
 * **A live Measure ruler** (`projects/measurement-tool.md` Phase 4): this participant's ruler ends,
 * streamed so everyone sees it in the sender's cursor colour with their name on the readout. Like
 * {@link EncounterMovePreviewMessage} it is **NOT a command**: no reducer, no log, no undo, never
 * persisted, no ownership gate. It carries ends only; each client measures them against its own
 * state (`measureBetween`), so every screen agrees with the local tool. `measure: null` clears it.
 */
export type EncounterMeasureMessage = {
  type: "encounter_measure";
  measure: { from: WireMeasureEnd; to: WireMeasureEnd } | null;
}

/**
 * **GM: list the decisions this room is waiting on** — every cross-actor prompt the server raised
 * and nobody has answered yet (a Brace, an Overwatch offer, a System Trauma pick, …). The recovery
 * surface for a resolution parked on a decider whose client has gone away: a GM who reconnected, or
 * a CLI with no copy of the original `encounter_prompt`, can still see what is outstanding. Answered
 * with {@link EncounterDecisionsMessage} to the requesting slot only; a non-GM gets an
 * `encounter_command_rejected` (`permission`). Read-only: no reducer, no log, no undo.
 */
export type EncounterListDecisionsMessage = {
  type: "encounter_list_decisions";
}

/**
 * **GM: force-answer an outstanding decision** on its absent decider's behalf. The server looks the
 * prompt up by `promptId` among the decisions it raised (so the GM never supplies the echoed intent),
 * records `optionId` — or, when omitted, the prompt's `"decline"` option — under
 * `choices[promptId]`, and re-submits it through the ordinary `encounter_intent` path as the GM, so
 * the resolution lands exactly as the GM backstop answering the card would: one undoable command.
 * Rejected (`encounter_command_rejected`) for a non-GM, an unknown/already-answered `promptId`, an
 * `optionId` the prompt does not list, a prompt with no decline option and no `optionId`, and a
 * `"direction"` prompt (its answer is a cell, not an option — answer it on the map or with
 * `--react-toward`).
 */
export type EncounterForceDecisionMessage = {
  type: "encounter_force_decision";
  promptId: string;
  optionId?: string;
}

export type EncounterClientMessage =
  | EncounterJoinMessage
  | EncounterCommandMessage
  | EncounterIntentMessage
  | EncounterUndoMessage
  | EncounterRedoMessage
  | EncounterPingMessage
  | EncounterSequenceReleaseMessage
  | EncounterSequenceHoldNextMessage
  | EncounterSequenceAutoHoldMessage
  | EncounterCursorMessage
  | EncounterMovePreviewMessage
  | EncounterMeasureMessage
  | EncounterListDecisionsMessage
  | EncounterForceDecisionMessage
  | PingMessage;

/**
 * Sent once on join to an encounter room: who you are and the **per-viewer projected
 * `ProjectedEncounterState`** (opaque here — the domain narrows it), plus the room's pack set so a joining client confirms it loaded the same
 * compendium the server validates/spawns against (the advertise-on-join
 * handshake). **Unlike the presence room's empty pack set, an encounter room's
 * packs are non-empty** — it resolves NPC/frame data for its spawn adapters. The
 * client seeds its local encounter history from `state`.
 */
export type EncounterWelcomeMessage = {
  type: "encounter_welcome";
  protocol: typeof PROTOCOL_VERSION;
  you: Participant;
  /** The id of the room actually joined (echoes the join's `encounterId`). */
  encounterId: string;
  /**
   * The per-viewer projected `ProjectedEncounterState`, NOT the raw `EncounterState`
   * (opaque to `shared/`). `EncounterRoom.welcomeMessage` projects for the joining slot's
   * role, so a concealed combatant never appears in a fresh join's seed state. A room
   * built without a `roleOf` resolver (unit tests only — `WorldRooms.boot` always wires
   * one) falls back to the raw state.
   */
  state: unknown;
  /** The content packs the room's authority loaded; advertised, not sent. */
  packs: PackRef[];
}

/**
 * Broadcast to every client in the room after an authoritative encounter change
 * (a command, undo, or redo committed on the server). Carries the **resulting
 * whole raw `EncounterState`** (opaque here) — the last-write-wins authoritative
 * truth the client reconciles to — and the reducer's events. Sending the whole
 * state (rather than a delta) keeps reconciliation trivial and LWW exact: the
 * optimistic client simply snaps to the authoritative state. A delta protocol is
 * a later optimization.
 */
export type EncounterChangeMessage = {
  type: "encounter_change";
  /**
   * The new state as the per-viewer projected `ProjectedEncounterState`, not raw (opaque to
   * `shared/`). Built per socket by `EncounterRoom.changeMessageFor`, which also filters
   * `events` to drop any naming a combatant concealed from this viewer. The base
   * `changeMessage`'s raw-state shape is the un-gated (`roleOf === undefined`) test-only path.
   */
  state: unknown;
  /** The encounter reducer's events for this change (opaque; the domain narrows). */
  events: unknown[];
  /**
   * The **resolution** that produced this change, present **only** when the change
   * came from an `encounter_intent` resolution (an attack / activation / status
   * expiry / burn tick) — the recorded `ResolvedStep[]`, the resolution `kind`
   * (`"attack"`/`"action"`/…), and the actor it is attributed to. Absent on a
   * manual command (`set_hp`, …), an undo, or a redo. This is the **transient
   * play-by-play feed** the result card renders off (combat-resolution-ui, step 1):
   * a client maps these steps to a readable card without ever re-deriving the
   * outcome. It is *not* the durable record — the forward log on the server's
   * history is that; this is the broadcast witness so every client can show the card.
   * Opaque (`unknown[]`) here exactly like `state`/`events` — the domain narrows it
   * to `ResolvedStep[]`.
   */
  resolution?: {
    steps: unknown[];
    kind?: string;
    actorId: string;
    /**
     * The server-stamped identity of this resolution, carried
     * **identically** on the bridged {@link SystemFeedEntry.resolution} so a client can tell that
     * the COMMS result card and the 3D dice throw belong to the same roll. The two ride different
     * sockets (`/ws/encounter` and `/ws/game`) with no ordering guarantee between them, and the
     * client-local `seq` is minted per-socket, so nothing before this could correlate them. The
     * client holds a result card until the throw stamped with the same id has settled.
     *
     * A real correlation key beats a grace window: a window is timing-tuned and occasionally
     * wrong by construction, and this costs one wire field.
     */
    id: string;
    /**
     * **Where every board holds this resolution** (`chained-resolution-sequence` 4.4), stamped by
     * the room when it broadcasts, so every client cuts the same holds whenever it joined:
     * `checks` before each structure and overheat check (the encounter's auto-hold), `start`
     * before the whole resolution (the GM's "hold next", consumed by this resolution). Absent:
     * no holds.
     */
    holds?: { checks: boolean; start: boolean };
    /**
     * **Every reaction prompt id this resolution answered**, when it was the completion of one or
     * more cross-actor reaction round-trips (Brace).
     * Present iff the resolved intent carried at least one recorded reaction answer
     * (`brace:<defender>`), regardless of brace-vs-decline. The frontend consumes it to
     * **auto-dismiss stale prompt modals**: a defender + GM both hold the same promptId modal, and
     * when one answers, the other's modal matches an entry here and clears. Absent on an ordinary
     * attack / same-actor prompt.
     *
     * **A LIST, not one id** (`area-attack-reaction-offers` D4): an area attack prompts each
     * caught mech in sequence, so one committed resolution can answer several prompts at once, and
     * a single-id field left every stale copy but the first one pinned on the GM's screen.
     */
    promptIds?: string[];
    /**
     * The area-weapon template's anchor cell, present only when this
     * resolution was a multi-target Blast/Burst/Line/Cone fan-out — the frontend flies ONE shared
     * projectile/impact flourish here instead of one per target. Opaque (`unknown`) here exactly like
     * `steps` — the domain narrows it to `Cell`. Absent on every single-target resolution.
     */
    areaOrigin?: unknown;
    /**
     * **Advisory resolver warnings** (IMMUNE/no-effect, Invisible miss-chance, area-LoS
     * exclusion, …) — presentation-only strings a driver/CLI/UI can show so a player learns
     * *why* a target silently took no effect. Absent when the resolution produced none
     * (never sent as an empty array). Never enters the forward log / `ResolvedStep[]`
     * — this rides the broadcast (and the durable feed) only.
     */
    warnings?: string[];
    /**
     * **The narrator's breadcrumb** (`resolution-narration` 1.1) — who acted, with what, at
     * whom, as DECLARED on the originating intent. `ResolvedStep[]` records what the dice
     * actually did; this is the one fact the steps alone don't carry (a `to_hit`/`damage` step
     * knows the roll's attacker/target, but not the weapon's display name, the action verb, or
     * the full declared target list) — the narrator (1.3) renders off the durable feed with no
     * encounter state loaded and no compendium lookup, so anything its prose needs has to be
     * recorded here or it can't be said. Structural mirror of `@lancer-vtt/domain`'s
     * `ResolutionAbout` — declared inline rather than imported because `shared/` is leaf and
     * cannot depend on `domain` (the same reason `steps` above is `unknown[]` and narrowed by
     * the domain, not typed here). **Additive and optional**: absent on every resolution
     * broadcast before this field existed, and on any future rider builder that hasn't started
     * populating it (Phase 1 covers the weapon-attack path only; see `refereeIntent.ts`) — never
     * assume presence.
     */
    about?: {
      actor: string;
      action?: string;
      /**
       * `area` mirrors `ResolutionAbout`'s own — the fired weapon's Blast/Burst/Line/Cone template (`resolution-narration` 2.1).
       * `melee` likewise — this attack resolved as melee (`comms-attack-reaction-cards` 1.2).
       */
      weapon?: { name: string; id?: string; area?: { kind: "blast" | "burst" | "line" | "cone"; size: number }; melee?: true };
      /** Mirrors `ResolutionAbout.item` — the non-weapon item an activation used, or the drone/mine a deploy minted or set off (`narration-ledger-retirement` 2.2). */
      item?: { name: string; id?: string };
      /** Mirrors `ResolutionAbout.techOption` — the tech option a tech attack fired (`comms-attack-reaction-cards` 1.3). */
      techOption?: { id?: string; name: string; action?: string };
      targets?: string[];
      /** `barrage`/`noBonus` mirror `ResolutionAbout`'s own — this shot is one of a Barrage, and/or is an Auxiliary rider that deals no bonus damage (`resolution-narration` 2.2). */
      barrage?: true;
      /** Mirrors `ResolutionAbout.shot` — which shot of a multi-shot action this was, the COMMS card's group key (`comms-attack-reaction-cards` 1.1). */
      shot?: { action: "barrage" | "skirmish"; index: number };
      noBonus?: true;
      /** Mirrors `ResolutionAbout.auxRider`: this Main's earlier Aux on the same mount was the rider (no bonus damage). */
      auxRider?: { weapon?: { name: string; id?: string } };
      /** Mirrors `ResolutionAbout.reaction`: the reaction this attack spent (Overwatch, Covering Fire, or a granted shot's feature id). */
      reaction?: string;
      /** Mirrors `ResolutionAbout.forced`: the GM forced this action past the rules (`decisions/0209`). */
      forced?: true;
    };
  };
  /**
   * **The recipient socket's own watermark** — see {@link RosterChangeMessage.watermark}'s
   * doc for the full rationale (per-socket, not per-slot; advances on apply or reject;
   * drives the unacked-queue drop-and-replay). Stamped on EVERY `encounter_change`, including
   * resolution-driven ones — a resolution comes from a non-seq `encounter_intent`, so
   * this simply carries the socket's last-recorded value unchanged in that case.
   */
  watermark: number;
}

/** A decision prompt's answer shape — see {@link PromptRequest.answerKind}. */
export type PromptAnswerKind = "options" | "direction" | "combatant" | "combatants" | "cell";

/**
 * **A prompt request** — the server→client half of the `choose` round-trip. When the
 * authority resolves an intent and a
 * `choose` atom has **no recorded answer**, resolution cannot complete: instead of
 * broadcasting steps, the server returns *this* to the **originating client**, which
 * shows a generic prompt modal, and on answer **re-submits the same intent with the
 * choice recorded** (`intent.choices[promptId] = optionId`) → steps. Keyed by
 * `promptId` so a future prompt (reactions, tech menu, save→branch) reuses this
 * transport untouched — the *shape* never changes, only what fills it.
 */
export type PromptRequest = {
  /** The acting combatant / decision-owner (echoes `NeedsDecision.who`). */
  who: string;
  /** The `choose` atom's stable prompt id — the key the answer is recorded under. */
  promptId: string;
  /** Human-readable prompt text ("the action asks: pick one"). */
  prompt: string;
  /**
   * The decision's **short name** (`Brace`, `Overwatch`) — set by the reaction registries,
   * absent for a plain `choose`. The prompt window and the COMMS card build their question
   * headline from it ("Brace against Ronin's hit?") when the prompt carries `incomingDamage`.
   */
  title?: string;
  /**
   * An optional **one-line cost summary** (e.g. Brace's next-turn penalty) shown under the
   * damage tiles in place of the authored `prompt` sentence. Display-only; absent ⇒ no line.
   * It also gates the tiles: a damage prompt without one (Intercede, an authored offer) keeps its
   * sentence, because `incomingDamage.ifReacted` is the target's Resistance figure
   * (`hasReactionStakes`, `frontend/src/lib/encounter/ReactionStakes.tsx`).
   */
  summary?: string;
  /** The selectable options (id + label) the modal presents (`[]` for a `"direction"` decision). */
  options: PromptOption[];
  /**
   * The decision's answer shape (mirrors the rules package's
   * `NeedsDecisionSignal`/`NeedsDecision.answerKind`) — `"options"` (the default, and what an
   * omitted field means) or `"direction"` (a spatial pick — the client answers by choosing a
   * cell/heading, via the CLI's `--react-toward` or the browser's map-click mode, not a
   * listed option), or `"combatant"` (pick one character: `options` lists the candidates, each
   * id a combatant id, answered like an option — `choose_from_area`, Impale's target), or
   * `"combatants"` (pick any set of them: answered with the picked ids joined by `,`, `""` for none
   * — a `choose_from_area` with `count: "any"`, Logic Bomb), or
   * `"cell"` (pick one map space: every option carries its `cell`, the id is that cell's key,
   * answered like an option — an area deploy's site, a tied `place_adjacent` landing). The
   * browser answers both on the board (`cellPick.ts`, `unitPick.ts`); only a GM bystander's COMMS
   * card lists them.
   */
  answerKind?: PromptAnswerKind;
  /**
   * **Every slot that controls the decider combatant** (echoes the recipient set the server
   * already computes — `sendDecisionPrompt`, `backend/src/encounterRoom.ts`).
   * `who` above is a COMBATANT id, never a slot id, so a client can't gate on `who === actorId`;
   * this is the field a client tests its OWN `actorId` against to tell "am I the
   * decider, or just another recipient of this wire message" (the GM's socket receives this
   * message even when it's NOT the decider, so its
   * `RemoteEncounterController.prompt_` populates for the COMMS card's `answerPrompt` to work, but
   * the floating `PromptModal` should render only for an actual decider). Mirrors
   * `GameDecisionMessage.whoSlotIds`. Optional: absent when the deciding combatant has no
   * controlling slot at all (a bare/test room, or a GM-owned NPC with no co-drivers).
   *
   * **A LIST, while the carrier it derives from stays a scalar — deliberately opposite.**
   * Under shared control a combatant can have several controllers, and all of them must be
   * able to answer. The same test that
   * kept `Combatant.controllerSlotId` scalar makes this a list: a field's shape follows its
   * READERS, and this one's are **all membership tests** (`isOwnControlledPrompt`,
   * `deriveResolutionWait`, `CombatApp`'s PromptModal render gate, `DecisionCard`'s button
   * gate) — zero of them ask "which ONE slot," so a list costs four `.includes()` calls and no
   * rulings. The carrier has six scalar-producing readers, so its scalar earns its keep —
   * don't "fix" one to match the other.
   */
  whoSlotIds?: string[];
  /**
   * For a **damage-interception reaction** prompt (e.g. Brace): the damage the target is about to
   * take from the triggering attack, so the decider can weigh reacting *after* seeing the hit (the
   * engine rolls damage before raising the prompt). Display-only — it doesn't round-trip with the
   * answer. Absent for non-damage prompts (variable damage-type, Lock On). `type` is a `DamageType`
   * string (widened — `shared` can't import the `@lancer-vtt/domain` union). `rolled`/`ifDeclined`/
   * `ifReacted` are summed across every damage instance on a rider weapon; `breakdown`
   * carries the per-instance figures when there's more than one.
   */
  incomingDamage?: {
    type: string;
    /** Pre-mitigation rolled total, summed across every instance (before armor and any reaction). */
    rolled: number;
    /** Final HP loss if the reaction is DECLINED (armor applied, no Resistance), summed. */
    ifDeclined: number;
    /** Final HP loss if the reaction is TAKEN (e.g. Brace's Resistance — halved after armor), summed. */
    ifReacted: number;
    /**
     * Per-instance breakdown (primary first, then riders in source order) — present only for a
     * weapon carrying riders. Display-only, additive; the wire twin of `resolve.ts`'s
     * `NeedsDecision.incomingDamage.breakdown`.
     */
    breakdown?: { type: string; rolled: number; ifDeclined: number; ifReacted: number }[];
  };
  /**
   * The **original intent** that raised the prompt, echoed back verbatim so the
   * client re-submits it with the chosen `choices[promptId]` filled — the client
   * holds no resolution state, the round-trip carries it. Opaque (`EncounterIntent`)
   * — the same intent shape the client first sent.
   */
  intent: EncounterIntent;
  /**
   * **The paintable "where can this magnitude pick land" set** — the wire twin of
   * `@lancer-vtt/rules`' `NeedsDecision.reachableCells` (itself
   * mirroring `@lancer-vtt/domain`'s `Cell`, which "assigns to [`WireCell`] and back across the
   * wire seam" per that type's own doc). Display-only, like `incomingDamage` above: computed once
   * server-side (where the authored `dist`/`towardCell`/`as` are in scope), never re-derived by a
   * client. Populated ONLY for a `"direction"` prompt whose direction is engine-fixed and only the
   * MAGNITUDE is being picked (Hunter's Lunge shape) — absent for a `toward:"chosen"` pick (Siege
   * Specialist, Ace; no anchor exists yet to draw a ray toward) and every non-spatial prompt. A
   * client renders this in the board's movement-overlay vocabulary when present, and falls back to
   * its pre-existing bare-crosshair affordance when it's absent.
   */
  reachableCells?: WireCell[];
  /**
   * For a `"cell"` prompt that places one section of several (Earthshaker Shells' two debris
   * segments): section `index` (0-based) of `count`, each `size` spaces across, with `placed` the
   * cells the earlier sections were answered with. The wire twin of `@lancer-vtt/rules`'
   * `NeedsDecisionSignal.section`. The browser ghosts `placed` and confirms the last section.
   */
  section?: PromptSection;
}

/** See {@link PromptRequest.section}. */
export type PromptSection = { index: number; count: number; size: number; placed: WireCell[] };

/** One selectable option in a {@link PromptRequest} (the `choose` atom's option projected to the wire). */
export type PromptOption = {
  id: string;
  label: string;
  /** The map space this option names — set on every option of a `"cell"` prompt, absent otherwise. */
  cell?: WireCell;
}

/**
 * Sent to the **originating client only** when its `encounter_intent` needs a
 * decision (a `choose` with no recorded answer — {@link PromptRequest}). Not a
 * broadcast: only the actor who must answer receives it. The client answers by
 * re-sending `encounter_intent` with the choice recorded in the echoed intent.
 */
export type EncounterPromptMessage = {
  type: "encounter_prompt";
  prompt: PromptRequest;
  /**
   * Set when the room re-sends a still-open prompt to a socket that has just joined
   * (`EncounterRoom.join`, `connection-grace` 2.4), rather than raising it in answer to this
   * socket's own intent. A browser treats it like any prompt; a one-shot CLI connection must not
   * read it as the answer to the op it is about to send.
   */
  reoffer?: true;
}

/**
 * Why an `encounter_join` was refused. The encounter socket has one rejection the other
 * hello-gated rooms don't: its join carries an **`encounterId`** as well as a token, and
 * that id becomes a filename stem under `<world>/encounters/`. `bad_encounter_id` is the
 * id half — a malformed id (wrong type, empty, over-long, or carrying path separators /
 * `..` traversal) is refused before any room is resolved, so none is ever minted for it.
 * The two auth reasons keep their shared meaning; the
 * roster socket, which has no id, still uses the narrower {@link RoomAuthRejectReason}.
 */
export type EncounterRejectReason = RoomAuthRejectReason | "bad_encounter_id";

/**
 * Sent when an `encounter_join` is refused — its token fails to verify (absent or
 * unknown), or its `encounterId` is malformed: the socket did not bind to a slot and no
 * room was resolved. The server closes the socket right after — there is no tokenless
 * fallback. Mirrors `game_reject` / `roster_reject`.
 */
export type EncounterRejectMessage = {
  type: "encounter_reject";
  reason: EncounterRejectReason;
}

/**
 * The coarse, machine-branchable class of a rejected command/intent — carried on
 * {@link EncounterRejectedMessage} alongside the precise human reason. The server
 * already computes the exact reason at each gate; this lets a UI branch the
 * affordance (e.g. flash a token red for `range`, grey a control for `economy`)
 * without re-parsing the prose.
 *
 *  - `permission`   — the ownership gate denied it (not owner / not controller).
 *  - `economy`      — the action-economy gate (out of turn, over budget, no reaction).
 *  - `range`        — the distance/threat gate (out of weapon reach, overwatch reach).
 *  - `unresolvable` — the resolver couldn't run it (unknown combatant / weapon / action).
 *  - `illegal`      — the reducer hard-rejected it (an illegal Tier-1 transition, an
 *                     over-budget move, a footprint/occupancy/fit invariant, …).
 */
export type EncounterRejectionCategory =
  | "permission"
  | "economy"
  | "range"
  | "unresolvable"
  | "illegal";

/**
 * Sent to the **originating client only** when its `encounter_command` /
 * `encounter_intent` was rejected before it could change state — the gameplay-tier
 * counterpart of a silent no-op (the rules-following command is *hard-rejected* when
 * illegal). Without it a rejection would produce no wire signal at all — the server
 * logs the reason and drops it, so a CLI/UI sees an unchanged state and can only
 * *guess* (or worse, report the command as applied). The server relays the same reason
 * it logs — `reason` is human-readable and self-describing,
 * `category` is the coarse class. Not a broadcast (only the actor who issued the
 * rejected command is told) and not part of the `encounter_change` reconcile path.
 *
 * Distinct from {@link EncounterRejectMessage} (`encounter_reject`): that is the
 * terminal *auth-handshake* failure (a bad `encounter_join` token → the socket never
 * binds and is closed). This is a *gameplay* reject on a fully-bound socket that keeps
 * playing — the command was legal to *send*, just illegal to *apply*.
 *
 * **`watermark` is non-optional**: a rejected `encounter_command` produces no
 * `encounter_change` broadcast, so THIS is the only signal that carries the sender's
 * advanced watermark back — without it a lone rejected edit would leave the unacked
 * queue wedged until unrelated traffic happened by. Also sent for a rejected
 * `encounter_intent` (which carries no `seq`), in
 * which case it simply echoes the socket's last-recorded watermark unchanged.
 */
export type EncounterCommandRejectedMessage = {
  type: "encounter_command_rejected";
  /** The precise, human-readable reason the server computed at the gate. */
  reason: string;
  /** The coarse class of the rejection, for machine branching. */
  category: EncounterRejectionCategory;
  /** This socket's own watermark (see {@link EncounterChangeMessage.watermark}). */
  watermark: number;
}

/**
 * Broadcast to **every** client in the room when any participant drops a map ping
 * ({@link EncounterPingMessage}) — the attention-directing pulse every screen renders
 * at `at`. Ephemeral and fire-and-forget: it carries no state, is never persisted, and
 * is not part of the `encounter_change` reconcile path (a client renders a transient
 * animation and forgets it). `by` is the **server-stamped** slot id that pinged (so a
 * client could tint/label the pulse by who sent it); the wire never trusts a
 * client-asserted id, exactly like every other attributed message.
 */
export type EncounterPingEventMessage = {
  type: "encounter_ping_event";
  /** The board world point (scale-1 px) to pulse at — echoes the ping's `at`. */
  at: { x: number; y: number };
  /** The slot id that emitted the ping (server-stamped from the socket's bound slot). */
  by: string;
}

/** Broadcast to every client when a held roll is released ({@link EncounterSequenceReleaseMessage}); `by` is server-stamped. */
export type EncounterSequenceReleaseEventMessage = {
  type: "encounter_sequence_release_event";
  key: string;
  by: string;
}

/**
 * The room's hold settings and whether a GM has this encounter's board open
 * (`chained-resolution-sequence` 4.4). Sent to a joining socket and to every socket when any of it
 * changes. With no GM on the board nobody can see a hold's banner to release it, so every client
 * plays its holds straight through until a GM is back.
 */
export type EncounterSequenceStateMessage = {
  type: "encounter_sequence_state";
  autoHold: boolean;
  holdNext: boolean;
  gmOnBoard: boolean;
}

/**
 * Broadcast to every **other** client when a participant moves (or clears) their cursor
 * ({@link EncounterCursorMessage}) — the live presence-cursor stream every screen renders at
 * `at`, labelled/tinted per `by`. Ephemeral and fire-and-forget: it carries no state, is never
 * persisted, and is not part of the `encounter_change` reconcile path. `at: null` removes this
 * participant's cursor (they left the board, or their socket dropped — the server also emits a
 * null on disconnect). `by` is the **server-stamped** slot id (the wire never trusts a
 * client-asserted id); the sender is excluded from the broadcast (it has its own real cursor).
 */
export type EncounterCursorEventMessage = {
  type: "encounter_cursor_event";
  /** The board world point (scale-1 px) the participant's pointer is over, or `null` to clear it. */
  at: { x: number; y: number } | null;
  /** The slot id whose cursor moved (server-stamped from the socket's bound slot). */
  by: string;
}

/**
 * Broadcast to every **other** client when a participant updates (or clears) their live move-path
 * preview ({@link EncounterMovePreviewMessage}) — the ghost trail every screen renders for an
 * in-progress token drag, tinted per `by`. Ephemeral and fire-and-forget: it carries no state, is
 * never persisted, and is not part of the `encounter_change` reconcile path. `preview: null` removes
 * this participant's trail (they dropped/cancelled the drag, or their socket dropped — the server also
 * emits a null on disconnect). `by` is the **server-stamped** slot id (the wire never trusts a
 * client-asserted id); the sender is excluded from the broadcast (it sees its own local trail).
 */
export type EncounterMovePreviewEventMessage = {
  type: "encounter_move_preview_event";
  /** The cell keys (`"x,y"`) the participant's dragged footprint sweeps to, or `null` to clear it. */
  preview: { cells: string[] } | null;
  /** The slot id whose drag-preview changed (server-stamped from the socket's bound slot). */
  by: string;
}

/**
 * Broadcast to every **other** client when a participant moves or clears their Measure ruler
 * ({@link EncounterMeasureMessage}). Ephemeral like the move preview: `measure: null` removes it
 * (released, or the socket dropped — the server also emits a null on disconnect). `by` is the
 * server-stamped slot id; the sender is excluded (it draws its own ruler).
 */
export type EncounterMeasureEventMessage = {
  type: "encounter_measure_event";
  measure: { from: WireMeasureEnd; to: WireMeasureEnd } | null;
  by: string;
}

/**
 * Broadcast to **every** connected client (unlike the cursor/preview streams above, which exclude
 * the sender — this one has no "sender" to exclude, it's server-originated) when a declared move
 * genuinely halts a checkpoint gather, or clears once that gather resolves one way or another
 * (the table-wide "X's move awaits a reaction" notice — RAW
 * movement can pause the whole table mid-turn with no other signal a spectator would see). Ephemeral
 * and fire-and-forget: it carries no state of its own, is never persisted, and is not part of the
 * `encounter_change` reconcile path. A socket that joins while a declared move is held is re-sent
 * the notice right after its welcome (`EncounterRoom.join`, `connection-grace` 2.4), flagged
 * `reoffer`, since the room still holds that halt in its decision ledger and the notice cannot go
 * stale before the halt's own clear. `combatantId: null` clears it (the gather cleared — applied or
 * honestly rejected, either way there's nothing left paused).
 */
export type EncounterMovePausedEventMessage = {
  type: "encounter_move_paused_event";
  /** The mover whose declared move is currently halted awaiting a checkpoint decision, or `null` to clear. */
  combatantId: string | null;
  /** Set on the join-time re-send; see the type doc. Never the answer to a one-shot CLI op. */
  reoffer?: true;
}

/**
 * The answer to {@link EncounterListDecisionsMessage}: every outstanding cross-actor decision, each
 * in the exact {@link PromptRequest} shape its original `encounter_prompt` carried (echoed intent
 * included), oldest first. Sent to the requesting slot only. Same-actor prompts (Lock On, variable
 * damage type) are never listed: they park nothing, since the actor simply re-issues the action.
 */
export type EncounterDecisionsMessage = {
  type: "encounter_decisions";
  prompts: PromptRequest[];
}

/**
 * Sent to whoever may hold a copy of a cross-actor prompt when the server **withdraws** it: an
 * answer arrived but the resolution it would resume can no longer go through (the attacker's
 * action was spent by another resolution meanwhile, the turn moved on, …). The server has already
 * dropped the decision from its ledger and cleared the COMMS card (`game_decision_resolved`); a
 * client drops every listed prompt it still holds, so no window is left asking a question nobody
 * can answer. Routed like the card itself: table-wide, or the fog-narrowed decider+GM set.
 */
export type EncounterPromptWithdrawnMessage = {
  type: "encounter_prompt_withdrawn";
  promptIds: string[];
  /** Why, in the words of the rejection that retired it. */
  reason: string;
}

export type EncounterServerMessage =
  | EncounterWelcomeMessage
  | EncounterRejectMessage
  | EncounterCommandRejectedMessage
  | EncounterChangeMessage
  | EncounterPromptMessage
  | EncounterPingEventMessage
  | EncounterSequenceReleaseEventMessage
  | EncounterSequenceStateMessage
  | EncounterCursorEventMessage
  | EncounterMovePreviewEventMessage
  | EncounterMeasureEventMessage
  | EncounterMovePausedEventMessage
  | EncounterDecisionsMessage
  | EncounterPromptWithdrawnMessage
  | UndoStateMessage
  | PongMessage;