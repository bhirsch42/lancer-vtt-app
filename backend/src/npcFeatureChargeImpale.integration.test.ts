/**
 * Charge and Impale (`npcf_charge_cataphract`/`npcf_impale_cataphract`, `npc-features-fielded-
 * roster` Phase 6) — proven through a REAL `EncounterRoom`, real spawned Cataphracts off the
 * purchased v3 fixture, and the SHIPPED sidecar entries (read off disk through the real
 * `parseOverlayEntry` gate, mirroring `barrageDirectionRoundtrip.integration.test.ts`'s
 * `shippedEntry` helper) — never a hand-copied twin.
 *
 * Scope: the interactive direction-prompt round trip through the room (needs_decision →
 * `encounter_prompt` → the client re-submits the ECHOED intent with `toward` answered →
 * resolves), which is what a real table's `answer --toward <cell>` drives. The recharge GATE
 * mechanism itself (discharge on activation, reject a same-turn re-activation, clear on a
 * scripted start-of-turn recharge roll) is already proven generically at
 * `npcGrantedActionRecharge.integration.test.ts` through Impale's own real feature id (with a
 * test-local `effect:[]` overlay clause standing in for the not-yet-authored body) — that file
 * is kept UNCHANGED as the engine-tock pin (mirroring Trample's Phase 5.2 precedent); this file
 * SUPPLEMENTS it with the real, shipped clause bodies.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, type Combatant } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

/** Load a REAL shipped overlay entry through the REAL `parseOverlayEntry` gate. */
function shippedEntry(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${id}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const CHARGE_ID = "npcf_charge_cataphract";
const IMPALE_ID = "npcf_impale_cataphract";
const CHARGE = shippedEntry(CHARGE_ID);
const IMPALE = shippedEntry(IMPALE_ID);
const OVERLAY = { ...SEED_OVERLAY, [CHARGE.id]: CHARGE, [IMPALE.id]: IMPALE };

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Cataphract (tier 1) off the purchased v3 fixture, at `pos`, with Charge optionally fielded. */
function realCataphract(id: string, pos: Combatant["pos"], opts: { charge?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: id, npcClass: cataphractClass, tier: 1, compendium, ...(opts.charge ? { optionalFeatureIds: [CHARGE_ID] } : {}) });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return { ...r.value, pos };
}

/** A bare player mech, for Impale's endpoint-adjacency force_save. */
function playerMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id, kind: "mech", name: id, pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [] },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

