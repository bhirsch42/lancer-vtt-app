/**
 * `npc-features-fielded-roster` Phase 17.4 — the AI's to-hit inputs agree with the resolver on the
 * Goliath's Guardian ("Allied characters can use the Goliath for hard cover", Core p.300). The
 * Goliath here is a hand-built Size-3 NPC carrying the real feature id on
 * `base.npcFeatureEffectIds`; the backend tier (`backend/src/npcGoliathHeavyFrameGuardian.integration.test.ts`)
 * drives the same entry on a real v3 spawn.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { diceInputSource, loadOverlay, resolve, scriptedDiceSource, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { toHitInputsFor } from "./ev";

const GUARDIAN_ID = "npcf_guardian_goliath";
const WITH_GUARDIAN: LoadedOverlay = { ...SEED_OVERLAY, ...loadOverlay([{ id: GUARDIAN_ID, effects: [{ kind: "modifier", mod: { coverToAllies: "hard" } }] }]) };
const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };

function unit(id: string, opts: { x: number; y: number; side: "pc" | "npc"; size?: number; features?: string[] }): Combatant {
  return {
    id,
    kind: opts.side === "pc" ? "mech" : "npc",
    name: id,
    base: {
      allegiance: opts.side, maxHp: 30, maxHeat: 8, armor: 0, evasion: 5, edef: 8, speed: 4, size: opts.size ?? 1, attackBonus: 0, saveTarget: 10, weapons: [RIFLE],
      ...(opts.features ? { npcFeatureEffectIds: opts.features } : {}),
    },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
  };
}

/** The Goliath covers x 4..6, y 0..2; `ally` (npc) and `pc2` stand adjacent to its far side. */
function field(): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [
    unit("goliath", { x: 5, y: 1, side: "npc", size: 3, features: [GUARDIAN_ID] }),
    unit("pc", { x: 0, y: 1, side: "pc" }),
    unit("ally", { x: 7, y: 1, side: "npc" }),
    unit("npcShooter", { x: 0, y: 2, side: "npc" }),
    unit("pc2", { x: 7, y: 2, side: "pc" }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

function resolverCover(args: { state: EncounterState; attacker: string; target: string; overlay: LoadedOverlay }): number | undefined {
  const { state, attacker, target, overlay } = args;
  const r = resolve({
    state,
    intent: { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: RIFLE.id, accuracy: 0 },
    input: diceInputSource(scriptedDiceSource([15, 3, 3])),
    actorId: "gm",
    effects: { interactive: false, overlay },
  });
  if (!("steps" in r)) throw new Error("expected a resolution");
  return (r.steps.find((s) => s.op === "to_hit") as Extract<ResolvedStep, { op: "to_hit" }>).statusAccuracy?.cover;
}

describe("Guardian: toHitInputsFor's cover agrees with resolve()", () => {
  const state = field();
  const c = state.combatants;
  const cases: [string, string, string, LoadedOverlay, "hard" | "none", number | undefined][] = [
    ["an ally behind the Goliath", "pc", "ally", WITH_GUARDIAN, "hard", -2],
    ["the same ally with no Guardian entry", "pc", "ally", SEED_OVERLAY, "none", undefined],
    ["a PC behind the Goliath", "npcShooter", "pc2", WITH_GUARDIAN, "none", undefined],
  ];
  for (const [label, attacker, target, overlay, aiCover, resolverAcc] of cases) {
    test(label, () => {
      expect(toHitInputsFor({ state, attacker: c[attacker]!, target: c[target]!, weapon: RIFLE, weaponRef: RIFLE.id, overlay }).cover).toBe(aiCover);
      expect(resolverCover({ state, attacker, target, overlay })).toBe(resolverAcc);
    });
  }
});
