// The E2E flow registry — the ordered list `scripts/e2e.ts` drives, in one importable module.
//
// WHY ITS OWN FILE: `scripts/e2e.ts` builds the SPA and spawns children at import time, so nothing
// can import it just to read the list. Splitting the data out lets the guard
// (`frontend/e2e/flowRegistry.pin.test.ts`) import the REAL array rather than regex-scraping the
// runner's source — the pin then fails on a genuine registry drift, not on a formatting change.
//
// THE INVARIANT: every `frontend/e2e/*.e2e.ts` file is expected to appear here. An unregistered
// flow is SILENTLY NEVER RUN by `bun run e2e` — it doesn't fail, it doesn't warn, it just isn't in
// the suite, so its coverage quietly evaporates while the run stays green. Six flows once went
// unrun for their entire lifetime that way. The pin test above is what makes that state a red test
// instead of an invisible gap; keep this list and the directory in lockstep.
//
// If a flow genuinely can't be in the suite right now, declare it in {@link EXCLUDED_FLOWS} below —
// do NOT delete the flow file to get back to green.
//
// DELETED ON PURPOSE (their claim was a surface that no longer exists, not a red to hide):
// `combat-turnpanel-scale` (the TURN rail's geometry and 5x10 scroll guard) and
// `combat-mode-flip-resize` (the wrap width changing on the EDIT/PLAY flip, which only the rail
// caused) went with the rail in `turn-state-on-the-map` Phase 4 (`decisions/0190`).
export const FLOWS = [
  "terrain-art-budget",
  "sitrep-zones",
  "desktop-edit",
  "level-up",
  "prototype-picker",
  "prototype-reroll",
  "signature-damage-type",
  "pilot-portrait",
  "mech-bay",
  "mech-portrait",
  "integrated-weapon-lock",
  "desktop-scoped-undo",
  "compendium",
  "compendium-triggered",
  "compendium-facets",
  "compendium-keyboard",
  "compendium-responsive",
  "compendium-theming",
  "desktop-restore",
  "forge-restore",
  "forge-build",
  "forge-card",
  "forge-terminal",
  "pilot-build-badges",
  "combat-windows",
  "combat-esc-layers",
  "combat-measure",
  "room-rename",
  "player-combat-surface",
  "player-room-inspector",
  "terrain-rail",
  "terrain-dangerous-preset",
  "room-autowall",
  "gm-directive",
  "gm-ruling-palette",
  "gm-ruling-two-client",
  "pre-activation-two-client",
  "token-command-menu",
  "gm-slots-gate",
  "npc-inspector",
  "npc-command-menu",
  "npc-multi-attack",
  "multi-target-pick",
  "npc-deployables",
  "pilot-command-menu",
  "npc-record-sheet",
  "mech-inspector",
  "skirmish-hud",
  "ordnance-window-hud",
  "brace-reaction",
  "gm-override",
  "brace-next-turn",
  "rider-breakdown",
  "decision-card",
  "ram-hud",
  "search-hud",
  "mine-detect-disarm",
  "barrage-hud",
  "stabilize-hud",
  "overcharge-hud",
  "engage-compcon-hud",
  "shutdown-bootup-hud",
  "self-destruct-hud",
  "tech-quick-targeting",
  "invade-options",
  "kraul-reel-in",
  "assault-cannon-spin-up",
  "veil-rifle-spares-allies",
  "magnetic-cannon-area-save",
  "thrown-retrieve",
  "netting-grapple",
  "return-fire",
  "tech-full-targeting",
  "markerlight-tech",
  "range-enforcement",
  "rejection-toast",
  "login-handshake",
  "login-password-liveness",
  "slot-removal-kick",
  "session-reconnect",
  "connection-grace",
  "loading-states",
  "fog-of-war",
  "combat-holo-surface",
  "combat-token-art",
  "terrain-objects-tool",
  "doors-toggle",
  "control-assignment",
  "control-grant-two-client",
  "weapon-tag-mechanics",
  "combat-annotations",
  "combat-view-menu",
  "terrain-mechanics-overlay",
  "inspect-tool",
  "combat-cursor-names",
  "combat-room-switch",
  "scene-cut",
  "end-combat-commit",
  "rest-repairs",
  "grapple-drag",
  "token-slide-parity",
  "token-snapback",
  "combat-fps-cap",
  "combat-crisp-zoom",
  "prepare-release",
  "prepare-arm",
  "live-world-reset",
  "npc-multi-activation",
  "combatant-disclosure",
  "npc-feature-reveal",
  "chain-sequence",
  "attack-fx",
  "environment-tag",
  "combat-chip-camera-focus",
  "reaction-direction",
  "overwatch-move-checkpoint",
  "overwatch-brace-chain",
  "overwatch-decline-holds",
  "overwatch-take-reach",
  "hidden-enemy",
  "dice-hidpi-containment",
  "dice-compound-roll",
  "dice-land-before-reveal",
  "dice-boot-warmup",
  "asset-precache",
  "ghost-drag",
  "ghost-drag-overwatch",
  "trample-route",
  "impale-overwatch",
  "covering-fire-mid-move",
  "off-turn-planning",
  "move-auto-boost",
  "overlay-modes",
  "los-attack",
  "los-attack-area",
  "ammo-preselect",
  "optin-rider",
  "boost-optin",
  "everest-free-boost",
  "backswing-followup",
  "resolver-warnings",
  "deployables",
  "drones",
  "unit-ai-advisor",
  "unit-ai-autoplay",
  "unit-sheet",
  "valiant-aid-third-party",
  "smoke-area",
  "zero-step-grenade",
  "protocol-once-per-turn",
  "combat-rmb-pan",
  "eject-dismount-hud",
  "player-end-turn-masked",
  "comms-filters",
  "comms-autoscroll",
  "codex-window",
  "narrative-backdrop",
  "backdrop-pause",
  "kiss-emote",
  "roll-error-feedback",
  "gm-cheatsheet",
  "player-cheatsheet-onboarding",
  "narrative-dice",
  "player-wall-and-cover",
  "accuracy-attribution-hud",
  "target-hover-forecast",
  "hover-intel",
  "save-attribution",
  "flex-mount-loadout",
  "ace-flight-reachability",
  "bondmate-designation-hud",
  "eva-module-environment-hud",
  "shared-sheets",
  "carrier-ownership-wall",
  "flight-terrain",
  "invalid-loadout-flag",
  "unmechanized-content",
  "custom-paint-job-intercept",
  "label-layout",
  "lunge-reachable-cells",
  "earthshaker-board-pick",
  "monstrosity-structure",
  "impale-board-pick",
  "rapid-response",
  "impending-threat",
  "panopticon-turn-end",
  "fold-knife-teleport",
  "self-hosted-fonts",
  "reconnect-board-survives",
  "reconnect-never-gives-up",
  "area-brace",
  "pilot-click-to-roll",
];

