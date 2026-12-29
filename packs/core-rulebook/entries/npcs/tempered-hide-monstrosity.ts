import { and, choice, modifier, not, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Tempered Hide (Monstrosity, Trait, optional mutation), Core p.325: "[rules text omitted]
 * , energy, and [rules text omitted]
 *
 * ."
 *
 * A partial mechanization. A free GM-console action offers the three legal PAIRS (so "exactly
 * two" holds by construction) plus "breach" and "restore"; each pick plants or clears status
 * markers. Three modifiers, one per damage type, grant Resistance while that type's marker is on
 * and "Hide Breached" is off. `who: "self"` is right: `foldedResistance` (`effects/seed.ts`) binds
 * `self` to the carrier being hit, unlike the attack-accuracy fold `npcf_defense_net_aegis` needs
 * `who: "target"` for.
 *
 * GM-driven, in the advisory: the half-HP breach and the restore at full HP. A `stat` predicate
 * compares to a literal only, and half HP is 7/8/9 by tier and moves under templates, so a
 * hardcoded threshold would be wrong; the GM stamps "Hide Breached" instead. The test pins that a
 * Monstrosity at exactly half HP with no marker still resists. The four markers need no status
 * entries of their own.
 *
 * Gotchas: optional mutation, so it fields only via `optionalFeatureIds`. The fixture has no
 * `actions[]`, so the console surfaces by its BARE id through the carried effect-action path, and a
 * bare fire resolves every action clause on the entry: keep exactly one action clause. Its bar row
 * takes the feature's compendium name through `actionRegistry.ts`'s `pilotEffectDisplay`
 * NPC-feature arm (pinned by the test).
 *
 * Open vocabulary demands:
 *   - `stat_vs_stat_predicate`: a `stat` comparand that is another stat or a fraction of one, e.g.
 *     `value: { stat: "maxHp", mult: 0.5 }`, for the breach and restore thresholds.
 *   - `npc_feature_build_time_option_binding`: a pick among authored alternatives bound at spawn,
 *     so "any two" needn't be a GM-stamped marker pair.
 */
const breached = status("Hide Breached");
const hide = {
  kinetic: status("Tempered Hide: Kinetic"),
  energy: status("Tempered Hide: Energy"),
  explosive: status("Tempered Hide: Explosive"),
};
type Resisted = keyof typeof hide;

/** Resist `a` and `b`: plant their markers, clear the third type's and any breach. */
function temper(a: Resisted, b: Resisted) {
  const third = (Object.keys(hide) as Resisted[]).find((t) => t !== a && t !== b)!;
  return [hide[a].add("self", UNTIL_REMOVED), hide[b].add("self", UNTIL_REMOVED), hide[third].remove(), breached.remove()];
}

const pick = choice("npcf_tempered_hide_monstrosity", {
  kinetic_energy: "Tempered against KINETIC + ENERGY (RAW: pick any two) — explosive is not resisted",
  kinetic_explosive: "Tempered against KINETIC + EXPLOSIVE (RAW: pick any two) — energy is not resisted",
  energy_explosive: "Tempered against ENERGY + EXPLOSIVE (RAW: pick any two) — kinetic is not resisted",
  breach: "Hide breached — the Monstrosity is at half its total HP or less; drop the Resistance (GM call: 7/8/9 HP by tier)",
  restore: "Hide re-tempered — HP is back to FULL and the Monstrosity still has STRUCTURE; restore the Resistance",
});

export default {
  id: "npcf_tempered_hide_monstrosity",
  effects: [
    {
      kind: "action",
      activation: "free",
      effect: [
        {
          op: "advisory",
          message:
            "TEMPERED HIDE is GM-DRIVEN in two places, and both are engine gaps rather than authoring choices. (1) \"RESISTANCE to ANY TWO of kinetic, energy, explosive\" is a per-creature BUILD choice, and no overlay vocabulary binds a choice at spawn — so pick one of the three pair options here and the two markers it plants are exactly what the Resistance clauses read; the third type is never resisted. (2) \"If it is reduced to half of its total HP or less, it loses this RESISTANCE\" is NOT automated. A `stat` predicate compares a stat to a LITERAL number only — never to maxHp — and has no tier-scaled form, so the threshold (7 of 14 at tier 1, 8 of 16 at tier 2, 9 of 18 at tier 3, and higher again if a template or an HP bonus moves maxHp) cannot be written down once. YOU must stamp \"Hide Breached\" the moment the Monstrosity drops to half HP or below, and clear it when its HP returns to FULL while it still has STRUCTURE. Until \"Hide Breached\" is on it the Resistance keeps applying — nothing will drop it for you. Re-fire this action and pick \"Hide breached\"/\"Hide re-tempered\", or — when the breaching hit lands on someone else's turn, which this turn-gated activation cannot answer — use `lvtt encounter status add|remove --combatant <ref> --status \"Hide Breached\"`, which the action economy does not gate. This activation itself is bookkeeping, not a printed action: RAW grants the Monstrosity no action for Tempered Hide, so it is authored FREE (0 action points) purely to put the markers one click away.",
        },
        pick.choose({
          kinetic_energy: temper("kinetic", "energy"),
          kinetic_explosive: temper("kinetic", "explosive"),
          energy_explosive: temper("energy", "explosive"),
          breach: [breached.add("self", UNTIL_REMOVED)],
          restore: [breached.remove()],
        }),
      ],
    },
    // Each marked type is resisted until the hide is breached.
    ...(Object.keys(hide) as Resisted[]).map((t) =>
      modifier({ resistance: [t] }, { when: and(hide[t].isOn(), not(breached.isOn())) }),
    ),
  ],
} satisfies OverlayEntry;
