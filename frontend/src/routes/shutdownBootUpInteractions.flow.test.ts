/**
 * Shut Down / Boot Up **interaction** flow tests — the sequences a real table hits mid-fight
 * rather than the happy path. Sibling to `shutdownBootUp.flow.test.ts`, which owns the
 * route-wiring proof (the status lands, heat/Exposed clear, the tech-caused/structure-caused
 * split, Boot Up clears it, the `checkBootUpLegality` wall).
 *
 * **Why a sibling file rather than more tests in that one:** each test opens real websockets
 * against one shared in-process backend, and the flows here need extra clients (a raw wire socket,
 * an attacker/defender pair). The split was made under a "past ~10 live sockets the server starts
 * dropping originating-socket-only replies" theory — **that count ceiling does not exist** and was
 * disproven live (`projects/backend-socket-reply-ceiling.md`; the real defect was Bun's silent
 * drop past its ~16MiB per-socket backpressure limit, now loud, and
 * `backend/src/replyDeliveryAtScale.integration.test.ts` pins delivery at 35 sockets). The split
 * stays anyway on its own merits — smaller files, smaller socket populations, and every test here
 * closes its clients rather than leaking them for the file's lifetime.
 *
 * **These tests assert ENGINE behavior as seen THROUGH the browser's own seams** — the real
 * intent builders, the real `RemoteEncounterController` dispatch/reconcile, the real rejection
 * surface `RejectionToast` renders. Nothing here is a new rule; a failure means the client, not
 * the rules.
 *
 * What each one pins:
 *   1. **Danger Zone evaporates** with the heat that derived it — a *derived predicate*
 *      (`heat >= maxHeat/2`), never an attached status, so this is really "nothing caches a stale
 *      derivation." Evaluated with the ENGINE's own `danger_zone` predicate over each client's
 *      reconciled snapshot, never a re-implemented threshold.
 *   2. **Movement is refused** — the same `isStunned()` composite that walls actions gates
 *      `voluntaryMoveBar`. Proven at BOTH walls: the browser refuses the drag (a local reducer
 *      rejection that is never sent), and the authority refuses the byte-identical command sent
 *      down a raw socket that bypasses that mirror. Each half carries its own positive control.
 *   3. **Tech immunity reaches an ALLY's beneficial Bolster** (RAW p.72 "including any from allied
 *      characters") — and the rejection carries a reason a GM can read.
 *   4. **GM undo round-trips** a Shut Down: heat returns and the ended tech-caused statuses return
 *      with their ORIGINAL expiry/source/cause facets, not re-added at the default.
 *   5. **Mid-turn budget math** — Boost (Quick) then Shut Down (Quick) spends 2 → 1 → 0 and the
 *      turn stays coherent; the next action is refused on economy.
 *   6. **Reactions** — no Brace offer reaches a Shut Down mech when it is hit, against a control
 *      where the identical attack on a powered defender does raise the prompt.
 *
 * Both reactor actions are **deterministic** (no dice); the reaction probe's attack is made
 * deterministic the same way `combatTargeting.flow.test.ts` does it (`evasion: 0`). Every
 * synchronous state read is gated on that client's OWN authoritative snapshot (`waitFor`), never a
 * bare read after firing. Each test uses a distinct `encounterId` (the registry is a
 * module-level singleton).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import {
  WS_ENCOUNTER_PATH,
  WS_GAME_PATH,
  encode,
  decode,
  type GameServerMessage,
  type EncounterServerMessage,
  type EncounterCommandRejectedMessage,
} from "@lancer-vtt/shared";
import type { Combatant, EncounterCommand, StatusInstance, Turn } from "@lancer-vtt/domain";
import { SHUT_DOWN_STATUS, squareCell } from "@lancer-vtt/domain";
import { evaluatePredicate } from "@lancer-vtt/rules";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { buildActivateIntent, buildAttackIntent, buildBootUpIntent, buildShutDownIntent } from "../lib/encounter/attackIntent";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

/**
 * A mech seeded HOT and Exposed, carrying two statuses that Shut Down must treat DIFFERENTLY: a
 * tech-caused one (`cause: "tech"` — ends on shutdown) and an identically-shaped one with no cause
 * stamp (survives). `statuses` is overridable so a test can seed a mech that is already Shut Down.
 */
