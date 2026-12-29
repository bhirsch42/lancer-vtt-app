/**
 * **Mutable combatant base + optional source write-back**, end to end over real
 * websockets against a **world-folder server** (the same `WorldRooms` boot path
 * `index.ts` uses, behind real Bun ws on an ephemeral port):
 *
 *   - the GM `edit_combatant_base` adds a **combat-only weapon** → the live
 *     combatant changes, the **source mech is UNCHANGED** (the intended divergence);
 *   - the cross-domain **write-back** is the GM ALSO issuing `roster.equip_weapon`
 *     (the persist-to-base half) → now BOTH change;
 *   - the edit **survives a server restart** (reboot `WorldRooms` from the same
 *     store → the edited base + the persisted equip are both intact);
 *   - **replay over the forward-log reproduces the edited base** (the
 *     frozen-between-logged-edits invariant);
 *   - and the gate keeps `edit_combatant_base` **GM-only** (a player is denied).
 *
 * The cross-domain gesture is expressed as **two commands issued together against
 * their two domains** — `[encounter.edit_combatant_base]` always, plus (only when
 * "persist to base mech" is ticked) `[roster.equip_weapon]`. There is no
 * server-side cross-domain *transaction*: the two rooms own + persist their domains
 * independently (separate files) — the toggle simply gates whether the roster half is sent.
 *
 * Self-contained (its own `WorldRooms` + Hono app, NOT the singleton
 * `backend/src/index`) so it can't collide with the other real-ws tests.
 */
import type { RoomSocket } from "./commandRoom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ROSTER_PATH,
  WS_ENCOUNTER_PATH,
  encode,
  decode,
  unwrap,
  type RosterClientMessage,
  type EncounterClientMessage,
  type RosterServerMessage,
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { spawnMech } from "@lancer-vtt/rules";
import {
  applyRoster,
  emptyRoster,
  emptyEncounter,
  applyEncounter,
  type RosterCommand,
  type RosterState,
  type EncounterCommand,
  type EncounterState,
  type PilotData,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";
const RIFLE = "mw_assault_rifle"; // a Main-size weapon that fits the Everest's Main mount

// ── seed: an Everest pilot owned by "alice", with the frame's mounts materialized ──

/** A level-2 Everest pilot owned by `owner`, with its Main mount empty (real layout). */
function everestRoster(owner: string): RosterState {
  let s = emptyRoster();
  const ctx = { compendium };
  const pilotId = "p1";
  const mechId = "m1";
  const loadoutId = "l1";
  s = unwrap(applyRoster(s, { type: "create_pilot", actorId: owner, pilotId, callsign: "RAVEN", name: "Raven", owner }, ctx)).state;
  s = unwrap(applyRoster(s, { type: "create_mech", actorId: owner, pilotId, mechId, loadoutId, name: "Everest One" }, ctx)).state;
  // select_frame materializes the frame's mount/slot layout on the active loadout.
  s = unwrap(applyRoster(s, { type: "select_frame", actorId: owner, pilotId, mechId, frameId: EVEREST }, ctx)).state;
  return s;
}

function initialEncounter(roster: RosterState): EncounterState {
  const pilot = roster.pilots.p1 as PilotData;
  const spawn = spawnMech({ combatantId: "atk", pilotData: pilot, mechIdx: 0, compendium });
  if (!spawn.ok) throw new Error(`spawn failed: ${spawn.error}`);
  let enc = emptyEncounter("default", "Arena");
  enc = unwrap(applyEncounter(enc, { type: "add_combatant", actorId: "gm", combatant: spawn.value })).state;
  return enc;
}

const seedRoster = everestRoster("alice");
const seedEncounter = initialEncounter(seedRoster);

function makeStore(): InMemoryWorldStore {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Edit-Base Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: {
          gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
          alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: null } },
        },
      },
      tokens: { gm: "tok-gm", alice: "tok-alice" },
    },
    roster: { state: seedRoster },
    encounters: { default: { snapshot: { state: seedEncounter } } },
  });
}

/** A hand-built combat-only weapon (the mid-fight equip onto the combatant base). */
const COMBAT_WEAPON: WeaponProfile = {
  id: "combat-only-blade",
  name: "Salvaged Blade",
  damage: { count: 1, sides: 6, bonus: 2, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

// ── server harness (mirrors index.ts ws closures) ─────────────────────────────────

function serve(world: WorldRooms) {
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
  app.get(
    WS_ROSTER_PATH,
    upgradeWebSocket(() => {
      let id: string | undefined;
      return {
        onMessage(evt, ws) {
          let msg: RosterClientMessage;
          try {
            msg = decode<RosterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          // Hello-gated: verify the token → bind the socket to its slot.
          if (id === undefined) {
            if (msg.type !== "roster_hello") return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "roster_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            id = world.roster.join({ send: (d) => ws.send(d) }, slotId);
            return;
          }
          void Promise.resolve(world.roster.handle(id, msg)).catch(() => {});
        },
        onClose() {
          if (id !== undefined) world.roster.leave(id);
        },
      };
    }),
  );
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let socket: RoomSocket | undefined;
      let id: string | undefined;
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
  return Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
}

// Each slot's reclaim token — the credential its socket presents.
const TOKENS: Record<string, string> = { gm: "tok-gm", alice: "tok-alice" };

class RosterClient {
  readonly ws: WebSocket;
  state: RosterState | null = null;
  // `actorId` is the slot this client expects to bind to (asserted, never sent — the
  // server attributes by the verified token's slot). Commands carry no wire `actorId`.
  constructor(url: string, readonly actorId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<RosterServerMessage>(String(ev.data));
      if (msg.type === "roster_welcome" || msg.type === "roster_change") this.state = msg.state as RosterState;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "roster_hello", token: TOKENS[this.actorId]! }));
    await waitFor(() => this.state !== null);
  }
  command(command: RosterCommand): void {
    this.ws.send(encode({ type: "roster_command", seq: 1, command }));
  }
  close(): void {
    this.ws.close();
  }
}

