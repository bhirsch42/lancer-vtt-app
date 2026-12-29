/**
 * Unit tests for the **combat-inspector pure model** — the
 * host-agnostic core the COMBAT.app combat-resolution windows lean on. Pure decisions are proven
 * here (the on-canvas click-through itself is a manual browser trace — no CDP, the combat caveat):
 *
 *   - {@link aimResolvesToFire} — the click-to-target decision: with an action armed, a click on a
 *     *different* combatant fires the action rather than re-selecting.
 *   - {@link armedCellSightlines} — the per-cell targetability +
 *     cover advisory the reach-wash overlay draws from: LoS is a **cell** property here, computed
 *     straight from the attacker's footprint to each reach-wash cell against a real square
 *     encounter with `set_terrain`/`set_edge`-authored obstacles (mirroring the hex
 *     `terrainVisibility` fixtures in `packages/domain/src/encounter/terrain.test.ts`), so an empty
 *     cell reports targetable exactly like an occupied one would.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { checkTechRange } from "@lancer-vtt/rules";
import {
  applyEncounter,
  attackReachCellList,
  attackReachKeys,
  emptyEncounter,
  HIDDEN_STATUS,
  type Combatant,
  type EncounterState,
  type PilotData,
  type WeaponProfile,
  customTerrainCell,
  worldFor,
} from "@lancer-vtt/domain";
import { unwrap, type WireCell } from "@lancer-vtt/shared";
import { partialCombatant } from "@lancer-vtt/domain/testing";
import { deployMech } from "./deploy";
import {
  aimResolvesToFire,
  appendDirectedDeployPick,
  armDirectedDeployDraft,
  armedCellSightlines,
  attackTargetLosBlocked,
  cellPickBypassesSelect,
  directedDeployDraftComplete,
  directedDeployPendingMarks,
  inspectorWindowId,
  inspectorCombatantId,
  inspectorSpec,
  popDirectedDeployPick,
  roomInspectorWindowId,
  roomInspectorRoomId,
  roomInspectorSpec,
  searchTargetReason,
  grappleTargetReason,
  improvisedAttackTargetReason,
  techTargetReason,
  sensorReachCells,
  type ActionDraft,
  type CellSightline,
} from "./combatInspector";

/** Find a {@link CellSightline} by its `x,y` cell, or `undefined` if that cell isn't in the reach wash. */
function cellAt(sightlines: CellSightline[], x: number, y: number): CellSightline | undefined {
  return sightlines.find((s) => s.key === `${x},${y}`);
}

const compendium = loadCoreCompendium();
const ACTOR = "gm";
const EVEREST = "mf_standard_pattern_i_everest";

