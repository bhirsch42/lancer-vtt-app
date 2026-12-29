/**
 * The referee forward-log snapshot golden.
 *
 * It scripts one representative multi-resolution fight over the room's real, in-process
 * intent/command path — the exact same `EncounterRoom` surface `encounterRoom.test.ts`'s
 * fake-socket suite drives — on a fully deterministic `scriptedDiceSource` (never random
 * dice: a scripted source throws if under-scripted, so the golden is byte-stable by
 * construction), and snapshots the resulting `EncounterHistory.resolvedLog()` (via
 * `EncounterRoom.retainedLog()`) as a committed fixture.
 *
 * **Why this surface.** The room's public `handle`/`join` entry points and the commands
 * they emit into the retained forward log are the stable boundary: internal *composition*
 * (gate ladder, batch/sibling folding, hook chaining) lives behind them in
 * `packages/rules/src/encounter/referee/`, and the room walks the referee's returned
 * `entries` through the SAME real `history.applyCommand`. So a reddened run of this file
 * is real behavior drift, not test churn.
 *
 * **The three adjudication shapes:**
 *   (a) a Barrage (two shots) into a kill — a mid-lock `move_token` between the two shots
 *       exercises the post-move recompute (`MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` — the room runs the
 *       WHOLE fixed-order registry against the post-move state, exactly as it does on any
 *       other `move_token`), and the second shot's kill exercises destruction consequences
 *       (`spawnDestructionConsequences` → `spawnWrecks`'s mech→object conversion, the
 *       1-structure streamlined destroy per `tables.ts`'s `maxStructure === 1` branch — no
 *       extra table-check die). **Scoping note:** this fight is deliberately single-sided
 *       (every combatant `allegiance: "pc"`, see `defender`'s doc) so no unit ever needs a
 *       second activation-side flip mid-script. `engagementRecomputer` only fires between
 *       OPPOSING sides (`spatialRecompute.ts`'s `isEngagedWith`), so the mid-lock move here
 *       exercises the recompute CHAIN (it runs, reads the post-move state, and — correctly
 *       — computes zero steps) but does not itself produce a landed `spatial_engagement`
 *       step; the second scenario below covers that.
 *   (b) an activation with a start-of-turn tick — `sav` carries a `save_ends` Stunned
 *       status; its `activate_unit` fires the turn-start re-save (`tickSaveEnds`);
 *   (c) an end-turn with a burn tick + turn-end observers — `brn` carries `current.burn`
 *       (the end-of-turn ENGINEERING check, `tickBurn`) AND a `target_next_turn_end`
 *       status, so `turn_ended`'s status-expiry rule fires too.
 * All three land in one fight, in one deterministic dice script.
 *
 * **Regenerating the golden.** `UPDATE_GOLDEN=1 bun test backend/src/refereeForwardLogGolden.test.ts`
 * re-runs BOTH fights below (this file's two `describe` blocks) and overwrites BOTH
 * committed fixtures — `refereeForwardLogGolden.fixture.json` (the first scenario) and
 * `refereeForwardLogGolden.engagement.fixture.json` (the second) — with their fresh logs.
 * This should be a CONSCIOUS, reviewed act (`git diff` the fixtures before committing) —
 * never a reflexive "make it green" when this test reddens. A legitimate cross-lane change
 * to an emitted step shape (a new `DamageStep` field, say) is EXACTLY what this golden
 * exists to catch; the fix is a deliberate regeneration in the reconcile commit, never a
 * loosened assertion.
 *
 * **The second scenario — the engagement-recompute pin.** The first scenario's mid-lock
 * move is single-sided (see the scoping note above), so `engagementRecomputer` runs on
 * every `move_token` but always lands zero steps there — a bug that dropped/merged/reordered
 * the recomputer's eager-logged followup entry after a move would NOT redden that golden.
 * This second, independent, minimal scenario (`describe` block below) closes that pin hole:
 * one `pc` mech and one HOSTILE `npc`, placed two cells apart (out of engagement range),
 * activate the `pc` and move it one cell — directly into footprint-adjacency with the `npc`.
 * That single `move_token` produces a real, landed `engagementRecomputer` step pair
 * (`status_add` Engaged on both sides), so its forward-log entry (`kind:
 * "spatial_engagement"`, tier `"resolution"`) is pinned immediately after the `move_token`
 * entry (tier `"manual"`) — both the byte-equal fixture compare AND an explicit sequence
 * assertion on `retainedLog()` check this. Driven via a scripted `move_token` COMMAND (not a
 * `request_move` intent) — the same idiom the first scenario's own mid-lock move uses, and
 * it avoids the Move-specific checkpoint-gather machinery this pin doesn't need to exercise.
 * No dice are scripted (`scriptedDiceSource([])`) — neither `activate_unit` on a status-free
 * mover nor `move_token` itself draws any.
 */
