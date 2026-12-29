/**
 * Entry test — `npcf_lead_the_charge_ultra` (Ultra template, optional Reaction, Unlimited). RAW:
 * "Trigger: A hostile character in line of sight moves. Effect: [rules text omitted]
 * ."
 *
 * Drives the real carrier: a REAL tier-1 Assault with the Ultra template and Lead The Charge
 * picked, off the purchased v3 fixture, watching a hostile mech's `request_move` through
 * `refereeMove`. The window and the Boost are Rapid Response's (`rapid-response.test.ts` covers
 * them in depth); this pins what differs: the template carrier and the unlimited named cap.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, sideOf, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { MOVE_CHECKPOINT_CONSUMERS, REACTION_BOOST_STATUS, refereeMove, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type LoadedOverlay, type NpcClassBlock, type RefereePlan } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_lead_the_charge_ultra";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

/** A REAL tier-1 Ultra Assault at (0,0); `pick: false` leaves Lead The Charge unpicked. */
function ultra(pick = true): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_assault")!;
  const r = spawnNpc({ combatantId: "ultra", npcClass, tier: 1, compendium: new Compendium([pack]), templateIds: ["npct_ultra"], ...(pick ? { optionalFeatureIds: [ENTITY_ID] } : {}) });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

function pc(): Combatant {
  return {
    id: "pc",
    kind: "mech",
    name: "pc",
    pos: squareCell(5, 0),
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = { ...s, activation: { ...s.activation, activeSide: sideOf(s.combatants["pc"]!) } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "pc" })).state;
}

const move = (state: EncounterState, to: Cell, choices?: Record<string, string>): RefereePlan =>
  refereeMove(state, { type: "request_move", combatantId: "pc", to, ...(choices ? { choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: MOVE_CHECKPOINT_CONSUMERS });

describe("npcf_lead_the_charge_ultra — a hostile in sight moves, the Ultra may Boost, any number of times", () => {
  test("reachability: the Ultra template's optional pick lands in npcFeatureEffectIds and verifyEntryCarrier accepts it", () => {
    const u = ultra();
    expect(u.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(u, pc()), combatantId: "ultra", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("OFFERED to the Ultra; Use plants the Reaction Boost and spends the round's reaction slot", () => {
    const state = arena(ultra(), pc());
    const halted = move(state, squareCell(5, 3));
    expect(halted.needsDecision).toMatchObject({ who: "ultra", title: "Lead The Charge" });
    const plan = move(state, squareCell(5, 3), { [halted.needsDecision!.promptId]: "use" });
    expect(plan.finalState.combatants["ultra"]!.statuses.map((s) => s.name)).toContain(REACTION_BOOST_STATUS);
    expect(plan.finalState.activation.reactionSlot["ultra"]).toBe(0);
  });

  test("UNLIMITED: with its reaction slot open again (an Ultra's next activation), it is offered again the same round", () => {
    const state = arena(ultra(), pc());
    const offer = move(state, squareCell(5, 3)).needsDecision!.promptId;
    const used = move(state, squareCell(5, 3), { [offer]: "use" }).finalState;
    // The marker spent by staying put, and the slot refreshed as a new activation would.
    const ultraNow = used.combatants["ultra"]!;
    const fresh: EncounterState = {
      ...used,
      combatants: { ...used.combatants, ultra: { ...ultraNow, statuses: ultraNow.statuses.filter((s) => s.name !== REACTION_BOOST_STATUS) } },
      activation: { ...used.activation, reactionSlot: { ...used.activation.reactionSlot, ultra: 1 } },
    };
    expect(fresh.activation.reactionUses["ultra"]?.[ENTITY_ID]).toBe(1);
    expect(move(fresh, squareCell(6, 3)).needsDecision).toMatchObject({ who: "ultra", title: "Lead The Charge" });
  });

  test("control: unpicked, never offered", () => {
    expect(move(arena(ultra(false), pc()), squareCell(5, 3)).needsDecision).toBeUndefined();
  });
});
