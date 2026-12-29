/**
 * Entry test — `npcf_ssc_flight_system_ace` (Ace, base System, Core p.295): "The Ace can fly
 * whenever they move or Boost." Mechanized like Winged: a turn-start Flying grant gated on the
 * can't-move statuses, plus a free LAND action. Flight itself is engine code keyed on the status.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, type Combatant, type StatusAddStep, type StatusRemoveStep } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveActivate,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_ssc_flight_system_ace";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

/** A REAL Ace (tier 1) off the purchased v3 fixture; SSC Flight System is a base System feature. */
function spawnRealAce(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const aceClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ace");
  if (!aceClass) throw new Error("npcc_ace not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "ace", npcClass: aceClass, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_ace: ${r.error}`);
  return r.value;
}

function turnStartAdds(ace: Combatant, overlay: LoadedOverlay): StatusAddStep[] {
  const fired = resolveLifecycleTrigger({ state: arena(ace), point: "turn_start", carriers: [ace.id], input: diceInputSource(scriptedDiceSource([])), overlay });
  return (fired?.steps ?? []).filter((s): s is StatusAddStep => s.op === "status_add");
}

describe("npcf_ssc_flight_system_ace — the Ace flies from its turn start", () => {
  test("reachability: a real Ace carries the System in equippedSystems (never npcFeatureEffectIds), and verifyEntryCarrier ACCEPTS it", () => {
    const ace = spawnRealAce();
    expect(ace.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(ace.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(ace), combatantId: "ace", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("turn start plants Flying on the Ace until removed", () => {
    const adds = turnStartAdds(spawnRealAce(), OVERLAY);
    expect(adds).toHaveLength(1);
    expect(adds[0]).toMatchObject({ target: "ace", status: "Flying", expiry: { kind: "until_removed" } });
  });

  test("a stunned Ace is not put in the air (can't-move gate)", () => {
    const ace = spawnRealAce();
    const stunned: Combatant = { ...ace, statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }] };
    expect(turnStartAdds(stunned, OVERLAY)).toHaveLength(0);
  });

  test("control: without the entry in the overlay, the Ace is never put in the air", () => {
    expect(turnStartAdds(spawnRealAce(), SEED_OVERLAY)).toHaveLength(0);
  });

  test("LAND (free) removes Flying from an airborne Ace", () => {
    const ace = spawnRealAce();
    const airborne: Combatant = { ...ace, statuses: [{ name: "Flying", expiry: { kind: "until_removed" } }] };
    const state = arena(airborne);
    const intent: RequestActivate = { type: "request_activate", actor: "ace", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps.some((s): s is StatusRemoveStep => s.op === "status_remove" && s.target === "ace" && s.status === "Flying")).toBe(true);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["ace"]!.statuses.map((s) => s.name)).not.toContain("Flying");
  });
});
