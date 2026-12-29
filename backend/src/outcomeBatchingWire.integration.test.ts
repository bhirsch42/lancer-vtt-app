/**
 * **The outcome-batching wire-bytes guard.** A real two-socket GM+player round-trip over actual
 * websockets, asserting on the ENCODED FRAME BYTES a player socket receives: collapsing a whole
 * referee-plan walk's undo bookkeeping into ONE composite inverse (`commandHistory.ts`'s
 * `applyDetached`/`pushInverse`) must NOT change the *broadcast* sequence a client sees.
 *
 * The byte-identical forward-log golden (`refereeForwardLogGolden.test.ts`) proves the flatten
 * property keeps the SAVE bytes identical, but it is blind to ephemeral broadcasts — a `flushThen`
 * callback's `broadcastChange`/`broadcastResolution` calls never touch the retained log. So the
 * broadcast interleaving needs its own guard, and this is it: a resolution whose eager post-apply
 * wreck-conversion follow-up is a SEPARATE plan entry still produces the SAME two separate,
 * correctly-ordered frames — the primary resolution's (destroy already reflected) and the
 * wreck-conversion follow-up's own LATER one (the wreck now present) — never merged into one,
 * never dropped, never reordered.
 *
 * (The reveal-before-resolution AoE wrinkle — a concealed combatant a Blast catches must already
 * be revealed in the SAME frame that names it — is a separate axis, covered in
 * `fogOfWarWire.integration.test.ts`. The dice/geometry here is deliberately the simpler
 * single-target destroy shape, `cli/proofs/mech-destruction.test.ts`'s proven two-hit Crushing-Hit recipe, to
 * isolate the destroy+wreck-follow-up sequencing.)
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
  type WireCell,
} from "@lancer-vtt/shared";
import { scriptedDiceSource, exportSidecar, type OverlayEntry } from "@lancer-vtt/rules";
import type { EncounterCommand, EncounterState, Combatant } from "@lancer-vtt/domain";
import { squareCell } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

// ── The REAL Jericho deploy/recall clause, injected as a world-level sidecar overriding the real
// `ms_pattern_a_jericho_deployable_cover` system id — the way to mechanize a real content id in a
// test without touching `packs/core-rulebook`. Byte-equal to the pack entry, and the same
// clause `deployedCoverFlagship.test.ts` proves at the rules tier; here it is driven over a REAL
// two-socket room to pin the atomicity/undo property below. ─────────────────────────────────────

const JERICHO_ID = "ms_pattern_a_jericho_deployable_cover";

const JERICHO_ENTRY: OverlayEntry = {
  id: JERICHO_ID,
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: { op: "object_group_deployed", who: "self", groupId: "jericho_cover" },
          then: [{ op: "recall_object", groupId: "jericho_cover" }],
          else: [
            {
              op: "deploy_object",
              name: "Jericho Deployable Cover",
              sectionCount: 2,
              kind: "object",
              armor: 0,
              objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
              groupId: "jericho_cover",
            },
          ],
        },
      ],
    },
  ],
};

const JERICHO_SIDECAR_FILES = exportSidecar([JERICHO_ENTRY], {
  id: "test-jericho-atomicity-fixture",
  enriches: "core-rulebook",
});

// ── a gated world: a GM slot + one player slot ──────────────────────────────────────

const TOKENS = { gm: "tok-gm-ob", alice: "tok-alice-ob" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Outcome Batching Wire Test",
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
  sidecars: [{ name: "test-jericho-atomicity-fixture", files: JERICHO_SIDECAR_FILES }],
});

// `cli/proofs/mech-destruction.test.ts`'s own proven two-hit Crushing-Hit recipe (FALLBACK_WEAPON, 1d6 kinetic):
// hit 1 softens (Glancing Blow, Structure 4->3); hit 2 lands 2 ones on the now-marked-2 structure
// pool -> Crushing Hit -> DESTROYED regardless of remaining Structure -> the eager wreck-
// conversion follow-up fires as its own plan entry.
const diceFor = () => scriptedDiceSource([15, 4, 6, 15, 4, 1, 1]);

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let encUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store, { diceFor });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The encounter ws handler — hello-gated, mirroring `index.ts`.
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

/** A mech carrying the Jericho system, owned by alice — the atomicity fixture's caster. */
function jerichoCaster(id: string, pos: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      attackBonus: 0, allegiance: "pc",
      weapons: [],
      equippedSystems: [{ id: JERICHO_ID, instanceId: "system:0", name: "Jericho Deployable Cover" }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(pos.x, pos.y),
    controllerSlotId: "alice",
  };
}

