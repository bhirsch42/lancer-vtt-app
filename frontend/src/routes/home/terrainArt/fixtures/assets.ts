/**
 * Map-asset combatants for the contact sheet and the asset-art tests: spawned through the real
 * `spawnAsset`, then placed, hurt and destroyed by hand, as the reducer would leave them.
 */
import { type Combatant, squareCell } from "@lancer-vtt/domain";
import { WRECK_OBJECT_PROFILE, spawnAsset, spawnObject } from "@lancer-vtt/rules";

export type AssetFixture = {
  assetId: string;
  id: string;
  /** The anchor cell (a trunk's first section). */
  at: [number, number];
  /** HP left, per combatant; defaults to full. */
  hp?: number;
  sections?: number;
  axis?: "h" | "v";
  /** Section indices destroyed, and so unplaced (`decisions/0193` point 6). */
  destroyed?: number[];
};

export function assetCombatants(f: AssetFixture): Combatant[] {
  const spawned = spawnAsset({ actorId: "gm", assetId: f.assetId, at: squareCell(...f.at), id: f.id, sections: f.sections, axis: f.axis });
  if (!spawned.ok) throw new Error(spawned.error);
  return spawned.value.combatants.map((c, i) => {
    const [x, y] = f.axis === "v" ? [f.at[0], f.at[1] + i] : [f.at[0] + i, f.at[1]];
    if (f.destroyed?.includes(i)) return { ...c, pos: null, current: { ...c.current, hp: 0 }, statuses: [...c.statuses, { name: "Destroyed", expiry: { kind: "scene" as const } }] };
    return { ...c, pos: squareCell(x, y), current: { ...c.current, hp: f.hp ?? c.current.hp } };
  });
}

const DESTROYED = { name: "Destroyed", expiry: { kind: "scene" as const } };

/**
 * A plain object as `lvtt encounter add --object` leaves it, with the wreck profile the carboniferous
 * migration stamped: no `assetId`, recognised as a catalogue asset by its name alone (the landing
 * zone's `Hauler Wreck`s). `destroyed` keeps it placed at 0 HP, as a plain object stays.
 */
export function plainObject(f: { id: string; name: string; at: [number, number]; size?: number; hp?: number; destroyed?: boolean }): Combatant {
  const spawned = spawnObject({ combatantId: f.id, name: f.name, size: f.size ?? 1, objectProfile: WRECK_OBJECT_PROFILE });
  if (!spawned.ok) throw new Error(spawned.error);
  const c = spawned.value;
  const hp = f.destroyed ? 0 : (f.hp ?? c.current.hp);
  return { ...c, pos: squareCell(...f.at), current: { ...c.current, hp }, statuses: f.destroyed ? [DESTROYED] : c.statuses };
}
