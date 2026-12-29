/**
 * Pure rendering + lookup helpers for the `lvtt encounter` CLI's read paths
 * (`ls`/`show`) and for resolving a `--combatant <ref>` to an id. No I/O, no
 * socket — deterministic functions of an `EncounterState`, so they're directly
 * unit-tested. Mirrors `roster-view.ts` for the roster domain.
 */
import type { Combatant, CombatantId, EncounterState, StatusInstance, UnitActivationState, WeaponProfile } from "@lancer-vtt/domain";
import { sideOf, ableUnactedOnSide, activationCountsOnSide, perUnitState, activeActor, maxActivations, weaponInstanceKey, formatWeaponCandidate, isItemDestroyed } from "@lancer-vtt/domain";
import { isMeleeActionAttack, legalTechAttackWeaponIds } from "@lancer-vtt/rules";
import { resolveByRef } from "./argHelpers";

/**
 * Render one status instance for the CLI: its name, plus `(expiry)` when the
 * instance carries a non-default duration (a timed effect) — a plain
 * `until_removed` (the manual-tier default) renders bare so existing output stays
 * unchanged for GM-applied statuses.
 */
function renderStatus(s: StatusInstance): string {
  return s.expiry.kind === "until_removed" ? s.name : `${s.name} (${formatExpiry(s.expiry)})`;
}

/**
 * Render a {@link StatusInstance.expiry} back to a flat-string label for readable CLI output.
 * A `save_ends` carrying its causing HASE axis (`decisions/0163` D4) renders `save_ends:<stat>`
 * (e.g. `save_ends:hull`) so a GM reading `encounter show` can see WHAT the re-save rolls
 * against, not just that one happens; a bare, axis-less `save_ends` (D5) renders unchanged.
 */
function formatExpiry(e: StatusInstance["expiry"]): string {
  if (e.kind === "turn") return `${e.who}_next_turn_${e.edge}`;
  if (e.kind === "save_ends" && e.stat !== undefined) return `save_ends:${e.stat}`;
  return e.kind;
}

/**
 * Resolve a `--combatant <ref>` to a combatant in the encounter. `ref` matches
 * an exact combatant id first, else a case-insensitive substring of the name.
 * Returns `undefined` when nothing matches; the caller surfaces a clean error.
 * (Ambiguous name matches resolve to the first in turn order — the CLI prefers
 * an id for precision, and a script threads the id from `add`'s JSON output.)
 */
export function findCombatant(state: EncounterState, ref: string): Combatant | undefined {
  // Candidate order: turn order first (stable, GM-meaningful), then any
  // stragglers not in the order — the original traversal, preserved as the seam.
  const candidates = function* (): Generator<Combatant> {
    for (const id of state.order) {
      const c = state.combatants[id];
      if (c) yield c;
    }
    for (const c of Object.values(state.combatants)) {
      if (!state.order.includes(c.id)) yield c;
    }
  };
  const res = resolveByRef(ref, {
    byId: (id) => state.combatants[id],
    candidates,
    fields: (c) => [c.name],
    idOf: (c) => c.id,
  });
  return res && "match" in res ? res.match : undefined;
}

/** The outcome of resolving a `--weapon <ref>` against a combatant's frozen loadout. */
export type WeaponRefResolution =
  | { ok: true; key: string | undefined }
  | { ok: false; error: string };

/** Build the ambiguous-match reject, sharing the candidate-list format the server wall uses. */
function ambiguousWeapon(atk: Combatant, ref: string, matches: WeaponProfile[]): WeaponRefResolution {
  return {
    ok: false,
    error: `"${ref}" matches ${matches.length} weapons on ${atk.name}'s loadout — which one? candidates: ${matches.map(formatWeaponCandidate).join(", ")}`,
  };
}

