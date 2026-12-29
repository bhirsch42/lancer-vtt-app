import { not, status, UNTIL_REMOVED, type OverlayEntry, type Predicate } from "@lancer-vtt/rules";

/**
 * Cable Winch System (`ms_cable_winch_system`), Quick action: "These cables can be attached to an
 * adjacent character. If the target is Stunned or willing, you automatically succeed; otherwise,
 * they can resist with a successful Hull save. Once attached, you and the target may not move more
 * than 5 spaces away from each other. Either character can tow the other, obeying the normal rules
 * for lifting and dragging, and becoming Slowed while doing so. Any character can remove the cables
 * on a hit with a melee attack or Improvised Attack against Evasion 10. These cables can also be
 * used to drag, pull, or otherwise interact with objects and the environment. They are 5 spaces
 * long and can support a combined Size 6 before they break. Characters can use them to climb
 * surfaces, allowing them to climb without a Speed penalty."
 *
 * The attach, the tether and the tow are mechanized. A Stunned or non-hostile target is attached outright;
 * anyone else makes a Hull save and is attached on a fail. "Willing" is read as not hostile, as for
 * `ms_stasis_generator`, since the engine has no consent model. Attaching plants "Cable Winch
 * Attached" on the target with the carrier as `partner` (`entries/statuses/cable-winch-attached.ts`),
 * and the engine reads that status as the 5-space tether: neither end may voluntarily move more
 * than 5 spaces from the other (`TETHERED_STATUS`, `move_token`). A push can still stretch it.
 *
 * Towing (`ll1-features` 9.4): the carrier's second action (`ms_cable_winch_system:1`, free), Tow,
 * aimed at the end its cables hold, plants "Towing" on itself with that end as `partner`
 * (`entries/statuses/towing.ts`); the third (`:2`, free), Stop Towing, removes it. The attach is
 * `:0`. While towing the carrier is Slowed and can't take reactions, and the towed end
 * follows its moves, mirrored like a grapple drag, when it is at most twice the carrier's Size;
 * the tether then never stretches. A heavier end does not follow, and the tether holds as before.
 *
 * Objects (`ll1-readiness` 2.8): "These cables can also be used to drag, pull, or otherwise interact
 * with objects." An object (not a character) is attached outright, with no save, and Tow drags it
 * like any towed end. The Size-6 limit: "They … can support a combined Size 6 before they break."
 * An attach whose two ends' Sizes sum past 6 doesn't take, and leaves an advisory; nothing ever
 * grows a Size mid-tow, so the check at attach is the only one.
 *
 * GM-driven: adjacency when the target is chosen.
 *
 * Open vocabulary demands (all steps):
 * - The towed end towing the carrier back ("either character can tow the other"): the Tow action
 *   rides the winch, so only its carrier takes it; the GM can plant "Towing" on the other end.
 * - `remove_status_on_attack_fixed_evasion`: removing the cables with a melee or Improvised Attack
 *   hit against a fixed Evasion 10, by any character.
 * - `climb_without_speed_penalty`: the engine has no climbing to waive a penalty from.
 */
const attach = status("Cable Winch Attached");
const attachAtom = { ...attach.add("target", UNTIL_REMOVED), partner: "self" as const };
const towing = status("Towing");

/** The two ends' Sizes sum past 6: a carrier of Size `s` against a target larger than 6 - `s`. */
const pastSix: Predicate = {
  op: "or",
  preds: [0.5, 1, 2, 3].map((s) => ({
    op: "and",
    preds: [
      { op: "stat", who: "self", stat: "size", cmp: "==", value: s },
      { op: "stat", who: "target", stat: "size", cmp: ">", value: 6 - s },
    ],
  })),
};

export default {
  id: "ms_cable_winch_system",
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "if",
          cond: pastSix,
          then: [{ op: "advisory", message: "CABLE WINCH: the two ends sum past Size 6, so the cables can't hold them; nothing attaches." }],
          else: [
            {
              op: "if",
              cond: {
                op: "or",
                preds: [status("Stunned").isOn("target"), not({ op: "hostile_to", who: "target", relativeTo: "self" }), not({ op: "has_capability", who: "target", capability: "character" })],
              },
              then: [attachAtom],
              else: [{ op: "force_save", actor: "target", stat: "hull", on_fail: [attachAtom] }],
            },
          ],
        },
      ],
    },
    {
      kind: "action",
      activation: "free",
      condition: attach.isOn("target", { actor: "self" }),
      effect: [{ ...towing.add("self", UNTIL_REMOVED), partner: "target" as const }],
    },
    { kind: "action", activation: "free", condition: towing.isOn("self"), effect: [towing.remove("self")] },
  ],
} satisfies OverlayEntry;
