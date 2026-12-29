/**
 * The browser-driver E2E harness: it boots the actual backend against a seeded world,
 * serves the built SPA, launches headless Chrome (Playwright, over whatever
 * Chrome/Chromium {@link resolveChrome} finds — a system Chrome OR a Playwright-managed
 * chromium, so it runs on any Chrome-capable box), and drives the real login → pilot →
 * sheets / FORGE surfaces the way a user would, asserting on real outcomes
 * (persisted server state, undo results, computed styles).
 *
 * **Opt-in, never part of `bun test`.** The flow files are `*.e2e.ts` (bun only
 * auto-discovers `*.test.ts`/`*.spec.ts`), so the default suite stays browser-free;
 * run them explicitly with `bun run e2e` (the serial per-flow runner, `scripts/e2e.ts`)
 * or one at a time via `E2E_SKIP_BUILD=1 bun test ./e2e/<one>.e2e.ts`.
 *
 * **Browser resolution is non-fatal:** a `PLAYWRIGHT_CHROME` env override wins, then the
 * macOS system-Chrome path, then any Playwright-managed chromium; if none is found,
 * {@link resolveChrome} returns `null` and the flow files SKIP with a clear message — so a
 * machine without a browser never hard-fails.
 *
 * The backend runs as an **in-process Bun server** (mirroring the integration-test pattern
 * in `backend/src/*-cli.integration.test.ts`) using a seeded
 * {@link import("@lancer-vtt/backend") WorldRooms} over an {@link InMemoryWorldStore} — but
 * here it serves the *whole* app (REST + every ws room) so a browser can drive it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  WS_ROSTER_PATH,
  WS_ENCOUNTER_PATH,
  GAME_SLOTS_PATH,
  WORLD_PACKS_PATH,
  WORLD_ENCOUNTERS_PATH,
  decode,
  encode,
  type GameClientMessage,
  type RosterClientMessage,
  type EncounterClientMessage,
  type EncounterListResponse,
} from "@lancer-vtt/shared";
import type { RosterState } from "@lancer-vtt/domain";
import type { DiceSource, SidecarFiles } from "@lancer-vtt/rules";
import { resolve } from "node:path";
import { WorldRooms } from "../../backend/src/world/rooms";
import { InMemoryWorldStore } from "../../backend/src/world/memoryStore";
import { mountGameLogin } from "../../backend/src/testGameAuth";
import { mountUploads } from "../../backend/src/uploads";
import { mountScenes } from "../../backend/src/scenes";
import { mountWorldSidecars } from "../../backend/src/worldSidecars";
import { mountWorldCodex } from "../../backend/src/worldCodex";
import type { SessionFile, RosterFile, WorldSidecar } from "../../backend/src/world/store";
import type { RoomSocket } from "../../backend/src/commandRoom";
import { ensureBuilt, distDir } from "./vite";
import { timingMark } from "./timing";
import { slowLink } from "./slowLink";
import type { Browser, Page } from "playwright-core";
import { chromium } from "playwright-core";

/** The GM / player slot tokens the seeded world hands out (cleartext in the world folder). */
export const GM_TOKEN = "tok-gm-e2e";
export const PLAYER_TOKEN = "tok-player-e2e";
/** The player slot id every owned pilot / login binds to. */
export const PLAYER_SLOT = "pilot-1";
/** The seeded world's game name, which keys the client's remembered token in localStorage. */
export const E2E_GAME_NAME = "Browser E2E World";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/**
 * Scan the Playwright browser cache for an installed chromium and return its launchable
 * binary, or `undefined`. This is the durable fallback for when `chromium.executablePath()`
 * returns a path that doesn't exist — `playwright-core` pins one browser revision, but the
 * actually-installed `chromium-<rev>` dir (from a `playwright install` at a different
 * version) may not match, so the pinned path is empty/stale while a real browser sits in
 * the cache. We pick the highest-numbered `chromium-*` dir and probe the per-OS binary
 * layout (the `chrome-linux64`, `chrome-linux`, `chrome-mac`, and `chrome-win` subdirs).
 */
