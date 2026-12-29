import { and, not, or, status, type EffectAtom, type OverlayEntry } from "@lancer-vtt/rules";

/**
 * Black Thumb rank 1 (Flesh to Metal), Long Rim: "You treat DISMOUNT as a quick action instead of a
 * full action. When you DISMOUNT, your pilot gains a personal shield. The next time your pilot
 * would take damage, reduce that damage to 0, then the shield disperses. Otherwise, it disperses at
 * the end of the scene. You can only have one personal shield at once, and any shields created
 * replace the last one."
 *
 * The source is `@massif/long-rim-data` 1.2.2 (`lib/talents.json`), the only authority for Long Rim
 * meaning and numbers (`decisions/0122`); it is an npm dependency an update can bump, so re-check
 * against the pinned version.
 *
 * One trigger on `act_dismount` adds the `Personal Shield` status, which carries the whole shield
 * mechanism, until the end of the scene (RAW's own expiry). It lands on `target`, the pilot the
 * Dismount just spawned: the talent rides the mech (`pilotEffectIds`), and an on-foot pilot carries
 * no talents (`spawn/pilot.ts`), but status handlers gather off the status instance, so the pilot
 * needs only the status. `refereeSharedGateAction`'s dismount arm fires the trigger with the pilot
 * as `primaryTarget`. "One shield at a time" holds structurally: `add_status` is a no-op on a name
 * already present, and the two instances would be identical anyway.
 *
 * Known approximations, all in the `Personal Shield` status: an attack hit that deals 0 anyway still
 * disperses it, and attack damage disperses it only during a turn (`gatherReaction` needs an acting
 * turn). Non-attack damage (burn, dangerous terrain, GM damage) is nullified and disperses it too.
 *
 * The Full→Quick DISMOUNT cost is a standing `actionCost` modifier: `intentCost` prices Dismount
 * as Quick for the carrier, and the referee's spend charges what was priced. The engine still ends
 * the mech's turn on Dismount and stamps the new pilot activated, so the discount shows as a
 * Dismount that fits after another Quick action.
 *
 * It lives in `packs/core-rulebook` although the pack `enriches` the core book: `enriches` is
 * declarative, and the boot content gate resolves ids against the merged compendium, core plus
 * Long Rim (`loadBasePacks`).
 */
const rank1 = {
  id: "t_black_thumb:1",
  effects: [
    { kind: "modifier", mod: { actionCost: { action: "dismount", activation: "quick" } } },
    {
      kind: "triggered",
      on: "action",
      match: { family: "action", actionId: "act_dismount" },
      effect: [{ op: "add_status", status: "Personal Shield", target: "target", until: { kind: "scene" } }],
    },
  ],
} satisfies OverlayEntry;

/**
 * Black Thumb rank 2 (Rodeo): "As a protocol, you give up the controls, pop the hatch on your mech
 * and partly climb out, starting a BLACK THUMB RODEO and gaining a personal shield (as above).
 * While in rodeo, your pilot is immune to involuntary movement, occupies your mech's space and
 * moves when it moves. [...] If you lose your personal shield for any reason, you are immediately
 * forced back inside your mech, ending the effect, and you cannot start a rodeo again on your
 * following turn. You can also end a rodeo as a quick action on any of your turns. While in rodeo,
 * your pilot can only take the Extinguish, Field Repair, or Rig Vents actions granted by Black
 * Thumb." Same source and version pin as rank 1.
 *
 * Five named action clauses, one bar row each (`<id>#<name>`), on the mech that carries the talent:
 * - **Rodeo** (protocol): `begin_rodeo` mints the pilot on the mech's cell as a targetable rider
 *   paired with the mech (`rodeo.ts`), plus the `Personal Shield` until the end of the scene. Gated
 *   off while a rodeo runs and while `Rodeo Lockout` holds. The rider's own status, `Rodeo Rider`,
 *   carries the movement immunity and the forced end.
 * - **End Rodeo** (quick): `end_rodeo` with no lockout.
 * - **Extinguish**, **Field Repair**, **Rig Vents** (full, rodeo only): the mech's repairs. "Conditions
 *   that were self inflicted cannot be cleared": a status is cleared only when its instance's
 *   `source` is not the mech itself; each choice is the RAW "either X or Y".
 *
 * The mech is the actor of these actions: the rider never takes a turn (it is not in `order`). "The
 * mech [...] will idle" is the engine's status walls: a mech carrying `Black Thumb Rodeo` makes no
 * voluntary move, no reaction, and no action but this talent's (`statusLegality.ts`).
 *
 * Disclosed approximations:
 * - Burn carries no source, so Extinguish clears self-inflicted Burn too.
 * - Handing control to an NHP as part of the protocol is not modelled.
 */
const rodeo = status("Black Thumb Rodeo");
const lockout = status("Rodeo Lockout");
const inRodeo = rodeo.isOn();

/**
 * Clear `name` from the mech unless the mech inflicted it on itself: its instance's `source` is the
 * mech, or the id of one of its own items that stamps the status with it: Expanded Compartment's
 * hand-over penalty, and the Assault Cannon's and Leviathan's spin-up Slowed.
 */
const SELF_STAMPING_ITEMS = ["ms_expanded_compartment", "mw_assault_cannon", "mw_leviathan_heavy_assault_cannon"];

function clearUnlessSelfInflicted(name: string): EffectAtom {
  const s = status(name);
  const selfInflicted = or(s.isOn("self", { actor: "self" }), ...SELF_STAMPING_ITEMS.map((id) => s.isOn("self", { id })));
  return { op: "if", cond: and(s.isOn(), not(selfInflicted)), then: [s.remove()] };
}

/** "clears either `a` or `b`": the mech's controller picks one. */
function clearEither(prompt: string, a: string, b: string): EffectAtom {
  return {
    op: "choose",
    prompt,
    options: [
      { id: a.toLowerCase(), label: `Clear ${a}`, effect: [clearUnlessSelfInflicted(a)] },
      { id: b.toLowerCase(), label: `Clear ${b}`, effect: [clearUnlessSelfInflicted(b)] },
    ],
  };
}

const rank2 = {
  id: "t_black_thumb:2",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      name: "Rodeo",
      condition: and(not(inRodeo), not(lockout.isOn())),
      effect: [{ op: "begin_rodeo", rider_statuses: [{ status: "Personal Shield", until: { kind: "scene" } }] }],
    },
    { kind: "action", activation: "quick", name: "End Rodeo", condition: inRodeo, effect: [{ op: "end_rodeo" }] },
    {
      kind: "action",
      activation: "full",
      name: "Extinguish",
      condition: inRodeo,
      effect: [{ op: "clear_burn", target: "self" }, status("Extinguished").add("self", { kind: "turn", edge: "start", who: "source" })],
    },
    {
      kind: "action",
      activation: "full",
      name: "Field Repair",
      condition: inRodeo,
      effect: [{ op: "overshield", value: 2, target: "self" }, clearEither("t_black_thumb_field_repair", "Slowed", "Immobilized")],
    },
    {
      kind: "action",
      activation: "full",
      name: "Rig Vents",
      condition: inRodeo,
      effect: [{ op: "add_heat", amount: -2, target: "self" }, clearEither("t_black_thumb_rig_vents", "Impaired", "Jammed")],
    },
  ],
} satisfies OverlayEntry;

export default [rank1, rank2];
