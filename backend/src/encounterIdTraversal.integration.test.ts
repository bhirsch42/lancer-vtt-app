/**
 * **The `encounter_join.encounterId` path-traversal write**, walled at the seam that
 * actually matters: a hand-crafted frame over a **real websocket** against the **real
 * `backend/src/index`** server, with the load-bearing assertion on the **filesystem**,
 * not the reply.
 *
 * The bug this pins: `resolveJoin` (`index.ts`) verified the join's *token* and then handed
 * `msg.encounterId` — an unvalidated wire string — straight to `world.resolveEncounter`,
 * which reaches `FsWorldStore.snapshotPath`/`logPath`, both a bare
 * ``join(this.encountersDir(), `${id}.json`)``. `node:path.join` **normalises** `..`, so an
 * `encounterId` of `../../<name>` escapes `<world>/encounters/` — and the whole world
 * folder — and the room's first write-through lands the snapshot + forward-log wherever the
 * attacker pointed. The hello gate does not stop it: it is **role-blind and id-blind**,
 * checking only that the token verifies to a slot.
 *
 * **Why the reply is not the vulnerability, and why the assertion is on disk.** An
 * `encounter_welcome` echoing a traversal id is a *symptom*; the harm is the two files
 * outside the world folder. A test watching only the reply would keep passing if someone
 * "fixed" the echo and left the write intact. So the traversal case below drives the FULL
 * attack — join, then the `add_combatant` that triggers write-through — and only then reads
 * the filesystem. That read is what goes red without the guard (`<container>/<marker>.json`
 * exists); the reject-shape assertions come after, so a timeout can never stand in for the
 * real evidence.
 *
 * **Why an authenticated PLAYER, not the GM.** The threat model is the adversary who can
 * actually reach this: someone who legitimately logged into a slot. The ownership gate lets
 * a player `add_combatant` for a combatant its own slot controls (`canIssueEncounter`),
 * which is all that's needed to trigger the first write-through. Proving it from the GM
 * would have understated the bug.
 *
 * **The world folder is nested inside a container temp dir on purpose** — `../..` from
 * `<world>/encounters/` lands exactly in that container, so the escape is observable without
 * writing anywhere that matters. The server module is imported with a cache-busting query so
 * it boots its own `WorldRooms` against that world rather than reusing whichever
 * co-scheduled file won the `backend/src/index` singleton race (the
 * `worldScenesEndpoint.test.ts` pattern; see `testWorldEnv.ts`'s note on that race).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WS_ENCOUNTER_PATH,
  GAME_LOGIN_PATH,
  decode,
  encode,
  type EncounterClientMessage,
  type EncounterServerMessage,
  type GameLoginResponse,
} from "@lancer-vtt/shared";
import { emptyGame, type Combatant, type GameState } from "@lancer-vtt/domain";

const HOST_KEY = "test-traversal-key";
const PLAYER = "alice";

/** The marker the traversal aims at — distinctive enough to grep for if one ever escapes. */
const MARKER = "pwned-by-wire-frame-validation";
const TRAVERSAL_ID = `../../${MARKER}`;

let container: string;
let worldDir: string;
let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;

/** Poll a predicate until true (or time out) — the ws is async, settle on it. */
async function waitFor(pred: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A raw encounter-socket client: the live socket, every decoded server message, and a sender. */
type Client = {
  received: EncounterServerMessage[];
  send: (msg: EncounterClientMessage) => void;
  close: () => void;
  last: <T extends EncounterServerMessage["type"]>(type: T) => Extract<EncounterServerMessage, { type: T }> | undefined;
}

async function openEncounterSocket(): Promise<Client> {
  const ws = new WebSocket(`${baseUrl.replace("http", "ws")}${WS_ENCOUNTER_PATH}`);
  const received: EncounterServerMessage[] = [];
  ws.addEventListener("message", (ev) => {
    try {
      received.push(decode<EncounterServerMessage>(String(ev.data)));
    } catch {
      /* ignore undecodable frames */
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("encounter socket failed to open")), { once: true });
  });
  return {
    received,
    send: (msg) => ws.send(encode(msg)),
    close: () => ws.close(),
    last: (type) => [...received].reverse().find((m) => m.type === type) as never,
  };
}

