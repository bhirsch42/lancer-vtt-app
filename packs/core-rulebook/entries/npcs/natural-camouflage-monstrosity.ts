import { modifier, not, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Natural Camouflage (Monstrosity, Trait, optional mutation), Core p.325: "[rules text omitted]
 * ."
 *
 * A partial mechanization in three clauses:
 *   - **ON** (free action): adds the `Natural Camouflage` marker and the real `Invisible`, plus an
 *     advisory telling the GM they own the adjacency gate. Guarded on the marker being off.
 *   - **OFF** (free action): removes both, guarded on the marker being on, so a fire while the
 *     camouflage is down never strips an `Invisible` this trait didn't plant.
 *   - **Soft cover** (modifier, always on): when the engine settles the target's cover at soft,
 *     `targetAccuracy: -1` stacks onto cover's own -1, which is hard cover's number.
 *
 * The feature has no compendium `actions[]`, so it is fired by its bare id, which runs every action
 * clause at once. The two mutually exclusive guards make that a toggle, and without the ON guard
 * the ON advisory would print on the fire that turns the camouflage off. Keep ON at clause index 0:
 * reversed, correctness would rest on `add_status`'s `alreadyQueuedRemoval` carve-out
 * (`effects/interpret.ts`) instead. The marker exists so a Monstrosity Invisible from another source
 * (Burrower) isn't un-hidden by the first fire; the second fire still strips a foreign `Invisible`,
 * which the advisory names.
 *
 * Why the gate is the GM's: every adjacency query (`effects/spatialAnswerer.ts`, the `adjacent_to`
 * predicate) is combatant-to-combatant, and an unanswered spatial predicate reads as false, so an
 * authored terrain gate would never fire.
 *
 * The soft-cover modifier reproduces hard cover's arithmetic, not its identity: the recorded step
 * still says `cover: "soft"`, so flanking and line-of-sight rules for hard cover don't follow. It
 * needs no `ranged` gate because `foldAttackCover` only settles cover on ranged (or thrown)
 * non-tech attacks. It carries no advisory of its own because `foldModifiers` reads `advisory` only
 * on the attacker side, where this target-side modifier never applies; the disclosure rides the ON
 * advisory instead. It stays ungated by the toggle (an orchestrator ruling, revisable): RAW writes
 * the adjacency condition on the Invisible half only.
 *
 * Open vocabulary demands: `terrain_cover_adjacency_query`, `cover_quality_upgrade_facet`.
 */
const camouflage = status("Natural Camouflage");
const invisible = status("Invisible");

export default {
  id: "npcf_natural_camouflage_monstrosity",
  effects: [
    {
      kind: "action",
      activation: "free",
      condition: not(camouflage.isOn()),
      effect: [
        camouflage.add("self", UNTIL_REMOVED),
        invisible.add("self", UNTIL_REMOVED),
        {
          op: "advisory",
          message:
            "NATURAL CAMOUFLAGE is now ON (the marker status \"Natural Camouflage\" + INVISIBLE are both on the Monstrosity, until you take them off with the same feature). WHY THIS IS A GM TOGGLE AND NOT AUTOMATIC: RAW gates the Invisibility on \"while adjacent to any terrain or cover\", and NOTHING in the engine can answer that question. Every adjacency query there is measures COMBATANT footprint to COMBATANT footprint (`spatialAnswerer.ts`'s `adjacent` arm and the `adjacent_to` predicate both read `state.combatants[...]`); there is no combatant-to-terrain and no combatant-to-cover adjacency query anywhere, so an authored `{op:\"spatial\", rel:\"adjacent\"}` gate would silently default to FALSE and this trait would never fire at all. So YOU own the gate: turn it ON when the Monstrosity ends its move next to trees/rubble/a wall, and OFF the moment it steps into the open. Nothing will drop it for you (demand terrain_cover_adjacency_query). WHAT IS AUTOMATED once it is on: INVISIBLE is the real seeded status, not a label — every attack against the Monstrosity draws a 50% pre-roll miss coin, and it can Hide without cover. TWO MORE THINGS TO WATCH. (1) If the Monstrosity is already INVISIBLE from another source (a Burrower mutation, a GM stamp), firing this a second time strips THAT Invisible too — this toggle removes the status, it cannot tell whose it was. (2) THE SOFT-COVER HALF IS A SEPARATE, ALWAYS-ON MODIFIER CLAUSE AND IS NOT GATED BY THIS TOGGLE — it runs whether camouflage is on or off. What it does: whenever the engine's own cover fold settles the target's cover at SOFT (-1) on a ranged attack AGAINST the Monstrosity, it adds a further +1 Difficulty, so the attacker faces -2 in total — hard cover's number, exactly (Core p.325: \"and treats soft cover as hard cover\"). HONEST DIVERGENCE, AND THE ONE THING TO REMEMBER AT THE TABLE: this reproduces hard cover's ARITHMETIC, not its IDENTITY. There is no cover-quality facet on ModifierContribution and cover is computed engine-side before any authored modifier runs, so the recorded to_hit step still reports cover \"soft\". Anything that reads the cover DEGREE rather than the number — a future clause gated on cover \"hard\", hard cover's RAW flanking exception, hard cover blocking line of sight — still sees soft, and you adjudicate those by hand (demand cover_quality_upgrade_facet). The clause carries no advisory of its own, deliberately: an advisory rides the ATTACKER side of the fold (modifiers.ts, atkMods.advisories is its one read site), so on the attack this clause actually modifies — the Monstrosity is the TARGET — the text would be dropped unread, and on an attack it does NOT affect — the Monstrosity shooting at something else in soft cover — it would print as a false statement. This is where that disclosure is true, so this is where it lives.",
        },
      ],
    },
    {
      kind: "action",
      activation: "free",
      condition: camouflage.isOn(),
      effect: [camouflage.remove(), invisible.remove()],
    },
    modifier({ targetAccuracy: -1 }, { match: { cover: "soft" } }),
  ],
} satisfies OverlayEntry;
