/**
 * The **rules-copy registry** — every surface that renders a *rules claim* to a human, plus the
 * phrasings that are banned from it because our own engine implements the mechanic differently.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * WHY IT EXISTS
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *
 * This workspace has corrected **the same family of defect seven times**: user-facing copy that a
 * human reads as a statement of a Lancer rule, saying something the engine one layer down does
 * not do. Every one was found by a person reading carefully; the seventh (`Danger Zone`,
 * 2026-08-31) survived two prior "exhaustive" sweeps of the same family. Five corrections plus a
 * surviving sixth and seventh is the evidence that inspection does not converge here — so the
 * sweep is a test now.
 *
 * The shapes seen so far, all three of them a *threshold or magnitude* mis-stated:
 *
 *  1. **A pass/fail threshold as a strict inequality.** "unless an ENGINEERING check beats 10",
 *     where the engine is `total >= DC` and Core p.13 is *"On a total of 10+, you succeed."*
 *     "Beats 10" teaches 11+.
 *  2. **Difficulty as a flat accuracy modifier.** "−2 to attacks against a target sheltering
 *     here", where RAW (Core p.66) gives hard cover **+2 Difficulty** and Core p.13 makes a point
 *     of Difficulty *subtract 1d6, keep the highest* — the highest of 2d6, about −4.5, never −2.
 *  3. **A threshold in the wrong DIRECTION.** "Danger Zone — at or below half of maximum heat
 *     capacity", where the gate is `heat >= maxHeat/2`.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * THE BOUNDARY THIS MUST NOT CROSS, AND HOW THE SHAPE ENFORCES IT
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *
 * A dozen call sites in this repo say `-1 accuracy` and are **completely correct**:
 * `attackerAccuracy: -1` for Impaired, `coverAcc: -1` in the LoS fold, `tg_inaccurate`, Crack
 * Shot. `packs/core-rulebook/AUTHORING-PLAYBOOK.md` establishes that Difficulty *is* negative
 * accuracy internally — a **signed count of dice**. Reading such a value as a player-facing flat
 * modifier is the exact one-step mistake that produced shape 2, and a sweep that "fixed" those
 * sites would break the engine.
 *
 * **So this registry never reads source text.** A source is a function returning the strings the
 * app can actually *render* — a copy table's values, or a copy-owning fold driven over a fixture.
 * An engine constant is not a string a human reads, so it is not in the corpus, so no rule here
 * can reach it. That is a structural guarantee, not a carefully-written regex.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * SELF-DRAINING, IN BOTH DIRECTIONS
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Same property `scripts/try-allowlist.ts` and `scripts/e2e-flows.ts` are built around: a stale
 * entry must FAIL, never silently exempt nothing.
 *
 *  - A registered **source** that stops yielding strings fails the pin — a rename or a deleted
 *    copy table cannot quietly shrink the swept corpus to nothing.
 *  - A registered **rule** carries a `witness`: the real historical defective string. If the
 *    pattern stops matching its own witness the rule has been weakened into decoration, and the
 *    pin fails. This is what stops the "grep for a string nothing produces" pathology — the
 *    pattern is proven live against the exact wording it exists to catch.
 *  - A rule also carries `mustAppear`: the **corrected** phrasing, which has to be somewhere in
 *    the corpus. A rule whose subject copy has moved out of a registered source, or been deleted,
 *    stops being a guard the moment that happens — so `mustAppear` makes the *absence* of the
 *    claim fail too, rather than reading as a clean sweep. (A pure negative here would be the
 *    hollow-negative shape `CLAUDE.md` warns about: it cannot flake red, it just stops working.)
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * WHAT IT DOES NOT COVER — say it out loud rather than let it read as complete
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Copy embedded as **JSX text nodes** (the CHEATSHEET pages, the TERRAIN rail's inline `title=`
 * attributes) is not importable as data, so it is not in the corpus. It was swept by hand on
 * 2026-08-31 and was clean. Doc comments are deliberately out of scope too — several of them
 * *quote* the defective wording on purpose, and a scanner that read them would drive someone to
 * delete the most valuable annotations in the file. Extend a source by exporting the copy as
 * data, never by widening this into a file scan.
 *
 * **But being out of the corpus is not the same as being harmless, and site 7 is the proof.**
 * `statusCatalog.ts`'s `Danger Zone` blurb inverted its threshold because the **doc comment it was
 * copied from** did (`seedEntries.ts`'s `DANGER_ZONE`, which said "at or below half" three lines
 * above an advisory string that said `(≥ half HEAT CAP)`). `statusCatalog.ts`'s own header states
 * that its wording comes from "the seed-entry + constant doc comments" — so that comment was not
 * commentary about the copy, it was the copy's **upstream**, and a defect in it propagates into a
 * rendered string by a documented path.
 *
 * The general rule, stated because the next instance will be somewhere else: **a doc comment that a
 * copy table is documented to derive from IS a rules-copy source, and gets checked against the book
 * exactly like the string it produces.** The pin cannot see it — checking it is a human/agent step,
 * and the trigger is "this comment is upstream of user-facing copy", not "this comment is near some
 * copy". Comments that merely *quote* a defect for the reader stay out of scope, and the difference
 * is direction of flow: a quoted defect flows nowhere, a derived-from comment flows onto a screen.
 * (The same shape, one level up, is `HAZARD_TYPES`' doc deriving its list *by subtraction from a
 * type* instead of from the book — `decisions/0170`.)
 */
