import { type Cell, type CombatantId, type EncounterState, parseCell } from "@lancer-vtt/domain";
import { isForceableIntent, loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { err, ok, WORLD_SIDECARS_PATH, type GameLoginRequest, type Result, type WorldSidecarsResponse } from "@lancer-vtt/shared";
import { optionValue, optionValues, type ParsedArgs } from "./args";
import { loadWorldPacks, resolvePacksDir, buildCompendium } from "./roster";
import { EncounterSessionError, runEncounterOnce, type EncounterDrive } from "./encounter-session";
import { findCombatant, renderEncounter } from "./encounter-view";
import { WsRosterDriver, type RosterDriver } from "./roster-driver";
import { resolveServerUrl } from "./roster-session";
import { restBaseFromWsUrl } from "./encounter-scene-verbs";
import { EXIT, type Reporter } from "./report";

/** The per-invocation context every encounter verb handler is given. */
export type EncCtx = {
  json: boolean;
  url: string;
  encounterId: string;
  /**
   * The verified slot id the resolved {@link credential} authenticated as. Identity is
   * server-stamped: the room re-attributes every command to the socket's own bound
   * slot, so this is a convenience for building command objects, never an assertion
   * the server trusts.
   */
  actorId: string;
  /** The reclaim token presented in `encounter_join` to bind the socket to `actorId`'s slot. */
  token: string;
  /**
   * The ONE credential `runEncounter` resolved for this invocation (D1,
   * `projects/lvtt-player-credential.md`) — `{ slotId, password? }` for `--as`/`LVTT_AS`,
   * `{ hostKey }` otherwise. `connectRoster` reuses this exact value so the cross-domain
   * roster-reading verbs (`add`/`edit-base`/`commit`) authenticate as the SAME identity
   * as the encounter socket, never a second, independently-resolved one.
   */
  credential: GameLoginRequest;
  /** The raw env, so `--packs`/`--server` resolve the same way `lvtt roster` resolves them. */
  env: Record<string, string | undefined>;
  /** The shared reporter bound to (`json`, "encounter"). */
  r: Reporter;
  /**
   * Set by `force <verb>` (`decisions/0209`, `gm-override-mode` 2.5): {@link drive} sends the
   * verb's action wrapped in `gm_force`, and refuses a verb that sends anything else. `sent`
   * records that a forced action went out, so `force` can refuse a verb that never drives one.
   */
  force?: { verb: string; sent: boolean };
}

/**
 * `build` under `force <verb>`: the action it builds goes out as `gm_force { intent }`. A command,
 * an undo, a reaction or an end of turn is not an action the override forces, so it's refused
 * before anything is sent.
 */
function forcedBuild(force: NonNullable<EncCtx["force"]>, build: (actorId: string, state: EncounterState) => EncounterDrive) {
  return (actorId: string, state: EncounterState): EncounterDrive => {
    const drive = build(actorId, state);
    if (drive.type !== "intent" || !isForceableIntent(drive.intent)) {
      const what = drive.type === "intent" ? `a ${drive.intent.type}` : `a ${drive.type}`;
      throw new EncounterSessionError(`force: ${force.verb} sends ${what}, which the GM override doesn't force`);
    }
    force.sent = true;
    return { type: "intent", intent: { type: "gm_force", intent: drive.intent } };
  };
}

/**
 * Resolve a `--combatant <ref>` (id or name substring) against the *current
 * authoritative state* to a combatant id, or null (with a failure already reported).
 * The state is the welcome snapshot the driver already fetched — no extra round-trip.
 * For a pre-flight read outside `drive`, where the caller returns `EXIT.failed` itself.
 * Inside a `drive` build/report callback use {@link requireCombatantId} instead.
 */
export type ResolveCombatantIdArgs = {
  ctx: EncCtx;
  state: EncounterState;
  ref: string;
  verb: string;
  /** The flag the ref came from when it is not `--combatant` (e.g. `"partner"`), named in the message. */
  flag?: string;
};

function noCombatantMessage(args: ResolveCombatantIdArgs): string {
  const { ctx, ref, verb, flag } = args;
  return `${verb}: no combatant matching ${flag ? `--${flag} ` : ""}"${ref}" in encounter ${ctx.encounterId}`;
}

export function resolveCombatantId(args: ResolveCombatantIdArgs): CombatantId | null {
  const c = findCombatant(args.state, args.ref);
  if (!c) {
    args.ctx.r.fail(noCombatantMessage(args), EXIT.failed);
    return null;
  }
  return c.id;
}

/**
 * Resolve a combatant ref inside a `drive` build/report callback, throwing an
 * {@link EncounterSessionError} on a miss. It prints nothing itself: `runEncounter`'s
 * catch reports the error once, at `EXIT.failed`. (Pairing `resolveCombatantId`, which
 * already reports, with a throw printed the reason twice.)
 */
export function requireCombatantId(args: ResolveCombatantIdArgs): CombatantId {
  const c = findCombatant(args.state, args.ref);
  if (!c) throw new EncounterSessionError(noCombatantMessage(args));
  return c.id;
}

/**
 * Parse repeated `--choice <prompt>=<optionId>` flags into a recorded-choice map — the
 * scripted source for the `choose` round-trip. Each value is `prompt=optionId`; the map
 * is sent on the intent so the authority's interpreter takes the named branch
 * deterministically (and replay reproduces it). A malformed entry (no `=`) is ignored.
 * Empty → undefined, which makes the interpreter take the first option.
 */
export function parseChoices(parsed: ParsedArgs): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const raw of optionValues(parsed, "choice")) {
    const eq = raw.indexOf("=");
    if (eq <= 0) continue;
    out[raw.slice(0, eq)] = raw.slice(eq + 1);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Parse a cell key arg **mode-aware** against the live encounter state: a square
 * encounter parses `"x,y"`, a hex encounter `"q,r"`, each tagged with its grid — so
 * the `move`/`terrain`/`edge` cell args validate in either grid. Throws an
 * {@link EncounterSessionError} (a clean usage error) on a malformed key. Call it
 * inside the `drive` build callback, which is where `state` is in hand.
 */
export function cellArg(state: EncounterState, raw: string, label: string): Cell {
  try {
    return parseCell(state, raw);
  } catch {
    throw new EncounterSessionError(`${label} must be a valid "<a,b>" cell key (got "${raw}")`);
  }
}

/**
 * Drive one operation against the room and report it. `build` returns the
 * `EncounterDrive` to send given the authoritative actor id + state (or `null`
 * for a read). `report` renders the settled result.
 *
 * **A rejection's reason goes to stderr; the board and the `--json` payload stay on stdout.**
 * The reason is emitted through `ctx.r.fail` at `EXIT.failed` — the same path `lvtt roster`'s
 * `tryApply` uses — so `lvtt encounter place … >/dev/null` still shows WHY it failed. Human
 * mode prints the board on stdout and `lvtt encounter: REJECTED — <reason>` on stderr, once.
 * `--json` mode keeps the full `{ ok:false, rejected, reason, category, state, undoState }`
 * record on stdout unchanged (scripts read `.reason`/`.category`/`.state` from it) and ALSO
 * writes `fail`'s `{ ok:false, error, rejected, category }` line to stderr, so the rule "a
 * rejection always reports on stderr" holds in both modes and a `--json >/dev/null` caller is
 * not silent either.
 */
export async function drive(
  ctx: EncCtx,
  build: ((actorId: string, state: EncounterState) => EncounterDrive) | null,
  report: (res: Awaited<ReturnType<typeof runEncounterOnce>>) => void,
): Promise<number> {
  const sent = ctx.force !== undefined && build !== null ? forcedBuild(ctx.force, build) : build;
  const res = await runEncounterOnce({ url: ctx.url, encounterId: ctx.encounterId, build: sent, actorId: ctx.actorId, token: ctx.token });
  // A rejected command/intent short-circuits the per-verb success report: the server
  // relayed the precise reason, so report THAT (and exit non-zero) instead of an
  // optimistic line that implies the command applied. This is the single home for
  // honest rejection reporting across every encounter verb (move/place/activate-unit/
  // end-turn/attack/…) — they all funnel through `drive`.
  const { rejection } = res;
  if (rejection) {
    ctx.r.out(
      () => console.log(renderEncounter(res.state)),
      { ok: false, rejected: true, reason: rejection.reason, category: rejection.category, state: res.state, undoState: res.undoState },
    );
    const message = ctx.json ? rejection.reason : `REJECTED — ${rejection.reason}`;
    return ctx.r.fail(message, EXIT.failed, { rejected: true, category: rejection.category });
  }
  // Same honesty rule one step further: a settled result carrying an unanswered `prompt`
  // applied NOTHING — the verb's report callback prints the prompt + the re-run hint, but the
  // shell only ever sees the exit code, and exit 0 there reads as "the command did its job"
  // under a shell script's `set -euo pipefail`. `EXIT.needsDecision` is the honest
  // answer; the human text and the `{ ok:false, needsDecision }` stdout payload each verb emits
  // are untouched, so `--json | jq` still hands a script what it needs to build its answer.
  report(res);
  return res.prompt || res.paused ? EXIT.needsDecision : EXIT.ok;
}

/**
 * Connect to the authoritative server's **roster** over ws — the data source for the
 * cross-domain encounter verbs (`add`'s mech spawn, `edit-base --persist-to-base`'s
 * source write-back, `commit`'s write-back). There is no local-authority roster
 * file, so these verbs require a running server, exactly like every other encounter
 * verb.
 *
 * **Authenticates with the SAME credential the encounter socket already resolved**
 * (`ctx.credential` — D1, `projects/lvtt-player-credential.md`), never a second,
 * independently-resolved credential. This is what keeps one invocation's roster
 * read and encounter write attributed to the same identity: `lvtt encounter add
 * --as alice` reads the roster AND spawns the combatant as alice, not as a mix of
 * alice and the GM. A player credential is not asserted GM here — the roster's own
 * `canIssueRoster` gate is the wall (D5): a non-owning roster read/write comes back
 * as a server rejection, never a CLI-side guess.
 *
 * The roster server base resolves from the same flags/env the `lvtt roster` family
 * uses: `--server`/`LVTT_SERVER`/`LVTT_URL` (the encounter `--url` carries a
 * `/ws/encounter` suffix, which `resolveServerUrl` path-strips, so one server URL
 * drives both).
 *
 * **The compendium must be built from the world packs, never left empty.** `spawn.ts`'s
 * `freezeSystems` no-ops on an id it can't resolve, so an empty-packs compendium silently
 * drops a pack-sourced SYSTEM's `tags` out of the spawned mech's `equippedSystems` — no
 * error, just missing effects at the table. (Talent and core-bonus content does not show
 * the same gap: `pilotEffectIds` freezes bare ids with no compendium lookup at all.)
 */
export async function connectRoster(parsed: ParsedArgs, ctx: EncCtx): Promise<RosterDriver> {
  const flagServer = optionValue(parsed, "server") ?? optionValue(parsed, "url");
  const serverUrl = resolveServerUrl(flagServer, ctx.env);
  const packsDir = resolvePacksDir(optionValue(parsed, "packs"), ctx.env);
  const packs = await loadWorldPacks(packsDir);
  return WsRosterDriver.connect({ serverUrl, credential: ctx.credential, compendium: buildCompendium(packs) });
}

/**
 * Rebuild the room's merged overlay the way the browser (`useCompendium`) and the server
 * (`WorldRooms.boot`) do: the world's sidecars over REST (`GET /api/world/sidecars`, public, so a
 * player credential reaches it too), chained and merged over `SEED_OVERLAY`. Sourced from the
 * server, never from local packs, so the CLI resolves against the exact overlay the room fires.
 * The error is the HTTP status line for the caller's `EXIT.failed`.
 */
export async function fetchWorldOverlay(ctx: Pick<EncCtx, "url">): Promise<Result<LoadedOverlay, string>> {
  const resp = await fetch(`${restBaseFromWsUrl(ctx.url)}${WORLD_SIDECARS_PATH}`);
  if (!resp.ok) return err(`the server's sidecars returned ${resp.status}`);
  const body = (await resp.json()) as WorldSidecarsResponse;
  return ok(mergeOverlays(SEED_OVERLAY, loadSidecarChain(body.sidecars.map((s) => parseSidecar(s.files)))));
}

export type EncHandler = (parsed: ParsedArgs, ctx: EncCtx) => Promise<number>;
