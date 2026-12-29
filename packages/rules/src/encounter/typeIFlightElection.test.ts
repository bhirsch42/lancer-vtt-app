/**
 * `ms_type_i_flight_system`'s election: a free `kind:"action"` clause (RAW prints no Protocol tag) that
 * stamps `Flying` on self until the start of its next turn (see the entry's doc comment and the
 * round-boundary describe at the end of this file). ALL real `spawnMech` over the real core compendium AND the
 * real shipped `packs/core-rulebook/sidecar`, merged the way `WorldRooms.boot` merges it
 * (mirrors `pilotGearVectorMove.test.ts` / `actionRegistryOverlayMint.test.ts` /
 * `tgAccurateRealSpawn.test.ts`) — never a hand-built `Combatant`, never a hand-built overlay
 * entry.
 *
 * **The provenance half, on traced evidence.** The trace (`effects/triggerBus.ts`'s
 * `Handler.carrierSource`,
 * `effects/loader.ts`'s `SYSTEM_VECTOR.walk`) shows a dynamic-caster comparison is not merely
 * unplumbed but structurally wrong for this clause: (1) this heat clause gathers via
 * `gatherSystemHandlers`/`SYSTEM_VECTOR`,
 * which its own doc says NEVER populates `Handler.carrierSource` — only a status-instance gather
 * (`gatherStatusHandlers`) does, so no amount of turn-family fire-path plumbing gives a
 * system-carried clause a `carrierSource` to compare against. (2) Even hypothetically threaded,
 * `has_status` with `source: "carrier"` compares against the CURRENT FIRING CLAUSE'S OWN CASTER — but both
 * Type-I's election and RBJJ's Boost-grant stamp `StatusInstance.source` as the SAME acting
 * combatant (a self-applied status; `interpret.ts`'s `selfId(ctx)`), so a dynamic-caster
 * comparison is vacuously true whenever the mech carries Flying at all, regardless of which
 * system granted it — that approach cannot discriminate this pair BY CONSTRUCTION, not by
 * missing plumbing. So the shipped design instead adds `AddStatusAtom.sourceOverride` (a literal
 * item-identity override, additive,
 * every other emitter unaffected) plus a new sibling predicate `has_status` with `source: { id }` (compares a
 * status instance's `source` against a LITERAL authored value, never a threaded context fact — no
 * `lint.ts` rule 4 change, since that rule governs only `has_status` with `source: "carrier"`). The election
 * clause now stamps `sourceOverride: "ms_type_i_flight_system"`; the heat clause now gates
 * `has_status(self, "Flying", source: { id: "ms_type_i_flight_system" })`. RBJJ's own grant clause was left
 * untouched — it still auto-stamps `source` to the acting combatant — so its Flying instance
 * reads `false` against the literal comparison. See `predicate.ts`'s `StatusSourceSpec` doc
 * and the entry module's doc comment
 * (`packs/core-rulebook/entries/systems/rapid-burst-jump-jet-system.ts`) for the full trace.
 *
 * Five things this file proves, in order:
 *   1. **The mint** — authoring the election clause ALONE (no registry change) makes a real,
 *      named, resolvable bar row appear via the enumerate-time union.
 *   2. **Scoping** — a mech that does NOT equip Type-I gets no such row.
 *   3. **The positive heat arm** — a real election → `move_token` → `end_turn` through
 *      `applyEncounter`, then the generalized `turn_end` trigger fire, lands Size+1 heat at the
 *      APPLIED STEP STREAM (not the status list) — plus the RAW-faithful negative that a mech
 *      which elects but never actually moves is grounded at `end_turn` (the shipped Fall-trigger-1
 *      logic) and pays no heat, and the ordinary negative that a mech which never elects pays none.
 *   4. **The two-command-tier gate proof — POSITIVE WITNESS FIRST.** A real spawnMech with Type-I
 *      elects, and the legality gate + resolution both genuinely succeed and produce a real,
 *      observable Flying status — not an absence assertion that would pass for the wrong reason.
 *      Then, honestly: a mech that NEVER carries Type-I Flight System can STILL successfully
 *      elect it via the raw `request_activate` wire command — `checkGrantedActionLegality` checks
 *      only Protocol-timing (not a Protocol since `protocol-ledger-raw-gaps` Phase 2) + a usage-frequency cap (none authored on this entry), never carrier
 *      possession, and `resolveActivate` resolves `intent.action` against the GLOBAL merged
 *      overlay, never the acting combatant's own `equippedSystems`. This is the same
 *      un-gated-`request_activate` class `pilotGearVectorMove.test.ts` records — recorded honestly
 *      rather than fabricated as a rejection. Mitigation: the scoped union means
 *      `enumerateActions` mints NO row for a carrier that doesn't equip the system, so no browser
 *      player — who only ever presses a rendered row — can reach this path; it is real but not
 *      table-reachable. The GM's own force-apply path (`apply_status`, unconstrained by design) is
 *      a separate command this work does not touch.
 *   5. **THE PROVENANCE DISCRIMINATING NEGATIVE — the phase itself.** A real mech equipping BOTH
 *      Type-I AND `ms_rapid_burst_jump_jet_system`, granted Flying via a real RBJJ Boost
 *      (`resolveActionTakenTrigger`, the SAME pure chokepoint `ms_rapid_burst_jump_jet_system`'s
 *      own entry test fires through — never a hand-stamped status), ends its turn WITHOUT taking
 *      Type-I's heat — even though Type-I is equipped and the mech genuinely carries Flying. The
 *      paired positive (the identical dual-equip mech, but electing TYPE-I instead of Boosting)
 *      still takes the heat, proving the fix doesn't collaterally break the true-positive case.
 *      Witnessed red under a bare `has_status(self,"Flying")` gate.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { enumerateActions } from "./actionRegistry";
import { checkGrantedActionLegality } from "./economy";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolveActionTakenTrigger, resolveActivate, resolveLifecycleTrigger } from "./resolve";
import { spawnMech } from "./spawn";
import { refereeCommand, type RefereeHookedCommand } from "./referee/refereeCommand";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on
// purpose: the roster lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate
// and still throws whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT
// loader per-entry, via `partitionSidecarContent`, so this file's use is unaffected.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const TYPE_I = "ms_type_i_flight_system";
const TYPE_I_ELECT = `${TYPE_I}:0`;
const RBJJ = "ms_rapid_burst_jump_jet_system"; // the provenance discriminating negative's other flight source
const CAMO = "ms_active_camouflage"; // an unrelated real system, for the scoping negative

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors the siblings named above) ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** A real level-2 GMS Everest pilot equipping exactly `systems` — mirrors `actionRegistryOverlayMint.test.ts`'s `mechPilot`. */
function mechPilot(id: string, systems: string[]): PilotData {
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

describe("Phase 4.2 mint — authoring the election clause alone mints a real bar row (a second real carrier for Phase 4.1's union)", () => {
  test("a real Type-I-equipped mech shows the row with NO freeze/registry change: real name, Free cost, resolvable", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    // The freeze mints NOTHING for it — same shape as Custom Paint Job: the entry carries
    // neither `actions[]` nor `deployables[]` (verified against reference/lancer-data/lib/systems.json).
    expect(grantedAffordanceKeys(r.value.base.affordances) ?? []).not.toContain(TYPE_I_ELECT);
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    const row = rows.find((row) => row.id === TYPE_I_ELECT);
    expect(row).toBeDefined();
    expect(row?.name).toBe("Type-I Flight System");
    expect(row?.cost).toBe("Free");
    expect(row?.route).toBe("activate");
    expect(row?.resolvable).toBe(true);
    expect(row?.category).toBe("GRANTED");
  });
});

