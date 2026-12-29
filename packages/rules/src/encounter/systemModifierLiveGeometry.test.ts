/**
 * LIVE-MAP proof that a **system-carried** modifier's geometry `condition` reads real map
 * positions through the real `resolve()` fold. Sibling to `resolveSpatial.test.ts` (same idiom:
 * place real combatants on a real map and let the positions be the only thing that can answer
 * the predicate), but for a system-CARRIED modifier rather than a weapon/tag-carried handler.
 *
 * `ms_scanner_swarm` authors `adjacent_to(self, target)` on a tech-attack `+1 Accuracy`
 * modifier. Loads the shipped sidecar entry (byte-real, same loader idiom as
 * `smokeAreaCoverFold.test.ts`), places its carrier via `base.equippedSystems` (never
 * `pilotEffectIds` — the real carrier vector), and fires a REAL tech attack. This is the
 * non-circularity shape `reachableModifierFacets.pin.test.ts` uses: drive the production fire
 * path, read the shipped artifact, never a hand-built `EffectContext`.
 *
 * **Positive + negative, both on real geometry** — a predicate that blanket-read `true` would
 * pass a positive-only proof, so this file pins BOTH: adjacent → the bonus lands; moved apart →
 * the bonus is exactly 0.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hexCell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, parseOverlayEntry, type OverlayEntry } from "./effects";

const GM = "gm";
const ENTITY_ID = "ms_scanner_swarm";

/** Load the shipped sidecar overlay entry (byte-real, the exact clause a live encounter resolves). */
function loadShipped(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped sidecar entry ${id} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const WEAPON: WeaponProfile = {
  id: "mw_test_scanner_swarm_live_probe",
  name: "Test Tech Probe",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A mech carrying Scanner Swarm in its frozen `base.equippedSystems` — the real carrier vector, never `pilotEffectIds`. */
function mechWithScannerSwarm(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      allegiance: "pc",
      weapons: [WEAPON],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Scanner Swarm" }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function target(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 5, edef: 5, speed: 4, size: 1, attackBonus: 2, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

describe("live-map: ms_scanner_swarm's adjacent_to condition answers off REAL map positions", () => {
  const shipped = loadShipped(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
  const effects: EffectsConfig = { overlay };

  test("adjacent on the live map + tech attack: the +1 Accuracy LANDS", () => {
    // A at origin, B one cell east — genuinely adjacent on a real hex grid.
    const state = arena(mechWithScannerSwarm("A", hexCell(0, 0, 0)), target("B", hexCell(1, 0, -1)));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0, tech: true };
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects }));
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
  });

  test("NEGATIVE, pinned on real geometry: the SAME tech attack with B moved NOT adjacent gets no bonus", () => {
    // A at origin, B three cells east — genuinely non-adjacent. A predicate that read `true`
    // without querying positions would falsely land the bonus; this is the control.
    const state = arena(mechWithScannerSwarm("A", hexCell(0, 0, 0)), target("B", hexCell(3, 0, -3)));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0, tech: true };
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects }));
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
  });
});
