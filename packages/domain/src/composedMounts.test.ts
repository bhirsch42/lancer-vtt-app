/**
 * `composedMounts` — pure unit tests + the pinned deterministic-order test.
 *
 * Fixtures build a real pilot through the reducer (so `coreBonuses`/`level` come
 * from the real `set_core_bonus`/`set_level` gates, not a hand-typed guess at
 * `PilotData`'s shape) but construct `LoadoutData` mount arrays directly as plain
 * literals — `composedMounts` is pure and independent of the reducer's own
 * frame/mount-selection path, so a hand-built `LoadoutData` exercises the native
 * mount count/cap boundary without needing a specific frame's mount layout.
 */
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { emptyRoster } from "./migrate";
import { applyRoster } from "./reducer";
import { unwrap } from "@lancer-vtt/shared";
import type { RosterCommand, RosterState } from "./index";
import type { LoadoutData, MountData, PilotData } from "./types";
import { composedMounts, composedMountProvenance } from "./composedMounts";

const compendium: Compendium = loadCoreCompendium();
const A = "actor-1";
const CB_IMPROVED_ARMAMENT = "cb_improved_armament"; // GMS, add_mount flex, max 3
const CB_INTEGRATED_WEAPON = "cb_integrated_weapon"; // GMS, add_mount aux (no cap), no_mods
const CB_MOUNT_RETROFITTING = "cb_mount_retrofitting"; // GMS, player CHOICE — no lancer-data bonuses row

/** Apply a sequence of commands; return the final state. */
function run(state: RosterState, cmds: RosterCommand[]): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd, { compendium })).state;
  return s;
}

/** A real pilot (via the reducer) at a level with enough core-bonus budget, optionally holding Improved Armament and/or Integrated Weapon. */
function pilotWith(opts: { improvedArmament?: boolean; integratedWeapon?: boolean }): PilotData {
  const cmds: RosterCommand[] = [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
    { type: "set_level", actorId: A, pilotId: "PID", level: 6 }, // budget 2 — covers both bonuses
  ];
  if (opts.improvedArmament) {
    cmds.push({ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true });
  }
  if (opts.integratedWeapon) {
    cmds.push({ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true });
  }
  const s = run(emptyRoster(), cmds);
  return s.pilots.PID!;
}

/** A plain-literal loadout with `n` native mounts (Main/Aux, single-slot each), no bonus mount stored. */
function nativeMountLoadout(n: number): LoadoutData {
  const mounts: MountData[] = [];
  for (let i = 0; i < n; i++) mounts.push({ type: "Main", slots: [{ weaponId: null }] });
  return { id: "LID", name: "Loadout", mounts };
}

describe("composedMounts — Improved Armament (Phase 2 session A)", () => {
  test("bonus present, native mounts under the cap (<3): the Flex mount is composed in", () => {
    const pilot = pilotWith({ improvedArmament: true });
    const loadout = nativeMountLoadout(2);
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed.length).toBe(3);
    expect(composed[2]!.type).toBe("Flex");
  });

  test("bonus present, but native mounts already at the cap (3): the Flex mount is excluded", () => {
    const pilot = pilotWith({ improvedArmament: true });
    const loadout = nativeMountLoadout(3);
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed.length).toBe(3);
    expect(composed.some((m) => m.type === "Flex")).toBe(false);
  });

  test("bonus absent: the Flex mount is excluded regardless of native mount count", () => {
    const pilot = pilotWith({ improvedArmament: false });
    const loadout = nativeMountLoadout(1);
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed.length).toBe(1);
    expect(composed.some((m) => m.type === "Flex")).toBe(false);
  });

  test("a stored improvedArmamentMount (a prior equip) is reused verbatim, not re-synthesized empty", () => {
    const pilot = pilotWith({ improvedArmament: true });
    const loadout: LoadoutData = {
      ...nativeMountLoadout(1),
      improvedArmamentMount: { type: "Flex", slots: [{ weaponId: "mw_assault_rifle" }] },
    };
    const composed = composedMounts(loadout, pilot, compendium);
    // "Reused verbatim" means "the stored weapon is kept, and the slot COUNT is
    // normalized against the current table" — a 1-slot stored Flex is padded to 2,
    // never re-synthesized empty. See the slot-count normalization describe block
    // below for the dedicated pad/no-truncate pins.
    expect(composed[1]).toEqual({
      type: "Flex",
      slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: null }],
    });
  });

  test("native mounts keep their exact indices — the stable index prefix", () => {
    const pilot = pilotWith({ improvedArmament: true });
    const loadout = nativeMountLoadout(2);
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[0]).toEqual(loadout.mounts[0]!);
    expect(composed[1]).toEqual(loadout.mounts[1]!);
  });
});

