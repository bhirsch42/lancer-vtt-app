/**
 * **The ephemeral `game_decision`/`game_decision_resolved` bridge, over a real `/ws/game` socket.**
 * The prompt/answer round-trip lives on `/ws/encounter` (driven directly through the real
 * `EncounterRoom`, in-process — no websocket); the ephemeral COMMS.app decision card is the SAME
 * decision, bridged server-side (`WorldRooms.boot`'s `feedBridge`) onto the durable `/ws/game` game
 * room, which we drive with real `WebSocket`s. `game_decision`/`game_decision_resolved` are the
 * ephemeral twin of the `game_fx`/`game_fx_event` channel.
 *
 * Proves:
 *   - a **cross-actor** decision (Brace: attacker alice, defender bob) broadcasts `game_decision`
 *     to every connected `/ws/game` slot (gm, alice, bob, and a bystander carol) with the right
 *     `who`/`kind`/`options`/`incomingDamage`/`names`/`source`;
 *   - resolving it (bob answers) broadcasts `game_decision_resolved { promptId }` to everyone;
 *   - a **same-actor** prompt (Lock On consume) emits NO card at all;
 *   - the **fog gate**: with a concealed attacker, `game_decision`/`game_decision_resolved` reach
 *     ONLY the decider (bob) + the GM — never the attacker's own owner (alice) or a bystander
 *     (carol) — proving a concealed attacker never leaks to the table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import {
  WS_GAME_PATH,
  decode,
  encode,
  type GameClientMessage,
  type GameServerMessage,
  type GameLoginRequest,
} from "@lancer-vtt/shared";
import { scriptedDiceSource, spawnMech } from "@lancer-vtt/rules";
import type { Combatant, PilotData } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { unwrap } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import { authToken } from "./testGameAuth";
import type { RoomSocket } from "./commandRoom";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A fresh store: GM + three players — alice (attacker's owner), bob (defender's owner), carol (a bystander who owns nothing). */
function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Decision Card Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: {
          gm: slot("gm", "GM", "gm"),
          alice: slot("alice", "Alice", "player"),
          bob: slot("bob", "Bob", "player"),
          carol: slot("carol", "Carol", "player"),
        },
      },
      tokens: {},
    },
  });
}

/** A minimal in-process encounter socket that drops everything — the encounter side is driven directly (no ws), only `/ws/game` is real. */
class SinkSocket implements RoomSocket {
  send(): void {}
}

/** A plain mech, optionally concealed, owned by `owner`. No frozen weapons → the resolver's fallback 1d6 kinetic strike (mirrors `promptRoundtrip.integration.test.ts`). */
function mech(id: string, owner: string, opts: { concealed?: boolean; co?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: owner,
    ...(opts.co ? { coControllerSlotIds: opts.co } : {}),
    ...(opts.concealed ? { concealed: true } : {}),
  };
}

/** Boot a fresh `WorldRooms` + a real `/ws/game` server (mirrors `directives.integration.test.ts`'s harness). */
async function setup(diceSeq: number[]): Promise<{ world: WorldRooms; server: ReturnType<typeof Bun.serve>; gameUrl: string }> {
  const world = await WorldRooms.boot(freshStore(), { hostKey: "gm", diceFor: () => scriptedDiceSource(diceSeq) });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();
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
            socket = { send: (d: string) => ws.send(d), close: () => ws.close() };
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
  const server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  const gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  return { world, server, gameUrl };
}

