/**
 * Shared drive for the NPC Tech features whose v3 data nests `attack: "tech"` inside the effect a
 * hit applies (`npc-gaps` 2.14: Blind, Chain, Pain Transference, Drain Systems). Each is a REAL
 * `spawnNpc` off the purchased v3 fixture; the tech attack goes through the real `resolve()` as
 * `request_attack{tech:true, weapon:"<id>:0"}` against a PC at (1,0), adjacent so Drain Systems'
 * "adjacent character" holds too.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { squareCell, type Combatant, type StatusAddStep, type StatusExpiry } from "@lancer-vtt/domain";
import { diceInputSource, enumerateActions, resolve, resolveActivate, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "./test-helpers";

const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([v3]);

export type NpcTechHitSpec = {
  entryId: string;
  classId: string;
  /** Pass for an optional feature; a base one needs none. */
  optional?: boolean;
  /** The frozen tech-attack fact at tier 1 (`activation`, `attackBonus`, `accuracy?`). */
  frozen: { activation: "quick_tech" | "full_tech"; attackBonus: number; accuracy?: number };
  /** The status a hit lands, and its expiry. */
  status: string;
  until: StatusExpiry;
  /** A distinctive start of the advisory a hit raises; absent when the hit leaves nothing to the GM. */
  advisory?: string;
};

function spawnCarrier(spec: NpcTechHitSpec): Combatant {
  const npcClass = (v3.items.npc_class as NpcClassBlock[]).find((c) => c.id === spec.classId)!;
  const r = spawnNpc({ combatantId: "npc", npcClass, tier: 1, compendium, optionalFeatureIds: spec.optional ? [spec.entryId] : [] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(0, 0) };
}

export function npcTechHitTests(spec: NpcTechHitSpec): void {
  const action = `${spec.entryId}:0`;
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [spec.entryId]: loadEntry(spec.entryId) };
  const fire = (d20: number, o: Record<string, OverlayEntry> = overlay) => {
    const state = arena(spawnCarrier(spec), combatant("pc", { pos: squareCell(1, 0) }));
    const intent: RequestAttack = { type: "request_attack", attacker: "npc", target: { kind: "unit", id: "pc" }, weapon: action, tech: true, accuracy: 0 };
    return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([d20, 1, 1, 1])), actorId: "authority", effects: { overlay: o } }));
  };
  const landed = (r: ReturnType<typeof fire>) => r.steps.filter((s): s is StatusAddStep => s.op === "status_add" && s.target === "pc");

  test("reachability: the nested attack: \"tech\" freezes the feature's own tech attack, the row routes 'attack' and resolves, and the carrier is npcFeatureEffectIds", () => {
    const npc = spawnCarrier(spec);
    expect(npc.base.npcFeatureEffectIds).toContain(spec.entryId);
    expect(verifyEntryCarrier({ state: arena(npc), combatantId: "npc", entryId: spec.entryId })).toEqual({ ok: true, kind: "npc_feature" });
    expect(npc.base.techAttackActions?.[action]).toEqual(spec.frozen);
    expect(enumerateActions({ combatant: npc, compendium, overlay }).find((d) => d.id === action)).toMatchObject({ route: "attack", targeting: "single", resolvable: true });
  });

  test(`a hit lands ${spec.status} with its RAW duration${spec.advisory !== undefined ? " and the advisory" : ", and no advisory"}; the roll uses the feature's own bonus`, () => {
    const r = fire(15);
    const toHit = r.steps.find((s) => s.op === "to_hit");
    expect(toHit).toMatchObject({ result: "hit", bonus: spec.frozen.attackBonus, vs: "edef" });
    expect(landed(r).map((s) => [s.status, s.expiry])).toEqual([[spec.status, spec.until]]);
    if (spec.advisory !== undefined) expect(r.warnings.some((w) => w.startsWith(spec.advisory!))).toBe(true);
    else expect(r.warnings).toEqual([]);
  });

  test("a miss lands nothing", () => {
    const r = fire(1);
    expect(r.steps.find((s) => s.op === "to_hit")).toMatchObject({ result: "miss" });
    expect(landed(r)).toEqual([]);
  });

  test("control: without the entry a hit lands nothing", () => {
    expect(landed(fire(15, SEED_OVERLAY))).toEqual([]);
  });

  test("no second payment: the action has no activate-shaped body", () => {
    const intent: RequestActivate = { type: "request_activate", actor: "npc", action, target: "pc" };
    expect(() => resolveActivate({ state: arena(spawnCarrier(spec), combatant("pc", { pos: squareCell(1, 0) })), intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } })).toThrow(/has no overlay action/);
  });
}