function everestPilot(id: string): PilotData {
  return {
    id,
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [{ id: `${id}-m`, name: "Everest", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: ACTOR,
  };
}

/** Deploy two everests (`a`, `b`) into a square encounter and place them at the given cells. */
function twoPlaced(aCell: { x: number; y: number } | null, bCell: { x: number; y: number } | null): EncounterState {
  let s = emptyEncounter("e", "E", "2d-square");
  for (const [id, cell] of [["a", aCell], ["b", bCell]] as const) {
    const d = deployMech({ actorId: ACTOR, pilot: everestPilot(id), mechIdx: 0, compendium, combatantId: id });
    if (!d.ok) throw new Error(d.error);
    s = unwrap(applyEncounter(s, d.value)).state;
    if (cell) {
      s = unwrap(applyEncounter(s, { type: "move_token", actorId: ACTOR, combatantId: id, to: { grid: "square", x: cell.x, y: cell.y } })).state;
    }
  }
  return s;
}

// The armed aim carries its own attacker — it is not passed separately.
const SKIRMISH: ActionDraft = { attackerId: "a", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0 };

describe("aimResolvesToFire — the click-to-target decision", () => {
  test("an armed action + a click on a different combatant fires", () => {
    expect(aimResolvesToFire(SKIRMISH, "b")).toBe(true);
  });

  test("no armed action ⇒ never fires (plain selection)", () => {
    expect(aimResolvesToFire(null, "b")).toBe(false);
  });

  test("clicking the armed attacker itself does not fire (no self-target)", () => {
    expect(aimResolvesToFire(SKIRMISH, "a")).toBe(false);
  });

  test("an empty-space click (null) does not fire", () => {
    expect(aimResolvesToFire(SKIRMISH, null)).toBe(false);
  });

  test("a second unit's aim fires at the first (the attacker is intrinsic to the aim)", () => {
    const fromB: ActionDraft = { attackerId: "b", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0 };
    expect(aimResolvesToFire(fromB, "a")).toBe(true);
    expect(aimResolvesToFire(fromB, "b")).toBe(false);
  });

  test("a Barrage-armed click fires the armed weapon at the clicked target, but only once a weapon card is armed", () => {
    // No weapon card armed yet (`weaponId === ""`) → a click just selects (the in-panel chooser is
    // still picking the weapon), mirroring the empty-aim opener state.
    const unarmed: ActionDraft = { attackerId: "a", mode: "barrage", weaponId: "", profileId: "", accuracy: 0 };
    expect(aimResolvesToFire(unarmed, "b")).toBe(false);
    // A weapon card armed → the next board click fires THAT one shot (roll-as-you-assign), never at self.
    const armed: ActionDraft = { attackerId: "a", mode: "barrage", weaponId: "w1", profileId: "", accuracy: 0 };
    expect(aimResolvesToFire(armed, "b")).toBe(true);
    expect(aimResolvesToFire(armed, "a")).toBe(false);
  });

  test("a Ram-armed click fires at the clicked target (single-target melee — picked on the board), but never at the attacker itself", () => {
    const ram: ActionDraft = { attackerId: "a", mode: "ram", push: true };
    expect(aimResolvesToFire(ram, "b")).toBe(true);
    expect(aimResolvesToFire(ram, "a")).toBe(false);
  });

  test("a Grapple-armed click fires at the clicked target (single-target melee, no up-front declaration — picked on the board), but never at the attacker itself", () => {
    const grapple: ActionDraft = { attackerId: "a", mode: "grapple" };
    expect(aimResolvesToFire(grapple, "b")).toBe(true);
    expect(aimResolvesToFire(grapple, "a")).toBe(false);
    expect(aimResolvesToFire(grapple, null)).toBe(false);
  });

  test("an Improvised-Attack-armed click fires at the clicked target (single-target melee, no up-front declaration — picked on the board), but never at the attacker itself", () => {
    const improv: ActionDraft = { attackerId: "a", mode: "improvised_attack" };
    expect(aimResolvesToFire(improv, "b")).toBe(true);
    expect(aimResolvesToFire(improv, "a")).toBe(false);
    expect(aimResolvesToFire(improv, null)).toBe(false);
  });

  test("a Stabilize-armed click never fires (self-targeted; primary + secondary picked in-panel)", () => {
    const stabilize: ActionDraft = { attackerId: "a", mode: "stabilize" };
    expect(aimResolvesToFire(stabilize, "b")).toBe(false);
    expect(aimResolvesToFire(stabilize, "a")).toBe(false);
  });

  test("a Quick Tech-armed click fires the armed option at the clicked target, but only once an option row is armed (tech-board-targeting Phase 4)", () => {
    // No option armed yet (`optionId === ""`) → a click just selects (the in-panel chooser is still
    // picking which of the four options), mirroring Barrage's empty-aim opener state.
    const unarmed: ActionDraft = { attackerId: "a", mode: "quick_tech", optionId: "", accuracy: 0 };
    expect(aimResolvesToFire(unarmed, "b")).toBe(false);
    // An option armed → the next board click fires it, never at self.
    const armed: ActionDraft = { attackerId: "a", mode: "quick_tech", optionId: "scan", accuracy: 0 };
    expect(aimResolvesToFire(armed, "b")).toBe(true);
    expect(aimResolvesToFire(armed, "a")).toBe(false);
  });

  test("a Full Tech-armed click fires the armed pick at the clicked target, but only once an option row is armed (tech-board-targeting Phase 5)", () => {
    // No option armed yet (`optionId === ""`) → a click just selects, mirroring Quick Tech/Barrage's
    // empty-aim state (the in-panel chooser is still picking which option this pick will be).
    const unarmed: ActionDraft = { attackerId: "a", mode: "full_tech", optionId: "", accuracy: 0 };
    expect(aimResolvesToFire(unarmed, "b")).toBe(false);
    // An option armed → the next board click fires it, never at self.
    const armed: ActionDraft = { attackerId: "a", mode: "full_tech", optionId: "bolster", accuracy: 0 };
    expect(aimResolvesToFire(armed, "b")).toBe(true);
    expect(aimResolvesToFire(armed, "a")).toBe(false);
  });

  test("a Search-armed click on another token fires it (decisions/0188: Search from the Hidden token)", () => {
    const search: ActionDraft = { attackerId: "a", mode: "search" };
    expect(aimResolvesToFire(search, "b")).toBe(true);
    expect(aimResolvesToFire(search, "a")).toBe(false); // the searcher's own token selects
  });

  test("an activate_sites-armed click never fires at a token (directed multi-pick placement — every commit is a board CELL, jericho-directed-placement D1/Phase 2.1)", () => {
    const sites: ActionDraft = { attackerId: "a", mode: "activate_sites", actionId: "ms_pattern_a_jericho_deployable_cover:0", count: 2, size: 1, picks: [] };
    expect(aimResolvesToFire(sites, "b")).toBe(false);
    expect(aimResolvesToFire(sites, "a")).toBe(false);
    // Still excluded mid-draft, with one pick already accumulated.
    const midDraft: ActionDraft = { ...sites, picks: [{ grid: "square", x: 6, y: 5 }] };
    expect(aimResolvesToFire(midDraft, "b")).toBe(false);
  });

  test("a Dismount/Eject-armed click never fires at a token (`eject-pilot-bridge-browser` Phase 1 — every commit is the pilot's landing CELL, not a token)", () => {
    const dismount: ActionDraft = { attackerId: "a", mode: "dismount" };
    const eject: ActionDraft = { attackerId: "a", mode: "eject" };
    expect(aimResolvesToFire(dismount, "b")).toBe(false);
    expect(aimResolvesToFire(dismount, "a")).toBe(false);
    expect(aimResolvesToFire(eject, "b")).toBe(false);
    expect(aimResolvesToFire(eject, "a")).toBe(false);
  });

  test("a system-granted tech-attack-armed click fires at the clicked target, same one-click shape as `activate` (`system-granted-tech-attacks` Phase 3)", () => {
    // Unlike Quick/Full Tech, a `tech_attack` row already names its `actionId` at arm time (the
    // granted row's own composite id) — there is no in-panel option-armed gate to wait out, so it
    // fires from the moment it's armed, exactly like `activate`.
    const armed: ActionDraft = { attackerId: "a", mode: "tech_attack", actionId: "ms_markerlight:0", accuracy: 0 };
    expect(aimResolvesToFire(armed, "b")).toBe(true);
    expect(aimResolvesToFire(armed, "a")).toBe(false);
    expect(aimResolvesToFire(armed, null)).toBe(false);
  });
});

describe("cellPickBypassesSelect — the cell-pick token-press routing decision (cell-pick-targeting-completion Phase 1)", () => {
  test("not armed ⇒ never bypasses (a plain token press always selects, no throw armed)", () => {
    expect(cellPickBypassesSelect(false, null, "3,3")).toBe(false);
    expect(cellPickBypassesSelect(false, new Set(["3,3"]), "3,3")).toBe(false);
  });

  test("armed + attackRange null (action declares no reach) ⇒ bypasses everywhere, mirroring onCommitCell's ungated case", () => {
    expect(cellPickBypassesSelect(true, null, "3,3")).toBe(true);
    expect(cellPickBypassesSelect(true, null, "99,99")).toBe(true);
  });

  test("armed + the pressed cell is inside attackRange ⇒ bypasses select (falls through to onCommitCell)", () => {
    expect(cellPickBypassesSelect(true, new Set(["3,3", "4,3"]), "3,3")).toBe(true);
  });

  test("armed + the pressed cell is OUTSIDE attackRange ⇒ does not bypass (the press still selects, refusing the out-of-range site)", () => {
    expect(cellPickBypassesSelect(true, new Set(["4,3"]), "9,9")).toBe(false);
  });

  test("armed + an empty attackRange (nothing reachable) ⇒ never bypasses", () => {
    expect(cellPickBypassesSelect(true, new Set(), "3,3")).toBe(false);
  });
});

describe("directed multi-pick placement draft — the pure transitions (jericho-directed-placement D1/D8, Phase 2.1)", () => {
  const REQUIREMENT = { count: 2, size: 1 };
  const CELL_A: WireCell = { grid: "square", x: 6, y: 5 };
  const CELL_B: WireCell = { grid: "square", x: 6, y: 6 };
  const CELL_C: WireCell = { grid: "square", x: 7, y: 5 };

  test("armDirectedDeployDraft mints a fresh draft — count/size from the requirement, picks empty", () => {
    expect(armDirectedDeployDraft("a", "ms_pattern_a_jericho_deployable_cover:0", REQUIREMENT)).toEqual({
      attackerId: "a",
      mode: "activate_sites",
      actionId: "ms_pattern_a_jericho_deployable_cover:0",
      count: 2,
      size: 1,
      picks: [],
    });
  });

  test("a drone requirement's Sensors placement rides the draft to the wash (ll1-drones 2.1)", () => {
    expect(armDirectedDeployDraft("a", "ms_hive_drone:0", { count: 1, size: 0.5, placement: "sensors" })).toMatchObject({ placement: "sensors" });
    expect(armDirectedDeployDraft("a", "act", REQUIREMENT)).not.toHaveProperty("placement");
  });

  test("appendDirectedDeployPick grows picks by one, in order, without mutating the input draft", () => {
    const draft = armDirectedDeployDraft("a", "act", REQUIREMENT);
    const afterOne = appendDirectedDeployPick(draft, CELL_A);
    expect(afterOne.picks).toEqual([CELL_A]);
    expect(draft.picks).toEqual([]); // the original draft is untouched (pure, immutable)
    const afterTwo = appendDirectedDeployPick(afterOne, CELL_B);
    expect(afterTwo.picks).toEqual([CELL_A, CELL_B]);
    expect(afterOne.picks).toEqual([CELL_A]); // still untouched
  });

  test("appendDirectedDeployPick refuses to grow past count (defensive no-op, same reference back)", () => {
    const full = { ...armDirectedDeployDraft("a", "act", REQUIREMENT), picks: [CELL_A, CELL_B] };
    const attempted = appendDirectedDeployPick(full, CELL_C);
    expect(attempted).toBe(full); // same reference — a true no-op, not a copy with the same contents
    expect(attempted.picks).toEqual([CELL_A, CELL_B]);
  });

  test("popDirectedDeployPick (the D7 back affordance) removes exactly the LAST pick", () => {
    const twoPicked = { ...armDirectedDeployDraft("a", "act", REQUIREMENT), picks: [CELL_A, CELL_B] };
    const backOne = popDirectedDeployPick(twoPicked);
    expect(backOne.picks).toEqual([CELL_A]);
    expect(twoPicked.picks).toEqual([CELL_A, CELL_B]); // original untouched
    const backTwo = popDirectedDeployPick(backOne);
    expect(backTwo.picks).toEqual([]);
  });

  test("popDirectedDeployPick on an empty draft is a defensive no-op (same reference back)", () => {
    const empty = armDirectedDeployDraft("a", "act", REQUIREMENT);
    expect(popDirectedDeployPick(empty)).toBe(empty);
  });

  test("directedDeployDraftComplete is false until picks.length reaches count, then true", () => {
    const empty = armDirectedDeployDraft("a", "act", REQUIREMENT);
    expect(directedDeployDraftComplete(empty)).toBe(false);
    const onePicked = appendDirectedDeployPick(empty, CELL_A);
    expect(directedDeployDraftComplete(onePicked)).toBe(false);
    const twoPicked = appendDirectedDeployPick(onePicked, CELL_B);
    expect(directedDeployDraftComplete(twoPicked)).toBe(true);
  });

  test("a 1-pick requirement (the turret drone, post-D8) completes after its single pick", () => {
    const turret = armDirectedDeployDraft("a", "ms_turret_drones:0", { count: 1, size: 0.5 });
    expect(directedDeployDraftComplete(turret)).toBe(false);
    expect(directedDeployDraftComplete(appendDirectedDeployPick(turret, CELL_A))).toBe(true);
  });

  // Non-tautology check: append THEN pop returns to the exact same picks (not just "shorter than
  // append alone"), proving pop truly undoes append rather than merely truncating to a coincidental
  // length. Deliberately does not assert reference equality (both sides independently build a new
  // array), only structural equality of the accumulated state.
  test("append then pop round-trips back to the pre-append picks", () => {
    const draft = { ...armDirectedDeployDraft("a", "act", REQUIREMENT), picks: [CELL_A] };
    const roundTripped = popDirectedDeployPick(appendDirectedDeployPick(draft, CELL_B));
    expect(roundTripped.picks).toEqual(draft.picks);
  });

  // ── Pending section marks ─────────────────────────────────────────────────────────────────────
  //
  // Without these, Jericho's two cover sections only appear once BOTH cells have been committed;
  // one should appear as each cell is committed. The cause is the atomic-resolution design, and it
  // stays: the picks never leave the client until the gesture completes, so the deploy is ONE
  // atomic resolution and ONE undo still removes
  // both sections. Unbatching it is blocked four ways over (the `deploy_object` group-id idempotent
  // no-op, the wrong-count `sites` reject at both the engine wall and the room gate, and
  // `actionIdForIntent`'s once-per-turn ledger key, which HARD-REJECTS a second `request_activate`
  // for the same action in a turn) — so the fix is a render mark, not a second command.
  //
  // **What these tests can and cannot prove.** They pin *which cells carry a mark, when* — the rule
  // that decides whether the player gets acknowledgement at pick 1. They CANNOT prove a translucent
  // section is actually drawn on the canvas: that's a Pixi layer with no DOM, reachable only through
  // the browser tier (`__combatBoardDebug.getPendingDeployCount()` is the seam left for it). The
  // visual half is unverified here by construction, not by omission.

  test("a mark exists after pick 1 — while the draft is INCOMPLETE and nothing has been sent", () => {
    const armed = armDirectedDeployDraft("a", "ms_pattern_a_jericho_deployable_cover:0", REQUIREMENT);
    const afterOne = appendDirectedDeployPick(armed, CELL_A);

    // The joint assertion is the whole point, and it's what a regression would break: the mark has to
    // be present at a moment when the draft is still incomplete — i.e. when NO `request_activate` has
    // been fired and authoritative state holds nothing. Asserting the mark alone would still pass if
    // someone "fixed" this by only marking on completion, which is precisely the reported bug.
    expect(directedDeployDraftComplete(afterOne)).toBe(false);
    expect(directedDeployPendingMarks(afterOne)).toEqual({ cells: [CELL_A], size: 1 });
  });

  test("the marks grow one per pick, in click order, and survive the final pick", () => {
    const armed = armDirectedDeployDraft("a", "act", REQUIREMENT);
    const afterOne = appendDirectedDeployPick(armed, CELL_A);
    const afterTwo = appendDirectedDeployPick(afterOne, CELL_B);

    expect(directedDeployPendingMarks(afterOne)?.cells).toEqual([CELL_A]);
    // Order matters — the marks must sit at the cells the player actually clicked, in that order, so
    // they line up with the `sites` payload built from this same array.
    expect(directedDeployPendingMarks(afterTwo)?.cells).toEqual([CELL_A, CELL_B]);
    // Still marked on the completing pick: the caller drops the whole gesture in the same commit that
    // sends the intent, so blanking here would only add a frame where the last click reads unmarked.
    expect(directedDeployDraftComplete(afterTwo)).toBe(true);
  });

  test("popping a pick (the D7 back control) drops that cell's mark", () => {
    const twoPicked = { ...armDirectedDeployDraft("a", "act", REQUIREMENT), picks: [CELL_A, CELL_B] };
    expect(directedDeployPendingMarks(popDirectedDeployPick(twoPicked))?.cells).toEqual([CELL_A]);
    // Back all the way out ⇒ nothing marked, same as a freshly armed gesture.
    expect(directedDeployPendingMarks(popDirectedDeployPick(popDirectedDeployPick(twoPicked)))).toBeNull();
  });

  test("nothing is marked when there is no in-progress placement to acknowledge", () => {
    // Armed but zero picks — the legal-cell wash is up, but the player hasn't committed a cell yet.
    expect(directedDeployPendingMarks(armDirectedDeployDraft("a", "act", REQUIREMENT))).toBeNull();
    // Nothing armed at all.
    expect(directedDeployPendingMarks(null)).toBeNull();
    // Some OTHER aim armed — a single-target attack is not a multi-pick placement. This is the case
    // that would leak marks onto unrelated aims if the mode check were ever dropped.
    expect(directedDeployPendingMarks(SKIRMISH)).toBeNull();
  });

  test("the turret drone's 1-pick gesture marks its single cell (size carried through, post-D8)", () => {
    const turret = armDirectedDeployDraft("a", "ms_turret_drones:0", { count: 1, size: 0.5 });
    // `size` rides along because the mark is drawn at the section's real footprint — a Size 0.5 turret
    // must not paint a Size 1 section's box.
    expect(directedDeployPendingMarks(appendDirectedDeployPick(turret, CELL_A))).toEqual({ cells: [CELL_A], size: 0.5 });
  });
});

describe("searchTargetReason — the Search in-panel target filter (opposed-check-primitive P3)", () => {
  // `b` at (5,0) — 5 cells from `a` at (0,0). Patched per-test with Sensors/Hidden as needed; the
  // Everest frame default (sensors 10) is overridden explicitly so each case is self-contained.
  const base = twoPlaced({ x: 0, y: 0 }, { x: 5, y: 0 });
  const withB = (patch: { hidden?: boolean; sensorsA?: number | undefined }): EncounterState => {
    const a = patch.sensorsA === undefined ? base.combatants.a! : { ...base.combatants.a!, base: { ...base.combatants.a!.base, sensors: patch.sensorsA } };
    const b: Combatant = {
      ...base.combatants.b!,
      statuses: patch.hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } as const }] : [],
    };
    return { ...base, combatants: { ...base.combatants, a, b } };
  };

  test("a non-Hidden target is filtered out — a legal engine no-op, but not a useful pick", () => {
    const s = withB({ hidden: false, sensorsA: 10 });
    expect(searchTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe("not_hidden");
  });

  test("a Hidden target within Sensors range is a legal pick", () => {
    const s = withB({ hidden: true, sensorsA: 10 }); // distance 5 ≤ Sensors 10
    expect(searchTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe(null);
  });

  test("a Hidden target beyond Sensors range is filtered out", () => {
    const s = withB({ hidden: true, sensorsA: 2 }); // distance 5 > Sensors 2
    expect(searchTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe("out_of_sensors");
  });

  test("no frozen Sensors ⇒ ungated (mirrors checkTechRange's own stand-down)", () => {
    const s = withB({ hidden: true, sensorsA: undefined });
    expect(searchTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe(null);
  });

  test("an unplaced target can't be measured", () => {
    const unplaced = twoPlaced({ x: 0, y: 0 }, null);
    const b: Combatant = { ...unplaced.combatants.b!, statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] };
    const s: EncounterState = { ...unplaced, combatants: { ...unplaced.combatants, b } };
    expect(searchTargetReason(s, unplaced.combatants.a!, b)).toBe("unplaced");
  });
});

describe("grappleTargetReason — the COMBAT.app Grapple board-click affordance (grapple-action Phase 3)", () => {
  test("an adjacent target is a legal Grapple — no Size rule to check, unlike Ram", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 1, y: 0 }); // Chebyshev 1 — adjacent
    expect(grappleTargetReason(s, s.combatants.a!, s.combatants.b!)).toBeNull();
  });

  test("a non-adjacent target is rejected — outside the threat-1 reach wash", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 }); // distance 3 > threat 1
    expect(grappleTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe("not_adjacent");
  });

  test("an unplaced target can't be measured", () => {
    const s = twoPlaced({ x: 0, y: 0 }, null);
    expect(grappleTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe("unplaced");
  });
});

