/**
 * The two **cross-domain encounter verbs** — the ones that source/persist roster data
 * over **ws** against the running, authoritative server rather than any local file.
 * End to end over real websockets:
 *
 *   - `lvtt encounter add --pilot <ref>` (mech spawn): the CLI reads the pilot from
 *     the SERVER roster over ws (GM auth → `/ws/roster`), spawns the mech, and adds
 *     the combatant to the encounter — proven by the combatant appearing in the
 *     server's authoritative encounter state;
 *   - `lvtt encounter edit-base --persist-to-base --weapon <id> --pilot <ref>`: the
 *     combat-only base edit lands on the combatant AND the persist-to-base half is a
 *     `roster.equip_weapon` sent over the wire — proven by the source mech in the
 *     server roster gaining the weapon (no local file is touched);
 *   - a bad host key on the roster read half is exit-3 (transport), matching the
 *     `lvtt roster` family's contract.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton
 * `backend/src/index`) so it can't collide with the other real-ws tests over the
 * shared module / `process.env`. Mirrors `roster-cli.integration.test.ts`'s game +
 * roster ws handlers and adds the encounter room.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  WS_ROSTER_PATH,
  WS_ENCOUNTER_PATH,
  decode,
  encode,
  type GameClientMessage,
  type RosterClientMessage,
  type EncounterClientMessage,
} from "@lancer-vtt/shared";
import {
  applyRoster,
  emptyRoster,
  type Combatant,
  type RosterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { OVERWATCH_CHECKPOINT_ID } from "@lancer-vtt/rules";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { mountGameLogin } from "./testGameAuth";
import { mountWorldSidecars } from "./worldSidecars";
import type { RoomSocket } from "./commandRoom";
import type { EncounterRoom } from "./encounterRoom";
import { parseArgs } from "../../cli/src/args";
import { runEncounter } from "../../cli/src/encounter-cli";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const RIFLE = "mw_assault_rifle"; // a Main-size weapon that fits the Everest's Main mount

// A real GM NPC pack, staged into a throwaway directory (the `--packs <dir>` shape
// `add --npc`/`suggest` both read) — the same fixture `npcEncounter.integration.test.ts`
// and the `cli/proofs/` tests use. Static, read-only content shared across every
// test below, so it's staged once at module scope rather than per-test.
const PACKS_DIR = mkdtempSync(join(tmpdir(), "lvtt-encounter-cli-packs-"));
copyFileSync(
  join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"),
  join(PACKS_DIR, "lancer-npc-data-v3.lcp"),
);

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A level-2 Everest pilot (frame materialized, Main mount empty) named for spawn. */
function everestRoster(): RosterState {
  let s = emptyRoster();
  const ctx = { compendium };
  s = unwrap(applyRoster(s, { type: "create_pilot", actorId: "gm", pilotId: "p1", callsign: "RAVEN", name: "Raven", owner: null }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, ctx)).state;
  return s;
}

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Encounter CLI Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm") },
      },
      // Seed the GM reclaim token: the GM-authenticated CLI reclaims it (via the host-key
      // login's issueAndBind) and presents it on both the roster and encounter sockets so
      // the hello-gated rooms bind it to the verified GM slot.
      tokens: { gm: GM_TOKEN },
    },
    roster: { state: everestRoster() },
  });
}

