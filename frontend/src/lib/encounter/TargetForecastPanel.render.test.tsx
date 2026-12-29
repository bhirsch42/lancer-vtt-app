/**
 * The **rendered** targeting-mode hover forecast (`projects/target-hover-forecast.md` 3.3): the
 * card over a real-spawn scene (an Everest with an Accurate anti-materiel rifle, a class-tier
 * Assault in soft cover under Lock On, a Guardian Aegis beside it), the real core compendium and
 * the real shipped sidecar, with the intent built by `attackIntentForAim` the way `CombatApp`
 * builds it for a hovered target.
 *
 * Assertions read the real DOM through the card's data attributes and row classes. Placement is
 * pinned through `forecastPlacement` and one real `pointermove`; the look is owed to the browser tier.
 *
 * Mirrors `TokenCommandMenu.render.test.tsx`'s happy-dom discipline: register the DOM globals before
 * any hoisted react import, and unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Root } from "react-dom/client";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { customTerrainCell, applyEncounter, emptyEncounter, squareCell, weaponInstanceKey, type ActorRole, type Cell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, spawnMech, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { attackIntentForAim, directAttackIntent } from "../../routes/home/combatApp/attackIntentForAim";
import type { ActionDraft } from "./combatInspector";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TargetForecastPanel, forecastPlacement } = await import("./TargetForecastPanel");

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(join(ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))))]);
const SIDECAR = join(ROOT, "packs", "core-rulebook", "sidecar");
const files: Record<string, string> = { "manifest.json": readFileSync(join(SIDECAR, "manifest.json"), "utf8") };
for (const n of readdirSync(join(SIDECAR, "overlay")).filter((f) => f.endsWith(".json"))) files[`overlay/${n}`] = readFileSync(join(SIDECAR, "overlay", n), "utf8");
/** The browser's pipeline over the same bytes: parseSidecar → loadSidecarChain → mergeOverlays(SEED_OVERLAY, …). */
const OVERLAY = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));

function pilot(id: string, weaponId: string): PilotData {
  return {
    id, callsign: id, name: id, level: 2, mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
    mechs: [{ id: "m1", name: "carrier", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId }] }] }] }],
    owner: "p1",
  };
}
function placed(c: Combatant, pos: Cell, statuses: string[] = []): Combatant {
  return { ...c, pos, statuses: [...c.statuses, ...statuses.map((name) => ({ name, expiry: { kind: "until_removed" as const } }))] };
}
function npc(id: string, classId: string, optional: string[] = []): Combatant {
  const npcClass = (compendium.list("npc_class") as NpcClassBlock[]).find((c) => c.id === classId)!;
  return unwrap(spawnNpc({ combatantId: id, npcClass, tier: 1, compendium, optionalFeatureIds: optional }));
}

/** A player's mech (slot p1) with an Accurate AMR, aiming at a class-tier Assault in soft cover, a Guardian Aegis beside it. */
function scene(targetStatuses: string[] = ["Lock On"], weaponId = "mw_anti_materiel_rifle"): EncounterState {
  const cs = [
    placed({ ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot("A", weaponId), mechIdx: 0, compendium })), name: "Hawk", controllerSlotId: "p1" }, squareCell(0, 0)),
    placed({ ...npc("B", "npcc_assault"), name: "Assault" }, squareCell(3, 0), targetStatuses),
    placed({ ...npc("G", "npcc_aegis", ["npcf_guardian_aegis"]), name: "Aegis" }, squareCell(4, 0)),
  ];
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(1, 0), terrain: customTerrainCell({ cover: "soft" }) })).state;
}

const GM = { role: "gm" as ActorRole, viewerSlot: null };
const PLAYER = { role: "player" as ActorRole, viewerSlot: "p1" };

function skirmishAim(state: EncounterState): ActionDraft {
  return { attackerId: "A", mode: "skirmish", weaponId: weaponInstanceKey(state.combatants.A!.base.weapons![0]!), profileId: "", accuracy: 0 };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function mount(state: EncounterState, intent: RequestAttack | null, viewer: { role: ActorRole; viewerSlot: string | null }): HTMLElement | null {
  host = document.createElement("div");
  host.style.position = "relative";
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(TargetForecastPanel, { state, overlay: OVERLAY, intent, viewer })));
  return host.querySelector<HTMLElement>('[data-testid="target-forecast"]');
}

const contributions = (card: HTMLElement) => [...card.querySelectorAll(".tfp-contrib")].map((li) => li.textContent);