/** Log a player into its seeded slot over the REST handshake, returning its reclaim token. */
async function loginAsPlayer(): Promise<string> {
  const res = await fetch(`${baseUrl}${GAME_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId: PLAYER }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as GameLoginResponse).token;
}

/** A player-owned mech — `controllerSlotId` is what lets the ownership gate pass its `add_combatant`. */
function playerMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId: PLAYER,
  };
}

beforeAll(async () => {
  // `<container>/world/` — so `../..` from `<world>/encounters/` is exactly `<container>`.
  container = await mkdtemp(join(tmpdir(), "lvtt-traversal-"));
  worldDir = join(container, "world");
  await mkdir(worldDir, { recursive: true });

  // Seed a real player slot so the REST login mints a token for a genuine, ordinary player.
  const state: GameState = {
    ...emptyGame("traversal-game", "Traversal"),
    slots: { [PLAYER]: { id: PLAYER, name: "Alice", role: "player", viewState: { activeBanner: null } } },
  };
  await writeFile(join(worldDir, "session.json"), JSON.stringify({ state }, null, 2) + "\n");

  process.env.LVTT_WORLD = worldDir;
  process.env.LVTT_HOST_KEY = HOST_KEY;
  // This world is a fresh, hand-seeded temp dir with no sidecar content — the sidecarless-boot
  // backstop would otherwise `process.exit(1)` INSIDE this in-process dynamic import, which kills
  // the whole `bun test` process (not just this test). This file's world is deliberately
  // content-less (it's testing path-traversal, not sidecar content), so the flag is the correct,
  // explicit opt-out — not a workaround.
  process.env.LVTT_ALLOW_SIDECARLESS = "1";
  // Cache-bust so this file gets its OWN booted server + world, not a co-scheduled file's singleton.
  const mod = await import(`./index?traversal=${encodeURIComponent(worldDir)}`);
  const backend = mod.default as { fetch: (req: Request) => Response | Promise<Response>; websocket: unknown };
  server = Bun.serve({ port: 0, fetch: backend.fetch, websocket: backend.websocket as never });
  baseUrl = `http://localhost:${server.port}`;
});

afterAll(async () => {
  server?.stop(true);
  delete process.env.LVTT_WORLD;
  delete process.env.LVTT_HOST_KEY;
  delete process.env.LVTT_ALLOW_SIDECARLESS;
  await rm(container, { recursive: true, force: true });
});