describe("improvisedAttackTargetReason — the COMBAT.app Improvised Attack board-click affordance (RAW Core p.71, raw-fidelity-sweep item 2)", () => {
  test("an adjacent target is legal — no Size rule to check, unlike Ram", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 1, y: 0 }); // Chebyshev 1 — adjacent
    expect(improvisedAttackTargetReason(s, s.combatants.a!, s.combatants.b!)).toBeNull();
  });

  test("a non-adjacent target is rejected — outside the threat-1 reach wash", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 }); // distance 3 > threat 1
    expect(improvisedAttackTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe("not_adjacent");
  });

  test("an unplaced target can't be measured", () => {
    const s = twoPlaced({ x: 0, y: 0 }, null);
    expect(improvisedAttackTargetReason(s, s.combatants.a!, s.combatants.b!)).toBe("unplaced");
  });
});

describe("techTargetReason — the tech-target legality wall board mirror (tech-board-targeting Phase 2.2)", () => {
  // `a` at (0,0), `b` at (5,0) — distance 5. Both deployed mechs default to allegiance "pc" (the
  // real spawn stamp); patched per-test with statuses/sensors/side as needed.
  const base = twoPlaced({ x: 0, y: 0 }, { x: 5, y: 0 });
  const OPTIONS = ["scan", "lock_on", "invade", "bolster"] as const;

  const withStatuses = (names: string[]): EncounterState => {
    const b: Combatant = { ...base.combatants.b!, statuses: names.map((name) => ({ name, expiry: { kind: "until_removed" } as const })) };
    return { ...base, combatants: { ...base.combatants, b } };
  };

  const withSensorsAndSide = (sensorsA: number | undefined, allegianceB: "pc" | "npc"): EncounterState => {
    const a = { ...base.combatants.a!, base: { ...base.combatants.a!.base, sensors: sensorsA } };
    const b: Combatant = { ...base.combatants.b!, base: { ...base.combatants.b!.base, allegiance: allegianceB } };
    return { ...base, combatants: { ...base.combatants, a, b } };
  };

  test("self-target is REJECTED for every option, before any other check", () => {
    for (const option of OPTIONS) {
      expect(techTargetReason({ state: base, attacker: base.combatants.a!, optionId: option, target: base.combatants.a! })).toBe("self");
    }
  });

  test("Shut Down blocks ALL FOUR options — no except-list", () => {
    const s = withStatuses(["Shut Down"]);
    for (const option of OPTIONS) {
      expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: option, target: s.combatants.b! })).toBe("tech_immune");
    }
  });

  test("Biological excepts Scan + Lock On but blocks Invade + Bolster", () => {
    const s = withStatuses(["Biological"]);
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "scan", target: s.combatants.b! })).toBeNull();
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "lock_on", target: s.combatants.b! })).toBeNull();
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "invade", target: s.combatants.b! })).toBe("tech_immune");
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "bolster", target: s.combatants.b! })).toBe("tech_immune");
  });

  test("out-of-Sensors rejects every option alike", () => {
    const s = withSensorsAndSide(2, "npc"); // distance 5 > Sensors 2
    for (const option of OPTIONS) {
      expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: option, target: s.combatants.b! })).toBe("out_of_sensors");
    }
  });

  test("no frozen Sensors ⇒ ungated (mirrors checkTechRange's own stand-down)", () => {
    const s = withSensorsAndSide(undefined, "npc");
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "invade", target: s.combatants.b! })).toBeNull();
  });

  test("a same-side Invade is deferred (willing-ally, R6) — Scan/Lock On/Bolster are unaffected by side", () => {
    const s = withSensorsAndSide(10, "pc"); // both "pc" — same side, within Sensors
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "invade", target: s.combatants.b! })).toBe("willing_ally_invade_deferred");
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "scan", target: s.combatants.b! })).toBeNull();
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "lock_on", target: s.combatants.b! })).toBeNull();
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "bolster", target: s.combatants.b! })).toBeNull();
  });

  test("an enemy-side Invade at the same range is legal — no ally/enemy wall, only willing-ally-Invade is gated", () => {
    const s = withSensorsAndSide(10, "npc");
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "invade", target: s.combatants.b! })).toBeNull();
  });

  test("unknown allegiance on either side stands the willing-ally wall down (unknown ≠ same)", () => {
    // Simulate a fixture predating the frozen `allegiance` field (mirrors the server wall's own
    // stand-down for missing data) — never treat "unknown" as "same side".
    const { allegiance: _absent, ...bBase } = base.combatants.b!.base;
    const b = partialCombatant({ ...base.combatants.b!, base: bBase });
    const s: EncounterState = { ...base, combatants: { ...base.combatants, b } };
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: "invade", target: s.combatants.b! })).toBeNull();
  });

  // A system-granted tech attack names a composite
  // `<itemId>:<actionIndex>` id (e.g. Markerlight's `ms_markerlight:0`) — NOT one of
  // `quickTechOption`'s four named ids — as `optionId`. `quickTechOption` returns `undefined` for
  // it, so this exercises the fallback branch the doc comment describes: `actionId` falls back to
  // `optionId` itself (immunity/Sensors gate on it directly) and `isTechAttackRoute` defaults
  // `true` (the same-side deferral applies). A MADE-UP composite id is used deliberately — nothing
  // in the compendium needs to back it for this pure function, which never looks the id up.
  const MARKERLIGHT = "ms_markerlight:0";

  test("a composite system-granted tech-attack id is gated by tech-immunity exactly like a named option", () => {
    const s = withStatuses(["Shut Down"]);
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: MARKERLIGHT, target: s.combatants.b! })).toBe("tech_immune");
  });

  test("a composite system-granted tech-attack id is gated by Sensors range exactly like a named option", () => {
    const s = withSensorsAndSide(2, "npc"); // distance 5 > Sensors 2
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: MARKERLIGHT, target: s.combatants.b! })).toBe("out_of_sensors");
  });

  test("a composite system-granted tech-attack id at a SAME-SIDE target is deferred — NOT ungated (the extension this phase adds)", () => {
    // `refereeIntent.ts` (`packages/rules/src/encounter/referee/refereeIntent.ts:542-548`) rejects
    // a same-side target for ANY `intent.tech` attack, not just Invade — gated on `intent.tech`
    // alone. Before this phase, an id `quickTechOption` doesn't recognize skipped the deferral
    // entirely (the old `option?.route.kind === "tech_attack"` check reads `false` when `option`
    // is `undefined`), so a Markerlight click on an ally would have stayed targetable client-side
    // and only failed on the server round-trip. This is the exact under-gate the brief named.
    const s = withSensorsAndSide(10, "pc"); // both "pc" — same side, within Sensors
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: MARKERLIGHT, target: s.combatants.b! })).toBe("willing_ally_invade_deferred");
  });

  test("a composite system-granted tech-attack id at an ENEMY-side target within range is legal", () => {
    const s = withSensorsAndSide(10, "npc");
    expect(techTargetReason({ state: s, attacker: s.combatants.a!, optionId: MARKERLIGHT, target: s.combatants.b! })).toBeNull();
  });
});