function mech({ id, name, statuses }: { id: string; name: string; statuses?: StatusInstance[] }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 6,
      saveTarget: 13,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp: 20, heat: 5 },
    statuses: statuses ?? [
      { name: "Exposed", expiry: { kind: "until_removed" } },
      // Tech-caused (a Lock On landed by an Invade) — Shut Down ends this one.
      { name: "Lock On", expiry: { kind: "until_removed" }, cause: "tech" },
      // Structure-caused (a Glancing Blow's Impaired) — Shut Down leaves this one alone.
      { name: "Impaired", expiry: { kind: "until_removed" } },
    ],
  };
}

/**
 * A plain, statusless mech carrying a Rifle — the pair used by the reaction-window probe (a real
 * incoming attack needs a real weapon on the shooter and a guaranteed hit on the defender, since
 * "no reaction window fires on a miss", `resolve/damageApply.ts`). `evasion: 0` against `attackBonus: 6` makes
 * the to-hit deterministic exactly the way `combatTargeting.flow.test.ts` does it.
 */
function duelist({ id, name, evasion = 8 }: { id: string; name: string; evasion?: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 6,
      saveTarget: 13,
      allegiance: "pc",
      weapons: [
        { id: "mw_rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 },
      ],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

async function connectClient(encounterId: string, token: string = gmToken): Promise<RemoteEncounterController> {
  const statuses: EncounterConnStatus[] = [];
  const { controller } = openEncounterConnection(encounterId, { url, token }, (s) => statuses.push(s));
  await waitFor(() => controller.connected);
  return controller;
}

async function gameLogin(gameUrl: string, hello: { hostKey?: string; slotId?: string }): Promise<string> {
  return loginForToken(hello, gameUrl);
}

async function defineSlot(gameUrl: string, slotId: string): Promise<void> {
  const token = await loginForToken({ hostKey: "gm" }, gameUrl);
  const ws = new WebSocket(gameUrl);
  let defined = false;
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => ws.send(encode({ type: "game_hello", token })));
    ws.addEventListener("message", (ev) => {
      const msg = decode<GameServerMessage>(String(ev.data));
      if (msg.type === "game_welcome") {
        ws.send(encode({ type: "game_command", actorId: msg.slotId, command: { type: "define_slot", actorId: msg.slotId, slotId, name: slotId, role: "player" } }));
      } else if (msg.type === "game_change") {
        const slots = (msg.state as { slots?: Record<string, unknown> }).slots ?? {};
        if (slots[slotId] !== undefined) { defined = true; resolve(); }
      } else if (msg.type === "game_reject") {
        reject(new Error(`game_reject: ${msg.reason}`));
      }
    });
    ws.addEventListener("error", () => reject(new Error("game ws error")));
  });
  ws.close();
  if (!defined) throw new Error(`slot ${slotId} not defined`);
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Every combatant in `ids` is **placed** in `ctrl`'s OWN authoritative snapshot (gate reads on this, not a sibling). */
function placed(ctrl: RemoteEncounterController, ids: string[]): boolean {
  const s = ctrl.getSnapshot().state;
  return ids.every((id) => !!s.combatants[id]?.pos);
}

/** Read `ctrl`'s own reconciled view of a combatant. */
function unit(ctrl: RemoteEncounterController, id: string): Combatant {
  return ctrl.getSnapshot().state.combatants[id]!;
}

/** Does `ctrl`'s own view of `id` carry `status`? */
function has(ctrl: RemoteEncounterController, id: string, status: string): boolean {
  return unit(ctrl, id).statuses.some((s) => s.name === status);
}

/** `ctrl`'s own view of ONE status instance (all its facets), or `undefined` — order-insensitive. */
function statusOf(ctrl: RemoteEncounterController, id: string, status: string): StatusInstance | undefined {
  return unit(ctrl, id).statuses.find((s) => s.name === status);
}

/** `ctrl`'s own view of the turn (phase + budget). */
function turnOf(ctrl: RemoteEncounterController): Turn {
  return ctrl.getSnapshot().state.activation.turn;
}

/** A stable key for `id`'s position in `ctrl`'s own view (`null` when unplaced). */
function posKey(ctrl: RemoteEncounterController, id: string): string | null {
  const pos = unit(ctrl, id).pos;
  return pos ? JSON.stringify(pos) : null;
}

/**
 * **Danger Zone, evaluated by the ENGINE's own predicate over a client's reconciled snapshot** —
 * never a re-implementation of the threshold here. Danger Zone is a *derived* fact (`heat >=
 * maxHeat / 2`, `packages/rules/src/encounter/effects/predicate.ts`'s `danger_zone` arm), NOT an
 * attached status: nothing ever `add_status`es a `"Danger Zone"` instance, so the only way it can
 * survive a heat clear is a client caching a stale derivation. Re-deriving the `/2` here would make
 * the assertion tautological against itself rather than against the rule — so this calls
 * `evaluatePredicate` and lets the engine answer.
 */
function inDangerZone(ctrl: RemoteEncounterController, id: string): boolean {
  const state = ctrl.getSnapshot().state;
  return evaluatePredicate({ op: "danger_zone", who: "self" }, { state, actors: { self: id, target: id, attacker: id } });
}

/**
 * A **raw** encounter socket — a hand-driven ws client that speaks the wire directly, deliberately
 * BYPASSING {@link RemoteEncounterController}'s optimistic local reducer. This exists for exactly
 * one reason: `RemoteController.dispatch` applies a command to the local history FIRST and, on a
 * local reducer rejection, surfaces the error and **never sends it** — so a browser-side refusal
 * proves the client mirrors the rule but proves nothing about the *server's* wall. Sending the
 * byte-identical `encounter_command` down this socket makes the authority answer for itself.
 */
type RawSocket = {
  /** Send one raw `encounter_command`, auto-stamping the per-connection monotonic `seq`. */
  command(cmd: EncounterCommand): void;
  /** Every `encounter_command_rejected` this socket has been relayed, oldest first. */
  rejections: EncounterCommandRejectedMessage[];
  close(): void;
};

async function rawSocket(encounterId: string, token: string = gmToken): Promise<RawSocket> {
  const ws = new WebSocket(url);
  const rejections: EncounterCommandRejectedMessage[] = [];
  let seq = 0;
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => ws.send(encode({ type: "encounter_join", encounterId, token })));
    ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      if (msg.type === "encounter_welcome") resolve();
      else if (msg.type === "encounter_command_rejected") rejections.push(msg);
      else if (msg.type === "encounter_reject") reject(new Error(`encounter_reject: ${msg.reason}`));
    });
    ws.addEventListener("error", () => reject(new Error("raw encounter ws error")));
  });
  return {
    command: (cmd) => ws.send(encode({ type: "encounter_command", command: cmd, seq: ++seq })),
    rejections,
    close: () => ws.close(),
  };
}

