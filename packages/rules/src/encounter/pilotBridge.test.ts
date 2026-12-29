/**
 * The pilot bridge tests — {@link checkDismountLegality}/
 * {@link checkEjectLegality}/{@link checkMountLegality} (the three gameplay-tier walls),
 * {@link spawnDismountedPilot} (the frozen-`pilotBlock` → on-foot `Combatant` mint), and the
 * mech-side recorded step lists ({@link dismountSteps}/{@link ejectSteps}/{@link mountSteps}).
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyResolved,
  invertSteps,
  hexCell,
  BIOLOGICAL_STATUS,
  UNPILOTED_STATUS,
  EJECT_LOCKOUT_RESOURCE,
  type Combatant,
  type EncounterState,
  type FrozenPilotBlock,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  dismountedPilotIdFor,
  checkDismountLegality,
  checkEjectLegality,
  checkMountLegality,
  spawnDismountedPilot,
  dismountSteps,
  ejectSteps,
  mountSteps,
  resolvePilotEjections,
} from "./pilotBridge";
import { VAPORIZED_STATUS } from "./wreckConversion";

const pistol: WeaponProfile = {
  id: "pg_pistol",
  name: "Pistol",
  damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
};

const PILOT_BLOCK: FrozenPilotBlock = {
  callsign: "Ghost",
  name: "On-Foot Ghost",
  size: 0.5,
  hp: 7,
  armor: 0,
  evasion: 10,
  edef: 10,
  speed: 4,
  sensorRange: 5,
  save: 11,
  attackBonus: 1,
  weapons: [pistol],
};

/**
 * A mech with a frozen `pilotBlock`, placed at `pos` (or unplaced). `pilotBlock: null`
 * (distinct from omitting the key, which JS default-parameter destructuring can't tell apart
 * from `undefined`) explicitly opts OUT of the default block, for the "no pilot data" cases.
 */
function mech(args: { id?: string; pos?: Combatant["pos"]; statuses?: Combatant["statuses"]; pilotBlock?: FrozenPilotBlock | null; resources?: Record<string, number> } = {}): Combatant {
  const { id = "mech1", pos = hexCell(0, 0, 0), statuses = [], resources } = args;
  const pilotBlock = args.pilotBlock === undefined ? PILOT_BLOCK : args.pilotBlock;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc",
      ...(pilotBlock ? { pilotBlock } : {}),
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4, ...(resources ? { resources } : {}) },
    statuses,
    pos,
  };
}

function pilot(args: { id?: string; pos?: Combatant["pos"] } = {}): Combatant {
  const { id = "p1", pos = hexCell(1, 0, -1) } = args;
  return {
    id,
    kind: "pilot",
    name: id,
    base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
    current: { hp: 7, heat: 0, structure: 0, stress: 0 },
    statuses: [{ name: BIOLOGICAL_STATUS, expiry: { kind: "until_removed" } }],
    pos,
  };
}

/** A bare hex arena with the given combatants — no reducer, the gates read state directly. */
function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-hex");
  const combatants = Object.fromEntries(cs.map((c) => [c.id, c]));
  return { ...s, combatants, order: cs.map((c) => c.id) };
}

describe("dismountedPilotIdFor", () => {
  test("deterministic, namespaced off the mech id", () => {
    expect(dismountedPilotIdFor("mech1")).toBe("mech1:pilot");
    expect(dismountedPilotIdFor("mech1")).toBe(dismountedPilotIdFor("mech1"));
  });
});

