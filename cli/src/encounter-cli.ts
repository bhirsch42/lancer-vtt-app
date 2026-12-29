/**
 * The `lvtt encounter <verb>` command family: drives a **server-authoritative**
 * encounter room over the websocket. The CLI resolves a room URL + an `encounterId`,
 * opens a short-lived ws, submits one command (or undo/redo), reads back the
 * authoritative `EncounterState`, and reports it. The server owns the truth; this is
 * a thin intent driver, never a local authority.
 *
 * The room is named by `--encounter <id>` (env `LVTT_ENCOUNTER`, default `default`)
 * and is created on first reference.
 *
 * Every verb surfaces the reducer's bounds rather than re-enforcing them: an
 * out-of-bounds or unknown command is rejected server-side, and the CLI reports the
 * unchanged authoritative state — the same "rules live once in the reducer, surfaced
 * at every driver" discipline as the roster CLI.
 *
 * This module is the family's **entry point and verb table only**; the handlers live
 * in siblings, one per family:
 *
 *   `encounter-verb-context.ts`     the `EncCtx` every handler takes, the `drive`
 *                                   round-trip chokepoint, and the shared arg parsers
 *   `encounter-npc-info.ts`         NPC class/template/feature compendium reads + `npc-info`
 *   `encounter-roster-verbs.ts`     the encounter↔roster crossings: `add`/`remove`/
 *                                   `edit-base`/`commit`
 *   `encounter-state-verbs.ts`      reads + direct combatant-state edits
 *   `encounter-room-verbs.ts`       room-level: `undo`/`redo`/`delete-room`/`drive`/
 *                                   `resize-grid`/`environment`/`decisions`/`force-answer`
 *   `encounter-attack-verbs.ts`     attacks, tech attacks, activations, stabilize, overcharge
 *   `encounter-unit-verbs.ts`       per-unit RAW actions (hide, shutdown, mount, reload, …)
 *   `encounter-deployable-verbs.ts` drones + mines
 *   `encounter-grapple-verbs.ts`    grapple, jockey, ride
 *   `encounter-movement-verbs.ts`   `move`/`place`/`teleport`/`stand-up`/`door`
 *   `encounter-terrain-verbs.ts`    terrain authoring + generation, `render`, `edge`
 *   `encounter-scene-verbs.ts`      scenes, LOS, measure, the annotation layer
 *   `encounter-ai-verbs.ts`         `suggest`/`autoplay`/`autoresolve`/`simulate`
 *   `encounter-turn-verbs.ts`       initiative + the turn/round economy
 *   `encounter-sitrep-verbs.ts`     `sitrep`
 */
import { optionValue, type ParsedArgs } from "./args";
import { DEFAULT_ENCOUNTER_URL, EncounterSessionError, resolveEncounterUrl } from "./encounter-session";
import { RosterSessionError, authenticateCli, resolveServerUrl } from "./roster-session";
import { CredentialUsageError, resolveCredential } from "./wsRoundTrip";
import { EXIT, makeReporter } from "./report";
import { dispatchVerbs } from "./verbRouter";
import type { EncCtx, EncHandler } from "./encounter-verb-context";
import { vNpcInfo } from "./encounter-npc-info";
import { vAdd, vCommit,
  vEnd, vEditBase, vRemove, vReopen } from "./encounter-roster-verbs";