describe("the election is Free, not a Protocol (`protocol-ledger-raw-gaps` 2.4): electing mid-turn is accepted", () => {
  test("after a point-costing action this turn, the election still passes the legality gate — a Protocol's start-of-turn gate would refuse it", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    let s = activatedArena(r.value);
    expect(checkGrantedActionLegality({ state: s, actor: "m1", action: TYPE_I_ELECT, overlay: MERGED })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(checkGrantedActionLegality({ state: s, actor: "m1", action: TYPE_I_ELECT, overlay: MERGED })).toEqual({ ok: true, value: undefined });
  });
});

describe("Phase 4.2 scoping — a mech that does NOT equip Type-I gets no such row", () => {
  test("a mech equipping a different system (Active Camouflage) shows no Type-I row at all", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [CAMO]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    expect(rows.filter((row) => row.id === TYPE_I_ELECT)).toEqual([]);
  });
});

/** A fresh 2D-square arena seeded with one real-spawned, positioned combatant, activated. */
function activatedArena(combatant: Combatant) {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...combatant, pos: squareCell(0, 0) } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: combatant.id })).state;
  return s;
}

describe("Phase 4.2 positive heat arm — real election → move_token → end_turn through applyEncounter, heat at the APPLIED STEP STREAM", () => {
  test("a real Type-I-equipped mech elects, moves, ends its turn, and the turn_end trigger fires Size+1 heat", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.size).toBe(1); // pins the expected heat magnitude (size + 1 = 2) below.
    let s = activatedArena(r.value);

    // The election: the real request_activate → checkGrantedActionLegality → resolveActivate
    // pipeline, applied through applyEncounter — not a hand-built status.
    expect(checkGrantedActionLegality({ state: s, actor: "m1", action: TYPE_I_ELECT, overlay: MERGED }).ok).toBe(true);
    const election = resolveActivate({ state: s, intent: { type: "request_activate", actor: "m1", action: TYPE_I_ELECT }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: MERGED } });
    if (election.kind !== "resolved") throw new Error(`expected the election to resolve, got ${election.kind}`);
    expect(election.steps).toEqual([{ op: "status_add", target: "m1", status: "Flying", expiry: { kind: "turn", edge: "start", who: "target" }, appliedTurn: 1, source: TYPE_I }]);
    s = unwrap(applyEncounter(s, election.command)).state;
    expect(s.combatants.m1?.statuses).toEqual([{ name: "Flying", expiry: { kind: "turn", edge: "start", who: "target" }, appliedTurn: 1, source: TYPE_I }]);

    // move_token: real movement, so end_turn's Fall-trigger-1 grounding does NOT strip Flying
    // (the move's path cost lands on the spend counter, so `spentMove(budget) !== 0` and
    // "moved nothing" is false).
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(2, 0) })).state;

    // end_turn (the plain reducer command) — Flying survives because real movement happened.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "m1" })).state;
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    // The generalized turn_end trigger fire — the SAME real seam the entry's entry test
    // fires through, now reached via a real election/move/end_turn chain instead of a hand-built
    // Flying fixture. Attaches at the APPLIED STEP STREAM.
    const fired = resolveLifecycleTrigger({ state: s, point: "turn_end", carriers: ["m1"], input: diceInputSource(scriptedDiceSource([])), overlay: MERGED });
    if (!fired) throw new Error("expected turn_end to fire heat");
    expect(fired.steps).toContainEqual({ op: "heat_delta", target: "m1", delta: 2 }); // Size 1 + 1.
    const applied = unwrap(applyEncounter(s, fired.command));
    expect(applied.state.combatants.m1?.current.heat).toBe(2);
  });

  test("discriminating negative: the SAME mech, having elected, but never actually moving — grounds at end_turn (Fall-trigger-1) and pays NO heat, RAW-faithful (\"in which you fly this way\")", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    let s = activatedArena(r.value);
    const election = resolveActivate({ state: s, intent: { type: "request_activate", actor: "m1", action: TYPE_I_ELECT }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: MERGED } });
    if (election.kind !== "resolved") throw new Error(`expected the election to resolve, got ${election.kind}`);
    s = unwrap(applyEncounter(s, election.command)).state;

    // NO move_token this time — the whole move budget stays untouched.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "m1" })).state;
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(false); // grounded.

    const fired = resolveLifecycleTrigger({ state: s, point: "turn_end", carriers: ["m1"], input: diceInputSource(scriptedDiceSource([])), overlay: MERGED });
    expect(fired === null || fired.steps.every((step) => step.op !== "heat_delta")).toBe(true);
  });

  test("discriminating negative: a real Type-I-equipped mech that never elects at all takes no heat at turn_end", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    let s = activatedArena(r.value);
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(2, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "m1" })).state;
    const fired = resolveLifecycleTrigger({ state: s, point: "turn_end", carriers: ["m1"], input: diceInputSource(scriptedDiceSource([])), overlay: MERGED });
    expect(fired === null || fired.steps.every((step) => step.op !== "heat_delta")).toBe(true);
  });
});