/**
 * Resolve a `--weapon <ref>` to
 * the canonical **instance key** `attack`/`barrage` send over the wire — the CLI-side humane
 * addressing grammar layered in front of the server's weapon-on-loadout wall
 * (`checkAttackWeapon`/`checkBarrageOpener`, `@lancer-vtt/rules`' `economy.ts`), mirroring the
 * combatant-ref precedent ({@link resolveByRef}/{@link findCombatant} above). Three loadout
 * tiers, tried **in order** — the first tier with any match wins (an earlier tier is never
 * shadowed by a later one) — plus a fourth, non-loadout tier for tech-attack action ids:
 *
 *   1. **exact instance key** (`0:0`, `manual:3`, `integrated:0`) — unique by construction,
 *      never ambiguous.
 *   2. **exact compendium id** (`mw_vulture_dmr`) — ambiguous when 2+ mounts share it (two
 *      mounts of the same weapon type).
 *   3. **case-insensitive name substring** (`vulture`) — ambiguous when 2+ match.
 *   4. **a legal tech-attack action id** — the SAME admitted
 *      set {@link "@lancer-vtt/rules".legalTechAttackWeaponIds} computes for the server wall:
 *      the builtins (`act_invade`, derived off `QUICK_TECH_OPTIONS`, never restated here) union
 *      the attacker's own frozen `base.techAttackActions` keys (a system-granted tech attack
 *      like `ms_markerlight:0`). Checked **last**, after all three loadout tiers have already
 *      missed — a real loadout weapon that happens to share an id/name with a tech-attack id
 *      always wins the loadout tiers first, so this can never shadow one.
 *
 * `ref === undefined` passes straight through unresolved — the server's `selectWeapon`
 * auto-select (sole weapon) / `FALLBACK_WEAPON` (weaponless) still applies;
 * a 2+-weapon omission rejects at the SERVER wall, not here (this function has no opinion
 * on "did you mean to omit it"). A built-in melee-action id (Ram/Grapple/Improvised Attack,
 * {@link isMeleeActionAttack}) also passes straight through before any tier runs — it's a
 * synthetic action id, not a loadout ref, so no tier would ever match it anyway. An ambiguous
 * ref (tier 2 or 3) is a hard, **local** reject — before any round-trip — carrying the SAME
 * candidate list ({@link formatWeaponCandidate}) the server's own reject uses, so it doubles as
 * key-discovery at the moment of need. No match anywhere (loadout or tech-attack id) is a plain
 * "no weapon matching" reject — an unknown/typo ref never silently passes through; only ids this
 * function can positively verify (a loadout entry or a legal tech-attack id) resolve. An
 * `attack --tech` caller appends {@link techAttackIdsHint} to that reject.
 */
export function resolveWeaponRef(state: EncounterState, atk: Combatant, ref: string | undefined): WeaponRefResolution {
  if (ref === undefined || isMeleeActionAttack(ref)) return { ok: true, key: ref };
  const weapons = atk.base.weapons ?? [];
  // Tier 1: exact instance key — unique by construction (no ambiguity possible).
  const byKey = weapons.find((w) => weaponInstanceKey(w) === ref);
  if (byKey) return { ok: true, key: weaponInstanceKey(byKey) };
  // Tier 2: exact compendium id.
  const byId = weapons.filter((w) => w.id === ref);
  if (byId.length === 1) return { ok: true, key: weaponInstanceKey(byId[0]!) };
  if (byId.length > 1) return ambiguousWeapon(atk, ref, byId);
  // Tier 3: case-insensitive name substring.
  const needle = ref.toLowerCase();
  const byName = weapons.filter((w) => w.name.toLowerCase().includes(needle));
  if (byName.length === 1) return { ok: true, key: weaponInstanceKey(byName[0]!) };
  if (byName.length > 1) return ambiguousWeapon(atk, ref, byName);
  // Tier 4: a legal tech-attack action id (builtin or system-granted) — checked only after every
  // loadout tier missed, so a same-named loadout weapon always shadows a tech-attack id, never
  // the reverse.
  if (legalTechAttackWeaponIds(state, atk.id).has(ref)) return { ok: true, key: ref };
  return { ok: false, error: `no weapon matching "${ref}" on ${atk.name}'s loadout` };
}

/**
 * The tech-attack ids `atk` can fire with `attack --tech --weapon <id>`: exactly
 * {@link "@lancer-vtt/rules".legalTechAttackWeaponIds} (the server wall's admitted set), builtins
 * first. The discovery list the `--tech` rejects and `show` print.
 */