import {
  vDisclosure,
  vTokenImage,
  vGrantAction,
  vGrantMove,
  vHpDisclosure,
  vLs,
  vOvershield,
  vResource,
  vRuling,
  vSetController,
  vGrant,
  vRevoke,
  vSetHeat,
  vSetStructure,
  vSetStress,
  vSetBurn,
  vSetCharge, vSetLoaded,
  vSetHp,
  vGmDamage,
  vSetName,
  vShow,
  vStatus,
} from "./encounter-state-verbs";
import { vDecisions, vDeleteRoom, vDrive, vEnvironment, vForceAnswer, vGround, vRedo, vResizeGrid, vUndo } from "./encounter-room-verbs";
import {
  vAttack,
  vActivate,
  vBarrage,
  vEndAttack,
  vStopAsSkirmish,
  vFullTech,
  vForecastAttack,
  vOvercharge,
  vQuickTech,
  vStabilize,
} from "./encounter-attack-verbs";
import {
  vHide,
  vBootUp,
  vDisengage,
  vDismount,
  vEject,
  vEngageCompCon,
  vTakeBackCompCon,
  vMount,
  vReload,
  vSearch,
  vSelfDestruct,
  vShutDown,
} from "./encounter-unit-verbs";
import { vDeployDrone, vDeployMine, vDetectMine, vDetonateMine, vDisarmMine } from "./encounter-deployable-verbs";
import {
  vGrappleRelease,
  vGrappleBreak,
  vGrappleContest,
  vJockey,
  vJockeyMenu,
  vRide,
  vRideDismount,
  vShakeOff,
} from "./encounter-grapple-verbs";
import { vDoor, vForecastMove, vMove, vPlace, vStandUp, vTeleport } from "./encounter-movement-verbs";
import { vEdge, vRender, vTerrain } from "./encounter-terrain-verbs";
import { vAnnotate, vLos, vMeasure, vRoom, vScene } from "./encounter-scene-verbs";
import { vAutoplay, vAutoresolve, vSimulate, vSuggest } from "./encounter-ai-verbs";
import {
  vActionUse,
  vActivateUnit,
  vBoost,
  vDropPrepare,
  vEndRound,
  vEndTurn,
  vOrder,
  vPrepare,
  vRelease,
  vSetActivation,
} from "./encounter-turn-verbs";
import { vSitrep } from "./encounter-sitrep-verbs";
import { errorMessage } from "@lancer-vtt/shared";

export {
  buildNpcInfo,
  computeNpcDeployAdvisories,
  findNpcClass,
  findNpcTemplate,
  resolveOptionalFeatureRef,
} from "./encounter-npc-info";
export type { NpcDeployAdvisoryArgs, NpcInfo, NpcInfoTemplateRow } from "./encounter-npc-info";

/** Map of encounter verb → handler. */
export const ENCOUNTER_VERBS: Record<string, EncHandler> = {
  ls: vLs,
  show: vShow,
  add: vAdd,
  remove: vRemove,
  "set-hp": vSetHp,
  "set-heat": vSetHeat,
  "set-structure": vSetStructure,
  "set-stress": vSetStress,
  "set-burn": vSetBurn,
  "set-charge": vSetCharge,
  "set-loaded": vSetLoaded,
  status: vStatus,
  ruling: vRuling,
  "grant-action": vGrantAction,
  "grant-move": vGrantMove,
  resource: vResource,
  overshield: vOvershield,
  attack: vAttack,
  barrage: vBarrage,
  "end-attack": vEndAttack,
  "stop-as-skirmish": vStopAsSkirmish,
  stabilize: vStabilize,
  overcharge: vOvercharge,
  hide: vHide,
  disengage: vDisengage,
  shutdown: vShutDown,
  bootup: vBootUp,
  "engage-compcon": vEngageCompCon,
  "take-back-compcon": vTakeBackCompCon,
  "self-destruct": vSelfDestruct,
  dismount: vDismount,
  eject: vEject,
  mount: vMount,
  reload: vReload,
  search: vSearch,
  "deploy-drone": vDeployDrone,
  "deploy-mine": vDeployMine,
  "detect-mine": vDetectMine,
  "detonate-mine": vDetonateMine,
  "disarm-mine": vDisarmMine,
  "grapple-break": vGrappleBreak,
  "grapple-contest": vGrappleContest,
  "grapple-release": vGrappleRelease,
  jockey: vJockey,
  "jockey-menu": vJockeyMenu,
  damage: vGmDamage,
  "shake-off": vShakeOff,
  ride: vRide,
  "ride-dismount": vRideDismount,
  activate: vActivate,
  "quick-tech": vQuickTech,
  "full-tech": vFullTech,
  "edit-base": vEditBase,
  commit: vCommit,
  end: vEnd,
  reopen: vReopen,
  "set-name": vSetName,
  "set-controller": vSetController,
  // The arbitrary-control-grant verbs (`decisions/0179`, G-D6). Siblings of
  // `set-controller`, NOT aliases: they write only the additive CTRL/EYES lists and pass
  // the owner of record through verbatim, so no re-home, no side change, no turn-order move.
  grant: vGrant,
  revoke: vRevoke,
  disclosure: vDisclosure,
  "token-image": vTokenImage,
  "hp-disclosure": vHpDisclosure,
  move: vMove,
  place: vPlace,
  teleport: vTeleport,
  "stand-up": vStandUp,
  door: vDoor,
  terrain: vTerrain,
  render: vRender,
  edge: vEdge,
  annotate: vAnnotate,
  room: vRoom,
  scene: vScene,
  los: vLos,
  measure: vMeasure,
  "forecast-move": vForecastMove,
  "forecast-attack": vForecastAttack,
  suggest: vSuggest,
  autoplay: vAutoplay,
  autoresolve: vAutoresolve,
  simulate: vSimulate,
  order: vOrder,
  "resize-grid": vResizeGrid,
  environment: vEnvironment,
  ground: vGround,
  sitrep: vSitrep,
  "activate-unit": vActivateUnit,
  "end-turn": vEndTurn,
  boost: vBoost,
  "action-use": vActionUse,
  prepare: vPrepare,
  "drop-prepare": vDropPrepare,
  release: vRelease,
  "end-round": vEndRound,
  "set-activation": vSetActivation,
  undo: vUndo,
  redo: vRedo,
  decisions: vDecisions,
  "force-answer": vForceAnswer,
  drive: vDrive,
  force: vForce,
};

