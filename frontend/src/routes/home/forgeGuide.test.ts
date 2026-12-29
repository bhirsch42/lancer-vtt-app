/**
 * FORGE's guide model (`forgeGuide.ts`, `decisions/0204`): the section-to-anchor map, the
 * visibility rule, SHOW and NEXT, the completion flip and the new-pilot landing. The DOM half (each
 * anchor is really on its sheet) is `forgeAnchors.render.test.tsx`.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import { BUILD_SECTIONS, LOADOUT_PARTS } from "../../lib/editor/buildAdvisor";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import {
  ANCHOR_PAGE,
  forgeGuideStart,
  forgeGuideStep,
  forgeItems,
  forgeSurface,
  jumpNavigates,
  jumpPage,
  LOADOUT_ANCHOR,
  NEW_PILOT_PAGE,
  nextIndex,
  requestForgeOpen,
  SECTION_ANCHOR,
  signalAnchor,
  clearForgeOpen,
  forgeOpenRequested,
  guidedPilotId,
  type BuildAnchor,
  type ForgeGuideState,
} from "./forgeGuide";
import type { RailApp } from "./railState";

const compendium = loadCoreCompendium();
const ACTOR = "alice";

/** The "+ New pilot" mint: a blank pilot and a frameless mech, through the real reducer. */
function newPilot(): { c: LocalRosterController; pilot: () => PilotData } {
  const c = new LocalRosterController(compendium, ACTOR);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "", name: "", owner: ACTOR });
  apply({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" });
  return { c, pilot: () => c.getSnapshot().state.pilots["p1"] as PilotData };
}

describe("the section-to-anchor map", () => {
  test("every build section, every Loadout part and the callsign land on an anchor with a page", () => {
    // A new section or part without an anchor fails here (and in tsc, through the Record types).
    for (const section of BUILD_SECTIONS) {
      if (section === "Loadout") continue;
      expect(ANCHOR_PAGE[SECTION_ANCHOR[section]]).toBe("pilot");
    }
    for (const part of LOADOUT_PARTS) expect(ANCHOR_PAGE[LOADOUT_ANCHOR[part]]).toBe("mech");
    expect(ANCHOR_PAGE.callsign).toBe("pilot");
  });

  test("the anchors are distinct, so each item rings one section", () => {
    const all: BuildAnchor[] = ["callsign", ...Object.values(SECTION_ANCHOR), ...Object.values(LOADOUT_ANCHOR)];
    expect(new Set(all).size).toBe(all.length);
    expect(new Set(all)).toEqual(new Set(Object.keys(ANCHOR_PAGE) as BuildAnchor[]));
  });

  test("a Loadout signal lands by its part: no chassis on FRAME, SP on SYSTEMS, an empty mount on WEAPONS", () => {
    expect(signalAnchor({ section: "Loadout", part: "frame", severity: "todo", message: "no chassis — pick a frame" })).toBe("mech-frame");
    expect(signalAnchor({ section: "Loadout", part: "systems", severity: "todo", message: "6 unspent system points (0/6 SP)" })).toBe("mech-systems");
    expect(signalAnchor({ section: "Loadout", part: "weapons", severity: "todo", message: "1 empty mount" })).toBe("mech-weapons");
    expect(signalAnchor({ section: "Talents", severity: "todo", message: "3 unspent talent ranks" })).toBe("talents");
  });

  test("a new pilot's items: the callsign first, then the advisor's, the frameless mech's on MECH", () => {
    const items = forgeItems({ pilot: newPilot().pilot(), computed: undefined, compendium });
    expect(items[0]).toMatchObject({ key: "callsign#0", anchor: "callsign", message: "callsign unset" });
    // Hand-listed from the LL0 chart (p.19): HASE, triggers (ranks + shape), talents (ranks + shape),
    // pilot gear, and the frameless mech. No licenses at LL0, no core bonus before LL3.
    expect(items.map((i) => i.anchor)).toEqual(["callsign", "hase", "triggers", "triggers", "talents", "talents", "pilot-gear", "mech-frame"]);
    // Keys are stable per anchor, so NEXT can find an item again after a re-derive.
    expect(items.map((i) => i.key)).toEqual(["callsign#0", "hase#0", "triggers#0", "triggers#1", "talents#0", "talents#1", "pilot-gear#0", "mech-frame#0"]);
  });
});

describe("the visibility rule", () => {
  const apps: RailApp[] = ["pilot", "mech", "squad", "compendium", "dice", "codex", "cheatsheet"];

  test("items left: the key on PILOT and MECH, the badge everywhere else", () => {
    const guide = forgeGuideStart(3, false);
    expect(apps.map((app) => [app, forgeSurface({ app, phase: guide.phase })])).toEqual([
      ["pilot", "key"],
      ["mech", "key"],
      ["squad", "badge"],
      ["compendium", "badge"],
      ["dice", "badge"],
      ["codex", "badge"],
      ["cheatsheet", "badge"],
    ]);
    // The closed rail is "elsewhere" too.
    expect(forgeSurface({ app: undefined, phase: guide.phase })).toBe("badge");
  });

  test("a complete build: nothing anywhere", () => {
    const guide = forgeGuideStart(0, true);
    expect(guide).toEqual({ phase: "idle", open: false });
    for (const app of [...apps, undefined]) expect(forgeSurface({ app, phase: guide.phase })).toBe("none");
  });

  test("the sign-off and the ✓ flip stay on PILOT and MECH only; no badge for them", () => {
    for (const phase of ["signoff", "flip"] as const) {
      expect(forgeSurface({ app: "pilot", phase })).toBe("key");
      expect(forgeSurface({ app: "mech", phase })).toBe("key");
      expect(forgeSurface({ app: "squad", phase })).toBe("none");
    }
  });
});

describe("the guided pilot", () => {
  const p = (id: string, mechIds: string[]) => ({ id, mechs: mechIds.map((m) => ({ id: m })) }) as unknown as PilotData;
  const pilots = { p1: p("p1", ["m1"]), p2: p("p2", ["m2"]) };

  test("a player's guide follows their selected pilot, or the one their PILOT page names", () => {
    expect(guidedPilotId({ page: { app: "squad" }, viewerPilotId: "p1", pilots })).toBe("p1");
    expect(guidedPilotId({ page: { app: "mech", mechId: "m1" }, viewerPilotId: "p1", pilots })).toBe("p1");
    expect(guidedPilotId({ page: { app: "pilot", pilotId: "p2", mode: "view" }, viewerPilotId: "p1", pilots })).toBe("p2");
  });

  test("the GM's follows whichever pilot PILOT or MECH shows, and none elsewhere", () => {
    expect(guidedPilotId({ page: { app: "pilot", pilotId: "p2", mode: "edit" }, viewerPilotId: null, pilots })).toBe("p2");
    expect(guidedPilotId({ page: { app: "mech", mechId: "m2" }, viewerPilotId: null, pilots })).toBe("p2");
    expect(guidedPilotId({ page: { app: "roster" }, viewerPilotId: null, pilots })).toBeUndefined();
  });
});

describe("SHOW and NEXT", () => {
  test("a pilot anchor jumps to PILOT · EDIT, keeping the page's own path when already there", () => {
    const pilot = newPilot().pilot();
    // A player's own pilot: `/pilot/edit`.
    expect(jumpPage({ anchor: "triggers", pilot, current: { app: "mech", mechId: "m1" }, viewerPilotId: "p1" })).toEqual({ app: "pilot", mode: "edit" });
    // The GM (no selected pilot) names the pilot: `/pilot/p1/edit`.
    expect(jumpPage({ anchor: "callsign", pilot, current: { app: "mech", mechId: "m1" }, viewerPilotId: null })).toEqual({ app: "pilot", pilotId: "p1", mode: "edit" });
    // Already on the GM's PILOT view of that pilot: the same path, EDIT on.
    expect(jumpPage({ anchor: "hase", pilot, current: { app: "pilot", pilotId: "p1", mode: "view" }, viewerPilotId: null })).toEqual({ app: "pilot", pilotId: "p1", mode: "edit" });
  });

  test("a Loadout anchor jumps to MECH · EDIT on the active mech", () => {
    const pilot = newPilot().pilot();
    for (const anchor of ["mech-frame", "mech-weapons", "mech-systems"] as const) {
      expect(jumpPage({ anchor, pilot, current: { app: "pilot", mode: "edit" }, viewerPilotId: "p1" })).toEqual({ app: "mech", mechId: "m1", mode: "edit" });
    }
  });

  test("a jump navigates only when the page is not already showing", () => {
    expect(jumpNavigates({ app: "pilot", mode: "edit" }, { app: "pilot", mode: "edit" })).toBe(false);
    expect(jumpNavigates({ app: "pilot", mode: "edit" }, { app: "pilot", mode: "view" })).toBe(true);
    expect(jumpNavigates({ app: "mech", mechId: "m1", mode: "edit" }, { app: "pilot", mode: "edit" })).toBe(true);
    expect(jumpNavigates({ app: "pilot", mode: "edit" }, null)).toBe(true);
  });

  test("NEXT walks the items in order across PILOT and MECH, and wraps", () => {
    const pilot = newPilot().pilot();
    const items = forgeItems({ pilot, computed: undefined, compendium });
    const pages: string[] = [];
    let last: { key: string; index: number } | null = null;
    for (let n = 0; n < items.length + 1; n++) {
      const i = nextIndex(items, last);
      const item = items[i]!;
      pages.push(`${item.anchor}@${jumpPage({ anchor: item.anchor, pilot, current: null, viewerPilotId: "p1" }).app}`);
      last = { key: item.key, index: i };
    }
    expect(pages).toEqual([
      "callsign@pilot",
      "hase@pilot",
      "triggers@pilot",
      "triggers@pilot",
      "talents@pilot",
      "talents@pilot",
      "pilot-gear@pilot",
      "mech-frame@mech",
      "callsign@pilot",
    ]);
  });

  test("fixing the item NEXT landed on makes the one that took its place next, never skipping it", () => {
    const items = [{ key: "a#0" }, { key: "b#0" }, { key: "c#0" }];
    expect(nextIndex(items, { key: "a#0", index: 0 })).toBe(1);
    // b was fixed: the list is a, c, and c now sits where b was.
    expect(nextIndex([{ key: "a#0" }, { key: "c#0" }], { key: "b#0", index: 1 })).toBe(1);
    // The last item fixed: wrap to the first.
    expect(nextIndex([{ key: "a#0" }, { key: "b#0" }], { key: "c#0", index: 2 })).toBe(0);
    expect(nextIndex([], { key: "a#0", index: 0 })).toBe(-1);
  });
});

describe("the completion flip", () => {
  const run = (start: ForgeGuideState, ...events: Parameters<typeof forgeGuideStep>[1][]) => events.reduce(forgeGuideStep, start);

  test("finishing with the panel open: VIRGIL signs off, CLOSE FILE removes the key", () => {
    const open = run(forgeGuideStart(2, false), { type: "toggle" });
    expect(open).toEqual({ phase: "work", open: true });
    const signed = run(open, { type: "count", count: 1 }, { type: "count", count: 0 });
    expect(signed).toEqual({ phase: "signoff", open: true });
    expect(forgeGuideStep(signed, { type: "close-file" })).toEqual({ phase: "idle", open: false });
    // The key itself (CLOSE ▾) closes the file too.
    expect(forgeGuideStep(signed, { type: "toggle" })).toEqual({ phase: "idle", open: false });
  });

  test("finishing with the panel closed: the key flips to ✓ COMBAT-LEGAL, then leaves", () => {
    const flipped = run(forgeGuideStart(1, false), { type: "count", count: 0 });
    expect(flipped).toEqual({ phase: "flip", open: false });
    expect(forgeGuideStep(flipped, { type: "flip-done" })).toEqual({ phase: "idle", open: false });
    // Clicking the flipped key dismisses it early.
    expect(forgeGuideStep(flipped, { type: "toggle" })).toEqual({ phase: "idle", open: false });
  });

  test("new budget (a level-up) brings the key back, closed", () => {
    for (const done of [{ phase: "idle", open: false }, { phase: "flip", open: false }] as const) {
      expect(forgeGuideStep(done, { type: "count", count: 4 })).toEqual({ phase: "work", open: false });
    }
    // New work during the sign-off keeps the panel open.
    expect(forgeGuideStep({ phase: "signoff", open: true }, { type: "count", count: 1 })).toEqual({ phase: "work", open: true });
  });

  test("a complete build stays idle on re-derives; a stale flip-done is ignored", () => {
    const idle = forgeGuideStart(0, false);
    expect(forgeGuideStep(idle, { type: "count", count: 0 })).toBe(idle);
    const work = forgeGuideStart(2, false);
    expect(forgeGuideStep(work, { type: "flip-done" })).toBe(work);
  });
});

describe("the new-pilot landing", () => {
  test("lands on PILOT · EDIT for the selected pilot", () => {
    expect(NEW_PILOT_PAGE).toEqual({ app: "pilot", mode: "edit" });
  });

  test("the minted pilot's guide opens once; any other pilot, or a sight after the clear, starts closed", () => {
    requestForgeOpen("p_new");
    expect(forgeOpenRequested("p_other")).toBe(false);
    expect(forgeGuideStart(8, forgeOpenRequested("p_new"))).toEqual({ phase: "work", open: true });
    // A second read before the clear (StrictMode's double render) agrees.
    expect(forgeOpenRequested("p_new")).toBe(true);
    clearForgeOpen("p_new");
    expect(forgeGuideStart(8, forgeOpenRequested("p_new"))).toEqual({ phase: "work", open: false });
  });
});