import {
  TERRAIN_TILES,
  TILE_TYPE_IDS,
  customTerrainCell,
  emptyEncounter,
  squareCell,
  type AreaEffect,
  type TerrainCell,
  type TerrainProperties,
  type Combatant,
  type EdgeTerrain,
  type EncounterState,
  type ObjectProfile,
  type WeaponProfile,
  maskAttackForecast,
  type AttackForecast,
} from "@lancer-vtt/domain";
import { DETECT_FAILED_NOTE, MINE_DETONATES_NOTE, MINE_DISARMED_NOTE, NO_EFFECT_NOTE, SEED_ENTRIES, attackForecastRows, detectPassedNote, narrateResolution, type MoveForecastEntry } from "@lancer-vtt/rules";
import type { DamageStep, HpDeltaStep, ResolutionAbout, ResolvedStep, ToHitStep } from "@lancer-vtt/domain";
import { BOOST_BLOCKER_KINDS, weaponInstanceKey } from "@lancer-vtt/domain";
import { STATUS_BLURBS } from "./lib/encounter/statusCatalog";
import { LEGEND_COPY } from "./routes/home/terrainLegend";
import { describeCell, type CellDescription } from "./routes/home/terrainCellDescription";
import { CUSTOM_TERRAIN_NAME, TILE_GROUPS, tilePropertyList } from "./routes/home/terrainTiles";
import { COMMAND_MENU_SECTION_HEADING, START_OF_TURN_CLOSED, inReachLine, FIRE_FIRED, FIRE_PAIR_SHORT, FIRE_PAIRS_RIDER_NOTE, FIRE_RIDER_NOTE, FULL_TECH_END_LABEL, GRAPPLE_ROW_LABEL, MINE_ROW_BLURB, MINE_ROW_LABEL, fullTechProgress, grappleRowBlurb, grappleRowDetail, overchargeRowDetail, weaponBlockShort, backswingOnlyReason, unarmedStrikeDetail, dischargedLine, usesLeftLine, USED_THIS_ROUND, CANT_MAKE_ATTACKS, NPC_STABILIZE_DETAIL, weaponModeLine, pilotWeaponLine, NOTHING_TO_RELOAD, PILOT_VERB_REASON, JOCKEY_ROW_LABEL, JOCKEY_ROW_BLURB, jockeyingDetail, jockeyedDetail, HOLD_ROW_LABEL, HOLD_ROW_BLURB, RELEASE_FROM_CLI, UNIT_LINE, heldLine, reactionLine, NOTHING_TO_USE, type GrappleRowId } from "./lib/encounter/commandMenu";
import { FIRE_CONVERTS_NOTE, FIRE_EXIT_LABEL, FIRE_SELECTED_SUB } from "./lib/encounter/TokenCommandMenu";
import type { WeaponCardState } from "./lib/encounter/combatWindows/WeaponCard";
import { DISARM_EMPTY, DISARM_NOTE, SEARCH_EMPTY, SEARCH_NOTE, stabilizeBlockReason } from "./lib/encounter/combatWindows/choosers";
import { CELL_PICK_COPY, cellCountLine } from "./lib/encounter/TargetingMode";
import { forecastRows } from "./routes/home/combatStage/tokenDragPlan";
import { GLOSSARY_CARDS, GLOSSARY_LINES } from "./lib/glossary/combatGlossary";
import { PREPARE_NEEDS_TRIGGER, PREPARE_NEEDS_WEAPON, PREPARE_PICK_VERB, prepareBlockReason } from "./lib/encounter/combatWindows/PrepareChooser";

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The tile-pane fixture — a board built to make `describeCell` emit every sentence it owns.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};
/** ARCING sets aside line of sight and nothing else; SEEKING sets aside cover too. Both have their own sentences. */
const MORTAR: WeaponProfile = { ...RIFLE, id: "w_mortar", name: "Mortar", tags: [{ id: "tg_arcing" }] };
const SEEKER: WeaponProfile = { ...RIFLE, id: "w_seeker", name: "Seeker", tags: [{ id: "tg_seeking" }] };

