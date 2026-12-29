import { modifier, VAL, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Thrown: "This melee weapon can be thrown at targets within {VAL} spaces. Thrown attacks follow
 * the rules for melee attacks but are affected by cover; additionally, a thrown weapon comes to
 * rest in an adjacent space to its target and must be retrieved as a free action while adjacent to
 * that weapon before it can be used again." Carriers: `mw_tactical_knife` (3), `mw_war_pike` (5),
 * `mw_shock_knife` (5).
 *
 * A recorded tag rider. The engine reads the tag off the frozen weapon: the range gate takes the
 * larger of the weapon's reach and the thrown value (`economy/attackGates.ts`), and the cover fold
 * applies cover to a thrown melee weapon (`resolve/attackModifiers.ts`).
 *
 * The landing (`ll1-readiness` 3.1): an attack at a target beyond the weapon's Threat is a throw,
 * and the weapon lands as a Size 1/2 object beside the target (`thrownLandingSteps`,
 * `resolve/weaponConsume.ts`). Until it is retrieved the weapon can't attack (`checkLoaded`). The
 * Retrieve clause below is its owner's free action while adjacent to it, offered as a deployed
 * action on the landed object (`usableBy: { side: "owner" }`); it despawns the object.
 */
export default {
  id: "tg_thrown",
  effects: [
    modifier({ tag: { name: "thrown", val: VAL } }),
    { kind: "action", activation: "free", name: "Retrieve", usableBy: { side: "owner", within: 1 }, effect: [{ op: "despawn" }] },
  ],
} satisfies OverlayEntry;
