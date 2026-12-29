/**
 * Dismount/Eject flow test — the headless correctness evidence for COMBAT.app's mech↔pilot
 * bridge cell-picks: arm Dismount/Eject, pick a
 * landing cell, fire `buildDismountIntent`/`buildEjectIntent` over the **real backend**
 * (`/ws/encounter` + `EncounterRoom` + `refereeSharedGateAction`'s `checkDismountLegality`/
 * `checkEjectLegality`), and prove the wash (`legalPilotBridgeCells`) mirrors that same wall. It
 * drives the SAME operations `CombatWindows.tsx`'s `armDismount`/`armEject` perform.
 *
 * **This tier cannot reach `CombatApp.tsx`'s `onCommitCell`** — it's an inline `useCallback` in the
 * component, and there is no renderer/CDP driver at this level (the established limit of this
 * flow-test family — see `selfDestruct.flow.test.ts`'s header). `commitPilotBridgeCell` below is
 * therefore a **test-local mirror** of that closure's dismount/eject branch, not the branch itself
 * — it proves the mirror's own logic, nothing about production. **The real pin on that closure is
 * the browser e2e** (`eject-dismount-hud.e2e.ts`), which drives the actual click path; nothing in
 * this file pins it. This file proves the route wiring + the gameplay-tier wall.
 *
 * The headline flows:
 *   1. **Arming produces the right, distinct `ActionDraft` mode** — `{ mode: "eject" }` /
 *      `{ mode: "dismount" }`, never `"skirmish"`. This is the regression class that matters: an
 *      unrouted live row falling through to a Skirmish arm instead of rendering inert. Pinned two
 *      ways: the discriminant itself,
 *      and `aimResolvesToFire` — which must return `false` for both (a token click while either
 *      is armed must fall through to plain select, never resolve as a fire-on-click Skirmish).
 *   2. Committing a cell sends `request_dismount`/`request_eject` with the exact `{ actor, at }`
 *      the click named, and the server lands the matching authoritative state (a spawned pilot at
 *      `at`, the mech `Unpiloted`, Eject's extra `Impaired` + lockout resource). "Disarms" (the
 *      row's `setAim(null)` right after `sendIntent`) is untestable here — it's client-only React
 *      state with the same no-CDP-driver limit as arming; this proves the ONE round-trip the row
 *      fires, which is what the disarm follows.
 *   3. **The wash**: `legalPilotBridgeCells` returns adjacent-only (8 neighbours) for Dismount, the
 *      fly-6 Chebyshev disk (168 cells) for Eject — each built off the SAME real wall predicate
 *      (`checkDismountLegality`/`checkEjectLegality`), so an occupied candidate (no free Size-0.5
 *      space) drops out of both washes exactly where the server would reject it.
 *   4. **The locked-out case exercises the mirror's own send-regardless-of-wash behavior**
 *      (`CombatApp.tsx`'s `onCommitCell` deliberately runs no defensive `attackRange`/out-of-range
 *      guard, unlike its Skirmish/Barrage/`activate_cell`/`activate_sites` siblings). With
 *      `EJECT_LOCKOUT_RESOURCE` set,
 *      `legalPilotBridgeCells` folds in Eject's OWN position-independent precondition and returns
 *      the EMPTY set for every candidate cell; the mirror still SENDs the intent regardless of the
 *      (now-empty) wash, because the wash's emptiness here means "this mech is blocked outright,"
 *      not "you clicked too far away," and the only way a player learns that is the server's own
 *      `RejectionToast` reason. **This does NOT pin production** — `commitPilotBridgeCell` is a
 *      mirror of `onCommitCell`, not that closure itself, so this test proves the mirror's logic
 *      only and would stay green even if production regained the deleted guard. That real pin
 *      lives in the browser e2e, not here.
 *
 * Neither verb draws dice (fully deterministic once the landing cell is chosen), so there is no
 * hit-or-crit trap; the cross-client propagation trap doesn't apply either since these tests use a
 * single client (the wash + intent + resolution are all read off the GM's own authoritative
 * snapshot). Each test uses a distinct `encounterId` (the registry is a module-level singleton).
 *
 * **Mount coverage.** Mount is the pilot's
 * OWN action (climb back into its own adjacent Unpiloted mech) — a **UNIT pick by id**, Search's
 * exact arm+chooser+fire shape, never a board-CELL commit. Unlike Dismount/Eject, its fire path is a
 * plain `fireMount` callback in `PilotInspectorBody` (mirroring `fireSearch`), not an inline
 * `useCallback` in `CombatApp.tsx` — so there is **no `onCommitCell`-reachability gap here**, and the
 * commit test below sends the intent directly, same as every OTHER commit test in this file (the
 * `commitPilotBridgeCell` mirror above exists ONLY for the locked-out case, which is specific to
 * Dismount/Eject's board-cell click path). Three things are pinned: (1) the `{ mode: "mount" }` draft
 * + `aimResolvesToFire` returning `false` for it; (2) `mountTargetReason`'s candidate filter — an
 * adjacent own-Unpiloted mech is legal, a non-adjacent one, a still-piloted one, and another pilot's
 * Unpiloted mech are each excluded, each pinned against the SAME real `checkMountLegality`
 * (`@lancer-vtt/rules`) the filter calls, never a re-derived rule; (3) the real-ws commit — the exact
 * `{ actor, mechId }` frame and the landed server state (`Unpiloted` cleared off the mech, the pilot
 * combatant removed, mirroring `resolveIdentityActionIntent`'s Mount branch).
 *
 * **Fight + Reload coverage.**
 *
 * Fight reuses the EXISTING `mode: "skirmish"` draft/`SkirmishChooser`/`fireAt` machinery a mech's
 * Skirmish already exercises elsewhere (`combatTargeting.flow.test.ts`) — nothing new to pin at the
 * arming layer. The one thing THIS file needs to pin, that no other test does, is the
 * `attackerKind === "pilot"` branch the whole design rests on: a plain `request_attack` from a
 * `kind: "pilot"` attacker must book the once-per-turn ledger under `"fight"`, never `"skirmish"`
 * (`actionIdForAttackLike`, `packages/rules/src/encounter/economy.ts:800`). The commit test below
 * activates the pilot's turn (so `state.activation.turn.budget` exists to read), fires a bare
 * weapon attack at another on-foot pilot (a Brace-ineligible target — `reactionRegistry.ts`'s
 * built-in Brace gates on `target.kind === "mech"` — so the resolution never pauses on a reactive
 * defense prompt), and asserts `turn.budget.actionUses?.fight === 1` on the authoritative snapshot.
 * **Deliberately asserts NOTHING about hit/miss/damage** — the once-per-turn spend happens whether
 * or not the shot connects, so this sidesteps the real-dice hit-or-crit trap entirely rather than
 * forcing `LVTT_DICE`.
 *
 * Reload's wire shape (`RequestReload.weapon` optional) makes the common case a genuine one-click
 * dispatch — no mirror, no chooser, same shape as every other direct-`sendIntent` commit test in
 * this file. The commit test constructs a pilot carrying one Loading weapon, pre-set UNLOADED (the
 * `loaded:<key>` resource explicitly present, `reload.test.ts`'s own fixture shape), sends
 * `{ type: "request_reload", actor }` with NO `weapon` named, and asserts the landed state's
 * `resources` no longer carries that key at all (`isWeaponLoaded` reads TRUE absence as loaded) —
 * proving the "absent weapon ⇒ first Loading weapon" default path, not just that SOME reload
 * happened.
 *
 * **Jockey + Ride + Dismount (ally) coverage.** Completes every `"live"` `PILOT_ACTIONS` row.
 *
 * Jockey and Ride are both UNIT picks, Mount's exact shape (`jockeyTargetReason`/`rideTargetReason`
 * are bare pass-throughs to `checkJockeyLegality`/`checkRideLegality`, never re-derived) — the ONE
 * thing most likely to be got backwards is the side test, so each candidate-filter test pins the
 * OTHER verb's legal shape as ITS exclusion: Jockey excludes an adjacent ALLIED mech (only hostile
 * is legal), Ride excludes an adjacent HOSTILE mech (only same-side is legal). **Jockey draws a
 * real contested GRIT-vs-HULL roll** (`resolveContest`) — per the repo's real-dice-flake rule, the
 * commit test asserts NOTHING about who wins: `resolveContest` is draw-and-record (`contest.ts`),
 * so the recorded `ContestStep`'s challenger/defender/axes are deterministic regardless of the
 * roll, and that's what's pinned. Ride draws no dice at all (a willing ally always attaches).
 *
 * Dismount (ally) / `ride_dismount` is the one CELL pick of the three — Dismount/Eject's exact
 * shape, not a unit pick: the carrier is read server-side off the rider's own `Riding.partner`
 * (never named on the wire), so its fixtures pre-seed a live `Riding`/`Ridden` pair (the two
 * combatants co-located, mirroring `rideAttachSteps`'s own "move into the same space") rather than
 * driving a real Ride commit first — cheaper, and the legality wall (`checkRideDismountLegality`)
 * doesn't care how the pair got there. **Every commit test's positive witness matters most here**:
 * the vacuous-proof failure mode (a setup parked behind an unanswered prompt that still returns
 * success, so the unit never reaches its cell and every downstream assertion is true for the wrong
 * reason) is exactly what a pre-commit `expect(has(A, "P", RIDING_STATUS))` up front rules out —
 * proving the rider genuinely IS Riding before asserting it stops being so. The
 * wash test (`legalRideDismountCells`) also pins the position-independent "not currently Riding
 * anyone" precondition returning the EMPTY set for every candidate — `legalPilotBridgeCells`'s own
 * Eject-lockout precedent, not a hand-rolled distance check.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loginForToken } from "../lib/game/restLogin";

import { WS_ENCOUNTER_PATH, WS_GAME_PATH, encode, decode, type GameServerMessage, type WireCell } from "@lancer-vtt/shared";
import type { Combatant, ContestStep, FrozenPilotBlock, WeaponProfile } from "@lancer-vtt/domain";
import { EJECT_LOCKOUT_RESOURCE, UNPILOTED_STATUS, isWeaponLoaded, loadedResourceKey, squareCell, weaponInstanceKey } from "@lancer-vtt/domain";
import { square, type Square } from "@lancer-vtt/space";
import { dismountedPilotIdFor, RIDDEN_STATUS, RIDING_STATUS } from "@lancer-vtt/rules";
import { openEncounterConnection, type EncounterConnStatus } from "../lib/encounter/useEncounter";
import type { RemoteEncounterController } from "../lib/encounter/remoteEncounterController";
import { legalPilotBridgeCells, legalRideDismountCells } from "../lib/encounter/attackRange";
import {
  buildAttackIntent,
  buildDismountIntent,
  buildEjectIntent,
  buildJockeyIntent,
  buildMountIntent,
  buildReloadIntent,
  buildRideDismountIntent,
  buildRideIntent,
} from "../lib/encounter/attackIntent";
import { aimResolvesToFire, jockeyTargetReason, mountTargetReason, rideTargetReason, type ActionDraft } from "../lib/encounter/combatInspector";
// Isolate this file's default world folder before booting the real server (mandatory-world-dir).
import "../../../backend/src/testWorldEnv";
import backend from "../../../backend/src/index";
import { latchRejection } from "./flowRejection";

const PILOT_BLOCK: FrozenPilotBlock = {
  callsign: "Ghost",
  name: "On-Foot Ghost",
  size: 0.5,
  hp: 7,
  armor: 0,
  evasion: 10,
  edef: 10,
  speed: 4,
  sensorRange: 5,
  save: 11,
  attackBonus: 1,
  weapons: [],
};

/**
 * A mech carrying a frozen `pilotBlock` (the "was deployed via `spawnMech`" precondition both
 * `checkDismountLegality`/`checkEjectLegality` require), placed at `pos`. `resources` seeds the
 * Eject lockout for the locked-out test.
 */
