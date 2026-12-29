/**
 * The player's masked NPC card (`unit-sheet-redesign` Phase 5) at each disclosure tier, rendered
 * from the real projection of a real spawned Elite Berserker (core plus the v3 NPC pack), with
 * `showEnemyHp` off and on at `"full"`. Plus the compile-time masking pin (`decisions/0082`).
 *
 * Mirrors `UnitSheet.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, projectForDisplay, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { unitSheetIdentity } = await import("./UnitSheet");
const { PlayerNpcInspectorBody } = await import("./PlayerNpcInspectorBody");

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const compendium = loadCoreCompendium([v3]);

const npcClass = (compendium.list("npc_class") as NpcClassBlock[]).find((c) => c.id === "npcc_berserker")!;
const SPAWNED: Combatant = {
  ...unwrap(spawnNpc({ combatantId: "N", npcClass, tier: 1, compendium, templateIds: ["npct_elite"] })),
  name: "Berserker",
  pos: squareCell(3, 3),
};
const WEAPONS = SPAWNED.base.weapons ?? [];
const FEATURES = SPAWNED.base.npcFeatures ?? [];

function stateFor(c: Combatant, showEnemyHp = false): EncounterState {
  const s = unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return { ...s, showEnemyHp };
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

/** Render the player's card for the hostile at `disclosure`, as the player in slot p1 sees it. Re-renders in place when already mounted. */
function render(disclosure: Combatant["disclosure"], opts: { showEnemyHp?: boolean; hp?: number; revealed?: string[] } = {}): HTMLDivElement {
  const raw: Combatant = {
    ...SPAWNED,
    disclosure,
    current: { ...SPAWNED.current, hp: opts.hp ?? SPAWNED.current.hp },
    ...(opts.revealed !== undefined ? { revealedFeatureIds: opts.revealed } : {}),
  };
  const state = stateFor(raw, opts.showEnemyHp);
  const shown = projectForDisplay({ combatant: raw, viewerSlot: "p1", role: "player", state });
  const identity = unitSheetIdentity({ combatant: shown, compendium, pilots: {}, slots: [] });
  const el = createElement(PlayerNpcInspectorBody, { combatant: shown, identity, state, compendium, granted: null });
  if (!host) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(el));
  return host;
}

const texts = (el: Element, sel: string) => Array.from(el.querySelectorAll(sel), (e) => e.textContent ?? "");
const vitalNum = (el: Element, vital: string) => el.querySelector(`.unit-sheet-vital[data-vital="${vital}"] .unit-sheet-vital-num`)?.textContent?.replace(/\s+/g, " ").trim();
const statValues = (el: Element) =>
  Object.fromEntries(Array.from(el.querySelectorAll(".unit-sheet-stats:not(.is-hase) .unit-sheet-stat"), (c) => [c.querySelector(".unit-sheet-stat-label")!.textContent, c.querySelector(".unit-sheet-stat-value")!.textContent]));

