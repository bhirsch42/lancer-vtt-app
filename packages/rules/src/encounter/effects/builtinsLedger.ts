/**
 * The **built-ins ledger** — a hand-maintained, curated inventory of engine-owned core-rules
 * built-ins: the observer/reaction registries, the attack spine, the dice-drawing lifecycle
 * chains, the per-named-action modules, the economy gates, and movement/geometry, each
 * classified fixed / content-shaped / borderline.
 *
 * **Deliberately NOT auto-generated.** Nothing here is introspected off the source tree — a
 * grep-generated inventory would silently drift toward "plausible but wrong" as files move and
 * rename; a curated list forces a human/agent to touch this file in the same change that adds,
 * renames, or migrates a built-in onto the DSL. `lvtt overlay coverage` renders it alongside the
 * overlay tiers so the built-in/content boundary is visible in the same report instead of being
 * re-argued from scratch every time the question comes up.
 */

/** The boundary classification for one built-in. */
export type BuiltinClassification =
  /** Fixed core rules / transport — content never varies it; do not migrate to the DSL. */
  | "fixed"
  /** Content demonstrably wants in and can't reach it today without an engine edit — a seam candidate. */
  | "content-shaped"
  /** Fine as-is for now — a smell worth watching, not urgent (may become content-shaped later). */
  | "borderline";

/** One hand-curated engine built-in: what it is, where it lives, and its classification. */
export type BuiltinLedgerEntry = {
  /** Short, stable name for the built-in. */
  name: string;
  /** One-liner: what it does. */
  summary: string;
  /** A `path/to/file.ts` or `path/to/file.ts:line` pointer into the code that owns it. */
  pointer: string;
  classification: BuiltinClassification;
};

/**
 * The ledger. Curated by hand — a change that adds, moves, or retires a built-in updates this
 * list in the same change.
 */
