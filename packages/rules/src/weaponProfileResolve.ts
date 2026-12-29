/**
 * `resolveWeaponProfile` — the **display-tier** composition of a weapon's profile
 * with its attached mod. A mod modifies its host weapon's *computed* profile by
 * concatenation: COMP/CON's `MechWeapon` getters append the mod's contributions —
 *   `Range`  = weapon.range  ++ mod.added_range
 *   `Damage` = weapon.damage ++ mod.added_damage
 *   `Tags`   = weapon.tags   ++ mod.added_tags
 * (SP is charged elsewhere, through `computeSpUsed`, not here.)
 *
 * This is the **roster/display** read of a weapon's stats only. The combat freeze folds the
 * same mod in its own way (`spawn/loadoutFreeze.ts`'s `withMod`: an added Range or numeric tag the
 * weapon already has adds to it rather than appending a second one). Not to be confused with
 * `freezeWeaponProfile` (`encounter/weaponProfile.ts`), which produces the frozen `WeaponProfile`.
 *
 * Lives in `@lancer-vtt/rules` (the computed half) — it depends on the `Compendium`
 * (already a dep) to resolve the weapon + mod by id, and is pure: same
 * `(weaponId, modId, compendium)` → same profile.
 *
 * The schema lacks `type`/`added_*` (they ride `.passthrough()`), so the fields are
 * read via `as` casts — the same precedent the reducer uses for `weapon.mount`.
 */
import type { Compendium } from "@lancer-vtt/compendium";

/** One damage clause on a weapon/mod profile (`{ type, val }`, e.g. `{type:"Kinetic", val:"1d6"}`). */
export type ProfileDamage = { type?: string; val?: string | number };
/** One range clause (`{ type, val }`, e.g. `{type:"Range", val:10}` or `{type:"Blast", val:1}`). */
export type ProfileRange = { type?: string; val?: string | number };
/** One tag reference (`{ id, val? }`, e.g. `{id:"tg_reliable", val:2}`). */
export type ProfileTag = { id: string; val?: string | number };

/**
 * The composed, display-ready profile of a (possibly modded) weapon: name + the
 * post-mod damage/range/tags. `name` is null when the weapon id doesn't resolve.
 */
export type ResolvedWeaponProfile = {
  weaponId: string;
  name: string | null;
  modId: string | null;
  /** The mod's name, when one is attached and resolves (for display). */
  modName: string | null;
  damage: ProfileDamage[];
  range: ProfileRange[];
  tags: ProfileTag[];
}

/** Read a `.passthrough()` array field off a resolved item, defaulting to `[]`. */
function arr<T>(item: unknown, key: string): T[] {
  if (!item || typeof item !== "object") return [];
  const v = (item as Record<string, unknown>)[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

/**
 * Compose a weapon's display profile with its attached mod (if any). The mod's
 * `added_damage`/`added_range`/`added_tags` are **concatenated** onto the weapon's
 * own `damage`/`range`/`tags` (COMP/CON's getter semantics). With no mod (`modId`
 * null/undefined or unresolved), the weapon's own profile is returned unchanged.
 */
export function resolveWeaponProfile(
  weaponId: string,
  modId: string | null | undefined,
  compendium: Compendium,
): ResolvedWeaponProfile {
  const weapon = compendium.getById("weapon", weaponId);
  const mod = modId ? compendium.getById("mod", modId) : undefined;

  const damage: ProfileDamage[] = [
    ...arr<ProfileDamage>(weapon, "damage"),
    ...(mod ? arr<ProfileDamage>(mod, "added_damage") : []),
  ];
  const range: ProfileRange[] = [
    ...arr<ProfileRange>(weapon, "range"),
    ...(mod ? arr<ProfileRange>(mod, "added_range") : []),
  ];
  const tags: ProfileTag[] = [
    ...arr<ProfileTag>(weapon, "tags"),
    ...(mod ? arr<ProfileTag>(mod, "added_tags") : []),
  ];

  return {
    weaponId,
    name: weapon ? (weapon as { name?: string }).name ?? null : null,
    modId: modId ?? null,
    modName: mod ? (mod as { name?: string }).name ?? null : null,
    damage,
    range,
    tags,
  };
}