/** A real-WebSocket Game client recording every message (mirrors `directives.integration.test.ts`'s `GameClient`). */
class GameClient {
  readonly messages: GameServerMessage[] = [];
  readonly ws: WebSocket;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      this.messages.push(decode<GameServerMessage>(String(ev.data)));
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
  }
  last<T extends GameServerMessage["type"]>(type: T): Extract<GameServerMessage, { type: T }> | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i]!.type === type) return this.messages[i] as Extract<GameServerMessage, { type: T }>;
    }
    return undefined;
  }
  has(type: GameServerMessage["type"]): boolean {
    return this.messages.some((m) => m.type === type);
  }
  count(type: GameServerMessage["type"]): number {
    return this.messages.filter((m) => m.type === type).length;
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

async function join(gameUrl: string, world: WorldRooms, credential: GameLoginRequest): Promise<GameClient> {
  const c = new GameClient(gameUrl);
  await c.open();
  const token = await authToken(world.game, credential);
  c.ws.send(encode({ type: "game_hello", token }));
  await waitFor(() => c.has("game_welcome") || c.has("game_reject"));
  return c;
}

let cleanup: (() => void) | undefined;
afterEach(async () => {
  if (cleanup !== undefined) cleanup();
  await settle();
  cleanup = undefined;
});

describe("reaction-decision-surface Phase 3 — game_decision / game_decision_resolved over /ws/game", () => {
  test("a cross-actor Brace decision broadcasts game_decision to the whole table; resolving broadcasts game_decision_resolved", async () => {
    // d20=8 (hit vs evasion 8), dmg-d6=4 — the same fixture `promptRoundtrip.integration.test.ts`'s
    // Brace test uses. Trailing 99s are a re-draw tripwire (the answered re-submit must replay, not re-roll).
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const alice = await join(gameUrl, world, { slotId: "alice" });
    const bob = await join(gameUrl, world, { slotId: "bob" });
    const carol = await join(gameUrl, world, { slotId: "carol" });

    // Drive the encounter side directly (in-process) — deploy + start alice's turn + fire the attack.
    const room = world.resolveEncounter("enc-brace");
    const gmid = room.join(new SinkSocket(), "gm");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });

    // Every connected slot gets the card — not fog-suppressed (no concealment involved).
    await waitFor(() => [gm, alice, bob, carol].every((c) => c.has("game_decision")));
    for (const c of [gm, alice, bob, carol]) {
      const d = c.last("game_decision")!;
      expect(d.promptId).toBe("brace:bmech");
      expect(d.who).toBe("bmech");
      // `who` is bmech's COMBATANT id, not a slot id — `whoSlotIds` are the decider's CONTROLLING
      // slots (bob), the field the client actually gates its buttons on: `who === actorId` can
      // never match, since `actorId` is a slot id.
      expect(d.whoSlotIds).toEqual(["bob"]);
      expect(d.kind).toBe(
        "Brace? Resistance to all damage, heat, and burn from this attack, and +1 Difficulty to all other attacks against you until the end of your next turn.",
      );
      // The short title + one-line cost the card renders in place of the sentence above.
      expect(d.title).toBe("Brace");
      expect(d.summary).toBe("Uses your reaction · next turn: 1 quick action, no reactions");
      expect(d.options).toEqual([{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }]);
      expect(d.incomingDamage).toEqual({ type: "kinetic", rolled: 4, ifDeclined: 4, ifReacted: 2 });
      expect(d.names).toMatchObject({ amech: "amech", bmech: "bmech" });
      expect(d.source).toBe("amech");
    }

    // Bob (the decider) answers 'brace' — re-submit the echoed intent with the choice recorded.
    room.handle(gmid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "amech",
        target: { kind: "unit", id: "bmech" },
        accuracy: 0,
        recordedDice: [8, 4],
        choices: { "brace:bmech": "brace" },
      },
    });

    // Every client that got the card also gets the teardown, table-wide.
    await waitFor(() => [gm, alice, bob, carol].every((c) => c.has("game_decision_resolved")));
    for (const c of [gm, alice, bob, carol]) {
      expect(c.last("game_decision_resolved")!.promptId).toBe("brace:bmech");
    }
    expect(room.state.combatants["bmech"]!.current.hp).toBe(18); // Resistance halved 4 → 2

    for (const c of [gm, alice, bob, carol]) c.close();
  });

  test("a same-actor prompt (Lock On consume) emits NO game_decision card", async () => {
    // Dice: [d20=14 hit, acc-d6=3, dmg-d6=5] then the consume/keep pause; trailing 99s tripwire.
    const { world, server, gameUrl } = await setup([14, 3, 5, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const alice = await join(gameUrl, world, { slotId: "alice" });

    const room = world.resolveEncounter("enc-lockon");
    const gmid = room.join(new SinkSocket(), "gm");
    const attacker = mech("amech", "alice");
    const target: Combatant = { ...mech("bmech", "bob"), base: { ...mech("bmech", "bob").base, evasion: 1 }, statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] };
    for (const c of [attacker, target]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });

    // Give the (non-)broadcast time to arrive if it were going to.
    await settle();
    expect(gm.has("game_decision")).toBe(false);
    expect(alice.has("game_decision")).toBe(false);

    for (const c of [gm, alice]) c.close();
  });

  test("fog gate: a concealed combatant's Brace card/teardown reach ONLY the decider + GM — never a bystander or an uninvolved owner", async () => {
    // The DEFENDER (bmech, bob's) is concealed, not the attacker: `activate_unit` auto-reveals a
    // concealed combatant the instant its turn starts ("turn.actor can never hold a concealed
    // id") — and Brace eligibility REQUIRES the attacker's turn to be active — so a genuinely
    // concealed ATTACKER raising a Brace prompt is structurally impossible in this engine. The
    // defender never activates, so its concealment survives until the attack's own pre-dice
    // auto-reveal guard clears it mid-resolve — exactly the `revealed.size > 0` signal
    // `broadcastResolution`'s (and `sendDecisionPrompt`'s) fog gate keys on. The suppression is
    // symmetric over EITHER side of the resolution touching a concealed combatant, so this proves
    // the same gate a "concealed attacker" would hit.
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const alice = await join(gameUrl, world, { slotId: "alice" }); // owns the attacker — uninvolved as decider
    const bob = await join(gameUrl, world, { slotId: "bob" }); // owns the CONCEALED defender — the decider
    const carol = await join(gameUrl, world, { slotId: "carol" }); // bystander, owns nothing

    const room = world.resolveEncounter("enc-fog");
    const gmid = room.join(new SinkSocket(), "gm");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob", { concealed: true })]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });

    // The decider (bob) + the GM get the card — the attacker's owner (alice) and the
    // bystander (carol) do NOT, even though a non-suppressed Brace would reach everyone.
    await waitFor(() => gm.has("game_decision") && bob.has("game_decision"));
    await settle();
    expect(gm.last("game_decision")!.promptId).toBe("brace:bmech");
    expect(bob.last("game_decision")!.promptId).toBe("brace:bmech");
    expect(bob.last("game_decision")!.whoSlotIds).toEqual(["bob"]);
    expect(alice.has("game_decision")).toBe(false);
    expect(carol.has("game_decision")).toBe(false);

    // Resolve — the teardown reaches the SAME narrowed set.
    room.handle(gmid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "amech",
        target: { kind: "unit", id: "bmech" },
        accuracy: 0,
        recordedDice: [8, 4],
        choices: { "brace:bmech": "brace" },
      },
    });
    await waitFor(() => gm.has("game_decision_resolved") && bob.has("game_decision_resolved"));
    await settle();
    expect(gm.last("game_decision_resolved")!.promptId).toBe("brace:bmech");
    expect(bob.last("game_decision_resolved")!.promptId).toBe("brace:bmech");
    expect(alice.has("game_decision_resolved")).toBe(false);
    expect(carol.has("game_decision_resolved")).toBe(false);

    for (const c of [gm, alice, bob, carol]) c.close();
  });

  /**
   * **The fog-suppressed card set widens to co-drivers, and that is a DISCLOSURE widening, so it
   * gets its own pin rather than riding along silently.**
   *
   * `sendDecisionPrompt`'s `target` derives from its `recipients`, so widening `recipients` to
   * co-drivers widens fog-suppressed decision-card delivery in the same motion. That is intended
   * — a co-driver must see the card for their own unit's decision, or the table stalls on a prompt
   * nobody they can see is holding — but it means a player who is NOT the owner of record now
   * receives a card about a CONCEALED combatant. This is the assertion that keeps that from being
   * discovered by accident later.
   *
   * The bystander leg is the control: the set widens to CONTROLLERS, not to everyone.
   */
  test("C2.5 — a fog-suppressed decision card reaches a CO-DRIVER of the concealed unit, and still not a bystander", async () => {
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const alice = await join(gameUrl, world, { slotId: "alice" }); // owns the attacker — the bystander control
    const bob = await join(gameUrl, world, { slotId: "bob" });     // owns the CONCEALED defender
    const carol = await join(gameUrl, world, { slotId: "carol" }); // CO-DRIVES the concealed defender

    const room = world.resolveEncounter("enc-fog-co");
    const gmid = room.join(new SinkSocket(), "gm");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob", { concealed: true, co: ["carol"] })]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });

    // THE WIDENING: carol co-drives the concealed defender, so the suppressed card reaches her.
    await waitFor(() => gm.has("game_decision") && bob.has("game_decision") && carol.has("game_decision"));
    await settle();
    expect(bob.last("game_decision")!.promptId).toBe("brace:bmech");
    expect(carol.last("game_decision")!.promptId).toBe("brace:bmech");
    // Both controllers ride the card, so either can answer it.
    expect(carol.last("game_decision")!.whoSlotIds).toEqual(["bob", "carol"]);
    // THE CONTROL: alice owns the ATTACKER and co-drives nothing — the suppressed set widened
    // to the defender's controllers, not to the table.
    expect(alice.has("game_decision")).toBe(false);

    for (const c of [gm, alice, bob, carol]) c.close();
  });

  /**
   * **GM damage names its decider only as `target`, so the fog gate has to key on the decider.**
   * `request_gm_damage` has no source combatant and its target is deliberately NOT a pre-dice
   * auto-reveal participant (being damaged is not acting — `encounterIntentShapes.ts`), so
   * nothing in `resolutionParticipants` is concealed. The System Trauma card is about the
   * concealed unit all the same, and must not reach the table.
   */
  test("fog gate: a System Trauma card from GM damage on a CONCEALED unit reaches only its controller + GM", async () => {
    // Everest with one Main mount, spawned through the real adapter: a System Trauma row needs a
    // valid pick or it escalates past the prompt (see `gmDamage.integration.test.ts`'s PILOT).
    const pilot: PilotData = {
      id: "p1", callsign: "Anvil", name: "R. Kade", level: 2,
      mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
      skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
      mechs: [{
        id: "m1", name: "Bulwark", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }],
      }],
      owner: "bob",
    };
    const spawned = unwrap(spawnMech({ combatantId: "bmech", pilotData: pilot, mechIdx: 0, compendium: loadCoreCompendium() }));
    // d6=3 → System Trauma; d6=1 → the mount category.
    const { world, server, gameUrl } = await setup([3, 1, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const alice = await join(gameUrl, world, { slotId: "alice" });
    const bob = await join(gameUrl, world, { slotId: "bob" }); // owns the CONCEALED target — the decider
    const carol = await join(gameUrl, world, { slotId: "carol" });

    const room = world.resolveEncounter("enc-fog-gmd");
    const gmid = room.join(new SinkSocket(), "gm");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: { ...spawned, controllerSlotId: "bob", concealed: true } } });
    const full = room.state.combatants["bmech"]!.current.hp;
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "bmech", amount: full, damageType: "kinetic" } });

    await waitFor(() => gm.has("game_decision") && bob.has("game_decision"));
    await settle();
    expect(bob.last("game_decision")!.promptId).toContain("system_trauma");
    expect(room.state.combatants["bmech"]!.concealed).toBe(true);
    expect(alice.has("game_decision")).toBe(false);
    expect(carol.has("game_decision")).toBe(false);

    for (const c of [gm, alice, bob, carol]) c.close();
  });
});