import { describe, expect, test } from "bun:test";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import goldenFixture from "./refereeForwardLogGolden.fixture.json";
import engagementGoldenFixture from "./refereeForwardLogGolden.engagement.fixture.json";

/** A fake socket that records every decoded message it's sent (mirrors `encounterRoom.test.ts`). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

/** The attacker: two Range-5 kinetic rifles, guaranteed-hit evasion for the fixed dice script. */
const attacker: Combatant = {
  id: "atk",
  kind: "mech",
  name: "Attacker",
  pos: { grid: "square", x: 0, y: 0 },
  base: {
    maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
    weapons: [
      { id: "w1", name: "Rifle A", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
      { id: "w2", name: "Rifle B", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
    ],
  },
  current: { hp: 20, heat: 0 },
  statuses: [],
};

/**
 * The barrage target: a 1-Structure NPC, HP tuned so the OPENER wounds (not kills) and the
 * CONTINUATION lands the kill — `tables.ts`'s `maxStructure === 1` streamlining fires on
 * the second shot (direct destroy, no extra table-check die). `kind: "npc"` deliberately
 * (not `"mech"`) — Brace (`reactionRegistry.ts`'s `eligible: ctx.target.kind === "mech"`)
 * is offered only to mech targets, and this golden wants the atomic no-prompt resolution
 * path, not the mid-resolve reaction round-trip (a DIFFERENT shape this golden doesn't
 * cover). `allegiance: "pc"` (not the RAW-typical `"npc"`) keeps it off the npc side's
 * activation pool — `sideOf` reads the frozen `allegiance`, independent of `kind` — so it
 * never flips `activeSide` and blocks the pc side's later activations.
 */
const defender: Combatant = {
  id: "def",
  kind: "npc",
  name: "Defender",
  pos: { grid: "square", x: 3, y: 0 },
  base: {
    maxHp: 5, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    maxStructure: 1, maxStress: 4, allegiance: "pc",
  },
  current: { hp: 5, heat: 0, structure: 1, stress: 4 },
  statuses: [],
};

/** Carries a `save_ends` Stunned status — its `activate_unit` fires the turn-start re-save. */
const saver: Combatant = {
  id: "sav",
  kind: "mech",
  name: "Saver",
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [{ name: "Stunned", expiry: { kind: "save_ends" } }],
};

/**
 * Carries `current.burn` (fires the end-of-turn ENGINEERING check on ITS OWN `end_turn`)
 * AND a `target_next_turn_end` status (fires `turn_ended`'s status-expiry rule
 * on that SAME `end_turn`) — one combatant exercises both halves of shape (c).
 */
const burner: Combatant = {
  id: "brn",
  kind: "mech",
  name: "Burner",
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, allegiance: "pc" },
  current: { hp: 20, heat: 0, structure: 4, stress: 4, burn: 3 },
  statuses: [{ name: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" } }],
};

/**
 * Drives the whole scripted fight over a fresh room and returns it. Every die the fight
 * draws is scripted up front, in EXACT draw order (see the inline commentary at each
 * consuming step) — `scriptedDiceSource` throws on under-scripting, so a reordered/added
 * draw anywhere in the room's real hook chain fails this test loudly rather than silently
 * drawing the wrong value.
 */
function driveFight(): EncounterRoom {
  const dice = [
    // (b) sav's activate_unit -> A6 save_ends re-save: d20=15, save+0 = 15 >= DC10 -> PASS, Stunned clears.
    15,
    // (a) barrage opener (w1 -> def): to-hit d20=15 (>= evasion 8, hits), damage 1d6=4 -> def hp 5 -> 1.
    15, 4,
    // (a) barrage continuation (w2 -> def, AFTER the mid-lock move): to-hit d20=15 (hits),
    // damage 1d6=4 -> def hp 1 -> -3 -> 0-HP fork -> 1-Structure streamlined destroy (no table-check die).
    15, 4,
    // (c) brn's end_turn -> A6 burn tick: ENGINEERING d20=1, save+0 = 1 < DC10 -> FAIL -> takes 3 burn (persists).
    1,
  ];
  const room = new EncounterRoom({ encounterId: "enc-referee-golden", initial: emptyEncounter("enc-referee-golden", "enc-referee-golden", "2d-square"), dice: scriptedDiceSource(dice) });
  const socket = new FakeSocket();
  const aid = room.join(socket, "gm");

  for (const c of [attacker, defender, saver, burner]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }

  // (b) sav's whole turn: activate (fires the save_ends re-save) then end (no burn/observers to fire).
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "sav" } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "sav" } });

  // (a) atk's turn: Barrage opener, a mid-lock move (post-move recompute), then the killing continuation.
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
  room.handle(aid, { type: "encounter_intent", intent: { type: "request_barrage", attacker: "atk", weapon: "w1", mounts: ["w1", "w2"], target: { kind: "unit", id: "def" }, accuracy: 0 } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
  room.handle(aid, { type: "encounter_intent", intent: { type: "request_barrage", attacker: "atk", weapon: "w2", target: { kind: "unit", id: "def" }, accuracy: 0 } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });

  // (c) brn's turn: activate (no-op — no save_ends), end (burn tick + the status-expiry turn-end observer).
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "brn" } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "brn" } });

  return room;
}