describe("checkDismountLegality", () => {
  test("rejects an unknown mech id", () => {
    const v = checkDismountLegality(arena(mech()), "ghost", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
  });

  test("rejects a non-mech actor", () => {
    const v = checkDismountLegality(arena(pilot({ id: "p1" })), "p1", hexCell(2, 0, -2));
    expect(v.ok).toBe(false);
  });

  test("rejects a mech with no frozen pilotBlock (not deployed via spawnMech)", () => {
    const m = mech({ pilotBlock: null });
    const v = checkDismountLegality(arena(m), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no pilot data");
  });

  test("rejects a mech that is already Unpiloted", () => {
    const m = mech({ statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "someone" }] });
    const v = checkDismountLegality(arena(m), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already Unpiloted");
  });

  test("rejects an unplaced mech", () => {
    const m = mech({ pos: null });
    const v = checkDismountLegality(arena(m), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
  });

  test("rejects a non-adjacent target cell", () => {
    const v = checkDismountLegality(arena(mech()), "mech1", hexCell(3, 0, -3));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("adjacent");
  });

  test("rejects an adjacent cell already occupied by another combatant", () => {
    const blocker = pilot({ id: "blocker", pos: hexCell(1, 0, -1) });
    const v = checkDismountLegality(arena(mech(), blocker), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
  });

  test("allows an adjacent free space", () => {
    const v = checkDismountLegality(arena(mech()), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(true);
  });
});

describe("checkEjectLegality", () => {
  test("allows a target within fly 6", () => {
    const v = checkEjectLegality(arena(mech()), "mech1", hexCell(6, 0, -6));
    expect(v.ok).toBe(true);
  });

  test("rejects a target beyond fly 6", () => {
    const v = checkEjectLegality(arena(mech()), "mech1", hexCell(7, 0, -7));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("fly 6");
  });

  test("rejects when the Eject lockout resource is already set (D9.5 — locked out until Full Repair)", () => {
    const m = mech({ resources: { [EJECT_LOCKOUT_RESOURCE]: 1 } });
    const v = checkEjectLegality(arena(m), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("locked out");
  });

  test("rejects a mech that is already Unpiloted", () => {
    const m = mech({ statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "someone" }] });
    const v = checkEjectLegality(arena(m), "mech1", hexCell(1, 0, -1));
    expect(v.ok).toBe(false);
  });

  test("rejects an occupied landing cell", () => {
    const blocker = pilot({ id: "blocker", pos: hexCell(2, 0, -2) });
    const v = checkEjectLegality(arena(mech(), blocker), "mech1", hexCell(2, 0, -2));
    expect(v.ok).toBe(false);
  });
});

describe("checkMountLegality", () => {
  function unpilotedMech(args: { id?: string; pos?: Combatant["pos"]; partner?: string } = {}) {
    const { id = "mech1", pos = hexCell(0, 0, 0), partner = "p1" } = args;
    return mech({ id, pos, statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner }] });
  }

  test("allows the pilot adjacent to its own Unpiloted mech", () => {
    const v = checkMountLegality(arena(unpilotedMech(), pilot({ pos: hexCell(1, 0, -1) })), "p1", "mech1");
    expect(v.ok).toBe(true);
  });

  test("rejects an unknown pilot", () => {
    const v = checkMountLegality(arena(unpilotedMech()), "ghost", "mech1");
    expect(v.ok).toBe(false);
  });

  test("rejects a non-pilot actor", () => {
    const v = checkMountLegality(arena(unpilotedMech(), mech({ id: "mech2", pos: hexCell(1, 0, -1) })), "mech2", "mech1");
    expect(v.ok).toBe(false);
  });

  test("rejects a mech that isn't Unpiloted", () => {
    const v = checkMountLegality(arena(mech(), pilot({ pos: hexCell(1, 0, -1) })), "p1", "mech1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not Unpiloted");
  });

  test("rejects a DIFFERENT pilot's Unpiloted mech — 'its own mech' only", () => {
    const v = checkMountLegality(arena(unpilotedMech({ partner: "someone-else" }), pilot({ pos: hexCell(1, 0, -1) })), "p1", "mech1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("own mech");
  });

  test("rejects a non-adjacent pilot", () => {
    const v = checkMountLegality(arena(unpilotedMech(), pilot({ pos: hexCell(3, 0, -3) })), "p1", "mech1");
    expect(v.ok).toBe(false);
  });
});

describe("spawnDismountedPilot — mints the on-foot pilot purely from the frozen pilotBlock", () => {
  test("maps the ComputedPilotStats 10-field seam onto the on-foot restriction profile (D9.3)", () => {
    const m = mech();
    const p = spawnDismountedPilot(m, dismountedPilotIdFor("mech1"), hexCell(1, 0, -1));
    expect(p.id).toBe("mech1:pilot");
    expect(p.kind).toBe("pilot");
    expect(p.name).toBe("Ghost");
    expect(p.base.maxHp).toBe(7);
    expect(p.base.maxHeat).toBeUndefined(); // never a heat track — omitted, not null (Phase 2.1)
    expect(p.base.maxStructure).toBeUndefined(); // omitted, not null (Phase 2.2)
    expect(p.base.maxStress).toBeUndefined(); // omitted, not null (Phase 2.2)
    // The two numbers the old `save` field conflated (`decisions/0163`): `:3970` gives an
    // unmounted character GRIT on the save ROLL, `:1561-1562` gives GRIT to the save TARGET.
    // So the bonus is grit (1) and the imposed DC is `10 + grit` (11) — and the field that
    // used to hold both no longer exists to be asserted absent.
    expect(p.base.saveBonus).toBe(1);
    expect(p.base.saveTarget).toBe(11);
    expect(p.base.attackBonus).toBe(1);
    // HASE axes on foot = grit — `block.attackBonus` IS grit.
    expect(p.base.agility).toBe(1);
    expect(p.base.systems).toBe(1);
    expect(p.base.hull).toBe(1);
    expect(p.base.weapons).toEqual([pistol]);
    // No `heat`/`structure`/`stress` — mirrors `base.maxHeat`/`maxStructure`/`maxStress`'s
    // omission (absence, not `0`).
    expect(p.current).toEqual({ hp: 7 });
    expect(p.statuses).toEqual([{ name: BIOLOGICAL_STATUS, expiry: { kind: "until_removed" } }]);
    expect(p.pos).toEqual(hexCell(1, 0, -1));
    expect(p.sourceRef).toBe(m.pilotId);
    expect(p.controllerSlotId).toBe(m.controllerSlotId);
  });

  test("omits `weapons` entirely for a gearless pilot block (honest-degrade, matches spawnPilot)", () => {
    const m = mech({ pilotBlock: { ...PILOT_BLOCK, weapons: [] } });
    const p = spawnDismountedPilot(m, "p", hexCell(1, 0, -1));
    expect(p.base.weapons).toBeUndefined();
  });

  // ── a Sidearm-tagged frozen weapon bumps Fight's allowance ─────────────────────────────────
  test("a pilotBlock carrying a Sidearm weapon bumps base.actionAllowances.fight to 2 — mirrors spawnPilot's own bump", () => {
    const sidearmWeapon: WeaponProfile = { ...pistol, id: "pg_light_a_c", sidearm: true };
    const m = mech({ pilotBlock: { ...PILOT_BLOCK, weapons: [sidearmWeapon] } });
    const p = spawnDismountedPilot(m, "p", hexCell(1, 0, -1));
    expect(p.base.actionAllowances).toEqual({ fight: 2 });
  });

  test("no Sidearm weapon in the pilotBlock — actionAllowances stays unset", () => {
    const p = spawnDismountedPilot(mech(), "p", hexCell(1, 0, -1)); // PILOT_BLOCK's `pistol` carries no sidearm tag
    expect(p.base.actionAllowances).toBeUndefined();
  });

  test("throws if the mech carries no pilotBlock (legality should have already rejected this)", () => {
    const m = mech({ pilotBlock: null });
    expect(() => spawnDismountedPilot(m, "p", hexCell(1, 0, -1))).toThrow();
  });
});

describe("dismountSteps / ejectSteps / mountSteps — the mech-side recorded step lists", () => {
  test("dismountSteps lands Unpiloted, partnered to the spawned pilot", () => {
    const steps = dismountSteps("mech1", "mech1:pilot");
    expect(steps).toEqual([{ op: "status_add", target: "mech1", status: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "mech1:pilot" }]);
  });

  test("ejectSteps lands Unpiloted + Impaired + the Eject-lockout resource (prev 0 on a pristine mech)", () => {
    const state = arena(mech());
    const steps = ejectSteps(state, "mech1", "mech1:pilot");
    expect(steps).toEqual([
      { op: "status_add", target: "mech1", status: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "mech1:pilot" },
      { op: "status_add", target: "mech1", status: "Impaired", expiry: { kind: "until_removed" } },
      { op: "resource_set", target: "mech1", key: EJECT_LOCKOUT_RESOURCE, val: 1, prev: 0 },
    ]);
  });

  test("ejectSteps round-trips through invertSteps — undo restores Piloted + clears the lockout", () => {
    const state = arena(mech());
    const steps = ejectSteps(state, "mech1", "mech1:pilot");
    const applied = applyResolved(state, steps);
    expect(applied.combatants.mech1!.current.resources?.[EJECT_LOCKOUT_RESOURCE]).toBe(1);
    const undone = applyResolved(applied, invertSteps(steps));
    expect(undone.combatants.mech1!.statuses.some((s) => s.name === UNPILOTED_STATUS)).toBe(false);
    expect(undone.combatants.mech1!.current.resources?.[EJECT_LOCKOUT_RESOURCE] ?? 0).toBe(0);
  });

  test("mountSteps removes Unpiloted, carrying the live instance's partner onto the step", () => {
    const m = mech({ statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "mech1:pilot" }] });
    const state = arena(m);
    const steps = mountSteps(state, "mech1");
    expect(steps).toEqual([{ op: "status_remove", target: "mech1", status: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "mech1:pilot" }]);
  });

  test("mountSteps round-trips through invertSteps — undo restores the exact prior Unpiloted instance", () => {
    const m = mech({ statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "mech1:pilot" }] });
    const state = arena(m);
    const steps = mountSteps(state, "mech1");
    const applied = applyResolved(state, steps);
    expect(applied.combatants.mech1!.statuses.some((s) => s.name === UNPILOTED_STATUS)).toBe(false);
    const undone = applyResolved(applied, invertSteps(steps));
    const restored = undone.combatants.mech1!.statuses.find((s) => s.name === UNPILOTED_STATUS);
    expect(restored?.partner).toBe("mech1:pilot");
  });

  test("mountSteps yields no steps for a mech that isn't Unpiloted (idempotent-empty, mirrors bootUpSteps)", () => {
    expect(mountSteps(arena(mech()), "mech1")).toEqual([]);
  });
});