describe("Charge and Impale — the real interactive direction-prompt round trip through a real room", () => {
  test("Charge (npcf_charge_cataphract:0): activate → encounter_prompt(direction) → answer --toward → the full Speed walk (no Disengaged) + a free-Skirmish earmark, all broadcast in one resolution", () => {
    const boss = realCataphract("boss-prince", squareCell(0, 0), { charge: true });
    const room = new EncounterRoom({ encounterId: "enc-charge", initial: emptyEncounter("enc-charge", "enc-charge", "2d-square"), dice: scriptedDiceSource([]), overlay: OVERLAY });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: boss } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "boss-prince" } });

    // leg 1: unanswered — halts on a direction prompt naming the mover.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "boss-prince", action: `${CHARGE_ID}:0` } });
    const prompt = gm.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.who).toBe("boss-prince");
    expect(prompt!.prompt.answerKind).toBe("direction");
    expect(room.state.combatants["boss-prince"]!.pos).toEqual(squareCell(0, 0));

    // leg 2: answer with the far heading — re-submit the ECHOED intent with `toward` recorded.
    const echoed = prompt!.prompt.intent;
    if (echoed.type !== "request_activate") throw new Error(`expected the echoed intent to be request_activate, got ${echoed.type}`);
    room.handle(gmId, { type: "encounter_intent", intent: { ...echoed, toward: squareCell(20, 0) } });

    const change = gm.last("encounter_change")!;
    expect(change.resolution).toBeDefined();
    const ops = (change.resolution!.steps as { op: string }[]).map((x) => x.op);
    expect(ops).toEqual(["forced_move", "resource_delta", "discharge_set"]);
    expect(room.state.combatants["boss-prince"]!.pos).toEqual(squareCell(8, 0)); // full Speed 8
    expect(room.state.combatants["boss-prince"]!.statuses.map((s) => s.name)).not.toContain("Disengaged");
    expect(room.state.combatants["boss-prince"]!.current.resources?.["free_action_use:skirmish"]).toBe(1);
    expect(room.state.combatants["boss-prince"]!.current.affordanceState).toEqual({ [`${CHARGE_ID}:0`]: { discharged: true } });

    // A second activation the SAME turn is REJECTED — but by a DIFFERENT, more specific wall
    // than Phase 3.1's Recharge gate: a granted action's own generic "once per turn" usage cap
    // (the budget system's `actionUses`, orthogonal to `tg_recharge`) fires FIRST, before the
    // Recharge check is ever reached. Both walls are real and correctly stacked — the Recharge
    // gate's own round-trip (discharge → same-turn reject → clears on a scripted start-of-turn
    // roll) is proven generically at `npcGrantedActionRecharge.integration.test.ts`; this
    // assertion documents the wall this SPECIFIC real-room path actually hits first.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "boss-prince", action: `${CHARGE_ID}:0`, toward: squareCell(0, 0) } });
    const rej = gm.last("encounter_command_rejected");
    expect(rej?.reason).toContain("already used this action this turn");
  });

  test("Impale (npcf_impale_cataphract:0): activate → encounter_prompt(direction) → answer --toward → the mover walks to the ACTUAL endpoint, force-saves (Hull, +1 Difficulty) the adjacent player mech, and Grapples BOTH sides on a fail — all in one round trip, no second prompt (one candidate — the pick auto-resolves)", () => {
    const boss = realCataphract("boss-prince", squareCell(0, 0));
    const alice = playerMech("alice", squareCell(9, 0)); // adjacent to the (8,0) endpoint
    const room = new EncounterRoom({
      encounterId: "enc-impale",
      initial: emptyEncounter("enc-impale", "enc-impale", "2d-square"),
      // d20=5, difficulty d6=6 -> total -1 vs the Cataphract's own saveTarget (12) -> fail.
      dice: scriptedDiceSource([5, 6]),
      overlay: OVERLAY,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [boss, alice]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "boss-prince" } });

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "boss-prince", action: `${IMPALE_ID}:0` } });
    const prompt = gm.last("encounter_prompt")!;
    expect(prompt.prompt.answerKind).toBe("direction");
    const echoed = prompt.prompt.intent;
    if (echoed.type !== "request_activate") throw new Error(`expected request_activate, got ${echoed.type}`);

    room.handle(gmId, { type: "encounter_intent", intent: { ...echoed, toward: squareCell(8, 0) } });
    // No second prompt — `choose_from_area` finds exactly one candidate (Alice, the only
    // character adjacent to/passed-through by the endpoint) and auto-resolves the pick without
    // asking; the endpoint-adjacency force_save then resolves deterministically off the move's
    // own resolved endpoint, in the SAME activation, without a further round trip.
    expect(gm.received.filter((m) => m.type === "encounter_prompt")).toHaveLength(1);

    // The PRIMARY `apply_resolved` broadcast carries `resolution`; a LATER, non-primary
    // referee-plan entry (a post-move engagement recompute, since the move places the
    // Cataphract adjacent to Alice) broadcasts its OWN plain `encounter_change` with no
    // `resolution` field (`pack-authoring.md`'s "a non-primary referee-plan entry never
    // reaches `resolution.steps`" gotcha) — `.last("encounter_change")` would find THAT one
    // instead. Find the one that actually carries the resolution.
    const change = [...gm.received].reverse().find((m) => m.type === "encounter_change" && m.resolution !== undefined) as Extract<EncounterServerMessage, { type: "encounter_change" }>;
    expect(change).toBeDefined();
    const ops = (change.resolution!.steps as { op: string }[]).map((x) => x.op);
    // Two `status_add` steps (Grappled on Alice, Grappled on the Cataphract — 15.2's mutual
    // bind, RAW Core p.69) and no `forced_move` for the pull: Alice is ALREADY adjacent to the
    // Cataphract's landing cell, so `place_adjacent` claims the pull but emits no step ("already
    // adjacent — stays put").
    expect(ops).toEqual(["forced_move", "save", "status_add", "status_add", "discharge_set"]);
    expect(room.state.combatants["boss-prince"]!.pos).toEqual(squareCell(8, 0));
    expect(room.state.combatants["alice"]!.pos).toEqual(squareCell(9, 0)); // already adjacent — place_adjacent is a no-op
    // Alice also picks up "Engaged" from the post-move recompute (the Cataphract landed
    // adjacent to her) — a real, independent consequence of the move, not this entry's own
    // clause; assert Grappled's presence and shape rather than the whole array.
    expect(room.state.combatants["alice"]!.statuses).toContainEqual({ name: "Grappled", expiry: { kind: "until_removed" }, source: "boss-prince", partner: "boss-prince" });
    // The MUTUAL half: the Cataphract itself is also Grappled (partner: Alice) — the engine's
    // drag/no-Boost/no-reaction machinery reads each party's OWN instance, so a one-sided grant
    // would leave the Cataphract free to Boost/react and never able to drag its catch.
    expect(room.state.combatants["boss-prince"]!.statuses).toContainEqual({ name: "Grappled", expiry: { kind: "until_removed" }, source: "boss-prince", partner: "alice" });
    expect(room.state.combatants["boss-prince"]!.current.affordanceState).toEqual({ [`${IMPALE_ID}:0`]: { discharged: true } });
  });
});