describe("the player's masked NPC card", () => {
  test("the fixture is a real loadout: weapons, features and a reaction", () => {
    expect(WEAPONS.length).toBeGreaterThan(0);
    expect(FEATURES.length).toBeGreaterThan(0);
  });

  test("class: hatched vitals, ?? stats but SIZE, the ABOUT row, and one locked row with the model's count", () => {
    const el = render("class");
    expect(el.querySelector(".unit-sheet-vitals.is-masked")).not.toBeNull();
    expect(vitalNum(el, "hp")).toBe("?? / ??");
    expect(vitalNum(el, "heat")).toBe("?? / ??");
    expect(el.querySelectorAll(".unit-sheet-bar.is-hatched").length).toBe(2);
    expect(el.querySelectorAll(".unit-sheet-pip").length).toBe(0);
    expect(texts(el, ".unit-sheet-pip-hidden")).toEqual(["??", "??"]);
    expect(el.querySelectorAll("button.unit-sheet-step, .unit-sheet-stat-roll").length).toBe(0);

    expect(statValues(el)).toEqual({ EVA: "??", "E-DEF": "??", SPD: "??", ARM: "??", SIZE: String(SPAWNED.base.size), SENSORS: "??", "SAVE TGT": "??" });
    expect(el.querySelector(".unit-sheet-stats.is-hase")).toBeNull();

    expect(texts(el, ".unit-sheet-lgroup-title")).toEqual(["ABOUT"]);
    expect(texts(el, ".unit-sheet-lrow-locked")).toEqual([`${WEAPONS.length + FEATURES.length} FEATURES NOT SEEN · HACK › SCAN REVEALS`]);
    for (const f of [...WEAPONS, ...FEATURES]) expect(el.textContent).not.toContain(f.name);
  });

  test("loadout: the weapons and features as rows, no locked row; vitals and stats stay masked", () => {
    const el = render("loadout");
    expect(texts(el, ".unit-sheet-lgroup-title")).toEqual(["WEAPONS", "TRAITS · SYSTEMS · TECH", ...(FEATURES.some((f) => f.type === "Reaction") ? ["REACTIONS"] : [])]);
    const names = texts(el, ".unit-sheet-lrow-label");
    for (const f of [...WEAPONS, ...FEATURES]) expect(names).toContain(f.name);
    expect(el.querySelector(".unit-sheet-lrow-locked")).toBeNull();
    // Rows are read, with no live state: no pills, no GM marker.
    expect(el.querySelectorAll(".unit-sheet-pill, .unit-sheet-lrow-gm").length).toBe(0);

    expect(el.querySelector(".unit-sheet-vitals.is-masked")).not.toBeNull();
    expect(statValues(el).EVA).toBe("??");
  });

  test("class with features revealed by use (decisions/0207): their whole rows, the rest still counted locked", () => {
    const weapon = WEAPONS[0]!;
    const feature = FEATURES.find((f) => f.id !== undefined)!;
    const el = render("class", { revealed: [weapon.id, feature.id!] });
    const names = texts(el, ".unit-sheet-lrow-label");
    expect(names).toContain(weapon.name);
    expect(names).toContain(feature.name);
    for (const f of [...WEAPONS.slice(1), ...FEATURES.filter((x) => x !== feature)]) expect(el.textContent).not.toContain(f.name);
    const left = WEAPONS.length + FEATURES.length - 2;
    expect(texts(el, ".unit-sheet-lrow-locked")).toEqual([`${left} ${left === 1 ? "FEATURE" : "FEATURES"} NOT SEEN · HACK › SCAN REVEALS`]);
    // Still class tier: vitals and stats stay masked.
    expect(el.querySelector(".unit-sheet-vitals.is-masked")).not.toBeNull();
  });

  test("a feature revealed on this render flashes the loadout block once", () => {
    render("class");
    const el = render("class", { revealed: [WEAPONS[0]!.id] });
    expect(el.querySelectorAll(".unit-sheet-reveal").length).toBe(1);
    render("class", { revealed: [WEAPONS[0]!.id] });
    expect(el.querySelectorAll(".unit-sheet-reveal").length).toBe(0);
  });

  test("full, showEnemyHp off: HP reads ?? over its max on a hatched bar; the stat block and HASE show; nothing to press", () => {
    const el = render("full");
    expect(el.querySelector(".unit-sheet-vitals.is-masked")).toBeNull();
    expect(vitalNum(el, "hp")).toBe(`?? / ${SPAWNED.base.maxHp}`);
    expect(el.querySelector('.unit-sheet-vital[data-vital="hp"] .unit-sheet-bar.is-hatched')).not.toBeNull();
    expect(texts(el, ".unit-sheet-pip-list").length).toBeGreaterThan(0);
    expect(statValues(el).EVA).toBe(String(SPAWNED.base.evasion));
    expect(el.querySelector(".unit-sheet-stats.is-hase")).not.toBeNull();
    expect(el.querySelectorAll("button.unit-sheet-step, .unit-sheet-stat-roll").length).toBe(0);
    expect(el.querySelector(".unit-sheet-lrow-locked")).toBeNull();
  });

  test("full, showEnemyHp on: HP reads its value", () => {
    const el = render("full", { showEnemyHp: true, hp: 7 });
    expect(vitalNum(el, "hp")).toBe(`7 / ${SPAWNED.base.maxHp}`);
    expect(el.querySelector('.unit-sheet-vital[data-vital="hp"] .unit-sheet-bar.is-hatched')).toBeNull();
  });

  test("a section that unlocks flashes its block for one render", () => {
    const loadout = () => host!.querySelector(".unit-sheet-loadout")!.parentElement!;
    const vitals = () => host!.querySelector(".unit-sheet-vitals")!.parentElement!;
    render("class");
    expect(loadout().classList.contains("unit-sheet-reveal")).toBe(false);
    render("loadout");
    expect(loadout().classList.contains("unit-sheet-reveal")).toBe(true);
    expect(vitals().classList.contains("unit-sheet-reveal")).toBe(false);
    render("full");
    expect(loadout().classList.contains("unit-sheet-reveal")).toBe(false);
    expect(vitals().classList.contains("unit-sheet-reveal")).toBe(true);
    render("full");
    expect(vitals().classList.contains("unit-sheet-reveal")).toBe(false);
  });
});

describe("the masking guard (decisions/0082)", () => {
  test("a DisplayCombatant's `current` does not compile until it is narrowed past isMaskedCombatant", () => {
    const raw: Combatant = { ...SPAWNED, disclosure: "class" };
    const shown = projectForDisplay({ combatant: raw, viewerSlot: "p1", role: "player", state: stateFor(raw) });
    // @ts-expect-error — a masked projection has no `current`; `PlayerNpcInspectorBody` must narrow first.
    expect(shown.current).toBeUndefined();
  });
});
