/**
 * Round-trip proof for the rail-page path codec (`decisions/0203` point 6). The codecs are pure
 * string↔state functions, so the URL ↔ rail seam is provable here with no router or DOM: encode a
 * page, decode it back, assert it's the same page — and the reverse (path → page → path).
 */
import { describe, expect, test } from "bun:test";
import type { TableScene } from "@lancer-vtt/domain";
import {
  COMPENDIUM_CODEC,
  RAIL_APPS_BY_ROLE,
  RAIL_WIDTH,
  REFERENCE_APPS,
  compendiumPageForRef,
  decodeRailPath,
  encodeRailPath,
  legacyDesktopPath,
  legacyRailPath,
  railAfterSceneChange,
  railPageAllowed,
  stripExpanded,
  type RailPage,
} from "./railState";

const roundTrip = (page: RailPage) => expect(decodeRailPath(encodeRailPath(page))).toEqual(page);

describe("decodeRailPath / encodeRailPath", () => {
  test("`/` and the empty path are the closed rail", () => {
    expect(decodeRailPath("")).toBeNull();
    expect(decodeRailPath("/")).toBeNull();
    expect(encodeRailPath(null)).toBe("");
  });

  test("an unknown app decodes to the closed rail, never throws", () => {
    expect(decodeRailPath("nope")).toBeNull();
    expect(decodeRailPath("/nope/at/all")).toBeNull();
  });

  test("leading, trailing and doubled slashes are tolerated", () => {
    expect(decodeRailPath("/pilot/edit/")).toEqual({ app: "pilot", mode: "edit" });
    expect(decodeRailPath("//squad//p_bob")).toEqual({ app: "squad", pilotId: "p_bob" });
  });

  test("PILOT: own pilot, by id, VIEW and EDIT", () => {
    expect(decodeRailPath("pilot")).toEqual({ app: "pilot", mode: "view" });
    expect(decodeRailPath("pilot/edit")).toEqual({ app: "pilot", mode: "edit" });
    expect(decodeRailPath("pilot/p_bob")).toEqual({ app: "pilot", pilotId: "p_bob", mode: "view" });
    expect(decodeRailPath("pilot/p_bob/edit")).toEqual({ app: "pilot", pilotId: "p_bob", mode: "edit" });
    expect(encodeRailPath({ app: "pilot", mode: "edit" })).toBe("pilot/edit");
    expect(encodeRailPath({ app: "pilot", mode: "view" })).toBe("pilot");
    expect(encodeRailPath({ app: "pilot", pilotId: "p_bob", mode: "edit" })).toBe("pilot/p_bob/edit");
    roundTrip({ app: "pilot", pilotId: "p_bob", mode: "view" });
  });

  test("MECH, SQUAD: an optional id", () => {
    expect(decodeRailPath("mech")).toEqual({ app: "mech" });
    roundTrip({ app: "mech", mechId: "m_everest" });
    expect(encodeRailPath({ app: "mech", mechId: "m_everest", mode: "edit" })).toBe("mech/m_everest/edit");
    roundTrip({ app: "mech", mechId: "m_everest", mode: "edit" });
    expect(encodeRailPath({ app: "mech", mode: "hangar" })).toBe("mech/hangar");
    roundTrip({ app: "mech", mode: "hangar" });
    roundTrip({ app: "mech", mechId: "m_everest", mode: "hangar" });
    expect(decodeRailPath("squad")).toEqual({ app: "squad" });
    expect(encodeRailPath({ app: "squad", pilotId: "p_bob" })).toBe("squad/p_bob");
    roundTrip({ app: "squad", pilotId: "p_bob" });
  });

  test("TEAM's old path opens SQUAD", () => {
    expect(decodeRailPath("team")).toEqual({ app: "squad" });
    expect(decodeRailPath("team/p_bob")).toEqual({ app: "squad", pilotId: "p_bob" });
  });

  test("COMPENDIUM: category list, a record of the category's own type, a cross-type record", () => {
    expect(decodeRailPath("compendium")).toEqual({ app: "compendium", page: { section: "MECHS", category: "frame", selected: null } });
    roundTrip({ app: "compendium", page: { section: "GLOSSARY", category: "tag", selected: null } });
    // The short form drops the type segment when it equals the category (`/compendium/mechs/frame/everest`).
    expect(encodeRailPath({ app: "compendium", page: { section: "MECHS", category: "frame", selected: { type: "frame", id: "mf_everest" } } })).toBe(
      "compendium/mechs/frame/mf_everest",
    );
    roundTrip({ app: "compendium", page: { section: "MECHS", category: "frame", selected: { type: "frame", id: "mf_everest" } } });
    roundTrip({ app: "compendium", page: { section: "MECHS", category: "frame", selected: { type: "weapon", id: "mw_assault_rifle" } } });
  });

  test("CODEX: the open dossier rides the path; bare `/codex` is the registry", () => {
    expect(decodeRailPath("codex")).toEqual({ app: "codex", tab: "rolodex" });
    roundTrip({ app: "codex", tab: "rolodex", id: "beltran" });
    expect(decodeRailPath("codex/garbage/x")).toEqual({ app: "codex", tab: "rolodex" });
  });

  test("CODEX: a CHART link (removed, `decisions/0203` point 10) lands on the registry", () => {
    expect(decodeRailPath("codex/chart")).toEqual({ app: "codex", tab: "rolodex" });
    expect(decodeRailPath("codex/chart/aubade")).toEqual({ app: "codex", tab: "rolodex" });
    expect(legacyDesktopPath({ chart: "aubade" })).toBeUndefined();
  });

  test("CHEATSHEET: an optional page id", () => {
    expect(decodeRailPath("cheatsheet")).toEqual({ app: "cheatsheet" });
    roundTrip({ app: "cheatsheet", pageId: "skill-checks" });
  });

  test("ENCOUNTERS and its NEW ENCOUNTER sub-route", () => {
    expect(decodeRailPath("encounters")).toEqual({ app: "encounters", view: "list" });
    expect(decodeRailPath("encounters/new")).toEqual({ app: "encounters", view: "new" });
    expect(encodeRailPath({ app: "encounters", view: "new" })).toBe("encounters/new");
    expect(encodeRailPath({ app: "encounters", view: "list" })).toBe("encounters");
  });

  test("the argument-free pages", () => {
    for (const app of ["dice", "roster", "settings", "director"] as const) roundTrip({ app });
  });

  test("UNITS and Map setup are no longer pages: their old paths are the closed rail", () => {
    expect(decodeRailPath("/units")).toBeNull();
    expect(decodeRailPath("/map-setup")).toBeNull();
  });

});