describe("sensorReachCells — the Sensors (TECH-RANGE) board overlay (tech-board-targeting Phase 3, R3)", () => {
  const base = twoPlaced({ x: 0, y: 0 }, { x: 5, y: 0 });
  const withSensorsA = (sensorsA: number | undefined): EncounterState => {
    const a = { ...base.combatants.a!, base: { ...base.combatants.a!.base, sensors: sensorsA } };
    return { ...base, combatants: { ...base.combatants, a } };
  };
  const SEARCH: ActionDraft = { attackerId: "a", mode: "search" };
  const QUICK_TECH: ActionDraft = { attackerId: "a", mode: "quick_tech", optionId: "", accuracy: 0 };
  const FULL_TECH: ActionDraft = { attackerId: "a", mode: "full_tech", optionId: "", accuracy: 0 };
  const SKIRMISH: ActionDraft = { attackerId: "a", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0 };

  test("no aim armed ⇒ null", () => {
    expect(sensorReachCells(base, null)).toBeNull();
  });

  test("a non-Sensors-scoped aim (Skirmish) ⇒ null — this is a Sensors-only wash", () => {
    expect(sensorReachCells(base, SKIRMISH)).toBeNull();
  });

  test("a Search-armed aim computes EXACTLY the same cell set attackReachKeys would for a synthetic Sensors range — zero new geometry", () => {
    const s = withSensorsA(10);
    const expected = attackReachKeys(s, s.combatants.a!, [{ kind: "range", val: 10 }]);
    expect(sensorReachCells(s, SEARCH)).toEqual(expected);
    expect(expected).not.toBeNull();
  });

  test("the Sensors-scoped gate already covers the Phase-4 tech aim modes (quick_tech/full_tech) — no reshaping needed once they wire board-click fire", () => {
    const s = withSensorsA(10);
    const expected = attackReachKeys(s, s.combatants.a!, [{ kind: "range", val: 10 }]);
    expect(sensorReachCells(s, QUICK_TECH)).toEqual(expected);
    expect(sensorReachCells(s, FULL_TECH)).toEqual(expected);
  });

  test("a system-granted tech-attack aim (`system-granted-tech-attacks` Phase 3) is ALSO Sensors-scoped — RAW ties a tech attack's range to Sensors, never a weapon range", () => {
    const s = withSensorsA(10);
    const expected = attackReachKeys(s, s.combatants.a!, [{ kind: "range", val: 10 }]);
    const TECH_ATTACK: ActionDraft = { attackerId: "a", mode: "tech_attack", actionId: "ms_markerlight:0", accuracy: 0 };
    expect(sensorReachCells(s, TECH_ATTACK)).toEqual(expected);
  });

  test("no frozen Sensors ⇒ null (mirrors checkTechRange's own stand-down for a base predating the field)", () => {
    const s = withSensorsA(undefined);
    expect(sensorReachCells(s, SEARCH)).toBeNull();
  });

  test("an unplaced attacker ⇒ null", () => {
    const unplaced = twoPlaced(null, { x: 5, y: 0 });
    expect(sensorReachCells(unplaced, SEARCH)).toBeNull();
  });

  test("membership matches checkTechRange's own Sensors gate — a target's cell is in the wash iff checkTechRange accepts it", () => {
    const s = withSensorsA(4); // Sensors 4; b sits at distance 5 (out), a cell at distance 3 is in
    const wash = sensorReachCells(s, SEARCH)!;
    // In range: (3,0), distance 3 ≤ Sensors 4.
    expect(wash.has("3,0")).toBe(true);
    expect(checkTechRange({ state: s, attacker: "a", target: { kind: "cell", cell: { grid: "square", x: 3, y: 0 } } }).ok).toBe(true);
    // Out of range: b's own cell (5,0), distance 5 > Sensors 4.
    expect(wash.has("5,0")).toBe(false);
    expect(checkTechRange({ state: s, attacker: "a", target: { kind: "unit", id: "b" } }).ok).toBe(false);
  });
});