describe("Phase 4.2 two-command-tier gate proof — POSITIVE WITNESS FIRST, then an honest (not fabricated) result", () => {
  test("POSITIVE WITNESS: a real Type-I-equipped mech's election genuinely succeeds through the real gate + resolve pipeline", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    const s = activatedArena(r.value);
    expect(checkGrantedActionLegality({ state: s, actor: "m1", action: TYPE_I_ELECT, overlay: MERGED })).toEqual({ ok: true, value: undefined });
    const election = resolveActivate({ state: s, intent: { type: "request_activate", actor: "m1", action: TYPE_I_ELECT }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: MERGED } });
    if (election.kind !== "resolved") throw new Error(`expected resolved, got ${election.kind}`);
    expect(election.steps).toEqual([{ op: "status_add", target: "m1", status: "Flying", expiry: { kind: "turn", edge: "start", who: "target" }, appliedTurn: 1, source: TYPE_I }]);
  });

  test("HONEST NEGATIVE RESULT (not a rejection): a real mech that NEVER carries Type-I Flight System can STILL elect it via request_activate and gain real Flying — FALSIFIED PREMISE, same class pilotGearVectorMove.test.ts already recorded for request_activate generally", () => {
    const r = spawnMech({ combatantId: "m2", pilotData: mechPilot("p2", []), mechIdx: 0, compendium }); // systems: [] — never took Type-I.
    if (!r.ok) throw new Error("spawn failed");
    // Mitigation, proven directly: the row never mints for this carrier — no browser player can
    // press a button that doesn't exist. The equippedSystems-scoped union holds.
    const rows = enumerateActions({ combatant: r.value, compendium, overlay: MERGED });
    expect(rows.filter((row) => row.id === TYPE_I_ELECT)).toEqual([]);

    // But the raw wire command carries no carrier-ownership check anywhere in the pipeline —
    // checkGrantedActionLegality checks only Protocol-timing + a usage-frequency cap (neither
    // authored on this entry), and resolveActivate resolves the action id against the GLOBAL
    // merged overlay, never this combatant's own base.equippedSystems.
    const s = activatedArena(r.value);
    expect(checkGrantedActionLegality({ state: s, actor: "m2", action: TYPE_I_ELECT, overlay: MERGED })).toEqual({ ok: true, value: undefined });
    const election = resolveActivate({ state: s, intent: { type: "request_activate", actor: "m2", action: TYPE_I_ELECT }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: MERGED } });
    if (election.kind !== "resolved") throw new Error(`expected resolved, got ${election.kind}`);
    expect(election.steps).toEqual([{ op: "status_add", target: "m2", status: "Flying", expiry: { kind: "turn", edge: "start", who: "target" }, appliedTurn: 1, source: TYPE_I }]);
  });
});

