/**
 * Unit coverage for {@link overlayModeFor} — the board's single-active-dot-vocabulary selector.
 * Exhaustive over the three inputs it's a pure function of: every armed `aim` mode × a
 * present/absent `selectedId` × `viewMode` "edit"/"play". Pinned here (not just exercised
 * indirectly through `CombatApp.tsx`) so the precedence — attack outranks tech outranks a bare
 * selection — can't silently drift.
 */
import { describe, expect, test } from "bun:test";
import type { ActionDraft } from "../../lib/encounter/combatInspector";
import { LOS_VEIL_EXCLUDED_AIM_MODES, overlayModeFor } from "./combatCells";

const ATTACKER = "atk-1";
const SELECTED = "sel-1";

const skirmish: ActionDraft = { attackerId: ATTACKER, mode: "skirmish", weaponId: "w1", profileId: "", accuracy: 0 };
const barrage: ActionDraft = { attackerId: ATTACKER, mode: "barrage", weaponId: "w1", profileId: "", accuracy: 0 };
const search: ActionDraft = { attackerId: ATTACKER, mode: "search" };
const quickTech: ActionDraft = { attackerId: ATTACKER, mode: "quick_tech", optionId: "scan", accuracy: 0 };
const fullTech: ActionDraft = { attackerId: ATTACKER, mode: "full_tech", optionId: "", accuracy: 0 };
const techAttack: ActionDraft = { attackerId: ATTACKER, mode: "tech_attack", actionId: "ms_markerlight:0", accuracy: 0 };
const activate: ActionDraft = { attackerId: ATTACKER, mode: "activate", actionId: "some_action" };
const ram: ActionDraft = { attackerId: ATTACKER, mode: "ram", push: false };
const grapple: ActionDraft = { attackerId: ATTACKER, mode: "grapple" };
const improvised: ActionDraft = { attackerId: ATTACKER, mode: "improvised_attack" };
const stabilize: ActionDraft = { attackerId: ATTACKER, mode: "stabilize" };
const release: ActionDraft = { attackerId: ATTACKER, mode: "release" };
const activateSites: ActionDraft = { attackerId: ATTACKER, mode: "activate_sites", actionId: "ms_pattern_a_jericho_deployable_cover:0", count: 2, size: 1, picks: [] };
const dismount: ActionDraft = { attackerId: ATTACKER, mode: "dismount" };
const eject: ActionDraft = { attackerId: ATTACKER, mode: "eject" };

describe("overlayModeFor — attack aim modes always win (Skirmish/Barrage)", () => {
  for (const aim of [skirmish, barrage]) {
    for (const selectedId of [null, SELECTED]) {
      for (const viewMode of ["edit", "play"] as const) {
        test(`${aim.mode} aim, selectedId=${selectedId}, viewMode=${viewMode} → "attack"`, () => {
          expect(overlayModeFor(aim, selectedId, { viewMode, directionPromptActive: false })).toBe("attack");
        });
      }
    }
  }
});

describe("overlayModeFor — tech aim modes win over a selection (Search/Quick Tech/Full Tech)", () => {
  for (const aim of [search, quickTech, fullTech]) {
    for (const selectedId of [null, SELECTED]) {
      for (const viewMode of ["edit", "play"] as const) {
        test(`${aim.mode} aim, selectedId=${selectedId}, viewMode=${viewMode} → "tech"`, () => {
          expect(overlayModeFor(aim, selectedId, { viewMode, directionPromptActive: false })).toBe("tech");
        });
      }
    }
  }
});

describe("overlayModeFor — a system-granted tech attack ALSO wins over a selection (`system-granted-tech-attacks` Phase 3)", () => {
  // Regression coverage for a real gap: with `tech_attack` missing from `TECH_OVERLAY_AIM_MODES`
  // (`combatCells.ts`), `overlayModeFor` falls through step 2 (tech) to step 3 (a PLAY selection →
  // "movement"). That's the WRONG value in two ways at once: `CombatApp.tsx`'s `sensorReach` memo
  // gates on `overlayMode === "tech"`, so the Sensors wash silently never paints even though
  // `sensorReachCells` computes the right cells; and the movement wash paints instead, breaking
  // overlay exclusivity. Assert both the right answer AND the wrong one explicitly, so a
  // regression is unambiguous in the failure diff.
  for (const selectedId of [null, SELECTED]) {
    for (const viewMode of ["edit", "play"] as const) {
      test(`tech_attack aim, selectedId=${selectedId}, viewMode=${viewMode} → "tech", NOT "movement"`, () => {
        const result = overlayModeFor(techAttack, selectedId, { viewMode, directionPromptActive: false });
        expect(result).toBe("tech");
        expect(result).not.toBe("movement");
      });
    }
  }
});