function chromeFromPlaywrightCache(): string | undefined {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  const revs = readdirSync(cache, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("chromium-"))
    // highest revision number first (`chromium-1228` > `chromium-1097`)
    .sort((a, b) => Number(b.name.slice("chromium-".length)) - Number(a.name.slice("chromium-".length)));
  for (const rev of revs) {
    const candidates = [
      join(cache, rev.name, "chrome-linux64", "chrome"),
      join(cache, rev.name, "chrome-linux", "chrome"),
      join(cache, rev.name, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      join(cache, rev.name, "chrome-win", "chrome.exe"),
    ];
    const hit = candidates.find((p) => existsSync(p));
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Resolve a launchable Chrome, in order: the `PLAYWRIGHT_CHROME` override, a system
 * Chrome/Chromium (macOS + common Linux paths), the `playwright-core`-pinned managed
 * binary, then a scan of the Playwright cache for any installed chromium (covers the
 * common case where the pinned revision doesn't match the installed one — e.g. WSL/Linux
 * with a `playwright install`). Returns `null` (not a throw) when none is found so the
 * E2E flows SKIP cleanly on a browserless machine.
 */
export function resolveChrome(): string | null {
  const override = process.env.PLAYWRIGHT_CHROME;
  if (override && existsSync(override)) return override;
  const systemChromes = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const system = systemChromes.find((p) => existsSync(p));
  if (system) return system;
  // The `playwright-core`-pinned managed chromium (if its revision is actually installed).
  try {
    const managed = chromium.executablePath();
    if (managed && existsSync(managed)) return managed;
  } catch {
    /* playwright-core with no managed browser throws — fall through */
  }
  // Last resort: any chromium sitting in the Playwright cache (revision-mismatch case).
  return chromeFromPlaywrightCache() ?? null;
}

/**
 * Launch headless Chrome at the resolved path. Caller has already checked it's non-null.
 *
 * REDUCED MOTION BY DEFAULT: every page and context this browser opens emulates
 * `prefers-reduced-motion: reduce` unless the call passes its own `reducedMotion`. The app already
 * honours the query (the command-menu slide, window open/close, the desktop boot, board token
 * tweens), and waiting out those animations was a large share of combat-flow time
 * (`projects/e2e-speed.md` Phase 3.1: `token-command-menu` 26.5 s → 18.3 s). Chrome's
 * `--force-prefers-reduced-motion` switch can't do this — Playwright's own media emulation
 * overrides it (measured) — so the default is injected at this one seam, which covers flows that
 * call `browser.newPage()` directly as well as `stack.newPage()`. A flow that asserts on an
 * animation passes `{ motion: true }` (here, or via `bootStack`'s seed); `E2E_MOTION=1` turns it off for a whole run. The 3D dice don't read the
 * query, so dice still tumble either way.

 */
export async function launchBrowser(executablePath: string, opts: { motion?: boolean } = {}): Promise<Browser> {
  timingMark("chrome_start");
  // `E2E_CHROME_ARGS` (whitespace-split) appends launch switches, e.g. hardware GL on a Linux box.
  const args = process.env.E2E_CHROME_ARGS?.split(/\s+/).filter(Boolean);
  const browser = await chromium.launch({ executablePath, headless: true, ...(args?.length ? { args } : {}) });
  timingMark("chrome_end");
  // `E2E_MOTION=1` keeps animations for a whole run — an occasional full-motion sweep still
  // exercises the races only real animation timing exposes.
  setMotion(browser, opts.motion === true);
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  const reduced = () => (motionFor.get(browser) || process.env.E2E_MOTION === "1" ? {} : { reducedMotion: "reduce" as const });
  browser.newContext = (o = {}) => newContext({ ...reduced(), ...o });
  browser.newPage = (o = {}) => newPage({ ...reduced(), ...o });
  return browser;
}

/** Per-browser "keep animations" flag, read when each page/context opens — `bootStack` resets it per stack on the shared Chrome. */
const motionFor = new WeakMap<Browser, boolean>();
function setMotion(browser: Browser, motion: boolean): void {
  motionFor.set(browser, motion);
}

/**
 * The ONE Chrome a flow process launches; every {@link bootStack} in the process shares it, and
 * Playwright's own exit hook (plus the runner's process-group reap) takes it down with the process.
 *
 * WHY not one Chrome per stack: under Bun 1.3.11, a SECOND `chromium.launch` in one process can be
 * killed by the garbage collector. Once the first Chrome is closed, a later GC finalizes its
 * child-process stdio handles and closes their fd NUMBERS again, and by then the second Chrome's
 * pipes (stderr and the fd 3/4 CDP pipe) have reused those numbers. Chrome exits when its CDP pipe
 * closes, Playwright never hears of it, and every later call (a click, `newPage`, `page.close`,
 * `browser.close`) waits out its own timeout. Measured on `npc-inspector` (two describes, two
 * stacks): 12 of 32 runs hung this way at load 3-22; a forced `Bun.gc(true)` right after the second launch hung
 * 4 of 4, and an `lsof` diff across that GC showed bun's ends of the live Chrome's fds 2/3/4 gone.
 * A `Bun.gc(true)` right after `browser.close()` does not defuse it: the handles are still
 * reachable then. With one launch per process there is no stale child to finalize.
 */
let shared: Promise<Browser> | undefined;
async function sharedBrowser(executablePath: string): Promise<Browser> {
  const current = shared ? await shared.catch(() => undefined) : undefined;
  if (current?.isConnected()) return current;
  shared = launchBrowser(executablePath);
  return shared;
}

/** SIGKILL this process's direct children running `executablePath`: the wedged-Chrome path, where Playwright can't. */
function killChildChrome(executablePath: string): void {
  for (const pid of Bun.spawnSync(["pgrep", "-P", String(process.pid)]).stdout.toString().split("\n").filter(Boolean)) {
    const command = Bun.spawnSync(["ps", "-o", "command=", "-p", pid]).stdout.toString();
    if (command.startsWith(executablePath)) process.kill(Number(pid), "SIGKILL");
  }
}

/** Teardown's hang bound: a wedged Chrome must fail the flow in seconds, not eat bun's 30s hook budget. */
const TEARDOWN_CLOSE_MS = 10000;

/** The optional pre-seeded encounters a fixture world can boot with (id → snapshot/log). */
export type SeedEncounters = Parameters<typeof InMemoryWorldStore.fixture>[0]["encounters"];

/** An extra player/GM slot a fixture can seed beyond the default GM + player (e.g. a second player for a cross-actor flow). */
export type ExtraSlot = { id: string; name: string; role: "gm" | "player"; token: string };

/**
 * A seeded fixture world: a GM slot + a player slot (+ tokens), optionally a pre-built roster +
 * encounters + extra slots + world sidecars + world packs + a campaign codex.
 * `extraSlots`/`sidecars`/`packs`/`codex` are bundled into one options object (oxlint
 * `max-params(3)`) rather than growing the positional list further.
 *
 * `packs` lands on `store.packs`, which `WorldRooms.boot` reads via `store.readPacks()` to build
 * its OWN server-side compendium (`loadCoreCompendium(validPacks)`,
 * `backend/src/world/rooms.ts`) — the compendium `requireSidecarContent` validates a staged
 * sidecar against. This is a SEPARATE seam from `bootBackend`'s `packs` parameter, which only
 * builds the wire-served `GET /api/world/packs` response the BROWSER merges into its own
 * client-side compendium. Before this existed (main-e2e-standing-reds-2026-09 item 1.1), a flow
 * passing `bootStack(..., { packs: [...] })` alone fed the browser only, so any flow that also
 * staged the real `packs/core-rulebook` sidecar (whose overlay references `npcf_*` ids —
 * `npc-features-fielded-roster` Phase 3.5) got the WHOLE sidecar dropped: the server's own
 * compendium never saw the NPC pack, so `requireSidecarContent` reported those ids as
 * unresolvable and rejected the pack-level parse for every entry, CPJ's included. **That
 * whole-drop is HISTORY as of `decisions/0135`'s 2026-09-03 amendment** — the loader now skips
 * an unresolvable entry by itself and reports it (`sidecarLoadReport`, `lvtt world sidecars`),
 * so the same mistake today costs only the `npcf_*` entries. The seam is still the one to use:
 * a flow asserting on NPC content needs that content actually loaded, not merely reported.
 */
export function seedStore(
  roster?: RosterState,
  encounters?: SeedEncounters,
  opts: { extraSlots?: ExtraSlot[]; sidecars?: WorldSidecar[]; packs?: WorldPackBytes[]; codex?: string } = {},
): InMemoryWorldStore {
  const { extraSlots = [], sidecars, packs, codex } = opts;
  const slots: Record<string, ReturnType<typeof slot>> = {
    gm: slot("gm", "GM", "gm"),
    [PLAYER_SLOT]: slot(PLAYER_SLOT, "Pilot One", "player"),
  };
  const tokens: Record<string, string> = { gm: GM_TOKEN, [PLAYER_SLOT]: PLAYER_TOKEN };
  for (const s of extraSlots) {
    slots[s.id] = slot(s.id, s.name, s.role);
    tokens[s.id] = s.token;
  }
  const session: SessionFile = {
    state: {
      schemaVersion: 1,
      id: "g",
      name: E2E_GAME_NAME,
      passwordHash: null,
      tableScene: { kind: "narrative" },
      savedRulings: {},
      backdrop: null,
      slots,
    },
    tokens,
  };
  const rosterFile: RosterFile | undefined = roster ? { state: roster } : undefined;
  // The campaign codex content file's RAW TEXT — exactly what `FsWorldStore` would read off
  // `<world>/codex.json`, so a flow seeds the real repo-versioned seed (or a fixture) through the
  // same `WorldStore.readCodex()` seam production uses, and `WorldRooms.boot` validates it once
  // the same way. Omitted ⇒ `readCodex()` answers `null` and the world boots with no codex, which
  // is the shape every other flow is in and must stay silently valid.
  return InMemoryWorldStore.fixture({ session, roster: rosterFile, encounters, sidecars, packs, codex });
}

/**
 * The full backend app over a seeded world — the real REST endpoints (slot list,
 * world packs) + every ws room (game/roster/encounter), wired exactly like
 * `backend/src/index.ts` (hello-gated rooms, closure-captured ids). Served on an
 * ephemeral port so the frontend can proxy to it.
 */
/** A GM content pack the harness serves over the world-packs channel (a `.lcp`'s filename + bytes). */
export type WorldPackBytes = { name: string; bytes: Uint8Array };

/**
 * The purchased v3 NPC fixture, as a {@link WorldPackBytes}. `npc-features-fielded-roster` Phase
 * 3.5 (`main@87ee0c0c`) folded `npcf_*`-keyed entries into `packs/core-rulebook/sidecar`, so a
 * flow that stages the real `packs/core-rulebook/sidecar` whole (`readdirSync`-style) stages this
 * pack alongside it via `bootStack`'s `packs` seed option.
 *
 * **WHY, as of `decisions/0135`'s 2026-09-03 amendment: because the harness mirrors production,
 * which carries this pack — NOT because omitting it would blank the sidecar.** It used to: an
 * unresolvable id made `requireSidecarContent` throw pack-level and drop every entry, the
 * measured "Sidecar whole-drop" (`main-e2e-standing-reds-2026-09` items 1.1 and 8, first found
 * on `custom-paint-job-intercept.e2e.ts`, then applied to 11 sibling flows). The loader now
 * skips an unresolvable entry BY ITSELF and reports it (`sidecarLoadReport`, `lvtt world
 * sidecars`), so omitting this pack today costs only the `npcf_*` entries. Keep staging it
 * regardless — a flow asserting on NPC content needs that content LOADED, and a flow asserting
 * on anything else is better off matching production than diverging from it.
 * `backend/src/world/sidecarRuntimeLoading.integration.test.ts`'s own `npcPack()` doc is this
 * helper's backend twin, same fixture and same name.
 */
export function npcPack(): WorldPackBytes {
  const path = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(path)) };
}

/**
 * The real shipped `packs/core-rulebook/sidecar/` dir, read off disk into a `SidecarFiles` map
 * (`manifest.json` plus every `overlay/*.json`, in sorted order), for `bootStack`'s `sidecars` seed:
 * `sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }]`.
 *
 * `WorldRooms.boot` does NOT auto-load this; a deployed server gets it from `sidecarAutoSync.ts`
 * syncing it onto the world folder before boot. `bootStack`'s `InMemoryWorldStore` fixture has no
 * such sync, so a flow that boots WITHOUT it resolves every action against the bare `SEED_OVERLAY`,
 * where most authored clauses are absent and an assertion on one can pass vacuously. Stage it
 * alongside {@link npcPack} (see that doc for why). Pinned by `sharedFlowHelpers.pin.test.ts`.
 */
export function readCoreRulebookSidecar(): SidecarFiles {
  const dir = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json")).sort()) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}

export async function bootBackend(
  store: InMemoryWorldStore,
  packs: WorldPackBytes[] = [],
  diceFor?: (encounterId: string) => DiceSource,
): Promise<{
  world: WorldRooms;
  server: ReturnType<typeof Bun.serve>;
  url: string;
  /**
   * The throwaway temp dir `mountUploads` is backed by. This is a **world dir**, so an upload
   * lands at `<dir>/uploads/<category>/<id>.<ext>` — note the `uploads/` segment
   * (`backend/src/uploads.ts`'s `uploadCategoryDir` = `join(worldDir, "uploads", category)`).
   * Exposed so a flow can reach into the real on-disk upload the same way an operator pruning
   * `<world>/uploads/` would, e.g. to prove the `AvatarImage` onError fallback for a portrait
   * whose file went missing independently of the roster state that still points at it.
   */
  uploadsDir: string;
  /**
   * Close every bound `/ws/game` socket at the transport level, WITHOUT a `game_kicked`
   * — the shape of a real drop (an idle path evicted mid-route, a laptop sleeping, a
   * deploy restarting the server), as distinct from an eviction, which the client is
   * deliberately meant NOT to reconnect from. Returns how many it closed.
   */
  dropGameSockets: () => number;
  /**
   * Close every bound `/ws/encounter` socket at the transport level — the `/ws/encounter`
   * twin of {@link dropGameSockets}. Returns how many it closed.
   */
  dropEncounterSockets: () => number;
  /**
   * Arm (or clear, with 0) a simulated slow link on the roster socket — every frame it sends is
   * held for `ms` and released in order. This is how a flow reaches the delayed roster loaders
   * without killing a process; see {@link slowLinkSend}.
   */
  setRosterWelcomeDelay: (ms: number) => void;
  /**
   * While `on`, refuse every NEW `/ws/encounter` connection: its `encounter_join` handshake is
   * counted (see {@link encounterJoinAttempts}) then the socket is closed immediately, WITHOUT
   * completing the join — no `encounter_welcome` ever arrives, so the client's reconnect loop
   * keeps firing and failing. This is how a flow simulates a server that is unreachable/refusing
   * for an extended outage, distinct from {@link dropEncounterSockets} (which severs an
   * already-LIVE socket once).
   */
  holdEncounterDown: (on: boolean) => void;
  /**
   * Close every bound `/ws/game`, `/ws/roster` and `/ws/encounter` socket at once, at the transport
   * level — the shape of a real wifi blip, which takes every socket the page has open together.
   * Returns how many it closed.
   */
  dropAllSockets: () => number;
  /**
   * While `on`, refuse every NEW `/ws/game`, `/ws/roster` and `/ws/encounter` connection: its hello
   * is closed at the transport level with no welcome and no reject (a reject would make the session
   * abandon, which is auth loss, not an outage). The all-sockets twin of {@link holdEncounterDown};
   * pair it with {@link dropAllSockets} to hold an outage open long enough to observe and act inside.
   */
  holdAllDown: (on: boolean) => void;
  /**
   * A monotonically increasing count of `encounter_join` messages the server has seen — the
   * WITNESS that a client is still retrying. Counted on arrival, BEFORE any hold-down refusal, so
   * it keeps advancing even while every join is being refused — a client that gave up stops
   * incrementing it; a client still retrying doesn't, regardless of whether the server is accepting.
   */
  encounterJoinAttempts: () => number;
  /**
   * Arm (or clear, with 0) a simulated slow link on the encounter socket's WELCOME — the
   * `/ws/encounter` twin of {@link setRosterWelcomeDelay}. Every frame the room sends this
   * connection (starting with `encounter_welcome`) is held for `ms` and released in order (see
   * {@link slowEncounterLinkSend}), so a flow can prove a reconnect lands correctly even at
   * real-world round-trip latency instead of racing on localhost's sub-millisecond frames.
   */
  setEncounterWelcomeDelay: (ms: number) => void;
  /**
   * Arm (or clear, with 0) a simulated slow link on the `/ws/game` socket — the login-socket twin
   * of {@link setRosterWelcomeDelay}. Every frame the Game room sends a connection (starting with
   * `game_welcome` when armed before login, or with the next frame when armed mid-connection) is
   * held for `ms` and released in order, and a room-initiated close (a kick) queues behind them.
   * This is how a flow makes a frame-ordering race on the game socket reproducible instead of
   * losing it to localhost's sub-millisecond round-trips. {@link dropGameSockets} is NOT delayed.
   */
  setGameWelcomeDelay: (ms: number) => void;
  stop: () => void;
}> {
  // `diceFor` lets a flow inject a deterministic (scripted/seeded) dice source so a combat
  // resolution is reproducible — the browser-tier analogue of the CLI scripts' `LVTT_DICE`
  // (the env path lives in `backend/src/index.ts`, which the harness's direct `WorldRooms.boot`
  // bypasses). Omitted ⇒ the default random source.
  timingMark("backend_start");
  const world = await WorldRooms.boot(store, diceFor ? { hostKey: "gm", diceFor } : { hostKey: "gm" });
  // Armed via the returned `setRosterWelcomeDelay`; read live by `slowLinkSend` at send time.
  let rosterWelcomeDelayMs = 0;
  // Armed via the returned `setEncounterWelcomeDelay`; read live by `slowEncounterLinkSend` at
  // send time — the `/ws/encounter` twin of `rosterWelcomeDelayMs` above.
  let encounterWelcomeDelayMs = 0;
  // Armed via the returned `setGameWelcomeDelay` — the `/ws/game` twin of the two above.
  let gameWelcomeDelayMs = 0;
  // Armed via the returned `holdEncounterDown`: while true, every NEW `/ws/encounter` connection
  // is refused (see the `encounter_join` branch below) — no `encounter_welcome` ever completes,
  // so the client keeps retrying against what looks like an unreachable server.
  let encounterHeldDown = false;
  // Armed via the returned `holdAllDown`: the game and roster twins of `encounterHeldDown`.
  let gameHeldDown = false;
  let rosterHeldDown = false;
  // The witness returned by `encounterJoinAttempts()` — incremented on every `encounter_join`
  // BEFORE the hold-down check, so it counts attempts that arrive even while held down.
  let encounterJoinAttemptCount = 0;
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The world-packs channel (`GET /api/world/packs`): the GM-supplied `.lcp` packs the frontend
  // merges transiently into its live compendium (npc-content). Empty by default; a flow can seed
  // an NPC pack here so the COMBAT.app DEPLOY picker has real `npc_class` data to list.
  const packsResponse = {
    packs: packs.map((p) => ({ name: p.name, bytesBase64: Buffer.from(p.bytes).toString("base64") })),
  };

  app.get("/api/health", (c) => c.json({ ok: true, service: "lancer-vtt-backend-e2e" }));
  app.get(GAME_SLOTS_PATH, (c) => c.json(world.game.slotList()));
  // REST login: the browser authenticates here, then opens the token-only `/ws/game` hello.
  mountGameLogin(app, world.game);
  // The scene (terrain-preset) library REST routes — the SAME `mountScenes` production
  // uses (`backend/src/index.ts`), so an e2e flow drives save/load through the real
  // route implementation, not a harness-only stand-in.
  mountScenes(app, world, "gm");
  app.get(WORLD_PACKS_PATH, (c) => c.json(packsResponse));
  // The campaign codex CONTENT channel — the SAME `mountWorldCodex` production uses
  // (`backend/src/index.ts`), backed by the REAL `world.codexContent()` (whatever `seedStore`'s
  // `codex` fixture seeded and `WorldRooms.boot` validated). A world with no codex answers an
  // empty entry list, so mounting it unconditionally is correct. **There is no audience split
  // anymore** — one payload, every recipient, no host key, no reveal state (`codex-v1`,
  // `decisions/0160`) — which is exactly why it must still be the shared mounter and not a
  // harness copy: a hand-rolled route here would drift from prod the moment either changed.
  mountWorldCodex(app, world);
  // The world-sidecars channel — the SAME `mountWorldSidecars` production uses, backed by the
  // REAL `world.sidecarFiles()` (whatever `seedStore`'s `sidecars` fixture seeded), so a flow
  // exercises the genuine client-side overlay-merge path. A hand-rolled harness route here would
  // silently drift from prod.
  mountWorldSidecars(app, world);
  // The encounter library LIST route: public GET only — the harness has no flow needing
  // create/delete over REST yet (encounters are seeded directly), so those two GM-gated verbs
  // from `backend/src/index.ts` aren't mirrored here.
  app.get(WORLD_ENCOUNTERS_PATH, (c) => {
    const payload: EncounterListResponse = { encounters: world.encounterSummaries() };
    return c.json(payload);
  });

  const verify = (token: string | undefined): string | undefined =>
    token === undefined || token === "" ? undefined : world.game.slotForToken(token);

  // ── /ws/game (login) ──────────────────────────────────────────────────────
  // Every bound login socket, so a flow can sever the transport the way the network
  // does — see `dropGameSockets` on the return value.
  const liveGameSockets = new Set<{ close: () => void }>();
  app.get(
    WS_GAME_PATH,
    upgradeWebSocket(() => {
      let slotId: string | undefined;
      let authenticating = false;
      let socket: { send: (d: string) => void; close: () => void } | undefined;
      // The transport-level close `dropGameSockets` uses — deliberately NOT behind the slow link,
      // since a drop is the network cutting the socket, not the room sending a frame.
      let droppable: { close: () => void } | undefined;
      // Per-connection slow link (see `slowLink`), armed by `setGameWelcomeDelay`.
      const hold = slowLink(() => gameWelcomeDelayMs);
      return {
        async onMessage(evt, ws) {
          let msg: GameClientMessage;
          try {
            msg = decode<GameClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "game_hello") {
            if (slotId !== undefined || authenticating) return;
            if (gameHeldDown) {
              // An unreachable server, not a refusal: no reject, so the client keeps retrying.
              ws.close();
              return;
            }
            authenticating = true;
            socket = { send: (d) => hold(() => ws.send(d)), close: () => hold(() => ws.close()) };
            try {
              const outcome = await world.game.hello(socket, msg);
              if (outcome.ok) {
                slotId = outcome.value.slot.id;
                droppable = { close: () => ws.close() };
                liveGameSockets.add(droppable);
              } else {
                socket.send(encode({ type: "game_reject", reason: outcome.error }));
                socket.close();
              }
            } finally {
              authenticating = false;
            }
            return;
          }
          if (slotId === undefined) return;
          void Promise.resolve(world.game.handle(slotId, msg)).catch(() => {});
        },
        onClose() {
          if (droppable !== undefined) liveGameSockets.delete(droppable);
          if (slotId !== undefined && socket !== undefined) world.game.leave(slotId, socket);
        },
      };
    }),
  );

  // ── /ws/roster (hello-gated) ──────────────────────────────────────────────
  // Every bound roster socket, for `dropAllSockets` — mirrors `liveGameSockets`.
  const liveRosterSockets = new Set<{ close: () => void }>();
  // A **simulated slow link** on the roster socket, armed by `stack.setRosterWelcomeDelay(ms)` —
  // see `slowLink` (`./slowLink.ts`) for the mechanism and why it is server-side. The delayed-loader
  // states (`useDelayedFlag`, 300ms) only render when the roster welcome takes longer than that,
  // and on localhost it arrives in single-digit milliseconds, so without this seam the "Linking to
  // the omninet…" / "Checking your hangar…" cards are unreachable in a browser test.
  const slowLinkSend = (send: (d: string) => void): ((d: string) => void) => {
    const hold = slowLink(() => rosterWelcomeDelayMs);
    return (d) => hold(() => send(d));
  };
  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
      // Capture the per-connection socket so it can be threaded into `handle` — the
      // seq-watermark tracking keys per-socket, mirroring the production `roomWebSocket`
      // dispatch in `backend/src/index.ts`.
      let socket: RoomSocket | undefined;
      let closable: { close: () => void } | undefined;
      return {
        onMessage(evt, ws) {
          let msg: RosterClientMessage;
          try {
            msg = decode<RosterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (id === undefined) {
            if (msg.type !== "roster_hello") return;
            if (rosterHeldDown) {
              ws.close();
              return;
            }
            const sid = verify(msg.token);
            if (sid === undefined) {
              ws.send(encode({ type: "roster_reject", reason: msg.token ? "bad_token" : "missing_token" }));
              ws.close();
              return;
            }
            socket = { send: slowLinkSend((d) => ws.send(d)) };
            id = world.roster.join(socket, sid);
            closable = { close: () => ws.close() };
            liveRosterSockets.add(closable);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (closable !== undefined) liveRosterSockets.delete(closable);
          if (id !== undefined) world.roster.leave(id, socket);
        },
      };
    }),
  );

  // ── /ws/encounter (hello-gated, per-room) ─────────────────────────────────
  // Every bound encounter socket, so a flow can sever the transport the way the network does —
  // mirrors `liveGameSockets`/`dropGameSockets` above exactly. A separate `{ close }` wrapper, not
  // the `RoomSocket` used for `room.join`/`room.handle` — that type only declares `send` (the room
  // never proactively closes a socket), so tracking closability needs its own small object rather
  // than widening `RoomSocket` everywhere it's used.
  const liveEncounterSockets = new Set<{ close: () => void }>();
  // A **simulated slow link** on the encounter socket, armed by `stack.setEncounterWelcomeDelay(ms)` —
  // the `/ws/encounter` twin of `slowLinkSend` above. Delays every frame the room sends this
  // connection, starting with `encounter_welcome`, so a reconnect flow can prove it lands correctly
  // at real-world round-trip latency.
  const slowEncounterLinkSend = (send: (d: string) => void): ((d: string) => void) => {
    const hold = slowLink(() => encounterWelcomeDelayMs);
    return (d) => hold(() => send(d));
  };
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
      let room: ReturnType<WorldRooms["resolveEncounter"]> | undefined;
      // Per-connection socket, threaded into `handle` for the seq-watermark tracking —
      // mirrors production `roomWebSocket`.
      let socket: RoomSocket | undefined;
      let closable: { close: () => void } | undefined;
      return {
        onMessage(evt, ws) {
          let msg: EncounterClientMessage;
          try {
            msg = decode<EncounterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (id === undefined) {
            if (msg.type !== "encounter_join") return;
            // Count the attempt BEFORE any hold-down refusal — this is the entire point of the
            // witness (`encounterJoinAttempts`): it must distinguish "still retrying" from "gave
            // up" even while every join is being refused.
            encounterJoinAttemptCount += 1;
            if (encounterHeldDown) {
              // Simulate an unreachable/refusing server: close immediately, no
              // `encounter_welcome`, so the client's retry loop keeps firing and failing.
              ws.close();
              return;
            }
            const sid = verify(msg.token);
            if (sid === undefined) {
              ws.send(encode({ type: "encounter_reject", reason: msg.token ? "bad_token" : "missing_token" }));
              ws.close();
              return;
            }
            room = world.resolveEncounter(msg.encounterId);
            socket = { send: slowEncounterLinkSend((d) => ws.send(d)) };
            id = room.join(socket, sid);
            closable = { close: () => ws.close() };
            liveEncounterSockets.add(closable);
            return;
          }
          if (room !== undefined && id !== undefined) {
            void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
          }
        },
        onClose() {
          if (closable !== undefined) liveEncounterSockets.delete(closable);
          if (room !== undefined && id !== undefined) room.leave(id, socket);
        },
      };
    }),
  );

  // The generic upload/serve routes, backed by a throwaway temp world dir so a portrait-upload
  // flow exercises the REAL POST→disk→GET loop. Registered BEFORE the SPA catch-all below (the
  // GET `/api/uploads/...` would otherwise fall through to index.html).
  const uploadsWorldDir = await mkdtemp(join(tmpdir(), "lvtt-e2e-uploads-"));
  mountUploads(app, uploadsWorldDir);

  // Serve the built SPA from this same origin (single-origin, no dev proxy in front
  // of the websockets). Any non-/api, non-/ws GET falls through to a static asset,
  // and an unmatched route serves index.html (SPA client-side routing).
  const indexHtml = Bun.file(resolve(distDir, "index.html"));
  app.get("*", async (c) => {
    const path = c.req.path === "/" ? "/index.html" : c.req.path;
    const file = Bun.file(resolve(distDir, `.${path}`));
    if (await file.exists()) return new Response(file);
    return new Response(indexHtml, { headers: { "content-type": "text/html" } });
  });

  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  const url = `http://localhost:${server.port}`;
  timingMark("backend_end");
  return {
    world,
    server,
    url,
    uploadsDir: uploadsWorldDir,
    dropGameSockets: () => {
      const sockets = [...liveGameSockets];
      liveGameSockets.clear();
      for (const s of sockets) s.close();
      return sockets.length;
    },
    dropEncounterSockets: () => {
      const sockets = [...liveEncounterSockets];
      liveEncounterSockets.clear();
      for (const s of sockets) s.close();
      return sockets.length;
    },
    setRosterWelcomeDelay: (ms: number) => {
      rosterWelcomeDelayMs = ms;
    },
    holdEncounterDown: (on: boolean) => {
      encounterHeldDown = on;
    },
    dropAllSockets: () => {
      const sockets = [...liveGameSockets, ...liveRosterSockets, ...liveEncounterSockets];
      liveGameSockets.clear();
      liveRosterSockets.clear();
      liveEncounterSockets.clear();
      for (const s of sockets) s.close();
      return sockets.length;
    },
    holdAllDown: (on: boolean) => {
      gameHeldDown = on;
      rosterHeldDown = on;
      encounterHeldDown = on;
    },
    encounterJoinAttempts: () => encounterJoinAttemptCount,
    setEncounterWelcomeDelay: (ms: number) => {
      encounterWelcomeDelayMs = ms;
    },
    setGameWelcomeDelay: (ms: number) => {
      gameWelcomeDelayMs = ms;
    },
    stop: () => {
      server.stop(true);
      void rm(uploadsWorldDir, { recursive: true, force: true });
    },
  };
}