let server: ReturnType<typeof Bun.serve>;
let url: string;
let gmToken: string;
let playerToken: string;

beforeAll(async () => {
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
  const gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
  gmToken = await gameLogin(gameUrl, { hostKey: "gm" });
  await defineSlot(gameUrl, "p1");
  playerToken = await gameLogin(gameUrl, { slotId: "p1" });
});

afterAll(() => {
  server.stop(true);
});

describe("COMBAT.app Shut Down / Boot Up — the mid-fight interaction checks (real ws)", () => {
  test("DANGER ZONE evaporates with the heat that derived it — a derived predicate, not a status that could linger", async () => {
    const A = await connectClient("shutdown-flow-danger");
    const B = await connectClient("shutdown-flow-danger", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    // POSITIVE CONTROL, same mechanism: the fixture is seeded heat 5 of a 6 HEAT CAP, so the
    // ENGINE's own `danger_zone` predicate reads TRUE first — without this the post-shutdown
    // `false` would be indistinguishable from a predicate that never fires at all.
    expect(unit(A, "M").current.heat).toBe(5);
    expect(inDangerZone(A, "M")).toBe(true);
    expect(inDangerZone(B, "M")).toBe(true);

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS) && has(B, "M", SHUT_DOWN_STATUS));

    // Heat clears (the Cool primitive) and the derivation follows it down on BOTH clients — B's
    // view is purely server-driven, so this is the reconciled snapshot, not A's optimistic one.
    expect(unit(A, "M").current.heat).toBe(0);
    expect(unit(B, "M").current.heat).toBe(0);
    expect(inDangerZone(A, "M")).toBe(false);
    expect(inDangerZone(B, "M")).toBe(false);
    // And it was never an attached status to begin with — the reason a stale cache is the ONLY
    // way it could survive (the seed `"Danger Zone"` overlay entry is advisory, never added).
    expect(has(A, "M", "Danger Zone")).toBe(false);
    A.close();
    B.close();
  });

  test("MOVEMENT is refused once Shut Down — the browser wall AND the SERVER wall, each against its own positive control", async () => {
    const A = await connectClient("shutdown-flow-move");
    const B = await connectClient("shutdown-flow-move", playerToken);
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]) && placed(B, ["M"]));

    // A PLAY move is legal only for the unit currently mid-turn, so M must be ACTING for the
    // status bar (not the "not your turn" arm) to be what refuses the second move. A Shut Down
    // mech can still be ACTIVATED — `activate_unit` gates on `isAble`, never on Stunned.
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "M" });
    await waitFor(() => turnOf(A).phase === "acting" && turnOf(B).phase === "acting" && A.watermark >= A.lastSeq);

    // POSITIVE CONTROL #1 (the browser seam) — the identical `move_token`, same actor, same turn,
    // BEFORE the status: accepted locally and reflected on the server-driven client B.
    const walked = A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(1, 0) });
    expect(walked.ok).toBe(true);
    await waitFor(() => posKey(B, "M") === JSON.stringify(squareCell(1, 0)));

    // POSITIVE CONTROL #2 (the SERVER seam) — the byte-identical command down a raw socket that
    // never consults the client reducer, so the authority itself is on record accepting it.
    const raw = await rawSocket("shutdown-flow-move");
    raw.command({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(2, 0) });
    await waitFor(() => posKey(B, "M") === JSON.stringify(squareCell(2, 0)));
    expect(raw.rejections).toHaveLength(0);

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS) && has(B, "M", SHUT_DOWN_STATUS));

    // The browser refuses the drag rather than sending a move the server would bounce — a REAL
    // rejection with the bar's own reason, not a silent no-op (`dispatch` surfaces the local
    // reducer's error and never sends it).
    const barred = A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(3, 0) });
    expect(barred.ok).toBe(false);
    expect(barred.ok ? "" : barred.error).toContain("cannot voluntarily move");
    expect(barred.ok ? "" : barred.error).toContain("Shut Down");

    // …and the AUTHORITY refuses it too, for the same reason, when the client wall is bypassed.
    raw.command({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(3, 0) });
    await waitFor(() => raw.rejections.length === 1);
    expect(raw.rejections[0]!.category).toBe("illegal");
    expect(raw.rejections[0]!.reason).toContain("cannot voluntarily move");

    // Authoritative state: the mech never left the cell the last legal move put it in.
    expect(posKey(A, "M")).toBe(JSON.stringify(squareCell(2, 0)));
    expect(posKey(B, "M")).toBe(JSON.stringify(squareCell(2, 0)));
    raw.close();
    A.close();
    B.close();
  });

  test("TECH IMMUNITY reaches even an ALLY's BENEFICIAL Bolster — rejected, and the reason says why (RAW p.72, decisions/0060)", async () => {
    const A = await connectClient("shutdown-flow-techimmune");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "ALLY", name: "Ally", statuses: [] }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "ALLY", to: squareCell(0, 0) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(1, 0) });
    await waitFor(() => placed(A, ["ALLY", "M"]));

    // POSITIVE CONTROL, same builder + same target: while M is POWERED, its own teammate's
    // Bolster lands. Both are `allegiance: "pc"` — RAW puts no side restriction on tech, so this
    // is genuinely the allied case, and Shut Down is the only thing that changes between the two
    // halves of this test.
    A.sendIntent(buildActivateIntent("ALLY", "act_bolster", { target: "M" }));
    await waitFor(() => has(A, "M", "Bolster"));
    expect(A.rejection).toBeNull();

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS));
    // Bolster arrived through the tech spine (`cause: "tech"`), so Shut Down ends it in the same
    // resolution — the survivor/casualty split this file's second test pins by provenance.
    expect(has(A, "M", "Bolster")).toBe(false);

    const rejected = latchRejection(A);
    A.sendIntent(buildActivateIntent("ALLY", "act_bolster", { target: "M" }));
    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    // Legible to a GM reading `RejectionToast`: it names the mech and says immune, rather than
    // the app appearing to ignore the click.
    expect(rejected()!.reason).toContain("Everest");
    expect(rejected()!.reason).toContain("immune");
    expect(has(A, "M", "Bolster")).toBe(false);
    A.close();
  });

  test("GM UNDO round-trips a Shut Down — heat comes back AND the ended tech-caused statuses return with their ORIGINAL facets", async () => {
    const A = await connectClient("shutdown-flow-undo");
    const actor = A.actorId!;

    // The tech-caused pair is deliberately NOT facet-identical: one is the plain `until_removed`
    // default, the other carries a DISTINCT expiry plus a `source` stamp. A lossy round-trip that
    // re-added everything at the default would still satisfy the first and fail the second.
    const seeded: StatusInstance[] = [
      { name: "Exposed", expiry: { kind: "until_removed" } },
      { name: "Lock On", expiry: { kind: "until_removed" }, cause: "tech" },
      { name: "Jammed", expiry: { kind: "turn", edge: "end", who: "source" }, source: "SRC", cause: "tech" },
      { name: "Impaired", expiry: { kind: "until_removed" } },
    ];
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "SRC", name: "Hacker", statuses: [] }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest", statuses: seeded }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    // `placed()` reads the OPTIMISTIC view, which is true the instant `dispatch` returns — that is
    // not enough here. This test undoes off the server's per-actor stack, so the setup commands
    // must be **acked** (their undo entries pushed) before the resolution goes out, or the
    // resolution's own entry can land under theirs and `undo()` reverts the wrong command.
    // `watermark` reaching `lastSeq` is the documented server-processed signal.
    await waitFor(() => placed(A, ["M"]) && A.watermark >= A.lastSeq && A.undoState().canUndo);

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => has(A, "M", SHUT_DOWN_STATUS));
    // The forward half — the window the undo has to reverse (without this the post-undo state
    // would be indistinguishable from an undo that did nothing at all).
    expect(unit(A, "M").current.heat).toBe(0);
    expect(has(A, "M", "Exposed")).toBe(false);
    expect(has(A, "M", "Lock On")).toBe(false);
    expect(has(A, "M", "Jammed")).toBe(false);

    await waitFor(() => A.undoState().canUndo === true);
    A.undo();
    await waitFor(() => !has(A, "M", SHUT_DOWN_STATUS));

    // Heat back, Exposed back — the Cool primitive's `heat_delta`/`status_remove` inverses. (The
    // Cool branch emits a BARE `status_remove "Exposed"`, so its inverse restores the
    // `until_removed` default; the seed matches, which is why Exposed is seeded plain here and
    // the facet-fidelity claim below is made against the tech-caused removals, which carry their
    // instance's expiry/source/cause onto the step explicitly.)
    expect(unit(A, "M").current.heat).toBe(5);
    expect(has(A, "M", "Exposed")).toBe(true);

    // Byte-exact facets, compared per-instance so a reordered status list can't mask a drop.
    expect(statusOf(A, "M", "Lock On")).toEqual({ name: "Lock On", expiry: { kind: "until_removed" }, cause: "tech" });
    expect(statusOf(A, "M", "Jammed")).toEqual({ name: "Jammed", expiry: { kind: "turn", edge: "end", who: "source" }, source: "SRC", cause: "tech" });
    // The non-tech survivor was never removed, so it is untouched either way.
    expect(statusOf(A, "M", "Impaired")).toEqual({ name: "Impaired", expiry: { kind: "until_removed" } });
    A.close();
  });

  test("MID-TURN budget: a DIFFERENT Quick action first, then Shut Down — 2 → 1 → 0, and the turn stays coherent", async () => {
    const A = await connectClient("shutdown-flow-budget");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", name: "Everest" }) });
    A.dispatch({ type: "move_token", actorId: actor, combatantId: "M", to: squareCell(0, 0) });
    await waitFor(() => placed(A, ["M"]));

    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "M" });
    // Gate on the server ACK (`watermark` reaching `lastSeq`), not just the optimistic view — the
    // budget arithmetic below is only meaningful against authoritative state, and the intents that
    // follow must be attributed after these commands, never interleaved with them.
    await waitFor(() => turnOf(A).phase === "acting" && A.watermark >= A.lastSeq);
    const opened = turnOf(A);
    expect(opened.phase === "acting" && opened.budget.actions).toBe(2);
    const move0 = opened.phase === "acting" ? opened.budget.move : -1;

    // Boost — a DIFFERENT Quick action. It has to be different: each action id is capped at one
    // use per turn, so "a Quick, then Shut Down" can't be two Shut Downs. Boost is also the one action that self-enforces inside the pure
    // reducer, so it is a plain command rather than an intent.
    const boosted = A.dispatch({ type: "boost", actorId: actor, combatantId: "M" });
    expect(boosted.ok).toBe(true);
    await waitFor(() => A.watermark >= A.lastSeq);
    const afterBoost = turnOf(A);
    expect(afterBoost.phase === "acting" && afterBoost.budget.actions).toBe(1);
    expect(afterBoost.phase === "acting" && afterBoost.budget.move).toBe(move0 + 4); // +Speed

    A.sendIntent(buildShutDownIntent("M"));
    await waitFor(() => {
      const t = turnOf(A);
      return has(A, "M", SHUT_DOWN_STATUS) && t.phase === "acting" && t.budget.actions === 0;
    });
    const spent = turnOf(A);
    // The turn continues sanely — still M's, still `acting`, just out of action points. (Shut Down
    // is Quick: 1 point, so 2 − 1 − 1 = 0. Boot Up is Full, 2 points — nothing else fits now.)
    expect(spent.phase).toBe("acting");
    expect(spent.phase === "acting" && spent.actor).toBe("M");
    expect(spent.phase === "acting" && spent.budget.actions).toBe(0);

    // The arithmetic is a real wall, not bookkeeping: the next action is refused ON BUDGET.
    // (Boot Up rather than a second Shut Down so this can only be the economy answering — Boot
    // Up is the one action `STUNNED_ACTION_EXCEPTIONS` still permits a shut-down mech.)
    const rejected = latchRejection(A);
    A.sendIntent(buildBootUpIntent("M"));
    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("economy");
    expect(rejected()!.reason).toContain("0 action point(s) left");
    expect(has(A, "M", SHUT_DOWN_STATUS)).toBe(true); // nothing slipped through
    A.close();
  });

  test("REACTIONS: no Brace offer reaches a Shut Down mech when it is HIT — the same attack DOES offer it while powered", async () => {
    /**
     * One probe, run twice against identical fixtures with ONE difference: whether the defender
     * shut down first. Separate encounters because each leaves a unit mid-turn (`activate_unit`
     * rejects while another unit is acting) and because the reaction ledger is per-encounter.
     * The reaction window only opens during sequenced combat (`gatherReaction` returns the inert
     * outcome while `turn.phase !== "acting"`), so the shooter must be activated — while the
     * defender's Shut Down is sent while the encounter is still IDLE, where `checkBudget` is
     * inert, keeping this the REAL browser builder path rather than a GM status stamp.
     */
    async function probe(encounterId: string, shutDownFirst: boolean): Promise<RemoteEncounterController> {
      const A = await connectClient(encounterId);
      const actor = A.actorId!;
      A.dispatch({ type: "add_combatant", actorId: actor, combatant: duelist({ id: "ATK", name: "Striker" }) });
      A.dispatch({ type: "add_combatant", actorId: actor, combatant: duelist({ id: "DEF", name: "Defender", evasion: 0 }) });
      A.dispatch({ type: "move_token", actorId: actor, combatantId: "ATK", to: squareCell(0, 0) });
      A.dispatch({ type: "move_token", actorId: actor, combatantId: "DEF", to: squareCell(2, 0) });
      await waitFor(() => placed(A, ["ATK", "DEF"]));

      if (shutDownFirst) {
        A.sendIntent(buildShutDownIntent("DEF"));
        await waitFor(() => has(A, "DEF", SHUT_DOWN_STATUS));
      }

      A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "ATK" });
      await waitFor(() => turnOf(A).phase === "acting");
      A.sendIntent(buildAttackIntent("ATK", { kind: "unit", id: "DEF" }, { weapon: "mw_rifle", accuracy: 0 }));
      return A;
    }

    // POSITIVE CONTROL — the identical attack against a POWERED defender halts on the Brace
    // offer, routed to the defender + GM (this client is the GM slot). Without this half, "no
    // prompt appeared" below would pass just as well if the reaction registry were inert.
    const control = await probe("shutdown-flow-brace-control", false);
    await waitFor(() => control.prompt !== null);
    expect(control.prompt!.promptId).toBe("brace:DEF");
    expect(control.prompt!.options.map((o) => o.id)).toContain("brace");
    control.dismissPrompt();
    control.close();

    // The real leg. The absence is asserted INSIDE a window a positive event closes: the attack
    // resolved to completion (`kind: "attack"`, with real HP loss — `evasion: 0` guarantees the
    // hit, and the reaction window only opens on a hit), which can only happen AFTER the
    // interception window was consulted and offered nothing. A hollow "prompt is null" read
    // before the round-trip would pass forever.
    const down = await probe("shutdown-flow-brace", true);
    await waitFor(() => down.latestResolution?.kind === "attack");
    expect(down.latestResolution!.steps.map((s) => s.op)).toContain("hp_delta");
    expect(down.prompt).toBeNull();
    expect(has(down, "DEF", SHUT_DOWN_STATUS)).toBe(true);
    down.close();
  });
});
