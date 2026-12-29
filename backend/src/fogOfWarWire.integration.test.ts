/**
 * **The fog-of-war wire-bytes proof.** A real two-socket (GM + player) round-trip over actual
 * websockets, asserting on the **encoded frame bytes** a player socket receives — never on
 * internal server state — because a leak lives in the bytes that cross the wire, not in what
 * the server happens to hold in memory.
 *
 * Boots a real `WorldRooms` over an `InMemoryWorldStore` (a GM slot + a player slot, the same
 * pattern as `ownershipGate.integration.test.ts`) behind real Bun websockets on an ephemeral
 * port, with a scripted dice source so the Blast attack's outcome is deterministic.
 *
 * Proves:
 *   - a player's `encounter_welcome` never contains a concealed combatant's id/name;
 *   - every `encounter_change` a player receives — a plain edit, a reposition, a
 *     `remove_combatant` of a still-concealed unit (the event-breadcrumb gotcha: a pure
 *     post-apply filter can't classify a removal) — never contains it either;
 *   - the AoE auto-reveal ordering: a Blast that catches a concealed ambusher reveals it
 *     before/at the SAME broadcast that carries the `resolution` rider naming it — never a
 *     frame where the rider names it but `state.combatants` doesn't yet;
 *   - the durable feed (`world.game.feedSnapshot()`) never carries an entry for a command/
 *     resolution that touched a still-concealed combatant;
 *   - the occupancy-collision reject a player can trigger at will never names a concealed
 *     blocker;
 *   - the GM's own socket sees everything throughout (the projection is per-viewer, not
 *     a blanket hide).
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
  type EncounterServerMessage,
} from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { EncounterCommand, EncounterState, Combatant, SitrepConfig } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import type { SystemFeedEntry } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

// ── a gated world: a GM slot + one player slot ──────────────────────────────────────

const TOKENS = { gm: "tok-gm", alice: "tok-alice" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Fog Test",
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

// The AoE resolution's dice, matching `resolve.aoe.test.ts`'s Howitzer fixture (same weapon
// shape + geometry below): shared base 2d6=[3,3], crit-ext 2d6=[1,1]
// (drawn once regardless of crit), then a to-hit per caught target in disk order —
// "target1" (the aimed cell itself) d20=12, "ambusher" (Chebyshev 2 out) d20=14. Both clear
// evasion 8 at attackBonus 0.
const diceFor = () => scriptedDiceSource([3, 3, 1, 1, 12, 14]);

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let encUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store, { diceFor });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The encounter ws handler — hello-gated, mirroring `index.ts`: `encounter_join` must carry
  // a token that verifies to a slot before the room is resolved.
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

// ── fixtures + a wire-capturing client ──────────────────────────────────────────────

function npc(id: string, name: string, opts: { pos?: { x: number; y: number }; concealed?: boolean } = {}): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: opts.pos ? squareCell(opts.pos.x, opts.pos.y) : null,
    controllerSlotId: null,
    ...(opts.concealed !== undefined ? { concealed: opts.concealed } : {}),
  };
}

/** Alice's own mech — placed at `pos`, carrying the Howitzer for the AoE test. */
function ownMech(id: string, name: string, pos: { x: number; y: number } | null): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [{
        id: "w_howitzer", name: "Howitzer",
        damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
        ap: false, overkill: false, reliable: 0,
        range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
      }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: pos ? squareCell(pos.x, pos.y) : null,
    controllerSlotId: "alice",
  };
}

/**
 * An encounter client that captures every **raw encoded frame** it receives (the
 * string-level proof surface), alongside decoded messages and reconciled `state` for
 * structural asserts. `rejection` captures the last relayed `encounter_command_rejected`
 * reason.
 */
