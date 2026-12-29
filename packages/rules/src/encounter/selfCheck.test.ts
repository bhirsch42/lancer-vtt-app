/**
 * The engine's hard-coded self-rolls fold the roller's save/check modifiers (`selfCheck.ts`), with
 * the SHIPPED pack entries:
 *
 * - Power Up (Everest core, Core p.122: "+1 Accuracy on all attacks, checks, and saves") rides
 *   the burn tick's ENGINEERING check and the Direct Hit HULL check its damage raises.
 * - Bonded 1 (Core p.90: "Any mech skill checks and saves either character makes while you are
 *   adjacent gain +1 Accuracy", +2 when both hold it) rides a mine's AGILITY save.
 *
 * **Red witnesses (measured).** Passing `ctx: undefined` to `rollSelfCheck` in `resolve/burn.ts`
 * reddens the burn positive's ENGINEERING row; the same in `tables.ts`'s `tableCheck` reddens its
 * HULL row; the same in `mine.ts`'s detonation save reddens the Bonded positive.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hexCell, type Cell, type Combatant, type EncounterState, type ResolvedStep, type StatusInstance } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { parseOverlayEntry, SEED_OVERLAY, type OverlayEntry } from "./effects";
import { resolveBurnTick } from "./resolve/burn";
import { diceInputSource } from "./resolve";
import { resolveMineDetonation } from "./mine";
import { spawnMine } from "./spawn";

function shipped(file: string): OverlayEntry {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", file), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped ${file} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const POWER_UP = shipped("power-up.json");
const BONDED_1 = shipped("t_bonded-1.json");
const OVERLAY = { ...SEED_OVERLAY, [POWER_UP.id]: POWER_UP, [BONDED_1.id]: BONDED_1 };

const until = { kind: "until_removed" } as const;

function mech(id: string, opts: { pos?: Cell; statuses?: StatusInstance[]; pilotEffectIds?: string[]; hp?: number; structure?: number; burn?: number } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      hull: 0,
      agility: 0,
      systems: 0,
      engineering: 0,
      saveTarget: 10,
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: opts.hp ?? 10, heat: 0, structure: opts.structure ?? 4, stress: 4, ...(opts.burn !== undefined ? { burn: opts.burn } : {}) },
    statuses: opts.statuses ?? [],
    ...(opts.pos !== undefined ? { pos: opts.pos } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type SaveRow = [against: string, contributions: [string, number][]];

function saveRows(steps: readonly ResolvedStep[]): SaveRow[] {
  return steps.flatMap((s): SaveRow[] => (s.op === "save" ? [[s.against, (s.accuracyContributions ?? []).map((c): [string, number] => [c.name, c.value])]] : []));
}

describe("Power Up on the burn tick's ENGINEERING check and the Direct Hit HULL check", () => {
  // 1 HP, 3 structure, 5 burn marked. Burn check d20 1 fails; the burn drops it to 0 HP and marks a
  // structure point (3 → 2); the Structure table's 2d6 [1, 4] is a Direct Hit, which at 2 structure
  // is a HULL check (d20 15).
  function tick(poweredUp: boolean, dice: number[]) {
    const ev = mech("ev", { hp: 1, structure: 3, burn: 5, statuses: poweredUp ? [{ name: "Power Up", expiry: until }] : [] });
    const r = resolveBurnTick({ state: arena(ev), combatantId: "ev", input: diceInputSource(scriptedDiceSource(dice)), overlay: OVERLAY });
    if (r === null) throw new Error("expected a burn tick");
    return saveRows(r.steps);
  }

  test("a Powered-Up Everest rolls both checks with +1 Accuracy from Power Up", () => {
    // engineering: d20 1 + one accuracy d6 (1); structure 2d6 [1, 4]; hull: d20 15 + one accuracy d6 (3).
    expect(tick(true, [1, 1, 1, 4, 15, 3])).toEqual([
      ["engineering", [["Power Up", 1]]],
      ["hull", [["Power Up", 1]]],
    ]);
  });

  test("control: without Power Up both roll flat", () => {
    expect(tick(false, [1, 1, 4, 15])).toEqual([
      ["engineering", []],
      ["hull", []],
    ]);
  });
});

describe("Bonded 1 on a mine's AGILITY save", () => {
  const ORIGIN = hexCell(0, 0, 0);
  const NEXT_TO_MINE = hexCell(1, 0, -1); // distance 1 from the mine
  const NEXT_TO_A = hexCell(2, 0, -2); // distance 2 from the mine (outside its burst), 1 from A
  const FAR = hexCell(5, 0, -5);

  function detonate(bPos: Cell, dice: number[]) {
    const spawned = unwrap(spawnMine({ combatantId: "mine", name: "mine", burstRadius: 1, damage: 4, damageType: "kinetic", saveAxis: "agility", saveDc: 10 }));
    const a = mech("a", { pos: NEXT_TO_MINE, pilotEffectIds: ["t_bonded:1"], statuses: [{ name: "Bondmate", expiry: until, partner: "b" }] });
    const b = mech("b", { pos: bPos, pilotEffectIds: ["t_bonded:1"], statuses: [{ name: "Bondmate", expiry: until, partner: "a" }] });
    const state = arena({ ...spawned, pos: ORIGIN }, a, b);
    return saveRows(resolveMineDetonation({ state, mineId: "mine", dice: scriptedDiceSource(dice), overlay: OVERLAY }).steps);
  }

  test("adjacent Bondmates who both hold Bonded: +2 Accuracy (A's own +1, B's conferred +1)", () => {
    // d20 5 + two accuracy d6.
    expect(detonate(NEXT_TO_A, [5, 2, 3])).toEqual([["agility", [["t_bonded:1", 1], ["t_bonded:1", 1]]]]);
  });

  test("control: the Bondmate is not adjacent, so the save rolls flat", () => {
    expect(detonate(FAR, [5])).toEqual([["agility", []]]);
  });
});