describe("Phase 4.2 PROVENANCE — the RBJJ discriminating negative this fix exists for", () => {
  test("PAIRED POSITIVE: a real mech equipping BOTH Type-I and RBJJ, electing TYPE-I and moving, still takes Type-I's heat", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I, RBJJ]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    expect(r.value.base.size).toBe(1);
    let s = activatedArena(r.value);

    const election = resolveActivate({ state: s, intent: { type: "request_activate", actor: "m1", action: TYPE_I_ELECT }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: MERGED } });
    if (election.kind !== "resolved") throw new Error(`expected the election to resolve, got ${election.kind}`);
    s = unwrap(applyEncounter(s, election.command)).state;
    expect(s.combatants.m1?.statuses).toEqual([{ name: "Flying", expiry: { kind: "turn", edge: "start", who: "target" }, appliedTurn: 1, source: TYPE_I }]);

    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(2, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "m1" })).state;
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    const fired = resolveLifecycleTrigger({ state: s, point: "turn_end", carriers: ["m1"], input: diceInputSource(scriptedDiceSource([])), overlay: MERGED });
    if (!fired) throw new Error("expected turn_end to fire heat");
    expect(fired.steps).toContainEqual({ op: "heat_delta", target: "m1", delta: 2 }); // Size 1 + 1.
  });

  test("THE DISCRIMINATING NEGATIVE: the SAME dual-equip mech, granted Flying via a REAL RBJJ Boost (never Type-I's election), takes NO Type-I heat at turn_end", () => {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I, RBJJ]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    let s = activatedArena(r.value);

    // The REAL RBJJ chokepoint — the same pure function `ms_rapid_burst_jump_jet_system`'s own
    // entry test fires through (`resolveActionTakenTrigger`), never a hand-stamped status. RBJJ's own
    // clause carries no `sourceOverride`, so the granted instance auto-stamps `source` to the
    // acting combatant itself — exactly like a real Boost would.
    const boost = resolveActionTakenTrigger({ state: s, carrierId: "m1", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay: MERGED, choices: { "optIn:rapid_burst_jump_jet_fly": "true" } });
    if (!boost) throw new Error("expected RBJJ's on_action_taken(boost) clause to fire");
    expect(boost.steps).toEqual([{ op: "status_add", target: "m1", status: "Flying", expiry: { kind: "movement" }, source: "m1" }]);
    s = unwrap(applyEncounter(s, boost.command)).state;
    // Positive witness FIRST — establishes the window: the mech genuinely carries Flying, sourced
    // to itself (an RBJJ-shaped grant), before the absence assertion below means anything.
    expect(s.combatants.m1?.statuses).toEqual([{ name: "Flying", expiry: { kind: "movement" }, source: "m1" }]);

    // Real movement, so end_turn's Fall-trigger-1 grounding does not strip Flying before turn_end
    // fires. These are bare reducer applies, so the referee's movement-end expiry doesn't run either.
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(2, 0) })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "m1" })).state;
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    // Type-I is EQUIPPED (base.equippedSystems carries it — SYSTEM_VECTOR gathers its heat clause
    // unconditionally) and the mech genuinely carries Flying — under a bare
    // `has_status(self,"Flying")` gate this would incorrectly charge heat. The literal
    // `has_status` with `source: { id }` gate must refuse: this instance's `source` is "m1", not
    // "ms_type_i_flight_system".
    const fired = resolveLifecycleTrigger({ state: s, point: "turn_end", carriers: ["m1"], input: diceInputSource(scriptedDiceSource([])), overlay: MERGED });
    expect(fired === null || fired.steps.every((step) => step.op !== "heat_delta")).toBe(true);
  });
});

