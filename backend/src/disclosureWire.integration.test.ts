/**
 * **combatant-information-disclosure — the wire-bytes proof.** Mirrors
 * `fogOfWarWire.integration.test.ts`'s shape verbatim (a real two-socket GM+player round-trip
 * over actual websockets, asserting on the ENCODED FRAME BYTES a player socket receives) — but
 * proves the sibling *field-disclosure* axis rather than fog's *unit-omission* axis.
 *
 * **Per-combatant field redaction is deliberately NOT a wire concern.** The ruling is "ship the
 * full data to the client, but only display it if it's been revealed" — a private server for
 * friends, adversarial devtools reading accepted. So a hostile's stat block, loadout and
 * current-HP all reach a player's wire in full, REGARDLESS of `disclosure`/`showEnemyHp`, which
 * only ever gate what the render layer displays (the `DisplayCombatant` brand, proven separately
 * in the domain/frontend unit suites — this file stays scoped to the wire bytes).
 *
 * The second describe block proves the OTHER writer — a player's own `act_scan` resolution — end
 * to end over this same real-ws harness: Scan flips the real `disclosure` field via the
 * scanner-source gate, not `set_disclosure`'s GM-only gate. That is the substitute for a `lvtt`
 * CLI proof of the player-visible reveal: the CLI always authenticates as the GM over `/ws/game`
 * (CLAUDE.md's CLI-is-ws-client model), so it can never observe a player's OWN wire view — only a
 * real player-authenticated socket can. The CLI proof (`cli/proofs/quick-tech.test.ts`) proves the
 * mechanical reveal itself (disclosure flips to full, undo/redo round-trips) from the GM's vantage.
 */
import type { RoomSocket } from "./commandRoom";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_ENCOUNTER_PATH,
  encode,
  decode,
  type EncounterClientMessage,
  type EncounterIntent,
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import type { EncounterCommand, EncounterState, Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

// ── a gated world: a GM slot + one player slot ──────────────────────────────────────

const TOKENS = { gm: "tok-gm-d", alice: "tok-alice-d" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Disclosure Test",
      passwordHash: null,
      tableScene: { kind: "narrative" },
      savedRulings: {},
      backdrop: null,
      slots: {
        gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
        alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: null } },
      },
    },
    tokens: { ...TOKENS },
  },
});

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let encUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store);
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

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

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  encUrl = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

// ── fixtures ─────────────────────────────────────────────────────────────────────────

/**
 * A fully-loaded hostile NPC with deliberately DISTINCTIVE numeric/string values on every
 * redaction-candidate field (stat block + loadout + current), so a haystack `toContain(...)`
 * check can't collide with unrelated frame data (positions, ids, etc).
 */
function hostileNpc(id: string, disclosure: "class" | "loadout" | "full"): Combatant {
  return {
    id,
    kind: "npc",
    name: "Redacted Reaper",
    sourceRef: "npc_reaper",
    tier: 3,
    templateIds: ["tmpl_elite"],
    disclosure,
    base: {
      maxHp: 777,
      armor: 41,
      evasion: 42,
      edef: 43,
      speed: 44,
      size: 1,
      attackBonus: 46,
      allegiance: "npc",
      weapons: [{
        id: "w_secret_cannon",
        name: "Secret Cannon Mk-IX",
        damage: { count: 3, sides: 6, bonus: 0, type: "kinetic" },
        ap: false,
        overkill: false,
        reliable: 0,
      }],
      mounts: [{ type: "Main", slots: [{ weaponInstanceId: "0:0" }] }],
      equippedSystems: [{ id: "sys_cloak", instanceId: "system:0", name: "Phase Cloak Array" }],
      npcFeatures: [{ name: "Nightmare Protocol", type: "Trait", effect: "Instills dread." }],
    },
    current: { hp: 888 },
    statuses: [],
    pos: squareCell(1, 1),
    controllerSlotId: null,
  };
}

