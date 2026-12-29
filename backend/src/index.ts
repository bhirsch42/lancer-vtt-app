import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import type { WSContext } from "hono/ws";
import {
  WS_PATH,
  WS_ROSTER_PATH,
  WS_ENCOUNTER_PATH,
  WS_GAME_PATH,
  GAME_SLOTS_PATH,
  GAME_LOGIN_PATH,
  WORLD_PACKS_PATH,
  WORLD_ENCOUNTERS_PATH,
  HOST_KEY_HEADER,
  GRID_MODES,
  isSupportedGridMode,
  type WorldPacksResponse,
  type EncounterListResponse,
  type CreateEncounterRequest,
  type CreateEncounterResponse,
  encode,
  decodeMessage,
  type Result,
  type ClientMessage,
  type RosterClientMessage,
  type EncounterClientMessage,
  type GameClientMessage,
  type RoomAuthRejectReason,
  type RosterRejectMessage,
  type EncounterRejectMessage,
  type GameLoginRequest,
  type GameLoginResponse,
  type GameLoginErrorResponse,
} from "@lancer-vtt/shared";
import { randomDiceSource, scriptedDiceSource, seededDiceSource, type DiceSource } from "@lancer-vtt/rules";
import { PresenceRoom } from "./presenceRoom";
import type { EncounterRoom } from "./encounterRoom";
import type { RoomSocket } from "./commandRoom";
import { roomSocketFor } from "./roomSocket";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { resolveHostKey, noPlayerSlotsWarning, resolveWorldDir, isAllowedWsOrigin, sidecarlessBootError } from "./boot";
import { FsWorldStore, WorldRooms, syncCoreRulebookSidecar, isSafeEncounterId, staleWorldSidecars, staleSidecarWarning } from "./world";
import { readRelease } from "./clientErrors/intake";
import { candidateDistDirs } from "./clientErrors/symbolicate";
import { mountClientErrorRoutes } from "./clientErrors/routes";
import { mountUploads } from "./uploads";
import { mountScenes } from "./scenes";
import { mountWorldSidecars } from "./worldSidecars";
import { mountWorldCodex } from "./worldCodex";
import { readJsonBody } from "./httpBody";

const PORT = Number(Bun.env.PORT ?? 3001) + Number(Bun.env.LVTT_PORT_OFFSET ?? 0);

const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();

/**
 * The single in-memory presence room (`/ws`) — a `PresenceRoom`, a thin subclass of the
 * shared `CommandRoom` base, alongside the roster + encounter rooms.
 * It owns the authoritative participant list + per-actor undo over the presence `apply`,
 * and the connection lifecycle that grows/shrinks the participant set on join/leave.
 *
 * Presence stays a single global room (live connection state, never persisted). The
 * encounter side already runs per-encounter rooms with world-folder persistence, and the
 * client joins rooms by id (the GM's table scene, no hardcoded default) — see
 * CAPABILITIES.md. The authoritative-mutate-then-broadcast shape is shared across all rooms.
 */
const presenceRoom = new PresenceRoom();

/**
 * The authority dice factory for new encounter rooms. By default each room gets a
 * fresh live `randomDiceSource()`. For a **deterministic acceptance run** (the
 * scripted `lvtt` session / agent-drivability demo), set one of:
 *   - `LVTT_DICE` — a comma-separated list of raw die faces fed to a
 *     `scriptedDiceSource` (every room shares one scripted stream — intended for a
 *     single-room demo with a known roll sequence), or
 *   - `LVTT_DICE_SEED` — a numeric seed for a deterministic PRNG-backed
 *     `randomDiceSource` (per-room, never exhausts; reproducible but not a fixed
 *     sequence).
 * Neither is used in live play; both exist so an attack's outcome is reproducible
 * for the v1 acceptance capture. `LVTT_DICE` wins if both are set.
 */
function makeDiceFactory(): (encounterId: string) => DiceSource {
  const script = Bun.env.LVTT_DICE;
  if (script !== undefined && script.trim() !== "") {
    const values = script.split(",").map((s) => Number(s.trim()));
    // One shared scripted stream across rooms (the demo uses a single room).
    const shared = scriptedDiceSource(values);
    return () => shared;
  }
  const seedRaw = Bun.env.LVTT_DICE_SEED;
  if (seedRaw !== undefined && seedRaw.trim() !== "") {
    // One shared generator across every room keeps the whole run deterministic. It MUST be
    // imported from `packages/rules/src/dice.ts` rather than hand-rolled here: that is the same
    // implementation the headless direct-referee `MatchHandle` seeds from, so the live-room path
    // and the headless path draw from the literal SAME code — load-bearing for the match-level
    // parity proof (`backend/src/combat-autoresolution-parity.integration.test.ts`), which a
    // merely byte-identical copy could silently drift away from.
    const shared = seededDiceSource(Number(seedRaw));
    return () => shared;
  }
  return () => randomDiceSource();
}

