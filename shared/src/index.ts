/**
 * Shared contract between the lancer-vtt backend and frontend.
 *
 * Two surfaces live here, and they are the same system seen from two angles:
 *
 *  1. The realtime **websocket protocol** that keeps connected clients in
 *     sync across every state domain (`ClientMessage` / `ServerMessage`).
 *  2. The **command model**: every state mutation is a reified, serializable
 *     `Command`. The client→server intents that actually change state *are*
 *     commands — there is one system, not a separate "protocol" and "command"
 *     layer. Commands are applied by the authoritative reducer `apply()`, which
 *     returns the new state, the command's inverse (for undo), and the events to
 *     broadcast.
 *
 * Convention: every message and every command is a tagged union discriminated
 * on `type`. Commands are plain, JSON-round-trippable objects — they travel over
 * the wire and may be logged/replayed, so prefer ids + values over references.
 */

// This file is a thin re-export facade. Every symbol below is declared in one of
// the sibling modules; the explicit named re-exports (never `export *`) are what
// keeps a helper exported for a sibling from silently widening the public surface.

export { WS_PATH, WS_ROSTER_PATH, WS_ENCOUNTER_PATH, WS_GAME_PATH, HOST_KEY_HEADER, PROTOCOL_VERSION } from "./endpoints";

export { CLIENT_ERROR_PATH, CLIENT_ERROR_BATCH_CAP, CLIENT_ERROR_FIELD_CAP, CLIENT_ERROR_QUEUE_CAP, CLIENT_ERROR_TAIL_DEFAULT } from "./client-errors";
export type { ClientErrorSource, ClientErrorReport, ClientErrorBatch, ClientErrorAck, ClientErrorListResponse } from "./client-errors";

export { WORLD_PACKS_PATH, WORLD_SIDECARS_PATH, WORLD_SCENES_PATH, WORLD_CODEX_PATH } from "./world-content";
export type {
  WorldPackPayload,
  WorldPacksResponse,
  WorldSidecarPayload,
  WorldSidecarsResponse,
  WorldSidecarEntryIssue,
  WorldSidecarLoadEntry,
  WorldSidecarLoadReport,
  StaleWorldSidecar,
  ScenePresetPayload,
  SceneListResponse,
} from "./world-content";

export { GRID_MODES, DEFAULT_GRID_MODE, isGridMode, isSupportedGridMode, WORLD_ENCOUNTERS_PATH } from "./encounter-library";
export type { GridMode, EncounterSummary, EncounterListResponse, CreateEncounterRequest, CreateEncounterResponse } from "./encounter-library";

export { UPLOADS_PATH, MAX_UPLOAD_BYTES, ALLOWED_UPLOAD_CONTENT_TYPES, TOKEN_IMAGES_CATEGORY, PILOT_PORTRAITS_CATEGORY, MECH_PORTRAITS_CATEGORY, tokenImageUploadId, newTokenImageVersion } from "./uploads";
export type { UploadResponse } from "./uploads";

export { ok, err, unwrap, errorMessage, parseJson, parseUrl, httpOriginOf } from "./result";
export type { Result } from "./result";

export { CommandError, applyWithReducer } from "./command-bus";
export type { Batch, ApplyCtx, ApplyResult, LeafReducer, ApplyWithReducerArgs } from "./command-bus";

export type { Participant, PingMessage, PackRef, PongMessage, UndoStateMessage } from "./room-core";

export { apply } from "./presence";
export type { PresenceState, SetNameCommand, BatchCommand, Command, PresenceEvent, PresenceApplyResult, CommandMessage, UndoMessage, RedoMessage, ClientMessage, WelcomeMessage, PresenceMessage, ServerMessage } from "./presence";

export type { RosterHelloMessage, RosterCommandMessage, RosterUndoMessage, RosterRedoMessage, RosterClientMessage, RosterWelcomeMessage, RosterChangeMessage, RoomAuthRejectReason, RosterRejectMessage, RosterRejectionCategory, RosterCommandRejectedMessage, RosterServerMessage } from "./roster";