/** The whole running stack a flow drives: a backend, a Vite frontend, a browser. */
export type Stack = {
  world: WorldRooms;
  backendUrl: string;
  frontendUrl: string;
  browser: Browser;
  /** The real on-disk WORLD dir uploaded files land under — files sit at `<dir>/uploads/<category>/<id>.<ext>`; see {@link bootBackend}'s `uploadsDir`. */
  uploadsDir: string;
  /**
   * Sever every live `/ws/game` socket at the transport level (no `game_kicked`) — the
   * shape of a real drop, so a flow can prove the client comes back on its own. Returns
   * how many sockets it closed.
   */
  dropGameSockets: () => number;
  /**
   * Sever every live `/ws/encounter` socket at the transport level — the `/ws/encounter`
   * twin of {@link dropGameSockets}, for a flow proving the COMBAT.app board survives a
   * reconnect. Returns how many sockets it closed.
   */
  dropEncounterSockets: () => number;
  /**
   * Arm (or clear, with 0) a simulated slow link on the roster socket, so a flow can reach the
   * delayed roster loaders ("Linking to the omninet…" / "Checking your hangar…") without killing
   * a process or stubbing the client. See `slowLinkSend` in `bootBackend`.
   */
  setRosterWelcomeDelay: (ms: number) => void;
  /**
   * While `on`, refuse every NEW `/ws/encounter` connection at the transport level — no
   * `encounter_welcome` ever arrives, simulating an unreachable/refusing server for an extended
   * outage. See {@link bootBackend}'s `holdEncounterDown` for the full doc.
   */
  holdEncounterDown: (on: boolean) => void;
  /** Sever every live game, roster and encounter socket at once — a wifi blip. See {@link bootBackend}'s `dropAllSockets`. */
  dropAllSockets: () => number;
  /** While `on`, refuse every new game, roster and encounter connection. See {@link bootBackend}'s `holdAllDown`. */
  holdAllDown: (on: boolean) => void;
  /**
   * The count of `encounter_join` messages the server has seen, counted BEFORE any hold-down
   * refusal — the witness that a client is still retrying rather than having given up. See
   * {@link bootBackend}'s `encounterJoinAttempts`.
   */
  encounterJoinAttempts: () => number;
  /**
   * Arm (or clear, with 0) a simulated slow link on the encounter socket's welcome/frames — the
   * `/ws/encounter` twin of {@link Stack.setRosterWelcomeDelay}. See {@link bootBackend}'s
   * `setEncounterWelcomeDelay`.
   */
  setEncounterWelcomeDelay: (ms: number) => void;
  /**
   * Arm (or clear, with 0) a simulated slow link on the `/ws/game` socket — the login-socket twin
   * of {@link Stack.setRosterWelcomeDelay}. See {@link bootBackend}'s `setGameWelcomeDelay`.
   */
  setGameWelcomeDelay: (ms: number) => void;
  /**
   * Open a tracked Chrome page. Prefer this over `stack.browser.newPage()` so a test that THROWS
   * before its own `page.close()` can't leak a live renderer: every page opened here is closed by
   * {@link Stack.closeOpenPages} (call it from an `afterEach`) and, as a final backstop, by `stop()`.
   * A page that the test already closed is harmlessly skipped on the next sweep.
   */
  newPage: () => Promise<Page>;
  /** Close every still-open tracked page (idempotent) — the per-test leak guard for an `afterEach`. */
  closeOpenPages: () => Promise<void>;
  stop: () => Promise<void>;
};