describe("COMPENDIUM_CODEC (the tail after `compendium/`)", () => {
  test("a malformed tail degrades, never throws", () => {
    expect(COMPENDIUM_CODEC.decode(["nope"])).toEqual({ section: "MECHS", category: "frame", selected: null });
  });

  test("section is case-insensitive on decode, lower-cased on encode", () => {
    expect(COMPENDIUM_CODEC.decode(["PILOTS", "talent"])).toEqual({ section: "PILOTS", category: "talent", selected: null });
    expect(COMPENDIUM_CODEC.encode({ section: "PILOTS", category: "talent", selected: null })).toEqual(["pilots", "talent"]);
  });
});

describe("compendiumPageForRef", () => {
  test("implies section + category from the ref's type (mirrors the reducer's select)", () => {
    expect(compendiumPageForRef({ type: "tag", id: "tg_heat" })).toEqual({ section: "GLOSSARY", category: "tag", selected: { type: "tag", id: "tg_heat" } });
  });
});

describe("page widths and role sets (`decisions/0203` point 5)", () => {
  test("wide = COMPENDIUM, CODEX, PILOT, MECH, SQUAD; medium = CHEATSHEET, DICE; everything else is narrow", () => {
    const of = (w: string) => Object.entries(RAIL_WIDTH).filter(([, v]) => v === w).map(([app]) => app).sort();
    expect(of("wide")).toEqual(["codex", "compendium", "mech", "pilot", "squad"]);
    expect(of("medium")).toEqual(["cheatsheet", "dice"]);
  });

  test("the GM and player strips: the role's work, then REFERENCE", () => {
    expect(RAIL_APPS_BY_ROLE.gm).toEqual(["director", "encounters", "roster", "compendium", "codex", "cheatsheet"]);
    expect(RAIL_APPS_BY_ROLE.player).toEqual(["pilot", "mech", "squad", "dice", "compendium", "codex", "cheatsheet"]);
    expect(REFERENCE_APPS).toEqual(["compendium", "codex", "cheatsheet"]);
  });

  test("the GM opens PILOT and MECH from ROSTER and CODEX, with no strip entry", () => {
    for (const app of ["pilot", "mech"] as const) {
      expect(RAIL_APPS_BY_ROLE.gm).not.toContain(app);
      expect(railPageAllowed(app === "pilot" ? { app, mode: "view" } : { app }, "gm")).toBe(true);
    }
  });

  test("the GM opens SETTINGS from the strip footer, with no strip entry", () => {
    expect(RAIL_APPS_BY_ROLE.gm).not.toContain("settings");
    expect(railPageAllowed({ app: "settings" }, "gm")).toBe(true);
  });

  test("a page outside the viewer's set is not theirs to open", () => {
    expect(railPageAllowed({ app: "settings" }, "player")).toBe(false);
    expect(railPageAllowed({ app: "squad" }, "gm")).toBe(false);
    expect(railPageAllowed({ app: "dice" }, "player")).toBe(true);
    expect(railPageAllowed({ app: "dice" }, "gm")).toBe(false);
  });
});