class WireEncounterClient {
  readonly ws: WebSocket;
  state: EncounterState | null = null;
  rejected: string | null = null;
  rejection: string | null = null;
  readonly raw: string[] = [];
  readonly messages: EncounterServerMessage[] = [];
  constructor(url: string, readonly token: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const s = String(ev.data);
      this.raw.push(s);
      const msg = decode<EncounterServerMessage>(s);
      this.messages.push(msg);
      if (msg.type === "encounter_welcome" || msg.type === "encounter_change") this.state = msg.state as EncounterState;
      if (msg.type === "encounter_reject") this.rejected = msg.reason;
      if (msg.type === "encounter_command_rejected") this.rejection = msg.reason;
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
  attack(attacker: string, cell: { x: number; y: number }, weapon: string): void {
    this.ws.send(encode({
      type: "encounter_intent",
      intent: { type: "request_attack", attacker, target: { kind: "cell", cell: squareCell(cell.x, cell.y) }, weapon, accuracy: 0 },
    }));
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

/** Give the server a beat to process a fire-and-forget command with no state change to await on. */
async function settle(ms = 60): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** Every raw frame joined into one haystack, for a single "never appeared anywhere" assertion. */
function haystack(client: WireEncounterClient): string {
  return client.raw.join("\n");
}

describe("fog-of-war Phase 2.5 — the wire-bytes proof (GM + player, real websockets)", () => {
  test("welcome, change, remove, AoE-reveal ordering, feed suppression, generic collision reject, GM sees all", async () => {
    const enc = "fow-fight";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();

    // ── Basic wire hygiene on a concealed combatant (welcome / change / remove) ──

    // Spawned pre-concealed, so it is concealed from the very first byte. A separate
    // add-then-conceal (the "flash" sequence — the add is broadcast while still visible) is a
    // distinct, accepted gap; see the `flasher` case below for what suppression DOES guarantee
    // about the conceal command itself.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("hidden1", "Ghost One", { pos: { x: 1, y: 1 }, concealed: true }) });
    await waitFor(() => gm.state!.combatants["hidden1"] !== undefined);

    // Alice joins AFTER concealment is already live — her welcome must never mention it.
    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();
    expect(alice.state!.combatants["hidden1"]).toBeUndefined();
    expect(haystack(alice)).not.toContain("hidden1");
    expect(haystack(alice)).not.toContain("Ghost One");

    // A plain edit on the still-concealed combatant broadcasts an `encounter_change` to
    // alice (whole-state LWW) — must still never mention it.
    gm.command({ type: "place_token", actorId: "gm", combatantId: "hidden1", to: squareCell(2, 2) });
    await waitFor(() => JSON.stringify(gm.state!.combatants["hidden1"]!.pos) === JSON.stringify(squareCell(2, 2)));
    await settle(); // let the broadcast reach alice too
    expect(haystack(alice)).not.toContain("hidden1");
    expect(alice.state!.combatants["hidden1"]).toBeUndefined();

    // `remove_combatant` of a STILL-concealed unit — the gotcha: a pure post-apply filter
    // can't classify it (it's gone from post-apply `combatants`), so the event breadcrumb
    // needs the pre-apply state. Alice's frame for this change must carry no trace of it.
    gm.command({ type: "remove_combatant", actorId: "gm", combatantId: "hidden1" });
    await waitFor(() => gm.state!.combatants["hidden1"] === undefined);
    await settle();
    expect(haystack(alice)).not.toContain("hidden1");
    expect(haystack(alice)).not.toContain("Ghost One");

    // The GM's OWN frames, by contrast, saw it throughout (concealment is per-viewer, not
    // a blanket hide) — sanity check the projection isn't over-hiding.
    expect(haystack(gm)).toContain("hidden1");
    expect(haystack(gm)).toContain("Ghost One");

    // ── Sanity: the occupancy-collision reject never names a concealed blocker ──

    // A second concealed combatant ("ambusher", added below) will occupy (7,5). Alice's
    // OWN second, unplaced mech tries to first-place directly onto that cell — the
    // reducer's footprint/occupancy reject fires (a first placement skips the activation
    // wall entirely), and it must stay generic.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("scout", "Alice Scout", null) });
    await waitFor(() => gm.state!.combatants["scout"] !== undefined);

    // ── The AoE auto-reveal ordering ──

    // "target1" — a visible NPC at the aimed cell. "ambusher" — a SECOND concealed NPC,
    // Chebyshev-2 away (inside the Howitzer's Blast 2), the same geometry
    // `resolve.aoe.test.ts` proves a Blast catches alongside its aimed target.
    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("target1", "Target One", { pos: { x: 5, y: 5 } }) });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("ambusher", "Ambusher", { pos: { x: 7, y: 5 }, concealed: true }) });
    await waitFor(() => gm.state!.combatants["ambusher"] !== undefined);
    // Even the ADD itself (spawned pre-concealed, so no flash) never reached alice.
    expect(haystack(alice)).not.toContain("ambusher");
    expect(haystack(alice)).not.toContain("Ambusher");

    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("amech", "Alice Mech", { x: 0, y: 0 }) });
    await waitFor(() => gm.state!.combatants["amech"] !== undefined);