/**
 * Boot the full stack: seeded backend serving the built SPA → headless Chrome. Pass an
 * optional pre-built {@link RosterState} to seed pilots (an edit flow needs an owned pilot;
 * the new-pilot onboarding flow seeds none).
 */
export async function bootStack(
  executablePath: string,
  roster?: RosterState,
  seed?: {
    encounters?: SeedEncounters;
    /**
     * A GM-supplied `.lcp` pack, wired into BOTH the server's own compendium (`store.packs` →
     * `WorldRooms.boot`'s `loadCoreCompendium(validPacks)`, what `requireSidecarContent`
     * validates a staged `sidecars` overlay against) and the wire-served `GET /api/world/packs`
     * response the browser merges client-side (`bootBackend`'s `packsResponse`). See
     * {@link seedStore}'s doc comment for why both seams need the same bytes.
     */
    packs?: WorldPackBytes[];
    /** Extra slots beyond the default GM + player (e.g. a second player for a cross-actor flow). */
    extraSlots?: ExtraSlot[];
    /** A deterministic dice factory so a combat resolution is reproducible (the `LVTT_DICE` analogue). */
    diceFor?: (encounterId: string) => DiceSource;
    /**
     * World-level sidecar packs merged into the engine's action overlay at boot — a
     * GM-content-injection seam exercised here as a TEST fixture, so a flow can mechanize a real
     * entity id without touching `packs/core-rulebook`.
     */
    sidecars?: WorldSidecar[];
    /**
     * The campaign codex content file's raw TEXT (`<world>/codex.json`), seeded through the same
     * `WorldStore.readCodex()` seam production reads and validated once at `WorldRooms.boot`.
     * Omitted ⇒ no codex, which is what every other flow wants. See {@link seedStore}.
     */
    codex?: string;
    /** Keep the app's animations (no reduced-motion emulation) — for a flow that asserts on one. See {@link launchBrowser}. */
    motion?: boolean;
    /**
     * Keep the encounters' auto-hold on (`chained-resolution-sequence` 3.1, 4.4). Off by default, the
     * way reduced motion is on: with it on, every flow whose fight reaches a structure or overheat
     * check would park every board and the COMMS card at the hold until someone pressed Roll it, a
     * hang with no visible cause in a flow that is not about holds. Sets the server's
     * `LVTT_AUTO_HOLD`, which each encounter room reads when it is built.
     */
    holds?: boolean;
  },
): Promise<Stack> {
  await ensureBuilt();
  process.env.LVTT_AUTO_HOLD = seed?.holds === true ? "on" : "off";
  const store = seedStore(roster, seed?.encounters, {
    extraSlots: seed?.extraSlots,
    sidecars: seed?.sidecars,
    packs: seed?.packs,
    codex: seed?.codex,
  });
  const backend = await bootBackend(store, seed?.packs, seed?.diceFor);
  const browser = await sharedBrowser(executablePath);
  // The Chrome is shared across this process's stacks, so the motion default is set per stack.
  setMotion(browser, seed?.motion === true);
  // Chrome outlives this stack (see `sharedBrowser`), so `stop()` closes what the stack opened: the
  // contexts that were not there at boot, which covers `stack.browser.newPage()` pages too.
  const contextsAtBoot = new Set(browser.contexts());
  // Pages opened via `stack.newPage()` are tracked so a thrown test can't leak a live renderer —
  // a leaked renderer is what contaminates later flows in the same process.
  const tracked: Page[] = [];
  const closeOpenPages = async () => {
    const pages = tracked.splice(0); // drain — already-closed pages are no-ops below
    await Promise.all(pages.map((p) => (p.isClosed() ? Promise.resolve() : p.close().catch(() => {}))));
  };
  return {
    world: backend.world,
    backendUrl: backend.url,
    frontendUrl: backend.url,
    browser,
    uploadsDir: backend.uploadsDir,
    dropGameSockets: backend.dropGameSockets,
    dropEncounterSockets: backend.dropEncounterSockets,
    setRosterWelcomeDelay: backend.setRosterWelcomeDelay,
    holdEncounterDown: backend.holdEncounterDown,
    dropAllSockets: backend.dropAllSockets,
    holdAllDown: backend.holdAllDown,
    encounterJoinAttempts: backend.encounterJoinAttempts,
    setEncounterWelcomeDelay: backend.setEncounterWelcomeDelay,
    setGameWelcomeDelay: backend.setGameWelcomeDelay,
    newPage: async () => {
      const p = await browser.newPage();
      if (process.env.E2E_DEBUG_CONSOLE === "1") {
        p.on("console", (m) => console.log(`[browser:${m.type()}] ${m.text()}`));
        p.on("pageerror", (e) => console.log(`[browser:pageerror] ${e.message}\n${e.stack}`));
        p.on("requestfailed", (r) => console.log(`[browser:reqfail] ${r.url()} ${r.failure()?.errorText}`));
        p.on("response", (r) => { if (r.status() >= 400) console.log(`[browser:http${r.status()}] ${r.url()}`); });
      }
      tracked.push(p);
      return p;
    },
    closeOpenPages,
    stop: async () => {
      timingMark("teardown_start");
      const closeOwn = async () => {
        await closeOpenPages();
        await Promise.all(browser.contexts().filter((c) => !contextsAtBoot.has(c)).map((c) => c.close().catch(() => {})));
      };
      let bound: ReturnType<typeof setTimeout> | undefined;
      const wedged = await Promise.race([
        closeOwn().then(() => false),
        new Promise<boolean>((r) => (bound = setTimeout(() => r(true), TEARDOWN_CLOSE_MS))),
      ]);
      clearTimeout(bound);
      if (wedged) {
        // Chrome stopped answering, and Playwright can no longer close it: kill it by pid so it can't
        // outlive this process, and let the next stack in the process launch a fresh one.
        console.error(`[e2e] stack.stop(): closing pages took over ${TEARDOWN_CLOSE_MS}ms; killing this Chrome`);
        killChildChrome(executablePath);
        shared = undefined;
      }
      backend.stop();
      timingMark("teardown_end");
    },
  };
}