describe("per-unit inspector window ids (Phase 3.1)", () => {
  test("id round-trips combatant ⇄ window id", () => {
    expect(inspectorWindowId("c1")).toBe("inspector:c1");
    expect(inspectorCombatantId("inspector:c1")).toBe("c1");
  });

  test("a non-inspector window id reads as null", () => {
    expect(inspectorCombatantId("units")).toBeNull();
    expect(inspectorCombatantId("resolution")).toBeNull();
  });

  test("a combatant id containing a colon round-trips intact", () => {
    expect(inspectorCombatantId(inspectorWindowId("a:b:c"))).toBe("a:b:c");
  });

  test("inspectorSpec keys on the combatant id and staggers only the default geometry", () => {
    expect(inspectorSpec("c1").id).toBe("inspector:c1");
    expect(inspectorSpec("c1", 0).defaultPos).toEqual({ x: 0, y: 88 });
    const second = inspectorSpec("c2", 1).defaultPos;
    expect(second.x).toBeGreaterThan(0);
    expect(second.y).toBeGreaterThan(88);
  });
});

describe("per-room inspector window ids (Phase 5.4)", () => {
  test("id round-trips room ⇄ window id", () => {
    expect(roomInspectorWindowId("r1")).toBe("room-inspector:r1");
    expect(roomInspectorRoomId("room-inspector:r1")).toBe("r1");
  });

  test("a non-room-inspector window id reads as null", () => {
    expect(roomInspectorRoomId("units")).toBeNull();
    expect(roomInspectorRoomId("inspector:c1")).toBeNull(); // a UNIT inspector id is not a room's
  });

  test("a room id containing a colon round-trips intact", () => {
    expect(roomInspectorRoomId(roomInspectorWindowId("a:b:c"))).toBe("a:b:c");
  });

  test("roomInspectorSpec keys on the room id and staggers only the default geometry", () => {
    expect(roomInspectorSpec("r1").id).toBe("room-inspector:r1");
    expect(roomInspectorSpec("r1", 0).defaultPos).toEqual({ x: 40, y: 120 });
    const second = roomInspectorSpec("r2", 1).defaultPos;
    expect(second.x).toBeGreaterThan(40);
    expect(second.y).toBeGreaterThan(120);
  });
});