function mech({ id, pos, resources }: { id: string; pos: Combatant["pos"]; resources?: Record<string, number> }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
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
      pilotBlock: PILOT_BLOCK,
    },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
    pos,
  };
}

/** A bare, statusless, Size-1 blocker mech — occupies its cell for the wash's footprint-fit check. */
function blocker(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 6, saveTarget: 13, weapons: [], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

/**
 * A bare on-foot pilot combatant — enough for `checkMountLegality`'s kind check + adjacency
 * measure. `opts.weapons`/`opts.resources` are additive optionals (default `[]`/absent, the Mount
 * tests' shape) — Fight/Reload coverage below constructs an armed pilot off the SAME fixture
 * rather than inventing a parallel one. `opts.statuses` (additive) lets
 * the Ride-Dismount fixtures pre-seed a live `Riding` marker without a parallel pilot() twin.
 */
function pilot(
  id: string,
  pos: Combatant["pos"],
  opts: { weapons?: WeaponProfile[]; resources?: Record<string, number>; statuses?: Combatant["statuses"] } = {},
): Combatant {
  const { weapons = [], resources, statuses = [] } = opts;
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 6, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, attackBonus: 1, saveTarget: 10, weapons, allegiance: "pc" },
    current: { hp: 6, ...(resources ? { resources } : {}) },
    statuses,
    pos,
  };
}