/** The seeded GM reclaim token — the credential the GM-authenticated CLI's sockets bind with. */
const GM_TOKEN = "tok-gm";

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let serverUrl: string;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  // REST login endpoint: the CLI authenticates here first.
  mountGameLogin(app, world.game);
  mountWorldSidecars(app, world);

  // Game-room ws handler (login/auth) — mirrors index.ts.
  app.get(
    WS_GAME_PATH,
    upgradeWebSocket(() => {
      let slotId: string | undefined;
      let authenticating = false;
      let socket: { send: (d: string) => void; close: () => void } | undefined;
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
            authenticating = true;
            socket = { send: (d) => ws.send(d), close: () => ws.close() };
            try {
              const outcome = await world.game.hello(socket, msg);
              if (outcome.ok) slotId = outcome.value.slot.id;
              else {
                ws.send(encode({ type: "game_reject", reason: outcome.error }));
                ws.close();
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
          if (slotId !== undefined && socket !== undefined) world.game.leave(slotId, socket);
        },
      };
    }),
  );

  // Roster-room ws handler — hello-gated, mirrors index.ts: the first message must be a
  // `roster_hello { token }` that verifies via `world.game.slotForToken`; the socket binds
  // to the verified slot. An absent/invalid token → reject + close.
  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
      let socket: RoomSocket | undefined;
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
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "roster_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            socket = { send: (d) => ws.send(d) };
            id = world.roster.join(socket, slotId);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id, socket);
        },
      };
    }),
  );

  // Encounter-room ws handler — hello-gated, mirrors index.ts: the `encounter_join` carries
  // a `token` that must verify to a slot; the socket binds to the verified slot before the
  // room is resolved. An absent/invalid token → reject + close.
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let id: string | undefined;
      let socket: RoomSocket | undefined;
      return {
        onMessage(evt, ws) {
          let msg: EncounterClientMessage;
          try {
            msg = decode<EncounterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "encounter_join") {
            if (room !== undefined) return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "encounter_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            room = world.resolveEncounter(msg.encounterId);
            socket = { send: (d) => ws.send(d) };
            id = room.join(socket, slotId);
            return;
          }
          if (room === undefined || id === undefined) return;
          void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (room !== undefined && id !== undefined) room.leave(id, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  serverUrl = `ws://localhost:${server.port}`;
});

afterEach(() => {
  server.stop(true);
});

/** The source mech's loadout slot weapon ids (flattened), for terse assertions. */
function mechWeaponIds(s: RosterState): (string | null)[] {
  const mech = s.pilots.p1!.mechs[0]!;
  const loadout = mech.loadouts[mech.activeLoadoutIndex]!;
  return loadout.mounts.flatMap((m) => m.slots.map((sl) => sl.weaponId ?? null));
}

describe("Phase 2.3 — lvtt encounter add/edit-base source roster over ws (no local file)", () => {
  test("add --pilot spawns from the SERVER roster and adds the combatant to the encounter", async () => {
    const code = await runEncounter(
      parseArgs([
        "encounter",
        "add",
        "--pilot",
        "RAVEN",
        "--combatant-id",
        "atk",
        "--encounter",
        "enc-add",
      ]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0);

    // The combatant landed in the server's authoritative encounter state.
    const enc = world.resolveEncounter("enc-add");
    expect(enc.state.combatants.atk).toBeDefined();
    expect(enc.state.combatants.atk!.kind).toBe("mech");
  });

  test("edit-base --persist-to-base equips the SOURCE mech over ws (the roster half)", async () => {
    // First spawn the combatant (so edit-base has a target).
    const added = await runEncounter(
      parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", "enc-edit"]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(added).toBe(0);

    // edit-base with persist-to-base: combat-only edit + roster.equip_weapon over ws.
    const code = await runEncounter(
      parseArgs([
        "encounter",
        "edit-base",
        "--combatant",
        "atk",
        "--weapon",
        RIFLE,
        "--persist-to-base",
        "--pilot",
        "RAVEN",
        "--mount",
        "0",
        "--slot",
        "0",
        "--encounter",
        "enc-edit",
      ]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0);

    // The persist-to-base half landed on the SERVER roster (no local file written).
    expect(mechWeaponIds(world.roster.state)).toContain(RIFLE);
    // The combat-only edit landed on the combatant base too.
    const enc = world.resolveEncounter("enc-edit");
    const baseWeapons = (enc.state.combatants.atk?.base.weapons ?? []).map((w) => w.id);
    expect(baseWeapons).toContain(RIFLE);
  });

  test("a bad host key on the roster read half is a transport failure (exit 3)", async () => {
    const code = await runEncounter(
      parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "x", "--encounter", "enc-badkey"]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "wrong-key" },
    );
    expect(code).toBe(3);
  });
});

/**
 * The attack-side weapon-on-loadout wall (`checkAttackWeapon`, mirroring `checkBarrageOpener`),
 * proven over a REAL ws round-trip (not just the pure `economy.test.ts` reducer-rule unit tests):
 * a `lvtt encounter attack` naming an unknown `--weapon` key, or omitting `--weapon` on a
 * 2+-weapon mech, is a hard reject BEFORE any dice. Without the wall, `selectWeapon`'s
 * `weapons[0]` fallback fires the wrong weapon silently. A legit key on the same mech still
 * resolves.
 */
describe("weapon-addressing-ergonomics Phase 1 — attack's weapon-on-loadout wall over real ws", () => {
  const ENC = "enc-weapon-wall";

  /** Spawn `atk` (a 2-weapon Everest, both weapons combat-only appended via edit-base) + `tgt`, both placed and adjacent. */
  async function twoWeaponArena(): Promise<void> {
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    // Two combat-only weapons appended (manual:0, manual:1) — a real multi-weapon loadout,
    // no --persist-to-base (the source roster mech is untouched).
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--object", "tgt", "--combatant-id", "tgt", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    // Placed + adjacent, so a legit shot is range-legal (proving the wall — not range —
    // is what catches the bad-weapon cases below).
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "tgt", "--to", "1,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
  }

  test("an unknown --weapon key hard-rejects BEFORE any dice", async () => {
    await twoWeaponArena();
    const before = world.resolveEncounter(ENC).state.combatants.tgt!.current.hp;
    const code = await runEncounter(
      parseArgs(["encounter", "attack", "atk", "tgt", "--weapon", "ghost", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — a rejected intent, not a resolved miss.
    // No dice drawn: the target's HP is untouched.
    expect(world.resolveEncounter(ENC).state.combatants.tgt!.current.hp).toBe(before);
  });

  test("an OMITTED --weapon on a 2-weapon mech hard-rejects — never 'whichever is first' (resolved decision 3)", async () => {
    await twoWeaponArena();
    const before = world.resolveEncounter(ENC).state.combatants.tgt!.current.hp;
    const code = await runEncounter(
      parseArgs(["encounter", "attack", "atk", "tgt", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1);
    expect(world.resolveEncounter(ENC).state.combatants.tgt!.current.hp).toBe(before);
  });

  test("a REAL loadout weapon key still resolves normally (the wall doesn't misfire on legit input)", async () => {
    await twoWeaponArena();
    const code = await runEncounter(
      parseArgs(["encounter", "attack", "atk", "tgt", "--weapon", "manual:0", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(0); // resolved (hit or miss) — not rejected.
  });
});

/**
 * `lvtt encounter suggest <unit>` over a REAL ws round trip.
 * `suggest` is a READ-ONLY client (fetches state, runs the
 * `@lancer-vtt/ai` advisor, never submits an intent of its own), so the only way to prove
 * its "the exact verbs I print are legal" claim is the same one the CLI proof
 * (`cli/proofs/unit-ai-suggest.test.ts`) uses: parse the printed verb line(s) the SAME way a
 * shell would (whitespace split) and feed them back into `runEncounter` — a rejected
 * command is a non-zero exit, so any gap between the generator's legality check and the
 * room's own wall shows up here as a failing assertion, not a silent lie.
 */
describe("unit-ai Phase 2 — `suggest` over real ws", () => {
  const ENC = "enc-suggest";

  /** atk: a PC mech (RAVEN's Everest) with a sole rifle at (0,0); foe: a real tier-1 NPC at (3,0). Activates atk. */
  async function armedPcVsNpc(): Promise<void> {
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--npc", "assault", "--tier", "1", "--packs", PACKS_DIR, "--combatant-id", "foe", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "foe", "--to", "3,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "activate-unit", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
  }

  test("ranks plans with executable verbs; the top plan's printed verb(s) are accepted VERBATIM (zero rejections)", async () => {
    await armedPcVsNpc();

    // `suggest --json` reports through the shared reporter's single `console.log(JSON.stringify(...))`
    // call — spy on it rather than adding a return-value surface just for the test.
    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    let code: number;
    try {
      code = await runEncounter(
        parseArgs(["encounter", "suggest", "atk", "--packs", PACKS_DIR, "--encounter", ENC, "--json"]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
    }
    expect(code).toBe(0);
    expect(lines.length).toBe(1);
    const payload = JSON.parse(lines[0]!) as { ok: boolean; actor: string; plans: { verbs: string[] }[] };
    expect(payload.ok).toBe(true);
    expect(payload.actor).toBe("atk");
    expect(payload.plans.length).toBeGreaterThan(0);

    const topVerbs = payload.plans[0]!.verbs;
    expect(topVerbs.length).toBeGreaterThan(0);
    for (const line of topVerbs) {
      expect(line.startsWith("lvtt encounter ")).toBe(true);
      expect(line).toContain(`--encounter ${ENC}`);
    }

    // Execute the top plan's printed verb(s) VERBATIM, split the same way a shell would —
    // the honesty check: every one must be ACCEPTED, never rejected.
    for (const line of topVerbs) {
      const argv = line.split(/\s+/).slice(1); // drop the leading "lvtt"
      const verbCode = await runEncounter(parseArgs(argv), true, { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" });
      expect(verbCode).toBe(0);
    }
  });

  test("suggest requires <unit>", async () => {
    const code = await runEncounter(
      parseArgs(["encounter", "suggest", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(2); // EXIT.usage
  });

  test("an unresolved <unit> ref is a real failure, not a silent success", async () => {
    await armedPcVsNpc();
    const code = await runEncounter(
      parseArgs(["encounter", "suggest", "nobody", "--packs", PACKS_DIR, "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed
  });
});

/**
 * `lvtt encounter autoplay <unit>` over a REAL ws round trip.
 * Mirrors the `suggest` describe block's harness above (same PC-vs-NPC roster/spawn
 * shape, placed IN RANGE so a single activation resolves without a move leg) but exercises the
 * MUTATING receding-horizon driver end to end: activate atk, autoplay its entire activation, and
 * prove the same two things the shell proof (`cli/proofs/unit-ai-autoplay.test.ts`) does — the
 * `--json` payload reports `ok:true`/`kind:"completed"`, AND the activation genuinely ended
 * (atk is no longer the acting combatant) — over a real in-process ws server.
 */
describe("unit-ai Phase 3.1 — `autoplay` over real ws", () => {
  const ENC = "enc-autoplay";

  /** atk: a PC mech (RAVEN's Everest) with a sole rifle at (0,0); foe: a real tier-1 NPC at (3,0), already in range. Does NOT activate atk — callers opt in. */
  async function armedPcVsNpcInRange(): Promise<void> {
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk", "--weapon", RIFLE, "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--npc", "assault", "--tier", "1", "--packs", PACKS_DIR, "--combatant-id", "foe", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "foe", "--to", "3,0", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
  }

  test("autoplays atk's entire activation to end-turn — zero rejections/prompts", async () => {
    await armedPcVsNpcInRange();
    expect(
      await runEncounter(
        parseArgs(["encounter", "activate-unit", "atk", "--encounter", ENC]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);

    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    let code: number;
    try {
      code = await runEncounter(
        parseArgs(["encounter", "autoplay", "atk", "--packs", PACKS_DIR, "--encounter", ENC, "--json"]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
    }
    expect(code).toBe(0);
    expect(lines.length).toBe(1);
    const payload = JSON.parse(lines[0]!) as { ok: boolean; kind: string; actor: string; steps: number };
    expect(payload.ok).toBe(true);
    expect(payload.kind).toBe("completed");
    expect(payload.actor).toBe("atk");
    expect(payload.steps).toBeGreaterThan(0);

    // The activation genuinely ended — atk is no longer the acting combatant (the exact check
    // the shell proof's step 3 makes over a real server, reproduced here over the in-process one).
    const finalTurn = world.resolveEncounter(ENC).state.activation.turn;
    expect(finalTurn.phase === "acting" && finalTurn.actor === "atk").toBe(false);
  });

  test("autoplay requires <unit>", async () => {
    const code = await runEncounter(
      parseArgs(["encounter", "autoplay", "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(2); // EXIT.usage
  });

  test("an unresolved <unit> ref is a real failure, not a silent success", async () => {
    await armedPcVsNpcInRange();
    const code = await runEncounter(
      parseArgs(["encounter", "autoplay", "nobody", "--packs", PACKS_DIR, "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed
  });

  test("a unit that isn't the acting combatant reports failure with zero submissions (not_acting)", async () => {
    await armedPcVsNpcInRange();
    // Deliberately skip activate-unit — atk is never this encounter's acting combatant.
    const code = await runEncounter(
      parseArgs(["encounter", "autoplay", "atk", "--packs", PACKS_DIR, "--encounter", ENC]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — the honesty check: never a silent ok:true no-op.
  });
});

/**
 * The **activation-pick** proof: `autoplay --side` drives an entire side's activations in ONE
 * call, not just one named unit.
 *
 * **Why this fixture has NO opposing (npc) combatant, deliberately:** RAW alternates
 * ACTIVATIONS, not whole sides (`EndTurnCommand`'s doc, `packages/domain/src/encounter/
 * commands.ts`) — `end_turn` flips `activeSide` to the OTHER side after EVERY unit's turn
 * unless that side has no able un-acted units left. So with a live npc present, a single
 * `autoplay --side pc` call would legitimately (and correctly) stop after just ONE pc
 * activation, handing off to npc — proving the "stops when control passes" half of the
 * contract but not the "drives several activations in one call" half. Demonstrating BOTH in
 * one proof either needs an elaborate multi-call round dance (activate npc's own single unit
 * in between, exhausting it, so the uneven-sides carve-out lets pc string several in a row —
 * exercised at the unit level already, `autoplay.test.ts`'s `autoplaySide` suite) or a fight
 * with nothing to interleave. This proof takes the latter, honest route: two armed PC mechs,
 * zero npcs, so `activation.activeSide` never has anywhere else to go — the loop only stops
 * once `pickActivation` finds nobody left, which is exactly what "drives the WHOLE side's
 * activations to completion" means here.
 */
describe("unit-ai Phase 3.3 — `autoplay --side` over real ws", () => {
  const ENC3 = "enc-autoplay-side";

  test("drives every able pc unit's activation to end-turn in one call — zero rejections/prompts", async () => {
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk1", "--encounter", ENC3]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk1", "--weapon", RIFLE, "--encounter", ENC3]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "atk1", "--to", "0,0", "--encounter", ENC3]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "add", "--pilot", "RAVEN", "--combatant-id", "atk2", "--encounter", ENC3]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "edit-base", "--combatant", "atk2", "--weapon", RIFLE, "--encounter", ENC3]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);
    expect(
      await runEncounter(
        parseArgs(["encounter", "place", "--combatant", "atk2", "--to", "6,0", "--encounter", ENC3]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      ),
    ).toBe(0);

    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    let code: number;
    try {
      code = await runEncounter(
        parseArgs(["encounter", "autoplay", "--side", "pc", "--packs", PACKS_DIR, "--encounter", ENC3, "--json"]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
    }
    expect(code).toBe(0);
    expect(lines.length).toBe(1);
    const payload = JSON.parse(lines[0]!) as { ok: boolean; kind: string; side: string; activations: number };
    expect(payload.ok).toBe(true);
    expect(payload.kind).toBe("completed");
    expect(payload.side).toBe("pc");
    // Both pc units activated in this ONE call — the activation-pick loop genuinely iterated.
    expect(payload.activations).toBe(2);

    const finalActivation = world.resolveEncounter(ENC3).state.activation;
    expect(new Set(finalActivation.activated)).toEqual(new Set(["atk1", "atk2"]));
    expect(finalActivation.turn.phase).toBe("idle");
  });

  test("autoplay --side rejects an invalid side and a positional unit at the same time", async () => {
    const badSide = await runEncounter(
      parseArgs(["encounter", "autoplay", "--side", "bogus", "--encounter", ENC3]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(badSide).toBe(2); // EXIT.usage

    const both = await runEncounter(
      parseArgs(["encounter", "autoplay", "atk1", "--side", "pc", "--encounter", ENC3]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(both).toBe(2); // EXIT.usage
  });

  test("autoplay --side npc reports not_acting when npc has nothing to activate", async () => {
    // Fresh room; only-pc's-turn (default `activeSide: "pc"`) with nothing on npc at all.
    const code = await runEncounter(
      parseArgs(["encounter", "autoplay", "--side", "npc", "--packs", PACKS_DIR, "--encounter", "enc-autoplay-side-empty"]),
      true,
      { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
    );
    expect(code).toBe(1); // EXIT.failed — not_acting, the honesty check.
  });
});

/**
 * A SEEDED fight where ALL THREE prompt classes the shipped policy (`@lancer-vtt/ai`'s
 * `answerPrompt`) handles fire in ONE `autoplay atk` activation, and every one is answered with
 * ZERO rejected submissions.
 *
 * Combatants are hand-seeded directly on the room (`add_combatant`), NOT spawned through the
 * roster/compendium — `atk`'s weapon needs a `damage.type: "variable"` profile to raise the
 * variable-damage-type prompt, and NO shipped compendium weapon carries one (`resolve/attackPreRoll.ts`'s own
 * comment: "Zero shipping riders are variable (data survey)" — a content gap, not a policy
 * gap). This file's OTHER describe blocks already prove `edit-base --weapon <id>` against real
 * compendium data; this block's job is exercising the THREE PROMPT CLASSES, so a synthetic weapon
 * profile is the honest way to do that without inventing fictional compendium content.
 * `cli/proofs/unit-ai-autoplay-prompts.test.ts` is the real-server companion — it proves Brace + the
 * Overwatch checkpoint over REAL compendium NPCs and documents the same content gap for the shell
 * tier.
 *
 * **Geometry, chosen so the advisor's OWN 1-ply scoring naturally produces a move (not just an
 * in-place attack), without hand-forcing a plan:**
 *   - `sniper` sits at (-1,0) — ADJACENT to atk's (0,0) start (within its weapon's default
 *     THREAT 1), armed, but evasion 30 makes it a worthless attack target (P(hit) ≈ 0 against
 *     atk's attackBonus) — the advisor's own EV-damage-output bonus for "stay and shoot sniper"
 *     is ~0, same as doing nothing.
 *   - `foe` sits at (12,0) — beyond atk's weapon's Range 10, so attacking it needs a move first,
 *     but its evasion (8) makes it a clearly worthwhile target once in range.
 *   - `generateMacroMoves`' destination pruning splits aggressive (closest to the nearest
 *     hostile)/defensive (farthest from the nearest hostile) — with `sniper` so much closer than
 *     `foe`, "nearest hostile" is dominated by `sniper` for every reachable cell, so the
 *     DEFENSIVE half (maximizing distance from the nearest hostile) is what surfaces the cell
 *     that moves straight away from `sniper` — cell (4,0), which ALSO closes atk to distance 8
 *     from `foe` (within Range 10). The advisor's own scoring (a real, positive EV-damage bonus
 *     for "move to (4,0), attack foe" vs. ~0 for every alternative) should then rank that plan
 *     top without any authored bias.
 *   - Submitting that plan's move leg (FROM (0,0), still within `sniper`'s threat) raises the
 *     Overwatch checkpoint; the policy's EV-positive decision fires `sniper`'s sibling attack
 *     against the still-unmoved `atk` (evasion 1, `sniper`'s attackBonus 10 — a GUARANTEED hit,
 *     no scripted dice needed) — which itself raises `atk`'s OWN Brace decision (a mech with its
 *     reaction still open); the policy answers both, in order, per the interleaving contract.
 *   - The plan's attack leg fires atk's `damage.type: "variable"` weapon at `foe`, raising the
 *     variable-damage-type prompt; the policy argmaxes over the three types (no meaningful
 *     Resistance difference here, so any resolved type is a legal pass — the assertion is that
 *     it resolves AT ALL, not which type wins).
 *
 * Real dice for the ACTUAL to-hit/damage rolls (no `LVTT_DICE` scripting) — this file's other
 * unit-ai describe blocks (`suggest`/`autoplay` Phase 3.1) already establish that convention for
 * this harness; only the GUARANTEED-hit setup above needs to be dice-INDEPENDENT, which it is.
 */
describe("unit-ai Phase 3.2 — `autoplay` answers all three prompt classes in one activation", () => {
  const ENC2 = "enc-prompt-policy";

  const SNIPER_WEAPON = {
    id: "sniper_rifle",
    name: "Sniper Rifle",
    damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" as const },
    range: [{ kind: "range" as const, val: 10 }],
    ap: false,
    overkill: false,
    reliable: 0,
  };

  const ATK_VARIABLE_WEAPON = {
    id: "var_rifle",
    name: "Variable Rifle",
    damage: { count: 2, sides: 6, bonus: 0, type: "variable" as const },
    range: [{ kind: "range" as const, val: 10 }],
    ap: false,
    overkill: false,
    reliable: 0,
  };

  function atkCombatant(): Combatant {
    return {
      id: "atk",
      kind: "mech",
      name: "Atk",
      pos: { grid: "square", x: 0, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
        weapons: [ATK_VARIABLE_WEAPON],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }

  /** Adjacent to `atk`'s START, near-worthless as an attack target (evasion 30) so the advisor never prefers "stay and shoot it" — but ARMED and threat-1, so it raises a real Overwatch checkpoint against atk's move. attackBonus 10 vs atk's evasion 1 GUARANTEES its sibling shot hits (no scripted dice needed for Brace to fire). */
  function sniperCombatant(): Combatant {
    return {
      id: "sniper",
      kind: "mech",
      name: "Sniper",
      pos: { grid: "square", x: -1, y: 0 },
      base: {
        maxHp: 10, maxHeat: 6, armor: 0, evasion: 30, edef: 8, speed: 0, size: 1, attackBonus: 10, allegiance: "npc",
        weapons: [SNIPER_WEAPON],
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  /**
   * 12 away — beyond atk's Range 10, forcing a move before it's attackable; moderate evasion so
   * a genuinely good target once in range. `kind: "npc"` (NOT "mech") is deliberate: Brace is
   * mech-only (`BRACE_OFFER.eligible`, RAW), so a hit against `foe` never opens a FOURTH
   * reaction/prompt this scenario doesn't need to prove (the three classes under test are already
   * exercised by `sniper`'s Overwatch offer + `atk`'s own Brace + the variable-damage-type
   * choice) — keeps the proof's cross-actor-reaction surface to exactly what's under test.
   */
  function foeCombatant(): Combatant {
    return {
      id: "foe",
      kind: "npc",
      name: "Foe",
      pos: { grid: "square", x: 12, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 0, size: 1, attackBonus: 0, allegiance: "npc" },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }

  function seedAndActivate(): void {
    const room = world.resolveEncounter(ENC2);
    const gmId = room.join({ send: () => {} }, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: atkCombatant() } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: sniperCombatant() } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: foeCombatant() } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "atk" } });
    room.leave(gmId);
  }

  test("Brace, the Overwatch checkpoint, and the variable-damage-type choice all fire and are answered — zero rejections, activation reaches end-turn", async () => {
    seedAndActivate();

    // This activation drives FOUR back-to-back short-lived ws round trips in rapid succession
    // (`WsMatchHandle` opens a fresh connection per `submit()`: sniper's sibling attack, the
    // checkpoint-answered move re-submit, the damage-type-answered attack re-submit, `end_turn`)
    // — denser than any other proof here. The default 15ms test settle window
    // (`scripts/test-preload.ts`) can occasionally arm+resolve a NEW connection's round trip
    // before a PRIOR submission's full downstream commit (the action-use budget write) has
    // broadcast, intermittently losing that fact from THIS test's read of the final state — a
    // ws-timing margin, not a prompt-policy correctness bug: every policy decision and resubmit
    // lands right, only the FINAL state read races a not-yet-broadcast side effect. Widen the
    // settle window for just this test rather than loosen the assertions.
    const prevSettleMs = process.env.LVTT_WS_SETTLE_MS;
    process.env.LVTT_WS_SETTLE_MS = "80";

    const lines: string[] = [];
    const origLog = console.log;
    console.log = (s: unknown) => {
      lines.push(String(s));
    };
    let code: number;
    try {
      code = await runEncounter(
        parseArgs(["encounter", "autoplay", "atk", "--encounter", ENC2, "--json"]),
        true,
        { LVTT_URL: serverUrl, LVTT_HOST_KEY: "gm" },
      );
    } finally {
      console.log = origLog;
      if (prevSettleMs === undefined) delete process.env.LVTT_WS_SETTLE_MS;
      else process.env.LVTT_WS_SETTLE_MS = prevSettleMs;
    }

    expect(code).toBe(0);
    const payload = JSON.parse(lines[lines.length - 1]!) as { ok: boolean; kind: string; actor: string; steps: number };
    expect(payload.ok).toBe(true);
    expect(payload.kind).toBe("completed"); // zero rejections/unhandled prompts along the way (`autoplayActivation` would have halted otherwise).

    const finalState = world.resolveEncounter(ENC2).state;

    // (1) The move-checkpoint offer fired AND was answered "take" — proven by its real
    // consequence: sniper's own named reaction cap is spent (a re-raised offer would otherwise
    // still be eligible — `checkpointRegistry.ts`'s own "no extra state" design).
    const sniperReactionUses = finalState.activation.reactionUses.sniper;
    expect(sniperReactionUses?.[OVERWATCH_CHECKPOINT_ID]).toBeGreaterThan(0);

    // (2) atk actually displaced (the checkpoint-answered move genuinely applied, not silently
    // dropped) AND closed to within Range 10 of foe — the destination itself is one of several
    // chebyshev-tied "farthest from sniper" cells (`generateMacroMoves`' defensive pruning), so
    // pin the INVARIANT the advisor picked it FOR (in weapon range), not one specific coordinate.
    const atkPos = finalState.combatants.atk!.pos as { x: number; y: number };
    expect(atkPos).not.toEqual({ grid: "square", x: 0, y: 0 });
    expect(Math.max(Math.abs(atkPos.x - 12), Math.abs(atkPos.y - 0))).toBeLessThanOrEqual(10);

    // (3) sniper's GUARANTEED-hit sibling shot landed — atk took real damage.
    expect(finalState.combatants.atk!.current.hp).toBeLessThan(20);

    // (4) atk's OWN Brace decision (raised BY that sibling shot, a DIFFERENT reaction than
    // sniper's Overwatch) was answered — proven by atk's own named reaction-use count. (NOT the
    // durational `Braced` status: `expiry: { kind: "turn", edge: "end", who: "target" }` clears it at the very next
    // `turn_end` for atk — which is the `end_turn` this SAME activation submits moments later,
    // so by the time autoplay reports `completed` the status has already legitimately expired.)
    expect(finalState.activation.reactionUses.atk?.brace).toBeGreaterThan(0);

    // (5) the variable-damage-type prompt was answered — `resolve/attackPreRoll.ts` ALWAYS raises it
    // (interactive, no override) for a `damage.type: "variable"` weapon with no recorded
    // answer, and NEVER completes the attack without one. `attack_ordinal_this_turn` (a
    // resolved-attack counter) confirms the attack leg genuinely fired this activation, and
    // `payload.kind === "completed"` (asserted above) is only reachable if the policy answered
    // the prompt it raised — an unhandled/unanswered prompt would have halted the whole
    // activation at `kind: "prompted"` instead.
    expect(finalState.combatants.atk!.current.resources?.attack_ordinal_this_turn).toBe(1);

    // atk's turn genuinely ended (not stuck mid-activation on an unanswered prompt).
    const finalTurn = finalState.activation.turn;
    expect(finalTurn.phase === "acting" && finalTurn.actor === "atk").toBe(false);
  });
});
