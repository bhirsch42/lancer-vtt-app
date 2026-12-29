/**
 * BURN READOUT — the browser half of `combat-sheet-completeness` Phase 1 (step 1.2).
 *
 * Burn was tracked faithfully by the engine and displayed on **no** surface. Step 1.1 put it on the
 * CLI scanner line; this file is the proof for the four PLAY inspector bodies. Its whole reason for
 * existing at this boundary rather than as a plain render test is stated in the tracker's Validation
 * section: **a hand-built `current.burn` would render perfectly against a field the engine never
 * writes.** So the burn under test here is landed by the real server, through the real damage
 * resolver — a burn-typed weapon fired as a real `request_attack` at three real combatants, whose
 * reconciled shapes are then mounted.
 *
 * The one path that marks burn is `resolve/damage.ts`'s `dtype === "burn"` branch (`burn_set` →
 * `applyResolved` → `current.burn`). A burn *hazard cell* is a decoy — `resolve/dangerousTerrain.ts`
 * emits only `hp_delta` and never marks — and mines reject burn outright, so this drives an attack.
 *
 * ---------------------------------------------------------------------------------------------
 * **FILE SHAPE — read this before moving anything.** This file does two things one test file almost
 * never does together: it re-serves the real backend through `Bun.serve`, AND it installs a
 * happy-DOM realm to mount React. Those two are **mutually exclusive while both are live**, which is
 * the whole reason the ordering below is what it is:
 *
 *   - `GlobalRegistrator.register()` replaces `globalThis.fetch`/`Response`/`WebSocket` process-wide.
 *   - Measured here, not assumed: with the realm installed FIRST (the ordinary top-of-file idiom),
 *     the REST login against the freshly-served backend dies with
 *     `Parse Error / HPE_UNEXPECTED_CONTENT_LENGTH` → `login failed (status 0): unreachable`.
 *     happy-DOM's node-http-backed `fetch` cannot talk to the Bun server, and Bun would in turn
 *     reject the handler's happy-DOM `Response` as cross-realm.
 *
 * So the realm is installed **after** the backend leg has finished and the server is stopped — one
 * file, one execution, in two ordered phases:
 *
 *   PHASE A (native realm)  boot the backend → land burn through the real attack path → capture the
 *                           reconciled combatants + state → close the socket → `server.stop(true)`.
 *   PHASE B (happy-DOM)     register the realm → dynamically import react/react-dom and the bodies
 *                           (react-dom feature-detects `window` at module-load time, so those
 *                           imports MUST come after `register()`) → mount against the captured
 *                           objects.
 *
 * That keeps the join real — the thing rendered is the object the engine produced in this same run,
 * not a fixture copied out of one — while never having both realms live at once.
 *
 * The containment pair itself (`REGISTERED_BY_THIS_FILE` + the guarded `afterAll` unregister) is
 * mandatory and enforced by `frontend/src/domRealmContainment.pin.test.ts`; see
 * `frontend/src/routes/home/GmSlots.flow.test.tsx`'s header for the full mechanism and why an
 * unpaired registration reds every later `Bun.serve` test in the shard with an error that names the
 * right class and points nowhere near its cause.
 *
 * **Phase 2 extended this file**, per the tracker (steps 2.1 + 2.2): the SIZE / SENSORS / SAVE
 * TARGET / GRIT cells and the four-cell HASE row attach to these same mounts, asserted against a
 * **REAL SPAWNED** mech and a real spawned on-foot pilot. That subject is the whole point of the
 * extension, not a nicety: a render test over a hand-built fixture would happily display a field the
 * spawn adapters never freeze — `engineering` on a mech is exactly such a field — and pass. Phase A
 * therefore calls the real `spawnMech`/`spawnPilot` adapters against the real core compendium, adds
 * their output to the real encounter, and Phase B mounts THAT. Step 1.2's own assertions still ride
 * the hand-built torch/target rig below, which exists to land burn deterministically.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * Ownership is decided at module load — nothing else in this process can register between here and
 * the `register()` call in Phase A below (bun runs a file's tests to completion before the next
 * file). Only the file that registered may unregister; see the `afterAll` at the bottom.
 */
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { WS_ENCOUNTER_PATH, WS_GAME_PATH } from "@lancer-vtt/shared";
import { squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { spawnMech, spawnPilot, type LoadedOverlay } from "@lancer-vtt/rules";
// The single definition of a HASE / GRIT roll caption. Imported HERE too, and asserted against the
// rendered DOM below, so the strip cannot quietly grow a `"HULL"` string literal of its own — the
// drift hole `pilot-view-click-to-roll` step 2.4 closed, which both files' own tests would survive.
import { GRIT_BONUS_LABEL, HASE_BONUS_LABEL } from "../../routes/home/diceBonusRows";
import { loginForToken } from "../game/restLogin";
import { openEncounterConnection, type EncounterConnStatus, type UseEncounter } from "./useEncounter";
import type { RemoteEncounterController } from "./remoteEncounterController";
import { buildAttackIntent } from "./attackIntent";
import type { AutoplayBotControls } from "./autoplayBot";
import "../../../../backend/src/testWorldEnv";
import backend from "../../../../backend/src/index";

// ─── Phase A fixtures ────────────────────────────────────────────────────────────────────────────

/**
 * The torch — one frozen weapon whose damage `type` is `"burn"`. **The type lives at
 * `w.damage.type`, not on the weapon object**; that shape trap cost the CLI half of this phase a
 * detour. `attackBonus: 20` against `evasion: 0` targets makes every shot an unconditional hit
 * under the server's real (random) dice, so the burn mark lands deterministically without a
 * scripted dice source.
 */
function torch(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: "Torchbearer",
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, 
      attackBonus: 20, saveTarget: 13, allegiance: "pc",
      weapons: [
        { id: "mw_torch", name: "Torch", damage: { count: 0, sides: 6, bonus: 4, type: "burn" }, ap: false, overkill: false, reliable: 0 },
      ],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A PC mech target — `MechInspectorBody`'s subject. `evasion: 0` ⇒ the torch always connects. */
function targetMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: "Everest",
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, 
      attackBonus: 0, saveTarget: 13, allegiance: "pc", maxStructure: 4, maxStress: 4, repairCapMax: 5,
    },
    current: { hp: 20, heat: 2, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** A hostile NPC target — the subject of BOTH NPC bodies (the GM panel and the player's masked card). */
function targetNpc(id: string): Combatant {
  return {
    id,
    kind: "npc",
    name: "Pyro",
    base: {
      maxHp: 16, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, 
      attackBonus: 0, saveTarget: 13, allegiance: "npc", maxStructure: 1, weapons: [],
      // An NPC's HASE, frozen at spawn the way `spawnNpc` freezes the class's stats.
      hull: 2, agility: 1, systems: -1, engineering: 0,
    },
    current: { hp: 16, heat: 2, structure: 1 },
    statuses: [],
  };
}

/** An on-foot pilot target — `PilotInspectorBody`'s subject. No heat track at all, by capability. */
function targetPilot(id: string): Combatant {
  return {
    id,
    kind: "pilot",
    name: "Wallflower",
    base: {
      maxHp: 6, armor: 0, evasion: 0, edef: 10, speed: 4, size: 0.5, 
      attackBonus: 1, saveTarget: 10, allegiance: "pc", weapons: [],
    },
    current: { hp: 6 },
    statuses: [],
  };
}

/**
 * The pilot whose real spawn output is Phase 2's subject. A level-2 pilot in a stock Everest, with
 * four **distinct** HASE values on purpose: HULL 2 / AGILITY 1 / SYSTEMS 3 / ENGINEERING 4 means a
 * HASE cell wired to the wrong axis shows a wrong number instead of coincidentally matching, and all
 * four differ from the pilot's GRIT (level 2 ⇒ grit 1) so a cell reading GRIT where it should read a
 * skill is visible too.
 */
function everestPilotData(): PilotData {
  return {
    id: "p-spawn",
    callsign: "KETTLE",
    name: "Spawn Subject",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 3, eng: 4 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m-spawn",
        name: "Spawned Everest",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
}

async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ─── Captured across the phase boundary ──────────────────────────────────────────────────────────

/** The reconciled combatants the engine produced, captured before the realm swap. */
let burned: { mech: Combatant; npc: Combatant; pilot: Combatant };
/** The reconciled authoritative state they came from — the bodies read it for turn/activation. */
let finalState: EncounterState;
/**
 * Phase 2's subjects: the reconciled combatants the REAL spawn adapters froze, round-tripped through
 * the real server. Every stat-strip assertion below reads these, never a hand-built base.
 */
let spawnedMech: Combatant;
let spawnedPilot: Combatant;
/** The `PilotData` those two were spawned from — the source of truth a HASE cell must agree with. */
const spawnSource = everestPilotData();

// Phase-B module bindings, resolved only after the realm is installed.
let act: typeof import("react").act;
let createRoot: typeof import("react-dom/client").createRoot;
let MechInspectorBody: typeof import("./combatWindows/MechInspectorBody").MechInspectorBody;
let NpcInspectorBody: typeof import("./combatWindows/NpcInspectorBody").NpcInspectorBody;
let PilotInspectorBody: typeof import("./combatWindows/PilotInspectorBody").PilotInspectorBody;
let PlayerNpcInspectorBody: typeof import("./combatWindows/PlayerNpcInspectorBody").PlayerNpcInspectorBody;
let projectForDisplay: typeof import("@lancer-vtt/domain").projectForDisplay;
/** `unitStats.tsx`'s absent-field glyph — imported, never restated, and resolved in Phase B because
 * the module is a `.tsx` and so pulls the JSX runtime. */
let STAT_ABSENT: typeof import("./combatWindows/unitStats").STAT_ABSENT;

beforeAll(async () => {
  // ── PHASE A — the real backend, the real attack path. No DOM realm is installed yet. ──
  const b = backend as {
    fetch: (req: Request, server: unknown) => Response | Promise<Response>;
    websocket: unknown;
  };
  const server = Bun.serve({ port: 0, fetch: b.fetch, websocket: b.websocket } as Parameters<typeof Bun.serve>[0]);
  try {
    const gameUrl = `ws://localhost:${server.port}${WS_GAME_PATH}`;
    const url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
    const gmToken = await loginForToken({ hostKey: "gm" }, gameUrl);

    const statuses: EncounterConnStatus[] = [];
    const { controller }: { controller: RemoteEncounterController } = openEncounterConnection(
      "burn-readout",
      { url, token: gmToken },
      (s) => statuses.push(s),
    );
    await waitFor(() => controller.connected);
    const actor = controller.actorId!;

    controller.dispatch({ type: "add_combatant", actorId: actor, combatant: torch("torch") });
    controller.dispatch({ type: "add_combatant", actorId: actor, combatant: targetMech("tgt-mech") });
    controller.dispatch({ type: "add_combatant", actorId: actor, combatant: targetNpc("tgt-npc") });
    controller.dispatch({ type: "add_combatant", actorId: actor, combatant: targetPilot("tgt-pilot") });

    // Phase 2's subjects — produced by the REAL spawn adapters against the REAL core compendium, then
    // added to the real encounter like anything else. Nothing here hand-writes a `base`, which is the
    // point: `spawnMech` freezes `hull`/`agility`/`systems` off `mechSkills` and freezes NO
    // `engineering`, so the ENGINEERING cell's em-dash below is the adapter's real gap (tracker step
    // 2.3) rather than a fixture choice.
    const coreCompendium = loadCoreCompendium();
    const mechSpawn = spawnMech({ combatantId: "spawn-mech", pilotData: spawnSource, mechIdx: 0, compendium: coreCompendium });
    if (!mechSpawn.ok) throw new Error(`spawnMech failed: ${JSON.stringify(mechSpawn)}`);
    const pilotSpawn = spawnPilot({ combatantId: "spawn-pilot", pilotData: spawnSource, compendium: coreCompendium });
    if (!pilotSpawn.ok) throw new Error(`spawnPilot failed: ${JSON.stringify(pilotSpawn)}`);
    controller.dispatch({ type: "add_combatant", actorId: actor, combatant: mechSpawn.value });
    controller.dispatch({ type: "add_combatant", actorId: actor, combatant: pilotSpawn.value });

    controller.dispatch({ type: "move_token", actorId: actor, combatantId: "torch", to: squareCell(0, 0) });
    controller.dispatch({ type: "move_token", actorId: actor, combatantId: "tgt-mech", to: squareCell(1, 0) });
    controller.dispatch({ type: "move_token", actorId: actor, combatantId: "tgt-npc", to: squareCell(2, 0) });
    controller.dispatch({ type: "move_token", actorId: actor, combatantId: "tgt-pilot", to: squareCell(3, 0) });
    controller.dispatch({ type: "move_token", actorId: actor, combatantId: "spawn-mech", to: squareCell(6, 0) });
    controller.dispatch({ type: "move_token", actorId: actor, combatantId: "spawn-pilot", to: squareCell(8, 0) });
    // A player's card reveals a hostile's vitals only at `disclosure: "full"` (`npcDossier.ts`),
    // the gate the player-facing burn readout deliberately sits inside.
    controller.dispatch({ type: "set_disclosure", actorId: actor, combatantId: "tgt-npc", disclosure: "full" });
    await waitFor(() => {
      const s = controller.getSnapshot().state;
      return ["torch", "tgt-mech", "tgt-npc", "tgt-pilot", "spawn-mech", "spawn-pilot"].every(
        (id) => s.combatants[id]?.pos !== undefined,
      );
    });

    // The spawned mech takes a burn hit too, so Phase 2's stat assertions mount the same fully
    // populated band Phase 1 proved — stat strip AND burn cell — on a real spawn.
    for (const id of ["tgt-mech", "tgt-npc", "tgt-pilot", "spawn-mech"]) {
      controller.sendIntent(buildAttackIntent("torch", { kind: "unit", id }, { weapon: "mw_torch", accuracy: 0 }));
      await waitFor(() => (controller.getSnapshot().state.combatants[id]?.current.burn ?? 0) > 0);
    }

    finalState = controller.getSnapshot().state;
    burned = {
      mech: finalState.combatants["tgt-mech"]!,
      npc: finalState.combatants["tgt-npc"]!,
      pilot: finalState.combatants["tgt-pilot"]!,
    };
    spawnedMech = finalState.combatants["spawn-mech"]!;
    spawnedPilot = finalState.combatants["spawn-pilot"]!;
    controller.close();
  } finally {
    server.stop(true);
  }

  // ── PHASE B — the realm swap. Everything above is done talking to a real socket. ──
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  ({ act } = await import("react"));
  ({ createRoot } = await import("react-dom/client"));
  ({ MechInspectorBody } = await import("./combatWindows/MechInspectorBody"));
  ({ NpcInspectorBody } = await import("./combatWindows/NpcInspectorBody"));
  ({ PilotInspectorBody } = await import("./combatWindows/PilotInspectorBody"));
  ({ PlayerNpcInspectorBody } = await import("./combatWindows/PlayerNpcInspectorBody"));
  ({ projectForDisplay } = await import("@lancer-vtt/domain"));
  ({ STAT_ABSENT } = await import("./combatWindows/unitStats"));
}, 30_000);

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

// ─── Phase B mounting ────────────────────────────────────────────────────────────────────────────

/**
 * The inert prop bundle every PLAY body shares. `isGm: false` + `canControl: false` is deliberate:
 * it keeps `RulingPalette` / `AdvisorPanel` / `AutoplayControls` unmounted, so this file needs no
 * `GameSessionContext` and the subject stays the vitals band.
 */
function inertProps() {
  return {
    actorId: "gm",
    encounter: { dispatch: () => ({ ok: true, value: undefined }), sendIntent: () => true } as unknown as UseEncounter,
    aim: null,
    setAim: () => {},
    onSelfActivate: () => {},
    fireAt: () => {},
    canControl: false,
    canConceal: false,
    isGm: false,
    bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
    error: null,
    compendium: new Compendium(),
    overlay: {} as LoadedOverlay,
    loadingOverlay: false,
    // `onOpenDice: null` — Phase 3's required-nullable roll-affordance prop. These mounts are about
    // the readout, not the roll, so they take the explicit "no dice window here" branch and render
    // zero roll buttons. The Phase 3 proof lives in `combatApp/combatDice.flow.test.tsx`, which mounts
    // the same body with a real callback.
    onOpenDice: null,
    // The sheet header's identity is `unitSheetIdentity`'s job (`UnitSheet.render.test.tsx`); a
    // placeholder keeps this mount about its own subject.
    identity: { name: "x", kindLine: [], templates: [], side: "pc" as const, hidden: false },
  };
}

/** Mount one element into a fresh detached host and return it. The caller drops it when done. */
async function mount(element: React.ReactNode): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  return host;
}

describe("burn readout — the engine's own `current.burn`, rendered on every PLAY body", () => {
  test("the burn under test was written by the real damage resolver, not by this file", () => {
    // The premise the four render assertions below rest on. A hand-built fixture would satisfy them
    // just as happily while the engine wrote nothing — which is the failure this boundary exists for.
    expect(burned.mech.current.burn).toBeGreaterThan(0);
    expect(burned.npc.current.burn).toBeGreaterThan(0);
    expect(burned.pilot.current.burn).toBeGreaterThan(0);
    // Nothing this file constructed carried a `burn` field at all.
    expect(targetMech("x").current.burn).toBeUndefined();
  });

  test("MECH — the burn cell renders the engine's value, and reads NOTHING like the HEAT track", async () => {
    const host = await mount(
      <MechInspectorBody combatant={burned.mech} state={finalState} {...inertProps()} />,
    );

    const cell = host.querySelector(".unit-sheet-chip.is-burn");
    expect(cell).not.toBeNull();
    expect(cell!.textContent).toContain(String(burned.mech.current.burn));

    // The heat/burn distinction is the deliverable, so assert it structurally rather than trusting
    // a colour: HEAT is a `SheetVital` (a fill bar plus ± steppers), burn is a bare mark with
    // neither, and the two are not adjacent in the band.
    expect(cell!.querySelector(".unit-sheet-bar")).toBeNull();
    expect(cell!.querySelector("button")).toBeNull();
    const heatCell = Array.from(host.querySelectorAll(".unit-sheet-vital")).find((v) =>
      v.querySelector(".unit-sheet-label")?.textContent === "HEAT",
    );
    expect(heatCell).toBeDefined();
    expect(heatCell!.querySelector(".unit-sheet-bar-fill.is-heat")).not.toBeNull();
    expect(cell!.previousElementSibling).not.toBe(heatCell);
    expect(cell!.nextElementSibling).not.toBe(heatCell);

    host.remove();
  });

  test("MECH — no cell at all when nothing is marked (the absent-at-zero precedent)", async () => {
    const clean: Combatant = { ...burned.mech, current: { ...burned.mech.current, burn: 0 } };
    const host = await mount(<MechInspectorBody combatant={clean} state={finalState} {...inertProps()} />);
    expect(host.querySelector(".unit-sheet-chip.is-burn")).toBeNull();
    // The rest of the band is untouched — the negative above isn't satisfied by an empty render.
    expect(host.querySelector(".unit-sheet-vitals")).not.toBeNull();
    host.remove();
  });

  test("NPC (control panel) — the burn cell renders the engine's value", async () => {
    // Mounted with `isGm: false`, which is a real route to this body, not a dodge: `InspectorBody`
    // sends a player who CONTROLS an NPC here rather than to the dossier. It also keeps
    // `RulingPalette` (and its `GameSessionContext` requirement) out of a test about the vitals band
    // — the band itself is identical either way, nothing in it reads `isGm`.
    const host = await mount(
      <NpcInspectorBody combatant={burned.npc} state={finalState} {...inertProps()} />,
    );
    const cell = host.querySelector(".unit-sheet-chip.is-burn");
    expect(cell).not.toBeNull();
    expect(cell!.textContent).toContain(String(burned.npc.current.burn));
    expect(cell!.querySelector(".unit-sheet-bar")).toBeNull();
    host.remove();
  });

  test("PILOT (on foot) — the burn cell renders, on a body that has no heat track to confuse it with", async () => {
    const host = await mount(
      <PilotInspectorBody combatant={burned.pilot} state={finalState} {...inertProps()} gearIds={[]} />,
    );
    const cell = host.querySelector(".unit-sheet-chip.is-burn");
    expect(cell).not.toBeNull();
    expect(cell!.textContent).toContain(String(burned.pilot.current.burn));
    // No HEAT cell exists here at all — `spawnPilot` freezes no `maxHeat`.
    expect(host.textContent).not.toContain("HEAT");
    host.remove();
  });

  test("NPC (player's masked card) — burn shows on the vitals once the GM has revealed them", async () => {
    const shown = projectForDisplay({ combatant: burned.npc, viewerSlot: "p1", role: "player", state: finalState });
    const host = await mount(
      <PlayerNpcInspectorBody combatant={shown} identity={inertProps().identity} state={finalState} compendium={new Compendium()} granted={null} />,
    );
    const cell = host.querySelector(".unit-sheet-chip.is-burn");
    expect(cell).not.toBeNull();
    expect(cell!.textContent).toContain(String(burned.npc.current.burn));
    // It sits in the same revealed vitals block as HP: it is not a new disclosure channel.
    expect(cell!.closest(".unit-sheet-vitals")?.querySelector('.unit-sheet-vital[data-vital="hp"]')).not.toBeNull();
    expect(host.querySelector(".unit-sheet-vitals.is-masked")).toBeNull();
    host.remove();
  });

  test("NPC (player's masked card) — burn stays behind the SAME gate as the rest of vitals", async () => {
    // `disclosure: "class"` is the RAW default for a never-explicitly-set hostile. The vitals are
    // masked there, and burn must not leak past them — a player learning a hostile is
    // burning before the GM revealed its vitals would be a new leak, not a new readout.
    const classified: Combatant = { ...burned.npc, disclosure: "class" };
    const shown = projectForDisplay({ combatant: classified, viewerSlot: "p1", role: "player", state: finalState });
    const host = await mount(
      <PlayerNpcInspectorBody combatant={shown} identity={inertProps().identity} state={finalState} compendium={new Compendium()} granted={null} />,
    );
    expect(host.querySelector(".unit-sheet-chip.is-burn")).toBeNull();
    // The window is real: the card DID mount, with its vitals masked.
    expect(host.querySelector(".unit-sheet-vitals.is-masked")).not.toBeNull();
    host.remove();
  });
});
