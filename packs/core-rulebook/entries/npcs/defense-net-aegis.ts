import { and, modifier, status, UNTIL_REMOVED, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Defense Net (Aegis, System, Recharge 4+, Shield, Full Action), Core p.287: "[rules text omitted]
 *
 *
 *
 *
 *
 *
 *
 * ."
 *
 * A partial mechanization, three clauses matching the compendium's two `actions[]` rows plus a
 * modifier:
 *   - `:0` "Activate Defense Net" (Full): plants `Defense Net` and `Immobilized` on the Aegis and
 *     fires an advisory naming every un-automated half.
 *   - `:1` "Deactivate Defense Net" (Protocol): lifts both, guarded by `has_status(Defense Net)` so
 *     it never strips an Immobilized the net didn't plant.
 *   - A `targetAccuracy: -2` modifier: the slice expressible today, an attack on the Aegis itself
 *     while the net is up from range 4+ ("outside" a Burst 3 centred on it; `range_to`'s `min` is
 *     inclusive). No `match`: RAW covers ranged, melee and tech alike.
 *
 * The modifier reads `who: "target"`/`relativeTo: "target"`, never `"self"`: the attack-modifier
 * fold (`foldAttackModifiers`) binds `self` to the ATTACKER on both sides, so `"self"` would lint
 * clean and never hold. (Siege Armor's `relativeTo: "self"` is right only because `resistance`
 * folds through `foldWide`, which binds `self` to the target.) A defender-side `mod.advisory`
 * never reaches the warnings (`attackModifiers.ts` pushes only the attacker's), so the GM-facing
 * text lives on clause 0's advisory atom.
 *
 * Multi-clause and granted, so it is fired by composite id: a bare id matching several affordances
 * is rejected at the door (`decisions/0176`). Recharge is not authored; the spawn mint freezes the
 * feature's `tg_recharge` onto both affordances, and the Deactivate clause declares
 * `spendsRecharge: false` so ending the net never discharges (RAW: ending it is not using the
 * system). `create_area` isn't used: its only grant
 * is soft cover, which neither matches +2 Difficulty nor follows the Aegis.
 *
 * Open vocabulary demands: `standing_area_confers_modifier` (the +2 Difficulty for everything
 * inside the area, and the allied IMPAIRED/SLOWED immunity with an on-entry cleanse),
 * `suppressCrit` (a target-side facet for "cannot result in critical hits"), and an
 * `on_status_gained`/`on_destroyed` hook to end the net when the Aegis is Stunned, Jammed or
 * destroyed.
 */
const net = status("Defense Net");
const immobilized = status("Immobilized");

export default {
  id: "npcf_defense_net_aegis",
  effects: [
    {
      kind: "action",
      activation: "full",
      effect: [
        net.add("self", UNTIL_REMOVED),
        immobilized.add("self", UNTIL_REMOVED),
        {
          op: "advisory",
          message: "Defense Net is UP — a Burst 3 area centred on the Aegis that moves with it (involuntary movement drags the shield along). AUTOMATED: the Aegis is Immobilized, and ranged/melee/tech attacks against the AEGIS ITSELF that originate 4+ spaces away take +2 Difficulty. NOT AUTOMATED, adjudicate by hand: (1) the same +2 Difficulty for every OTHER character or object standing inside the Burst 3 area; (2) 'and cannot result in critical hits' — no engine facet suppresses a crit, so crits still land; (3) allied characters inside the area gaining IMMUNITY to IMPAIRED and SLOWED, and shedding those conditions when they enter; (4) the net ending on its own when the Aegis is STUNNED, JAMMED or destroyed — end it by hand with the Deactivate Defense Net protocol (npcf_defense_net_aegis:1).",
        },
      ],
    },
    {
      kind: "action",
      activation: "protocol",
      spendsRecharge: false,
      effect: [{ op: "if", cond: net.isOn(), then: [net.remove(), immobilized.remove()] }],
    },
    modifier(
      {
        targetAccuracy: -2,
        advisory: "Defense Net, carrier-side slice: +2 Difficulty on an attack against the Aegis itself that originates outside its own Burst 3 area (attacker at range 4+). The area half — every OTHER character or object inside the Burst — and the 'cannot result in critical hits' clause are NOT automated; see the activation's own advisory.",
      },
      { when: and(net.isOn("target"), { op: "range_to", who: "attacker", relativeTo: "target", min: 4 }) },
    ),
  ],
} satisfies OverlayEntry;