/**
 * **Boot requires a GM credential**: resolve the host key, failing to boot if it's
 * present-but-blank. See {@link resolveHostKey}.
 * Defaults to `"gm"` when `LVTT_HOST_KEY` is unset, so a fresh world still boots.
 *
 * A `game_hello` carrying a
 * matching `hostKey` authenticates as the game's GM (binds to the `gm`-role slot), distinct
 * from a player picking a named slot. The world folder is the source of truth for the slots
 * themselves — this is only the operator credential.
 */
const HOST_KEY = resolveHostKey(Bun.env.LVTT_HOST_KEY);

/**
 * **The durable world folder.** The server **always** boots from an on-disk world directory and
 * **writes every command through** to it (ack-after-write, zero-loss on a clean restart).
 * There is no in-memory-singletons fallback: `LVTT_WORLD` set names the folder; unset, it
 * defaults to `<repo-root>/world` resolved from the **server module location**
 * (`import.meta.dir`, NOT the cwd — see {@link resolveWorldDir}), the gitignored `/world/`
 * convention. The dir is created (`mkdir -p`) before boot so a brand-new install boots a
 * valid empty world (a fresh folder rehydrates to an empty Game + empty roster + no
 * encounters, then the rooms write the folder back on their first command).
 *
 * The presence room (`/ws`) stays ephemeral (presence is live connection state, not durable
 * world state). The Game (`session.json`) is loaded into `world.games` and driven by the
 * Game room (`/ws/game`).
 *
 * Top-level await: Bun runs `index.ts` as an ES module, so boot completes before the server
 * begins handling sockets.
 */
const WORLD_DIR = resolveWorldDir(Bun.env.LVTT_WORLD, import.meta.dir);
await mkdir(WORLD_DIR, { recursive: true });

/**
 * **Sidecar auto-sync** — before the world
 * folder's sidecar copy is ever read (`WorldRooms.boot` below calls `store.readSidecars()`),
 * re-copy the repo's authored `packs/core-rulebook/sidecar` over the DEFAULT world's stale copy,
 * so a dev server can't silently keep serving pre-authoring-fix content. Fires only for the
 * default world (`LVTT_WORLD` unset/blank — see
 * {@link syncCoreRulebookSidecar}'s doc); a pinned `LVTT_WORLD` (saved repros, e2e worlds, prod,
 * the CLI's own throwaway scripts) is never touched, and an absent repo `packs/` source (a
 * deployed box) is a silent no-op. Validates the incoming pack through the schema gate
 * before ever touching disk — a rejected/malformed incoming pack refuses loudly and leaves the
 * world's existing copy intact rather than syncing broken content over a working world.
 */
await syncCoreRulebookSidecar(Bun.env.LVTT_WORLD, WORLD_DIR, import.meta.dir);

/**
 * **The sidecar staleness check.** After the sync, compare every world sidecar copy with the repo's
 * authored pack and warn, naming the restage command, when one differs. It never writes the world
 * (`world/sidecarStaleness.ts`); the same list reaches the GM through the sidecar load report.
 */
const staleSidecars = await staleWorldSidecars(join(import.meta.dir, "..", ".."), WORLD_DIR);
const staleWarning = staleSidecarWarning(staleSidecars);
if (staleWarning !== null) console.warn(staleWarning);

// Held in a binding (rather than inlined into `boot`) because the client-error endpoint
// appends to the same store the rooms write through — one store object, not two handles on
// the same directory.
const worldStore = new FsWorldStore(WORLD_DIR);

const world: WorldRooms = await WorldRooms.boot(worldStore, {
  diceFor: makeDiceFactory(),
  hostKey: HOST_KEY,
  // Diagnostics only — it names the file in the campaign-codex fail-to-boot message, the
  // same reason `sidecarlessBootError` below takes the dir.
  worldDir: WORLD_DIR,
  staleSidecars,
});

/**
 * Where the built frontend's sourcemaps live, and which build is running — resolved once at
 * boot because both are properties of the installation, not of a request
 * (`clientErrors/symbolicate.ts` explains the two layouts).
 */
const DIST_DIRS = candidateDistDirs(import.meta.dir);
const RELEASE_SHA = await readRelease(import.meta.dir);
console.log(
  `lancer-vtt: booted world folder ${WORLD_DIR} (roster + ${world.encounterIds().length} encounter(s); ` +
    `game "${world.games.the().state.name}"; sidecar entries accepted: ${world.sidecarAcceptedEntryCount})`,
);

/**
 * **The sidecarless-boot backstop.** A real server process
 * refuses to boot when it loaded zero real sidecar content, unless `LVTT_ALLOW_SIDECARLESS`
 * says the operator meant it. Placed here — right after `WorldRooms.boot` — rather than
 * inside `boot()`/`FsWorldStore` because many tests + `frontend/e2e/harness.ts` construct/boot
 * `WorldRooms` directly and must NOT inherit this wall; only the real server entrypoint does.
 * See {@link sidecarlessBootError} for the predicate + message. `console.error` + a non-zero
 * exit (not a thrown Error) — this is a deliberate operational refusal, not a bug.
 */
