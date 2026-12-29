/**
 * Unit tests for the **host-agnostic intent builders** — the action-bar seam COMBAT.app mounts.
 * `./attackIntent` has no `lib/hexMap` / `@lancer-vtt/space` dependency, so the builders compile
 * and run with no map frontend present at all. They are pure wire-packers — the authority
 * resolves; these only advise the wire.
 */
import { describe, expect, test } from "bun:test";
import {
  buildActivateIntent,
  buildAttackIntent,
  buildJockeyMenuIntent,
  buildReloadIntent,
  buildShakeOffIntent,
  weaponProfiles,
  profilePills,
} from "./attackIntent";
import type { WeaponProfile } from "@lancer-vtt/domain";

describe("buildAttackIntent", () => {
  test("a bare attack carries just attacker/target/accuracy 0 (no weapon/profile/choices)", () => {
    expect(buildAttackIntent("a", { kind: "unit", id: "t" })).toEqual({ type: "request_attack", attacker: "a", target: { kind: "unit", id: "t" }, accuracy: 0 });
  });

  test("non-default declarations are included; an empty choices map is dropped", () => {
    expect(buildAttackIntent("a", { kind: "unit", id: "t" }, { weapon: "w", profile: "p", accuracy: 2, choices: {} })).toEqual({
      type: "request_attack",
      attacker: "a",
      target: { kind: "unit", id: "t" },
      accuracy: 2,
      weapon: "w",
      profile: "p",
    });
  });

  test("a non-empty choices map is carried", () => {
    expect(buildAttackIntent("a", { kind: "unit", id: "t" }, { choices: { paint: "red" } }).choices).toEqual({ paint: "red" });
  });

  // `choices` forwarding must be genuinely key-agnostic — the opt-in-rider checkbox surface stamps
  // `optIn:<name>` keys onto `choices` and relies on `buildAttackIntent` carrying them through
  // untouched. A generic key (`paint: "red"`, above) wouldn't catch a prefix-based filter (e.g.
  // "only forward known non-`optIn:` keys"), so the actual prefix shape is pinned here too.
  test("an optIn:-prefixed choices key is carried", () => {
    expect(buildAttackIntent("a", { kind: "unit", id: "t" }, { choices: { "optIn:test_rider": "true" } }).choices).toEqual({ "optIn:test_rider": "true" });
  });

  test("a cell target (the AoE origin) is carried verbatim", () => {
    expect(buildAttackIntent("a", { kind: "cell", cell: { grid: "square", x: 5, y: 3 } }, { weapon: "mortar" })).toEqual({
      type: "request_attack",
      attacker: "a",
      target: { kind: "cell", cell: { grid: "square", x: 5, y: 3 } },
      accuracy: 0,
      weapon: "mortar",
    });
  });

  // `tech` lets a system-granted tech attack (Markerlight, a `route:"attack"` granted row) ride
  // this SAME construction site instead of a second hand-built `request_attack` literal, mirroring
  // `quickTechIntent`'s own `tech_attack` route (`packages/rules/src/encounter/quickTech.ts`).
  test("tech: true is carried onto the wire intent", () => {
    expect(buildAttackIntent("a", { kind: "unit", id: "t" }, { weapon: "ms_markerlight:0", accuracy: 1, tech: true })).toEqual({
      type: "request_attack",
      attacker: "a",
      target: { kind: "unit", id: "t" },
      accuracy: 1,
      weapon: "ms_markerlight:0",
      tech: true,
    });
  });

  test("tech is omitted (not even false) when absent — mirrors the other optional fields", () => {
    const intent = buildAttackIntent("a", { kind: "unit", id: "t" }, { weapon: "w" });
    expect("tech" in intent).toBe(false);
  });
});

