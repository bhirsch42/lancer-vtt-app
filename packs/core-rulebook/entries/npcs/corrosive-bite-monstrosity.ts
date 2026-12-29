import { status, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Corrosive Bite (Monstrosity, optional Trait, Recharge 5+, Full Action), Core p.325: "[rules text omitted]
 *
 * ."
 *
 * One full action on the activation's single `target`:
 *   - `force_save` HULL against the Monstrosity's own save target (`ctx.defaultSaveDc`; RAW
 *     imposes no Difficulty). On a fail, 4/5/6-by-tier `burn` damage, which ignores Armor: RAW
 *     burn deals its damage immediately and then marks it (Core p.66), so the immediate half is
 *     real, and the engine applies the target's Resistance to it (`interpretDamage`'s
 *     `nonAttackResistant`, `decisions/0171`) and marks the burn it took.
 *   - Shredded is planted OUTSIDE `on_fail`, since RAW says "succeed or fail". It lasts the
 *     scene, the closest honest stand-in for "until they regain any HP": it over-holds rather
 *     than under-holds and can't outlive the encounter. The advisory tells the GM to clear it
 *     on any heal.
 *
 * Adjacency is GM-checked (the advisory says so): no shipped action clause gates its own
 * targeting. The compendium action's own `damage`/`add_status` fields are inert display data.
 * The recharge is frozen onto the `:0` affordance at spawn (`decisions/0176`). Optional feature:
 * a spawn must pass it in `optionalFeatureIds`.
 *
 * Open vocabulary demand: `status_expiry_on_hp_regain` (no `StatusExpiry` keys on a heal).
 */
export default {
  id: "npcf_corrosive_bite_monstrosity",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        {
          op: "force_save",
          actor: "target",
          cause: "corrosive_bite",
          stat: "hull",
          on_fail: [
            {
              op: "damage",
              target: "target",
              amount: { tier: [4, 5, 6] },
              dtype: "burn",
            },
          ],
        },
        status("Shredded").add("target", { kind: "scene" }),
        {
          op: "advisory",
          message: "CORROSIVE BITE — two GM adjudications, both on the succeed-or-fail half. (1) TARGETING: RAW applies this to a character ADJACENT to the Monstrosity. This activation does NOT check adjacency (no shipped `kind:\"action\"` clause gates its own targeting legality) — pick an adjacent target. (2) SHREDDED DURATION: SHREDDED itself is real and enforced (a SHREDDED character benefits from neither ARMOR nor RESISTANCE, Core p.78) and it lands SUCCEED OR FAIL, as RAW says. But RAW's duration is \"until they regain any HP\", and no StatusExpiry token expresses an on-heal expiry. It is planted as {kind:\"scene\"} — the closest honest choice, and the only one that cannot leak past the encounter — so CLEAR IT BY HAND the instant the target regains any HP, even 1 (demand: status_expiry_on_hp_regain).",
        },
      ],
    },
  ],
} satisfies OverlayEntry;