const sidecarlessError = sidecarlessBootError(WORLD_DIR, world.sidecarAcceptedEntryCount, Bun.env.LVTT_ALLOW_SIDECARLESS);
if (sidecarlessError !== null) {
  console.error(sidecarlessError);
  process.exit(1);
}

/** The roster room the ws handler drives — the world's write-through room. */
const activeRosterRoom = world.roster;

/** The Game room the ws handler drives — the world's write-through room (tokens persisted to session.json). */
const activeGameRoom = world.game;

// Zero-player warning: the server boots, but warn loudly if no
// player slots are defined yet — players can't join until the GM defines one over ws.
const noPlayersWarning = noPlayerSlotsWarning(activeGameRoom.state.slots);
if (noPlayersWarning !== null) console.warn(noPlayersWarning);

/**
 * The shape every `CommandRoom` (presence/roster/encounter) exposes to the ws layer:
 * join a socket **bound to a verified slot id** (returns that id), handle a decoded
 * message (may go async when a world store is wired), and leave on close. The
 * `roomWebSocket` helper drives exactly this surface, so every room is wired the same
 * way. (Presence overrides `join` to ignore the slot id and self-assign — it has no
 * slots; see `PresenceRoom`.)
 */
type WiredRoom<Msg> = {
  join(socket: RoomSocket, slotId: string): string;
  // `socket` is the ORIGINATING connection — the
  // roster/encounter rooms thread it into their gated apply/reject paths so a per-socket
  // seq-watermark advances and echoes correctly (a slot can hold several live sockets,
  // each with its own independent seq counter). Presence accepts and ignores it. Optional
  // (rather than required) so the many existing unit tests that call `room.handle(id, msg)`
  // directly — with no real transport to hand it a socket — keep compiling; a room simply
  // can't track/echo a watermark for a socket-less call (the real `roomWebSocket` wiring
  // below always supplies one).
  handle(id: string, msg: Msg, socket?: RoomSocket): void | Promise<void>;
  // The closing socket is passed so a slot holding several live connections (a GM on the
  // CLI *and* in a browser) drops only the one that left, not the whole slot.
  leave(id: string, socket?: RoomSocket): void;
}

/**
 * The outcome of resolving the first message on a hello-gated room: the room to join
 * + the **verified slot id** to bind to, or a typed rejection (closed-but-explained),
 * or `undefined` while the join/hello message hasn't arrived yet.
 */
type JoinResolution<Msg> =
  | { room: WiredRoom<Msg>; slotId: string }
  | { reject: RoomServerMessage }
  | undefined;

/** Any hello-gated room's `*_reject` server message (mirrors `game_reject`; closed after sending). */
type RoomServerMessage = RosterRejectMessage | EncounterRejectMessage;

/**
 * **The one place the per-connection ws wiring lives.** It captures the
 * connection→actor binding in the handler **closure** (`let id`), decodes-or-drops each
 * frame, and `void`s the (possibly async, ack-after-write) `handle` promise with a
 * single error sink.
 *
 * **CRITICAL INVARIANT — closure-captured id, NEVER a `WeakMap<WSContext>`** (CLAUDE.md):
 * Hono's Bun adapter may hand `onMessage`/`onClose` a *different* `WSContext` wrapper
 * than `onOpen` got, so a `WeakMap` keyed on the ws context silently misses on every
 * message (commands stop broadcasting). The `let id` below is per-connection closure
 * state — this is the load-bearing pattern. Any new room MUST go through this helper (or
 * mirror its `let id` capture); never reintroduce a `WeakMap` keyed on the socket.
 *
 * Two join shapes:
 *  - **eager-join** (presence): passes a constant `() => room`; the socket joins on
 *    `onOpen` with a self-assigned id. Presence has no slots, no token, no gate.
 *  - **hello-gated join** (roster, encounter):
 *    passes `resolveJoin`, which inspects the first message (`roster_hello` /
 *    `encounter_join`), **verifies its token**, and returns the room + the verified
 *    slot id to bind to — or a typed reject (the socket is sent `*_reject` and closed,
 *    never an ephemeral fallback). The socket joins on that message, bound to the
 *    verified slot.
 */
