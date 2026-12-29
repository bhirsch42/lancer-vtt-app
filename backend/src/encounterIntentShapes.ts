/**
 * The **intent-shape derivations** the encounter room's pipeline reads off a resolution intent
 * before any dice are drawn: which combatants the intent names (the pre-dice auto-reveal guard's
 * input, read by {@link import("./encounterRoomCore").EncounterRoom} itself) and which actor-side
 * status-legality shape it carries (read by the gate ladder, `./encounterGateLadder`, at arm 9).
 * Pure functions over the wire intent — no room state, no `this`.
 */
import { gatherActions, QUICK_TECH_ACTIVATE_IDS, type CheckActorStatusLegalityArgs, type LoadedOverlay } from "@lancer-vtt/rules";
import { resolutionSource, type EncounterIntent } from "@lancer-vtt/shared";

/**
 * The **named unit target** of a resolution intent, if it has one — the pre-dice auto-reveal
 * guard's input. Only the intent shapes that actually carry a *unit* target answer here: the
 * attack family's `{kind:"unit"|"cell"}` `AttackTarget` (a cell-targeted AoE has no unit to
 * reveal), `request_activate`'s optional bound target, and `request_search`'s searchee. Every
 * other intent (Stabilize/Overcharge/Hide/Grapple/…) only ever acts on its own
 * `actor`/`attacker` — {@link resolutionSource} already covers that half.
 */
function resolutionUnitTarget(intent: EncounterIntent): string | undefined {
  switch (intent.type) {
    case "gm_force":
      return resolutionUnitTarget(intent.intent);
    case "request_attack":
    case "request_barrage":
      return intent.target.kind === "unit" ? intent.target.id : undefined;
    case "request_activate":
      return intent.target;
    case "request_search":
      return intent.target;
    case "request_jockey":
    case "request_ride":
      return intent.target;
    default:
      // `request_jockey_menu`/`request_shake_off` derive their counterpart from state (the
      // Jockeying/Jockeyed partner pointer), not a wire field — same accepted gap as
      // `request_grapple_break`/`request_grapple_release` above (no unit-target auto-reveal
      // for an actor-only-field intent).
      //
      // Three members carry a `target: string` naming a real combatant and are excluded on purpose:
      //   - `request_disarm_mine` / `request_detonate_mine` — the target is a MINE, and the mine's own
      //     resolution owns its reveal (`resolveMineDetonation`'s first step is its `concealed_set`;
      //     a clean disarm removes it). A pre-dice reveal would out a deployer's own hidden mine to
      //     the table ahead of a quiet disarm.
      //   - `request_gm_damage` — being damaged is not acting, and the GM owns concealment directly
      //     (`set_concealed`). Same as a mine burst, which damages concealed units without revealing
      //     them. The decision card's fog gate keys on the decider for this reason
      //     (`sendDecisionPrompt`).
      return undefined;
  }
}

/**
 * Every combatant id a resolution intent **names directly** — its source plus any unit
 * target(s). `request_full_tech` is ONE pick per intent, so it names exactly one target like any
 * other single-target intent. This is the participant set the pre-dice auto-reveal guard checks
 * for concealment before resolving.
 */
export function resolutionParticipants(intent: EncounterIntent): string[] {
  const source = resolutionSource(intent);
  if (intent.type === "gm_force") return resolutionParticipants(intent.intent);
  if (intent.type === "request_full_tech") {
    return [source, intent.target];
  }
  const target = resolutionUnitTarget(intent);
  const named = target !== undefined ? [source, target] : [source];
  // Drop an EMPTY source. `request_gm_damage` has no source combatant at all (the GM is the
  // initiator), so `resolutionSource` honestly returns `""` — and an empty id here would be looked
  // up as a combatant by the auto-reveal guard and the feed-omission check, which is a
  // question about nothing. Filtering is cheaper and clearer than teaching both callers to skip it.
  return named.filter((id) => id !== "");
}

/**
 * The **actor-side status-legality shape** of a standard (non-reaction) resolution intent —
 * maps an intent to {@link CheckActorStatusLegalityArgs}' `isAttack`/`weapon`/`tech`, the same
 * way {@link actionIdForIntent} maps one to its once-per-turn verb id. A `request_attack`'s
 * `reaction: true` case is handled separately by {@link checkReactionStatusLegality} (the
 * Overwatch block, referee-side) — this shape is for every OTHER core-verb intent that reaches
 * the shared gate ladder's status-wall call site (arm 9, `./encounterGateLadder`). Two,
 * DIFFERENT reasons an intent never gets its shape derived here (don't conflate them):
 *   - Hide/Disengage/Shut Down/Boot Up/Engage COMP/CON/Self-Destruct/Search/Grapple
 *     break-release/the deploy-mine family/the six pilot↔mech identity verbs/`end_attack` never
 *     reach the generic seam AT ALL — they dispatch off `resolveIntentAfterReveal` before this
 *     ladder runs and ring `checkActorStatusLegality` themselves, referee-side, in their own gates.
 *   - a GM `gm_force` never reaches the ladder at all: the room routes it to `refereeForce` first.
 * Either way the vacuous `{}` (unblocked) answer is by construction, not because this function
 * excuses anyone.
 *
 * A `request_activate` is tech when it is a built-in Quick Tech, or when `overlay` gives the
 * activated action a `quick_tech` activation or `tech: true` (Wandering Nightmare's Full Tech), so a
 * Jammed or Hack/Slashed actor can't take it.
 */
export function statusLegalityShape(intent: EncounterIntent, overlay: LoadedOverlay): Pick<CheckActorStatusLegalityArgs, "isAttack" | "weapon" | "tech"> {
  switch (intent.type) {
    case "request_attack":
      return { isAttack: true, weapon: intent.weapon, tech: intent.tech };
    case "request_barrage":
      return { isAttack: true, weapon: intent.weapon };
    case "request_activate":
      return {
        tech:
          QUICK_TECH_ACTIVATE_IDS.has(intent.action) ||
          gatherActions({ ownerId: intent.actor, entityId: intent.action, overlay }).some((a) => a.effect.activation === "quick_tech" || a.effect.tech === true),
      };
    case "request_full_tech":
      return { tech: true }; // every Full Tech sub-action is a Quick Tech option — always tech.
    default:
      return {};
  }
}