function mech(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(x, y),
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [RIFLE, MORTAR, SEEKER],
      allegiance: "pc",
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function object(args: { id: string; x: number; y: number; profile: ObjectProfile; statuses?: Combatant["statuses"] }): Combatant {
  const { id, x, y, profile, statuses = [] } = args;
  return {
    id,
    kind: "object",
    name: id,
    pos: squareCell(x, y),
    base: { maxHp: 20, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: profile, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

/**
 * Every cell-terrain shape whose channel lines carry a rules claim — each floor kind, each cover
 * grade, the sight veil, and **every hazard type**, because the hazard line's armor clause is
 * type-aware (`isPhysical`) and the two arms say opposite things about ARMOR.
 */
const TERRAIN_FIXTURE: TerrainProperties[] = [
  {},
  { moveCost: 2 },
  { moveCost: 3 },
  { blocksMovement: true },
  { blocksMovement: true, blocksSight: true },
  { blocksMovement: true, blocksFlight: true },
  { blocksSight: true },
  { cover: "soft" },
  { cover: "hard" },
  { cover: "soft", moveCost: 2 },
  { dangerous: true },
  { dangerous: true, hazard: "kinetic" },
  { dangerous: true, hazard: "energy" },
  { dangerous: true, hazard: "explosive" },
  { dangerous: true, hazard: "burn" },
  { dangerous: true, hazard: "heat" },
  { dangerous: true, hazard: "variable" },
  { dangerous: true, hazard: "burn", cover: "hard", moveCost: 2, blocksSight: true },
];

/** Every edge-wall shape — a full wall, and a low wall at each cover grade (the grade the board still draws identically). */
const EDGE_FIXTURE: EdgeTerrain[] = [
  { blocksMovement: true, blocksSight: true, blocksFlight: true },
  { blocksMovement: true },
  { blocksMovement: true, cover: "soft" },
  { blocksMovement: true, cover: "hard" },
  { cover: "hard" },
  { blocksSight: true },
];

/** Every object-profile shape the object note branches on, including the two "it stopped mattering" arms. */
const OBJECT_FIXTURE: { profile: ObjectProfile; statuses?: Combatant["statuses"] }[] = [
  { profile: {} },
  { profile: { cover: "soft" } },
  { profile: { cover: "hard", blocksMovement: true } },
  { profile: { blocksSight: true, blocksMovement: true, cover: "hard", moveCost: 3 } },
  { profile: { cover: "hard" }, statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] },
  { profile: { door: true, cover: "hard" }, statuses: [{ name: "Open", expiry: { kind: "until_removed" } }] },
];

const CLOUD: AreaEffect = {
  id: "a1",
  origin: squareCell(4, 4),
  shape: "disk",
  size: 1,
  grants: "soft_cover",
  source: "shooter",
  expiry: { kind: "turn", edge: "end", who: "source" },
  appliedTurn: 1,
};

/** A board carrying every fixture above at its own cell, plus an attacker and a sight-blocking wall to shoot past. */
function fixtureBoard(): { state: EncounterState; cells: { x: number; y: number }[] } {
  const base = emptyEncounter("copy", "Rules copy fixture", "2d-square");
  const terrain: Record<string, TerrainCell> = {};
  // Every fixture cell is a custom cell carrying the shape under test: the pane reads properties
  // through the tile accessor, so a custom cell reaches exactly the branch a catalogue tile would.
  const custom = (properties: TerrainProperties): TerrainCell => customTerrainCell(properties);
  const cells: { x: number; y: number }[] = [];

  TERRAIN_FIXTURE.forEach((flags, i) => {
    const x = i;
    const y = 0;
    terrain[`${x},${y}`] = custom(flags);
    cells.push({ x, y });
  });

  // A hard-cover sight-blocking column at x=2, y>=2 — so the resolved register has a real wall to
  // report standing (and for the tag arms to report standing DOWN), not a tautologically clear board.
  for (let y = 2; y < 8; y++) terrain[`2,${y}`] = custom({ blocksSight: true, cover: "hard" });

  const edges: Record<string, EdgeTerrain> = {};
  EDGE_FIXTURE.forEach((flags, i) => {
    const x = i;
    const y = 10;
    edges[`${x},${y}|${x + 1},${y}`] = flags;
    cells.push({ x, y });
  });

  const combatants: Record<string, Combatant> = { shooter: mech("shooter", 0, 4) };
  OBJECT_FIXTURE.forEach(({ profile, statuses }, i) => {
    const x = i;
    const y = 12;
    combatants[`obj${i}`] = object({ id: `obj${i}`, x, y, profile, statuses });
    cells.push({ x, y });
  });

  // The two AUTHORED-vs-RESOLVED divergence sentences, which are the pane's most load-bearing
  // rules claims (both cite Core p.66) and which no other fixture cell reaches. Both lanes run up
  // column x=0/x=1 from the shooter at (0,4), so the x=2 wall is never between.
  terrain["0,6"] = custom({ cover: "hard" }); // authored hard, resolved soft — the occupancy floor
  terrain["0,5"] = custom({ cover: "soft" }); // interposed, so a plain cell past it resolves to soft cover
  terrain["1,5"] = custom({ cover: "soft" });
  terrain["1,6"] = custom({}); // authored none, resolved soft — "the cover is between, not here"
  cells.push({ x: 0, y: 6 }, { x: 1, y: 6 });

  // One cell per catalogue tile, so the pane's tile heading (name + one sentence per property) is in
  // the corpus for every tile the GM can paint, not only for the custom cells above.
  TILE_TYPE_IDS.forEach((tile, i) => {
    terrain[`${i},14`] = { tile };
    cells.push({ x: i, y: 14 });
  });

  cells.push({ x: 4, y: 4 }); // inside the cloud
  cells.push({ x: 5, y: 4 }); // past the wall — no line of sight from the shooter
  cells.push({ x: 1, y: 4 }); // clear of the wall — in line of sight, no cover

  const state: EncounterState = {
    ...base,
    terrain,
    edges,
    combatants,
    order: Object.keys(combatants),
    areaEffects: { a1: CLOUD },
  };
  return { state, cells };
}

/** Every string one description can put in front of a reader. `detail` is nullable; an absent one is not copy. */
function sentencesOf(d: CellDescription): string[] {
  return [
    ...(d.tile ? [d.tile.name, ...d.tile.properties.map((p) => p.line)] : []),
    ...d.channels.flatMap((c) => (c.detail === null ? [c.label, c.value] : [c.label, c.value, c.detail])),
    ...d.carriers.flatMap((n) => [n.label, n.detail]),
    ...(d.resolved ? [d.resolved.against, ...d.resolved.lines] : []),
  ];
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The registry
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** One surface that renders rules claims, and the strings it can actually put on screen. */
export type CopySource = {
  /** Stable id, used in the pin's failure messages. */
  id: string;
  /** Where the copy lives, for a reader chasing a failure. */
  module: string;
  /** Why this surface counts as a rules claim rather than chrome. One sentence, standing on its own. */
  reason: string;
  /** Every string this surface can render. Never source text — see the module doc's boundary section. */
  strings: () => string[];
};

export const COPY_SOURCES: CopySource[] = [
  {
    id: "terrain-legend",
    module: "frontend/src/routes/home/terrainLegend.ts",
    reason:
      "The LEGEND window's per-class copy — the surface a GM reads to learn what a mark on the board MEANS, so every detail line is a rules claim by construction. It carried '−2 to attacks' (shape 2) through Phase 1 and 'beats 10' (shape 1) until 2026-08-31.",
    strings: () => Object.values(LEGEND_COPY).flatMap((c) => [c.label, c.detail]),
  },
  {
    id: "terrain-tiles",
    module: "frontend/src/routes/home/terrainTiles.ts",
    reason:
      "The tile catalogue's words — the palette's property chips and group names, and the one-sentence-per-property lines the hover pane leads with (`terrain-tile-types` Phases 4–5). A chip like 'soft cover' or a line like 'Hard cover: +2 Difficulty …' is the GM's whole reading of what a painted tile does, so each is a rules claim; driven over every catalogue tile, not read as source.",
    strings: () => [
      CUSTOM_TERRAIN_NAME,
      ...TILE_GROUPS.map((g) => g.label),
      ...TILE_TYPE_IDS.flatMap((id) => [TERRAIN_TILES[id].name, ...tilePropertyList(TERRAIN_TILES[id].properties).flatMap((p) => [p.chip, p.line])]),
    ],
  },
  {
    id: "status-blurbs",
    module: "frontend/src/lib/encounter/statusCatalog.ts",
    reason:
      "The status-chip tooltip's one-line blurb for every status/condition the engine can stamp. It is the only place the app states what Impaired, Lock On, Prone, Bolster or the Danger Zone actually DO, and it carried the inverted Danger Zone threshold (shape 3) until 2026-08-31.",
    strings: () => Object.values(STATUS_BLURBS),
  },
  {
    id: "tile-pane",
    module: "frontend/src/routes/home/terrainCellDescription.ts",
    reason:
      "The hovered-tile pane's fold — four channel lines, the three non-cell carriers, and the armed-shot register. Its whole purpose is to state a cell's mechanical consequence in words, so every sentence it emits is a rules claim; driven here over a fixture rather than read as source, so engine constants can never enter the corpus.",
    strings: () => {
      const { state, cells } = fixtureBoard();
      const shooter = state.combatants.shooter;
      if (!shooter) throw new Error("rules-copy fixture: the shooter is missing, so the resolved register is unreachable");
      const armings = [null, { attacker: shooter, weapon: RIFLE }, { attacker: shooter, weapon: MORTAR }, { attacker: shooter, weapon: SEEKER }, { attacker: shooter, weapon: null }];
      return armings.flatMap((armed) =>
        cells.flatMap(({ x, y }) => sentencesOf(describeCell({ state, cell: squareCell(x, y), armed }))),
      );
    },
  },
  {
    id: "overlay-advisories",
    module: "packages/rules/src/encounter/effects/seedEntries.ts",
    reason:
      "The `advisory` note on a seed overlay entry — a GM-routed sentence that reaches the play-by-play when the entry folds, so it is read as a statement of the rule that fired. The Danger Zone entry's advisory is the sibling of the status blurb above and stayed correct while that one inverted, which is exactly why both belong in one corpus.",
    strings: () =>
      SEED_ENTRIES.flatMap((e) =>
        e.effects.flatMap((eff) => {
          const advisory = (eff as { mod?: { advisory?: unknown } }).mod?.advisory;
          return typeof advisory === "string" ? [advisory] : [];
        }),
      ),
  },
  {
    id: "mine-check-outcomes",
    module: "packages/rules/src/encounter/narrate/narrate.ts",
    reason:
      "The narrated receipt's closing row for Detect Mines and Disarm Mine (`projects/mine-detect-disarm.md` 1.2, Core p.106): a pass reveals every hidden mine within Sensors, a failed sweep detects nothing, a pass on a disarm removes the mine and a failure detonates it. Driven through the exported copy over 0, 1 and 2 reveals, never read as source.",
    strings: () => [DETECT_FAILED_NOTE, ...[0, 1, 2].map(detectPassedNote), MINE_DISARMED_NOTE, MINE_DETONATES_NOTE, NO_EFFECT_NOTE],
  },
  {
    id: "resolution-narrator",
    module: "packages/rules/src/encounter/narrate/narrate.ts",
    reason:
      "The result card's story line + receipt (`resolution-narration` 1.3) — 'N Accuracy/Difficulty net', 'beats/meets/short of Evasion/E-Def N', 'beats/meets/short of DC N', 'armor N', 'resists <dtype>', 'capped at N — Stunned', and since 3.2/3.3b the cascade's 'takes N structure/stress damage', 'Structure Damage/Overheating table … lowest N', 'AI cascade check' Custom Paint Job's 'd6 rolls N (needs N)', and since 3.4 the displacement/burn and field rows — 'is moved N spaces', 'is marked for N burn', 'soft cover (disk N)' and a contest's two-sided draw. Every one of these is a Lancer-rule-adjacent number a player reads off the log, driven here over a handful of fixed fixtures (mirroring the tile-pane source above) rather than read as source, so a future edit that reintroduces one of the three banned shapes — most plausibly the cover-as-flat-modifier shape, since the accuracy-provenance row is exactly where a '-2 to attacks' phrasing would land — trips this registry instead of shipping a ninth copy of a defect this workspace has already fixed eight times.",
    strings: () => narratorFixtureStrings(),
  },
  {
    id: "command-menu-rows",
    module: "frontend/src/lib/encounter/commandMenu.ts",
    reason:
      "The token command menu's row copy (`projects/token-command-menu.md` 2.2). Overcharge's row states the heat it costs at each escalation step (Core p.73: 1, then 1d3, then 1d6, then 1d6+4, for one more Quick action) because an unexplained Overcharge row confused the table at game night, and a greyed mount row's short reason restates a weapon rule (Loading and Stabilize, Core p.105; Ordnance's before-you-move-or-act window, Core p.105; Recharge's N+ roll; Limited charges). The fire card (Phase 3) states the Aux rider's no-bonus-damage rule (Core p.70-71), a mount's one-primary-plus-one-Aux pairing, and Stop Firing's converts-to-Skirmish refund (`decisions/0049`, 2026-09-24). The live states (3.3) state the grapple follow-up's costs (Release free for the attacker, Break a contested HULL Quick action for the defender, Core p.72; the same-Size Contest at the start of the turn, Core p.69). The mine rows state Detect Mines' and Disarm Mine's Systems checks (Core p.106). An NPC's rows (`npc-command-menu` 1.3) state a feature's Recharge roll (Core p.281), its Limited uses left and a spent round cap, Invade's refusal on a unit that cannot make attacks, NPC Stabilize's fixed effect (Core p.280: clear all heat and Exposed, reload all Loading weapons), and the Ram Cannon's melee-within-Threat or ranged-beyond line and its one mode per turn (Core p.297). The unit lines (`menu-advisory-diet` R2) state that a Stunned unit takes no actions until it clears and a Shut Down one acts again by Boot Up (Core pp.77-78), and the reaction line that a unit's one reaction is open or spent (Core p.61). Driven through the exported copy functions over every step and every weapon state, never read as source.",
    strings: () => commandMenuRowStrings(),
  },
  {
    id: "command-menu-choosers",
    module: "frontend/src/lib/encounter/combatWindows/choosers.tsx",
    reason:
      "The hosted choosers' greyed reasons and notes (`projects/token-command-menu.md` 3.2), which the sheet's choosers and the command menu's chooser cards both render inline: Stabilize's Patch needs a repair left (Core p.70), Search finds only Hidden targets in Sensors range (Core p.70), Disarm Mine reaches only an adjacent mine and a failure detonates it (Core p.106), a Prepare hold needs a quick action, a named weapon for a held Skirmish and a trigger (Core pp. 71-72, the prepare-time gate), and the cell-pick targeting banner states Dismount's adjacent space and Eject's fly 6 (Core p.70). Driven through the exported copy functions over every case, never read as source.",
    strings: () => commandMenuChooserStrings(),
  },
  {
    id: "move-advisory",
    module: "frontend/src/routes/home/combatStage/tokenDragPlan.ts",
    reason:
      "The drag-ghost callout's move advisory (`projects/move-advisory.md`, `decisions/0186` item 3), in `MOVE_FORECAST_COPY`'s words that the CLI's `forecast-move` prints too. It states what a destination does under the rules: the moves left after it, that it needs a Boost first, that the move stops there because an Engaging hostile is the mover's Size or larger (Core p.62), and which hostiles could reach it next turn. Driven through `forecastRows` over one entry of every kind, never read as source.",
    strings: () => moveAdvisoryStrings(),
  },
  {
    id: "target-forecast",
    module: "packages/rules/src/encounter/attackForecastView.ts",
    reason:
      "The targeting-mode hover card (`TargetForecastPanel.tsx`, `projects/forecast-card-headline.md`) and `lvtt encounter forecast-attack`, both worded by `attackForecastRows` and its `FORECAST_COPY`: the headline hit chance, the net (`−2 DIFF`), the roll as the dice run (`1d20 +1 −best of 2d6`, Core p.13: several Accuracy or Difficulty dice apply only the highest, never a flat sum, which is shape 2's subject), the defence and Stunned's cap, what Armor does to the hit (Core p.66: Armor reduces damage by its rating, and AP and burn ignore it), and an Ammo Case round's charge cost with Efficiency's crit waiver (Ammo Case III: a crit with its ammunition expends no charges). Driven through `attackForecastRows` over a fixture forecast at every net, masked and unmasked, with every Armor case, never read as source.",
    strings: () => targetForecastStrings(),
  },
  {
    id: "combat-glossary",
    module: "frontend/src/lib/glossary/combatGlossary.ts",
    reason:
      "The combat glossary's written lines (`projects/combat-glossary.md`, `decisions/0186` item 5): what a player reads on hovering an action type (Protocol, Quick, Full, Free, Reaction, Overcharge), a stat (HP through Grit) or a roll term (Accuracy, Difficulty, Threat, Range, Mount). Each is the plain-language statement of a rule with its Core page, so every one is a rules claim; Difficulty's line is the exact subject of shape 2, and Evasion, E-Defense and Save Target state thresholds (shape 1).",
    strings: () => [GLOSSARY_LINES.type, GLOSSARY_LINES.stat, GLOSSARY_LINES.roll].flatMap((table) => Object.values(table).flatMap((l) => [l.title, l.text])),
  },
  {
    id: "heat-card",
    module: "frontend/src/lib/glossary/combatGlossary.ts",
    reason:
      "The heat explainer behind the (i) beside every HEAT track (`projects/heat-info-card.md`): what gains heat, Heat Cap, the Danger Zone, the overheating sequence and table, the NPC variant, and Stabilize / Shut Down / rest as the ways to shed it (Core pp. 67, 70-73, 77, 81, 104-106, 281). It states the Danger Zone threshold (shape 3's exact subject) and the overheating table's bands, so every line is a rules claim.",
    strings: () => Object.values(GLOSSARY_CARDS).flatMap((card) => [card.title, ...card.lines.map((l) => `${l.lead} ${l.text}`)]),
  },
];

/** Every line the target forecast card can render: each net from −3 to +3, masked and not, and every Armor case. */
function targetForecastStrings(): string[] {
  // An undisclosed hostile, so the player's view is masked.
  const hostile = mech("B", 3, 0);
  const state: EncounterState = { ...emptyEncounter("enc", "Arena"), combatants: { A: { ...mech("A", 0, 0), controllerSlotId: "p1" }, B: { ...hostile, kind: "npc", base: { ...hostile.base, allegiance: "npc" } } } };
  const kinetic = { instance: 0, type: "kinetic" as const, armor: 2, resistant: false, immune: false, doubled: false };
  const burn = { ...kinetic, instance: 1, type: "burn" as const, armor: 0 };
  const damage = { ap: false, armor: 2, armorIgnored: false, perType: [kinetic], doubled: true, substituteStructure: false, overshield: 3 };
  const base: AttackForecast = {
    attackerId: "A",
    targetId: "B",
    weaponId: "w_rifle",
    techAttack: false,
    contributions: [{ kind: "cover", name: "hard cover", carrier: "B", side: "target", value: -2 }],
    net: -2,
    bonus: 1,
    cover: "hard",
    defence: { vs: "evasion", value: 5, cappedFrom: 9, evasionCap: 5 },
    damage,
    riders: { missChance: 0.5, advantage: true, consumeOnHit: ["Lock On"], costs: [{ pool: "ms_walking_armory_3", poolName: "Ammo Case III", amount: 2, waivedOnCrit: "Efficiency" }, { pool: "ms_walking_armory_1", poolName: "Ammo Case", amount: 1 }] },
    warnings: [],
    hitChance: { hit: 0.63, crit: 0.02 },
  };
  const damages = [damage, { ...damage, ap: true }, { ...damage, armor: 0, armorIgnored: true }, { ...damage, perType: [kinetic, burn] }, { ...damage, perType: [burn] }, null];
  const forecasts = [-3, -2, -1, 0, 1, 2, 3].flatMap((net) => damages.map((d) => ({ ...base, net, damage: d })));
  return [
    ...new Set(
      forecasts.flatMap((f) =>
        [{ role: "gm" as const, viewerSlot: null }, { role: "player" as const, viewerSlot: "p1" }].flatMap((viewer) => {
          const r = attackForecastRows(state, maskAttackForecast(f, { state, ...viewer }));
          return [
            r.headline.text,
            ...(r.headline.tag !== undefined ? [r.headline.tag] : []),
            r.rollText,
            `vs ${r.defence.label} ${r.defence.valueText}`,
            ...(r.defence.capNote !== undefined ? [r.defence.capNote] : []),
            ...r.contributions.map((c) => `${c.name} ${c.valueText}`),
            ...(r.damage ?? []),
            ...r.riders,
          ];
        }),
      ),
    ),
  ];
}

/** Every line the move advisory can render: the moves-left line at 0, 1 and 2, one entry of every kind, and every Boost refusal. */
function moveAdvisoryStrings(): string[] {
  const entries: MoveForecastEntry[] = [
    { kind: "boost" as const, free: false },
    { kind: "boost" as const, free: true },
    { kind: "reaction" as const, consumerId: "overwatch", unitId: "w", unitName: "Watcher", reactionName: "Overwatch" },
    { kind: "stops" as const, unitId: "r", unitName: "Ronin" },
    { kind: "drags" as const, unitId: "a", unitName: "Assault" },
    { kind: "ends_grapple" as const, unitId: "b", unitName: "Berserker" },
    { kind: "engaged" as const, unitId: "g", unitName: "Grunt" },
    { kind: "reachable_by" as const, unitIds: ["r", "a"], unitNames: ["Ronin", "Assault"] },
  ];
  const refusals = BOOST_BLOCKER_KINDS.flatMap((blocker) => forecastRows({ entries: [{ kind: "boost_refused", blocker }], moveLeftAfter: 0 }).map((r) => r.text));
  return [...[0, 1, 2].flatMap((moveLeftAfter) => forecastRows({ entries, moveLeftAfter }).map((r) => r.text)), ...refusals];
}

/** Every greyed reason and note the hosted choosers render, and the cell-pick banner's copy (3.2). */
function commandMenuChooserStrings(): string[] {
  const stabilize = (["cool", "patch"] as const).flatMap((primary) =>
    [true, false].flatMap((canPatch) => (["", "reload", "clear_burn", "clear_condition", "end_save_effect"] as const).map((secondary) => stabilizeBlockReason({ primary, canPatch, secondary }))),
  );
  const prepare = ["", "skirmish", "ram"].flatMap((readied) => [true, false].map((missingWeapon) => prepareBlockReason({ readied, missingWeapon })));
  const cellPicks = Object.values(CELL_PICK_COPY).flatMap((c) => [c.title, c.verb, c.reach].filter(Boolean));
  return [...new Set([...stabilize, ...prepare, SEARCH_EMPTY, SEARCH_NOTE, DISARM_EMPTY, DISARM_NOTE, PREPARE_PICK_VERB, PREPARE_NEEDS_WEAPON, PREPARE_NEEDS_TRIGGER, ...cellPicks, ...[0, 1, 2].map(cellCountLine)])];
}

/**
 * The fire card's rule-stating copy (Phase 3, R7): the Aux rider's no-bonus-damage note (Core
 * p.70-71), the pairing block, and the bottom button's progress labels, including Stop Firing's
 * converts-to-Skirmish refund (`decisions/0049`'s 2026-09-24 amendment).
 */
function commandMenuFireStrings(): string[] {
  return [FIRE_RIDER_NOTE, FIRE_PAIRS_RIDER_NOTE, FIRE_PAIR_SHORT, FIRE_FIRED, FIRE_CONVERTS_NOTE, FIRE_SELECTED_SUB, ...Object.values(FIRE_EXIT_LABEL)];
}

/**
 * The live states' copy (3.3): the grapple follow-up rows (Release as the attacker's free action,
 * Break as the defender's contested HULL Quick action, Core p.72; a same-Size pair's start-of-turn
 * Contest, Core p.69) and the live Full Tech card's progress and END FULL TECH.
 */
function commandMenuLiveStrings(): string[] {
  const ids = Object.keys(GRAPPLE_ROW_LABEL) as GrappleRowId[];
  return [...ids.flatMap((id) => [GRAPPLE_ROW_LABEL[id], grappleRowBlurb(id, "Pegasus")]), grappleRowDetail("Pegasus"), FULL_TECH_END_LABEL, ...[0, 1].map(fullTechProgress)];
}

/** Every string the command menu's copy functions can render: each Overcharge step, each weapon block state. */
function commandMenuRowStrings(): string[] {
  const weapon: WeaponProfile = { ...RIFLE, id: "w_howitzer", name: "Howitzer", recharge: 5, limited: 3 };
  const mechUnit = mech("bus", 0, 0);
  const pilotUnit: Combatant = { ...mechUnit, kind: "pilot" };
  const states: WeaponCardState[] = ["destroyed", "discharged", "unloaded", "limited", "superheavy-skirmish", "superheavy-overwatch", "ordnance-window", "ordnance-overwatch", "armable"];
  const blocks = [mechUnit, pilotUnit].flatMap((combatant) =>
    states.flatMap((state) => {
      const text = weaponBlockShort({ weapon, combatant, state });
      return text === undefined ? [] : [text];
    }),
  );
  // Phase 4: a weaponless mech's unarmed strike (the engine's fallback profile) and the Backswing Cut follow-up's one-weapon reason (the Executioner talent's Backswing Cut: the same weapon).
  const phase4 = [unarmedStrikeDetail(), backswingOnlyReason({ ...mechUnit, base: { ...mechUnit.base, weapons: [weapon] } }, weaponInstanceKey(weapon))];
  // command-menu-sections: the group cards' section headings, the closed Start of turn line (Protocols are start-of-turn only, Core p.62), and a mount's reach count.
  const sections = [...Object.values(COMMAND_MENU_SECTION_HEADING), START_OF_TURN_CLOSED, ...[0, 1, 2].map(inReachLine)];
  // mine-detect-disarm: the Detect Mines and Disarm Mine rows (Core p.106).
  const mines = [...Object.values(MINE_ROW_LABEL), ...Object.values(MINE_ROW_BLURB)];
  // npc-command-menu: a feature's recharge, uses and round-cap lines, Invade's cannot-attack reason, NPC Stabilize's detail.
  const ramCannon: WeaponProfile = { ...RIFLE, id: "w_ram_cannon", name: "Ram Cannon", eitherMode: true, range: [{ kind: "range", val: 5 }, { kind: "threat", val: 2 }] };
  const modes = ([undefined, "melee", "ranged"] as const).map((latched) => weaponModeLine({ weapon: ramCannon, latched }));
  const npc = [...[5, 6].map(dischargedLine), usesLeftLine({ left: 2, max: 3 }), USED_THIS_ROUND, CANT_MAKE_ATTACKS, NPC_STABILIZE_DETAIL, ...modes];
  // pilot-command-menu: a pilot weapon's range-and-tags line (Sidearm, Ordnance, Loading), Reload's and the pilot verbs' greyed reasons, the Jockey follow-ups and Shake Off (Core p.75), and the prepared hold's Release and Drop (Core pp.71-72).
  const signature: WeaponProfile = { ...RIFLE, id: "pg_heavy_signature", name: "Heavy Signature", range: [{ kind: "range", val: 10 }], tags: [{ id: "tg_ordnance" }, { id: "tg_loading" }, { id: "tg_pilot_weapon" }] };
  const pilot = [pilotWeaponLine(signature), NOTHING_TO_RELOAD, ...Object.values(PILOT_VERB_REASON), ...Object.values(JOCKEY_ROW_LABEL), ...Object.values(JOCKEY_ROW_BLURB), jockeyingDetail("Pegasus"), jockeyedDetail("Grenadier"), ...Object.values(HOLD_ROW_LABEL), ...Object.values(HOLD_ROW_BLURB), RELEASE_FROM_CLI];
  // menu-advisory-diet: the unit lines a status states (Stunned takes every action, Shut Down lifts with Boot Up, Core p.77-78), the held-action line, the reaction line, and the empty group's one wording.
  const advisories = [...Object.values(UNIT_LINE), heldLine("Skirmish"), reactionLine({ open: true, names: ["Overwatch", "Brace"] }), reactionLine({ open: false, names: [] }), NOTHING_TO_USE];
  return [...[0, 1, 2, 3, 4].map(overchargeRowDetail), ...blocks, ...commandMenuFireStrings(), ...commandMenuLiveStrings(), ...phase4, ...sections, ...mines, ...npc, ...pilot, ...advisories];
}

/**
 * A handful of hand-built resolution fixtures, driven through {@link narrateResolution} purely to
 * harvest the STRINGS it renders — never read as source, per the module's own boundary rule.
 * Covers the receipt rows most likely to carry a rules claim: the accuracy/difficulty provenance
 * row (cover's signed count, an ally-conferred contribution), the to-hit defense clause (including
 * Stunned's Evasion cap), the ARMOR/RESIST mitigation rows, and — since `resolution-narration`
 * 2.1 — an AREA fan-out's story line (whose "(Blast 1)" shape word names a Lancer template) and
 * its `vs <target>` divider rows, and — since 2.2 — a Barrage Aux rider's `no bonus damage` row
 * (a RAW clause over a DEFINED term, Core p.70/p.71), and — since 3.1 — the SAVE row's `DC N`
 * threshold and its own save-axis accuracy/difficulty itemization, and — since 3.2 + 3.3b — the
 * structure/stress cascade's track rows, both table-check rows, the AI-tag cascade check and
 * Custom Paint Job's `d6 rolls N (needs N)` interception clause.
 */
function narratorFixtureStrings(): string[] {
  const names = (id: string) => id;
  const coverAndContributions: ToHitStep = {
    op: "to_hit",
    attacker: "brin",
    target: "goblin",
    d20: 6,
    accuracy: -3,
    statusAccuracy: { intent: 0, attacker: 0, target: 1, cover: -2 },
    accuracyContributions: [{ name: "Lock On", carrier: "goblin", side: "target", value: 1 }],
    bonus: 2,
    total: 5,
    vs: "evasion",
    defense: 10,
    cover: "hard",
    result: "miss",
  };
  const stunnedCap: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 10, bonus: 0, accuracy: 0, total: 10, vs: "evasion", defense: 5, evasionCap: 5, result: "hit" };
  const armorAndResist: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 12, bonus: 0, accuracy: 0, total: 12, vs: "evasion", defense: 8, result: "hit" };
  const resistDamage: DamageStep = { op: "damage", dtype: "energy", dice: [6], sides: 6, bonus: 0, preMitigation: 6, ap: false, armor: 1, resisted: true, final: 3, crit: false, target: "goblin", source: { kind: "weapon", name: "Beam Rifle" } };
  const resistHp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -3 };
  const about: ResolutionAbout = { actor: "brin", weapon: { name: "Rifle" } };
  // An AREA fan-out (resolution-narration 2.1) — two `to_hit` segments, so this fixture's strings
  // include the shape word the story line names off `about.weapon.area` ("Blast 1") and the
  // `vs <target>` divider rows, neither of which any single-target fixture above renders.
  const areaHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 18, bonus: 0, accuracy: 0, total: 18, vs: "evasion", defense: 8, result: "hit" };
  const areaDamage: DamageStep = { op: "damage", dtype: "explosive", dice: [4], sides: 6, bonus: 1, preMitigation: 5, ap: false, armor: 1, resisted: false, final: 4, crit: false, target: "goblin", source: { kind: "weapon", name: "Mortar" } };
  const areaHp: HpDeltaStep = { op: "hp_delta", target: "goblin", delta: -4 };
  const areaMiss: ToHitStep = { op: "to_hit", attacker: "brin", target: "cass", d20: 3, bonus: 0, accuracy: 0, total: 3, vs: "evasion", defense: 8, result: "miss" };
  const areaAbout: ResolutionAbout = { actor: "brin", weapon: { name: "Mortar", area: { kind: "blast", size: 1 } } };
  // A BARRAGE Aux-rider shot (resolution-narration 2.2) — its `AUX RIDER   no bonus damage` row
  // states a RAW rule (Core p.70/p.71: an Auxiliary rider "doesn't deal bonus damage"), and
  // "bonus damage" is a DEFINED term whose meaning this workspace has already got wrong once at
  // the engine layer (`decisions/0051` D2 halved a weapon's own flat addend as if it were bonus
  // damage). That makes the row exactly the shape this registry exists to keep honest, so the
  // fixture drives it rather than leaving the phrase unregistered.
  const barrageAbout: ResolutionAbout = { actor: "brin", weapon: { name: "Pistol" }, barrage: true, noBonus: true };
  // The CONSEQUENCE rows (resolution-narration 2.5). Three of the five carry a rules claim a
  // reader takes at face value: `LOADING` restates RAW Core p.105 ("This weapon must be reloaded
  // after each use"), `MISS CHANCE` states a probability and the fact that it resolves BEFORE the
  // d20 (Core p.77's Invisible), and `HEAT` is a signed movement on the heat track — the same
  // axis whose copy this workspace has already got backwards once ("at or below half heat").
  const consequenceHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, bonus: 0, accuracy: 0, total: 14, vs: "evasion", defense: 8, result: "hit" };
  const consequenceAbout: ResolutionAbout = { actor: "brin", weapon: { name: "Hand Cannon" } };
  const consequenceSteps: ResolvedStepFixture[] = [
    consequenceHit,
    { op: "resource_set", target: "brin", key: "loaded:manual:0", val: 0, prev: 0, prevAbsent: true },
    { op: "status_remove", target: "goblin", status: "Lock On" },
    { op: "status_add", target: "goblin", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } },
    { op: "heat_delta", target: "brin", delta: 2 },
  ];
  const missChanceSteps: ResolvedStepFixture[] = [{ op: "miss_chance", attacker: "brin", target: "goblin", coin: 1, chance: 0.5 }];
  // A TECH ATTACK (resolution-narration 2.3). Two strings this source's own `reason` has always
  // CLAIMED to cover but which no fixture actually produced until now, because every fixture above
  // rolls `vs: "evasion"`: the `vs E-Def N` clause (a Lancer defense a reader takes at face value,
  // and the one the engine checks a tech attack against — never Evasion, never cover-modified),
  // and the `declared ±N` accuracy bit, which names a count of DICE and is therefore on the same
  // axis as the cover-as-flat-modifier defect this registry exists to catch. The story line
  // ("makes a tech attack on …") is registered with them.
  const techHit: ToHitStep = {
    op: "to_hit",
    attacker: "brin",
    target: "goblin",
    d20: 10,
    accuracy: 3,
    statusAccuracy: { intent: 1, attacker: 0, target: 0 },
    bonus: 2,
    total: 15,
    vs: "edef",
    defense: 8,
    result: "hit",
  };
  const techSteps: ResolvedStepFixture[] = [techHit, { op: "heat_delta", target: "goblin", delta: 2 }, { op: "status_add", target: "goblin", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } }];
  const techAbout: ResolutionAbout = { actor: "brin", action: "quick_tech" };
  // A forced SAVE (resolution-narration 3.1). Its row carries two rules claims of exactly the
  // shape this registry exists to keep honest: `beats|meets|short of DC N` (a threshold a reader
  // takes at face value, and the axis of the workspace's own "beats 10" defect — a check that
  // passes at exactly the number), and a second `N Accuracy/Difficulty net` itemization on the SAVE axis, which is
  // the cover-as-flat-modifier shape one layer over from where it has already been miswritten.
  // Two fixtures because the branches emit different sentences: a rolled save and a conceded one.
  const saveHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 14, bonus: 0, accuracy: 0, total: 14, vs: "evasion", defense: 8, result: "hit" };
  const saveSteps: ResolvedStepFixture[] = [
    saveHit,
    { op: "save", actor: "goblin", against: "hull", d20: 10, accuracy: -4, accuracyContributions: [{ name: "Impaired", carrier: "goblin", value: -1 }], bonus: 10, total: 16, dc: 13, result: "pass" },
  ];
  const concededSaveSteps: ResolvedStepFixture[] = [saveHit, { op: "save", actor: "goblin", against: "agility", d20: 0, accuracy: 0, bonus: 0, total: 0, dc: 13, result: "fail", conceded: true }];
  // The STRUCTURE/STRESS CASCADE (resolution-narration 3.2 + 3.3b). Four new rows carry a rules
  // claim a reader takes at face value, and the registry would otherwise be green about copy it
  // has never seen: `STRUCTURE`/`STRESS` name the two tracks and the direction a point moved on
  // them (RAW Core p.79/p.80 — "take 1 structure damage"); the table row names the check's own
  // dice pool and the lowest-face rule those tables are read by; `CASCADE` reports an AI-tag
  // cascade check (Core p.71) whose THRESHOLD is deliberately not restated, so a future edit that
  // helpfully adds "on a 1" lands in the swept corpus rather than shipping unchecked; and
  // `PAINT JOB` states Custom Paint Job's own d6-versus-threshold clause. The interception row is
  // the highest-risk of the four: it is the one place the narrator prints a die, a threshold and a
  // verdict in one sentence, which is the shape a "needs a 6 or better" / "beats 6" drift would
  // take — the same axis as the workspace's own "beats 10" defect.
  const cascadeHit: ToHitStep = { op: "to_hit", attacker: "brin", target: "goblin", d20: 15, bonus: 1, accuracy: 0, total: 16, vs: "evasion", defense: 8, result: "hit" };
  const cascadeSteps: ResolvedStepFixture[] = [
    cascadeHit,
    { op: "structure_delta", target: "goblin", delta: -1 },
    { op: "table_check", kind: "structure_damage", target: "goblin", dice: [3], lowest: 3, ones: 0, track: 3, row: "System Trauma" },
    { op: "destroy_item", target: "goblin", key: "system:0", destroyed: true },
    { op: "ai_cascade_check", target: "goblin", d20: 1, cascaded: true },
    { op: "hp_delta", target: "goblin", delta: 11 },
  ];
  const stressCascadeSteps: ResolvedStepFixture[] = [
    cascadeHit,
    { op: "stress_delta", target: "brin", delta: -1 },
    { op: "table_check", kind: "overheating", target: "brin", dice: [1, 1], lowest: 1, ones: 2, track: 2, row: "Irreversible Meltdown" },
    { op: "destroy", target: "brin", destroyed: true, vaporized: true },
  ];
  const paintJobSteps: ResolvedStepFixture[] = [
    cascadeHit,
    { op: "structure_delta", target: "goblin", delta: -1 },
    { op: "affordance_use_set", target: "goblin", key: "ms_custom_paint_job:0", uses: 1 },
    { op: "intercept", target: "goblin", source: { name: "Custom Paint Job", id: "ms_custom_paint_job" }, sides: 6, threshold: 6, roll: 6, ignored: true },
    { op: "hp_delta", target: "goblin", delta: 1 },
    { op: "structure_delta", target: "goblin", delta: 1 },
  ];
  const declinedPaintJobSteps: ResolvedStepFixture[] = [
    cascadeHit,
    { op: "structure_delta", target: "goblin", delta: -1 },
    { op: "intercept", target: "goblin", source: { name: "Custom Paint Job", id: "ms_custom_paint_job" }, sides: 6, threshold: 6, ignored: false, declined: true },
  ];
  // The DISPLACEMENT/BURN group and 3.4's remaining rows (`resolution-narration` 3.4). Three of
  // them carry a rules claim a reader takes at face value, and the registry would otherwise be
  // green about copy it has never seen. `DISPLACED` names a distance in SPACES — the unit Lancer
  // measures movement in, and the row deliberately says "is moved" rather than the old ledger's
  // "knocked back", because the same op records a push, a pull and an effect-directed voluntary
  // reposition. `BURN` names the marked-burn track and the direction a mark moved on it (Core
  // p.69); the mark is not the damage, so a future edit that helpfully rewrites it to "takes N
  // burn" — restating the RESULT row's own fact — lands in the swept corpus. `AREA` names a
  // template shape and size and the cover it GRANTS: "soft cover" is the exact phrase whose
  // engine meaning (`+1 Difficulty`, a signed count of DICE) this workspace has already written
  // down backwards, so it belongs in the corpus rather than out of it.
  const displacementSteps: ResolvedStepFixture[] = [
    consequenceHit,
    { op: "forced_move", target: "goblin", from: { grid: "square", x: 3, y: 0 }, to: { grid: "square", x: 5, y: 0 }, distance: 2 },
    { op: "burn_set", target: "goblin", burn: 4, prev: 0 },
    { op: "move", target: "goblin", from: { grid: "square", x: 5, y: 0 }, to: null },
  ];
  const fieldSteps: ResolvedStepFixture[] = [
    consequenceHit,
    { op: "area_add", area: { id: "cloud-1", origin: { grid: "square", x: 4, y: 4 }, shape: "disk", size: 2, grants: "soft_cover", source: "brin", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 1 } },
    { op: "contest", challenger: "brin", defender: "goblin", challengerAxis: "hull", defenderAxis: "agility", challengerRoll: { d20: 12, accuracy: 0, bonus: 2, total: 14 }, defenderRoll: { d20: 9, accuracy: 0, bonus: 1, total: 10 }, winner: "challenger", tie: false },
    { op: "concealed_set", target: "goblin", concealed: false, prev: true },
  ];
  const fixtures: { steps: ResolvedStepFixture[]; about?: ResolutionAbout }[] = [
    { steps: [coverAndContributions], about },
    { steps: [stunnedCap], about },
    { steps: [armorAndResist, resistDamage, resistHp], about },
    { steps: [areaHit, areaDamage, areaHp, areaMiss], about: areaAbout },
    { steps: [armorAndResist, resistDamage, resistHp], about: barrageAbout },
    { steps: consequenceSteps, about: consequenceAbout },
    { steps: missChanceSteps, about: consequenceAbout },
    { steps: techSteps, about: techAbout },
    { steps: saveSteps, about: consequenceAbout },
    { steps: concededSaveSteps, about: consequenceAbout },
    { steps: cascadeSteps, about: consequenceAbout },
    { steps: stressCascadeSteps, about: consequenceAbout },
    { steps: paintJobSteps, about: consequenceAbout },
    { steps: declinedPaintJobSteps, about: consequenceAbout },
    { steps: displacementSteps, about: consequenceAbout },
    { steps: fieldSteps, about: consequenceAbout },
  ];
  return fixtures.flatMap(({ steps, about: a }) => {
    const r = narrateResolution({ steps, about: a, names });
    return r ? [r.story, ...r.receipt.flatMap((row) => [row.label, row.text])] : [];
  });
}