describe("armedCellSightlines — the per-cell targeting advisory (los-per-cell-visualization)", () => {
  test("null reachCells (no weapon armed) yields no cells", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 });
    const a = s.combatants["a"]!;
    expect(armedCellSightlines({ state: s, attacker: a, reachCells: null, weapon: null })).toEqual([]);
  });

  test("a cell inside the reach wash with clear LoS is targetable, no cover", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 });
    const a = s.combatants["a"]!;
    const reach = attackReachCellList(s, a, [{ kind: "range", val: 5 }]);
    const cells = armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: null });
    expect(cellAt(cells, 3, 0)).toEqual({ key: "3,0", visible: true, cover: "none" });
  });

  test("a cell OUTSIDE the reach wash is absent entirely (not reported un-targetable-by-range)", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 });
    const a = s.combatants["a"]!;
    const shortReach = attackReachCellList(s, a, [{ kind: "range", val: 1 }]);
    expect(cellAt(armedCellSightlines({ state: s, attacker: a, reachCells: shortReach, weapon: null }), 3, 0)).toBeUndefined();
  });

  test("a sight-blocking edge inside the reach wash marks the far cell un-targetable, no cover", () => {
    let s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 });
    s = unwrap(applyEncounter(s, {
      type: "set_edge",
      actorId: ACTOR,
      a: { grid: "square", x: 1, y: 0 },
      b: { grid: "square", x: 2, y: 0 },
      edge: { blocksSight: true },
    })).state;
    const a = s.combatants["a"]!;
    const reach = attackReachCellList(s, a, [{ kind: "range", val: 5 }]);
    const cells = armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: null });
    expect(cellAt(cells, 3, 0)).toEqual({ key: "3,0", visible: false, cover: "none" });
  });

  test("a soft-cover cell on the line: the far cell is targetable with soft cover", () => {
    let s = twoPlaced({ x: 0, y: 0 }, { x: 2, y: 0 });
    s = unwrap(applyEncounter(s, {
      type: "set_terrain",
      actorId: ACTOR,
      cell: { grid: "square", x: 1, y: 0 },
      terrain: customTerrainCell({ cover: "soft" }),
    })).state;
    const a = s.combatants["a"]!;
    const reach = attackReachCellList(s, a, [{ kind: "range", val: 5 }]);
    const cells = armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: null });
    expect(cellAt(cells, 2, 0)).toEqual({ key: "2,0", visible: true, cover: "soft" });
  });

  test("a hard-cover cell adjacent to the far cell: targetable with hard cover (RAW adjacency)", () => {
    let s = twoPlaced({ x: 0, y: 0 }, { x: 2, y: 0 });
    s = unwrap(applyEncounter(s, {
      type: "set_terrain",
      actorId: ACTOR,
      cell: { grid: "square", x: 1, y: 0 },
      terrain: customTerrainCell({ cover: "hard" }),
    })).state;
    const a = s.combatants["a"]!;
    const reach = attackReachCellList(s, a, [{ kind: "range", val: 5 }]);
    const cells = armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: null });
    expect(cellAt(cells, 2, 0)).toEqual({ key: "2,0", visible: true, cover: "hard" });
  });

  test("an unplaced attacker yields no cells", () => {
    const s = twoPlaced(null, { x: 3, y: 0 });
    const a = s.combatants["a"]!;
    const reach = attackReachCellList(s, a, [{ kind: "range", val: 5 }]);
    expect(reach).toBeNull();
    expect(armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: null })).toEqual([]);
  });

  test("an EMPTY in-range cell is targetable exactly like an occupied one — LoS is a cell property, not a per-candidate one", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 });
    const a = s.combatants["a"]!;
    const reach = attackReachCellList(s, a, [{ kind: "range", val: 5 }]);
    const cells = armedCellSightlines({ state: s, attacker: a, reachCells: reach, weapon: null });
    // (1,0) has nothing standing on it, yet reports targetable just like (3,0) (where "b" stands).
    expect(cellAt(cells, 1, 0)).toEqual({ key: "1,0", visible: true, cover: "none" });
    // One cell per ON-BOARD reach cell: the sightline pass drops the wash's off-board cells.
    const world = worldFor(s);
    expect(cells.length).toBe(reach!.filter((r) => world.inBounds(r.cell)).length);
  });
});