function roomWebSocket<Msg>(opts: {
  /** Decode a frame on the `Result` channel — an `!ok` frame is dropped and the socket stays open. */
  decode: (data: string) => Result<Msg>;
  label: string;
  /** Eager-join: the room a socket joins immediately on open (self-assigned id). */
  eager?: () => WiredRoom<Msg>;
  /** Hello-gated join: verify the first message's token → room + verified slot id, a reject, or undefined. */
  resolveJoin?: (msg: Msg) => JoinResolution<Msg>;
}) {
  return upgradeWebSocket(() => {
    // Per-connection closure state — the load-bearing capture (see the doc above). NOT a
    // WeakMap<WSContext>: the Bun adapter may not hand back the same wrapper per event.
    let id: string | undefined;
    let room: WiredRoom<Msg> | undefined;
    // The per-connection `RoomSocket`, captured once so `leave` drops THIS exact socket
    // from its slot's set on close (a slot may hold several — CLI + browser as one GM).
    let socket: RoomSocket | undefined;
    const dispatch = (msg: Msg): void => {
      // `socket` is always set together with `room`/`id` (both branches below assign all
      // three in the same step) — the explicit check just satisfies narrowing.
      if (room === undefined || id === undefined || socket === undefined) return;
      const onHandleError = (err: unknown): void =>
        console.error(`${opts.label}: handle failed`, err);
      // `handle` may return a promise (ack-after-write when a world store is wired);
      // broadcasting happens inside it, so we only surface an unexpected rejection.
      //
      // **Both limbs are guarded, and that is load-bearing.** No room's `handle` is `async`
      // (all four declare `void | Promise<void>`), so a throw before the first `await` is a
      // genuine SYNCHRONOUS throw — raised while evaluating `Promise.resolve`'s argument,
      // before `Promise.resolve` is ever called, so the `.catch` below cannot see it. It
      // would escape `onMessage`, pass Bun's websocket handler, and TERMINATE THE PROCESS:
      // one malformed frame from one authenticated socket ends the session for everyone
      // (measured against the real entrypoint and the deployed artifact — the in-process
      // `Bun.serve` test harness survives it, which is why it can't witness this). Both
      // limbs route to the same handler: log and survive, socket
      // stays open, no rejection frame — the sync path is indistinguishable from the async
      // one from the outside. Pinned by `wsSyncThrowContainment.integration.test.ts`.
      try {
        void Promise.resolve(room.handle(id, msg, socket)).catch(onHandleError);
      } catch (err) {
        onHandleError(err);
      }
    };
    return {
      onOpen(_evt, ws) {
        if (opts.eager === undefined) return; // hello-gated rooms join on first message
        room = opts.eager();
        // Eager (presence) rooms self-assign; the slot id arg is ignored by the override.
        // `id` is read lazily by the log line — it is assigned on the very next statement.
        socket = roomSocketFor(ws, opts.label, () => id);
        id = room.join(socket, "");
      },
      onMessage(evt, ws) {
        const decoded = opts.decode(String(evt.data));
        if (!decoded.ok) return; // decode-or-drop
        const msg = decoded.value;
        // Hello-gated join: the first message must carry a token that verifies to a slot.
        if (room === undefined && opts.resolveJoin !== undefined) {
          const resolved = opts.resolveJoin(msg);
          if (resolved === undefined) return; // not the hello/join message yet
          if ("reject" in resolved) {
            // Absent/invalid token → reject + close. No ephemeral fallback.
            ws.send(encode(resolved.reject));
            ws.close();
            return;
          }
          room = resolved.room;
          socket = roomSocketFor(ws, opts.label, () => resolved.slotId);
          id = room.join(socket, resolved.slotId);
          return; // the hello/join message itself carries no further payload
        }
        dispatch(msg);
      },
      onClose() {
        if (room !== undefined && id !== undefined) room.leave(id, socket);
      },
    };
  });
}

const app = new Hono();

app.use("/api/*", cors());

/**
 * **Allowed-origin allowlist for ws upgrades.** Read
 * once from `LVTT_ALLOWED_ORIGINS` (comma-separated). Unset ⇒ the dev default in
 * {@link isAllowedWsOrigin} (loopback origins only), so the Vite dev server + e2e
 * harness keep working without config; set it in production to the deployed origin(s).
 */
const ALLOWED_WS_ORIGINS = Bun.env.LVTT_ALLOWED_ORIGINS;

/**
 * **Origin guard** for every ws route — closes cross-site
 * WebSocket hijacking. A browser stamps `Origin` on its ws handshake; a disallowed one
 * is rejected at upgrade with a `403` (the upgrade never completes). Non-browser clients
 * (the CLI, tests) send no `Origin` and are allowed — they carry no ambient browser
 * credentials, so they aren't a CSWSH vector (see {@link isAllowedWsOrigin}). Applied to
 * `/ws`, `/ws/roster`, `/ws/encounter`, and `/ws/game` consistently.
 */
const wsOriginGuard: MiddlewareHandler = async (c, next) => {
  if (!isAllowedWsOrigin(c.req.header("origin"), ALLOWED_WS_ORIGINS)) {
    return c.text("forbidden ws origin", 403);
  }
  return next();
};

/**
 * `pid` says WHICH process answered. A harness that spawns this server on a port it picked
 * (`cli/proofs/harness.ts`, `cli/scripts/_world-harness.sh`) is only ready when the answer
 * carries its own child's pid: if another server already holds the port, this process dies
 * with EADDRINUSE while the other one keeps answering, and a readiness probe that accepts any
 * answer drives the wrong world (the `sidecar-load-flake-under-load` root cause).
 */