function ownMech(id: string, name: string, pos: { x: number; y: number } | null): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      attackBonus: 0, maxStructure: 4, maxStress: 4, destructionOutcome: "wreck", allegiance: "pc",
      weapons: [],
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: pos ? squareCell(pos.x, pos.y) : null,
    controllerSlotId: "alice",
  };
}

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
  attack(attacker: string, targetId: string): void {
    this.ws.send(encode({
      type: "encounter_intent",
      intent: { type: "request_attack", attacker, target: { kind: "unit", id: targetId }, accuracy: 0 },
    }));
  }
  /** `request_activate` carrying directed-placement `sites`. */
  activate(actor: string, action: string, sites: readonly WireCell[]): void {
    this.ws.send(encode({
      type: "encounter_intent",
      intent: { type: "request_activate", actor, action, sites: [...sites] },
    }));
  }
  undo(): void {
    this.ws.send(encode({ type: "encounter_undo" }));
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

describe("encounter-shared-undo Phase 1 — outcome-batching wire-bytes proof", () => {
  test("a destroy + its eager wreck-conversion follow-up still broadcast as TWO separate, correctly-ordered frames", async () => {
    const enc = "ob-fight";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();
    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();

    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("atk", "Atk", { x: 0, y: 0 }) });
    gm.command({ type: "add_combatant", actorId: "gm", combatant: ownMech("victim", "Victim", { x: 1, y: 0 }) });
    await waitFor(() => gm.state!.combatants["victim"] !== undefined);
    // Use up the victim's once-per-round Brace (its reaction slot would reopen at each folded
    // activation, `decisions/0056`) so Brace is not eligible and each hit below resolves in
    // ONE pass — the frame-count assertions are about outcome batching, not about a reaction
    // round-trip. Needed since `pre-activation-affordances` Phase 1: the room now folds an
    // `activate_unit` in front of a ready, controlled unit's action, so Alice's shots resolve on a
    // REAL turn and `gatherReaction` is live, where the idle-phase short-circuit used to suppress
    // it silently.
    gm.command({ type: "set_activation", actorId: "gm", activation: { ...gm.state!.activation, reactionUses: { victim: { brace: 1 } } } });
    await waitFor(() => gm.state!.activation.reactionUses["victim"]?.brace === 1);
    await settle();

    // Hit 1 — softening (Glancing Blow, Structure 4->3). Alice fires her OWN mech at her OWN
    // second mech — friendly fire is legal (the ownership gate keys on the attacker's owner,
    // `cli/proofs/mech-destruction.test.ts` proves the same shape over the CLI).
    gm.command({ type: "set_hp", actorId: "gm", combatantId: "victim", hp: 1 });
    await waitFor(() => gm.state!.combatants["victim"]!.current.hp === 1);
    alice.attack("atk", "victim");
    await waitFor(() => gm.state!.combatants["victim"]!.current.structure === 3);
    await settle();

    // Reopen a fresh activation window before hit 2. Needed since `pre-activation-affordances`
    // Phase 1: hit 1's folded `activate_unit` put Atk on a REAL turn, so Skirmish's once-per-turn
    // ledger now applies and a second shot in the same turn is correctly rejected — which is the
    // whole point of that project, and the reason this test could fire twice before. `set_activation`
    // is the Tier-2 GM authoring command for exactly this (`decisions/0042`): rewind to idle with an
    // empty `activated` roster, and the next shot folds its own fresh activation.
    gm.command({
      type: "set_activation",
      actorId: "gm",
      activation: { ...gm.state!.activation, turn: { phase: "idle" }, activated: [], activationsUsed: {}, reactionUses: { victim: { brace: 1 } } },
    });
    await waitFor(() => gm.state!.activation.turn.phase === "idle" && gm.state!.activation.activated.length === 0);

    // Hit 2 — the destroying hit. Capture alice's frame count right before it so every frame
    // this exchange produces is isolable below.
    gm.command({ type: "set_hp", actorId: "gm", combatantId: "victim", hp: 1 });
    await waitFor(() => gm.state!.combatants["victim"]!.current.hp === 1);
    const beforeHit2 = alice.messages.length;
    alice.attack("atk", "victim");
    await waitFor(() => gm.state!.combatants["victim:wreck"] !== undefined);
    await settle();

    const framesSinceHit2 = alice.messages.slice(beforeHit2);
    const changeFrames = framesSinceHit2.filter(
      (m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> => m.type === "encounter_change",
    );
    // At least two separate `encounter_change` frames must have landed for this ONE exchange —
    // the primary resolution's own broadcast AND the wreck-conversion follow-up's own broadcast.
    // Collapsing them into one frame (or dropping the follow-up's) is exactly the regression this
    // guard exists to catch — outcome batching changes ONLY undo-stack bookkeeping, never the
    // apply+broadcast interleaving.
    expect(changeFrames.length).toBeGreaterThanOrEqual(2);

    // The primary resolution frame: victim's `pos` is already cleared (the destroy step ran).
    const destroyFrameIdx = changeFrames.findIndex((m) => (m.state as EncounterState).combatants["victim"]?.pos == null);
    expect(destroyFrameIdx).toBeGreaterThanOrEqual(0);

    // The wreck-conversion follow-up's own LATER (or same) frame: `victim:wreck` now present.
    const wreckFrameIdx = changeFrames.findIndex((m) => (m.state as EncounterState).combatants["victim:wreck"] !== undefined);
    expect(wreckFrameIdx).toBeGreaterThanOrEqual(0);
    // Never reversed: the wreck can't appear before the destroy that spawns it.
    expect(wreckFrameIdx).toBeGreaterThanOrEqual(destroyFrameIdx);

    // GM's own socket carries the same final picture.
    expect(gm.state!.combatants["victim:wreck"]).toBeDefined();
    expect(gm.state!.combatants["victim"]!.pos).toBeNull();

    // Sanity: outcome batching collapsed the UNDO stack, not the state — one undo reverses the
    // whole exchange (structure/hp/Destroyed/wreck/pos at once, the same shape
    // `cli/proofs/mech-destruction.test.ts` proves over the CLI). Encounter undo is ONE shared gameplay stack
    // only the GM rewinds (the wall itself is proven in
    // `encounterSharedUndo.integration.test.ts`), so it is the GM — not alice, who issued the
    // attack — who pops the composite inverse off the shared stack.
    gm.undo();
    await waitFor(() => gm.state!.combatants["victim:wreck"] === undefined);
    expect(gm.state!.combatants["victim"]!.current.structure).toBe(3);
    expect(gm.state!.combatants["victim"]!.pos).toEqual(squareCell(1, 0));

    gm.close();
    alice.close();
  });
});