export { resolutionSource, unwrapForced, mapForcedIntent, CHOICE_CARRYING_INTENT_TYPES } from "./encounter-intents";
export type { WireCell, AttackTarget, RequestAttack, RequestActivate, GmForce, RequestBarrage, EndAttack, StopBarrageAsSkirmish, StabilizePrimary, StabilizeSecondary, RequestStabilize, RequestOvercharge, RequestFullTech, RequestHide, RequestSearch, RequestGrappleBreak, RequestGrappleContest, RequestGrappleRelease, RequestDisengage, RequestShutDown, RequestBootUp, RequestSelfDestruct, RequestDismount, RequestEject, RequestMount, RequestJockey, RequestJockeyMenu, RequestShakeOff, RequestRide, RequestRideDismount, RequestReload, MineDamageType, RequestDeployDrone, RequestDeployMine, RequestDetectMine, RequestDisarmMine, RequestDetonateMine, RequestEngageCompCon, RequestTakeBackCompCon, GmDamageType, RequestGmDamage, RequestMove, RequestEndTurn, EncounterIntent, ChoiceCarryingIntent, ReactionTowardIntent } from "./encounter-intents";

export type { EncounterJoinMessage, EncounterCommandMessage, EncounterIntentMessage, EncounterUndoMessage, EncounterRedoMessage, EncounterPingMessage, EncounterSequenceReleaseMessage, EncounterSequenceHoldNextMessage, EncounterSequenceAutoHoldMessage, EncounterSequenceReleaseEventMessage, EncounterSequenceStateMessage, EncounterCursorMessage, EncounterMovePreviewMessage, EncounterMeasureMessage, EncounterMeasureEventMessage, WireMeasureEnd, EncounterClientMessage, EncounterWelcomeMessage, EncounterChangeMessage, PromptRequest, PromptAnswerKind, PromptOption, PromptSection, EncounterPromptMessage, EncounterRejectReason, EncounterRejectMessage, EncounterRejectionCategory, EncounterCommandRejectedMessage, EncounterPingEventMessage, EncounterCursorEventMessage, EncounterMovePreviewEventMessage, EncounterMovePausedEventMessage, EncounterListDecisionsMessage, EncounterForceDecisionMessage, EncounterDecisionsMessage, EncounterPromptWithdrawnMessage, EncounterServerMessage } from "./encounter";

export { MAX_CHAT_TEXT_LENGTH, MAX_ROLL_LABEL_LENGTH, FEED_TAIL_CAP } from "./feed";
export type { FeedEntryKind, FeedEntryBase, ChatFeedEntry, RollTermGroup, RollFeedEntry, SystemFeedEvent, SystemFeedEntry, EmoteVerb, EmoteFeedEntry, FeedEntry, ChatPostMessage, ChatAppendedMessage } from "./feed";

export { BANNER_TONES, bannerTone } from "./directives";
export type { DirectiveTarget, Directive, BannerTone, DirectiveBanner, GameSetViewMessage, GameFxMessage } from "./directives";

export { GAME_SLOTS_PATH, GAME_LOGIN_PATH } from "./game";
export type { SlotListEntry, SlotListResponse, GameHelloMessage, GameCommandMessage, GameUndoMessage, GameRedoMessage, GameSetPasswordMessage, GameCheckPasswordMessage, GameDeleteRoomMessage, GameResetWorldMessage, GameClientMessage, GameWelcomeMessage, GameRejectReason, GameRejectMessage, GameLoginRequest, GameLoginResponse, GameLoginErrorResponse, GameChangeMessage, GameKickedMessage, GameViewMessage, GameFxEventMessage, GameDecisionMessage, GameDecisionResolvedMessage, GameUndoStateMessage, GamePasswordCheckMessage, GameRoomDeletedMessage, GameRoomRestoredMessage, GameWorldResetMessage, GameWorldRestoredMessage, GameServerMessage } from "./game";

export { encode, decode, decodeMessage } from "./codec";
export { resolutionNote, splitResolutionNotes } from "./resolutionNotes";