app.get("/api/health", (c) =>
  c.json({
    ok: true,
    service: "lancer-vtt-backend",
    pid: process.pid,
    participants: presenceRoom.participants.length,
  }),
);

/**
 * The pre-connect **slot list**. A client GETs this to
 * populate the dropdown-login *before* opening `/ws/game`: it returns the game name,
 * every slot (with `taken` = currently held by a live connection), and whether a
 * room password is required. Public lobby metadata only — never the password hash
 * or any remembered token.
 */
app.get(GAME_SLOTS_PATH, (c) => c.json(activeGameRoom.slotList()));

/**
 * The **credential→token login** REST endpoint. A
 * client POSTs the same credential a `game_hello` would carry (a reclaim `token`, the
 * GM `hostKey`, or a player `slotId` + optional `password`) and the server runs the
 * *same* checks the `/ws/game` hello does — via the shared `activeGameRoom.authenticate`
 * (the one source of truth for the credential verify + token issuance) — returning the
 * minted/reclaimed reclaim token. The client then opens `/ws/game` with a token-only
 * hello. Valid credentials → `200 { token, slotId, role }`; bad credentials
 * → `401 { reason }`.
 *
 * **No slot lock here.** `authenticate` mints/returns a
 * token *without* registering a live connection, and runs **no availability check** (not
 * even a soft one): adding an availability gate here would be the "locking at REST" the
 * design forbids, and a slot freed between login and ws-open, or a legitimate token
 * reclaim, must not be pre-rejected. The slot's single-live-connection presence is settled
 * at ws-open by **reclaim-by-eviction** — the token presented in `game_hello` evicts any
 * incumbent socket (last-connection-wins), never a reject. So this endpoint
 * only ever answers `200` or `401`; there is no `409` (no `slot_taken`).
 */
app.post(GAME_LOGIN_PATH, async (c) => {
  const parsed = await readJsonBody<GameLoginRequest>(c);
  if (!parsed.ok) return c.json({ error: "login: malformed JSON body" }, 400);
  const body = parsed.value;
  const outcome = await activeGameRoom.authenticate({
    token: body?.token,
    hostKey: body?.hostKey,
    slotId: body?.slotId,
    password: body?.password,
  });
  if (!outcome.ok) {
    const payload: GameLoginErrorResponse = { reason: outcome.error };
    return c.json(payload, 401);
  }
  const payload: GameLoginResponse = {
    token: outcome.value.token,
    slotId: outcome.value.slot.id,
    role: outcome.value.slot.role,
  };
  return c.json(payload);
});

/**
 * The **client crash-report intake**. The browser POSTs a batch of
 * raw error reports; the server symbolicates each stack against the bundle's sourcemap — which
 * only it has, and only until the next deploy overwrites it — and appends the resolved records
 * to `<world>/client-errors.jsonl`.
 *
 * **Deliberately unauthenticated**, so a crash during boot or login can still be reported;
 * `CLIENT_ERROR_PATH`'s doc in `shared/` carries the full reasoning and the caps that stand in
 * for a credential. Read `intake.ts` before changing the validation — every field here is
 * attacker-controlled.
 *
 * Always answers `202` on a parseable body, even when zero reports survived normalization: the
 * client's contract is "any 2xx means the batch is delivered, drop it", and a client that
 * cannot form a valid report will not form a better one on retry.
 *
 * Both routes are mounted from `clientErrors/routes.ts` rather than written inline, so the pair
 * is reachable — and therefore integration-testable — without this module's boot-time
 * singleton. The GET beside the POST is the GM-gated review surface behind `lvtt errors`.
 */
mountClientErrorRoutes(app, {
  store: worldStore,
  distDirs: DIST_DIRS,
  hostKey: HOST_KEY,
  release: RELEASE_SHA,
  onRecord: (line) => console.warn(line),
});

/**
 * The world content-pack endpoint. A client GETs this
 * before opening its rooms and receives the GM-supplied `.lcp` packs the world
 * server read from `<world>/packs/` (validated once at boot), each base64-encoded.
 * The client merges them **transiently** into its live Compendium — never
 * IndexedDB. A world with no `packs/` dir has no GM packs, so this returns an
 * empty list — and the client shows the absence banner.
 */
app.get(WORLD_PACKS_PATH, (c) => {
  const payload: WorldPacksResponse = {
    packs: world.packBytes().map((p) => ({
      name: p.name,
      bytesBase64: Buffer.from(p.bytes).toString("base64"),
    })),
  };
  return c.json(payload);
});

/**
 * The **campaign codex content** endpoint. Mirrors the pack endpoint above: a client GETs
 * this once and receives the entries the server read from `<world>/codex.json` and
 * validated at boot (a world with no codex answers an empty entry list — the same
 * absence-UX path an empty `packs/` takes). Read-only; the codex is authored content the
 * server never writes.
 *
 * **One payload, every recipient — no audience split.** Factored into `./worldCodex`'s
 * `mountWorldCodex` so the browser-e2e harness mounts the identical route — see that
 * module's doc comment.
 */