/** An ordinary visible ally mech (Alice's own, pc-side) — never a redaction target. */
function ownMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: "Alice's Mech",
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(0, 0),
    controllerSlotId: "alice",
  };
}

class WireEncounterClient {
  readonly ws: WebSocket;
  state: EncounterState | null = null;
  rejected: string | null = null;
  /** The last GAMEPLAY-tier rejection this socket was told about (`encounter_command_rejected`) — distinct from `rejected` (the join-handshake failure). */
  commandRejected: { reason: string; category: string } | null = null;
  readonly raw: string[] = [];
  constructor(url: string, readonly token: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const s = String(ev.data);
      this.raw.push(s);
      const msg = decode<EncounterServerMessage>(s);
      if (msg.type === "encounter_welcome" || msg.type === "encounter_change") this.state = msg.state as EncounterState;
      if (msg.type === "encounter_reject") this.rejected = msg.reason;
      if (msg.type === "encounter_command_rejected") this.commandRejected = { reason: msg.reason, category: msg.category };
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: this.token }));
    await waitFor(() => this.state !== null || this.rejected !== null);
  }
  command(command: EncounterCommand): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command }));
  }
  /** Fire a resolution intent (e.g. a player's own Scan). */
  intent(intent: EncounterIntent): void {
    this.ws.send(encode({ type: "encounter_intent", intent }));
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

async function settle(ms = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

function haystack(client: WireEncounterClient): string {
  return client.raw.join("\n");
}

describe("combatant-information-disclosure — the wire ships FULL data now, regardless of disclosure/showEnemyHp (masking-display-only Phase 2, D1/D2)", () => {
  test("class/loadout/full tiers and the showEnemyHp toggle are all display-only now — every player's wire frame carries the full genuine values throughout, same as the GM's", async () => {
    const enc = "disclosure-fight";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();

    // Spawned pre-disclosed at "class" — `disclosure` is still a real, stored field (the GM's
    // render-time DISCLOSURE control still needs it), it just no longer gates what crosses the wire.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: hostileNpc("reaper", "class") });
    await waitFor(() => gm.state!.combatants["reaper"] !== undefined);
    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("amech") });
    await waitFor(() => gm.state!.combatants["amech"] !== undefined);

    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();

    // ── "class" tier: alice's very first welcome frame ALREADY carries every genuine value —
    // full data ships regardless of disclosure. ──
    expect(alice.state!.combatants["reaper"]).toBeDefined();
    for (const present of ["Redacted Reaper", "npc_reaper", "777", "888", "Secret Cannon Mk-IX", "Phase Cloak Array", "Nightmare Protocol"]) {
      expect(haystack(alice)).toContain(present);
    }
    // Alice's own view of the reaper is byte-identical to the GM's — no redaction axis left.
    expect(alice.state!.combatants["reaper"]).toEqual(gm.state!.combatants["reaper"]);
    expect(alice.state!.combatants["reaper"]!.base.maxHp).toBe(777);
    expect(alice.state!.combatants["reaper"]!.current.hp).toBe(888);
    expect(haystack(gm)).toContain("777");
    expect(haystack(gm)).toContain("888");
    expect(haystack(gm)).toContain("Secret Cannon Mk-IX");

    // ── GM bumps disclosure through loadout/full — the wire bytes don't change at all; every
    // field was already fully present. `disclosure` now only ever gates rendering. ──
    const beforeLoadout = alice.raw.length;
    gm.command({ type: "set_disclosure", actorId: "gm", combatantId: "reaper", disclosure: "loadout" });
    await waitFor(() => gm.state!.combatants["reaper"]!.disclosure === "loadout");
    await settle();
    const loadoutFrames = alice.raw.slice(beforeLoadout).join("\n");
    expect(loadoutFrames).toContain("Secret Cannon Mk-IX");
    expect(loadoutFrames).toContain("777"); // maxHp — never gated on the wire
    expect(alice.state!.combatants["reaper"]!.base).toHaveProperty("maxHp", 777);

    const beforeFull = alice.raw.length;
    gm.command({ type: "set_disclosure", actorId: "gm", combatantId: "reaper", disclosure: "full" });
    await waitFor(() => gm.state!.combatants["reaper"]!.disclosure === "full");
    await settle();
    const fullFrames = alice.raw.slice(beforeFull).join("\n");
    expect(fullFrames).toContain("777");
    expect(fullFrames).toContain("Secret Cannon Mk-IX");
    expect(alice.state!.combatants["reaper"]!.base.maxHp).toBe(777);
    // current.hp was ALREADY on alice's wire the whole time (the showEnemyHp gate is render-only),
    // unaffected by the disclosure-level bump.
    expect(alice.state!.combatants["reaper"]!.current.hp).toBe(888);

    // ── The showEnemyHp toggle is likewise inert on the wire now — 888 was already reaching
    // alice before the GM ever flips it (proven just above); flipping it changes nothing. ──
    expect(gm.state!.showEnemyHp).toBeUndefined();
    gm.command({ type: "set_hp_disclosure", actorId: "gm", showEnemyHp: true });
    await waitFor(() => gm.state!.showEnemyHp === true);
    await settle();
    expect(alice.state!.combatants["reaper"]!.current.hp).toBe(888);
    expect(haystack(gm)).toContain("888");

    gm.close();
    alice.close();
  });
});