/**
 * A mech already `UNPILOTED_STATUS`, `partner`-stamped to `partner` — the shape `dismountSteps`/
 * `ejectSteps` land and `checkMountLegality`'s "isn't already Unpiloted"/"is THIS pilot's own mech"
 * conjuncts read. Reuses {@link blocker}'s base — Mount's legality never reads a `pilotBlock`.
 */
function unpilotedMech(id: string, pos: Combatant["pos"], partner: string): Combatant {
  return { ...blocker(id, pos), statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner }] };
}

/**
 * A hostile ("npc"-side) mech-scale combatant — RAW's "an adjacent enemy mech" Jockey targets
 * (`checkJockeyLegality`'s `sideOf` mismatch check). Reuses {@link blocker}'s shape with `kind`/
 * `allegiance` flipped to `"npc"` — this engine's two-team model always represents an enemy mech
 * this way (`sideOf`'s own doc: `mech`/`pilot` ⇒ `"pc"`, else `"npc"`).
 */
function hostileMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 2, attackBonus: 6, saveTarget: 13, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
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

/** Every combatant in `ids` is **placed** in `ctrl`'s OWN authoritative snapshot. */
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

/**
 * A test-local MIRROR of `CombatApp.tsx`'s `onCommitCell` dismount/eject branch — not the branch
 * itself. This tier cannot reach `onCommitCell` (it's a `useCallback` inline in the component, no
 * renderer/CDP driver here), so this function just re-implements what that branch does today: send
 * the intent unconditionally, regardless of the (possibly empty) wash. Because a mirror's expected
 * side is a copy of the code under test, it can only prove the copy behaves as written — it stays
 * green even if production regained that deleted guard tomorrow. **The real pin is the browser
 * e2e** (`eject-dismount-hud.e2e.ts`), which drives the actual click path. Don't read the
 * locked-out test below as proof the production branch can't regress.
 */