describe("railAfterSceneChange — an open page closes when the table goes to combat", () => {
  const narrative: TableScene = { kind: "narrative" };
  const fight: TableScene = { kind: "encounter", encounterId: "e1" };
  const other: TableScene = { kind: "encounter", encounterId: "e2" };
  const compendium: RailPage = { app: "compendium", page: { section: "MECHS", category: "frame", selected: null } };

  test("the table moving into an encounter closes an open rail", () => {
    expect(railAfterSceneChange({ prev: narrative, next: fight, page: compendium })).toEqual({ close: true });
    expect(railAfterSceneChange({ prev: fight, next: other, page: compendium })).toEqual({ close: true });
  });

  test("nothing to close, or no change, does nothing", () => {
    expect(railAfterSceneChange({ prev: narrative, next: fight, page: null })).toBeUndefined();
    expect(railAfterSceneChange({ prev: { kind: "encounter", encounterId: "e1" }, next: fight, page: compendium })).toBeUndefined();
  });

  test("never opens a page: out of combat the expanded strip is the open-by-default state", () => {
    expect(railAfterSceneChange({ prev: fight, next: narrative, page: null })).toBeUndefined();
    expect(railAfterSceneChange({ prev: undefined, next: narrative, page: null })).toBeUndefined();
  });

  test("first sight never closes a page the URL already holds", () => {
    expect(railAfterSceneChange({ prev: undefined, next: fight, page: compendium })).toBeUndefined();
  });
});

describe("stripExpanded — the strip expands only when nothing needs the screen", () => {
  const narrative: TableScene = { kind: "narrative" };
  const fight: TableScene = { kind: "encounter", encounterId: "e1" };
  test("no page open and a narrative stage: expanded", () => {
    expect(stripExpanded({ page: null, scene: narrative })).toBe(true);
  });
  test("a page open: collapsed, whatever the scene", () => {
    expect(stripExpanded({ page: { app: "dice" }, scene: narrative })).toBe(false);
    expect(stripExpanded({ page: { app: "dice" }, scene: fight })).toBe(false);
  });
  test("the stage showing a map: collapsed even with no page", () => {
    expect(stripExpanded({ page: null, scene: fight })).toBe(false);
  });
});

describe("legacyDesktopPath — `/?app=…` links from the desktop era land on a rail page", () => {
  test("each old param maps to its page", () => {
    expect(legacyDesktopPath({ compendium: "mechs/frame/frame/mf_everest" })).toBe("compendium/mechs/frame/mf_everest");
    expect(legacyDesktopPath({ pilot: "edit" })).toBe("pilot/edit");
    expect(legacyDesktopPath({ mech: "m1" })).toBe("mech/m1");
    // FORGE is no longer a page (`decisions/0204`): its link lands on the pilot's PILOT page.
    expect(legacyDesktopPath({ forge: "p1" })).toBe("pilot/p1");
    expect(legacyDesktopPath({ team: "__team_list__" })).toBe("squad");
    expect(legacyDesktopPath({ team: "p2" })).toBe("squad/p2");
    expect(legacyDesktopPath({ rolodex: "beltran" })).toBe("codex/rolodex/beltran");
    expect(legacyDesktopPath({ cheatsheet: "setting" })).toBe("cheatsheet/setting");
  });

  test("no app param ⇒ no redirect; several ⇒ one page, FORGE first", () => {
    expect(legacyDesktopPath({})).toBeUndefined();
    expect(legacyDesktopPath({ junk: "x", pilot: 7 })).toBeUndefined();
    expect(legacyDesktopPath({ compendium: "mechs/frame", forge: "p1" })).toBe("pilot/p1");
  });
});

describe("legacyRailPath — a retired page's path lands on its replacement", () => {
  test("`/forge/<id>` → that pilot's PILOT page; bare `/forge` → the viewer's", () => {
    expect(legacyRailPath("forge/p1")).toBe("pilot/p1");
    expect(legacyRailPath("/forge/p1/")).toBe("pilot/p1");
    expect(legacyRailPath("forge")).toBe("pilot");
    // FORGE no longer decodes as a page of its own.
    expect(decodeRailPath("forge/p1")).toBeNull();
  });

  test("`/slots` and `/users` → SETTINGS, which holds the seats", () => {
    expect(legacyRailPath("slots")).toBe("settings");
    expect(legacyRailPath("users")).toBe("settings");
    expect(decodeRailPath("slots")).toBeNull();
    expect(decodeRailPath("users")).toBeNull();
  });

  test("a live page is no redirect", () => {
    expect(legacyRailPath("pilot/p1")).toBeUndefined();
    expect(legacyRailPath("compendium/mechs/frame")).toBeUndefined();
    expect(legacyRailPath("")).toBeUndefined();
  });
});
