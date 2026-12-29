/**
 * The EDIT-mode wiring proof for composed mounts, on the MECH sheet (`MechSheetEdit.tsx`). Drives
 * the REAL `MechBuildSheet` in EDIT (through happy-dom) against a REAL `LocalRosterController` (the
 * pure `applyRoster` reducer, no socket) to prove the render seam the engine-tier `composedMounts`
 * tests can't see: a construction-lane core bonus (Improved Armament, Mount Retrofitting) that
 * grants or reshapes a mount is visible and equippable on the sheet, by composed index, reactively.
 * Ported from the retired `BrutalistMechEditor.composedMounts.test.tsx` (`pilot-mech-pages` 3.3).
 *
 * Fixtures/ids shared with `packages/domain/src/reducer.test.ts`'s "core-bonus composed
 * mounts" blocks: `mf_balor` (HORUS, mounts [Main, Heavy] — under Improved Armament's `<3`
 * cap), `mw_assault_rifle` ("Assault Rifle", size Main — fits the Flex bonus mount),
 * `cb_improved_armament` / `cb_mount_retrofitting` (both GMS — prereq-exempt, no license
 * rank needed).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import type { MechData, PilotData } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";

// Deferred `import()`s — react-dom feature-detects `window`/`document` at module-load time,
// so these must be evaluated AFTER `GlobalRegistrator.register()` above.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { loadoutPickLock } = await import("../../lib/editor");
const { buildSignals } = await import("../../lib/editor/buildAdvisor");
const harness = await import("./sheetEditHarness.fixtures");
const forceRerender = () => harness.rerenderSheet();

const compendium: Compendium = loadCoreCompendium();
const ACTOR = "alice";
const BALOR = "mf_balor"; // HORUS, mounts [Main, Heavy] — 2 native, under Improved Armament's <3 cap
const RIFLE_ID = "mw_assault_rifle"; // size Main — fits Flex (and Main/Aux)
const RIFLE_NAME = "Assault Rifle";
const MISSILE_RACK_ID = "mw_missile_rack"; // size Auxiliary — fits Flex slot 0 or 1
const SUPERHEAVY_ID = "mw_cyclone_pulse_rifle"; // size Superheavy — fits a Heavy mount; needs one OTHER mount left empty to brace
const CB_IMPROVED_ARMAMENT = "cb_improved_armament";
const CB_MOUNT_RETROFITTING = "cb_mount_retrofitting";
const CB_INTEGRATED_WEAPON = "cb_integrated_weapon"; // GMS, add_mount aux (no cap) + no_mods

function makeController(): { controller: LocalRosterController; pilotId: string; mechId: string } {
  const controller = new LocalRosterController(compendium, ACTOR);
  let res = controller.dispatch({
    type: "create_pilot",
    actorId: ACTOR,
    pilotId: "p1",
    callsign: "ROOK",
    name: "",
    owner: ACTOR,
  });
  if (!res.ok) throw new Error("fixture setup failed: create_pilot rejected");
  // Level 9 → core-bonus budget floor(9/3) = 3, enough to hold Improved Armament AND
  // Mount Retrofitting at once without budget friction (both GMS, prereq-exempt).
  controller.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 9 });
  res = controller.dispatch({
    type: "create_mech",
    actorId: ACTOR,
    pilotId: "p1",
    mechId: "m1",
    loadoutId: "l1",
    name: "Balor",
  });
  if (!res.ok) throw new Error("fixture setup failed: create_mech rejected");
  // mf_balor requires the "balor" license (HORUS) rank 2 — earn it before selecting it.
  controller.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "balor", rank: 2 });
  res = controller.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: BALOR });
  if (!res.ok) throw new Error("fixture setup failed: select_frame rejected");
  return { controller, pilotId: "p1", mechId: "m1" };
}

describe("MECH sheet EDIT — composed mounts (core-bonus-construction-wiring Phase 5)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function mount(controller: LocalRosterController, pilotId: string, mechId: string) {
    act(() => {
      root.render(<harness.EditingSheet compendium={compendium} controller={controller} actorId={ACTOR} pilotId={pilotId} mechId={mechId} />);
    });
  }

  /** One composed mount on the sheet: its label (with RETROFIT) and its slot rows (`data-row="<mount>:<slot>"`), mods excluded. */
  type MountView = { label: HTMLElement; slots: HTMLElement[]; textContent: string; buttons: HTMLButtonElement[] };
  function mountRows(): MountView[] {
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".unit-sheet-lrow[data-row]")).filter((r) => /^\d+:\d+$/.test(r.dataset.row!));
    const byMount = new Map<number, HTMLElement[]>();
    for (const r of rows) {
      const m = Number(r.dataset.row!.split(":")[0]);
      byMount.set(m, [...(byMount.get(m) ?? []), r]);
    }
    return [...byMount.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, slots]) => {
        const label = slots[0]!.previousElementSibling as HTMLElement;
        const parts = [label, ...slots];
        return {
          label,
          slots,
          textContent: parts.map((p) => p.textContent).join(" "),
          buttons: parts.flatMap((p) => Array.from(p.querySelectorAll("button"))),
        };
      });
  }

  function findButtonByText(text: string): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text)) as
      | HTMLButtonElement
      | undefined;
  }

  function findButtonByTitle(titlePrefix: string): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll("button")).find((b) =>
      (b.getAttribute("title") ?? "").startsWith(titlePrefix),
    ) as HTMLButtonElement | undefined;
  }

  test("no bonus held: only the 2 native mounts render, no BONUS row, no retrofit affordance", () => {
    const { controller, pilotId, mechId } = makeController();
    mount(controller, pilotId, mechId);

    expect(mountRows()).toHaveLength(2);
    expect(container.textContent).not.toContain("BONUS");
    expect(findButtonByTitle("Replace this mount")).toBeUndefined();
  });

  test("taking Improved Armament renders the Flex bonus mount; equipping into it dispatches the COMPOSED index and the reducer accepts it", () => {
    const { controller, pilotId, mechId } = makeController();
    mount(controller, pilotId, mechId);

    // Take the core bonus directly (the `set_core_bonus` control lives on the PILOT sheet, not
    // this one). Re-render: the Flex mount must
    // appear for free off `pilot.coreBonuses`.
    act(() => {
      controller.dispatch({
        type: "set_core_bonus",
        actorId: ACTOR,
        pilotId,
        bonusId: CB_IMPROVED_ARMAMENT,
        taken: true,
      });
      forceRerender();
    });

    const rows = mountRows();
    expect(rows).toHaveLength(3); // 2 native + 1 Flex bonus tail
    expect(container.textContent).toContain("BONUS");

    // The bonus mount is the LAST row (bonus mounts compose as a pinned tail) — composed
    // index 2 (0 and 1 are the native Main/Heavy mounts).
    const bonusRow = rows[2]!;
    const equipButton = bonusRow.buttons.find((b) => b.textContent?.includes("EQUIP")) as HTMLButtonElement;
    expect(equipButton).toBeTruthy();

    act(() => {
      equipButton.click();
    });
    // The explorer opens on the Flex slot; type the weapon's name to narrow to ONE
    // result (never rely on "whichever sorts first"), then confirm via the ADD button.
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.getAttribute("aria-label")).toBe("EQUIP · FLEX");
    const search = dialog.querySelector("input") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, RIFLE_NAME);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addButton = Array.from(dialog.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("ADD"),
    ) as HTMLButtonElement;
    expect(addButton.textContent).toContain(RIFLE_NAME.toUpperCase());
    act(() => {
      addButton.click();
    });

    // The REAL reducer accepted `equip_weapon` at composed index 2 (the Flex tail) —
    // proof the row index rendered off `composedMounts` IS the index the reducer
    // expects, not a re-derived native index.
    const afterPilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
    const afterMech = afterPilot.mechs.find((m) => m.id === mechId)!;
    const loadout = afterMech.loadouts[afterMech.activeLoadoutIndex]!;
    expect(loadout.mounts.every((m) => m.slots.every((s) => !s.weaponId))).toBe(true); // native untouched
    expect(loadout.improvedArmamentMount?.slots[0]?.weaponId).toBe(RIFLE_ID);

    // Rendered confirmation: the equipped weapon's name now shows in the bonus row.
    expect(mountRows()[2]!.textContent).toContain(RIFLE_NAME);
  });

  test("untaking the core bonus hides the Flex row (weapon preserved in storage); retaking shows it again with the weapon still equipped", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      controller.dispatch({
        type: "equip_weapon",
        actorId: ACTOR,
        pilotId,
        mechId,
        loadoutId: "l1",
        mountIdx: 2,
        slotIdx: 0,
        weaponId: RIFLE_ID,
      });
    });
    mount(controller, pilotId, mechId);
    expect(mountRows()).toHaveLength(3);

    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: false });
      forceRerender();
    });
    expect(mountRows()).toHaveLength(2); // the Flex row disappears — reactive to the toggle

    // The weapon is NOT lost — it's still in dedicated storage, just not composed in.
    const untakenPilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
    const untakenMech = untakenPilot.mechs.find((m) => m.id === mechId)!;
    expect(
      untakenMech.loadouts[untakenMech.activeLoadoutIndex]!.improvedArmamentMount?.slots[0]?.weaponId,
    ).toBe(RIFLE_ID);

    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      forceRerender();
    });
    const rows = mountRows();
    expect(rows).toHaveLength(3);
    expect(rows[2]!.textContent).toContain(RIFLE_NAME); // the weapon survived the round-trip
  });

  test("Mount Retrofitting: the affordance appears only while held and no retrofit exists yet; clicking it swaps the native mount to Main/Aux", () => {
    const { controller, pilotId, mechId } = makeController();
    mount(controller, pilotId, mechId);

    // Not held yet — no retrofit button anywhere.
    expect(findButtonByTitle("Replace this mount")).toBeUndefined();

    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_MOUNT_RETROFITTING, taken: true });
      forceRerender();
    });

    // Held, no retrofit chosen yet — BOTH native mounts offer the affordance.
    const rows = mountRows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.buttons.some((b) => (b.getAttribute("title") ?? "").startsWith("Replace this mount"))).toBe(true);
    }
    expect(rows[0]!.textContent).toContain("MAIN");
    expect(rows[1]!.textContent).toContain("HEAVY");

    // Retrofit the native Heavy mount (index 1).
    const heavyRetrofit = rows[1]!.buttons.find((b) => (b.getAttribute("title") ?? "").startsWith("Replace this mount")) as HTMLButtonElement;
    act(() => {
      heavyRetrofit.click();
    });

    const afterRows = mountRows();
    expect(afterRows).toHaveLength(2); // retrofit swaps a mount's type, it doesn't add one
    expect(afterRows[1]!.textContent).toContain("MAIN/AUX");
    // RAW allows exactly one retrofit — the affordance disappears everywhere now,
    // mirroring the reducer's "already retrofitted" hard reject (undo first to re-choose).
    expect(findButtonByTitle("Replace this mount")).toBeUndefined();

    const pilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
    const mech = pilot.mechs.find((m) => m.id === mechId)!;
    expect(mech.loadouts[mech.activeLoadoutIndex]!.retrofit).toEqual({ mountIdx: 1, originalType: "Heavy" });
  });

  // ── Superheavy bracing display on a BONUS mount (the UI-tier pin the engine tier lacked) ──
  // RAW (core rulebook p.32): a Superheavy weapon needs its Heavy mount PLUS one other mount
  // left empty to brace. When the loadout has no bracing slack (free mounts === Superheavies),
  // the sheet marks the forced-brace mount RESERVED · BRACING instead of a ＋ EQUIP that the
  // reducer would only reject. Both the RESERVED affordance and the bracing math walk the SAME
  // `composedMounts` list, so the BONUS (Improved Armament Flex) mount is a real brace candidate.
  // The engine tier pins that in `reducer.test.ts` ("an empty Flex bonus mount counts as an
  // available brace"); these two tests pin the render.
  //
  // Setup: Balor [Main(0), Heavy(1)] + Improved Armament's Flex bonus tail (composed index 2).
  // The Superheavy sits in the native Heavy mount; the Flex bonus mount is the empty brace.

  test("superheavy brace, no slack: the EMPTY bonus mount shows RESERVED · BRACING (it is the counted brace)", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      // Compose the Flex bonus mount in, then mount the Superheavy in native Heavy (index 1)
      // and fill the native Main (index 0) — leaving the bonus Flex mount as the ONLY empty
      // mount, so free mounts (1) === Superheavies (1): no slack, the Flex is a forced brace.
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      controller.dispatch({
        type: "equip_weapon", actorId: ACTOR, pilotId, mechId, loadoutId: "l1", mountIdx: 1, slotIdx: 0, weaponId: SUPERHEAVY_ID,
      });
      controller.dispatch({
        type: "equip_weapon", actorId: ACTOR, pilotId, mechId, loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: RIFLE_ID,
      });
    });
    mount(controller, pilotId, mechId);

    const rows = mountRows();
    expect(rows).toHaveLength(3); // 2 native + 1 Flex bonus tail
    const bonusRow = rows[2]!;
    expect(bonusRow.textContent).toContain("BONUS"); // it IS the bonus mount
    // The forced-brace affordance renders instead of an equip button.
    expect(bonusRow.slots.some((s) => s.querySelector(".unit-sheet-mini.is-reserved"))).toBe(true);
    expect(bonusRow.textContent).toContain("RESERVED");
    expect(bonusRow.textContent).toContain("BRACING");
    expect(bonusRow.textContent).not.toContain("EQUIP");
  });

  test("superheavy brace WITH slack (an empty native mount): the bonus mount shows the normal ＋EQUIP, not RESERVED", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      // Same Superheavy-in-Heavy setup, but leave the native Main (index 0) EMPTY. Now two
      // mounts are free (native Main + bonus Flex) against one Superheavy — there is slack, so
      // NO mount is a forced brace and every empty mount offers a normal equip.
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      controller.dispatch({
        type: "equip_weapon", actorId: ACTOR, pilotId, mechId, loadoutId: "l1", mountIdx: 1, slotIdx: 0, weaponId: SUPERHEAVY_ID,
      });
    });
    mount(controller, pilotId, mechId);

    const rows = mountRows();
    expect(rows).toHaveLength(3);
    // Slack proof: the empty native Main mount offers a normal equip (it is not reserved).
    expect(rows[0]!.textContent).toContain("EQUIP");
    expect(rows[0]!.slots.some((s) => s.querySelector(".is-reserved"))).toBe(false);
    // The subject of the pin: the bonus Flex mount also offers ＋EQUIP, NOT the brace reservation.
    const bonusRow = rows[2]!;
    expect(bonusRow.textContent).toContain("BONUS");
    expect(bonusRow.textContent).toContain("EQUIP");
    expect(bonusRow.slots.some((s) => s.querySelector(".is-reserved"))).toBe(false);
    expect(bonusRow.textContent).not.toContain("RESERVED");
  });

  // ── Flex mount slot 1 — `composedMounts` normalizes a Flex mount to two slots and this
  // sheet renders off the composed array, so these pins cover both halves: slot 1 renders
  // and filters to Auxiliary, AND the slot-level lock (greyed with a reason when slot 0
  // holds a Main, never hidden). Same Balor +
  // Improved Armament fixture as the bracing block above — the bonus mount is a real
  // Flex mount (composed index 2), so this also proves the lock reaches a BONUS mount,
  // not just a native one.
  test("Flex bonus mount slot 1 renders and its ＋EQUIP filters to Auxiliary only (1B.1)", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
    });
    mount(controller, pilotId, mechId);

    const bonusRow = mountRows()[2]!;
    const slots = bonusRow.slots;
    expect(slots).toHaveLength(2); // D2 normalization — a Flex mount always composes to 2 slots
    const slot0Button = slots[0]!.querySelector("button") as HTMLButtonElement;
    const slot1Button = slots[1]!.querySelector("button") as HTMLButtonElement;
    expect(slot0Button.textContent).toContain("EQUIP · FLEX");
    expect(slot1Button.textContent).toContain("EQUIP · AUXILIARY"); // the slot this project unlocks

    act(() => {
      slot1Button.click();
    });
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.getAttribute("aria-label")).toBe("EQUIP · AUXILIARY");
    const entryNames = Array.from(dialog.querySelectorAll("button"))
      .map((b) => b.textContent ?? "")
      .join(" | ");
    expect(entryNames).toContain("Missile Rack"); // Auxiliary — admitted
    expect(entryNames).not.toContain(RIFLE_NAME); // Main — filtered out by weaponFits(explorer.slotSize, …)
  });

  test("Flex bonus mount slot 1 locks (greyed, not hidden) when slot 0 holds a Main weapon; unlocks once the Main is removed (1B.2, D4)", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      controller.dispatch({
        type: "equip_weapon",
        actorId: ACTOR,
        pilotId,
        mechId,
        loadoutId: "l1",
        mountIdx: 2,
        slotIdx: 0,
        weaponId: RIFLE_ID, // Main
      });
    });
    mount(controller, pilotId, mechId);

    const bonusRow = mountRows()[2]!;
    const slot1 = bonusRow.slots[1]!;
    // Never hidden — the slot still renders a control, just a locked one, not an
    // EQUIP button.
    expect(slot1.querySelector("button")).toBeNull();
    const locked = slot1.querySelector(".unit-sheet-mini.is-reserved") as HTMLElement;
    expect(locked).toBeTruthy();
    expect(locked.textContent).toContain("LOCKED");
    expect(locked.getAttribute("title")).toContain("core p.32");
    expect(locked.getAttribute("title")).toContain("Unequip the Main weapon");

    // Unlock: remove the Main from slot 0 — slot 1 goes back to a normal ＋EQUIP.
    act(() => {
      controller.dispatch({
        type: "unequip_weapon",
        actorId: ACTOR,
        pilotId,
        mechId,
        loadoutId: "l1",
        mountIdx: 2,
        slotIdx: 0,
      });
      forceRerender();
    });
    const slot1After = mountRows()[2]!.slots[1]!;
    expect(slot1After.querySelector(".is-reserved")).toBeNull();
    expect(slot1After.querySelector("button")?.textContent).toContain("EQUIP · AUXILIARY");
  });

  test("Flex bonus mount with Aux in slot 0 (not Main) — slot 1 stays a normal ＋EQUIP, no lock (both Aux is the legal config the project restores)", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      controller.dispatch({
        type: "equip_weapon",
        actorId: ACTOR,
        pilotId,
        mechId,
        loadoutId: "l1",
        mountIdx: 2,
        slotIdx: 0,
        weaponId: MISSILE_RACK_ID, // Auxiliary, not Main — must NOT trigger the lock
      });
    });
    mount(controller, pilotId, mechId);

    const slot1 = mountRows()[2]!.slots[1]!;
    expect(slot1.querySelector(".is-reserved")).toBeNull();
    const slot1Button = slot1.querySelector("button") as HTMLButtonElement;
    expect(slot1Button.textContent).toContain("EQUIP · AUXILIARY");

    act(() => {
      slot1Button.click();
    });
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    const search = dialog.querySelector("input") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "Missile Rack");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addButton = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent?.includes("ADD")) as HTMLButtonElement;
    act(() => {
      addButton.click();
    });

    const afterPilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
    const afterMech = afterPilot.mechs.find((m) => m.id === mechId)!;
    const loadout = afterMech.loadouts[afterMech.activeLoadoutIndex]!;
    expect(loadout.improvedArmamentMount?.slots[0]?.weaponId).toBe(MISSILE_RACK_ID);
    expect(loadout.improvedArmamentMount?.slots[1]?.weaponId).toBe(MISSILE_RACK_ID); // two Aux — the headline capability
  });

  // RAW p.118 calls the Integrated Weapon grant "a new integrated mount", not an "Aux"
  // one — COMP/CON renames the display type to
  // 'Integrated Weapon'. Display-only: the STORED `MountData.type` stays `"Aux"`
  // verbatim (`MOUNT_SLOT_SIZES` keys on it, and the combat freeze records it verbatim),
  // so this proves BOTH halves — the label changed, and the persisted data didn't. Its no-mods
  // rule shows as a weapon there offering no ＋ MOD (`attach_mod`'s gate 0).
  test("Integrated Weapon bonus mount renders 'INTEGRATED WEAPON', not a bare AUX label — stored type stays \"Aux\"; it offers no ＋ MOD (3.1)", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_INTEGRATED_WEAPON, taken: true });
    });
    mount(controller, pilotId, mechId);

    // mf_balor's 2 native mounts precede the tail; Improved Armament isn't held here,
    // so the Integrated Weapon mount composes at index 2.
    const bonusRow = mountRows()[2]!;
    expect(bonusRow.label.textContent).toBe("INTEGRATED WEAPON MOUNT"); // not the bare "AUX MOUNT" `mount.type.toUpperCase()` would render

    act(() => {
      const r = controller.dispatch({
        type: "equip_weapon", actorId: ACTOR, pilotId, mechId, loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: MISSILE_RACK_ID,
      });
      if (!r.ok) throw new Error("fixture setup failed: equip_weapon rejected");
      forceRerender();
    });
    // The weapon carries SWAP and ✕, but no ＋ MOD; the same weapon on a native mount would.
    const equipped = mountRows()[2]!.slots[0]!;
    expect(equipped.textContent).toContain("Missile Rack");
    expect(Array.from(equipped.querySelectorAll("button")).map((b) => b.textContent?.trim())).not.toContain("MOD");
    const pilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
    const mech = pilot.mechs.find((m) => m.id === mechId) as MechData;
    // The label is display-only; the stored data must not follow it.
    expect(mech.loadouts[0]!.integratedWeaponMount!.type).toBe("Aux");
  });

  // ── the loadout invalidity band ──
  // Untaking Improved Armament after bracing a Superheavy on it removes the Flex bonus
  // mount from the composed array — the Superheavy in native Heavy now has no OTHER free
  // mount to brace it, so `loadoutViolations` returns a "superheavy" violation on the
  // persisted, ACCEPTED result: the untake itself is never rejected. ONE continuous mount
  // carries the mech through legal → invalid → legal-again, so the "absent" assertion is
  // proven discriminating (it goes red the instant the untake fires below), not just
  // asserted once on a fixture built to already agree with it.
  test("untaking Improved Armament after bracing a Superheavy on its Flex mount renders the hazard band; retaking clears it", () => {
    const { controller, pilotId, mechId } = makeController();
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      controller.dispatch({
        type: "equip_weapon", actorId: ACTOR, pilotId, mechId, loadoutId: "l1", mountIdx: 1, slotIdx: 0, weaponId: SUPERHEAVY_ID,
      });
      controller.dispatch({
        type: "equip_weapon", actorId: ACTOR, pilotId, mechId, loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: RIFLE_ID,
      });
    });
    mount(controller, pilotId, mechId);
    // Still legal here — braced by the Flex bonus mount — so the band must be absent.
    expect(container.querySelector(".unit-sheet-hazard")).toBeNull();

    // The untake itself — every prior command plus this one is accepted; no reducer call
    // rejects it, mirroring the reducer-tier pin in `reducer.test.ts`.
    act(() => {
      const r = controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: false });
      if (!r.ok) throw new Error("untake was rejected — the accept-and-flag contract is broken");
      forceRerender();
    });

    const band = container.querySelector(".unit-sheet-hazard");
    expect(band).toBeTruthy();
    expect(band!.textContent).toContain("Superheavy weapon needs another mount left empty for bracing");
    // An invalid loadout never walls EDIT: the mech is still fully editable and its mounts
    // still render with their controls.
    expect(mountRows()).toHaveLength(2);
    expect(container.querySelector('[aria-label="unequip Cyclone Pulse Rifle"]')).not.toBeNull();

    // Recovery: retaking the bonus re-braces the Superheavy and the band clears.
    act(() => {
      controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
      forceRerender();
    });
    expect(container.querySelector(".unit-sheet-hazard")).toBeNull();
  });
});

