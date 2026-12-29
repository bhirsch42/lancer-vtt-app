/**
 * The encounter room's **pre-roll projection** — `projectEncounterFor` plus the three ephemeral
 * discovery sidecars a broadcast carries (`preRollChoices`, `optInRiders`, `optInActionRiders`).
 *
 * Pure over an explicit context, following the shape `./encounterEphemeralBroadcast.ts`'s header
 * settles (`decisions/0159`): one context type per concern, carrying only that concern's seams,
 * never mutable room state; the context first, then the call's own arguments; and the doc comments
 * travel with the code they document.
 *
 * ## Two shape decisions this module makes, and why
 *
 * - **The viewer is one argument, not two.** The room-side method was
 *   `(state, viewerSlot, role)`; prefixing a context would make four parameters and trip the
 *   repo's `max-params-3` oxlint rule (`CODE_STYLE.md`, gated on push by `.githooks/pre-push`).
 *   Rather than sweep the call's real arguments into a payload bag, `viewerSlot` + `role` fold
 *   into a single {@link ProjectionViewer} — the two fields are one cohesive fact ("whose view is
 *   this"), they are already paired by `projectEncounterFor`'s own signature, and `state` (the
 *   thing being projected) stays a parameter in its own right.
 * - **Probe-failure reporting crosses as a CALLBACK, not as state.** The dedupe set behind
 *   `warnProbeFailure` (`EncounterRoom.probeFailuresLogged`) is genuinely mutable room state, and
 *   mutable state never travels in a context. What travels is
 *   {@link PreRollProjectionContext.reportProbeFailure} — the *reporting seam*. The room keeps the
 *   set, keeps the dedupe rule, and keeps the log line; this module only says which probe failed
 *   for which combatant and key.
 */
import {
  projectEncounterFor,
  isItemDestroyed,
  weaponInstanceKey,
  type EncounterState,
  type CombatantId,
  type ActorRole,
  type ProjectedEncounterState,
  type PreRollChoicePrompt,
  type OptInRiderPrompt,
  type OptInActionRiderPrompt,
} from "@lancer-vtt/domain";
import {
  previewAttackDeclaredChoice,
  previewOptInRiders,
  previewOptInActionRiders,
  sparesAllies,
  stateSelectedProfile,
  type LoadedOverlay,
} from "@lancer-vtt/rules";

/**
 * The seams the pre-roll projection needs, and nothing else.
 *
 * - `overlay` — the loaded action overlay every probe resolves authored content through
 *   (`EncounterRoomArgs.overlay`); a `readonly` injected collaborator, not state.
 * - `reportProbeFailure` — where a caught probe failure goes. The room backs this with
 *   `EncounterRoom.warnProbeFailure`, which owns the once-per-`(probe, combatantId, key)` dedupe
 *   set. See this module's header for why the reporting crosses as a callback rather than as a
 *   shared set.
 */
export type PreRollProjectionContext = {
  overlay: LoadedOverlay;
  reportProbeFailure(args: { probe: string; combatantId: CombatantId; key: string; error: unknown }): void;
}

/** Whose view this projection is for — the `(viewerSlot, role)` pair `projectEncounterFor` takes. */
export type ProjectionViewer = {
  slot: string;
  role: ActorRole;
}

/**
 * Derive an `OptInRiderPrompt.label` from a clause's own `name` (`"stormbringer_prone"` →
 * `"Stormbringer Prone"`). A stand-in until an authored, human-written label exists per carrier.
 */