describe("combatant-information-disclosure Phase 3 — a player's own Scan reveals over the real wire (tracker D7/3.2)", () => {
  test("alice's mech Scans a hostile she does NOT own — authorized (the scanner-source gate, NOT set_disclosure's GM gate); the reveal still flips the real `disclosure` field, though the wire ships the full stat block even BEFORE the scan (masking-display-only Phase 2, D1/D2 — the mechanism survives, the wire-content assertions invert)", async () => {
    const enc = "disclosure-scan-fight";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();

    // Seeded at "class" — `disclosure` is a real, stored field the render tiers read; it just
    // doesn't gate the wire. GM-owned (controllerSlotId null) — alice does not control it.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: hostileNpc("reaper", "class") });
    await waitFor(() => gm.state!.combatants["reaper"] !== undefined);
    // Alice's OWN mech (controllerSlotId "alice") — the scanner.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("amech") });
    await waitFor(() => gm.state!.combatants["amech"] !== undefined);

    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();

    // Pre-scan: `disclosure` genuinely reads "class", but the stat block is ALREADY on alice's
    // wire — full data ships regardless of disclosure.
    expect(alice.state!.combatants["reaper"]!.disclosure).toBe("class");
    expect(haystack(alice)).toContain("777"); // maxHp — present pre-scan

    // Alice fires her OWN act_scan intent against "reaper" — a combatant she does not own.
    // Authorized because she owns the SCANNER ("amech"), not because she owns the target —
    // the exact same shape as a player's resolved attack legitimately writing an enemy's HP
    // (`canResolveIntent`'s generic `.actor` branch, `packages/domain/src/permissions.ts`).
    const beforeScan = alice.raw.length;
    alice.intent({ type: "request_activate", actor: "amech", action: "act_scan", target: "reaper" });
    await waitFor(() => alice.state!.combatants["reaper"]!.disclosure === "full");
    await settle();

    // NOT denied — a non-owning player's Scan is authorized (the scanner-source gate, not
    // set_disclosure's GM-only gate, which never fires on this path at all).
    expect(alice.commandRejected).toBeNull();
    const scanFrames = alice.raw.slice(beforeScan).join("\n");
    expect(scanFrames).toContain("Secret Cannon Mk-IX");
    expect(alice.state!.combatants["reaper"]!.base.maxHp).toBe(777);
    // current.hp was ALREADY on alice's wire before the scan too (the showEnemyHp gate is
    // render-only); the scan doesn't touch it either way.
    expect(alice.state!.combatants["reaper"]!.current.hp).toBe(888);

    // GM's own socket saw the genuine values throughout, as always.
    expect(haystack(gm)).toContain("777");

    gm.close();
    alice.close();
  });
});