describe("overlayModeFor — the melee verbs (Ram/Grapple/Improvised Attack) paint the attack overlay (token-command-menu Phase 3)", () => {
  for (const aim of [ram, grapple, improvised]) {
    for (const selectedId of [null, SELECTED]) {
      test(`${aim.mode} aim, selectedId=${selectedId} → "attack", NOT "movement"`, () => {
        expect(overlayModeFor(aim, selectedId, { viewMode: "play", directionPromptActive: false })).toBe("attack");
      });
    }
  }
});

describe("overlayModeFor — non-dot aim modes (Activate/Stabilize/Release) fall through", () => {
  for (const aim of [activate, stabilize, release]) {
    test(`${aim.mode} aim + a PLAY selection → "movement" (no dot vocabulary of its own)`, () => {
      expect(overlayModeFor(aim, SELECTED, { viewMode: "play", directionPromptActive: false })).toBe("movement");
    });
    test(`${aim.mode} aim + no selection in PLAY → "none"`, () => {
      expect(overlayModeFor(aim, null, { viewMode: "play", directionPromptActive: false })).toBe("none");
    });
    test(`${aim.mode} aim + a selection in EDIT → "none"`, () => {
      expect(overlayModeFor(aim, SELECTED, { viewMode: "edit", directionPromptActive: false })).toBe("none");
    });
  }
});

describe("overlayModeFor — activate_sites NOW joins the attack overlay (jericho-directed-placement D8/Phase 2.2)", () => {
  // `activate_sites` is in `ATTACK_OVERLAY_AIM_MODES` because its legal-cell wash reuses the SAME
  // rendering seam the reach wash paints through (`CombatApp.tsx`'s `cellSightlines` memo →
  // `pixiCombatBoard.ts`'s `setTargeting`), which requires `overlayMode === "attack"` to even be
  // computed. Joining that set means the sibling `attackLosExcluded` consumer is no longer
  // suppressed for it by accident, so it carries an EXPLICIT `activate_sites` exclusion — otherwise
  // the board paints a "lying LoS veil" over a placement that has no LoS filter at all.
  test("armed activate_sites + a PLAY selection → \"attack\" (the legal-cell wash paints)", () => {
    expect(overlayModeFor(activateSites, SELECTED, { viewMode: "play", directionPromptActive: false })).toBe("attack");
  });
  test("armed activate_sites + no selection in PLAY → \"attack\" (outranks the bare-selection fallback)", () => {
    expect(overlayModeFor(activateSites, null, { viewMode: "play", directionPromptActive: false })).toBe("attack");
  });
  test("armed activate_sites, mid-draft (one pick already made) → still \"attack\" (the wash recomputes, the overlay mode doesn't change)", () => {
    const midDraft: ActionDraft = { ...activateSites, picks: [{ grid: "square", x: 6, y: 5 }] };
    expect(overlayModeFor(midDraft, SELECTED, { viewMode: "play", directionPromptActive: false })).toBe("attack");
    expect(overlayModeFor(midDraft, null, { viewMode: "play", directionPromptActive: false })).toBe("attack");
  });
});

describe("overlayModeFor — Dismount/Eject join the attack overlay (eject-pilot-bridge-browser Phase 1)", () => {
  for (const aim of [dismount, eject]) {
    test(`${aim.mode} aim + a PLAY selection → "attack" (the pilot-bridge landing-cell wash paints)`, () => {
      expect(overlayModeFor(aim, SELECTED, { viewMode: "play", directionPromptActive: false })).toBe("attack");
    });
    test(`${aim.mode} aim + no selection in PLAY → "attack" (outranks the bare-selection fallback)`, () => {
      expect(overlayModeFor(aim, null, { viewMode: "play", directionPromptActive: false })).toBe("attack");
    });
  }
});