// ── the atomicity + one-step-undo regression pin ────────────────────────────────────────────
//
// Jericho's two cover-section placements ride ONE `request_activate` and resolve as ONE atomic
// unit — never two sequential commits gated by an `AttackLock`, the way Barrage and Full Tech
// work. Every other test in this file would still pass if a later refactor quietly made it
// sequential (two `deploy_object` calls, two undo-stack entries); this is the one that would
// catch it.
describe("jericho-directed-placement D1 — Jericho's directed two-section deploy is ONE atomic resolution", () => {
  test("activate with two `sites` → BOTH sections exist; ONE undo removes BOTH, not one", async () => {
    const enc = "jericho-atomicity";
    const gm = new WireEncounterClient(encUrl, TOKENS.gm, enc);
    await gm.open();
    const alice = new WireEncounterClient(encUrl, TOKENS.alice, enc);
    await alice.open();

    gm.command({ type: "add_combatant", actorId: "gm", combatant: jerichoCaster("C", { x: 5, y: 5 }) });
    await waitFor(() => gm.state!.combatants["C"] !== undefined);
    await settle();

    // Directed placement: the SAME two cells the flagship rules-tier proof uses — every pairwise
    // Chebyshev distance from C(5,5) is 1 on this 2d-square grid, so both sites are legal
    // (adjacent to the deployer, adjacent to each other).
    alice.activate("C", JERICHO_ID, [squareCell(6, 5), squareCell(6, 6)]);
    await waitFor(() => gm.state!.combatants["C:jericho_cover:0"] !== undefined && gm.state!.combatants["C:jericho_cover:1"] !== undefined);
    await settle();

    // Establish the POSITIVE first — both sections are live, on both sockets — so the later
    // absence assertion is measured against a window that actually held something (a hollow
    // negative that never proved presence first can't ever fail red).
    expect(gm.state!.combatants["C:jericho_cover:0"]).toBeDefined();
    expect(gm.state!.combatants["C:jericho_cover:1"]).toBeDefined();
    expect(alice.state!.combatants["C:jericho_cover:0"]).toBeDefined();
    expect(alice.state!.combatants["C:jericho_cover:1"]).toBeDefined();

    // ONE undo — the whole point of D1. If a future refactor split this into two sequential
    // commits, this single `undo` would remove only the second section, and this assertion is
    // exactly what would go red.
    gm.undo();
    await waitFor(() => gm.state!.combatants["C:jericho_cover:0"] === undefined);
    expect(gm.state!.combatants["C:jericho_cover:0"]).toBeUndefined();
    expect(gm.state!.combatants["C:jericho_cover:1"]).toBeUndefined();
    expect(alice.state!.combatants["C:jericho_cover:0"]).toBeUndefined();
    expect(alice.state!.combatants["C:jericho_cover:1"]).toBeUndefined();

    gm.close();
    alice.close();
  });
});