describe("resolvePilotEjections (Phase 3.1, D6 — the destroy-consequence extension)", () => {
  const destroyed = mech({ statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] });
  const vaporized = mech({ id: "melter", statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: VAPORIZED_STATUS, expiry: { kind: "scene" } }] });

  test("an ordinary-destroyed mech ejects its pilot to a free cell ADJACENT to the wreck (never the wreck's own cell — decisions/0059/0064)", () => {
    const { ejections, warnings } = resolvePilotEjections(arena(destroyed));
    expect(ejections).toHaveLength(1);
    expect(ejections[0]!.mechId).toBe("mech1");
    expect(ejections[0]!.pilot.id).toBe(dismountedPilotIdFor("mech1"));
    expect(ejections[0]!.pilot.kind).toBe("pilot");
    expect(ejections[0]!.pilot.pos).not.toEqual(destroyed.pos);
    const at = ejections[0]!.pilot.pos as { q: number; r: number; s: number };
    const dead = destroyed.pos as { q: number; r: number; s: number };
    const hexDist = Math.max(Math.abs(at.q - dead.q), Math.abs(at.r - dead.r), Math.abs(at.s - dead.s));
    expect(hexDist).toBe(1); // adjacent, not on the wreck's own footprint.
    expect(warnings[0]).toContain("mech1");
  });

  test("a Vaporized mech is NEVER owed an ejection — the pilot dies with it (D6's second clause)", () => {
    const { ejections } = resolvePilotEjections(arena(vaporized));
    expect(ejections).toHaveLength(0);
  });

  test("a mech with no frozen pilotBlock is skipped (not deployed via spawnMech)", () => {
    const bare = mech({ id: "bare", pilotBlock: null, statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] });
    const { ejections } = resolvePilotEjections(arena(bare));
    expect(ejections).toHaveLength(0);
  });

  test("an alive (non-destroyed) mech is not owed an ejection", () => {
    const { ejections } = resolvePilotEjections(arena(mech()));
    expect(ejections).toHaveLength(0);
  });

  test("idempotent — a mech that already ejected (dismountedPilotIdFor already a live combatant) is skipped", () => {
    const alreadyEjected = pilot({ id: dismountedPilotIdFor("mech1"), pos: hexCell(1, 0, -1) });
    const { ejections } = resolvePilotEjections(arena(destroyed, alreadyEjected));
    expect(ejections).toHaveLength(0);
  });

  test("D4: stampActivated is FALSE when the mech never took a turn this round (destroyed as a defender)", () => {
    const state = arena(destroyed);
    const { ejections } = resolvePilotEjections(state);
    expect(ejections[0]!.stampActivated).toBe(false);
  });

  test("D4: stampActivated is TRUE when the mech had ALREADY ended its turn this round", () => {
    const state = { ...arena(destroyed), activation: { ...arena(destroyed).activation, activated: ["mech1"] } };
    const { ejections } = resolvePilotEjections(state);
    expect(ejections[0]!.stampActivated).toBe(true);
  });

  test("multiple destroyed mechs eject in deterministic, sorted-by-id order", () => {
    const a = mech({ id: "zeta", statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }], pos: hexCell(1, 0, -1) });
    const b = mech({ id: "alpha", statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }], pos: hexCell(2, 0, -2) });
    const { ejections } = resolvePilotEjections(arena(a, b));
    expect(ejections.map((e) => e.mechId)).toEqual(["alpha", "zeta"]);
  });
});
