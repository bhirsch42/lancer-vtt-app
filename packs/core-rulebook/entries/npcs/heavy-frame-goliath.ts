import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Heavy Frame (Goliath, Trait), Core p.300: "[rules text omitted]
 *  by smaller characters."
 *
 * One carrier-self modifier with two immunity scopes, both `from: "smaller_character"`:
 * `forced_move` (push, pull and knockback are all forced moves) and the `Prone` status.
 * `smallerCharacterImmunity` (`seed.ts`) compares the resolution's acting character (`self`: the
 * attacker for an attack trigger, the compelling actor inside a `force_save` branch, the rig for a
 * bulldoze) against the Goliath's Size. Only a smaller acting character is blocked; no acting
 * character (an object's push), an object or deployable actor, or an equal-or-larger character
 * never is. A veto emits no step and a named warning.
 *
 * The veto is read by `interpretForcedMove`, `interpretPlaceAdjacent` (Impale's pull on a Size 2+
 * Goliath), the `add_status` atom and the bulldoze knockback (the damage still lands). Grapple drag
 * needs nothing here: `grappleDominantOf` ranks by Size, so a smaller character never drags a
 * larger one. A rules-legal Ram never reaches the veto (`checkRamSize` refuses a Ram on a larger
 * target first); only a GM `gm_force` Ram exercises it.
 *
 * The compendium feature is `type: "Trait"`, so it rides `base.npcFeatureEffectIds`. The Drake,
 * Barbarossa and Demolisher print the same Heavy Frame text; this clause is reusable for them.
 */
export default {
  id: "npcf_heavy_frame_goliath",
  effects: [
    {
      kind: "modifier",
      mod: {
        immunity: [
          { kind: "forced_move", from: "smaller_character" },
          { kind: "status", name: "Prone", from: "smaller_character" },
        ],
      },
    },
  ],
} satisfies OverlayEntry;