export function techAttackIds(state: EncounterState, atk: Combatant): string[] {
  return [...legalTechAttackWeaponIds(state, atk.id)];
}

/** `tech-attack ids: act_invade, ms_markerlight:0` — the phrase every `--tech` reject appends. */
export function techAttackIdsHint(state: EncounterState, atk: Combatant): string {
  return `tech-attack ids for ${atk.name}: ${techAttackIds(state, atk).join(", ")}`;
}

/** Render a combatant's anchor cell for display (`q,r` hex / `x,y` square), or `unplaced`. */
function posLabel(c: Combatant): string {
  if (c.pos == null) return "unplaced";
  return c.pos.grid === "hex" ? `${c.pos.q},${c.pos.r}` : `${c.pos.x},${c.pos.y}`;
}

/** One-line summary of a combatant for `ls`. */
export function combatantSummary(c: Combatant): string {
  const hp = `${c.current.hp}/${c.base.maxHp} HP`;
  const heat = c.base.maxHeat === undefined ? "" : ` ${c.current.heat ?? 0}/${c.base.maxHeat} heat`;
  // Consequence tracks — shown only when the combatant has them.
  const structure =
    c.base.maxStructure === undefined
      ? ""
      : ` ${c.current.structure ?? c.base.maxStructure}/${c.base.maxStructure} struct`;
  const stress =
    c.base.maxStress === undefined ? "" : ` ${c.current.stress ?? c.base.maxStress}/${c.base.maxStress} stress`;
  // Marked burn — a mark, not a track (no max), so it prints as a bare count and is **absent
  // at 0** rather than printing `0 burn` on every unit. Deliberately rendered after the
  // tracks and not beside `heat`: burn is damage-on-a-timer, heat is its own track, and the
  // whole point of surfacing it is that the two stop reading as the same thing.
  const burn = (c.current.burn ?? 0) > 0 ? ` ${c.current.burn} burn` : "";
  const statuses = c.statuses.length > 0 ? ` [${c.statuses.map(renderStatus).join(", ")}]` : "";
  // The token's anchor cell — the tactical position the move budget governs.
  const pos = ` @ ${posLabel(c)}`;
  // A map asset names its catalogue id beside its kind (`decisions/0193`).
  const kind = c.assetId === undefined ? c.kind : `${c.kind}, asset ${c.assetId}`;
  return `${c.id}\t${c.name} (${kind}) — ${hp}${heat}${structure}${stress}${burn}${statuses}${pos}`;
}

/** A side label for display: PC = the player side, NPC = the GM side. */
function sideLabel(side: "pc" | "npc"): string {
  return side === "pc" ? "PC" : "NPC";
}

/**
 * The per-unit activation-state marker (the four RAW states the
 * `perUnitState` selector exposes): `▶` ACTIVE (mid-turn), `•` READY (legal to activate
 * now), `✓` ACTIVATED (ended its turn), ` ` ON DECK (un-acted, not yet activatable).
 */
function activationMarker(s: UnitActivationState): string {
  switch (s) {
    case "active": return "▶";
    case "ready": return "•";
    case "activated": return "✓";
    case "on_deck": return " ";
  }
}

/**
 * The multi-activation badge — `act
 * <used>/<max>` for a unit whose {@link maxActivations} exceeds the RAW default of
 * 1 (an ELITE/ULTRA NPC), reading the round-scoped `activationsUsed` tally against
 * the live-derived max. Every ordinary combatant (`maxActivations === 1`) renders
 * unchanged — no `act 1/1` noise — so this is additive-only for the common case.
 */
function activationBadge(state: EncounterState, c: Combatant): string {
  const max = maxActivations(state, c);
  if (max <= 1) return "";
  const used = state.activation.activationsUsed[c.id] ?? 0;
  return ` act ${used}/${max}`;
}

/**
 * A single un-acted unit's own activations still owed this round —
 * `maxActivations − activationsUsed` — the basis for the `un-acted:` name list's `×N`
 * suffix (R3, `projects/activation-count-readouts.md`): a unit with more than one
 * activation remaining renders once with `×N`; a unit with exactly one renders bare.
 */
function unitActivationsRemaining(state: EncounterState, c: Combatant): number {
  return maxActivations(state, c) - (state.activation.activationsUsed[c.id] ?? 0);
}