function commitPilotBridgeCell(args: {
  mode: "dismount" | "eject";
  actorId: string;
  cell: Square;
}): ReturnType<typeof buildDismountIntent> | ReturnType<typeof buildEjectIntent> {
  const { mode, actorId, cell } = args;
  const at: WireCell = { grid: "square", x: cell.x, y: cell.y };
  return mode === "eject" ? buildEjectIntent(actorId, at) : buildDismountIntent(actorId, at);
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

describe("COMBAT.app Dismount/Eject — arming, the wash, and the real server round-trip (real ws)", () => {
  test("arming produces the eject/dismount ActionDraft modes, never Skirmish — and neither resolves a token click to fire", () => {
    // What `armEject`/`armDismount` construct (`CombatWindows.tsx`) — the arm step itself is a
    // trivial `setAim`, so the only thing worth pinning headlessly is the discriminant + its
    // downstream behavior, not the click that produces it (no CDP driver here).
    const ejectAim: ActionDraft = { attackerId: "M", mode: "eject" };
    const dismountAim: ActionDraft = { attackerId: "M", mode: "dismount" };
    expect(ejectAim.mode).toBe("eject");
    expect(dismountAim.mode).toBe("dismount");
    expect(ejectAim.mode).not.toBe("skirmish");
    expect(dismountAim.mode).not.toBe("skirmish");

    // The regression class itself: if a fall-through bug ever routed either mode through the
    // Skirmish fire-on-click gesture, `aimResolvesToFire` would answer `true` for a token click.
    expect(aimResolvesToFire(ejectAim, "other-token")).toBe(false);
    expect(aimResolvesToFire(dismountAim, "other-token")).toBe(false);
  });

  test("committing DISMOUNT sends request_dismount with the exact {actor, at} and lands the authoritative Unpiloted + spawned pilot", async () => {
    const A = await connectClient("pilotbridge-flow-dismount");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", pos: squareCell(8, 8) }) });
    await waitFor(() => placed(A, ["M"]));

    const at: WireCell = { grid: "square", x: 9, y: 8 }; // adjacent — legal for Dismount
    A.sendIntent(buildDismountIntent("M", at));

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("dismount");
    expect(A.rejection).toBeNull();

    const pilotId = dismountedPilotIdFor("M");
    await waitFor(() => placed(A, [pilotId]));
    expect(unit(A, pilotId).pos).toEqual(squareCell(9, 8));
    expect(unit(A, pilotId).kind).toBe("pilot");
    expect(has(A, "M", UNPILOTED_STATUS)).toBe(true);
    // Dismount carries no Impaired/lockout — that's Eject-only (RAW p.70).
    expect(has(A, "M", "Impaired")).toBe(false);
    expect(unit(A, "M").current.resources?.[EJECT_LOCKOUT_RESOURCE] ?? 0).toBe(0);

    A.close();
  });

  test("committing EJECT sends request_eject with the exact {actor, at} and lands Unpiloted + Impaired + the lockout resource", async () => {
    const A = await connectClient("pilotbridge-flow-eject");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", pos: squareCell(8, 8) }) });
    await waitFor(() => placed(A, ["M"]));

    const at: WireCell = { grid: "square", x: 8, y: 2 }; // distance 6 — legal for Eject, illegal for Dismount
    A.sendIntent(buildEjectIntent("M", at));

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("eject");
    expect(A.rejection).toBeNull();

    const pilotId = dismountedPilotIdFor("M");
    await waitFor(() => placed(A, [pilotId]));
    expect(unit(A, pilotId).pos).toEqual(squareCell(8, 2));
    expect(has(A, "M", UNPILOTED_STATUS)).toBe(true);
    expect(has(A, "M", "Impaired")).toBe(true);
    expect(unit(A, "M").current.resources?.[EJECT_LOCKOUT_RESOURCE]).toBe(1);

    A.close();
  });

  test("the wash: adjacent-only (8 neighbours) for Dismount, the fly-6 Chebyshev disk (168 cells) for Eject — an occupied candidate drops from both", async () => {
    const A = await connectClient("pilotbridge-flow-wash");
    const B = await connectClient("pilotbridge-flow-wash", playerToken);
    const actor = A.actorId!;

    // M sits well clear of the 17x17 map's edge (mapRadius 8 ⇒ 0..16 both axes) so the full
    // fly-6 disk stays entirely in-bounds — nothing here is filtered by `inBounds`, only by
    // occupancy, which is the thing this test actually means to pin.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: mech({ id: "M", pos: squareCell(8, 8) }) });
    // ADJ sits at one of M's 8 neighbours — occupies a Dismount candidate.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("ADJ", squareCell(9, 8)) });
    // FAR sits at distance 5 (within Eject's fly-6, outside Dismount's adjacency) — occupies an
    // Eject-only candidate, proving the wash is genuinely per-mode, not one shared occupancy set.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("FAR", squareCell(8, 3)) });
    await waitFor(() => placed(A, ["M", "ADJ", "FAR"]) && placed(B, ["M", "ADJ", "FAR"]));

    const state = A.getSnapshot().state;

    const dismountWash = legalPilotBridgeCells({ state, mechId: "M", mode: "dismount" });
    expect(dismountWash).not.toBeNull();
    // 8 neighbours minus the one ADJ occupies.
    expect(dismountWash!.size).toBe(7);
    expect(dismountWash!.has("9,8")).toBe(false); // occupied by ADJ
    expect(dismountWash!.has("7,7")).toBe(true); // a free neighbour, spot-checked
    // FAR (distance 5) was never a Dismount candidate to begin with — confirms the wash's
    // exclusion is about occupancy, not accidentally leaking Eject's own reach.
    expect(dismountWash!.has("8,3")).toBe(false);

    const ejectWash = legalPilotBridgeCells({ state, mechId: "M", mode: "eject" });
    expect(ejectWash).not.toBeNull();
    // The 13x13 block around M (distance 1..6, center excluded) is 168 cells; ADJ and FAR each
    // occupy one of them.
    expect(ejectWash!.size).toBe(166);
    expect(ejectWash!.has("9,8")).toBe(false); // ADJ
    expect(ejectWash!.has("8,3")).toBe(false); // FAR
    expect(ejectWash!.has("8,2")).toBe(true); // distance 6, free — spot-checked

    A.close();
    B.close();
  });

  test("the locked-out case (Item A): the wash is the EMPTY set, but the commit still SENDS the intent — the server's own rejection is the only way the player learns why", async () => {
    const A = await connectClient("pilotbridge-flow-lockedout");
    const actor = A.actorId!;

    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: mech({ id: "M", pos: squareCell(8, 8), resources: { [EJECT_LOCKOUT_RESOURCE]: 1 } }),
    });
    // Gate on the server ACK (`watermark` reaching `lastSeq`), not just the optimistic view. The
    // `add_combatant` write is flushed to the world folder asynchronously, so its OWN
    // `encounter_change` broadcast can arrive AFTER the eject rejection below (the reject reply
    // itself is synchronous), and the base controller clears `rejection_` on ANY `encounter_change`.
    // `latchRejection` below also reads the rejection as an event, so no later broadcast can clear it.
    await waitFor(() => placed(A, ["M"]) && A.watermark >= A.lastSeq);

    const state = A.getSnapshot().state;
    const wash = legalPilotBridgeCells({ state, mechId: "M", mode: "eject" });
    // The empty wash alone proves nothing about the fix — the OLD, broken code (the guard Item A
    // deleted) produces this exact same empty set. The load-bearing half is below: the send.
    expect(wash).not.toBeNull();
    expect(wash!.size).toBe(0);

    const cell = square(8, 3); // any cell within fly-6 — every candidate is uniformly rejected
    // The mirror sends unconditionally, regardless of the (empty) wash above — matching
    // `CombatApp.tsx`'s `onCommitCell`. This is NOT a pin on that production branch (see the
    // mirror's own doc comment) — the real pin is the browser e2e.
    const intent = commitPilotBridgeCell({ mode: "eject", actorId: "M", cell });
    const rejected = latchRejection(A);
    A.sendIntent(intent);

    await waitFor(() => rejected() !== null);
    expect(rejected()!.category).toBe("illegal");
    expect(rejected()!.reason).toContain("locked out");
    expect(rejected()!.reason).toContain("M");
    // Nothing slipped through — no pilot spawned, the mech never gained Unpiloted.
    expect(A.getSnapshot().state.combatants[dismountedPilotIdFor("M")]).toBeUndefined();
    expect(has(A, "M", UNPILOTED_STATUS)).toBe(false);

    A.close();
  });
});