describe("attackTargetLosBlocked — the LoS-attack target dim mirror (los-attack-hard-enforcement Phase 3, decisions/0103)", () => {
  const rifle: WeaponProfile = {
    id: "rifle",
    name: "Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 10 }],
  };
  const seekingRifle: WeaponProfile = { ...rifle, id: "seeking_rifle", name: "Seeking Rifle", tags: [{ id: "tg_seeking" }] };
  const arcingRifle: WeaponProfile = { ...rifle, id: "arcing_rifle", name: "Arcing Rifle", tags: [{ id: "tg_arcing" }] };

  /** Wall a single cell sight-blocking via the real `set_terrain` command (mirrors economy.test.ts's `wallCell`). */
  function wallCell(s: EncounterState, cell: { x: number; y: number }): EncounterState {
    return unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: { grid: "square", ...cell }, terrain: customTerrainCell({ blocksSight: true }) })).state;
  }

  test("a clear sightline is NOT blocked", () => {
    const s = twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 });
    const a = s.combatants["a"]!;
    const b = s.combatants["b"]!;
    expect(attackTargetLosBlocked({ state: s, attacker: a, target: b, weapon: rifle })).toBe(false);
  });

  test("a fully sight-blocked target IS blocked — the wall mirroring checkAttackLoS's server reject", () => {
    const s = wallCell(twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 }), { x: 1, y: 0 });
    const a = s.combatants["a"]!;
    const b = s.combatants["b"]!;
    expect(attackTargetLosBlocked({ state: s, attacker: a, target: b, weapon: rifle })).toBe(true);
  });

  test("a Seeking weapon is EXEMPT — never blocked, even through a full wall (RAW p.65)", () => {
    const s = wallCell(twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 }), { x: 1, y: 0 });
    const a = s.combatants["a"]!;
    const b = s.combatants["b"]!;
    expect(attackTargetLosBlocked({ state: s, attacker: a, target: b, weapon: seekingRifle })).toBe(false);
  });

  test("an Arcing weapon is EXEMPT — never blocked, even through a full wall (the decisions/0083 pin this project discharges)", () => {
    const s = wallCell(twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 }), { x: 1, y: 0 });
    const a = s.combatants["a"]!;
    const b = s.combatants["b"]!;
    expect(attackTargetLosBlocked({ state: s, attacker: a, target: b, weapon: arcingRifle })).toBe(false);
  });

  test("no weapon armed (null) is NOT exempt — still measures the geometry (no tags to read)", () => {
    const s = wallCell(twoPlaced({ x: 0, y: 0 }, { x: 3, y: 0 }), { x: 1, y: 0 });
    const a = s.combatants["a"]!;
    const b = s.combatants["b"]!;
    expect(attackTargetLosBlocked({ state: s, attacker: a, target: b, weapon: null })).toBe(true);
  });

  test("an unplaced target reads as blocked — mirrors the server's own can't-measure reject", () => {
    const s = twoPlaced({ x: 0, y: 0 }, null);
    const a = s.combatants["a"]!;
    const b = s.combatants["b"]!;
    expect(attackTargetLosBlocked({ state: s, attacker: a, target: b, weapon: rifle })).toBe(true);
  });
});
