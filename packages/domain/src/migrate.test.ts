import { describe, expect, test } from "bun:test";
import { CURRENT_SCHEMA_VERSION, emptyRoster, migrate } from "./migrate";
import type { PilotData, RosterState } from "./types";

const samplePilot: PilotData = {
  id: "p1",
  callsign: "RAVEN",
  name: "Test Pilot",
  level: 2,
  mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
  skills: { sk_act_unseen_or_unheard: 2 },
  talents: { t_ace: 1 },
  // Already at v3 (carries the seeded GMS license), so the "round-trips unchanged"
  // tests below hold — the v2 → v3 GMS-seed is idempotent over an existing GMS entry.
  licenses: [{ id: "gms", rank: 3 }],
  coreBonuses: [],
  gear: [], printedMechs: {},
  mechs: [],
  owner: "actor-1",
};

describe("migrate", () => {
  test("emptyRoster is at the current version with no pilots", () => {
    const r = emptyRoster();
    expect(r.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(r.pilots).toEqual({});
  });

  test("current-version data round-trips unchanged", () => {
    const state: RosterState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      pilots: { p1: samplePilot },
    };
    const migrated = migrate(state);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots).toEqual({ p1: samplePilot });
  });

  test("missing schemaVersion is stamped to current", () => {
    const migrated = migrate({ pilots: { p1: samplePilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1).toEqual(samplePilot);
  });

  test("v8 → v9 carries the top-level encounterCommits map through a load", () => {
    const at = "2026-09-22T21:00:00.000Z";
    const migrated = migrate({ schemaVersion: 8, pilots: { p1: samplePilot }, encounterCommits: { "landing-zone": at } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.encounterCommits).toEqual({ "landing-zone": at });
    // And a current-version roster round-trips it unchanged (the next server restart).
    expect(migrate(migrated)).toEqual(migrated);
  });

  test("encounterCommits keeps only string entries, and an empty or malformed map reads as absent", () => {
    const kept = migrate({ schemaVersion: 9, pilots: {}, encounterCommits: { a: "2026-09-22T21:00:00.000Z", b: 42, c: null } });
    expect(kept.encounterCommits).toEqual({ a: "2026-09-22T21:00:00.000Z" });
    for (const encounterCommits of [{}, { b: 42 }, "nope", ["x"], null]) {
      expect("encounterCommits" in migrate({ schemaVersion: 9, pilots: {}, encounterCommits })).toBe(false);
    }
  });

  test("v9 → v10 carries the top-level npcWear map through a load", () => {
    const migrated = migrate({ schemaVersion: 9, pilots: { p1: samplePilot }, npcWear: { rocket: { hp: 27 } } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.npcWear).toEqual({ rocket: { hp: 27 } });
    expect(migrate(migrated)).toEqual(migrated);
  });

  test("npcWear keeps only whole tracks ≥ 0 and destroyed: true, and an empty or malformed map reads as absent", () => {
    const kept = migrate({
      schemaVersion: 10,
      pilots: {},
      npcWear: { rocket: { hp: 27, stress: -1, structure: 1.5, destroyed: "yes" }, wreck: { destroyed: true }, junk: 4, blank: {} },
    });
    expect(kept.npcWear).toEqual({ rocket: { hp: 27 }, wreck: { destroyed: true } });
    for (const npcWear of [{}, { a: { hp: "3" } }, "nope", ["x"], null]) {
      expect("npcWear" in migrate({ schemaVersion: 10, pilots: {}, npcWear })).toBe(false);
    }
  });

  test("null / garbage becomes an empty roster", () => {
    expect(migrate(null)).toEqual(emptyRoster());
    expect(migrate(42)).toEqual(emptyRoster());
    expect(migrate("nope")).toEqual(emptyRoster());
  });

  test("absent pilots becomes an empty map", () => {
    const migrated = migrate({ schemaVersion: CURRENT_SCHEMA_VERSION });
    expect(migrated.pilots).toEqual({});
  });

  test("v1 → v2 backfills skills/talents on a pilot that lacks them", () => {
    // A v1-shaped pilot has no skills/talents maps at all.
    const v1Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 1, pilots: { p1: v1Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.skills).toEqual({});
    expect(migrated.pilots.p1!.talents).toEqual({});
    // The rest of the pilot is carried through untouched.
    expect(migrated.pilots.p1!.callsign).toBe("RAVEN");
    expect(migrated.pilots.p1!.mechSkills).toEqual({ hull: 2, agi: 1, sys: 1, eng: 2 });
  });

  test("v1 → v2 leaves an already-present skills/talents map untouched (idempotent)", () => {
    const migrated = migrate({ schemaVersion: 1, pilots: { p1: samplePilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.skills).toEqual({ sk_act_unseen_or_unheard: 2 });
    expect(migrated.pilots.p1!.talents).toEqual({ t_ace: 1 });
  });

  test("v7 → v8 leaves a pilot without `notes` valid (absent — no notes on file)", () => {
    // A v7-shaped pilot has `image` support but no `notes` field. `notes` is optional, so the
    // v7 pilot is already a valid v8 pilot: nothing is added.
    const v7Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 7, pilots: { p1: v7Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.notes).toBeUndefined();
    // The rest of the pilot is carried through untouched.
    expect(migrated.pilots.p1!.printedMechs).toEqual({});
    expect(migrated.pilots.p1!.callsign).toBe("RAVEN");
  });

  test("v10 → v11 carries a pilot's `bondmate` through, and lands at the current version", () => {
    const v10Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: { t_bonded: 1 },
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      bondmate: "p2",
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 10, pilots: { p1: v10Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.bondmate).toBe("p2");
  });

  test("v11 → v12 carries a pilot's `currentHp` through, and lands at the current version", () => {
    const v11Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 0,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      currentHp: 5,
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 11, pilots: { p1: v11Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.currentHp).toBe(5);
  });

  test("v12 → v13 carries a mech's `prototype` through, and lands at v13", () => {
    const mech = { id: "m1", name: "Proto", frameId: null, loadouts: [], activeLoadoutIndex: 0, prototype: { revisions: ["optics", "shielding"], limitedUses: 7 } };
    const v12Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [mech],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 12, pilots: { p1: v12Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.mechs[0]!.prototype).toEqual({ revisions: ["optics", "shielding"], limitedUses: 7 });
  });

  test("v13 → v14 carries a pilot's `gearDamageTypes` through, and lands at v14", () => {
    const v13Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 1,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: ["pg_light_signature"],
      gearDamageTypes: { pg_light_signature: "energy" },
      printedMechs: {},
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 13, pilots: { p1: v13Pilot } });
    expect(migrated.schemaVersion).toBe(14);
    expect(migrated.pilots.p1!.gearDamageTypes).toEqual({ pg_light_signature: "energy" });
  });

  test("v7 → v8 carries an already-present `notes` through untouched (idempotent)", () => {
    const v7Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      notes: "Remember the broker.",
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 7, pilots: { p1: v7Pilot } });
    expect(migrated.pilots.p1!.notes).toBe("Remember the broker.");
  });

  test("v7 → v8 leaves a pilot's mech without `notes` valid (absent — no notes on file, Phase 2)", () => {
    // A v7-shaped pilot whose mech has NO `notes` field. `MechData.notes` is optional, so the
    // mech is already valid v8 shape: nothing is added, and the rest of the mech (and pilot)
    // carries through untouched.
    const v7PilotWithMech = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [{ id: "m1", name: "Bulwark", frameId: null, loadouts: [], activeLoadoutIndex: 0 }],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 7, pilots: { p1: v7PilotWithMech } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    const mechs = migrated.pilots.p1!.mechs as unknown as { id: string; name: string; notes?: string }[];
    expect(mechs).toHaveLength(1);
    expect(mechs[0]!.notes).toBeUndefined();
    // The rest of the mech (and pilot) is carried through untouched.
    expect(mechs[0]!.name).toBe("Bulwark");
    expect(migrated.pilots.p1!.callsign).toBe("RAVEN");
  });

  test("v7 → v8 carries an already-present mech `notes` through untouched (idempotent, Phase 2)", () => {
    const v7PilotWithMech = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [{ id: "m1", name: "Bulwark", frameId: null, loadouts: [], activeLoadoutIndex: 0, notes: "Watch the reactor." }],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 7, pilots: { p1: v7PilotWithMech } });
    const mechs = migrated.pilots.p1!.mechs as unknown as { id: string; notes?: string }[];
    expect(mechs[0]!.notes).toBe("Watch the reactor.");
  });

  test("current-version data round-trips unchanged with notes set (v8 shape)", () => {
    const withNotes: PilotData = { ...samplePilot, notes: "Field notes." };
    const migrated = migrate({ schemaVersion: CURRENT_SCHEMA_VERSION, pilots: { p1: withNotes } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots).toEqual({ p1: withNotes });
  });

  test("a version-less (pre-v1) blob is backfilled all the way to current too", () => {
    const migrated = migrate({
      pilots: {
        p1: {
          id: "p1",
          callsign: "OLD",
          name: "Legacy",
          level: 0,
          mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
          mechs: [],
          owner: null,
        },
      },
    });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.skills).toEqual({});
    expect(migrated.pilots.p1!.talents).toEqual({});
    // …and gains the seeded max-rank GMS license (v2 → v3).
    expect(migrated.pilots.p1!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("v2 → v3 seeds a max-rank GMS license on a pilot that lacks `licenses`", () => {
    // A v2-shaped pilot has skills/talents but no `licenses` array.
    const v2Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
      skills: { sk_act_unseen_or_unheard: 2 },
      talents: { t_ace: 1 },
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 2, pilots: { p1: v2Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.licenses).toEqual([{ id: "gms", rank: 3 }]);
    // The rest of the pilot is carried through untouched.
    expect(migrated.pilots.p1!.skills).toEqual({ sk_act_unseen_or_unheard: 2 });
    expect(migrated.pilots.p1!.talents).toEqual({ t_ace: 1 });
  });

  test("v2 → v3 is idempotent: a pilot already carrying GMS keeps its licenses verbatim", () => {
    const migrated = migrate({ schemaVersion: 2, pilots: { p1: samplePilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("v3 → v4 seeds an empty coreBonuses list on a pilot that lacks it", () => {
    // A v3-shaped pilot has licenses but no `coreBonuses` array.
    const v3Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 6,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 3, pilots: { p1: v3Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.coreBonuses).toEqual([]);
    // The rest of the pilot is carried through untouched.
    expect(migrated.pilots.p1!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("v3 → v4 leaves an already-present coreBonuses list untouched (idempotent)", () => {
    const v3Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 6,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: ["cb_overpower_caliber"],
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 3, pilots: { p1: v3Pilot } });
    expect(migrated.pilots.p1!.coreBonuses).toEqual(["cb_overpower_caliber"]);
  });

  test("v4 → v5 seeds an empty gear list on a pilot that lacks it", () => {
    // A v4-shaped pilot has coreBonuses but no `gear` array.
    const v4Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 6,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 4, pilots: { p1: v4Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.gear).toEqual([]);
    // The rest of the pilot is carried through untouched.
    expect(migrated.pilots.p1!.coreBonuses).toEqual([]);
    expect(migrated.pilots.p1!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("v4 → v5 leaves an already-present gear list untouched (idempotent)", () => {
    const v4Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 6,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: ["pg_light_hardsuit"],
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 4, pilots: { p1: v4Pilot } });
    expect(migrated.pilots.p1!.gear).toEqual(["pg_light_hardsuit"]);
  });

  test("v5 → v6 seeds an empty printedMechs map on a pilot that lacks it (reads pristine)", () => {
    // A v5-shaped pilot has gear but no `printedMechs` map.
    const v5Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      mechs: [{ id: "m1", name: "Mech", frameId: null, loadouts: [], activeLoadoutIndex: 0 }],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 5, pilots: { p1: v5Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.printedMechs).toEqual({});
  });

  test("v5 → v6 leaves an already-present printedMechs map untouched (idempotent)", () => {
    const v5Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: { m1: { hp: 3, repairsRemaining: 2 } },
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 5, pilots: { p1: v5Pilot } });
    expect(migrated.pilots.p1!.printedMechs).toEqual({ m1: { hp: 3, repairsRemaining: 2 } });
  });

  test("v6 → v7 leaves a pilot without an `image` valid (absent — falls back to the glyph)", () => {
    // A v6-shaped pilot has printedMechs but no `image` field. `image` is optional, so the
    // v6 pilot is already a valid v7 pilot: nothing is added.
    const v6Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 6, pilots: { p1: v6Pilot } });
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.pilots.p1!.image).toBeUndefined();
    // The rest of the pilot is carried through untouched.
    expect(migrated.pilots.p1!.printedMechs).toEqual({});
    expect(migrated.pilots.p1!.callsign).toBe("RAVEN");
  });

  test("v6 → v7 carries an already-present `image` through untouched (idempotent)", () => {
    const v6Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 2,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "gms", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      image: "/api/uploads/pilot-portraits/p1.png",
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 6, pilots: { p1: v6Pilot } });
    expect(migrated.pilots.p1!.image).toBe("/api/uploads/pilot-portraits/p1.png");
  });

  test("a version-less (pre-v1) blob is seeded gear all the way to current", () => {
    const migrated = migrate({
      pilots: {
        p1: {
          id: "p1",
          callsign: "OLD",
          name: "Legacy",
          level: 0,
          mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
          mechs: [],
          owner: null,
        },
      },
    });
    expect(migrated.pilots.p1!.gear).toEqual([]);
  });

  test("a version-less blob is seeded coreBonuses all the way to current", () => {
    const migrated = migrate({
      pilots: {
        p1: {
          id: "p1",
          callsign: "OLD",
          name: "Legacy",
          level: 0,
          mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
          mechs: [],
          owner: null,
        },
      },
    });
    expect(migrated.pilots.p1!.coreBonuses).toEqual([]);
  });

  test("v2 → v3 prepends the seeded GMS license when other ranks are present but GMS is not", () => {
    const v2Pilot = {
      id: "p1",
      callsign: "RAVEN",
      name: "Test Pilot",
      level: 3,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "blackbeard", rank: 2 }],
      mechs: [],
      owner: "actor-1",
    };
    const migrated = migrate({ schemaVersion: 2, pilots: { p1: v2Pilot } });
    expect(migrated.pilots.p1!.licenses).toEqual([
      { id: "gms", rank: 3 },
      { id: "blackbeard", rank: 2 },
    ]);
  });
});