describe("COMBAT.app Mount — the pilot's own return trip (a UNIT pick, real ws)", () => {
  test("arming produces the mount ActionDraft mode, never Skirmish — and a token click resolves it (the board twin of its chooser card, Search's shape)", () => {
    const mountAim: ActionDraft = { attackerId: "P", mode: "mount" };
    expect(mountAim.mode).toBe("mount");
    expect(mountAim.mode).not.toBe("skirmish");
    // Mount's pick is its chooser card's `<select>` or, as for Search, a click on the mech
    // (`pilot-command-menu` 2.4); `mountTargetReason` drops every other token to plain select.
    expect(aimResolvesToFire(mountAim, "other-token")).toBe(true);
  });

  test("mountTargetReason: an adjacent own-Unpiloted mech is legal; a non-adjacent one, a still-piloted one, and another pilot's Unpiloted mech are each excluded", async () => {
    const A = await connectClient("pilotbridge-flow-mount-candidates");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("P", squareCell(8, 8)) });
    // P's own mech, Unpiloted + partnered to P, adjacent — the ONE legal candidate.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: unpilotedMech("OWN", squareCell(9, 8), "P") });
    // Same partner, but distance 5 — excluded on adjacency alone.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: unpilotedMech("FAR", squareCell(8, 3), "P") });
    // Adjacent, but carries no Unpiloted status at all — excluded on "is Unpiloted" alone.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("PILOTED", squareCell(7, 8)) });
    // Adjacent AND Unpiloted, but partnered to a DIFFERENT pilot — "isn't YOUR mech" excluded.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: unpilotedMech("OTHERS", squareCell(8, 9), "OTHER-PILOT") });
    await waitFor(() => placed(A, ["P", "OWN", "FAR", "PILOTED", "OTHERS"]));

    const state = A.getSnapshot().state;
    const p = state.combatants["P"]!;
    expect(mountTargetReason(state, p, state.combatants["OWN"]!)).toBeNull();
    expect(mountTargetReason(state, p, state.combatants["FAR"]!)).not.toBeNull();
    expect(mountTargetReason(state, p, state.combatants["PILOTED"]!)).not.toBeNull();
    expect(mountTargetReason(state, p, state.combatants["OTHERS"]!)).not.toBeNull();

    A.close();
  });

  test("committing MOUNT sends request_mount with the exact {actor, mechId} and lands the authoritative Unpiloted-cleared mech with the pilot combatant removed", async () => {
    const A = await connectClient("pilotbridge-flow-mount-commit");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("P", squareCell(8, 8)) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: unpilotedMech("M", squareCell(9, 8), "P") });
    await waitFor(() => placed(A, ["P", "M"]));

    // Fires directly (no mirror needed — see the file header: Mount's fire path is a plain
    // callback, not an inline `useCallback` this tier can't reach).
    A.sendIntent(buildMountIntent("P", "M"));

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("mount");
    expect(A.rejection).toBeNull();

    await waitFor(() => A.getSnapshot().state.combatants["P"] === undefined);
    expect(has(A, "M", UNPILOTED_STATUS)).toBe(false);
    expect(A.getSnapshot().state.combatants["P"]).toBeUndefined();

    A.close();
  });
});