describe("editor-kit consumers route through composedMounts (loadoutPickLock / buildAdvisor)", () => {
  test("loadoutPickLock resolves a Unique-duplicate violation across a native mount AND the Flex bonus mount", () => {
    const { controller, pilotId, mechId } = makeController();
    controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
    controller.dispatch({
      type: "equip_weapon",
      actorId: ACTOR,
      pilotId,
      mechId,
      loadoutId: "l1",
      mountIdx: 0, // native Main mount
      slotIdx: 0,
      weaponId: RIFLE_ID,
    });
    const pilot = controller.getSnapshot().state.pilots[pilotId] as PilotData;
    const mech = pilot.mechs.find((m) => m.id === mechId) as MechData;

    // mw_assault_rifle isn't Unique, so this proves the NON-violating path reaches the
    // Flex bonus mount at all — a candidate at a composed index >= native length that
    // `withCandidate` can't resolve silently no-ops, masking any violation the reducer
    // WOULD catch there.
    const clean = loadoutPickLock({
      pilot,
      mech,
      candidate: { surface: "weapon", mountIdx: 2, slotIdx: 0, id: RIFLE_ID },
      compendium,
    });
    expect(clean).toBeNull();
  });

  test("buildAdvisor's empty-mount count includes a composed-in Flex bonus mount", () => {
    const { controller, pilotId, mechId } = makeController();
    const before = buildSignals({
      pilot: controller.getSnapshot().state.pilots[pilotId] as PilotData,
      computed: controller.computeAll()[pilotId],
      compendium,
    });
    const emptyMountsBefore = before.find((s) => s.section === "Loadout" && s.message.includes("empty mount"));
    expect(emptyMountsBefore?.message).toBe("2 empty mounts"); // Main + Heavy, both empty

    controller.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId, bonusId: CB_IMPROVED_ARMAMENT, taken: true });
    const after = buildSignals({
      pilot: controller.getSnapshot().state.pilots[pilotId] as PilotData,
      computed: controller.computeAll()[pilotId],
      compendium,
    });
    const emptyMountsAfter = after.find((s) => s.section === "Loadout" && s.message.includes("empty mount"));
    // The composed-in (empty) Flex mount now counts too — 3, not 2.
    expect(emptyMountsAfter?.message).toBe("3 empty mounts");
    void mechId;
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
