/**
 * The **attack fx descriptor** (`attack-animations` Phase 1): what an attack looks like on the
 * map, decided once by the resolver from the firing weapon's own data and recorded on the step
 * (`ToHitStep.fx`, `SaveStep.fx`). The map reads it to pick an animation family; nothing in the
 * rules reads it back.
 *
 * It is recorded rather than looked up client-side for three reasons the research found
 * (`projects/attack-animations/research.md` §1): a resolution can hold several attacks with
 * different weapons (a chain link, an Overwatch), the client has no compendium, and the weapon
 * name is redacted for a class-tier hostile. The family names a general kind of weapon, never the
 * weapon, so it survives that redaction (`decisions/0081`, ruled 2026-10-10).
 */

import type { Cell, CombatantId } from "./types";

/**
 * The animation family. Nine weapon families plus `glyph` for a tech attack. The rule that picks
 * one is `attackFx` in `@lancer-vtt/rules`; the looks live in the board renderer.
 */
export type AttackFamily = "strike" | "tracer" | "volley" | "heavy" | "missile" | "lobbed" | "beam" | "spray" | "swarm" | "glyph";

/** Every {@link AttackFamily}, in the research's taxonomy order. */
export const ATTACK_FAMILIES: readonly AttackFamily[] = ["strike", "tracer", "volley", "heavy", "missile", "lobbed", "beam", "spray", "swarm", "glyph"];

/** The palette an attack draws in: its primary damage type (`variable` and none read as kinetic). */
export type AttackPalette = "kinetic" | "energy" | "explosive" | "burn" | "heat";

/** The area template the attack fired (the selected profile's Blast / Burst / Line / Cone). */
export type AttackFxArea = { kind: "blast" | "burst" | "line" | "cone"; size: number };

export type AttackFx = {
  family: AttackFamily;
  /** Present when the attack fired an area template; a Blast adds the detonation on top of the family. */
  area?: AttackFxArea;
  palette: AttackPalette;
  /** A class-Melee weapon thrown at range (`tg_thrown` beyond its Threat): `strike`'s thrown variant. */
  thrown?: true;
  /** A Smart weapon (`tg_smart`): a lock-on reticle on the target before travel. */
  smart?: true;
};

/**
 * The fx a **non-weapon** area action stamps on each save it forces (a Frag Grenade's Agility
 * save): the descriptor, plus who threw it and where it landed, since a save step names only the
 * unit that rolled. `site` is the template centre the action aimed at; absent for a Burst, which
 * centres on the thrower.
 */
export type SaveFx = AttackFx & { source: CombatantId; site?: Cell };