/**
 * The weapons+keys sub-line `show` prints under a combatant that carries any — the
 * addressable-loadout
 * discovery surface: a GM reads this to learn the `--weapon` refs `attack`/`barrage`
 * accept before ever typing one. Reuses {@link formatWeaponCandidate} verbatim (the
 * same phrase the ambiguous-ref candidate list uses) so `show` and a reject speak
 * identically. `undefined` when the combatant has no loadout weapons — the caller
 * skips the line entirely rather than printing an empty `weapons:`.
 */
function weaponsLine(c: Combatant): string | undefined {
  const weapons = c.base.weapons ?? [];
  if (weapons.length === 0) return undefined;
  // A System Trauma result (or `edit_combatant_base`) can destroy
  // any loadout weapon (mech mount OR NPC synthetic singleton mount, `isItemDestroyed` is the SAME
  // read every participation gate uses); append the marker inline rather than dropping the
  // candidate entirely — a destroyed weapon's key/name stays discoverable for the record.
  return `    ⌊ weapons: ${weapons
    .map((w) => {
      const candidate = formatWeaponCandidate(w);
      return isItemDestroyed(c.current.resources, weaponInstanceKey(w)) ? `${candidate} [DESTROYED]` : candidate;
    })
    .join(" · ")}`;
}

/**
 * The tech-attacks sub-line `show` prints under a combatant with a system-granted tech attack —
 * the frozen `base.techAttackActions` keys (`ms_markerlight:0`), the composite ids
 * `attack --tech --weapon <id>` needs. The universal builtin (`act_invade`) is left out so the
 * line only appears when there is something combatant-specific to discover; a bare `--tech` fires
 * Invade. `undefined` when there are none.
 */
function techAttacksLine(c: Combatant): string | undefined {
  const entries = Object.entries(c.base.techAttackActions ?? {});
  if (entries.length === 0) return undefined;
  return `    ⌊ tech attacks: ${entries.map(([id, a]) => `${id} (${a.activation === "full_tech" ? "full tech" : "quick tech"})`).join(" · ")}`;
}

/**
 * The System-features sub-line `show` prints under an NPC combatant that carries any
 * `type === "System"` `npcFeatures` entry — mirrors
 * {@link weaponsLine}'s "only shown when present" convention. Each System-type feature twins a
 * `base.equippedSystems` entry via its `instanceId`; {@link isItemDestroyed} reads that
 * twin's key off `current.resources` to append the DESTROYED marker (Trait/Reaction/Tech features
 * never carry `instanceId` — they're not System-Trauma targets — so they never
 * appear here regardless). `undefined` when the combatant has no System-type feature.
 */
function systemsLine(c: Combatant): string | undefined {
  const systems = (c.base.npcFeatures ?? []).filter((f) => f.type === "System");
  if (systems.length === 0) return undefined;
  const parts = systems.map((f) => {
    const destroyed = f.instanceId !== undefined && isItemDestroyed(c.current.resources, f.instanceId);
    return destroyed ? `${f.name} [DESTROYED]` : f.name;
  });
  return `    ⌊ systems: ${parts.join(" · ")}`;
}

/**
 * The per-unit grants suffix `show` prints: `ctrl[alice,bob] eyes[alice]` — the two
 * additive grant lists `decisions/0179` settled, which are the GM's only readout for
 * "who did I hand this unit to, and who can see its sheet?" A set control with no visible
 * readout is as unreachable as no control at all (the `environment` line's rationale,
 * reused).
 *
 * **`ctrl[…]` is the CO-DRIVER list, NOT the owner of record.** The owner is a different
 * concept on a different field (`controllerSlotId`) that `set-controller` writes and
 * `grant`/`revoke` never touch, so an empty `ctrl[]` never means "nobody drives this" —
 * it means "no grants on top of the owner". Each half is omitted when empty and the whole
 * suffix disappears when both are, so an encounter with no grants renders byte-identically
 * to before.
 */
