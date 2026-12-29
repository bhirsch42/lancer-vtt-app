/**
 * **A granted player drives a hostile NPC's whole turn, in the NPC phase, over real websockets**
 * (`projects/unit-control-assignment.md` Phase G.2, `decisions/0179`).
 *
 * G-D8 is a CLAIM — *"activation needs no engine change; the fold, the gates,
 * `perUnitState`'s ready-in-the-NPC-phase, the prompt fan-out, entitlement and sender
 * attribution all read the co-list already."* This file is that claim's proof, and it is
 * deliberately the widest one: not "does the gate move" (`ownershipGate.integration.test.ts`
 * Phase G already pins that with a bare `set_hp`), but **does a whole RAW turn actually run**
 * — fold, move, attack, be attacked, react, end turn — through a slot that owns nothing.
 *
 * ## Why this tier
 *
 * Real `WorldRooms` over an `InMemoryWorldStore`, the same hello-gated ws handlers `index.ts`
 * serves, and four verified tokens (`ownershipGate.integration.test.ts`'s harness, copied). The
 * domain tier structurally cannot host this: a role does not exist below the room, and the
 * prompt fan-out is a room concern. The CLI tier proves the same turn from the other side
 * (`cli/proofs/granted-npc-turn.test.ts`) but cannot observe **who a prompt was delivered to** —
 * `lvtt` is one short-lived socket per invocation, so a fan-out negative ("Alice never got a
 * copy") is only assertable here.
 *
 * ## The cast, and why each one exists
 *
 * - **alice** — the grantee. Owns `amech` (a PC-side mech of her own, so `pcCountFor` has a real
 *   bucket to be unchanged *from*), and is granted CTRL+EYES on `hostile`, which she does not own
 *   and never will.
 * - **carol** — owns `cmech`, the PC mech the hostile attacks. She is the *routing* control: the
 *   Brace prompt for her own mech must reach her and NOT alice, and the mirror prompt for the
 *   hostile must reach alice and NOT her.
 * - **bob** — granted nothing, owns nothing. The *scoping* control. Without him, "alice can drive
 *   the hostile" is equally consistent with the unit having been unlocked to every player, which
 *   is a strictly worse bug than the one this file is aimed at.
 * - **gm** — issues the grant, and stands in for the adjudicating half of the table.
 *
 * ## Discipline
 *
 * Every assertion reads **authoritative server state** (`world.resolveEncounter(enc).state`, not
 * a client's projection) or a **real delivered wire message**, never a bare "no error came back".
 * Every denial is paired with the pre-state it left unchanged, and every "X did not receive it"
 * is paired with the "Y did receive it" that establishes the window.
 *
 * ## Two measured corrections to the plan, recorded rather than buried
 *
 * **1. Attribution.** The tracker's G.2.1 line expected *"attribution of both resolutions is
 * Alice."* Half of that was a real defect and half is wrong by design:
 *   - the **hostile's own attack**, answered by the defender's controller, attributed to the
 *     ANSWERER (carol) — `resolutionAttribution` fell back to `senderSlot` because the granted
 *     unit has no owner of record. That is the defect G.2.3 fixed: it now reads `controllersOf`,
 *     so a granted driver's resolution is attributed to the driver. Pinned below.
 *   - the **PC mech's attack on the hostile**, Braced by alice, attributes to **carol** and must:
 *     the rule is "attribute to the attacker/mover", and the attacker is carol's mech. A
 *     defender answering a Brace never takes credit for the attack it absorbed.
 *
 * **2. The defender-side prompt is raised in the PC phase, not the NPC one.** The plan put the
 * whole exchange inside the hostile's own turn, which the action-economy wall makes impossible:
 * firing carol's mech while the hostile holds the turn is rejected *"out of turn"* before any
 * reaction is gathered. It is also the wrong fiction — a hostile is shot at on the players' turn.
 * The fan-out under test does not depend on the phase, and the NPC-phase half is proven by the
 * other tests in this file.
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
  type EncounterIntent,
} from "@lancer-vtt/shared";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { EncounterCommand, EncounterState, Combatant } from "@lancer-vtt/domain";
import { squareCell, freshActivation, pcCountFor } from "@lancer-vtt/domain";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { EncounterRoom } from "./encounterRoom";

const TOKENS = { gm: "tok-gm", alice: "tok-alice", bob: "tok-bob", carol: "tok-carol" } as const;

const store = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Granted NPC Turn",
      passwordHash: null,
      tableScene: { kind: "narrative" },
      savedRulings: {},
      backdrop: null,
      slots: {
        gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } },
        alice: { id: "alice", name: "Alice", role: "player", viewState: { activeBanner: null } },
        bob: { id: "bob", name: "Bob", role: "player", viewState: { activeBanner: null } },
        carol: { id: "carol", name: "Carol", role: "player", viewState: { activeBanner: null } },
      },
    },
    tokens: { ...TOKENS },
  },
});

/**
 * Deterministic dice, minted FRESH PER ROOM (`diceFor` is called once per encounter), so each
 * test below gets its own unexhausted stream: d20 = 15 beats evasion 8 (and is under 20, so no
 * crit at attackBonus 0), then the weaponless fallback's 1d6 damage = 4. Over-scripted on
 * purpose — `scriptedDiceSource` THROWS on exhaustion, and a Brace round-trip's re-submit can
 * draw beyond the first pass.
 */
