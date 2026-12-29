/**
 * Entry test — `npcf_pause_engine_bastion` (Bastion, System, Recharge 5+, Full Action), Core p.292.
 *
 * RAW: "[rules text omitted]
 *
 *
 * ."
 *
 * This entry authors ONLY the Bastion's own self half — planting `Pause Engine Shield` (see that
 * entry's own entry test for the immunity + turn-start Stun). RAW's "one adjacent allied character"
 * half is a demanded, un-mechanized gap (`choose_one_target_from_area` — no atom can pick a
 * resolve-time-discovered combatant). **The control:** an adjacent ally must NOT
 * receive the shield — advisory-only, and this entry test pins that directly.
 *
 * **"Pause" Engine is an OPTIONAL Bastion feature, not a base one** — verified live (a probe
 * spawn at tier 1 with no `optionalFeatureIds` carries neither `equippedSystems` nor an
 * `npcf_pause_engine_bastion:0` action row). `spawnNpc` needs `optionalFeatureIds: [ENTITY_ID]`.
 *
 * The `tg_recharge` tag is NOT re-authored here — the granted-action recharge gate already
 * mechanizes it generically off the frozen tag; double-authoring would give the Bastion two
 * independent recharge gates on the one action.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant, StatusAddStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { arena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_pause_engine_bastion";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Bastion (tier 1) off the purchased v3 fixture, with "Pause" Engine selected — an optional feature. */
function spawnRealBastion(combatantId: string, opts: { pos?: Combatant["pos"] } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const bastionClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bastion");
  if (!bastionClass) throw new Error("npcc_bastion not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: bastionClass, tier: 1, compendium, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_bastion: ${r.error}`);
  return opts.pos !== undefined ? { ...r.value, pos: opts.pos } : r.value;
}

describe('entry test: npcf_pause_engine_bastion — "Pause" Engine grants Pause Engine Shield to the Bastion, self-only', () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a Full action granting Pause Engine Shield to self only", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [{ op: "add_status", status: "Pause Engine Shield", target: "self", until: { kind: "turn", edge: "start", who: "source" } }],
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Bastion with the optional feature selected carries it in base.equippedSystems (never npcFeatureEffectIds), and verifyEntryCarrier ACCEPTS it", () => {
    const bastion = spawnRealBastion("bast");
    expect(bastion.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(bastion.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = arena(bastion);
    const verdict = verifyEntryCarrier({ state, combatantId: "bast", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("negative: a freshly spawned Bastion carries no shield before activation", () => {
    const bastion = spawnRealBastion("bast");
    expect(bastion.statuses).toEqual([]);
  });

  test("real resolveActivate against a real spawned Bastion grants the shield to the Bastion itself, until its own next turn start", () => {
    const bastion = spawnRealBastion("bast");
    const state = arena(bastion);
    const intent: RequestActivate = { type: "request_activate", actor: "bast", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));

    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toHaveLength(1);
    expect(adds[0]).toMatchObject({ status: "Pause Engine Shield", target: "bast" });
    expect(adds[0]!.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });
  });

  test("DEMAND (c), the control entry test: an adjacent allied character never receives the shield — the ally half is advisory-only, not mechanized", () => {
    const bastion = spawnRealBastion("bast", { pos: { grid: "square", x: 0, y: 0 } });
    const ally: Combatant = {
      id: "ally",
      kind: "mech",
      name: "ally",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: { grid: "square", x: 1, y: 0 }, // adjacent to the Bastion
    };
    const state = arena(bastion, ally);
    const intent: RequestActivate = { type: "request_activate", actor: "bast", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds.every((s) => s.target !== "ally")).toBe(true);
    expect(adds.map((s) => s.target)).toEqual(["bast"]);
  });

  test("control: without the entry in the overlay, activating is refused outright (honest degrade)", () => {
    const bastion = spawnRealBastion("bast");
    const state = arena(bastion);
    const intent: RequestActivate = { type: "request_activate", actor: "bast", action: ENTITY_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