/**
 * Fields to strip before comparing/writing the golden — normalizes away anything
 * nondeterministic so the ONLY way this test reddens is a real change to the emitted
 * forward-log shape. `ForwardLogEntry` (types + tiers + ordering + step payloads + the
 * `actorId`/`kind`/`noBonus`/`baseEdit` breadcrumbs) carries no timestamp, random id, or
 * other volatile field — `retainedLog()` is already deterministic top to bottom given a
 * deterministic dice source — so this is currently the identity function. It stays here
 * (rather than snapshotting raw) as the single seam a future volatile field would
 * normalize through, so a later addition doesn't silently make this golden flaky.
 */
function normalize(log: unknown): unknown {
  return log;
}

describe("headless-referee-extraction 2.0 — forward-log snapshot golden", () => {
  test("a scripted Barrage-into-kill + save_ends activation + burn/turn-end-observer fight produces a byte-stable forward log", () => {
    const room = driveFight();
    const log = normalize(room.retainedLog());

    if (process.env.UPDATE_GOLDEN === "1") {
      Bun.write(
        new URL("./refereeForwardLogGolden.fixture.json", import.meta.url),
        JSON.stringify(log, null, 2) + "\n",
      );
      // The fixture is a static `import` (evaluated before this test ran), so it can't
      // reflect the write we just made in THIS process — re-run without UPDATE_GOLDEN to
      // verify the freshly-written fixture round-trips. Skip the comparison this pass.
      return;
    }

    expect(log).toEqual(goldenFixture);

    // Sanity: the fixture actually covers what this golden claims to cover (fails loudly,
    // not silently, if the fight's shape ever drifts out from under the dice script above).
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions.some((e) => e.kind === "barrage")).toBe(true); // (a) the barrage shots
    expect(room.state.combatants["def:wreck"]).toBeDefined(); // (a) destruction consequences
    expect(room.state.combatants["def"]!.pos).toBeNull(); // (a) unplaced on kill
    expect(resolutions.some((e) => e.steps.some((s) => (s as { op?: string }).op === "save"))).toBe(true); // (b)
    expect(room.state.combatants["sav"]!.statuses.some((s) => s.name === "Stunned")).toBe(false); // (b) cleared
    expect(room.state.combatants["brn"]!.current.hp).toBe(17); // (c) burn tick damage landed
    expect(room.state.combatants["brn"]!.statuses.some((s) => s.name === "Slowed")).toBe(false); // (c) turn-end observer fired
  });

  test("the forward log is deterministic across repeated runs of the SAME scripted fight", () => {
    const a = normalize(driveFight().retainedLog());
    const b = normalize(driveFight().retainedLog());
    expect(a).toEqual(b);
  });
});

// ── The engagement-recompute pin (see the header comment's "second scenario" section) ──