    // The collision reject: alice's "scout" tries to place onto ambusher's cell (7,5).
    alice.command({ type: "move_token", actorId: "alice", combatantId: "scout", to: squareCell(7, 5) });
    await waitFor(() => alice.rejection !== null);
    expect(alice.rejection).not.toContain("ambusher");
    expect(alice.rejection).not.toContain("Ambusher");
    expect(alice.rejection).toContain("overlapping another token"); // the generic, accepted phrasing

    // Alice fires the Blast at the aimed cell (5,5) — her own mech, so the ownership gate
    // (keyed on the attacker she controls, not the cell/targets) passes.
    const beforeAttackFrameCount = alice.raw.length;
    alice.attack("amech", { x: 5, y: 5 }, "w_howitzer");
    await waitFor(() => alice.state!.combatants["ambusher"] !== undefined);

    // The reveal landed — ambusher is now visible to alice, and its name is no longer
    // suppressed from raw text (this frame IS allowed to carry it, going forward).
    expect(alice.state!.combatants["ambusher"]!.concealed).toBeFalsy();

    // THE ORDERING PIN: every frame alice received carrying a `resolution` that references
    // "ambusher" must ALREADY show it in that SAME frame's `state` — never a frame where the
    // rider names it one message before the state does (the apply-before-broadcast leak).
    const framesSinceAttack = alice.messages.slice(beforeAttackFrameCount);
    const resolutionFrames = framesSinceAttack.filter(
      (m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> =>
        m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined,
    );
    const ambusherResolutionFrames = resolutionFrames.filter((m) => JSON.stringify(m.resolution).includes("ambusher"));
    expect(ambusherResolutionFrames.length).toBeGreaterThan(0); // the AoE really did catch it
    for (const frame of ambusherResolutionFrames) {
      expect((frame.state as EncounterState).combatants["ambusher"]).toBeDefined();
    }

    // GM's socket saw ambusher from the moment it was created — unaffected throughout.
    expect(haystack(gm)).toContain("ambusher");

    // ── A separate add-then-conceal ("flasher") — isolates what feed suppression actually
    // guarantees about the `set_concealed` command's OWN feed line, distinct from the
    // accepted deploy-flash gap above (an EARLIER add while still visible legitimately
    // bridges) ──

    gm.command({ type: "add_combatant", actorId: "gm", combatant: npc("flasher", "Flasher", { pos: { x: 9, y: 9 } }) });
    await waitFor(() => gm.state!.combatants["flasher"] !== undefined);
    gm.command({ type: "set_concealed", actorId: "gm", combatantId: "flasher", concealed: true });
    await waitFor(() => gm.state!.combatants["flasher"]!.concealed === true);
    gm.command({ type: "set_hp", actorId: "gm", combatantId: "flasher", hp: 3 });
    await waitFor(() => gm.state!.combatants["flasher"]!.current.hp === 3);

    // ── Feed suppression — the durable feed never named a STILL-concealed combatant at
    // command time ──

    const feed = world.game.feedSnapshot();
    const feedText = feed.map((e) => JSON.stringify(e)).join("\n");
    // hidden1: concealed from spawn through move/removal — no line at all.
    expect(feedText).not.toContain("hidden1");
    expect(feedText).not.toContain("Ghost One");
    // ambusher: spawned pre-concealed AND the resolution that touched it had to
    // auto-reveal it mid-flight — a resolution that "had to reveal something along the way"
    // never reaches the feed either, permanently (no retroactive un-suppression once the
    // live reveal lands above).
    expect(feedText).not.toContain("ambusher");
    expect(feedText).not.toContain("Ambusher");
    // flasher: its EARLIER add (while visible) legitimately bridged (the accepted
    // deploy-flash gap) — but the concealing command itself, and the later set_hp on the
    // now-concealed unit, must NOT: exactly one command line named "Flasher" (the add),
    // never a second one.
    const flasherLines = feed.filter((e) => e.kind === "system" && e.event === "command" && JSON.stringify(e).includes("Flasher"));
    expect(flasherLines).toHaveLength(1);
    expect((flasherLines[0] as SystemFeedEntry).text).toBe("GM: Deployed unit — Flasher");
    // Sanity: the feed isn't just empty — ordinary (non-concealed) activity DID bridge
    // (the scout/target1/amech/flasher deploys, at minimum).
    const commands = feed.filter((e): e is SystemFeedEntry => e.kind === "system" && e.event === "command");
    expect(commands.length).toBeGreaterThan(0);

    gm.close();
    alice.close();
  });
});