const diceFor = () => scriptedDiceSource([15, 4, 15, 4, 15, 4, 15, 4, 15, 4, 15, 4, 15, 4, 15, 4]);

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let encUrl: string;

beforeAll(async () => {
  world = await WorldRooms.boot(store, { diceFor });
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The hello-gated encounter handler, mirroring `index.ts` (and `ownershipGate`'s copy of it):
  // `encounter_join { token }` verifies via `world.game.slotForToken` and binds the socket to the
  // verified slot BEFORE the room resolves. A client cannot forge an identity on this wire.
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
              ws.send(encode({ type: "encounter_reject", reason: "bad_token" }));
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

// ── fixtures ──────────────────────────────────────────────────────────────────

/**
 * A mech-kind combatant. **`kind: "mech"` is load-bearing for the hostile too**: Brace is offered
 * to mech targets only (`REACTION_OFFERS`, "NPCs cannot Brace"), so an `npc`-kind hostile could
 * never receive the defender-side prompt whose fan-out this file exists to prove. A GM-owned mech
 * flipped to the hostile side is the same shape `cli/proofs/control-grant.test.ts` seeds, and it is
 * a real table shape — the enemy ace.
 */
function mechAt(args: { id: string; slot: string | null; side: "pc" | "npc"; x: number }): Combatant {
  return {
    id: args.id,
    kind: "mech",
    name: args.id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1,
      attackBonus: 0, saveTarget: 11, allegiance: args.side,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(args.x, 0),
    controllerSlotId: args.slot,
  };
}

/** A client identified by its verified token; records every decoded server message. */
class EncounterClient {
  readonly ws: WebSocket;
  readonly received: EncounterServerMessage[] = [];
  state: EncounterState | null = null;
  constructor(url: string, readonly token: string, readonly encounterId: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      this.received.push(msg);
      if (msg.type === "encounter_welcome" || msg.type === "encounter_change") this.state = msg.state as EncounterState;
    });
  }
  async open(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res());
      this.ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    this.ws.send(encode({ type: "encounter_join", encounterId: this.encounterId, token: this.token }));
    await waitFor(() => this.state !== null);
  }
  command(command: EncounterCommand): void {
    this.ws.send(encode({ type: "encounter_command", seq: 1, command }));
  }
  intent(intent: EncounterIntent): void {
    this.ws.send(encode({ type: "encounter_intent", intent }));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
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

/** Give the server a beat to (not) process something we expect to be a denied no-op. */
async function settle(ms = 80): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

// ── the shared fixture ────────────────────────────────────────────────────────

type Cast = {
  enc: string;
  gm: EncounterClient;
  alice: EncounterClient;
  bob: EncounterClient;
  carol: EncounterClient;
  /** The AUTHORITATIVE state — never a client projection. */
  state: () => EncounterState;
  closeAll: () => void;
};

/**
 * Seed one fight: a GM-owned hostile mech, carol's PC mech, and alice's own PC mech. Nothing is
 * granted yet — `grantBoth` below is the gesture under test, so it stays out of the fixture.
 */
async function seed(enc: string): Promise<Cast> {
  const gm = new EncounterClient(encUrl, TOKENS.gm, enc);
  const alice = new EncounterClient(encUrl, TOKENS.alice, enc);
  const bob = new EncounterClient(encUrl, TOKENS.bob, enc);
  const carol = new EncounterClient(encUrl, TOKENS.carol, enc);
  await Promise.all([gm.open(), alice.open(), bob.open(), carol.open()]);

  for (const c of [
    mechAt({ id: "hostile", slot: null, side: "npc", x: 0 }),
    mechAt({ id: "cmech", slot: "carol", side: "pc", x: 3 }),
    mechAt({ id: "amech", slot: "alice", side: "pc", x: 6 }),
  ]) {
    gm.command({ type: "add_combatant", actorId: "gm", combatant: c });
    await waitFor(() => alice.state!.combatants[c.id] !== undefined);
  }
  const room = world.resolveEncounter(enc);
  return {
    enc, gm, alice, bob, carol,
    state: () => room.state,
    closeAll: () => { gm.close(); alice.close(); bob.close(); carol.close(); },
  };
}

/** The GM's grant: CTRL + EYES to `slot` on `hostile`, owner and side passed through verbatim. */
function grantBoth(cast: Cast, slot: string): void {
  cast.gm.command({
    type: "set_controller",
    actorId: "gm",
    combatantId: "hostile",
    controllerSlotId: null,
    coControllerSlotIds: [slot],
    visibilityGrantSlotIds: [slot],
  });
}

/** Put the fight in the NPC phase the way the terraformer note prescribes — no `activating`. */
function openNpcPhase(cast: Cast): void {
  cast.gm.command({ type: "set_activation", actorId: "gm", activation: freshActivation("npc") });
}

/**
 * Answer a delivered prompt by re-submitting its own echoed intent with the choice recorded — the
 * exact round-trip a client performs. The intermediate `const` is not style: an inline spread of
 * the intent UNION plus a `choices` key trips TypeScript's excess-property check against the union
 * members that carry no `choices` (`EndAttack`), and `bun test` does not typecheck, so the file
 * runs green while `bun run typecheck` is red. `promptRoundtrip.integration.test.ts` takes the
 * same shape for the same reason.
 */
function answering(
  prompt: Extract<EncounterServerMessage, { type: "encounter_prompt" }>,
  choice: string,
): EncounterIntent {
  const echoed = { ...prompt.prompt.intent, choices: { [prompt.prompt.promptId]: choice } };
  return echoed;
}

const moveTo = (id: string, x: number): EncounterIntent =>
  ({ type: "request_move", combatantId: id, to: squareCell(x, 0) });
const attack = (attacker: string, target: string): EncounterIntent =>
  ({ type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0 });

// ── the proof ─────────────────────────────────────────────────────────────────

describe("unit-control-assignment G.2 — a granted slot drives a hostile NPC's whole turn (G-D8's proof)", () => {
  test("the grant moves no bucket: owner, side and pcCountFor are untouched, and the PC phase still refuses the hostile", async () => {
    const cast = await seed("granted-pc-phase");
    // The window this test's negatives live in: two distinct PC-side controller buckets.
    expect(pcCountFor(cast.state())).toBe(2);
    expect(cast.state().activation.activeSide).toBe("pc");

    grantBoth(cast, "alice");
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));

    // Nothing about the unit's PLACE in the fight moved — the whole ruling in four reads.
    const hostile = cast.state().combatants["hostile"]!;
    expect(hostile.controllerSlotId ?? null).toBeNull();
    expect(hostile.base.allegiance).toBe("npc");
    expect(hostile.visibilityGrantSlotIds).toEqual(["alice"]);
    expect(pcCountFor(cast.state())).toBe(2);

    // THE PC PHASE IS UNAFFECTED. Alice controls the hostile, but it sits in the NPC bucket, so
    // it is `on_deck` while the players hold the turn — the fold's reject arm, not its activate
    // arm. A grant that dragged the unit into the PC bucket would make this pass.
    cast.alice.intent(moveTo("hostile", 1));
    await waitFor(() => cast.alice.last("encounter_command_rejected") !== undefined);
    const rejected = cast.alice.last("encounter_command_rejected")!;
    expect(rejected.category).toBe("economy");
    expect(rejected.reason).toContain("hostile cannot act right now");
    expect(cast.state().activation.turn.phase).toBe("idle");
    expect(cast.state().activation.activated).toEqual([]);
    expect(cast.state().combatants["hostile"]!.pos).toEqual(squareCell(0, 0));

    // The POSITIVE control in the same phase and the same fixture: alice's OWN pc-side mech folds
    // and moves right now. Without it the refusal above is equally consistent with the grant
    // having done nothing at all.
    cast.alice.intent(moveTo("amech", 7));
    await waitFor(() => cast.state().activation.turn.phase === "acting");
    expect(cast.state().activation.turn).toMatchObject({ phase: "acting", actor: "amech" });
    expect(cast.state().combatants["amech"]!.pos).toEqual(squareCell(7, 0));

    cast.closeAll();
  });

  test("in the NPC phase alice folds the hostile's activation, moves it, and attacks carol's mech — and the Brace prompt goes to CAROL + GM, never to alice", async () => {
    const cast = await seed("granted-npc-attack");
    grantBoth(cast, "alice");
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));
    openNpcPhase(cast);
    await waitFor(() => cast.alice.state!.activation.activeSide === "npc");
    const ordinalBefore = cast.state().activation.turnOrdinal;

    // ── the FOLD. Alice's first intent on a `ready` unit she merely has a grant on mints a real
    // `activate_unit`; the activation is authoritative, not a client fiction.
    cast.alice.intent(moveTo("hostile", 1));
    await waitFor(() => cast.state().activation.turn.phase === "acting");
    expect(cast.state().activation.turn).toMatchObject({ phase: "acting", actor: "hostile" });
    expect(cast.state().activation.turnOrdinal).toBe(ordinalBefore + 1);
    expect(cast.state().combatants["hostile"]!.pos).toEqual(squareCell(1, 0));

    // ── the ATTACK. It halts on carol's Brace, so nothing has landed yet — that pre-state is
    // what makes the routing assertions below mean something.
    cast.alice.intent(attack("hostile", "cmech"));
    await waitFor(() => cast.carol.last("encounter_prompt") !== undefined);
    const cp = cast.carol.last("encounter_prompt")!;
    expect(cp.prompt.who).toBe("cmech");
    expect(cp.prompt.promptId).toBe("brace:cmech");
    expect(cp.prompt.whoSlotIds).toEqual(["carol"]);
    // The GM's backstop copy.
    expect(cast.gm.last("encounter_prompt")?.prompt.promptId).toBe("brace:cmech");
    // THE ROUTING NEGATIVE: the driver of the ATTACKER never sees the defender's decision. A
    // fan-out keyed on "everyone touching the resolution" would hand alice the choice of whether
    // carol's mech braces.
    await settle();
    expect(cast.alice.last("encounter_prompt")).toBeUndefined();
    expect(cast.bob.last("encounter_prompt")).toBeUndefined();
    expect(cast.state().combatants["cmech"]!.current.hp).toBe(20);

    // Carol answers her own prompt. The resolution completes: Brace halves the 4 → 2.
    cast.carol.intent(answering(cp, "brace"));
    await waitFor(() => cast.state().combatants["cmech"]!.current.hp < 20);
    expect(cast.state().combatants["cmech"]!.current.hp).toBe(18);
    expect(cast.state().combatants["cmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);

    // ATTRIBUTION (G.2.3). The granted DRIVER owns this resolution, not the defender who
    // happened to answer the prompt. Before G.2.3 this read `carol`: the source has no owner of
    // record, so `resolutionAttribution` fell through to `?? senderSlot`. It reads `controllersOf`
    // now, so a GM-owned unit with a live control grant attributes to its driver.
    // The server state lands before the GM's socket has read the broadcast; wait for the frame.
    await waitFor(() => cast.gm.last("encounter_change")?.resolution !== undefined);
    const change = cast.gm.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual(["brace:cmech"]);
    expect(change.resolution!.actorId).toBe("alice");

    // Party size never moved, through the whole exchange.
    expect(pcCountFor(cast.state())).toBe(2);
    cast.closeAll();
  });

  test("the hostile as a DEFENDER: its Brace prompt fans out to alice + GM (never carol), alice answers it, and the attack attributes to the ATTACKER's owner", async () => {
    const cast = await seed("granted-npc-defend");
    grantBoth(cast, "alice");
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));

    // **Deliberately the PC phase, not the NPC one.** A hostile is attacked on the players' turn,
    // which is when its Brace is actually asked for; and the budget wall makes the alternative
    // impossible anyway — firing carol's mech while the hostile holds the turn is rejected "out of
    // turn" before any reaction is gathered. Carol's own attack folds her activation, which is what
    // puts `turn.phase` in `acting` and makes `gatherReaction` live.
    expect(cast.state().activation.activeSide).toBe("pc");
    // (The fold's activation is only PREVIEWED at prompt time — `resolutionState` builds the
    // preview the reaction gather runs against, and the real `activate_unit` lands with the
    // committed plan, so `turn.phase` is still `idle` on this line and `acting` once the answer
    // resolves below. That split is D3: a halted or rejected action must not burn a turn.)
    cast.carol.intent(attack("cmech", "hostile"));
    await waitFor(() => cast.alice.last("encounter_prompt") !== undefined);

    // THE FAN-OUT. The decider is the hostile, whose only controlling slot is a GRANT — so the
    // prompt has to reach a slot that is nowhere in `controllerSlotId`. `controllersOf` is what
    // finds it; an owner-of-record fan-out would deliver this to nobody but the GM.
    const ap = cast.alice.last("encounter_prompt")!;
    expect(ap.prompt.who).toBe("hostile");
    expect(ap.prompt.promptId).toBe("brace:hostile");
    expect(ap.prompt.whoSlotIds).toEqual(["alice"]);
    expect(cast.gm.last("encounter_prompt")?.prompt.promptId).toBe("brace:hostile");
    // The negatives: carol drives the ATTACKER (and SENT the intent) and bob drives nothing —
    // neither decides for the hostile.
    await settle();
    expect(cast.carol.last("encounter_prompt")).toBeUndefined();
    expect(cast.bob.last("encounter_prompt")).toBeUndefined();
    expect(cast.state().combatants["hostile"]!.current.hp).toBe(20);

    // Alice answers the prompt for a unit she does not own. Entitlement is `controlsCombatant`
    // against the decider, which the co-list satisfies.
    cast.alice.intent(answering(ap, "brace"));
    await waitFor(() => cast.state().combatants["hostile"]!.current.hp < 20);
    expect(cast.state().combatants["hostile"]!.current.hp).toBe(18);
    expect(cast.state().combatants["hostile"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(cast.state().activation.reactionSlot["hostile"]).toBe(0);
    // The attacker's folded activation committed with the resolution it was previewed for.
    expect(cast.state().activation.turn).toMatchObject({ phase: "acting", actor: "cmech" });

    // FIRST ANSWER WINS. The GM still holds its own live copy of the same prompt; re-submitting it
    // resolves nothing — the authoritative HP stays at 18, where a second Brace pass would drive
    // it to 16, and the reaction is not double-spent.
    //
    // **Measured honestly: the wall that fires here is the once-per-turn SKIRMISH cap**, not the
    // decision ledger — the re-submit is a whole fresh attack intent, and `cmech` has already
    // spent its action this turn. The ledger teardown that makes a stale answer inert on its own
    // is pinned where it can be isolated (`promptRoundtrip.integration.test.ts`'s 2.1/D3 block).
    // What this assertion is worth is the end-to-end one: a second answer to an already-answered
    // granted-unit prompt does not double-apply.
    const gp = cast.gm.last("encounter_prompt")!;
    cast.gm.intent(answering(gp, "brace"));
    await settle();
    expect(cast.state().combatants["hostile"]!.current.hp).toBe(18);
    expect(cast.state().activation.reactionSlot["hostile"]).toBe(0);
    expect(cast.gm.last("encounter_command_rejected")!.reason).toContain("once per turn");

    // ATTRIBUTION, the other way round: a defender answering a Brace never takes credit for the
    // attack it absorbed. The attacker is carol's mech, so the resolution is carol's — alice
    // answering it changes nothing about that.
    expect(cast.gm.last("encounter_change")!.resolution!.actorId).toBe("carol");
    cast.closeAll();
  });

  test("alice ends the granted unit's turn through `request_end_turn`, and the turn is spent for real", async () => {
    const cast = await seed("granted-npc-endturn");
    grantBoth(cast, "alice");
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));
    openNpcPhase(cast);
    await waitFor(() => cast.alice.state!.activation.activeSide === "npc");
    cast.alice.intent(moveTo("hostile", 1));
    await waitFor(() => cast.state().activation.turn.phase === "acting");

    cast.alice.intent({ type: "request_end_turn", combatantId: "hostile" });
    await waitFor(() => cast.state().activation.turn.phase === "idle");
    expect(cast.state().activation.activated).toEqual(["hostile"]);
    // Spent means spent: the fold cannot re-open a turn it already burned.
    cast.alice.intent(moveTo("hostile", 2));
    await settle();
    expect(cast.state().activation.turn.phase).toBe("idle");
    expect(cast.state().combatants["hostile"]!.pos).toEqual(squareCell(1, 0));
    expect(pcCountFor(cast.state())).toBe(2);
    cast.closeAll();
  });

  test("THE SCOPING CONTROL — bob, granted nothing, is denied at every step of the same turn", async () => {
    const cast = await seed("granted-npc-bob");
    grantBoth(cast, "alice");
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));
    openNpcPhase(cast);
    await waitFor(() => cast.alice.state!.activation.activeSide === "npc");

    // (a) the fold/move, with nobody mid-turn.
    cast.bob.intent(moveTo("hostile", 1));
    await settle();
    expect(cast.state().activation.turn.phase).toBe("idle");
    expect(cast.state().combatants["hostile"]!.pos).toEqual(squareCell(0, 0));

    // (b) a raw command on the same unit.
    cast.bob.command({ type: "set_hp", actorId: "bob", combatantId: "hostile", hp: 3 });
    await settle();
    expect(cast.state().combatants["hostile"]!.current.hp).toBe(20);

    // (c) an attack through it.
    cast.bob.intent(attack("hostile", "cmech"));
    await settle();
    expect(cast.state().combatants["cmech"]!.current.hp).toBe(20);
    expect(cast.bob.count("encounter_prompt")).toBe(0);

    // Now alice opens the turn for real, and bob is still outside the wall mid-turn — the grant
    // is per-slot, not a property of the unit.
    cast.alice.intent(moveTo("hostile", 1));
    await waitFor(() => cast.state().activation.turn.phase === "acting");

    // (d) ending someone else's granted turn.
    cast.bob.intent({ type: "request_end_turn", combatantId: "hostile" });
    await settle();
    expect(cast.state().activation.turn).toMatchObject({ phase: "acting", actor: "hostile" });
    expect(cast.state().activation.activated).toEqual([]);
    cast.closeAll();
  });

  test("the GM revokes CTRL mid-turn: alice's very next command is denied, and revoking CTRL alone leaves EYES standing", async () => {
    const cast = await seed("granted-npc-revoke");
    grantBoth(cast, "alice");
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).includes("alice"));
    openNpcPhase(cast);
    await waitFor(() => cast.alice.state!.activation.activeSide === "npc");

    // Establish the window: alice is genuinely driving it right now.
    cast.alice.intent(moveTo("hostile", 1));
    await waitFor(() => cast.state().activation.turn.phase === "acting");
    expect(cast.state().combatants["hostile"]!.pos).toEqual(squareCell(1, 0));

    // The revoke: CTRL only. EYES is a separate grant and must survive it (`decisions/0179`).
    cast.gm.command({
      type: "set_controller",
      actorId: "gm",
      combatantId: "hostile",
      controllerSlotId: null,
      coControllerSlotIds: [],
      visibilityGrantSlotIds: ["alice"],
    });
    await waitFor(() => (cast.alice.state!.combatants["hostile"]!.coControllerSlotIds ?? []).length === 0);
    expect(cast.state().combatants["hostile"]!.visibilityGrantSlotIds).toEqual(["alice"]);

    // Mid-turn, with the unit still `acting` and still HERS a moment ago: denied.
    cast.alice.intent(moveTo("hostile", 2));
    await settle();
    expect(cast.state().combatants["hostile"]!.pos).toEqual(squareCell(1, 0));
    cast.alice.intent({ type: "request_end_turn", combatantId: "hostile" });
    await settle();
    expect(cast.state().activation.turn).toMatchObject({ phase: "acting", actor: "hostile" });

    // …and the GM, who owns it of record, can still finish the turn it opened.
    cast.gm.intent({ type: "request_end_turn", combatantId: "hostile" });
    await waitFor(() => cast.state().activation.turn.phase === "idle");
    expect(cast.state().activation.activated).toEqual(["hostile"]);
    cast.closeAll();
  });
});
