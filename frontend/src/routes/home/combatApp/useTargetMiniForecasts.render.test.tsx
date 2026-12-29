/**
 * The mini forecast on every legal target (`projects/target-mini-forecasts.md` 1.2 and 1.4), over a
 * real-spawn scene with the real core compendium and the real shipped sidecar (the scene
 * `TargetForecastPanel.render.test.tsx` uses): an Everest aiming at a class-tier Assault in soft
 * cover under Lock On, a Guardian Aegis beside it.
 *
 * The hook half mounts a probe component in happy-dom and re-renders it the way `CombatApp` does on
 * every hovered-token change: fresh aim and id-list objects with the same content. The memo must
 * hand back the very same map, which is what "never recompute per pointer move" means.
 *
 * happy-dom discipline per the worktree `CLAUDE.md`: register before any hoisted react import,
 * unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, weaponInstanceKey, type ActorRole, type Cell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, spawnMech, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { ActionDraft } from "../../../lib/encounter/combatInspector";
import type { TargetBadgeSpec } from "../pixiCombatBoard";
import { targetMiniForecasts, type TargetMiniForecastArgs } from "./useTargetMiniForecasts";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useTargetMiniForecasts } = await import("./useTargetMiniForecasts");

const ROOT = join(import.meta.dir, "..", "..", "..", "..", "..");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(join(ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))))]);
const SIDECAR = join(ROOT, "packs", "core-rulebook", "sidecar");
const files: Record<string, string> = { "manifest.json": readFileSync(join(SIDECAR, "manifest.json"), "utf8") };
for (const n of readdirSync(join(SIDECAR, "overlay")).filter((f) => f.endsWith(".json"))) files[`overlay/${n}`] = readFileSync(join(SIDECAR, "overlay", n), "utf8");
const OVERLAY = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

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

/** A player's mech (slot p1) carrying `weaponId`, a class-tier Assault in soft cover under Lock On, a Guardian Aegis beside it. */
function scene(weaponId = "mw_anti_materiel_rifle"): EncounterState {
  const cs = [
    placed({ ...unwrap(spawnMech({ combatantId: "A", pilotData: pilot("A", weaponId), mechIdx: 0, compendium })), name: "Hawk", controllerSlotId: "p1" }, squareCell(0, 0)),
    placed({ ...npc("B", "npcc_assault"), name: "Assault" }, squareCell(3, 0), ["Lock On"]),
    placed({ ...npc("G", "npcc_aegis", ["npcf_guardian_aegis"]), name: "Aegis" }, squareCell(4, 0)),
  ];
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(1, 0), terrain: { tile: "custom", properties: { cover: "soft" } } })).state;
}

const GM = { role: "gm" as ActorRole, viewerSlot: null };
const PLAYER = { role: "player" as ActorRole, viewerSlot: "p1" };
const TARGETS = ["B", "G"];

const weaponOf = (s: EncounterState) => weaponInstanceKey(s.combatants.A!.base.weapons![0]!);
const skirmish = (s: EncounterState): ActionDraft => ({ attackerId: "A", mode: "skirmish", weaponId: weaponOf(s), profileId: "", accuracy: 0 });

function badges(args: Partial<TargetMiniForecastArgs> & { state: EncounterState; aim: ActionDraft | null }): Map<string, TargetBadgeSpec> {
  return targetMiniForecasts({ overlay: OVERLAY, targetIds: TARGETS, viewer: GM, ...args });
}

describe("targetMiniForecasts — one badge per legal target", () => {
  test("the GM reads the net roll and a hit chance on every target", () => {
    const s = scene();
    const out = badges({ state: s, aim: skirmish(s) });
    expect([...out.keys()].sort()).toEqual(["B", "G"]);
    // B: Accurate +1, Lock On +1, Guardian −1 (conferred by G), soft cover −1 → straight.
    expect(out.get("B")!.net).toBe("STRAIGHT");
    expect(out.get("B")!.hit).toMatch(/^\d+%$/);
    expect(out.get("B")!.kind).toBe("attack");
    expect(out.get("G")!.hit).toMatch(/^\d+%$/);
  });

  test("the player reads the same net roll and ?? for the hit chance on an undisclosed hostile", () => {
    const s = scene();
    const gm = badges({ state: s, aim: skirmish(s) });
    const player = badges({ state: s, aim: skirmish(s), viewer: PLAYER });
    expect(player.get("B")).toEqual({ ...gm.get("B")!, hit: "??" });
  });

  test("the badge's net is the full card's net: an aim-level accuracy moves it", () => {
    const s = scene();
    const out = badges({ state: s, aim: { ...skirmish(s), accuracy: 1 } as ActionDraft });
    expect(out.get("B")!.net).toBe("+1 ACC");
  });

  test("nothing armed, no overlay yet, or no target set: no badges", () => {
    const s = scene();
    expect(badges({ state: s, aim: null }).size).toBe(0);
    expect(badges({ state: s, aim: skirmish(s), overlay: undefined }).size).toBe(0);
    expect(badges({ state: s, aim: skirmish(s), targetIds: null }).size).toBe(0);
  });
});