describe("sitrep-engine Phase 4.3 — Recon's hidden True CZ never reaches a player's wire frames", () => {
  test("welcome + a re-authoring change both omit `hidden` for a player; the GM's own frames retain it", async () => {
    const enc = "sitrep-recon";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();

    const recon: SitrepConfig = {
      type: "recon",
      roundLimit: 6,
      zones: [
        { id: "cz-nw", kind: "control", rects: [{ x: 0, y: 0, w: 2, h: 2 }], hidden: true },
        { id: "cz-ne", kind: "control", rects: [{ x: 10, y: 0, w: 2, h: 2 }] },
        { id: "cz-sw", kind: "control", rects: [{ x: 0, y: 10, w: 2, h: 2 }] },
        { id: "cz-se", kind: "control", rects: [{ x: 10, y: 10, w: 2, h: 2 }] },
      ],
    };
    gm.command({ type: "set_sitrep", actorId: "gm", sitrep: recon });
    await waitFor(() => gm.state!.sitrep !== undefined);
    expect(gm.state!.sitrep!.zones.find((z) => z.id === "cz-nw")!.hidden).toBe(true);

    // Alice joins AFTER the sitrep is already authored, with NO combatants in the encounter
    // at all — the early-return hazard: zero concealed combatants, yet her
    // `encounter_welcome` frame must still omit the designation.
    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();
    expect(alice.state!.sitrep).toBeDefined();
    expect(alice.state!.sitrep!.zones.every((z) => z.hidden === undefined)).toBe(true);
    expect(haystack(alice)).not.toContain("\"hidden\":true");
    // The four CZs are all still there for alice — she needs to know where to fight.
    expect(alice.state!.sitrep!.zones.map((z) => z.id).sort()).toEqual(["cz-ne", "cz-nw", "cz-se", "cz-sw"]);

    // A later re-author (a plain `encounter_change`, whole-state LWW broadcast) moving the
    // True CZ is redacted the same way — not just the welcome frame.
    const recon2: SitrepConfig = {
      ...recon,
      zones: [
        { id: "cz-nw", kind: "control", rects: [{ x: 0, y: 0, w: 2, h: 2 }] },
        { id: "cz-ne", kind: "control", rects: [{ x: 10, y: 0, w: 2, h: 2 }] },
        { id: "cz-sw", kind: "control", rects: [{ x: 0, y: 10, w: 2, h: 2 }] },
        { id: "cz-se", kind: "control", rects: [{ x: 10, y: 10, w: 2, h: 2 }], hidden: true },
      ],
    };
    gm.command({ type: "set_sitrep", actorId: "gm", sitrep: recon2 });
    await waitFor(() => gm.state!.sitrep!.zones.find((z) => z.id === "cz-se")!.hidden === true);
    await settle();
    expect(alice.state!.sitrep!.zones.every((z) => z.hidden === undefined)).toBe(true);
    expect(haystack(alice)).not.toContain("\"hidden\":true");

    // The GM's own frames retain the true designation throughout — the redaction is
    // per-viewer, never a blanket hide.
    expect(gm.state!.sitrep!.zones.find((z) => z.id === "cz-se")!.hidden).toBe(true);
    expect(haystack(gm)).toContain("\"hidden\":true");

    gm.close();
    alice.close();
  });
});