describe("buildActivateIntent", () => {
  test("a self-action carries just actor/action", () => {
    expect(buildActivateIntent("a", "act")).toEqual({ type: "request_activate", actor: "a", action: "act" });
  });

  test("a target and pre-declared choices are included", () => {
    expect(buildActivateIntent("a", "act", { target: "t", choices: { c: "o" } })).toEqual({
      type: "request_activate",
      actor: "a",
      action: "act",
      target: "t",
      choices: { c: "o" },
    });
  });

  test("a site cell (Smoke/HEX thrown to a point) is threaded onto the intent (ll0-deployables-wire-up Phase 3)", () => {
    expect(buildActivateIntent("a", "ms_pattern_a_smoke_charges:0", { site: { grid: "square", x: 4, y: 7 } })).toEqual({
      type: "request_activate",
      actor: "a",
      action: "ms_pattern_a_smoke_charges:0",
      site: { grid: "square", x: 4, y: 7 },
    });
  });

  test("a toward direction cell is threaded (wire-stable for line/cone; v1 disk-only)", () => {
    expect(buildActivateIntent("a", "act", { site: { grid: "hex", q: 1, r: 0, s: -1 }, toward: { grid: "hex", q: 2, r: 0, s: -2 } })).toEqual({
      type: "request_activate",
      actor: "a",
      action: "act",
      site: { grid: "hex", q: 1, r: 0, s: -1 },
      toward: { grid: "hex", q: 2, r: 0, s: -2 },
    });
  });

  // Directed multi-pick placement: the accumulated `ActionDraft["activate_sites"].picks` thread
  // onto `RequestActivate.sites` verbatim, in pick order, on the FINAL pick only — one intent, all
  // cells, one atomic resolution, never a per-pick send.
  test("an N-pick draft's sites thread onto the intent, in exactly the picked order (jericho-directed-placement D2/D8 Phase 2.4)", () => {
    const picks = [
      { grid: "square" as const, x: 6, y: 5 },
      { grid: "square" as const, x: 6, y: 6 },
    ];
    expect(buildActivateIntent("a", "ms_pattern_a_jericho_deployable_cover:0", { sites: picks })).toEqual({
      type: "request_activate",
      actor: "a",
      action: "ms_pattern_a_jericho_deployable_cover:0",
      sites: picks,
    });
  });

  test("a 1-pick draft (the turret drone, post-D8) threads its single site the same way", () => {
    const picks = [{ grid: "square" as const, x: 1, y: 0 }];
    expect(buildActivateIntent("a", "ms_turret_drones:0", { sites: picks }).sites).toEqual(picks);
  });

  test("an empty sites array is dropped, mirroring the empty-choices convention (never an empty-array wire field)", () => {
    expect(buildActivateIntent("a", "act", { sites: [] })).toEqual({ type: "request_activate", actor: "a", action: "act" });
  });

  test("sites and the single-cell site are independent — supplying one never implies or clears the other", () => {
    const picks = [{ grid: "square" as const, x: 6, y: 5 }];
    const intent = buildActivateIntent("a", "act", { sites: picks, site: { grid: "square", x: 9, y: 9 } });
    expect(intent.sites).toEqual(picks);
    expect(intent.site).toEqual({ grid: "square", x: 9, y: 9 });
  });
});

describe("weaponProfiles", () => {
  test("a single-profile weapon returns just its default", () => {
    const w = { id: "w1", name: "Rifle" } as unknown as WeaponProfile;
    expect(weaponProfiles(w)).toEqual([{ id: "w1", name: "Rifle (default)" }]);
  });

  test("alternates are appended after the default", () => {
    const w = { id: "w1", name: "Rifle", profiles: [{ id: "p2", name: "Spin-Up" }] } as unknown as WeaponProfile;
    expect(weaponProfiles(w)).toEqual([
      { id: "w1", name: "Rifle (default)" },
      { id: "p2", name: "Spin-Up" },
    ]);
  });
});

describe("profilePills", () => {
  const cannon = { id: "mw_c", name: "Cannon", profiles: [{ id: "mw_c__standard", name: "Standard" }, { id: "mw_c__spin_up_mode", name: "Spin-Up Mode" }] } as unknown as WeaponProfile;

  test("no projected active profile: every profile is a free pick and the draft's pick is selected", () => {
    expect(profilePills(cannon, "mw_c__spin_up_mode", undefined)).toEqual([
      { id: "mw_c", name: "Cannon (default)", pid: "", selected: false, locked: false },
      { id: "mw_c__standard", name: "Standard", pid: "mw_c__standard", selected: false, locked: false },
      { id: "mw_c__spin_up_mode", name: "Spin-Up Mode", pid: "mw_c__spin_up_mode", selected: true, locked: false },
    ]);
  });

  test("a state-selected profile: only the alternates show, the live one selected, all locked", () => {
    expect(profilePills(cannon, "", "mw_c__spin_up_mode").map((p) => [p.name, p.selected, p.locked])).toEqual([
      ["Standard", false, true],
      ["Spin-Up Mode", true, true],
    ]);
    // The base id names the first profile's mode.
    expect(profilePills(cannon, "", "mw_c").map((p) => p.selected)).toEqual([true, false]);
  });

  test("a single-profile weapon has no pills", () => {
    expect(profilePills({ id: "w1", name: "Rifle" } as unknown as WeaponProfile, "", undefined)).toEqual([]);
  });
});

describe("the pilot builders (`pilot-command-menu` 1.1)", () => {
  test("Reload names the weapon when given, and omits it otherwise (the room's first-Loading-weapon default)", () => {
    expect(buildReloadIntent("p", "pilotgear:1")).toEqual({ type: "request_reload", actor: "p", weapon: "pilotgear:1" });
    expect(buildReloadIntent("p")).toEqual({ type: "request_reload", actor: "p" });
  });

  test("the Jockey follow-up carries its choice; Shake Off names only its actor", () => {
    expect(buildJockeyMenuIntent("p", "damage")).toEqual({ type: "request_jockey_menu", actor: "p", choice: "damage" });
    expect(buildShakeOffIntent("m")).toEqual({ type: "request_shake_off", actor: "m" });
  });
});
