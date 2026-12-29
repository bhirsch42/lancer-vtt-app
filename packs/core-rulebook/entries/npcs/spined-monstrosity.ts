import type { OverlayEntry } from "@lancer-vtt/rules";

/**
 * Spined (Monstrosity, Trait, optional mutation), Core p.325: "[rules text omitted]
 *  damage to the attacker." The fixture's
 * structured `active_effects` give the type: 1/2/3 AP kinetic.
 *
 * One non-optional clause at the damage window deals `{tier: [1,2,3]}` AP kinetic to the attacker,
 * with no cap (RAW has none, so a second melee hit ripostes again). Gotchas:
 * - Non-optional by absence. An `optional` clause would mint a prompt and spend the carrier's
 *   Reaction, and a Trait's automatic riposte costs neither. `optional: false` would read as a
 *   declined prompt, so the field is left out.
 * - `target: "attacker"` is load-bearing. The automatic damage window (`compileAutomaticOutcome`,
 *   `reactionRegistry.ts`) binds both `self` and `target` to the damaged Monstrosity, so
 *   `target: "target"` would have it spike itself.
 * - The tier reads `self`, the Monstrosity (`resolveMagnitude`'s default `who`), so T2/T3 riposte
 *   2/3.
 * - "Melee weapon" is `ranged: false`, with `family` spelled out (a bare `{ ranged: false }`
 *   silently never matches). A tech attack never opens the damage window, so the complement only
 *   also admits range-less profiles and Improvised Attack, both melee-shaped.
 *
 * Envelope, stated in the advisory: this is the attack-damage window (a hit once damage is
 * rolled, or a Reliable floor on a miss; before mitigation; while a turn is acting). So it fires
 * even when Armor absorbs the whole hit, and on Reliable damage from a melee miss, but not on
 * burn, terrain, mines, bulldoze, save damage or anything outside a turn. `compileAutomaticOutcome` threads the advisory into the
 * resolution's warnings, and the entry test pins that it arrives.
 *
 * Open vocabulary demands: `melee_weapon_fact_on_damage_match`,
 * `raw_damage_taken_window_vs_rolled_window`.
 */
export default {
  id: "npcf_spined_monstrosity",
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", ranged: false },
      effect: [
        { op: "damage", target: "attacker", amount: { tier: [1, 2, 3] }, ap: true, dtype: "kinetic" },
        {
          op: "advisory",
          message:
            "SPINED: the riposte is AUTOMATIC — no GM roll, no reaction spent, no prompt. Two envelope facts, stated because a table can observe both. (1) ENCODING: RAW says \"from a melee weapon\", but `DamageMatch` carries exactly one backed fact — `ranged` — so this clause encodes the melee half as the complement `ranged: false`. Measured, not assumed: at THIS window that complement is nearly exact, because a tech attack never reaches it (`attack.ts`'s `skipWeaponDamage = intent.tech || isNoDamageMeleeAction(...)` bypasses `applyHitDamage` entirely, so the damage window never opens for one) — what it still admits beyond a melee weapon is a profile with NO range data at all and the built-in Improvised Attack, both melee-shaped. Demand: melee_weapon_fact_on_damage_match. (2) WINDOW: this is the attack-damage window — opened on a HIT once damage is ROLLED, and on a RELIABLE floor from a MISS, inside sequenced combat and BEFORE mitigation. So Spined DOES fire on a melee hit whose damage Armor fully absorbs (RAW: \"takes damage\") and on RELIABLE-floor damage from a melee MISS, and does NOT fire on burn, heat, hazard/dangerous terrain, mine detonation, bulldoze or save-based damage, or on any damage outside a turn. Demand: raw_damage_taken_window_vs_rolled_window.",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