describe("targetMiniForecasts — an aim with no attack roll leaves the ring alone", () => {
  test("an area weapon is not forecast, so it draws no badge", () => {
    const s = scene("mw_missile_rack");
    expect(badges({ state: s, aim: skirmish(s) }).size).toBe(0);
  });

  test("Scan, Lock On and Bolster roll nothing; Invade is a tech attack vs E-DEF", () => {
    const s = scene();
    for (const optionId of ["scan", "lock_on", "bolster"]) {
      expect(badges({ state: s, aim: { attackerId: "A", mode: "quick_tech", optionId, accuracy: 0 } }).size).toBe(0);
    }
    const invade = badges({ state: s, aim: { attackerId: "A", mode: "quick_tech", optionId: "invade", accuracy: 0 } });
    expect([...invade.keys()].sort()).toEqual(["B", "G"]);
    expect(invade.get("B")!.kind).toBe("tech");
  });
});

describe("targetMiniForecasts — Barrage and Full Tech follow the current card", () => {
  test("a Barrage with no card armed (after a shot) has no badges; arming a card brings them back", () => {
    const s = scene();
    expect(badges({ state: s, aim: { attackerId: "A", mode: "barrage", weaponId: "", profileId: "", accuracy: 0 } }).size).toBe(0);
    const armed = badges({ state: s, aim: { attackerId: "A", mode: "barrage", weaponId: weaponOf(s), profileId: "", accuracy: 0 } });
    expect([...armed.keys()].sort()).toEqual(["B", "G"]);
    expect(armed.get("B")!.kind).toBe("attack");
  });

  test("Full Tech: no option, no badges; Invade armed, tech badges; Scan armed, none", () => {
    const s = scene();
    const ft = (optionId: string): ActionDraft => ({ attackerId: "A", mode: "full_tech", optionId, accuracy: 0 });
    expect(badges({ state: s, aim: ft("") }).size).toBe(0);
    expect(badges({ state: s, aim: ft("invade") }).get("B")!.kind).toBe("tech");
    expect(badges({ state: s, aim: ft("scan") }).size).toBe(0);
  });

  test("a new state after a shot recomputes against the target's new condition", () => {
    const s = scene();
    const before = badges({ state: s, aim: skirmish(s) }).get("B")!;
    // The shot consumed Lock On: the net drops by one.
    const after = { ...s, combatants: { ...s.combatants, B: { ...s.combatants.B!, statuses: [] } } };
    expect(before.net).toBe("STRAIGHT");
    expect(badges({ state: after, aim: skirmish(after) }).get("B")!.net).toBe("−1 DIFF");
  });
});

describe("useTargetMiniForecasts — memoized per aim and state", () => {
  test("re-rendering with equal-content aims and ids (a pointer move) returns the same map; a new state does not", () => {
    const s = scene();
    const seen: (ReadonlyMap<string, TargetBadgeSpec> | null)[] = [];
    function Probe(props: { state: EncounterState; hover: number }) {
      // Fresh objects every render, as CombatApp builds them.
      seen.push(useTargetMiniForecasts({ state: props.state, overlay: OVERLAY, aim: skirmish(props.state), targetIds: [...TARGETS], viewer: { ...GM } }));
      return createElement("i", { "data-hover": props.hover });
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    for (let hover = 0; hover < 5; hover++) act(() => root.render(createElement(Probe, { state: s, hover })));
    expect(seen.length).toBe(5);
    expect(seen[0]!.size).toBe(2);
    for (const m of seen) expect(m).toBe(seen[0]!);
    const next = { ...s };
    act(() => root.render(createElement(Probe, { state: next, hover: 6 })));
    expect(seen.at(-1)).not.toBe(seen[0]!);
    act(() => root.unmount());
    host.remove();
  });

  test("no armed aim is null, not an empty map", () => {
    const s = scene();
    let got: ReadonlyMap<string, TargetBadgeSpec> | null | undefined;
    function Probe() {
      got = useTargetMiniForecasts({ state: s, overlay: OVERLAY, aim: null, targetIds: TARGETS, viewer: GM });
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(createElement(Probe)));
    expect(got).toBeNull();
    act(() => root.unmount());
  });
});