function humanizeOptInName(name: string): string {
  return name
    .split(/[_\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * `projectEncounterFor` plus the pre-roll-choices projection
 * (`ProjectedEncounterState.preRollChoices`). Reuses the
 * engine's `on_attack_declared` gather (`previewAttackDeclaredChoice`, one probe per
 * visible combatant's frozen weapon) rather than a parallel predicate walker.
 * Computed AFTER fog-of-war redaction — over `projected.combatants`, not the raw
 * `state` — so a concealed combatant's weapon options never leak. **Ephemeral**: the
 * *projected sidecar itself* rides this broadcast's return value only — never persisted,
 * never folded back onto `CombatantBase.weapons`, never put on the wire outside this one
 * broadcast. Each probe is wrapped in its own `catch` so a discovery bug in one weapon's
 * authored content can never break the whole broadcast for every socket — but a caught
 * failure is not silent: it is
 * logged server-side, once per `(probe, combatantId, weapon/action key)`, via
 * {@link PreRollProjectionContext.reportProbeFailure} (the room's own `warnProbeFailure`).
 * That log line is the one thing about a probe failure that IS
 * logged; the projected data it would have produced still isn't (there is none — the
 * un-projected prompt falls through to the ordinary live mid-resolution prompt instead,
 * same as any other un-projected case). Returns `projected` unchanged (reference-identity
 * preserved) when nothing projects, matching `projectEncounterFor`'s own
 * identity-when-nothing-changed contract.
 *
 * A THIRD sidecar, `optInActionRiders`, is computed in this same function — see its own
 * inline comment below for why it takes a genuinely different shape from the other two
 * (per-combatant, not per-weapon).
 */
export function projectWithPreRollChoices(
  ctx: PreRollProjectionContext,
  state: EncounterState,
  viewer: ProjectionViewer,
): ProjectedEncounterState {
  const projected = projectEncounterFor(state, viewer.slot, viewer.role);
  const preRollChoices: Record<CombatantId, Record<string, PreRollChoicePrompt[]>> = {};
  // The sibling `requiresOptIn` rider sidecar, computed
  // in the SAME loop as `preRollChoices` (same combatants, same weapons, same per-weapon
  // defensive try/catch) but via a genuinely different engine seam: `previewOptInRiders`
  // statically enumerates `on_hit`/`on_crit` riders (target-gated, outcome-gated — the probe
  // `previewAttackDeclaredChoice` uses can't reach them at all, see that function's own doc),
  // rather than firing a synthetic `on_attack_declared` event.
  const optInRiders: Record<CombatantId, Record<string, OptInRiderPrompt[]>> = {};
  // The ACTION-family sibling of `optInRiders`
  // above (`ProjectedEncounterState.optInActionRiders`'s own doc has the full contract).
  // Keyed by `actionId`, not `weaponInstanceKey`, and populated PER COMBATANT rather than
  // per weapon — `on:"action"` riders (Boost's Flying) gate on the action taken, not on any
  // weapon, so this sidecar must not be nested inside the `"weapons" in c.base` guard below,
  // which would silently skip every weaponless combatant (an unarmed NPC, a Boost-only pilot
  // gear carrier with no gun) even though it can Boost too.
  const optInActionRiders: Record<CombatantId, Record<string, OptInActionRiderPrompt[]>> = {};
  // The state-selected firing profile of each weapon whose overlay picks it by state
  // (`ProjectedEncounterState.activeProfiles`). A pure read of state, so no probe guard.
  const activeProfiles: Record<CombatantId, Record<string, string>> = {};
  // Weapons that spare the wielder's allies (`ProjectedEncounterState.sparingWeapons`).
  const sparingWeapons: Record<CombatantId, string[]> = {};
  for (const c of Object.values(projected.combatants)) {
    // Its own try/catch — a discovery bug in one carrier's action-family content must never
    // suppress this combatant's OTHER sidecars below, or any other combatant's entry here
    // (same defensive contract as every other probe in this function).
    try {
      const perAction = previewOptInActionRiders({ state, carrierId: c.id, overlay: ctx.overlay });
      const perActionPrompts: Record<string, OptInActionRiderPrompt[]> = {};
      for (const [actionId, riders] of Object.entries(perAction)) {
        perActionPrompts[actionId] = riders.map((r) => ({ key: r.key, name: r.name, label: humanizeOptInName(r.name), default: r.optInDefault }));
      }
      if (Object.keys(perActionPrompts).length > 0) optInActionRiders[c.id] = perActionPrompts;
    } catch (e) {
      // Never let a discovery bug break the broadcast — but say so.
      // No per-weapon key exists for this per-combatant probe, so the dedupe/log key is a
      // fixed sentinel rather than a weapon instance key.
      ctx.reportProbeFailure({ probe: "previewOptInActionRiders", combatantId: c.id, key: "(actions)", error: e });
    }
    // Field-masking does not happen on the wire — `projected.combatants` is never a
    // `MaskedCombatant`/`HpHiddenCombatant`, so `"weapons" in c.base` is universally true and
    // this guard is VESTIGIAL: every hostile's weapons get probed on every broadcast (a modest,
    // accepted perf cost — a 6-NPC/2-weapon fight across 4 sockets is ~48 probes/broadcast).
    // Left in place rather than narrowed to viewer-controlled units — that would be new
    // behavior nobody asked for. Correctness is unaffected either way: this data ships anyway.
    if (!("weapons" in c.base) || !c.base.weapons || c.base.weapons.length === 0) continue;
    const perWeapon: Record<string, PreRollChoicePrompt[]> = {};
    const perWeaponOptIn: Record<string, OptInRiderPrompt[]> = {};
    const perWeaponProfile: Record<string, string> = {};
    for (const w of c.base.weapons) {
      const key = weaponInstanceKey(w);
      const active = stateSelectedProfile({ state, actorId: c.id, weapon: w, overlay: ctx.overlay });
      if (active !== undefined) perWeaponProfile[key] = active.id;
      if (sparesAllies(ctx.overlay, w.id) !== undefined) (sparingWeapons[c.id] ??= []).push(key);
      // A weapon System Trauma destroyed can't be fired, so it has no pre-roll prompts — and
      // `selectWeapon` throws for a named destroyed key, which would otherwise surface here as a
      // probe failure on every broadcast.
      if (isItemDestroyed(state.combatants[c.id]?.current.resources, key)) continue;
      // Two INDEPENDENT probes per weapon — a throw in one must never suppress the other
      // (each has its own try/catch, no shared `continue`). `previewAttackDeclaredChoice`
      // itself calls `previewOptInRiders` internally (to assume acceptance of every rider so a
      // gated clause's inner `choose` is still discoverable — see its own doc), so this
      // weapon's `requiresOptIn` handlers get gathered TWICE per broadcast (once here for
      // `optInRiders`, again inside
      // `previewAttackDeclaredChoice`). Accepted for correct-by-default; a future perf pass
      // could thread this call's own `riders` result into `previewAttackDeclaredChoice`
      // instead of letting it re-derive them, to drop the duplicate gather.
      try {
        const found = previewAttackDeclaredChoice({ state, attackerId: c.id, weapon: key, overlay: ctx.overlay });
        if (found) perWeapon[key] = [found];
      } catch (e) {
        // Never let a discovery bug break the broadcast — but say so.
        ctx.reportProbeFailure({ probe: "previewAttackDeclaredChoice", combatantId: c.id, key, error: e });
      }
      try {
        const riders = previewOptInRiders({ state, attackerId: c.id, weapon: key, overlay: ctx.overlay });
        if (riders.length > 0) {
          perWeaponOptIn[key] = riders.map((r) => ({ key: r.key, name: r.name, label: humanizeOptInName(r.name), default: r.optInDefault }));
        }
      } catch (e) {
        // Same defensiveness: a discovery bug in one weapon must never break the whole
        // broadcast — but say so.
        ctx.reportProbeFailure({ probe: "previewOptInRiders", combatantId: c.id, key, error: e });
      }
    }
    if (Object.keys(perWeapon).length > 0) preRollChoices[c.id] = perWeapon;
    if (Object.keys(perWeaponOptIn).length > 0) optInRiders[c.id] = perWeaponOptIn;
    if (Object.keys(perWeaponProfile).length > 0) activeProfiles[c.id] = perWeaponProfile;
  }
  // Reference-identity preserved when NONE of the three sidecars project anything, matching
  // `projectEncounterFor`'s own identity-when-nothing-changed contract (this function's own
  // doc) — only spread a new object when at least one of the three maps is non-empty.
  if (Object.keys(preRollChoices).length === 0 && Object.keys(optInRiders).length === 0 && Object.keys(optInActionRiders).length === 0 && Object.keys(activeProfiles).length === 0 && Object.keys(sparingWeapons).length === 0) return projected;
  return {
    ...projected,
    ...(Object.keys(preRollChoices).length > 0 ? { preRollChoices } : {}),
    ...(Object.keys(optInRiders).length > 0 ? { optInRiders } : {}),
    ...(Object.keys(optInActionRiders).length > 0 ? { optInActionRiders } : {}),
    ...(Object.keys(activeProfiles).length > 0 ? { activeProfiles } : {}),
    ...(Object.keys(sparingWeapons).length > 0 ? { sparingWeapons } : {}),
  };
}