/**
 * Flows deliberately kept OUT of the suite, each with the reason — the sanctioned escape hatch from
 * the registration invariant above.
 *
 * WHY THIS EXISTS AT ALL, given the invariant is the point: without an opt-out, the cheapest path to
 * green for someone holding a legitimately un-runnable flow (mid-authoring, quarantined while a real
 * defect is chased, deliberately manual-only) is to DELETE the flow file — which destroys the
 * coverage permanently and leaves nothing to grep for. This list is the strictly worse-looking but
 * visible alternative: an exclusion is a deliberate, reviewable, greppable line with a reason
 * attached, and it shows up in a diff. The guard channels pressure toward declaring the exclusion
 * rather than removing the evidence.
 *
 * It is NOT a parking lot. An entry here means the suite is not covering that surface; the reason
 * should name what has to be true for it to come back. `frontend/e2e/flowRegistry.pin.test.ts`
 * enforces that every entry names a flow file that actually exists (so a stale exclusion for a
 * deleted flow fails), that a reason is non-empty, and that nothing is both registered and excluded.
 *
 * Usually empty — an entry is the exception, not the norm.
 */
export const EXCLUDED_FLOWS: Record<string, string> = {};

/**
 * One annotated expected-red entry. See {@link EXPECTED_RED_FLOWS} for the load-bearing
 * distinction between this registry and {@link EXCLUDED_FLOWS} above.
 */
export type ExpectedRed = {
  /** Non-empty. Either a dated `untriaged YYYY-MM-DD` note or the cause in one line. */
  reason: string;
  /** `projects/…` pointer when another tracker owns the fix. */
  tracker?: string;
  /** The flattened bun test names expected to fail, or "whole-flow" when the flow dies before any case runs. */
  cases: string[] | "whole-flow";
};