type ResolvedStepFixture = Extract<ResolvedStep, { op: "to_hit" | "damage" | "hp_delta" | "resource_set" | "status_add" | "status_remove" | "heat_delta" | "miss_chance" | "save" | "structure_delta" | "stress_delta" | "table_check" | "ai_cascade_check" | "destroy" | "destroy_item" | "affordance_use_set" | "intercept" | "move" | "forced_move" | "burn_set" | "contest" | "area_add" | "concealed_set" }>;

/** One banned phrasing, with the book behind it and the two witnesses that keep it honest. */
export type CopyRule = {
  id: string;
  /** The phrasing no registered copy string may contain. */
  pattern: RegExp;
  /** What the book says and what our engine does — the two things a fix has to reconcile. Cite the page. */
  reason: string;
  /**
   * The real historical defective string this rule exists to catch. The pin asserts the pattern
   * MATCHES it — a rule that no longer catches its own witness has been weakened into decoration.
   */
  witness: string;
  /**
   * The corrected phrasing, which must appear somewhere in the corpus. Without this the rule is a
   * pure negative: it would go green forever the moment its subject copy moved or was deleted.
   */
  mustAppear: RegExp;
};

export const COPY_RULES: CopyRule[] = [
  {
    id: "difficulty-as-flat-modifier",
    // A NEGATIVE number attached to attacks, hitting, or accuracy. RAW's own player-facing terms
    // are "+N Accuracy" and "+N Difficulty" — both positive, both counts of d6 — so a minus sign in
    // front of a number in front of "attacks"/"hit"/"the roll"/"accuracy" is always the flat-modifier reading
    // ("the roll" since `combat-glossary`, whose Difficulty line is the likeliest place for "−1 to the roll").
    // (`+N accuracy` stays legal: it is the book's phrasing, and Prone/Lock On/Bolster all use it.)
    pattern: /[−–—-]\s?\d+\s*(?:to\s+(?:attacks?|hit|(?:the\s+|your\s+)?(?:attack|rolls?))|\s*acc(?:uracy)?\b)/i,
    reason:
      "Core p.66 prices cover as +1 Difficulty (soft) / +2 Difficulty (hard), and Core p.13 defines one point of Difficulty as `subtract 1d6, keep the highest`. Hard cover therefore costs the attacker the highest of 2d6 — about −4.5 on average — and is never a flat −2. Our own engine had this right the whole time (`packages/domain/src/encounter/steps.ts` renders '+2 Diff (hard cover)'), so a reader was shown two different rules for the same thing. The trap: the engine's internal cover term IS a signed count (`coverAcc: -1`) and it counts DICE.",
    witness: "−2 to attacks against a target sheltering here",
    mustAppear: /\+2 Difficulty/,
  },
  {
    id: "strict-threshold-on-a-check",
    pattern: /\b(?:beats?|above|over|higher\s+than|greater\s+than|exceeds?)\s+(?:a\s+)?\d+\b/i,
    reason:
      "Core p.13: 'On a total of 10+, you succeed.' Every check predicate in this engine is `total >= DC` (`DANGEROUS_TERRAIN_DC`, `BURN_SAVE_DC`, `MINE_SYSTEMS_DC`, `SAVE_ENDS_DC`), so a 10 PASSES. 'Beats 10' / 'over 10' teaches 11+ and makes the check one point harder than the rule. Say the target number, or 'N or better'.",
    witness: "deals 5 damage unless an ENGINEERING check beats 10",
    mustAppear: /10 or better|target number 10/,
  },
  {
    id: "heat-threshold-direction",
    pattern: /(?:heat[^.;]*\bat or below\b|\bat or below\b[^.;]*heat)/i,
    reason:
      "Core p.62: 'Characters are in the DANGER ZONE when half or more of their heat is filled in'; the tag glossary (p.104) prices it as 'heat equal to at least half of their HEAT CAP'. Our gate is `heat >= maxHeat/2` (`packages/rules/src/encounter/effects/predicate.ts`). 'At or below' inverts the threshold outright — it tells a GM the COOL mech is the smoking one, and it is the only one of the three shapes that makes the copy the exact opposite of the rule rather than merely off by one.",
    witness: "at or below half of maximum heat capacity; some systems and talents require it",
    mustAppear: /at or above half of maximum heat capacity/,
  },
  {
    id: "hard-cover-for-the-occupant",
    // Hard cover's +2 Difficulty attached to a target ON the cover rather than behind it.
    pattern: /\+2 Difficulty[^.]*\btarget (?:sheltering|standing) (?:here|in it|on it)\b/i,
    reason:
      "Core p.66 gives hard cover to a target sheltering behind it and adjacent to it; a target standing in it is obscured, which is soft cover. The engine agrees: `packages/domain/src/encounter/terrain.ts`'s occupancy floor folds a target standing on a hard-cover cell to `soft`, never `hard`. The tile pane's COVER row said '+2 Difficulty … against a target sheltering here' beside a tile line saying the opposite until 2026-10-01 (`terrain-tile-types` ^ggd8).",
    witness: "+2 Difficulty on ranged attacks against a target sheltering here — subtract the highest of 2d6.",
    mustAppear: /standing in it, or further back, gets soft cover/,
  },
  {
    id: "reaction-spent-until-own-turn",
    // The reaction allotment described as lasting until the reactor's OWN next turn.
    pattern: /reaction[^.]*\bspent until your next turn\b/i,
    reason:
      "Core p.61: 'a character can take only one reaction per turn (their turn or that of another character)'. The engine reopens every combatant's reaction slot at the start of every turn; only the SAME named reaction waits for the reactor's own next turn (Core p.73, `decisions/0056`, `activate` in `packages/domain/src/encounter/handlers/turns.ts`). 'Your reaction is spent until your next turn starts' teaches that a mech that Overwatched on one enemy's turn can't Brace on the next, which is the bug the 2026-10-10 rehearsal found in the engine itself (`session-stable` 1.5).",
    witness: "You can take one reaction per turn, yours or anyone else's, and a reaction you use is spent until your next turn starts.",
    mustAppear: /one reaction per turn, yours or anyone else's\. A reaction you use can't be used again until your own next turn starts/,
  },
];

/** Every registered string, tagged with the source it came from — what the pin sweeps. */
export function rulesCopyCorpus(): { source: string; text: string }[] {
  return COPY_SOURCES.flatMap((s) => s.strings().map((text) => ({ source: s.id, text })));
}