export const BUILTINS_LEDGER: readonly BuiltinLedgerEntry[] = [
  // ── registries: built-in observer/reaction mechanisms, i.e. the gather points that a
  // widening seam would extend to also gather authored handlers ────────────────────────
  {
    name: "MOVE_LISTENER_RECOMPUTERS / SETTLE_RECOMPUTERS",
    summary: "What a move sets off: the drag, jockey, grapple, Argonaut and Hidden listeners, then the engagement and dominance settle pass.",
    pointer: "packages/rules/src/encounter/spatialRecompute.ts",
    classification: "fixed",
  },
  {
    name: "ATTACK_RESOLVED_RULES",
    summary: "Post-attack observer chain (reveal-on-attack).",
    pointer: "packages/rules/src/encounter/referee/refereeIntent.ts",
    classification: "fixed",
  },
  {
    name: "REACTION_OFFERS",
    summary: "The reaction-interception window registry — Brace is the built-in member; `gatherReaction` compiles authored on_damage_taken offers off the target's statuses THEN its pilot/npc-feature vector (seam 1b, decisions/0055/reactive-defenses-content P1; the pilot/npc-feature widening is `npc-features-fielded-roster` Phase 7.2) AND off OTHER placed combatants' statuses (the P3 protector-gather direction), appending both after Brace, COMPOSING every eligible offer's outcome (P2's multi-offer fix) plus any automatic (non-optional) on_damage_taken effect. Real content: Inspiring Presence's Leadership Die (reduce), Argonaut Shield (automatic split), Intercede/Bondmate (redirect — P3's protector-gathered, third-routing-case reaction), and Rebound (resist — Phase 7's own pilot/npc-feature-vector Reaction, 1/round via `reactionAvailable`) — Aegis-class deployable-carried offers remain deferred (gated on drones-and-mines).",
    pointer: "packages/rules/src/encounter/reactionRegistry.ts",
    classification: "content-shaped",
  },
  {
    name: "split_pending_damage",
    summary: "Zero-argument marker atom (`atoms.ts`'s `SplitPendingDamageAtom`) — schema-valid, listed in `IMPLEMENTED_ATOM_OPS`, but its real semantics (route `ceil(pre/2)` of the triggering hit to the bound partner named by the carrying `StatusInstance.partner`, re-checking adjacency at fire time) live ONLY in `compileAutomaticOutcome`'s filter, which strips it before the generic interpreter sees it. Interpreted anywhere else it's a documented no-op advisory (`interpret.ts`). `decisions/0093`: a bare marker atom reachable from one hardcoded call site is a builtin, not vocabulary — this entry is the ledger record that makes the boundary honest. Argonaut Shield is the one carrier.",
    pointer: "packages/rules/src/encounter/reactionRegistry.ts (compileAutomaticOutcome)",
    classification: "content-shaped",
  },
  {
    name: "redirect_pending_damage",
    summary: "Zero-argument marker atom (`atoms.ts`'s `RedirectPendingDamageAtom`) — schema-valid, listed in `IMPLEMENTED_ATOM_OPS`, but its real semantics (move the FULL pre-mitigation total to a protector who accepted the offer) live ONLY in `compileProtectorOffers`'s extraction (`hasRedirectPendingDamage`), which strips it before the generic interpreter sees it. Interpreted anywhere else it's a documented no-op advisory (`interpret.ts`). `decisions/0093`: same boundary-honesty gap as `split_pending_damage`'s sibling entry. Intercede/Bondmate is the one carrier.",
    pointer: "packages/rules/src/encounter/reactionRegistry.ts (compileProtectorOffers)",
    classification: "content-shaped",
  },
  {
    name: "resist_pending_damage",
    summary: "Zero-argument marker atom (`atoms.ts`'s `ResistPendingDamageAtom`, `npc-features-fielded-roster` Phase 7.1) — schema-valid, listed in `IMPLEMENTED_ATOM_OPS`, clears neither `decisions/0093` bar on its own (no fields; its only real consumer is `gatherReaction`'s two offer compilers), so it lands here too. **Differs from its `split_pending_damage`/`redirect_pending_damage` siblings in HOW it's reached**: it is NOT pre-extracted — it runs through the generic interpreter's ordinary registry dispatch (so it composes under `if`/`roll`, which Rebound's \"Use → roll 1d6 → on 4+ resist\" needs) and sets `pendingDamage.resist = true` on the `InterpretResult`, but ONLY when the firing `EffectContext.pendingDamageWindow` is set — a context fact threaded ONLY by `compileAuthoredOffers`/`compileProtectorOffers` (`reactionRegistry.ts`), which read `pendingDamage` back off the result and OR it into the offer's own `resistant`. Interpreted anywhere else (the flag unset) it's a documented no-op advisory (`interpret.ts`). Rebound is the one carrier — Hunker Down (the OTHER Phase 7 reaction) fires on the attack outcome instead and bridges a plain `resistant` boolean forward (`decisions/0083`, Q3(a)); it never authors this atom.",
    pointer: "packages/rules/src/encounter/reactionRegistry.ts (compileAuthoredOffers, compileProtectorOffers)",
    classification: "content-shaped",
  },

  // ── dice-drawing lifecycle chains ─────────────────────────────────────────────────────
  {
    name: "burn tick",
    summary: "Per-round burn damage resolution.",
    pointer: "packages/rules/src/encounter/resolve/burn.ts (resolveBurnTick)",
    classification: "fixed",
  },
  {
    name: "resolveSaveEnds",
    summary: "Save-to-end-condition resolution shared by durational statuses.",
    pointer: "packages/rules/src/encounter/saves.ts:76",
    classification: "fixed",
  },
  {
    name: "meltdown tick/blast",
    summary: "Reactor meltdown countdown + its Burst-2/AGI-save/half-damage blast — the one confirmed true duplication of the DSL (HEX Charges expresses the identical shape via for_each + force_save + extra_damage{half}).",
    pointer: "packages/rules/src/encounter/meltdown.ts:62",
    classification: "borderline",
  },
  {
    name: "duration bus (round/turn-boundary expiry)",
    summary: "Reads a status instance's `expiry`, eager-logs `status_remove` at the matching round/turn boundary (D7).",
    pointer: "packages/rules/src/encounter/effects/durationBus.ts",
    classification: "fixed",
  },
  {
    name: "on_status_lost handlers (seam 1a)",
    summary: "The room's duration-bus turn-end expiry path now ALSO gathers + fires the just-removed status's own on_status_lost handlers against the POST-removal state (decisions/0055 seam 1, reactive-defenses-content P1 decision 6) — Stay of Execution's 'then STUNNED' clause is the first real consumer. `on_status_lost` graduates out of the INERT bucket (FIRED_TRIGGER_POINTS).",
    pointer: "backend/src/encounterRoom.ts (fireStatusLostHandlers) + packages/rules/src/encounter/resolve/triggers.ts (resolveStatusLostHandlers)",
    classification: "content-shaped",
  },

  // ── the attack spine ───────────────────────────────────────────────────────────────────
  {
    name: "attack spine",
    summary: "To-hit/crit/mitigation/overkill/reliable/burn/cascades/area fan-out — the resolver core, split across the `resolve/` modules behind the `resolve.ts` facade (`attack.ts` is the spine).",
    pointer: "packages/rules/src/encounter/resolve/attack.ts (spine) + packages/rules/src/encounter/resolve/",
    classification: "fixed",
  },
  {
    name: "variable damage type prompt",
    summary: "Hardcoded interactive prompt for a weapon whose damage type is player-chosen (falls back to kinetic non-interactively).",
    pointer: "packages/rules/src/encounter/resolve/attackPreRoll.ts",
    classification: "borderline",
  },
  {
    name: "Lock On consume prompt",
    summary: "Hardcoded pre-roll consume/keep prompt for the Lock On status; keep drops its +1, consume clears it after the attack.",
    pointer: "packages/rules/src/encounter/resolve/weaponConsume.ts (settleConsumeChoice)",
    classification: "borderline",
  },
  {
    name: "Brace interception window",
    summary: "The reaction window opens after damage is rolled, before it's mitigated; on accept folds Resistance into the existing mitigate path + applies the durational Braced status. The mitigate read UNIFIES with a folded target-side `resistance` ModifierContribution facet (decisions/0055 seam 2, reactive-defenses-content P1): `resistant = builtin outcome ∨ foldedResistance(...)` — Brace stays the permanent built-in, one read-site serves both.",
    pointer: "packages/rules/src/encounter/resolve/damageApply.ts",
    classification: "content-shaped",
  },
  {
    name: "MELEE_ACTION_ATTACKS",
    summary: "Synthetic weapon profiles for melee-shaped actions (e.g. Ram) — could trivially be data.",
    pointer: "packages/rules/src/encounter/resolve/weapons.ts (MELEE_ACTION_ATTACKS)",
    classification: "borderline",
  },
  {
    name: "consequence tables",
    summary: "Structure/overheating/damage-cascade/heat-cascade tables as code — content varies their inputs, never the tables themselves.",
    pointer: "packages/rules/src/encounter/tables.ts",
    classification: "fixed",
  },

  // ── per-named-action modules ───────────────────────────────────────────────────────────
  {
    name: "stabilize",
    summary: "Stabilize action — its secondary-choice menu is content-shaped, the resolution mechanism is not.",
    pointer: "packages/rules/src/encounter/stabilize.ts:89",
    classification: "content-shaped",
  },
  {
    name: "overcharge",
    summary: "Overcharge action — the heat-for-step ladder is a fixed RAW table.",
    pointer: "packages/rules/src/encounter/overcharge.ts:81",
    classification: "fixed",
  },
  {
    name: "quickTech",
    summary: "Quick Tech action router — the menu contents (which tech options are legal) are content-shaped.",
    pointer: "packages/rules/src/encounter/quickTech.ts:85",
    classification: "content-shaped",
  },
  {
    name: "fullTech",
    summary: "Full Tech per-pick legality + resolution (sequential per-pick, decisions/0099) — same content-shaped-menu note as Quick Tech, since it now routes through the SAME quickTechIntent table.",
    pointer: "packages/rules/src/encounter/economy.ts:checkFullTechOpener",
    classification: "content-shaped",
  },
  {
    name: "hide",
    summary: "Hide action cover check + the Hide/Search reveal rules, split across two observers; content modifies hiding eligibility but the mechanism is fixed.",
    pointer: "packages/rules/src/encounter/hide.ts:52",
    classification: "borderline",
  },
  {
    name: "Boost (domain reducer)",
    summary: "Move-budget top-up — lives below even the rules layer as a domain-reducer case, invisible to all content (the anomaly decisions/0052 itself calls out).",
    pointer: "packages/domain/src/encounter/reducer.ts:951",
    classification: "content-shaped",
  },

  // ── economy gates ──────────────────────────────────────────────────────────────────────
  {
    name: "intentCost",
    summary: "Hardcoded action-cost switch — \"X becomes a free action / protocol for you\" has no data path yet.",
    pointer: "packages/rules/src/encounter/economy.ts:77",
    classification: "content-shaped",
  },
  {
    name: "budget / action-use / range / barrage gates",
    summary: "checkBudget, checkActionUseLegality, checkAttackRange/CellRange/TechRange, checkBarrageOpener/Continuation — the legality gates content never varies.",
    pointer: "packages/rules/src/encounter/economy.ts:183-611",
    classification: "fixed",
  },
  {
    name: "actionAllowances ledger",
    summary: "The once-per-turn action ledger; the `actionAllowances` seam shipped with 0052 but nothing writes it yet (Veteran's Limitless, Ace-style free Boosts, Vanish are waiting content).",
    pointer: "packages/rules/src/encounter/economy.ts:314",
    classification: "content-shaped",
  },

  // ── movement / geometry ────────────────────────────────────────────────────────────────
  {
    name: "moveBudgetFor",
    summary: "Per-activation movement budget.",
    pointer: "packages/domain/src/encounter/movement.ts:80",
    classification: "fixed",
  },
  {
    name: "terrain geometry",
    summary: "Cover/LoS/move-cost geometry over the terrain map.",
    pointer: "packages/domain/src/encounter/terrain.ts",
    classification: "fixed",
  },
  {
    name: "MECH_ACTIONS / NPC_ACTIONS",
    summary: "The RAW mech + NPC action catalogs as code — already data-shaped, could take an overlay `action` entry per row.",
    pointer: "packages/rules/src/encounter/mechActions.ts:108, packages/rules/src/encounter/npcActions.ts:97",
    classification: "borderline",
  },
];

/**
 * Render the built-ins ledger as a compact human-readable block, grouped by classification —
 * `lvtt overlay coverage` prints this alongside the tier tally + the two-column gap report, so
 * the built-in/content boundary is visible in the same place as the overlay's own coverage.
 */
export function renderBuiltinsLedger(ledger: readonly BuiltinLedgerEntry[] = BUILTINS_LEDGER): string {
  const lines: string[] = [];
  lines.push(`Built-ins ledger (${ledger.length} engine-owned rules, decisions/0055 point 4):`);
  const byClass: Record<BuiltinClassification, BuiltinLedgerEntry[]> = {
    fixed: [],
    "content-shaped": [],
    borderline: [],
  };
  for (const e of ledger) byClass[e.classification].push(e);
  for (const cls of ["fixed", "content-shaped", "borderline"] as const) {
    const entries = byClass[cls];
    if (entries.length === 0) continue;
    lines.push(`  ${cls.toUpperCase()} (${entries.length}):`);
    for (const e of entries) {
      lines.push(`    ${e.name} — ${e.summary}`);
      lines.push(`      ${e.pointer}`);
    }
  }
  return lines.join("\n");
}