mountWorldCodex(app, world);

/**
 * The world sidecar-pack endpoint. Mirrors the pack endpoint just
 * above, but for the engine-logic overlay content the server already merges into its own
 * `SEED_OVERLAY` at boot — see `./worldSidecars`'s doc comment for the route + why this is a
 * shared mount function rather than inlined here.
 */
mountWorldSidecars(app, world);

/**
 * The **terrain-preset (scene) library** REST endpoints.
 * Factored into `./scenes`' `mountScenes` so the
 * browser-e2e harness can mount the identical routes against its own throwaway
 * `WorldRooms` — see that module's doc comment for the route table + the GM-only
 * write gate. Note the *load into an encounter* is NOT here — a GM client reads a
 * preset, builds the one undoable `apply_terrain_map` encounter command, and sends
 * it over the encounter ws (the command-first spine; the server gate is
 * `canIssueEncounter`).
 */
mountScenes(app, world, HOST_KEY);

/**
 * The **encounter library** REST endpoints (encounter CRUD). List is public lobby metadata;
 * create (POST) and delete (DELETE) are **GM-only** (the host key, same style of gate
 * `mountScenes`' internal `gmAuthed` uses). An encounter is created as an empty snapshot
 * carrying just its name + grid mode — combatants/terrain are built later over the
 * encounter ws. v1 only creates `2d-square`.
 */
const gmAuthed = (c: { req: { header(name: string): string | undefined } }): boolean =>
  c.req.header(HOST_KEY_HEADER) === HOST_KEY;

app.get(WORLD_ENCOUNTERS_PATH, (c) => {
  const payload: EncounterListResponse = { encounters: world.encounterSummaries() };
  return c.json(payload);
});

app.post(WORLD_ENCOUNTERS_PATH, async (c) => {
  if (!gmAuthed(c)) return c.json({ error: "encounter create is GM-only (bad or missing host key)" }, 403);
  const parsed = await readJsonBody<CreateEncounterRequest>(c);
  if (!parsed.ok) return c.json({ error: "encounter create: malformed JSON body" }, 400);
  const body = parsed.value;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name === "") return c.json({ error: "encounter create: name is required" }, 400);
  if (typeof body?.gridMode !== "string" || !isSupportedGridMode(body.gridMode)) {
    const supported = GRID_MODES.filter((g) => g.supported).map((g) => g.value).join(", ");
    return c.json({ error: `encounter create: gridMode must be one of [${supported}] (v1)` }, 400);
  }
  const encounter = await world.createEncounter(name, body.gridMode);
  const payload: CreateEncounterResponse = { encounter };
  return c.json(payload, 201);
});

app.delete(`${WORLD_ENCOUNTERS_PATH}/:id`, async (c) => {
  if (!gmAuthed(c)) return c.json({ error: "encounter delete is GM-only (bad or missing host key)" }, 403);
  const id = c.req.param("id");
  const removed = await world.deleteEncounter(id);
  if (!removed) return c.json({ error: `no encounter "${id}"` }, 404);
  return c.json({ ok: true, id });
});

/**
 * The **generic file-upload/serve** REST endpoints,
 * backed by `WORLD_DIR` (resolved the same way every other durable path is — never `cwd`).
 * Mounted from `mountUploads` (`./uploads`) so the production server and the browser-e2e
 * harness register the identical routes. See that function for the route contract.
 */
mountUploads(app, WORLD_DIR);

/**
 * The presence room websocket (`/ws`). Eager-join: a socket joins on open (which
 * also adds it to the participant list — connection lifecycle, in `PresenceRoom`).
 * Wired through the shared `roomWebSocket` helper like every other room.
 */
app.get(
  WS_PATH,
  wsOriginGuard,
  roomWebSocket<ClientMessage>({
    decode: (data) => decodeMessage<ClientMessage>(data),
    label: "presence",
    eager: () => presenceRoom,
  }),
);

/**
 * **Verify a reclaim token → its slot id.**
 * Late-bound off `activeGameRoom.slotForToken` so the roster/encounter sockets bind
 * to the same verified slot the `/ws/game` login issued — identity propagates across
 * the separate rooms without merging transports. Reading `activeGameRoom` at call
 * time (a function, not a captured value) keeps the token map current as slots change.
 * Returns `undefined` for an absent/unknown token (the caller rejects + closes — never
 * an ephemeral fallback).
 */
function verifySlotToken(token: string | undefined): string | undefined {
  if (token === undefined || token === "") return undefined;
  return activeGameRoom.slotForToken(token);
}

/** Map a verify miss to a typed reject reason: no token presented vs. presented-but-unknown. */
function authReject(token: string | undefined): RoomAuthRejectReason {
  return token === undefined || token === "" ? "missing_token" : "bad_token";
}

