/**
 * The Overwatch take flow's weapon pick (`projects/overwatch-mid-move.md` 3.2) and the hold banners'
 * decider line (3.3), against the real rendered {@link SkirmishChooser} / {@link MoveHoldBanner} /
 * {@link TablePausedBanner}. The loadout is game night 2026-09-23's Little Red Bus: a Shotgun at
 * Threat 3 and a Charged Blade at Threat 1, watching a hostile Assault.
 *
 * Every greyed-card assertion is paired with the other card in the same mount, so a disabled Blade
 * can only be attributed to the THREAT gate, not to a chooser that disables everything.
 *
 * Mirrors `ordnanceWindow.render.test.tsx`'s happy-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below, and
// `frontend/src/domRealmContainment.pin.test.ts` (the pin that enforces the pair).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import { overwatchTakeWeapon } from "./chooserClassify";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SkirmishChooser } = await import("./SkirmishChooser");
const { MoveHoldBanner } = await import("../MoveHoldBanner");
const { TablePausedBanner } = await import("../TablePausedBanner");

function weapon(w: { id: string; name: string; threat: number } & Partial<WeaponProfile>): WeaponProfile {
  const { id, name, threat, ...extra } = w;
  return { id, name, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: threat }], ...extra };
}
const SHOTGUN = weapon({ id: "shotgun", name: "Shotgun", threat: 3 });
const BLADE = weapon({ id: "charged_blade", name: "Charged Blade", threat: 1 });

function unit(u: { id: string; name: string; side: "pc" | "npc"; weapons: WeaponProfile[]; resources?: Record<string, number> }): Combatant {
  const { id, name, side, weapons, resources } = u;
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, attackBonus: 0, allegiance: side, weapons },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
  };
}

/** Little Red Bus at (0,0) watching an Assault `gap` squares away, on the Assault's turn. */
function table(gap: number, lrbWeapons: WeaponProfile[] = [BLADE, SHOTGUN], resources?: Record<string, number>): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [unit({ id: "lrb", name: "Little Red Bus", side: "pc", weapons: lrbWeapons, ...(resources ? { resources } : {}) }), unit({ id: "assault", name: "Assault", side: "npc", weapons: [] })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "lrb", to: squareCell(0, 0) })).state;
  return unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "assault", to: squareCell(gap, 0) })).state;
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

function mount(node: ReturnType<typeof createElement>): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

/** The Overwatch take arm: `reaction` set, the mover pinned as `fixedTargetId` (what `startOverwatchTake` builds). */
function takeChooser(state: EncounterState, fixedTargetId: string | null = "assault") {
  return createElement(SkirmishChooser, {
    combatant: state.combatants["lrb"]!,
    state,
    aim: { attackerId: "lrb", mode: "skirmish", weaponId: "", profileId: "", accuracy: 0, reaction: true, ...(fixedTargetId ? { fixedTargetId } : {}) },
    setAim: () => {},
    onEndAttack: () => {},
    onFire: () => {},
  } as never);
}

type Card = { name: string; dmg: string; disabled: boolean; title: string };
function cards(): Card[] {
  return [...(host?.querySelectorAll(".skirmish-hud-wpn") ?? [])].map((el) => ({
    name: el.querySelector(".skirmish-hud-wpn-name")?.textContent ?? "",
    dmg: el.querySelector(".skirmish-hud-wpn-dmg")?.textContent ?? "",
    disabled: (el as HTMLButtonElement).disabled,
    title: el.getAttribute("title") ?? "",
  }));
}

describe("the Overwatch take flow's weapon cards (3.2)", () => {
  test("3 away: the Shotgun is listed first and armable; the Charged Blade is greyed with its THREAT reason", () => {
    mount(takeChooser(table(3)));
    const [first, second] = cards();
    expect(first).toMatchObject({ name: "Shotgun", disabled: false, dmg: "1d6 KIN" });
    expect(second).toMatchObject({ name: "Charged Blade", disabled: true, dmg: "OUT OF THREAT", title: "Threat 1, target is 3 away" });
  });

  test("adjacent: both reach, both armable, loadout order kept", () => {
    mount(takeChooser(table(1)));
    expect(cards().map((c) => [c.name, c.disabled])).toEqual([
      ["Charged Blade", false],
      ["Shotgun", false],
    ]);
  });

  test("a manual Overwatch arm with no fixed target greys nothing on threat (no target to measure)", () => {
    mount(takeChooser(table(3), null));
    expect(cards().map((c) => [c.name, c.disabled])).toEqual([
      ["Charged Blade", false],
      ["Shotgun", false],
    ]);
  });

  test("a weapon-state block wins over the THREAT reason (a destroyed Blade reads DESTROYED)", () => {
    mount(takeChooser(table(3, [BLADE, SHOTGUN], { "destroyed:charged_blade": 1 })));
    expect(cards().find((c) => c.name === "Charged Blade")).toMatchObject({ disabled: true, dmg: "DESTROYED" });
    expect(cards().find((c) => c.name === "Shotgun")).toMatchObject({ disabled: false });
  });
});

describe("overwatchTakeWeapon — the preselection startOverwatchTake arms", () => {
  test("the only weapon that reaches is preselected", () => {
    const state = table(3);
    expect(overwatchTakeWeapon({ combatant: state.combatants["lrb"]!, state, targetId: "assault" })).toBe("shotgun");
  });

  test("several reach: nothing is preselected", () => {
    const state = table(1);
    expect(overwatchTakeWeapon({ combatant: state.combatants["lrb"]!, state, targetId: "assault" })).toBe("");
  });

  test("the only reaching weapon is unloaded: nothing is preselected", () => {
    const loading = weapon({ id: "shotgun", name: "Shotgun", threat: 3, loading: true });
    const state = table(3, [BLADE, loading], { "loaded:shotgun": 0 });
    const lrb = state.combatants["lrb"]!;
    // Witness: the fixture really is unloaded (else this is the first test again).
    expect(lrb.base.weapons?.[1]?.loading).toBe(true);
    expect(overwatchTakeWeapon({ combatant: lrb, state, targetId: "assault" })).toBe("");
  });
});

describe("the hold banners name who is deciding and why (3.3)", () => {
  const decider = { deciderName: "Ronin", why: "threatens your start square" };

  test("MoveHoldBanner renders the decider line under the mover's own line", () => {
    mount(createElement(MoveHoldBanner, { pending: { combatantId: "lrb", seq: 1 }, name: "Little Red Bus", decider }));
    expect(host!.querySelector(".combat-reactwait-reason")?.textContent).toContain("Little Red Bus");
    expect(host!.querySelector(".combat-reactwait-decider")?.textContent).toBe("Ronin threatens your start square");
  });

  test("MoveHoldBanner without a decider yet renders no decider line", () => {
    mount(createElement(MoveHoldBanner, { pending: { combatantId: "lrb", seq: 1 }, name: "Little Red Bus", decider: null }));
    expect(host!.querySelector(".combat-reactwait-reason")).not.toBeNull();
    expect(host!.querySelector(".combat-reactwait-decider")).toBeNull();
  });

  test("TablePausedBanner renders the bystander's decider line", () => {
    mount(createElement(TablePausedBanner, { pausedMoverId: "lrb", suppress: false, name: "Little Red Bus", decider: { deciderName: "Ronin", why: "threatens Little Red Bus's start square" } }));
    expect(host!.querySelector(".combat-reactwait-decider")?.textContent).toBe("Ronin threatens Little Red Bus's start square");
  });
});