/**
 * **Every turn you fly costs heat** (RAW p.121: "you take SIZE +1 Heat at the end of any of your
 * turns in which you fly this way"), driven through the referee's real turn chains
 * (`refereeCommand`: `activate_unit`, `move_token`, `end_turn`, `end_round`), not a hand-fired
 * `turn_end`.
 *
 * The defect: the election's Flying lasted until the end of the carrier's NEXT turn (the
 * first-turn punt in `durationBus.ts` skips the turn it was applied on), and `driveEndTurn`
 * expires turn-end statuses before `turn_end` fires. So in round 2 the mech still carried the
 * election's Flying, flew without re-electing, and the heat clause never saw it.
 *
 * The fix: the election lasts until the START of the carrier's next turn. Flying still covers
 * the enemy turns in between (Ace's Acrobatics needs it there); on its own next turn the mech
 * re-elects to fly again, and pays again.
 *
 * **Red witness (measured).** Restoring `until: turnEnd("target")` on the election reddens the
 * round-2 test at `expect(flyingAtMove).toBe(false)`.
 */
describe("Type-I heat on every turn flown — the real referee chain across a round boundary", () => {
  const CTX = { actorId: "gm", dice: scriptedDiceSource([]), overlay: MERGED };
  const npc: Combatant = {
    id: "n1",
    kind: "npc",
    name: "n1",
    base: { allegiance: "npc", maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1 },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: squareCell(0, 6),
  };
  const refereed = (s: EncounterState, command: RefereeHookedCommand): EncounterState => {
    const plan = refereeCommand(s, command, CTX);
    if (plan.rejection) throw new Error(`${command.type} rejected: ${plan.rejection.message}`);
    return plan.finalState;
  };
  const elect = (s: EncounterState): EncounterState => {
    const election = resolveActivate({ state: s, intent: { type: "request_activate", actor: "m1", action: TYPE_I_ELECT }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: MERGED } });
    if (election.kind !== "resolved") throw new Error(`expected the election to resolve, got ${election.kind}`);
    return unwrap(applyEncounter(s, election.command)).state;
  };
  const flying = (s: EncounterState) => s.combatants.m1!.statuses.some((st) => st.name === "Flying");
  const heat = (s: EncounterState) => s.combatants.m1!.current.heat;

  /** Round 1: elect, fly two spaces, end the turn; then the NPC's turn and the round boundary; then m1's round-2 turn opens. */
  function throughRoundOne(): EncounterState {
    const r = spawnMech({ combatantId: "m1", pilotData: mechPilot("p1", [TYPE_I]), mechIdx: 0, compendium });
    if (!r.ok) throw new Error("spawn failed");
    let s = emptyEncounter("enc", "Arena", "2d-square");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: { ...r.value, pos: squareCell(0, 0) } })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc })).state;
    s = refereed(s, { type: "activate_unit", actorId: "gm", combatantId: "m1" });
    s = elect(s);
    s = refereed(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(2, 0) });
    s = refereed(s, { type: "end_turn", actorId: "gm", combatantId: "m1" });
    expect(heat(s)).toBe(2); // round 1's flight paid: Size 1 + 1.
    // Still airborne through the enemy's turn — Ace's Acrobatics reads Flying here.
    s = refereed(s, { type: "activate_unit", actorId: "gm", combatantId: "n1" });
    expect(flying(s)).toBe(true);
    s = refereed(s, { type: "end_turn", actorId: "gm", combatantId: "n1" });
    s = refereed(s, { type: "end_round", actorId: "gm" });
    return refereed(s, { type: "activate_unit", actorId: "gm", combatantId: "m1" });
  }

  test("round 2, moving WITHOUT re-electing: the mech is not flying, so the move is ground movement and costs no heat", () => {
    let s = throughRoundOne();
    const flyingAtMove = flying(s);
    s = refereed(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(4, 0) });
    s = refereed(s, { type: "end_turn", actorId: "gm", combatantId: "m1" });
    expect(flyingAtMove).toBe(false);
    expect(heat(s)).toBe(2);
  });

  test("round 2, re-electing and moving: the second flown turn pays Size+1 again", () => {
    let s = throughRoundOne();
    s = elect(s);
    s = refereed(s, { type: "move_token", actorId: "gm", combatantId: "m1", to: squareCell(4, 0) });
    s = refereed(s, { type: "end_turn", actorId: "gm", combatantId: "m1" });
    expect(heat(s)).toBe(4);
  });
});