/**
 * The verbs `force` refuses up front: they run their own session loops (or answer, list or read)
 * rather than sending one action through `drive`, so there is nothing for the override to wrap.
 */
const UNFORCEABLE_VERBS: ReadonlySet<string> = new Set(["force", "drive", "force-answer", "decisions", "suggest", "autoplay", "autoresolve", "simulate"]);

/**
 * `force <verb> …` — the GM override (`decisions/0209`, `gm-override-mode` 2.5): run any action
 * verb with its action sent as `gm_force { intent }`, so the server resolves it past every rule
 * check (structure kept; spend on the unit's own turn floored at 0, none off it). `drive` does the
 * wrapping ({@link EncCtx.force}) and refuses a verb whose send is not a forceable action (a
 * command, a reaction, an end of turn); a verb that never sends one fails here. GM-only at the server.
 */
async function vForce(parsed: ParsedArgs, ctx: EncCtx): Promise<number> {
  const verb = parsed.positionals[2];
  if (verb === undefined) return ctx.r.fail("force needs a verb — e.g. `force attack <attacker> <target>`", EXIT.usage);
  const handler = ENCOUNTER_VERBS[verb];
  if (handler === undefined) return ctx.r.fail(`force: unknown encounter verb "${verb}"`, EXIT.usage);
  if (UNFORCEABLE_VERBS.has(verb)) return ctx.r.fail(`force: ${verb} sends no action the GM override forces`, EXIT.usage);
  const force = { verb, sent: false };
  const inner: ParsedArgs = { ...parsed, positionals: [parsed.positionals[0]!, ...parsed.positionals.slice(2)] };
  const code = await handler(inner, { ...ctx, force });
  if (code === EXIT.ok && !force.sent) return ctx.r.fail(`force: ${verb} sent no action for the GM override to force`, EXIT.failed);
  return code;
}

/**
 * Dispatch `lvtt encounter <verb> ...`. Resolves the room URL + id, runs the
 * verb, and surfaces transport vs operation failures with the stable exit codes.
 * `--url` flag → else `--server`/`LVTT_SERVER`/`LVTT_URL` base + `/ws/encounter`; `--encounter` flag → `LVTT_ENCOUNTER` →
 * `default`.
 */
