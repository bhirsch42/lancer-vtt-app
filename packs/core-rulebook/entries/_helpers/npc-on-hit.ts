/**
 * Shared drive for the NPC weapons whose v3 `on_hit` rider is authored as an overlay entry
 * (`npc-gaps` 2.11): a REAL tier-1 `spawnNpc` off the purchased v3 fixture fires the weapon at a
 * fixture mech through a real `resolve()`, and the result is folded onto the encounter so the
 * assertion reads the board the GM sees.
 *
 * Dice order for one of these shots: the d20, then one d6 per point of the weapon's Accuracy or Difficulty (the
 * NPC weapons here print flat damage, so no damage dice), then whatever the rider rolls (a save's
 * d20). {@link fire} builds that stream from the frozen profile so a test names only the d20s.
 */
import { applyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry, type Resolved } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { spawnRealNpc, type NpcSpawn } from "./npc-roll-accuracy";
import { arena, combatant, loadEntry, resolvedOrThrow } from "./test-helpers";

/** The seed overlay plus the shipped entries named. */
export function overlayOf(...ids: string[]): Record<string, OverlayEntry> {
  const out: Record<string, OverlayEntry> = { ...SEED_OVERLAY };
  for (const id of ids) out[id] = loadEntry(id);
  return out;
}

/** A real tier-1 NPC, id `npc`, at (0,0). */
export function npcWith(spawn: NpcSpawn): Combatant {
  return spawnRealNpc(spawn);
}

/** The NPC's frozen profile for the weapon feature `featureId`. */
export function weaponOf(npc: Combatant, featureId: string): WeaponProfile {
  const w = npc.base.weapons?.find((x) => x.id === featureId);
  if (!w?.instanceId) throw new Error(`${featureId} is not in ${npc.id}'s base.weapons`);
  return w;
}

/** A PC-side fixture mech, id `tgt`, Evasion and E-Defense 8, 20 HP, Armor `armor`, at `at`. */
export function victim(at: { x: number; y: number }, armor = 0): Combatant {
  return combatant("tgt", { pos: squareCell(at.x, at.y), armor });
}

export type Shot = { resolved: Resolved; before: EncounterState; after: EncounterState };

/** `npc` fires `featureId` at `tgt`: `d20`, the Accuracy/Difficulty d6s (all 1s), then `then` (a save's d20). */
export function fire(args: { npc: Combatant; featureId: string; state: EncounterState; overlay: Record<string, OverlayEntry>; d20: number; then?: number[] }): Shot {
  const { npc, featureId, state, overlay, d20, then = [] } = args;
  const w = weaponOf(npc, featureId);
  // Accuracy or Difficulty: one d6 per point either way.
  const accuracyDice = Math.abs(w.accuracy ?? 0);
  const dice = [d20, ...Array.from({ length: accuracyDice }, () => 1), ...then];
  const intent: RequestAttack = { type: "request_attack", attacker: npc.id, target: { kind: "unit", id: "tgt" }, weapon: w.instanceId!, accuracy: 0 };
  const resolved = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay } }));
  return { resolved, before: state, after: unwrap(applyEncounter(state, resolved.command)).state };
}

/** The status names on `id` after the shot. */
export function statusesOf(state: EncounterState, id: string): string[] {
  return state.combatants[id]!.statuses.map((s) => s.name);
}

export { arena };