describe("LOS_VEIL_EXCLUDED_AIM_MODES — which aim modes stand `attackLosExcluded` down unconditionally (jericho-directed-placement Phase 2.2)", () => {
  // `attackLosExcluded` itself lives in `CombatApp.tsx` (a component-local callback closing over
  // `state`/`overlayMode`), so this pins the SHARED exclusion set it reads rather than the callback
  // directly — the same "pin the pure predicate, not the closure" discipline `aimResolvesToFire`/
  // `cellPickBypassesSelect` follow.
  test("activate_cell is excluded (a point-blanket throw has no LoS filter in its resolution path)", () => {
    expect(LOS_VEIL_EXCLUDED_AIM_MODES.has("activate_cell")).toBe(true);
  });
  test("activate_sites is excluded (a directed multi-pick placement has no LoS filter either)", () => {
    expect(LOS_VEIL_EXCLUDED_AIM_MODES.has("activate_sites")).toBe(true);
  });
  test("skirmish/barrage are NOT excluded — the veil is real signal for an actual weapon template", () => {
    expect(LOS_VEIL_EXCLUDED_AIM_MODES.has("skirmish")).toBe(false);
    expect(LOS_VEIL_EXCLUDED_AIM_MODES.has("barrage")).toBe(false);
  });
  test("dismount/eject are excluded (eject-pilot-bridge-browser Phase 1 — the bridge's placement rule has no LoS component)", () => {
    expect(LOS_VEIL_EXCLUDED_AIM_MODES.has("dismount")).toBe(true);
    expect(LOS_VEIL_EXCLUDED_AIM_MODES.has("eject")).toBe(true);
  });
});

describe("overlayModeFor — a pending direction prompt (granted-movement-allowances Phase 3.3) outranks EVERYTHING", () => {
  // `directionPromptActive` is a real production state, not a synthetic 4th slot: `CombatApp.tsx`
  // nulls any armed `aim` the instant a direction prompt arrives, but this precedence covers the
  // render tick BEFORE that effect fires, and stops the wash from depending on whatever
  // `selectedId`/`viewMode` happened to be at the moment the prompt landed.
  for (const aim of [skirmish, barrage, search, quickTech, techAttack, activateSites, dismount, null]) {
    for (const selectedId of [null, SELECTED]) {
      for (const viewMode of ["edit", "play"] as const) {
        test(`aim=${aim?.mode ?? "none"}, selectedId=${selectedId}, viewMode=${viewMode}, directionPromptActive=true → "movement"`, () => {
          expect(overlayModeFor(aim, selectedId, { viewMode, directionPromptActive: true })).toBe("movement");
        });
      }
    }
  }
  // The discriminating pair: the SAME armed skirmish aim reads "attack" when no prompt is pending,
  // and "movement" the moment one arrives — proves this is the direction-prompt branch actually
  // firing, not some other input coincidentally producing "movement".
  test("an armed skirmish aim alone → \"attack\"; the SAME aim + a pending direction prompt → \"movement\"", () => {
    expect(overlayModeFor(skirmish, SELECTED, { viewMode: "play", directionPromptActive: false })).toBe("attack");
    expect(overlayModeFor(skirmish, SELECTED, { viewMode: "play", directionPromptActive: true })).toBe("movement");
  });
});

describe("overlayModeFor — no armed aim: selection + PLAY is the only path to \"movement\"", () => {
  test("selectedId set, viewMode play, no aim → \"movement\"", () => {
    expect(overlayModeFor(null, SELECTED, { viewMode: "play", directionPromptActive: false })).toBe("movement");
  });
  test("selectedId set, viewMode edit, no aim → \"none\" (EDIT free-places, no move-budget wash)", () => {
    expect(overlayModeFor(null, SELECTED, { viewMode: "edit", directionPromptActive: false })).toBe("none");
  });
  test("no selection, viewMode play, no aim → \"none\"", () => {
    expect(overlayModeFor(null, null, { viewMode: "play", directionPromptActive: false })).toBe("none");
  });
  test("no selection, viewMode edit, no aim → \"none\"", () => {
    expect(overlayModeFor(null, null, { viewMode: "edit", directionPromptActive: false })).toBe("none");
  });
});

describe("overlayModeFor — hover intel (`projects/hover-intel.md` 1.2)", () => {
  const intel = { viewMode: "play" as const, directionPromptActive: false, hoverIntel: true };
  test("a hovered unit with intel outranks the selection's movement wash, and \"none\"", () => {
    expect(overlayModeFor(null, SELECTED, intel)).toBe("intel");
    expect(overlayModeFor(null, null, intel)).toBe("intel");
    // The same inputs without the hover: the selection's wash comes back on leave.
    expect(overlayModeFor(null, SELECTED, { ...intel, hoverIntel: false })).toBe("movement");
  });
  test("anything already on screen wins: an armed or previewed aim, a direction prompt, EDIT", () => {
    expect(overlayModeFor(skirmish, SELECTED, intel)).toBe("attack");
    expect(overlayModeFor(search, SELECTED, intel)).toBe("tech");
    // An aim with no vocabulary of its own still owns the board: no intel under it.
    expect(overlayModeFor(stabilize, SELECTED, intel)).toBe("movement");
    expect(overlayModeFor(null, SELECTED, { ...intel, directionPromptActive: true })).toBe("movement");
    expect(overlayModeFor(null, SELECTED, { ...intel, viewMode: "edit" })).toBe("none");
  });
});