describe("COMBAT.app Fight — the on-foot pilot's own weapon attack (RAW p.75, a real ws commit)", () => {
  test("a PILOT attacker's ordinary weapon attack resolves and books the once-per-turn ledger as \"fight\", never \"skirmish\" — the attackerKind === \"pilot\" branch the whole design rests on", async () => {
    const FIGHT_WEAPON: WeaponProfile = {
      id: "pg_light_pistol",
      instanceId: "pilotgear:fight-0",
      name: "Light Pistol",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "range", val: 5 }],
    };

    const A = await connectClient("pilotbridge-flow-fight");
    const actor = A.actorId!;

    // The attacker: an armed on-foot pilot. The target: ANOTHER on-foot pilot, not a mech —
    // deliberately Brace-INELIGIBLE (`reactionRegistry.ts`'s built-in Brace gates on
    // `target.kind === "mech"`), so this attack resolves in one round-trip with no reactive-defense
    // prompt to answer — the point of this test is the once-per-turn ledger id, not a reaction window.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("ATK", squareCell(8, 8), { weapons: [FIGHT_WEAPON] }) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("DEF", squareCell(9, 8)) });
    await waitFor(() => placed(A, ["ATK", "DEF"]));

    // Activate ATK's turn — `TurnBudget.actionUses` only exists inside a running `acting` turn, so
    // this is required to even read the ledger, not incidental setup. Positive witness that the
    // activation genuinely landed (not merely dispatched) before firing the attack.
    A.dispatch({ type: "activate_unit", actorId: actor, combatantId: "ATK" });
    await waitFor(() => {
      const t = A.getSnapshot().state.activation.turn;
      return t.phase === "acting" && t.actor === "ATK";
    });
    const preTurn = A.getSnapshot().state.activation.turn;
    expect(preTurn.phase).toBe("acting");
    expect(preTurn.phase === "acting" && (preTurn.budget.actionUses?.fight ?? 0)).toBe(0); // unused before the shot

    // A bare attack — no `weapon`/`profile` named, so it resolves against ATK's frozen
    // `base.weapons[0]` (`selectWeapon`'s fallback) — the ordinary "just attack" gesture Fight is,
    // the same shape `buildAttackIntent` produces with an empty declaration.
    A.sendIntent(buildAttackIntent("ATK", { kind: "unit", id: "DEF" }));

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("attack");
    expect(A.rejection).toBeNull();

    // The load-bearing assertion: booked under "fight", NEVER "skirmish". Deliberately asserts
    // nothing about hit/miss/damage — the once-per-turn spend happens whether or not the shot
    // connects, so this sidesteps the real-dice hit-or-crit trap entirely rather than forcing
    // `LVTT_DICE`. Mutate `actionIdForAttackLike`'s `attackerKind === "pilot"` branch out and this
    // reads `actionUses.skirmish === 1` / `actionUses.fight === undefined` instead — a clean red.
    const turn = A.getSnapshot().state.activation.turn;
    expect(turn.phase).toBe("acting");
    expect(turn.phase === "acting" && turn.budget.actionUses?.fight).toBe(1);
    expect(turn.phase === "acting" && turn.budget.actionUses?.skirmish).toBeUndefined();

    A.close();
  });
});

describe("COMBAT.app Reload — the on-foot pilot's own Quick action (RAW p.75, a real ws commit)", () => {
  test("committing RELOAD sends request_reload with the exact {actor} (no weapon named) and lands the authoritative state with the Loading weapon actually reloaded", async () => {
    const RELOAD_WEAPON: WeaponProfile = {
      id: "pg_heavy_signature",
      instanceId: "pilotgear:reload-0",
      name: "Heavy Signature",
      damage: { count: 0, sides: 0, bonus: 4, type: "variable" },
      ap: false,
      overkill: false,
      reliable: 0,
      loading: true,
      ordnance: true,
    };
    const key = weaponInstanceKey(RELOAD_WEAPON);
    const resourceKey = loadedResourceKey(key);

    const A = await connectClient("pilotbridge-flow-reload");
    const actor = A.actorId!;

    // A pilot carrying ONE Loading weapon, pre-set UNLOADED — the `loaded:<key>` resource
    // explicitly PRESENT (`isWeaponLoaded`'s own polarity: true absence = loaded, an explicit value
    // = unloaded — `reload.test.ts`'s fixture shape, reused verbatim).
    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: pilot("P", squareCell(8, 8), { weapons: [RELOAD_WEAPON], resources: { [resourceKey]: 0 } }),
    });
    await waitFor(() => placed(A, ["P"]));
    // Positive witness the setup actually landed unloaded — not a stale/default-loaded fixture —
    // before the interesting assertion below.
    expect(isWeaponLoaded(unit(A, "P").current.resources, key)).toBe(false);

    // The exact wire frame: `{ actor }`, no `weapon` named — the common case (`RequestReload.weapon`
    // optional; absent ⇒ the actor's FIRST Loading weapon).
    const intent = buildReloadIntent("P");
    expect(intent).toEqual({ type: "request_reload", actor: "P" });
    expect("weapon" in intent).toBe(false);
    A.sendIntent(intent);

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("reload");
    expect(A.rejection).toBeNull();

    // The load-bearing assertion: the resource is CLEARED (true absence restored), not merely set
    // to a truthy placeholder — `isWeaponLoaded` reads the weapon as loaded again. Mutate Reload's
    // engine to a no-op and this weapon stays unloaded — a clean red.
    await waitFor(() => isWeaponLoaded(unit(A, "P").current.resources, key));
    expect(unit(A, "P").current.resources?.[resourceKey]).toBeUndefined();

    A.close();
  });
});