const headline = (card: HTMLElement) => card.querySelector(".tfp-head")!.textContent;
const chips = (card: HTMLElement) => [...card.querySelectorAll(".tfp-chip")].map((c) => c.textContent);

describe("TargetForecastPanel — the GM sees the numbers", () => {
  test("the hit chance leads; every source by name, the roll, the real Evasion and what Armor does", () => {
    const s = scene();
    const card = mount(s, attackIntentForAim(s, skirmishAim(s), "B"), GM)!;
    expect(card).not.toBeNull();
    const b = s.combatants.B!.base;
    // Accurate +1, Lock On +1, Guardian −1 (the Aegis confers it), soft cover −1 → a straight roll.
    expect(card.dataset.net).toBe("0");
    expect(card.dataset.hit).toMatch(/^\d+%$/);
    expect(card.querySelector('[data-testid="target-forecast-hit"]')!.textContent).toBe(`${card.dataset.hit} HIT`);
    expect(card.querySelector(".tfp-net")!.textContent).toBe("STRAIGHT ROLL");
    expect(headline(card)).toBe(`${card.dataset.hit} HITSTRAIGHT ROLL`);
    expect(card.textContent).not.toContain("FORECAST");
    expect(contributions(card)).toEqual(["Accurate+1", "Lock On+1", "Guardian via Aegis−1", "soft cover−1"]);
    expect(card.dataset.defenceVs).toBe("evasion");
    expect(card.dataset.defenceValue).toBe(String(b.evasion));
    expect(card.querySelector(".tfp-vs")!.textContent).toBe(`vs EVASION ${b.evasion}`);
    // Net 0: the roll is the d20 and the bonus, no d6 term; the crit chance rides on the same line.
    expect(card.querySelector(".tfp-roll")!.textContent).toMatch(new RegExp(`^1d20 \\+\\d+ vs EVASION ${b.evasion}CRIT \\d+%$`));
    // The AMR is Armor-Piercing.
    expect(chips(card)).toContain(`AP: ignores ARMOR ${b.armor}`);
    expect(card.querySelector(".tfp-rider")!.textContent).toBe("may consume Lock On for its +1 (you are asked before the roll)");
  });

  test("at net difficulty, the net is a tag beside the hit chance and the roll subtracts the best of the d6 pool", () => {
    const s = scene([]);
    // Without Lock On: one declared difficulty, Accurate +1, Guardian −1, soft cover −1.
    const card = mount(s, attackIntentForAim(s, { ...skirmishAim(s), accuracy: -1 } as Extract<ActionDraft, { mode: "skirmish" }>, "B"), GM)!;
    const net = Number(card.dataset.net);
    expect(net).toBe(-2);
    expect(card.querySelector(".tfp-net")!.textContent).toBe(`−${-net} DIFF`);
    expect(card.querySelector(".tfp-net")!.getAttribute("data-sign")).toBe("diff");
    expect(card.querySelector(".tfp-roll")!.textContent).toMatch(new RegExp(`^1d20 \\+\\d+ −best of ${-net}d6 vs EVASION`));
    expect(card.querySelector('[data-testid="target-forecast-hit"]')!.textContent).toBe(`${card.dataset.hit} HIT`);
  });

  test("a weapon that is not AP meets the target's Armor as a damage reduction", () => {
    const s = scene(["Lock On"], "mw_assault_rifle");
    const armor = s.combatants.B!.base.armor!;
    expect(armor).toBeGreaterThan(0);
    const card = mount(s, attackIntentForAim(s, skirmishAim(s), "B"), GM)!;
    expect(chips(card)[0]).toBe(`ARMOR ${armor}: −${armor} damage`);
  });

  test("a null intent (nothing hovered) renders nothing", () => {
    const s = scene();
    expect(mount(s, null, GM)).toBeNull();
  });
});

describe("TargetForecastPanel — a player's view of a class-tier hostile", () => {
  test("no hit chance, so the net leads; the stat block and the odds are ??, and the Aegis's Guardian is the sentinel with its −1 kept", () => {
    const s = scene();
    const card = mount(s, attackIntentForAim(s, skirmishAim(s), "B"), PLAYER)!;
    expect(card.dataset.net).toBe("0");
    expect(headline(card)).toBe("STRAIGHT ROLL");
    expect(card.querySelector(".tfp-headline")!.classList.contains("tfp-net")).toBe(true);
    expect(contributions(card)).toEqual(["Accurate+1", "Lock On+1", "undisclosed feature via Aegis−1", "soft cover−1"]);
    expect(card.dataset.defenceValue).toBe("??");
    expect(card.querySelector(".tfp-vs")!.textContent).toBe("vs EVASION ??");
    expect(card.dataset.hit).toBe("??");
    expect(card.querySelector('[data-testid="target-forecast-hit"]')!.textContent).toBe("HIT ?? · CRIT ??");
    expect(chips(card)).toEqual(["AP: ignores ARMOR", "RESIST ??  IMMUNE ??", "OVERSHIELD ??"]);
  });
});

