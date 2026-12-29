/**
 * `rosterFrameIds` — the pure half of tier 1. The hook around it needs React and a DOM; this is
 * the part with the actual logic in it (dedupe, frameless mechs, roster order).
 */
import { describe, expect, it } from "bun:test";
import { emptyRoster, type MechData, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { rosterFrameIds, rosterUploadUrls } from "./useRosterArtPrecache";

function mech(id: string, frameId: string | null, image?: string): MechData {
  return { id, name: id, frameId, image, activeLoadoutIndex: 0, loadouts: [{ id: `${id}-l`, name: "Default", mounts: [] }] };
}

function pilot(id: string, mechs: MechData[], image?: string): PilotData {
  return {
    image,
    id,
    callsign: id.toUpperCase(),
    name: id,
    level: 1,
    mechSkills: { hull: 1, agi: 1, sys: 1, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs,
    owner: "slot-1",
  };
}

function rosterOf(...pilots: PilotData[]): RosterState {
  const roster = emptyRoster();
  for (const p of pilots) roster.pilots[p.id] = p;
  return roster;
}

describe("rosterFrameIds", () => {
  it("is empty for no roster at all", () => {
    expect(rosterFrameIds(null)).toEqual([]);
  });

  it("is empty for a roster with no pilots", () => {
    expect(rosterFrameIds(emptyRoster())).toEqual([]);
  });

  it("collects every mech's frame, across pilots, in roster order", () => {
    const roster = rosterOf(pilot("a", [mech("m1", "mf_atlas")]), pilot("b", [mech("m2", "mf_vlad")]));
    expect(rosterFrameIds(roster)).toEqual(["mf_atlas", "mf_vlad"]);
  });

  it("deduplicates a frame two mechs share — it is one fetch, not two", () => {
    const roster = rosterOf(pilot("a", [mech("m1", "mf_atlas"), mech("m2", "mf_atlas")]), pilot("b", [mech("m3", "mf_atlas")]));
    expect(rosterFrameIds(roster)).toEqual(["mf_atlas"]);
  });

  it("skips a frameless mech rather than warming `/frames/null.png`", () => {
    const roster = rosterOf(pilot("a", [mech("m1", null), mech("m2", "mf_drake")]));
    expect(rosterFrameIds(roster)).toEqual(["mf_drake"]);
  });

  it("skips an empty-string frame id (the clear convention elsewhere in the roster)", () => {
    const roster = rosterOf(pilot("a", [mech("m1", ""), mech("m2", "mf_drake")]));
    expect(rosterFrameIds(roster)).toEqual(["mf_drake"]);
  });
});

/**
 * The enumeration path. The whole point of these cases is that the roster ALREADY names every
 * upload — there is no listing endpoint and none is needed.
 */
describe("rosterUploadUrls", () => {
  const PILOT_IMG = "/api/uploads/pilot-portraits/a.png?v=1700000000000";
  const MECH_IMG = "/api/uploads/mech-portraits/m1.png?v=1700000000001";

  it("is empty for no roster and for a roster with no uploads", () => {
    expect(rosterUploadUrls(null)).toEqual([]);
    expect(rosterUploadUrls(emptyRoster())).toEqual([]);
    expect(rosterUploadUrls(rosterOf(pilot("a", [mech("m1", "mf_drake")])))).toEqual([]);
  });

  it("collects a pilot portrait and its mechs' portraits", () => {
    const roster = rosterOf(pilot("a", [mech("m1", "mf_drake", MECH_IMG)], PILOT_IMG));
    expect(rosterUploadUrls(roster)).toEqual([PILOT_IMG, MECH_IMG]);
  });

  it("keeps the version token intact — stripping it would defeat the whole scheme", () => {
    const roster = rosterOf(pilot("a", [], PILOT_IMG));
    expect(rosterUploadUrls(roster)[0]).toBe(PILOT_IMG);
    expect(rosterUploadUrls(roster)[0]).toContain("?v=");
  });

  it("deduplicates an identical URL and skips the empty-string 'unset' convention", () => {
    const roster = rosterOf(
      pilot("a", [mech("m1", null, MECH_IMG), mech("m2", null, MECH_IMG), mech("m3", null, "")], PILOT_IMG),
      pilot("b", [], ""),
    );
    expect(rosterUploadUrls(roster)).toEqual([PILOT_IMG, MECH_IMG]);
  });

  it("collects across pilots", () => {
    const roster = rosterOf(pilot("a", [], PILOT_IMG), pilot("b", [mech("m9", null, MECH_IMG)]));
    expect(rosterUploadUrls(roster)).toEqual([PILOT_IMG, MECH_IMG]);
  });
});