describe("COMBAT.app Jockey — the on-foot pilot's contested-GRIT attach against a hostile mech (a UNIT pick, real ws)", () => {
  test("arming produces the jockey ActionDraft mode, never Skirmish — and a token click resolves it (Mount's shape)", () => {
    const jockeyAim: ActionDraft = { attackerId: "P", mode: "jockey" };
    expect(jockeyAim.mode).toBe("jockey");
    expect(jockeyAim.mode).not.toBe("skirmish");
    // Jockey's pick is its chooser card's `<select>` or a click on the mech, as Mount's is;
    // `jockeyTargetReason` drops every other token to plain select.
    expect(aimResolvesToFire(jockeyAim, "other-token")).toBe(true);
  });

  test("jockeyTargetReason: an adjacent HOSTILE mech is legal; an adjacent ALLIED mech and a non-adjacent hostile mech are each excluded", async () => {
    const A = await connectClient("pilotbridge-flow-jockey-candidates");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("P", squareCell(8, 8)) });
    // The ONE legal candidate — adjacent, hostile.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: hostileMech("ENEMY", squareCell(9, 8)) });
    // Adjacent, but SAME-SIDE (allied) — the pair most likely to be got backwards vs. Ride's own
    // exclusion below. `blocker` is a `kind: "mech"`, `allegiance: "pc"` fixture — Ride's own legal
    // candidate shape.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("ALLY", squareCell(7, 8)) });
    // Hostile, but distance 5 — excluded on adjacency alone.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: hostileMech("FAR", squareCell(8, 3)) });
    await waitFor(() => placed(A, ["P", "ENEMY", "ALLY", "FAR"]));

    const state = A.getSnapshot().state;
    const p = state.combatants["P"]!;
    expect(jockeyTargetReason(state, p, state.combatants["ENEMY"]!)).toBeNull();
    expect(jockeyTargetReason(state, p, state.combatants["ALLY"]!)).not.toBeNull();
    expect(jockeyTargetReason(state, p, state.combatants["FAR"]!)).not.toBeNull();

    A.close();
  });

  test("committing JOCKEY sends request_jockey with the exact {actor, target} and draws a real GRIT-vs-HULL contest, recorded regardless of who wins", async () => {
    const A = await connectClient("pilotbridge-flow-jockey-commit");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("P", squareCell(8, 8)) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: hostileMech("M", squareCell(9, 8)) });
    // Positive witness the setup genuinely landed BEFORE firing — both placed and adjacent
    // (distance 1), the precondition `checkJockeyLegality`'s adjacency check reads.
    await waitFor(() => placed(A, ["P", "M"]));
    expect(A.getSnapshot().state.combatants["P"]!.pos).toEqual(squareCell(8, 8));
    expect(A.getSnapshot().state.combatants["M"]!.pos).toEqual(squareCell(9, 8));

    const intent = buildJockeyIntent("P", "M");
    expect(intent).toEqual({ type: "request_jockey", actor: "P", target: "M" });
    A.sendIntent(intent);

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("jockey");
    expect(A.rejection).toBeNull();

    // The load-bearing, dice-INDEPENDENT assertion: `resolveContest` is draw-and-record
    // (`packages/rules/src/encounter/contest.ts`) — BOTH rolls are always recorded on the
    // returned `ContestStep`, win or lose, so this frame is deterministic regardless of the real
    // dice roll (per the repo's real-dice-flake rule, nothing about WHO wins is asserted here).
    // Mutate `checkJockeyLegality`/the `request_jockey` branch out of `refereeIdentityAction` and
    // this either never resolves (a timeout) or `A.rejection` goes non-null — a clean red.
    const contestStep = A.latestResolution!.steps[0] as ContestStep;
    expect(contestStep.op).toBe("contest");
    expect(contestStep.challenger).toBe("P");
    expect(contestStep.defender).toBe("M");
    expect(contestStep.challengerAxis).toBe("grit");
    expect(contestStep.defenderAxis).toBe("hull");

    A.close();
  });
});

describe("COMBAT.app Ride — the on-foot pilot's consent-based climb onto a willing allied mech (a UNIT pick, no contest, real ws)", () => {
  test("arming produces the ride ActionDraft mode, never Skirmish — and a token click resolves it (Jockey's shape)", () => {
    const rideAim: ActionDraft = { attackerId: "P", mode: "ride" };
    expect(rideAim.mode).toBe("ride");
    expect(rideAim.mode).not.toBe("skirmish");
    expect(aimResolvesToFire(rideAim, "other-token")).toBe(true);
  });

  test("rideTargetReason: an adjacent ALLIED (same-side) mech is legal; an adjacent HOSTILE mech and a non-adjacent allied mech are each excluded", async () => {
    const A = await connectClient("pilotbridge-flow-ride-candidates");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("P", squareCell(8, 8)) });
    // The ONE legal candidate — adjacent, same-side.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("ALLY", squareCell(9, 8)) });
    // Adjacent, but HOSTILE — the pair most likely to be got backwards vs. Jockey's own exclusion
    // above.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: hostileMech("ENEMY", squareCell(7, 8)) });
    // Same-side, but distance 5 — excluded on adjacency alone.
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("FAR", squareCell(8, 3)) });
    await waitFor(() => placed(A, ["P", "ALLY", "ENEMY", "FAR"]));

    const state = A.getSnapshot().state;
    const p = state.combatants["P"]!;
    expect(rideTargetReason(state, p, state.combatants["ALLY"]!)).toBeNull();
    expect(rideTargetReason(state, p, state.combatants["ENEMY"]!)).not.toBeNull();
    expect(rideTargetReason(state, p, state.combatants["FAR"]!)).not.toBeNull();

    A.close();
  });

  test("committing RIDE sends request_ride with the exact {actor, target} and lands the authoritative Riding/Ridden pair, co-located, no dice drawn", async () => {
    const A = await connectClient("pilotbridge-flow-ride-commit");
    const actor = A.actorId!;

    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("P", squareCell(8, 8)) });
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("M", squareCell(9, 8)) });
    await waitFor(() => placed(A, ["P", "M"]));
    // Positive witness: neither carries the marker BEFORE the commit — proves the transition below
    // is caused by this intent, not a stale/pre-seeded fixture.
    expect(has(A, "P", RIDING_STATUS)).toBe(false);
    expect(has(A, "M", RIDDEN_STATUS)).toBe(false);

    const intent = buildRideIntent("P", "M");
    expect(intent).toEqual({ type: "request_ride", actor: "P", target: "M" });
    A.sendIntent(intent);

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("ride");
    expect(A.rejection).toBeNull();

    // The load-bearing assertion: BOTH markers land (Ride draws no dice — a willing ally always
    // attaches) and the rider is repositioned onto the carrier's own cell ("move into the same
    // space", RAW p.70). Mutate `rideAttachSteps` to return `[]` and this stays false/unmoved — a
    // clean red.
    await waitFor(() => has(A, "P", RIDING_STATUS));
    expect(has(A, "M", RIDDEN_STATUS)).toBe(true);
    expect(unit(A, "P").pos).toEqual(squareCell(9, 8));

    A.close();
  });
});