class EncounterClient {
  readonly ws: WebSocket;
  state: EncounterState | null = null;
  constructor(url: string, readonly actorId: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      if (msg.type === "encounter_welcome" || msg.type === "encounter_change") this.state = msg.state as EncounterState;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: TOKENS[this.actorId]! }));
    await waitFor(() => this.state !== null);
  }
  command(command: EncounterCommand): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command }));
  }
  close(): void {
    this.ws.close();
  }
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
async function settle(ms = 80): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** The combatant base's weapon ids, for terse assertions. */
function weaponIds(s: EncounterState): string[] {
  return (s.combatants.atk?.base.weapons ?? []).map((w) => w.id);
}
/** The source mech's loadout slot weapon ids (flattened), for terse assertions. */
function mechWeaponIds(s: RosterState): (string | null)[] {
  const mech = (s.pilots.p1 as PilotData).mechs[0]!;
  const loadout = mech.loadouts[mech.activeLoadoutIndex]!;
  return loadout.mounts.flatMap((m) => m.slots.map((slot) => slot.weaponId ?? null));
}

// ── the acceptance ────────────────────────────────────────────────────────────────

describe("Increment 5 — mutable base + write-back over real ws (world server)", () => {
  let store: InMemoryWorldStore;
  let world: WorldRooms;
  let server: ReturnType<typeof Bun.serve>;
  let rosterUrl: string;
  let encUrl: string;

  beforeAll(async () => {
    store = makeStore();
    world = await WorldRooms.boot(store, { compendium });
    server = serve(world);
    rosterUrl = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
    encUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  });
  afterAll(() => server.stop(true));

  test("combat-only: GM edits the base → combatant gains the weapon, SOURCE MECH UNCHANGED", async () => {
    const gmEnc = new EncounterClient(encUrl, "gm", "default");
    await gmEnc.open();
    expect(weaponIds(gmEnc.state!)).not.toContain("combat-only-blade");

    const base = { ...gmEnc.state!.combatants.atk!.base, weapons: [...(gmEnc.state!.combatants.atk!.base.weapons ?? []), COMBAT_WEAPON] };
    gmEnc.command({ type: "edit_combatant_base", actorId: "gm", combatantId: "atk", base });
    await waitFor(() => weaponIds(gmEnc.state!).includes("combat-only-blade"));
    gmEnc.close();

    // The source mech is UNCHANGED — divergence is the intended feature.
    const rosterC = new RosterClient(rosterUrl, "gm");
    await rosterC.open();
    expect(mechWeaponIds(rosterC.state!)).not.toContain(RIFLE);
    rosterC.close();
  });

  test("a PLAYER is denied edit_combatant_base even on its own combatant (GM-only)", async () => {
    const alice = new EncounterClient(encUrl, "alice", "default");
    await alice.open();
    const before = weaponIds(alice.state!).length;
    const base = { ...alice.state!.combatants.atk!.base, weapons: [...(alice.state!.combatants.atk!.base.weapons ?? []), { ...COMBAT_WEAPON, id: "sneaky" }] };
    alice.command({ type: "edit_combatant_base", actorId: "alice", combatantId: "atk", base });
    await settle();
    expect(weaponIds(alice.state!).length).toBe(before); // denied no-op
    expect(weaponIds(alice.state!)).not.toContain("sneaky");
    alice.close();
  });

  test("write-back ticked: GM ALSO equips the source mech → BOTH change", async () => {
    // The persist-to-base half: a roster.equip_weapon into the Everest's Main slot.
    const rosterC = new RosterClient(rosterUrl, "gm");
    await rosterC.open();
    rosterC.command({ type: "equip_weapon", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: RIFLE });
    await waitFor(() => mechWeaponIds(rosterC.state!).includes(RIFLE));
    expect(mechWeaponIds(rosterC.state!)).toContain(RIFLE); // source mech NOW changed
    rosterC.close();

    // The combatant base still carries the earlier combat-only blade (the encounter half).
    const gmEnc = new EncounterClient(encUrl, "gm", "default");
    await gmEnc.open();
    expect(weaponIds(gmEnc.state!)).toContain("combat-only-blade");
    gmEnc.close();
  });

  test("survives a server restart: the edited base + the persisted equip are both intact", async () => {
    server.stop(true);
    // Reboot a fresh WorldRooms from the SAME store (the durable world folder).
    world = await WorldRooms.boot(store, { compendium });
    server = serve(world);
    rosterUrl = `ws://localhost:${server.port}${WS_ROSTER_PATH}`;
    encUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;

    const gmEnc = new EncounterClient(encUrl, "gm", "default");
    await gmEnc.open();
    expect(weaponIds(gmEnc.state!)).toContain("combat-only-blade"); // edited base survived
    gmEnc.close();

    const rosterC = new RosterClient(rosterUrl, "gm");
    await rosterC.open();
    expect(mechWeaponIds(rosterC.state!)).toContain(RIFLE); // persisted equip survived
    rosterC.close();
  });

  test("replay over the forward-log reproduces the edited base", async () => {
    // The booted encounter room replays its retained log onto the seed snapshot and
    // must reproduce the same edited base (frozen-between-logged-edits invariant).
    const room = world.resolveEncounter("default");
    const replayed = room.replay(seedEncounter);
    expect((replayed.combatants.atk?.base.weapons ?? []).map((w) => w.id)).toContain("combat-only-blade");
  });
});