/**
 * The Brace outcome line's head — `<unit> · <title>:` (`comms-attack-reaction-cards` settled item
 * 7). The prompt sentence is deliberately NOT repeated: it is the rules paragraph again.
 */
const BRACE_OUTCOME = "bmech · Brace:";

/** Every durable decision-outcome feed entry a client has received (`event: "decision"` system entries). */
function decisionEntries(c: GameClient): Array<{ text: string }> {
  return c.messages
    .filter((m): m is Extract<GameServerMessage, { type: "chat_appended" }> => m.type === "chat_appended")
    .map((m) => m.entry)
    .filter((e): e is Extract<typeof e, { kind: "system" }> => e.kind === "system")
    .filter((e) => e.event === "decision");
}

describe("durable decision-outcome feed entries (every decision leaves a persistent chat record)", () => {
  test("an answered Brace appends ONE durable `decision` feed entry, table-wide: `<unit> · Brace: <option label>`", async () => {
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const bob = await join(gameUrl, world, { slotId: "bob" });
    const carol = await join(gameUrl, world, { slotId: "carol" });

    const room = world.resolveEncounter("enc-outcome-brace");
    const gmid = room.join(new SinkSocket(), "gm");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
    await waitFor(() => gm.has("game_decision"));

    room.handle(gmid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "amech",
        target: { kind: "unit", id: "bmech" },
        accuracy: 0,
        recordedDice: [8, 4],
        choices: { "brace:bmech": "brace" },
      },
    });
    await waitFor(() => [gm, bob, carol].every((c) => decisionEntries(c).length > 0));
    for (const c of [gm, bob, carol]) {
      const entries = decisionEntries(c);
      expect(entries.length).toBe(1);
      expect(entries[0]!.text).toBe(`${BRACE_OUTCOME} Brace`);
    }

    for (const c of [gm, bob, carol]) c.close();
  });

  test("a DECLINED Brace leaves the same durable record — the otherwise-invisible answer path (✕/Cancel rides this exact wire shape)", async () => {
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });

    const room = world.resolveEncounter("enc-outcome-decline");
    const gmid = room.join(new SinkSocket(), "gm");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
    await waitFor(() => gm.has("game_decision"));

    room.handle(gmid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "amech",
        target: { kind: "unit", id: "bmech" },
        accuracy: 0,
        recordedDice: [8, 4],
        choices: { "brace:bmech": "decline" },
      },
    });
    await waitFor(() => decisionEntries(gm).length > 0);
    expect(decisionEntries(gm)[0]!.text).toBe(`${BRACE_OUTCOME} Decline`);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(16); // full 4 landed — genuinely declined

    gm.close();
  });

  test("fog gate: a suppressed decision's outcome appends NO feed entry for anyone — the shared feed can't leak what the card didn't show", async () => {
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    const gm = await join(gameUrl, world, { hostKey: "gm" });
    const bob = await join(gameUrl, world, { slotId: "bob" });
    const carol = await join(gameUrl, world, { slotId: "carol" });

    const room = world.resolveEncounter("enc-outcome-fog");
    const gmid = room.join(new SinkSocket(), "gm");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob", { concealed: true })]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
    await waitFor(() => gm.has("game_decision") && bob.has("game_decision"));

    room.handle(gmid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "amech",
        target: { kind: "unit", id: "bmech" },
        accuracy: 0,
        recordedDice: [8, 4],
        choices: { "brace:bmech": "brace" },
      },
    });
    // Establish the window with the positive teardown signal, then assert the absence inside it
    // (the outcome append is fire-and-forget after the teardown broadcast, hence the settle).
    await waitFor(() => gm.has("game_decision_resolved") && bob.has("game_decision_resolved"));
    await settle();
    for (const c of [gm, bob, carol]) expect(decisionEntries(c).length).toBe(0);

    for (const c of [gm, bob, carol]) c.close();
  });
});