/**
 * The shared roster room websocket (`/ws/roster`). A separate path/room from presence
 * (roster is a distinct state domain). **Hello-gated**: the first
 * message must be a `roster_hello { token }` that verifies to a slot; the socket then
 * binds to that verified slot id (its `actorId` for every command), never a
 * self-assigned `Pilot-N`. `roster_command`/undo/redo run through the server-side
 * `applyRoster` (attributed to the bound slot) and broadcast. An absent/invalid token
 * → `roster_reject` + close.
 */
app.get(
  WS_ROSTER_PATH,
  wsOriginGuard,
  roomWebSocket<RosterClientMessage>({
    decode: (data) => decodeMessage<RosterClientMessage>(data),
    label: "roster",
    resolveJoin: (msg) => {
      if (msg.type !== "roster_hello") return undefined;
      const slotId = verifySlotToken(msg.token);
      if (slotId === undefined) return { reject: { type: "roster_reject", reason: authReject(msg.token) } };
      return { room: activeRosterRoom, slotId };
    },
  }),
);

/**
 * The shared encounter rooms websocket (`/ws/encounter`). Unlike presence, the room is
 * resolved **per connection** from the first `encounter_join` message's `encounterId`
 * (the per-room seam). **Hello-gated**: that same `encounter_join`
 * carries a `token` that must verify to a slot; the socket binds to the verified slot
 * id. The room is resolved from the world folder (rehydrated or freshly created +
 * write-through-wired). An absent/invalid token → `encounter_reject`
 * + close (no room is created for an unverified socket).
 *
 * **The `encounterId` is gated too, not just the token.**
 * The token gate is real but **id-blind**: it proves *who* is asking, never *what* they
 * asked for. The id goes on to become a filename stem under `<world>/encounters/`, and
 * `node:path.join` normalises `..`, so without this an authenticated player sending
 * `encounterId: "../../evil"` gets the room's snapshot + forward-log written
 * outside the world folder entirely. Rejecting here — before `resolveEncounter`, which
 * creates and persists a room for any id it is handed — is the primary fix; the matching
 * `assertSafeEncounterId` in `FsWorldStore` is the belt to this braces. Proof:
 * `encounterIdTraversal.integration.test.ts` (real ws, filesystem assertion).
 */
app.get(
  WS_ENCOUNTER_PATH,
  wsOriginGuard,
  roomWebSocket<EncounterClientMessage>({
    decode: (data) => decodeMessage<EncounterClientMessage>(data),
    label: "encounter",
    resolveJoin: (msg) => {
      if (msg.type !== "encounter_join") return undefined;
      const slotId = verifySlotToken(msg.token);
      if (slotId === undefined) return { reject: { type: "encounter_reject", reason: authReject(msg.token) } };
      // Auth first, then the id: an unauthenticated caller learns nothing about which ids
      // are well-formed. `isSafeEncounterId` narrows from `unknown` on purpose — `decode`
      // is a bare `JSON.parse` cast, so the declared `string` is a claim the wire never
      // honoured, and a non-string must reject rather than throw inside the ws handler.
      if (!isSafeEncounterId(msg.encounterId)) {
        return { reject: { type: "encounter_reject", reason: "bad_encounter_id" } };
      }
      const room: EncounterRoom = world.resolveEncounter(msg.encounterId);
      return { room, slotId };
    },
  }),
);

/**
 * The **Game room** websocket (the dropdown-login / identity
 * gate). A separate path/room from the other three. The first message must be a
 * **token-only** `game_hello`: the credential verify
 * lives at `POST /api/game/login`, which mints the token presented here. The room
 * verifies the token and binds this socket to its **slot id** — which becomes the
 * `actorId` the client then uses on `/ws/roster` and `/ws/encounter`. A successful
 * hello replies `game_welcome` (echoing the token + the full GameState + the slot's
 * standing view-state) and kicks any stale socket on that slot (single clear
 * presence); an absent/unknown token replies `game_reject` and closes.
 *
 * **Connection→actor binding is captured in the handler closure (`let slotId`),
 * NEVER a `WeakMap<WSContext>`** — the CLAUDE.md convention (Hono's Bun adapter may
 * hand `onMessage`/`onClose` a different `WSContext` wrapper). The `hello` is async
 * (argon2 password verify), so we serialize hellos behind a per-connection guard so
 * a client double-sending can't bind twice.
 */
