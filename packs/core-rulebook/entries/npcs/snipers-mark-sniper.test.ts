/**
 * Entry test — `npcf_snipers_mark_sniper` (Sniper, System, Full Action), Core p.309.
 *
 * RAW: "[rules text omitted]. … [rules text omitted]
 *
 * ." This entry authors ONLY the grant + the transfer; everything the mark then DOES
 * (the structure substitution, the cover/Prone exemptions, the free Drop Prone) lives on the
 * `"Sniper's Mark"` STATUS entry and is proven by its own colocated entry test. Range 25 and line of
 * sight are engine-gated at the backend gate ladder (see the entry module's doc comment).
 *
 * Everything here is real: a Sniper spawned off the purchased v3 fixture, the SHIPPED sidecar
 * entry (`loadEntry`), and a real `resolveActivate`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant, EncounterState, StatusAddStep, StatusRemoveStep } from "@lancer-vtt/domain";
import { applyEncounter, grantedAffordanceKeys, squareCell } from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_snipers_mark_sniper";
const MARK_STATUS = "Sniper's Mark";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Sniper (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealSniper(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const sniperClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper");
  if (!sniperClass) throw new Error("npcc_sniper not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: sniperClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_sniper: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** Activate Sniper's Mark against `target`, through the real `resolveActivate` and the shipped clause. */
function mark(state: EncounterState, overlay: Record<string, OverlayEntry>, target: string): Resolved {
  const intent: RequestActivate = { type: "request_activate", actor: "sniper", action: ENTITY_ID, target };
  return resolvedOrThrow(
    resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
  );
}

describe("npcf_snipers_mark_sniper — the Full action plants the mark, and a second use transfers it", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a Full action that clears its own prior mark, then plants a new one", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [
            { op: "remove_status_from_source", status: MARK_STATUS },
            { op: "add_status", status: MARK_STATUS, target: "target", until: { kind: "until_removed" } },
          ],
        },
      ],
    });
  });

  test("reachability: a real Sniper carries the feature in base.equippedSystems (System-typed — never npcFeatureEffectIds, the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const sniper = spawnRealSniper("sniper");
    expect(sniper.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(sniper.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    // The composite id the granted row enumerates under — `gatherActions`' bare-id fallback is
    // what binds `npcf_snipers_mark_sniper:0` to this entry's clause index 0.
    expect(grantedAffordanceKeys(sniper.base.affordances)).toContain(`${ENTITY_ID}:0`);
    const verdict = verifyEntryCarrier({ state: arena(sniper), combatantId: "sniper", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a real activation plants the mark on the named target, sourced to the Sniper, with no expiry", () => {
    const sniper = spawnRealSniper("sniper");
    const a = combatant("markA", { pos: squareCell(5, 0) });
    const state = arena(sniper, a);
    expect(state.combatants.markA!.statuses).toEqual([]); // negative control: nothing before activation

    const r = mark(state, overlay, "markA");
    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toHaveLength(1);
    expect(adds[0]!.status).toBe(MARK_STATUS);
    expect(adds[0]!.target).toBe("markA");
    expect(adds[0]!.expiry).toEqual({ kind: "until_removed" });
    // Nothing to clear on a first mark — `remove_status_from_source` finds no live instance.
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    const inst = applied.combatants.markA!.statuses.find((s) => s.name === MARK_STATUS);
    expect(inst).toBeDefined();
    expect(inst!.source).toBe("sniper"); // auto-derived from the acting combatant — what a source-scoped transfer scans on
    expect(applied.combatants.sniper!.statuses).toEqual([]); // the mark rides the TARGET, never the Sniper
  });

  test("TRANSFER: marking a second character removes the first character's mark in the same resolution", () => {
    const sniper = spawnRealSniper("sniper");
    const a = combatant("markA", { pos: squareCell(5, 0) });
    const b = combatant("markB", { pos: squareCell(0, 5) });
    let state = arena(sniper, a, b);

    state = unwrap(applyEncounter(state, mark(state, overlay, "markA").command)).state;
    expect(state.combatants.markA!.statuses.map((s) => s.name)).toEqual([MARK_STATUS]);

    const r = mark(state, overlay, "markB");
    const removes = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes).toHaveLength(1);
    expect(removes[0]!.target).toBe("markA"); // the CROSS-TARGET scan — markA is bound by no actor ref in this resolution
    expect(removes[0]!.status).toBe(MARK_STATUS);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.markA!.statuses).toEqual([]);
    expect(applied.combatants.markB!.statuses.map((s) => s.name)).toEqual([MARK_STATUS]);
    expect(applied.combatants.markB!.statuses[0]!.source).toBe("sniper");
  });

  test("a RIVAL Sniper's mark on the same target is NOT stripped — the removal is source-scoped, not target-scoped", () => {
    const sniper = spawnRealSniper("sniper");
    // `markA` already carries a mark from a DIFFERENT Sniper. RAW gives our Sniper no authority
    // over it, so the source-scoped scan must leave it alone (a plain `remove_status` would not).
    const a = combatant("markA", {
      pos: squareCell(5, 0),
      statuses: [{ name: MARK_STATUS, source: "rivalSniper", expiry: { kind: "until_removed" } }],
    });
    const b = combatant("markB", { pos: squareCell(0, 5) });
    const state = arena(sniper, a, b);

    const r = mark(state, overlay, "markB");
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.markA!.statuses.map((s) => s.source)).toEqual(["rivalSniper"]);
    expect(applied.combatants.markB!.statuses.map((s) => s.name)).toEqual([MARK_STATUS]);
  });

  test("control: without the entry in the overlay, activating is refused outright — the compendium action's own add_special data does nothing on its own", () => {
    const sniper = spawnRealSniper("sniper");
    const a = combatant("markA", { pos: squareCell(5, 0) });
    const state = arena(sniper, a);
    const intent: RequestActivate = { type: "request_activate", actor: "sniper", action: ENTITY_ID, target: "markA" };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