/** Read the backend's authoritative roster state (the real persisted source of truth). */
export function serverRoster(world: WorldRooms): RosterState {
  return world.roster.state;
}

/**
 * Poll `pred` until it's true, or throw a diagnosable timeout. This is the shared settle
 * primitive for the e2e tier — the thing every flow needs for "wait for the websocket
 * round-trip / a DOM mutation / an animation to land" instead of either (a) sampling a value
 * once right after firing an action, which races whatever async work produces the real value,
 * or (b) `page.waitForTimeout(n)`, a fixed sleep that is a race with a delay bolted on, not a
 * fix — too short and it still races, too long and every run pays the tax, and either way a
 * change in timing quietly reintroduces the bug it was "fixed" for.
 *
 * `label` is **required**, not optional: an opaque timeout is the worst failure mode in this
 * tier (you're left reaching for `E2E_DEBUG_CONSOLE=1` and re-running blind). Pass a description
 * of what's being awaited; the thrown message carries it plus the actual elapsed time.
 */
export async function waitFor(
  pred: () => boolean | Promise<boolean>,
  label: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const { timeoutMs = 10000, intervalMs = 25 } = opts;
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    const elapsed = Date.now() - start;
    if (elapsed > timeoutMs) throw new Error(`waitFor timed out after ${elapsed}ms: ${label}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/**
 * Why a flow helper closed a page on purpose (`signInWithToken`'s failed reclaim), so the next
 * {@link waitForAppBoot} on it reports that instead of a bare "page closed".
 */
export const closedBecause = new WeakMap<Page, string>();

/**
 * The bound on the FIRST wait after an SPA-boot navigation — `goto(…, "domcontentloaded")` returns
 * as soon as the HTML parses, so this one wait covers the whole bundle parse + React mount + ws
 * connect + first paint. That makes it the single most load-sensitive wait in any flow, and a
 * SHORT fixed bound on it is its own assertion-race family: nothing about the test is claiming
 * "boot finishes in 8 seconds" — the timeout is only a hang detector — so when a busy box blows
 * through it, the flow reds for a property it never meant to assert.
 *
 * Measured on a quiet Mac across 78 boots of `combat-windows`: boot lands in tens of milliseconds,
 * so the bound is ~1000x headroom, not a claim about boot speed. A generous bound costs nothing on
 * a healthy run (the wait resolves as soon as the element appears, never sleeping to the bound) and
 * only changes behaviour on a run that would otherwise have been a false red.
 *
 * Kept comfortably UNDER the flows' own per-test budgets (commonly 30s) on purpose: if boot
 * genuinely hangs, this should be what fails, with a label saying so, rather than the test-level
 * timeout firing first and reporting nothing about which wait died.
 */
export const APP_BOOT_TIMEOUT_MS = Number(process.env.E2E_BOOT_TIMEOUT_MS ?? 20000);

/**
 * Wait for one of the SPA's first post-navigation elements, under the shared {@link
 * APP_BOOT_TIMEOUT_MS} bound and with a label that survives into the failure message.
 *
 * `E2E_BOOT_TIMING=1` prints each boot's elapsed ms — the tool to re-measure with if a boot wait
 * ever starts flaking. The locator is taken structurally so this module doesn't need a playwright
 * type import.
 */
export async function waitForAppBoot(
  locator: { waitFor(opts: { timeout: number }): Promise<void>; page?(): Page },
  label: string,
): Promise<void> {
  const start = Date.now();
  try {
    await locator.waitFor({ timeout: APP_BOOT_TIMEOUT_MS });
  } catch (e) {
    const page = locator.page?.();
    const why = page ? closedBecause.get(page) : undefined;
    if (why !== undefined) throw new Error(`app boot wait "${label}": ${why}`, { cause: e });
    // Only a timeout means "did not boot"; anything else (a crash, a closed page) is passed
    // through, since it names what actually went wrong.
    if (e instanceof Error && e.name === "TimeoutError") {
      throw new Error(`app boot wait "${label}" never resolved within ${APP_BOOT_TIMEOUT_MS}ms — the SPA did not finish booting`, { cause: e });
    }
    throw new Error(`app boot wait "${label}" failed after ${Date.now() - start}ms: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  if (process.env.E2E_BOOT_TIMING === "1") {
    // eslint-disable-next-line no-console
    console.log(`[e2e:boot] ${label} ${Date.now() - start}ms`);
  }
}