describe("composedMounts — Integrated Weapon (Phase 3)", () => {
  test("bonus present: an Aux mount is composed in, NO cap (unlike Improved Armament's <3)", () => {
    const pilot = pilotWith({ integratedWeapon: true });
    const loadout = nativeMountLoadout(3); // AT the Improved-Armament <3 cap — irrelevant here
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed.length).toBe(4);
    expect(composed[3]!.type).toBe("Aux");
  });

  test("bonus absent: no Aux mount is composed in", () => {
    const pilot = pilotWith({});
    const loadout = nativeMountLoadout(1);
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed.length).toBe(1);
    expect(composed.some((m) => m.type === "Aux")).toBe(false);
  });

  test("a stored integratedWeaponMount (a prior equip) is reused verbatim, not re-synthesized empty", () => {
    const pilot = pilotWith({ integratedWeapon: true });
    const loadout: LoadoutData = {
      ...nativeMountLoadout(0),
      integratedWeaponMount: { type: "Aux", slots: [{ weaponId: "mw_missile_rack" }] },
    };
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[0]).toEqual({ type: "Aux", slots: [{ weaponId: "mw_missile_rack" }] });
  });

  test("both bonuses held: composed order is native, then Flex, then Aux (Improved Armament before Integrated Weapon)", () => {
    const pilot = pilotWith({ improvedArmament: true, integratedWeapon: true });
    const loadout = nativeMountLoadout(1);
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed.map((m) => m.type)).toEqual(["Main", "Flex", "Aux"]);
  });
});

describe("composedMounts — pinned deterministic composed order (decisions/0107)", () => {
  test("native-first stable prefix, then Improved Armament, then Integrated Weapon tail — pinned", () => {
    const pilot = pilotWith({ improvedArmament: true, integratedWeapon: true });
    const loadout = nativeMountLoadout(2);
    const composed = composedMounts(loadout, pilot, compendium);
    // Order is load-bearing: every saved `mountIdx` addressing a native mount must
    // stay valid regardless of whether a core bonus is later taken/untaken, so the
    // native prefix must appear FIRST, unmodified, followed by the bonus tail in
    // its own pinned order (Improved Armament, then Integrated Weapon).
    expect(composed.map((m) => m.type)).toEqual(["Main", "Main", "Flex", "Aux"]);
  });
});

describe("composedMounts — retrofit-in-place (Phase 4, decisions/0107 D3)", () => {
  /** A real pilot (via the reducer) holding ONLY Mount Retrofitting. */
  function pilotWithRetrofitting(): PilotData {
    const s = run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 }, // budget floor(3/3) = 1
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
    ]);
    return s.pilots.PID!;
  }

  /** Two native mounts (Main, Heavy); mount 1 (Heavy) is the retrofit target. */
  const heavyMountLoadout: LoadoutData = {
    id: "LID",
    name: "Loadout",
    mounts: [
      { type: "Main", slots: [{ weaponId: null }] },
      { type: "Heavy", slots: [{ weaponId: null }] },
    ],
    retrofit: { mountIdx: 1, originalType: "Heavy" },
  };

  test("bonus held: the named native mount presents as Main/Aux; the other native mount is untouched", () => {
    const pilot = pilotWithRetrofitting();
    const composed = composedMounts(heavyMountLoadout, pilot, compendium);
    expect(composed.map((m) => m.type)).toEqual(["Main", "Main/Aux"]);
  });

  test("bonus NOT held: the mount reverts to its stored original type (no separate revert command)", () => {
    const pilot = pilotWith({}); // no core bonuses at all
    const composed = composedMounts(heavyMountLoadout, pilot, compendium);
    expect(composed.map((m) => m.type)).toEqual(["Main", "Heavy"]);
  });

  test("a mount NOT named by loadout.retrofit is never swapped, even with the bonus held", () => {
    const pilot = pilotWithRetrofitting();
    const retrofitsOther: LoadoutData = {
      ...heavyMountLoadout,
      retrofit: { mountIdx: 0, originalType: "Main" }, // names mount 0, not the Heavy mount 1
    };
    const composed = composedMounts(retrofitsOther, pilot, compendium);
    // Mount 0 (named) swaps; mount 1 (the Heavy mount, NOT named this time) stays Heavy.
    expect(composed.map((m) => m.type)).toEqual(["Main/Aux", "Heavy"]);
  });

  test("no loadout.retrofit at all: no swap regardless of the bonus", () => {
    const pilot = pilotWithRetrofitting();
    const noRetrofit = nativeMountLoadout(2);
    const composed = composedMounts(noRetrofit, pilot, compendium);
    expect(composed.map((m) => m.type)).toEqual(["Main", "Main"]);
  });

  test("only the `type` swaps — slots are presented exactly as stored (reshaping happens at `retrofit_mount` time, in reducer.ts)", () => {
    const pilot = pilotWithRetrofitting();
    const withWeapon: LoadoutData = {
      ...heavyMountLoadout,
      mounts: [
        heavyMountLoadout.mounts[0]!,
        { type: "Heavy", slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: null }] },
      ],
    };
    const composed = composedMounts(withWeapon, pilot, compendium);
    expect(composed[1]).toEqual({
      type: "Main/Aux",
      slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: null }],
    });
  });
});