describe("TargetForecastPanel — a Stunned target", () => {
  test("Evasion is capped, and the card says so", () => {
    const s = scene(["Stunned"]);
    const card = mount(s, attackIntentForAim(s, skirmishAim(s), "B"), GM)!;
    const evasion = s.combatants.B!.base.evasion!;
    expect(evasion).toBeGreaterThan(5);
    expect(card.dataset.defenceValue).toBe("5");
    expect(card.querySelector(".tfp-note")!.textContent).toBe(`capped from ${evasion} at 5 — Stunned`);
  });
});

describe("TargetForecastPanel — an Invade", () => {
  test("rolls vs E-DEF, takes no cover term and deals no weapon damage", () => {
    const s = scene();
    const aim: ActionDraft = { attackerId: "A", mode: "quick_tech", optionId: "invade", accuracy: 0 };
    const card = mount(s, attackIntentForAim(s, aim, "B"), GM)!;
    expect(card.dataset.defenceVs).toBe("edef");
    expect(card.querySelector(".tfp-vs")!.textContent).toBe(`vs E-DEF ${s.combatants.B!.base.edef}`);
    expect(contributions(card)).toEqual(["Lock On+1"]);
    expect([...card.querySelectorAll(".tfp-contrib")].some((li) => (li as HTMLElement).dataset.kind === "cover")).toBe(false);
    expect(chips(card)).toEqual(["NO WEAPON DAMAGE"]);
  });
});

describe("attackIntentForAim — one intent for the click and the forecast", () => {
  test("a Skirmish aim forecasts exactly what fireAt sends", () => {
    const s = scene();
    const aim = { ...skirmishAim(s), accuracy: 1 } as Extract<ActionDraft, { mode: "skirmish" }>;
    expect(attackIntentForAim(s, aim, "B")).toEqual(directAttackIntent(s, aim, "B"));
  });

  test("Scan, Lock On, an unpicked option, an unarmed Barrage card and Activate forecast nothing", () => {
    const s = scene();
    for (const aim of [
      { attackerId: "A", mode: "quick_tech", optionId: "scan", accuracy: 0 },
      { attackerId: "A", mode: "quick_tech", optionId: "lock_on", accuracy: 0 },
      { attackerId: "A", mode: "full_tech", optionId: "", accuracy: 0 },
      { attackerId: "A", mode: "barrage", weaponId: "", profileId: "", accuracy: 0 },
      { attackerId: "A", mode: "activate", actionId: "x" },
    ] as ActionDraft[]) {
      expect(attackIntentForAim(s, aim, "B")).toBeNull();
    }
  });
});

describe("forecastPlacement — beside the pointer, flipped to stay on the canvas", () => {
  test("below-right by default, above-left near the far edges, never off the near edges", () => {
    expect(forecastPlacement({ px: 100, py: 100, w: 200, h: 150, bw: 1000, bh: 800 })).toEqual({ left: 118, top: 118, flipX: false, flipY: false });
    expect(forecastPlacement({ px: 900, py: 700, w: 200, h: 150, bw: 1000, bh: 800 })).toEqual({ left: 682, top: 532, flipX: true, flipY: true });
    expect(forecastPlacement({ px: 100, py: 100, w: 200, h: 150, bw: 250, bh: 200 })).toMatchObject({ left: 8, top: 8 });
  });

  test("the card follows a real pointermove", () => {
    const s = scene();
    const card = mount(s, attackIntentForAim(s, skirmishAim(s), "B"), GM)!;
    act(() => {
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 30 }));
    });
    // happy-dom lays nothing out: the box and the card measure 0, so the card counts as
    // overflowing and flips to above-left of the pointer (pointer − the 18px gap). What is pinned
    // is that the pointer drives the write.
    expect(card.style.left).toBe("22px");
    expect(card.style.top).toBe("12px");
    expect(card.dataset.flipX).toBe("true");
  });
});