function grantsLabel(c: Combatant): string {
  const ctrl = c.coControllerSlotIds ?? [];
  const eyes = c.visibilityGrantSlotIds ?? [];
  const parts: string[] = [];
  if (ctrl.length > 0) parts.push(`ctrl[${ctrl.join(",")}]`);
  if (eyes.length > 0) parts.push(`eyes[${eyes.join(",")}]`);
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

/**
 * Render the whole encounter as a human-readable block for `show`: header
 * (id/name/round/status), the active side + who's mid-turn, then the combatant list
 * with each unit's RAW activation-state marker, then any combatants not in the order
 * (shouldn't happen, but honest if it does).
 */
export function renderEncounter(state: EncounterState): string {
  const lines: string[] = [];
  const count = state.order.length;
  lines.push(`encounter ${state.id} — "${state.name}"`);
  const turn = state.activation.turn;
  // Surface the action economy on the round line — the acting
  // unit's remaining action points (a quick = 1, a full = 2) AND its remaining move points
  // (out of its Speed). Empty before any unit is activated this round (turn idle).
  const speed = turn.phase === "acting" ? state.combatants[turn.actor]?.base.speed : undefined;
  const econ =
    turn.phase === "acting"
      ? `, actions ${turn.budget.actions}/2, move ${turn.budget.move}${speed !== undefined ? `/${speed}` : ""}`
      : "";
  lines.push(`round ${state.activation.round}${econ}`);
  // END COMBAT: the fight is over, turn commands are refused until the end is undone.
  if (state.combatEndedAt !== undefined) lines.push(`COMBAT OVER (ended ${state.combatEndedAt})`);
  // Surface the GM-set environment/hazard tag when present — the `scene_environment` predicate's
  // affordance. A set control with no visible readout is as unreachable as no control at all.
  if (state.environment) lines.push(`environment: ${state.environment}`);
  // RAW activation: surface the active side, who's mid-turn, and the
  // un-acted units the active side may pick.
  const act = state.activation;
  const perUnit = perUnitState(state);
  if (act) {
    const pcAbleUnacted = ableUnactedOnSide(state, "pc");
    const npcAbleUnacted = ableUnactedOnSide(state, "npc");
    const pcCounts = activationCountsOnSide(state, "pc");
    const npcCounts = activationCountsOnSide(state, "npc");
    const active = act.activeSide;
    const activePool = active === "pc" ? pcAbleUnacted : npcAbleUnacted;
    const poolNames =
      activePool.length === 0
        ? "(none)"
        : activePool
            .map((c) => {
              const remaining = unitActivationsRemaining(state, c);
              return remaining > 1 ? `${c.name} ×${remaining}` : c.name;
            })
            .join(", ");
    const acting = activeActor(act);
    const midTurn =
      acting !== null ? state.combatants[acting]?.name ?? acting : null;
    const activeLine = midTurn !== null
      ? `active side: ${sideLabel(active)} — mid-turn: ${midTurn}`
      : `active side: ${sideLabel(active)} — un-acted: ${poolNames}`;
    lines.push(`${activeLine}  (PC ${pcCounts.remaining} left, NPC ${npcCounts.remaining} left)`);
  }
  lines.push(`combatants (${count}):`);
  state.order.forEach((id) => {
    const c = state.combatants[id];
    if (!c) return;
    // The RAW activation-state marker (ACTIVE/READY/ACTIVATED/ON DECK) from `perUnitState`.
    const marker = act ? activationMarker(perUnit[id] ?? "on_deck") : " ";
    const badge = act ? activationBadge(state, c) : "";
    const side = act ? ` {${sideLabel(sideOf(c))}}` : "";
    lines.push(`  ${marker} ${combatantSummary(c)}${badge}${side}${grantsLabel(c)}`);
    const weapons = weaponsLine(c);
    if (weapons) lines.push(weapons);
    const techAttacks = techAttacksLine(c);
    if (techAttacks) lines.push(techAttacks);
    const systems = systemsLine(c);
    if (systems) lines.push(systems);
  });
  // Any combatant not in the order (defensive — order should cover all).
  const orderSet = new Set<CombatantId>(state.order);
  for (const c of Object.values(state.combatants)) {
    if (!orderSet.has(c.id)) lines.push(`  ? ${combatantSummary(c)} (not in turn order)`);
  }
  return lines.join("\n");
}
