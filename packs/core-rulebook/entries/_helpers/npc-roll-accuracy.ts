/**
 * Shared drive for the NPC traits whose v3 `bonuses[]` carry only an `accuracy` term, which spawn's
 * stat fold skips (`npc-gaps` 1.4): the seven "+N [rules text omitted]
 *  +N Difficulty" traits, Legion's tech-attack Accuracy and Supreme Melee's melee
 * Accuracy. Every carrier is a REAL `spawnNpc` off the purchased v3 fixture, a Trait riding
 * `npcFeatureEffectIds`. The save is a real EMP Pulse (`ms_emp_pulse`, a Burst 1 SYSTEMS save) fired
 * by an adjacent mech; the attacks are real `resolve()` calls.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { squareCell, type Combatant, type EncounterState, type SaveStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, resolveActivate, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "./test-helpers";

const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([v3]);

export type NpcSpawn = { classId: string; templateIds?: string[]; optional?: string[] };

/** A real tier-1 NPC `npc` at (0,0), with `extraWeapons` appended to its frozen weapons. */
export function spawnRealNpc(spawn: NpcSpawn, extraWeapons: WeaponProfile[] = []): Combatant {
  const npcClass = (v3.items.npc_class as NpcClassBlock[]).find((c) => c.id === spawn.classId);
  if (!npcClass) throw new Error(`${spawn.classId} not in the v3 fixture`);
  const r = spawnNpc({ combatantId: "npc", npcClass, tier: 1, compendium, templateIds: spawn.templateIds ?? [], optionalFeatureIds: spawn.optional ?? [] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(0, 0), base: { ...r.value.base, weapons: [...(r.value.base.weapons ?? []), ...extraWeapons] } };
}

export const TECH_PROBE: WeaponProfile = { id: "w_tech_probe", name: "Tech Probe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
export const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };

/** The overlay with `entryIds` loaded (plus EMP Pulse for the save drive), or without them for the control. */
export function overlayWith(entryIds: readonly string[]): Record<string, OverlayEntry> {
  const out: Record<string, OverlayEntry> = { ...SEED_OVERLAY, ms_emp_pulse: loadEntry("ms_emp_pulse") };
  for (const id of entryIds) out[id] = loadEntry(id);
  return out;
}

/** The NPC's SYSTEMS save against a real EMP Pulse fired by an adjacent mech. */
export function systemsSaveOf(npc: Combatant, overlay: Record<string, OverlayEntry>): SaveStep {
  const pulser = combatant("A", { equippedSystems: [{ id: "ms_emp_pulse", instanceId: "system:0", name: "EMP Pulse" }], pos: squareCell(1, 0) });
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_emp_pulse" };
  const r = resolvedOrThrow(resolveActivate({ state: arena(npc, pulser), intent, input: diceInputSource(scriptedDiceSource([10, 1, 1, 1, 1, 1, 1])), actorId: "authority", effects: { overlay } }));
  const save = r.steps.find((s): s is SaveStep => s.op === "save" && s.actor === "npc");
  if (!save) throw new Error("no save step for the NPC");
  return save;
}

/** The to-hit step of `attacker` firing `weapon` at `target` (a tech attack when `tech`). */
export function attackToHit(args: { state: EncounterState; attacker: string; target: string; weapon: string; tech?: boolean; overlay: Record<string, OverlayEntry> }) {
  const intent: RequestAttack = { type: "request_attack", attacker: args.attacker, target: { kind: "unit", id: args.target }, weapon: args.weapon, accuracy: 0, ...(args.tech ? { tech: true } : {}) };
  return toHitStepOf(resolvedOrThrow(resolve({ state: args.state, intent, input: diceInputSource(scriptedDiceSource([10, 1, 1, 1, 1, 1, 1, 3, 3, 3])), actorId: "authority", effects: { overlay: args.overlay } })));
}

/** The contribution `entryId` made to a to-hit step, or 0. */
export function contributionOf(step: ReturnType<typeof toHitStepOf>, entryId: string): number {
  return (step.accuracyContributions ?? []).filter((c) => c.name === entryId).reduce((sum, c) => sum + c.value, 0);
}

/**
 * The seven "+N Accuracy on SYSTEMS saves, +N Difficulty on tech attacks against them" traits.
 * `total` is the Accuracy the carrier's save reads with every listed entry loaded (Fortress (Priest)
 * stacks on the Priest's base Hardened Target), and `without` with `entryId` removed.
 */
export function systemsHardeningTests(args: { entryId: string; spawn: NpcSpawn; n: number; also?: string[]; total?: number; without?: number }): void {
  const { entryId, spawn, n } = args;
  const also = args.also ?? [];
  const total = args.total ?? n;
  const without = args.without ?? 0;
  const loaded = overlayWith([entryId, ...also]);
  const control = overlayWith(also);

  test("reachability: a real spawn carries the Trait in npcFeatureEffectIds, and verifyEntryCarrier accepts it", () => {
    const npc = spawnRealNpc(spawn);
    expect(npc.base.npcFeatureEffectIds).toContain(entryId);
    expect(verifyEntryCarrier({ state: arena(npc), combatantId: "npc", entryId })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test(`a real SYSTEMS save (EMP Pulse) rolls at +${total} Accuracy; without the entry, +${without}`, () => {
    const net = (save: SaveStep) => (save.accuracyContributions ?? []).reduce((sum, c) => sum + c.value, 0);
    const withEntry = systemsSaveOf(spawnRealNpc(spawn), loaded);
    expect(withEntry.against).toBe("systems");
    expect(net(withEntry)).toBe(total);
    expect(withEntry.accuracyContributions?.find((c) => c.name === entryId)?.value).toBe(n);
    // The dice: d20 10, then one d6 per Accuracy, each scripted 1 — the best Accuracy die is 1.
    expect(withEntry.accuracy).toBe(1);
    expect(net(systemsSaveOf(spawnRealNpc(spawn), control))).toBe(without);
  });

  test(`a tech attack against it takes +${n} Difficulty from the entry; a ranged attack takes none`, () => {
    const pc = combatant("pc", { weapons: [TECH_PROBE, RIFLE], pos: squareCell(3, 0) });
    const state = arena(spawnRealNpc(spawn), pc);
    expect(contributionOf(attackToHit({ state, attacker: "pc", target: "npc", weapon: TECH_PROBE.id, tech: true, overlay: loaded }), entryId)).toBe(-n);
    expect(contributionOf(attackToHit({ state, attacker: "pc", target: "npc", weapon: RIFLE.id, overlay: loaded }), entryId)).toBe(0);
    expect(contributionOf(attackToHit({ state, attacker: "pc", target: "npc", weapon: TECH_PROBE.id, tech: true, overlay: control }), entryId)).toBe(0);
  });
}