describe("COMBAT.app Dismount (ally) / ride_dismount — the riding rider's own explicit climb-off (a CELL pick, real ws)", () => {
  test("arming produces the ride_dismount ActionDraft mode, never Skirmish — and it doesn't resolve a token click to fire (a board-CELL commit, Dismount/Eject's shape)", () => {
    const rideDismountAim: ActionDraft = { attackerId: "P", mode: "ride_dismount" };
    expect(rideDismountAim.mode).toBe("ride_dismount");
    expect(rideDismountAim.mode).not.toBe("skirmish");
    // Every commit is a board CELL, never a token — mirrors Dismount/Eject's own explicit
    // exclusion (the regression class this project exists to prevent), not the implicit
    // chooser-only fall-through Mount/Jockey/Ride rely on.
    expect(aimResolvesToFire(rideDismountAim, "other-token")).toBe(false);
  });

  test("the wash: legalRideDismountCells returns the free adjacent cells around the co-located pair, drops an occupied one, and is the EMPTY set for a rider who isn't currently Riding anyone", async () => {
    const A = await connectClient("pilotbridge-flow-ride-dismount-wash");
    const actor = A.actorId!;

    // P is co-located with its carrier M (Riding's own "move into the same space" shape) — the
    // wash's candidates are drawn AROUND the rider's own `.pos`, which the real fixture always
    // equals the carrier's `.pos` while Riding.
    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: pilot("P", squareCell(8, 8), { statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "M" }] }),
    });
    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: { ...blocker("M", squareCell(8, 8)), statuses: [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "P" }] },
    });
    // OCCUPIED sits at one of the 8 neighbours — occupies a candidate cell (no free Size-0.5 space).
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: blocker("OCCUPIED", squareCell(9, 8)) });
    await waitFor(() => placed(A, ["P", "M", "OCCUPIED"]));

    const state = A.getSnapshot().state;
    const wash = legalRideDismountCells({ state, riderId: "P" });
    expect(wash).not.toBeNull();
    // A free neighbour is legal.
    expect(wash!.has("7,8")).toBe(true);
    // The occupied neighbour drops out — the SAME real `checkRideDismountLegality`/
    // `pilotFootprintFits` wall the server enforces, never a hand-rolled distance check.
    expect(wash!.has("9,8")).toBe(false);

    // A rider who ISN'T currently Riding anyone gets the UNIFORMLY EMPTY set — the
    // position-independent precondition, `legalPilotBridgeCells`'s own Eject-lockout precedent —
    // never `null` (which would mean "ungated", a different, wrong signal).
    A.dispatch({ type: "add_combatant", actorId: actor, combatant: pilot("Q", squareCell(3, 3)) });
    await waitFor(() => placed(A, ["Q"]));
    const notRiding = legalRideDismountCells({ state: A.getSnapshot().state, riderId: "Q" });
    expect(notRiding).not.toBeNull();
    expect(notRiding!.size).toBe(0);

    A.close();
  });

  test("committing RIDE_DISMOUNT sends request_ride_dismount with the exact {actor, at} (the carrier read server-side off Riding.partner) and lands the authoritative detach + move", async () => {
    const A = await connectClient("pilotbridge-flow-ride-dismount-commit");
    const actor = A.actorId!;

    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: pilot("P", squareCell(8, 8), { statuses: [{ name: RIDING_STATUS, expiry: { kind: "until_removed" }, partner: "M" }] }),
    });
    A.dispatch({
      type: "add_combatant",
      actorId: actor,
      combatant: { ...blocker("M", squareCell(8, 8)), statuses: [{ name: RIDDEN_STATUS, expiry: { kind: "until_removed" }, partner: "P" }] },
    });
    await waitFor(() => placed(A, ["P", "M"]));
    // Positive witness the Riding setup genuinely landed BEFORE firing — not a fixture that merely
    // LOOKS right; the exact class of gap the sibling lane's vacuous proof missed.
    expect(has(A, "P", RIDING_STATUS)).toBe(true);
    expect(unit(A, "P").statuses.find((s) => s.name === RIDING_STATUS)?.partner).toBe("M");

    const at: WireCell = { grid: "square", x: 9, y: 8 }; // adjacent to M's cell — legal
    const intent = buildRideDismountIntent("P", at);
    expect(intent).toEqual({ type: "request_ride_dismount", actor: "P", at });
    A.sendIntent(intent);

    await waitFor(() => A.latestResolution !== null);
    expect(A.latestResolution!.kind).toBe("ride_dismount");
    expect(A.rejection).toBeNull();

    // The load-bearing assertion: BOTH markers clear and the rider lands at the PLAYER-CHOSEN `at`
    // cell — never the CLI/menu's own free-neighbor auto-pick (that's the destroy-consequence
    // path's `ejectionCellFor`, a different verb). Mutate `rideDismountSteps` to return `[]` and
    // the rider stays co-located, still Riding — a clean red.
    await waitFor(() => !has(A, "P", RIDING_STATUS));
    expect(has(A, "M", RIDDEN_STATUS)).toBe(false);
    expect(unit(A, "P").pos).toEqual(squareCell(9, 8));

    A.close();
  });
});