describe("composedMountProvenance (Phase 3) — the shared tail-index → storage-field/noMods mapping", () => {
  test("native indices are null; the Flex tail carries improvedArmamentMount provenance with noMods:false", () => {
    const pilot = pilotWith({ improvedArmament: true });
    const loadout = nativeMountLoadout(2);
    const provenance = composedMountProvenance(loadout, pilot, compendium);
    expect(provenance).toEqual([
      null,
      null,
      { storageField: "improvedArmamentMount", bonusId: CB_IMPROVED_ARMAMENT, noMods: false },
    ]);
  });

  test("the Integrated Weapon tail carries integratedWeaponMount provenance with noMods:true", () => {
    const pilot = pilotWith({ integratedWeapon: true });
    const loadout = nativeMountLoadout(1);
    const provenance = composedMountProvenance(loadout, pilot, compendium);
    expect(provenance).toEqual([
      null,
      { storageField: "integratedWeaponMount", bonusId: CB_INTEGRATED_WEAPON, noMods: true },
    ]);
  });

  test("both bonuses held: provenance is parallel to composedMounts — same length, same tail order", () => {
    const pilot = pilotWith({ improvedArmament: true, integratedWeapon: true });
    const loadout = nativeMountLoadout(1);
    const composed = composedMounts(loadout, pilot, compendium);
    const provenance = composedMountProvenance(loadout, pilot, compendium);
    expect(provenance.length).toBe(composed.length);
    expect(provenance).toEqual([
      null,
      { storageField: "improvedArmamentMount", bonusId: CB_IMPROVED_ARMAMENT, noMods: false },
      { storageField: "integratedWeaponMount", bonusId: CB_INTEGRATED_WEAPON, noMods: true },
    ]);
  });

  test("a retrofitted native mount's provenance stays null (Phase 4) — retrofit is a type swap in place, not a bonus-mount tail entry", () => {
    const pilot = run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
    ]).pilots.PID!;
    const loadout: LoadoutData = {
      ...nativeMountLoadout(2),
      retrofit: { mountIdx: 1, originalType: "Main" },
    };
    const provenance = composedMountProvenance(loadout, pilot, compendium);
    expect(provenance).toEqual([null, null]);
  });
});

describe("composedMounts — D2 slot-count normalization (mount-model-fidelity Phase 1A)", () => {
  test("a stored 1-slot Flex mount (pre-fidelity-fix data) is padded to 2 slots — D2's normalization reaching REAL stored data, not just the table", () => {
    const pilot = pilotWith({});
    const loadout: LoadoutData = {
      ...nativeMountLoadout(0),
      mounts: [{ type: "Flex", slots: [{ weaponId: "mw_assault_rifle" }] }],
    };
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[0]).toEqual({
      type: "Flex",
      slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: null }],
    });
  });

  test("a stored 2-slot Flex mount (built after the fix) is passed through untouched", () => {
    const pilot = pilotWith({});
    const loadout: LoadoutData = {
      ...nativeMountLoadout(0),
      mounts: [{ type: "Flex", slots: [{ weaponId: null }, { weaponId: "mw_missile_rack" }] }],
    };
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[0]!.slots).toEqual([{ weaponId: null }, { weaponId: "mw_missile_rack" }]);
  });

  test("D2 no-truncate: a stored array LONGER than the table calls for is never shortened (would silently delete a weapon)", () => {
    const pilot = pilotWith({});
    const loadout: LoadoutData = {
      ...nativeMountLoadout(0),
      // "Main" only calls for 1 slot; this one is stored with 2 — must survive whole.
      mounts: [
        { type: "Main", slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: "mw_missile_rack" }] },
      ],
    };
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[0]!.slots).toEqual([
      { weaponId: "mw_assault_rifle" },
      { weaponId: "mw_missile_rack" },
    ]);
  });

  test("F2: the bonus-mount TAIL is normalized too, not just the native map — a stored 1-slot improvedArmamentMount is padded", () => {
    const pilot = pilotWith({ improvedArmament: true });
    const loadout: LoadoutData = {
      ...nativeMountLoadout(1),
      improvedArmamentMount: { type: "Flex", slots: [{ weaponId: "mw_assault_rifle" }] },
    };
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[1]).toEqual({
      type: "Flex",
      slots: [{ weaponId: "mw_assault_rifle" }, { weaponId: null }],
    });
  });

  test("an unknown mount type is passed through unchanged (nothing to normalize against)", () => {
    const pilot = pilotWith({});
    const loadout: LoadoutData = {
      ...nativeMountLoadout(0),
      mounts: [{ type: "Not-A-Real-Mount-Type", slots: [{ weaponId: null }] }],
    };
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed[0]).toEqual({ type: "Not-A-Real-Mount-Type", slots: [{ weaponId: null }] });
  });
});
