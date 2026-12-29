import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant } from "@lancer-vtt/domain";
import { droneAuraRings } from "./droneAuras";

function drone(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "drone",
    name: id,
    pos: squareCell(5, 5),
    base: { allegiance: "pc", maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, attackBonus: 0, weapons: [] },
    current: { hp: 5 },
    statuses: [],
    auraProfile: { radius: 2 },
    ...over,
  };
}

describe("droneAuraRings", () => {
  test("a placed aura drone rings the Burst around its space", () => {
    const [ring] = droneAuraRings([drone("D")]);
    expect(ring!.droneId).toBe("D");
    const keys = new Set(ring!.cells.map((c) => `${c.x},${c.y}`));
    expect(keys.has("5,5")).toBe(true);
    expect(keys.has("7,5")).toBe(true);
    expect(keys.has("8,5")).toBe(false);
  });

  test("no ring for a Destroyed, unplaced or profile-less drone", () => {
    const destroyed = drone("X", { statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] });
    const unplaced = drone("U", { pos: null });
    const { auraProfile: _, ...plain } = drone("P");
    expect(droneAuraRings([destroyed, unplaced, plain])).toEqual([]);
  });
});