/**
 * Flows known to fail RIGHT NOW, each annotated with why and (when owned elsewhere) by whom —
 * the escape hatch that makes a red `bun run e2e` mean something again.
 *
 * WHY THIS EXISTS, given `EXCLUDED_FLOWS` already exists: that list is for flows that don't RUN
 * at all. This one is the opposite — every entry here still runs every time, and its failure is
 * EXPECTED. That's the load-bearing distinction: excluded = never run; expected-red = runs, and
 * its nonzero exit is expected. Running (never skipping) is what keeps harness rot visible — an
 * expected-red that starts *timing out* instead of assertion-failing is still exercised, and now
 * fails as a shape change (see `scripts/e2e-classify.ts`'s FAIL-on-shape-change row).
 *
 * GRANULARITY IS PER-CASE, NOT PER-FLOW. A flow file holds several `test()` cases, and a real
 * regression is often partial (one case of three, say). A flow-level "this whole file is
 * expected red" would mask a NEW break in that file's other, currently-passing cases — precisely
 * the disease this registry exists to kill. So `cases` names the specific failing-case strings
 * (bun's flattened `describe > describe > test` names, exactly as printed on a real run's
 * `(fail)` lines — COPY them from a run, never hand-type from the source file: the describe
 * titles are frequently non-obvious) and the runner compares SETS. `"whole-flow"` is the one
 * exception, reserved for a flow that dies before any case even starts (e.g. a module-scope
 * throw) — there is no per-case set to name yet.
 *
 * Every entry should carry either a `tracker` pointer (another project owns the fix) or a dated
 * `untriaged` note in `reason` (nobody has looked yet) — this is not meant to be a permanent
 * parking lot.
 *
 * EMPTY IS THE HEALTHY RESTING STATE, not a broken one: an empty map means every registered flow
 * is honestly green, and the runner/pin test are built to work with it (an empty registry
 * classifies every flow as plain PASS/FAIL, and `expectedRed.pin.test.ts` asserts the empty case
 * explicitly). The registry drains itself: when a gated fix ships, the flow goes green, and the
 * run FAILS on XPASS until the stale annotation is deleted — nobody has to remember to come back.
 *
 * A lesson worth keeping, because it has cost time three times: **a timeout-family red is one
 * assertion deep by construction**, so an entry's `reason` can only ever describe the FIRST failing
 * wait — every claim about what happens after it is unverified guesswork. Three worked cases, all
 * wrong in the same direction:
 *   - `player-cheatsheet-onboarding`'s reason said the flow died on the CHEATSHEET launcher lookup;
 *     it did, but the root was one line earlier (login lands on the pilot picker, so the desktop
 *     never mounts), and a SECOND, independent defect (a strict-mode violation on `SESSION ZERO`)
 *     sat hidden behind it.
 *   - `weapon-tag-mechanics`'s reason said "the Skirmish select never appears"; the flow never
 *     reached the select at all — it died ~40 lines earlier waiting on `.cw-insp`, because its
 *     `pilot` fixture had stopped routing to the generic inspector.
 *   - `room-autowall`'s reason said the flow failed on "toggle ON/OFF + undo", implying a suspect
 *     across those four behaviours, when all ten assertions through the undo PASSED and the flow
 *     died on step (4)'s `off` chip — the step before it, a `page.locator("body").click()` "drop
 *     focus", had been silently clicking a rail button that grew into the viewport centre.
 *
 * Write reasons as "the first wait that timed out", and re-derive from that wait rather than
 * trusting the narrative around it.
 *
 * A second lesson, `main-e2e-standing-reds-2026-09`'s worked case: **no merge that touches a
 * flow's surface — or invalidates a premise a flow's header states — without running that
 * flow.** Four merges on 2026-08-28 (`pre-activation-affordances` Phase 1, `save-bonus-vs-
 * save-target`, `action-ordering-audit`, `gm-adjudicated-damage`) each ran their own flows green
 * and none ran the flows whose premise they broke, so six reds sat unlisted and unnoticed for six
 * days; a fifth merge (`87ee0c0c`, 2026-09-03) then took twelve MORE flows down with one sidecar
 * change. This registry being empty is not evidence nothing broke — only evidence nobody ran the
 * flow yet.
 *
 * The concrete rule that fifth merge violated, so the next editor doesn't repeat it: **any entry
 * added to `packs/core-rulebook/sidecar/` that keys on an `npcf_*` id requires every
 * sidecar-staging flow to also stage the NPC pack** (`frontend/e2e/harness.ts`'s `npcPack()`, via
 * `bootStack`'s `packs` seed) — the 3.5 merge's own test repair grepped `backend/` for the
 * pattern but never `frontend/e2e`, which is exactly how twelve flows went down unnoticed.
 */
export const EXPECTED_RED_FLOWS: Record<string, ExpectedRed> = {};