/** An in-process encounter socket that records every frame, so a rejoin's re-offer can be read. */
class RecordingSocket implements RoomSocket {
  readonly frames: { type: string; prompt?: { promptId: string } }[] = [];
  send(data: string): void {
    this.frames.push(decode(data));
  }
  prompts(): string[] {
    return this.frames.filter((f) => f.type === "encounter_prompt").map((f) => f.prompt!.promptId);
  }
}

describe("connection-grace 2.4 — an outstanding decision is re-offered on rejoin", () => {
  test("the decider's rejoined encounter socket gets the prompt, its rejoined game socket the card, and answering completes the attack; a non-recipient gets nothing", async () => {
    const { world, server, gameUrl } = await setup([8, 4, 99, 99]);
    cleanup = () => server.stop(true);

    await join(gameUrl, world, { hostKey: "gm" });
    await join(gameUrl, world, { slotId: "alice" });
    const bob = await join(gameUrl, world, { slotId: "bob" });

    const room = world.resolveEncounter("enc-rejoin");
    const gmid = room.join(new SinkSocket(), "gm");
    const bobEnc = new RecordingSocket();
    room.join(bobEnc, "bob");
    for (const c of [mech("amech", "alice"), mech("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
    await waitFor(() => bob.has("game_decision"));
    expect(bobEnc.prompts()).toEqual(["brace:bmech"]);

    // Bob's link blinks: both sockets go, with the Brace still open.
    room.leave("bob", bobEnc);
    bob.close();
    await settle();

    // ── Encounter rejoin: the prompt comes back right behind the welcome. ──
    const bobEnc2 = new RecordingSocket();
    room.join(bobEnc2, "bob");
    expect(bobEnc2.frames[0]!.type).toBe("encounter_welcome");
    expect(bobEnc2.prompts()).toEqual(["brace:bmech"]);

    // A spectator who was never a recipient gets no prompt on joining.
    const carolEnc = new RecordingSocket();
    room.join(carolEnc, "carol");
    expect(carolEnc.prompts()).toEqual([]);

    // ── Game rejoin: the card comes back right behind the welcome. ──
    const bob2 = await join(gameUrl, world, { slotId: "bob" });
    await waitFor(() => bob2.has("game_decision"));
    const welcomeAt = bob2.messages.findIndex((m) => m.type === "game_welcome");
    const cardAt = bob2.messages.findIndex((m) => m.type === "game_decision");
    expect(cardAt).toBeGreaterThan(welcomeAt);
    expect(bob2.last("game_decision")!.promptId).toBe("brace:bmech");

    // Answering the re-offered prompt completes the attack: the card tears down and Brace halved the hit.
    room.handle("bob", {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "amech",
        target: { kind: "unit", id: "bmech" },
        accuracy: 0,
        recordedDice: [8, 4],
        choices: { "brace:bmech": "brace" },
      },
    });
    await waitFor(() => bob2.has("game_decision_resolved"));
    expect(room.state.combatants.bmech!.current.hp).toBe(18);

    // Resolved: a later rejoin is offered nothing.
    const bobEnc3 = new RecordingSocket();
    room.join(bobEnc3, "bob");
    expect(bobEnc3.prompts()).toEqual([]);
  });
});