export async function runEncounter(parsed: ParsedArgs, json: boolean, env: Record<string, string | undefined>): Promise<number> {
  const r = makeReporter(json, "encounter");
  const url = resolveEncounterUrl(optionValue(parsed, "url"), env, optionValue(parsed, "server"));

  // `npc-info` is a READ-ONLY, PACKS-LOCAL compendium read — by design it must NEVER
  // authenticate or open a websocket, so it's intercepted here, BEFORE the GM `/ws/game`
  // auth below, rather than routed through `dispatchVerbs`/`ENCOUNTER_VERBS` like every
  // other (ws-driven) encounter verb.
  if (parsed.positionals[1] === "npc-info") {
    return vNpcInfo(parsed, r, env);
  }

  // `delete-room` is an encounter-**lifecycle** delete that rides the durable Game
  // command bus, NOT `/ws/encounter` — it's intercepted here for the same reason
  // `npc-info` is: it has no use for the normal per-room ws dispatch below (it never
  // joins a room at all). See {@link vDeleteRoom}.
  if (parsed.positionals[1] === "delete-room") {
    return vDeleteRoom(parsed, r, env);
  }

  // ws-driven: no load/save (the server is the authority). The verb dispatch goes
  // through the shared router; the try/catch around it keeps the encounter's
  // genuine transport-vs-op-failure classification (a ws driver concern the
  // local-authority families don't have).
  try {
    // Identity is server-authoritative: the encounter socket must present a verified
    // token, so the CLI first authenticates over `/ws/game` to obtain the credential's
    // bound slot id + reclaim token, then binds the encounter socket with that token.
    // `resolveCredential` (D1/D3/D4, `projects/lvtt-player-credential.md`) resolves
    // ONE identity for the whole invocation — `--as`/`LVTT_AS` (a player slot) or
    // `--host-key`/`LVTT_HOST_KEY` (the GM), never a mix — and the SAME resolved
    // credential is threaded to `connectRoster` below (`EncCtx.credential`) so the
    // cross-domain roster-reading verbs (`add`/`edit-base`/`commit`) can't end up
    // acting as a different identity than the encounter socket itself (D1's "one
    // invocation, one identity"). A malformed `--as`/`--host-key` combination is a
    // usage error (`CredentialUsageError`), not a transport failure. The auth call
    // itself can still fail (bad host key / unknown slot / bad password) — a
    // `RosterSessionError`, classified as a transport failure below, the same exit-3
    // contract as elsewhere.
    const flagServer = optionValue(parsed, "server") ?? optionValue(parsed, "url");
    const serverUrl = resolveServerUrl(flagServer, env);
    const credential = resolveCredential(parsed, env);
    const { slotId, token } = await authenticateCli(serverUrl, credential);

    const ctx: EncCtx = {
      json,
      url,
      encounterId: optionValue(parsed, "encounter") ?? env.LVTT_ENCOUNTER ?? "default",
      actorId: slotId,
      token,
      credential,
      env,
      r,
    };

    return await dispatchVerbs<EncCtx>({ parsed, ctx, r, subsystem: "encounter", verbs: ENCOUNTER_VERBS });
  } catch (err) {
    // A malformed --as/--host-key combination never reaches a socket — a usage
    // error, not a transport one (see `resolveCredential`'s doc comment).
    if (err instanceof CredentialUsageError) return r.fail(err.message, EXIT.usage);
    if (err instanceof EncounterSessionError) {
      // A driver-side resolution error (e.g. no combatant match) is an op failure;
      // a transport error names the URL.
      const transport = err.message.includes(url) || /timed out|websocket error|closed before/.test(err.message);
      return r.fail(err.message, transport ? EXIT.transport : EXIT.failed);
    }
    // A roster ws-auth failure (the cross-domain `add`/`edit-base` verbs read the
    // server roster under the same resolved credential) is a transport-level
    // failure — a bad host key / unknown slot, same exit-3 contract as the `lvtt
    // roster` family.
    if (err instanceof RosterSessionError) return r.fail(err.message, EXIT.transport);
    return r.fail(errorMessage(err), EXIT.failed);
  }
}

export { DEFAULT_ENCOUNTER_URL };