/** The mover: a plain pc mech, placed two cells from `foe` — out of engagement range. */
const engagementMover: Combatant = {
  id: "pc",
  kind: "mech",
  name: "Mover",
  pos: { grid: "square", x: 0, y: 0 },
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

/**
 * The HOSTILE bystander `engagementMover` moves adjacent to. `allegiance: "npc"` (unlike this
 * golden file's other `kind: "npc"` combatant, `defender`, which is deliberately `allegiance:
 * "pc"` to stay off the npc activation pool) — this one MUST be the opposing side, or
 * `isEngagedWith`'s `sideOf(ca) === sideOf(cb)` same-side exclusion makes the whole scenario
 * inert. Never activated (no turn needed to exercise the recompute).
 */
const engagementFoe: Combatant = {
  id: "npc",
  kind: "npc",
  name: "Foe",
  pos: { grid: "square", x: 2, y: 0 },
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 0, size: 1, attackBonus: 0, allegiance: "npc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

/**
 * Drives the minimal engagement-pin fight: add both combatants, activate the mover, then a
 * single `move_token` one cell to (1,0) — footprint-adjacent (Chebyshev distance 1) to `foe`
 * at (2,0), crossing it from out-of-range to engaged in one declared move. No `end_turn` —
 * nothing downstream of the move matters to this pin, so the script stops the instant the
 * recompute has fired (round start + one activation + one move). No dice are scripted:
 * activating a status-free mover draws none (mirrors the first scenario's `brn`/no-op
 * activate), and `move_token` never rolls.
 */
function driveEngagementFight(): EncounterRoom {
  const room = new EncounterRoom({
    encounterId: "enc-referee-golden-engagement",
    initial: emptyEncounter("enc-referee-golden-engagement", "enc-referee-golden-engagement", "2d-square"),
    dice: scriptedDiceSource([]),
  });
  const socket = new FakeSocket();
  const aid = room.join(socket, "gm");

  for (const c of [engagementMover, engagementFoe]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }

  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "pc" } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "pc", to: { grid: "square", x: 1, y: 0 } } });

  return room;
}

describe("headless-referee-extraction 2.0 — engagement-recompute pin (second, independent scenario)", () => {
  test("a move that crosses a pc into engagement range of a hostile npc produces move_token immediately followed by the landed engagementRecomputer entry", () => {
    const room = driveEngagementFight();
    const log = normalize(room.retainedLog());

    if (process.env.UPDATE_GOLDEN === "1") {
      Bun.write(
        new URL("./refereeForwardLogGolden.engagement.fixture.json", import.meta.url),
        JSON.stringify(log, null, 2) + "\n",
      );
      // Same caveat as the first scenario's UPDATE_GOLDEN branch: the fixture is a static
      // `import` evaluated before this test ran, so re-run without UPDATE_GOLDEN to verify
      // the freshly-written fixture round-trips.
      return;
    }

    expect(log).toEqual(engagementGoldenFixture);

    // The pin: the move_token entry is immediately followed by the landed spatial_engagement
    // recompute entry — not dropped, not merged into another entry, not reordered behind a
    // later one. This is the exact shape a broken extraction (drops/merges/reorders the
    // recomputer's eager-logged followup) would corrupt.
    const fullLog = room.retainedLog();
    const moveIndex = fullLog.findIndex((e) => e.tier === "manual" && e.kind === "move_token");
    expect(moveIndex).toBeGreaterThanOrEqual(0);
    expect(fullLog[moveIndex + 1]).toMatchObject({ tier: "resolution", kind: "spatial_engagement" });

    // Sanity: the fixture actually covers a REAL landed engagement recompute (not a
    // zero-step no-op like the first scenario's single-sided fight) — both combatants
    // gained the Engaged status.
    const engagementEntry = fullLog[moveIndex + 1]!;
    expect(engagementEntry.steps.length).toBeGreaterThan(0);
    expect(room.state.combatants["pc"]!.statuses.some((s) => s.name === "Engaged")).toBe(true);
    expect(room.state.combatants["npc"]!.statuses.some((s) => s.name === "Engaged")).toBe(true);
  });

  test("the engagement-pin forward log is deterministic across repeated runs", () => {
    const a = normalize(driveEngagementFight().retainedLog());
    const b = normalize(driveEngagementFight().retainedLog());
    expect(a).toEqual(b);
  });
});