describe("encounter_join.encounterId — path traversal is walled at the join (wire-frame-validation Phase 1)", () => {
  test("POSITIVE CONTROL: a well-formed encounterId still joins, and its write-through lands INSIDE <world>/encounters/", async () => {
    const token = await loginAsPlayer();
    const c = await openEncounterSocket();
    c.send({ type: "encounter_join", encounterId: "enc-legit", token });
    await waitFor(() => c.last("encounter_welcome") !== undefined, "encounter_welcome for the legitimate id");
    expect(c.last("encounter_welcome")!.encounterId).toBe("enc-legit");

    // One real command, so the room actually writes through (ack-after-write).
    c.send({ type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: PLAYER, combatant: playerMech("m1") } });
    await waitFor(() => c.last("encounter_change") !== undefined, "encounter_change after add_combatant");

    expect(await Bun.file(join(worldDir, "encounters", "enc-legit.json")).exists()).toBe(true);
    expect(await Bun.file(join(container, "enc-legit.json")).exists()).toBe(false);
    c.close();
  });

  test("THE WALL: a traversal encounterId writes NOTHING outside the world folder, and is rejected at the join", async () => {
    const token = await loginAsPlayer();
    const c = await openEncounterSocket();
    c.send({ type: "encounter_join", encounterId: TRAVERSAL_ID, token });
    // Drive the *whole* attack: the join alone creates the room in memory, the command is what
    // makes it write through. Sent unconditionally — with the guard in place the socket is
    // already closed and this is inert.
    c.send({ type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: PLAYER, combatant: playerMech("m2") } });

    // Establish the window before reading an absence: the server must have ANSWERED. With the
    // guard that answer is the reject; without it, a welcome followed by the change broadcast
    // that rides the completed write. Either way, by the time this resolves the server is done.
    await waitFor(
      () => c.last("encounter_reject") !== undefined || c.last("encounter_change") !== undefined,
      "the server's answer to the traversal join (reject, or — pre-fix — the post-write change broadcast)",
    );

    // THE LOAD-BEARING ASSERTIONS — the filesystem, outside the world dir. These are what go
    // red without the guard, naming the escaped file directly.
    expect(await Bun.file(join(container, `${MARKER}.json`)).exists()).toBe(false);
    expect(await Bun.file(join(container, `${MARKER}.log`)).exists()).toBe(false);
    expect((await readdir(container)).sort()).toEqual(["world"]);

    // ...and the join is refused outright, so no room is minted for the bad id either.
    expect(c.last("encounter_welcome")).toBeUndefined();
    expect(c.last("encounter_reject")?.reason).toBe("bad_encounter_id");
    c.close();
  });

  test("a NON-STRING encounterId is refused, rather than minting a room named after its stringification", async () => {
    // The case that only exists because `decode()` is a bare `JSON.parse` with a type
    // assertion: `encounterId` is declared `string`, but nothing enforces that at the socket.
    // Unguarded these don't throw — they interpolate, so `null` quietly becomes a persisted
    // room at `<world>/encounters/null.json` and `42` becomes `42.json`. That's the same
    // "the wire decides the filename" defect as the traversal, minus the escape.
    //
    // The guard therefore narrows from `unknown`, not `string`: a `string`-typed guard would
    // itself throw on `.length` for these values, and a synchronous throw in `resolveJoin`
    // escapes the ws handler entirely (the dispatch `.catch` only covers the async path).
    // Rejecting is the behaviour; not throwing is the mechanism.
    for (const bad of [null, 42, { evil: true }, ["../../x"], ""] as unknown[]) {
      const token = await loginAsPlayer();
      const c = await openEncounterSocket();
      c.send({ type: "encounter_join", encounterId: bad as string, token });
      await waitFor(() => c.last("encounter_reject") !== undefined, `encounter_reject for ${JSON.stringify(bad)}`);
      expect(c.last("encounter_reject")!.reason).toBe("bad_encounter_id");
      expect(c.last("encounter_welcome")).toBeUndefined();
      c.close();
    }
    // The server is still serving after all of them — nothing took the process or the route down.
    const token = await loginAsPlayer();
    const c = await openEncounterSocket();
    c.send({ type: "encounter_join", encounterId: "enc-still-alive", token });
    await waitFor(() => c.last("encounter_welcome") !== undefined, "the server still accepts a good join afterwards");
    c.close();
  });

  test("defence in depth: the FsWorldStore id guard rejects a traversal id even when a caller reaches it directly", async () => {
    const { FsWorldStore } = await import("./world/fsStore");
    const store = new FsWorldStore(worldDir);
    await expect(store.writeEncounterSnapshot(TRAVERSAL_ID, { state: {} as never })).rejects.toThrow();
    await expect(store.readEncounterSnapshot("a/b")).rejects.toThrow();
    await expect(store.deleteEncounter("../../escape")).rejects.toThrow();
    expect(await Bun.file(join(container, `${MARKER}.json`)).exists()).toBe(false);
  });
});
