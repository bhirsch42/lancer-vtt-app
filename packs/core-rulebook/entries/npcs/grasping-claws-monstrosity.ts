import { modifier, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Grasping Claws (Monstrosity, optional Trait), Core p.325: "[rules text omitted]
 *
 * ."
 *
 * Two attacker-side modifiers, and a third half left to the GM:
 *   - +1 Accuracy scoped to the `grapple` verb. GRAPPLE is a melee attack in RAW (p.72) and in the
 *     engine (`act_grapple` in `MELEE_ACTION_ATTACKS`), so `attackScope` reaches it; the verb scope
 *     keeps it off the HULL break-free and dominance contests, which RAW doesn't touch.
 *     `t_juggernaut:1`'s Ram clause is the same shape.
 *   - +1 Accuracy when the target is the Monstrosity's own grapple `partner` (`target_is`, as
 *     `t_brawler:1` ships). Narrower than `has_status(target, Grappled)`, which would pay out
 *     against anyone grappled anywhere. It also fires when a PC grappled the Monstrosity, because
 *     a grapple is mutual; that's the one over-grant, disclosed in the advisory.
 *   - "BOOST and take reactions while grappling" isn't authored: it would be an exemption from two
 *     hard-coded legality gates (`applyBoost` in `domain/…/handlers/budget.ts`,
 *     `checkReactionStatusLegality` in `statusLegality.ts`) that no overlay facet reaches. Both
 *     advisories tell the GM to allow them by fiat.
 *
 * The two clauses stack (+2) only when the Monstrosity grapples a character it already grapples,
 * which RAW arguably grants too; the entry test pins it. Both are attacker-side, so their
 * `mod.advisory` text reaches the resolution's warnings. Optional feature: a spawn must pass it in
 * `optionalFeatureIds`, or nothing gathers.
 *
 * Open vocabulary demands: `overlay_legality_gate_exemption` (the Boost/reaction half; the mirror
 * of Burrower's `overlay_legality_gate_restriction`) and
 * `has_status_from_source_ordinary_clause_threading` (for "grappled BY it": `carrierSource` isn't
 * threaded on the ordinary modifier fold, so `has_status`'s `source: "carrier"` reads false there).
 */
export default {
  id: "npcf_grasping_claws_monstrosity",
  effects: [
    modifier({
      advisory: "GRASPING CLAWS, the GRAPPLE half (RAW Core p.325): +1 Accuracy is folded into this GRAPPLE, because GRAPPLE resolves through the attack spine as a melee attack (RAW p.72, \"choose an adjacent character and make a melee attack\") and this clause is verb-scoped to it. It does NOT touch the defender's Break Grapple contested HULL check or the same-Size dominance contest, and RAW does not ask it to. NOT AUTOMATED, adjudicate by hand: \"gains the ability to BOOST and take reactions while grappling\". The moment this GRAPPLE hits, the Monstrosity carries Grappled like anyone else, and Grappled's no-Boost / no-reaction half is a HARD-CODED legality gate — `applyBoost` rejects with \"is Slowed/Prone/Grappled\" inside the pure domain reducer, and `checkReactionStatusLegality` rejects with \"is Grappled — no reactions\". No overlay facet exempts a carrier from a legality wall, so the engine will keep refusing both; allow them by GM fiat (demand overlay_legality_gate_exemption).",
      attackScope: { verb: "grapple" },
      attackerAccuracy: 1,
    }),
    modifier(
      {
        advisory: "GRASPING CLAWS, the grappled-target half (RAW Core p.325, \"+1 Accuracy when attacking targets GRAPPLED by it\"): +1 Accuracy folded because this attack's target IS the Monstrosity's own bound grapple partner — the attack fold threads `partner = grapplePartner(state, attacker)` onto every npc-feature modifier, so this is the real bind, not \"any Grappled target\". ENVELOPE, stated because a table can observe it: a Lancer grapple is MUTUAL (both parties carry `Grappled`, each pointing at the other), so this +1 ALSO lands when a PC initiated the grapple ON the Monstrosity, which RAW's \"by it\" would not grant. The distinguishing fact is `StatusInstance.source` (auto-stamped with the grappler), readable only through `has_status` with `source: carrier`, which threads no `carrierSource` on a modifier clause and would read unconditionally false (demand has_status_from_source_ordinary_clause_threading). NOT AUTOMATED: \"gains the ability to BOOST and take reactions while grappling\" — Grappled's no-Boost/no-react half is a hard-coded legality gate (`applyBoost` in the domain reducer, `checkReactionStatusLegality`) that no overlay facet can lift; allow both by GM fiat (demand overlay_legality_gate_exemption).",
        attackerAccuracy: 1,
      },
      { when: { op: "target_is", who: "partner" } },
    ),
  ],
} satisfies OverlayEntry;