app.get(
  WS_GAME_PATH,
  wsOriginGuard,
  upgradeWebSocket(() => {
    // The slot this connection authenticated as (its actor id), captured in the
    // closure. Undefined until the first successful `game_hello`. The `socket`
    // adapter is created once on the first hello and reused — `leave`/kick compare
    // it by identity, so it must be the *same* object the room registered.
    let slotId: string | undefined;
    let authenticating = false;
    let socket: { send: (data: string) => void; close: () => void } | undefined;
    return {
      async onMessage(evt, ws) {
        const decoded = decodeMessage<GameClientMessage>(String(evt.data));
        if (!decoded.ok) return; // decode-or-drop
        const msg = decoded.value;
        // The login handshake: the first message must be a `game_hello`.
        if (msg.type === "game_hello") {
          // Already bound, or a hello already in flight — ignore a duplicate.
          if (slotId !== undefined || authenticating) return;
          authenticating = true;
          socket = roomSocketFor(ws, "game", () => slotId);
          try {
            const outcome = await activeGameRoom.hello(socket, msg);
            if (outcome.ok) {
              slotId = outcome.value.slot.id;
            } else {
              ws.send(encode({ type: "game_reject", reason: outcome.error }));
              ws.close();
            }
          } catch (err) {
            console.error("game: hello failed", err);
            ws.close();
          } finally {
            authenticating = false;
          }
          return;
        }
        // Any other message requires an authenticated slot. The `game_set_view`
        // directive persists, so `handle` may go async — route it like the other
        // rooms (void the promise, swallow per-message errors). The `try` guards the
        // SYNCHRONOUS limb, which the `.catch` structurally cannot: `handle` is not
        // `async`, so a pre-`await` throw escapes here and kills the process. Same
        // shape and same log-and-survive behavior as `roomWebSocket`'s `dispatch`
        // above — see its comment for why both limbs are needed.
        if (slotId === undefined) return;
        const onHandleError = (err: unknown): void => console.error("game: handle failed", err);
        try {
          void Promise.resolve(activeGameRoom.handle(slotId, msg)).catch(onHandleError);
        } catch (err) {
          onHandleError(err);
        }
      },
      onClose() {
        if (slotId !== undefined && socket !== undefined) {
          activeGameRoom.leave(slotId, socket);
        }
      },
    };
  }),
);

// Guarded on `import.meta.main`: importing this module (e.g. from a test that
// re-serves the exported `{ fetch, websocket }` on an ephemeral port) does NOT
// bind :PORT — only the real entrypoint does, so only the real entrypoint should
// claim to be listening. Without the guard, every test file that imports this
// module prints a false "listening" claim with no server actually bound.
if (import.meta.main) {
  console.log(`lancer-vtt backend listening on http://localhost:${PORT}  (ws ${WS_PATH}, roster ${WS_ROSTER_PATH}, encounter ${WS_ENCOUNTER_PATH}, game ${WS_GAME_PATH})`);
}

/**
 * The maximum accepted inbound websocket frame, in bytes (4 MiB). Bun's `Bun.serve`
 * websocket option defaults `maxPayloadLength` to 16 MiB when unset, which is the cap that
 * would otherwise stand on **every** socket here: presence (`/ws`), roster (`/ws/roster`),
 * encounter (`/ws/encounter`), and game (`/ws/game`) all share this ONE `websocket` handler
 * object, so the cap is global and must be sized for the largest legitimate inbound frame on
 * ANY of them, not just one route.
 *
 * No image ever crosses a websocket — uploads are a separate HTTP multipart endpoint already
 * capped at {@link MAX_UPLOAD_BYTES} (5 MB), and what rides the wire afterwards is only a URL
 * string. The largest legitimate inbound frame is a terrain-authoring one: a fully-painted
 * `MAX_GRID_DIM` (64×64) board sent as one `apply_terrain_map` measures ~1.30 MB — the worst
 * case in any real validation world today is ~345 bytes. 4 MiB is ~3.2x that theoretical
 * worst case and roughly four orders of magnitude above anything a real GM's board produces,
 * while staying well under the ~16 MiB per-socket send buffer that would otherwise let one
 * oversized frame trigger a backpressure drop on every OTHER client the room relays it to
 * (the reason this cap is worth having at all — a stuck or buggy client's frame should refuse
 * loudly at the source, not silently cost every other connected client their own updates).
 *
 * That ~1.30 MB figure is the worst case a board **authored through the editor UI**
 * produces — it is NOT a reducer-enforced bound. `MAX_GRID_DIM = 64`
 * (`packages/domain/src/encounter/types.ts`) only bounds `resize_grid`
 * (`packages/domain/src/encounter/reducer.ts`); `apply_terrain_map` (the command this frame
 * carries) validates only that `mapRadius` is finite and `>= 0`, then iterates the
 * client-supplied `terrain`/`edges` objects wholesale with no size cap of its own. So 64×64
 * is a UI-shaped convention, not something the reducer itself enforces — and this ws cap is
 * what actually bounds that frame's size today (a known, deliberate gap left unfixed here).
 */
export const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;

export default {
  port: PORT,
  fetch: app.fetch,
  websocket: { ...websocket, maxPayloadLength: MAX_WS_PAYLOAD_BYTES },
};

/**
 * Test seam: the live Game room the `/ws/game` handler
 * drives. Exported so the real-ws integration test can pre-seed the slots a GM
 * would have defined (via the CLI / world folder) before driving the login
 * handshake over real `WebSocket`s. Not used in production code.
 */
export { activeGameRoom };
