/**
 * The level-up diff-highlight: `decorationFor` builds a `FieldDiff` from a captured
 * baseline pilot, and the allocation leaves light a row only when its rank is *above*
 * that baseline — i.e. newly allocated since the edit view opened. This proves the
 * highlight predicate against real `PilotData` produced by the
 * same reducer the kit dispatches into, and that a missing baseline disables the highlight
 * (so a creation host renders plainly).
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyRoster, type PilotData } from "@lancer-vtt/domain";
import { decorationFor, snapshotBaseline } from "./decoration";

const ACTOR = "local";
let _comp: Compendium | undefined;
const comp = (): Compendium => (_comp ??= loadCoreCompendium());

/** A pilot at level 1 with hull 2, one skill rank, one talent rank — the baseline. */
function baselinePilot(): { history: RosterHistory; pilot: PilotData } {
  const h = new RosterHistory(emptyRoster(), comp());
  const ev = (cmd: Parameters<RosterHistory["applyCommand"]>[0]) =>
    expect(h.applyCommand(cmd, ACTOR).ok).toBe(true);
  ev({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR });
  ev({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 1 });
  ev({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 2 });
  ev({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_assault", rank: 1 });
  ev({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_ace", rank: 1 });
  return { history: h, pilot: h.state.pilots["p1"]! };
}

describe("decoration — the level-up diff highlight", () => {
  test("no baseline → every gained query is false (creation host renders plainly)", () => {
    expect(decorationFor(undefined)).toBeUndefined();
    expect(decorationFor({})).toBeUndefined();
  });

  test("a rank above the baseline is 'gained'; an unchanged rank is not", () => {
    const { history, pilot } = baselinePilot();
    const baseline = snapshotBaseline(pilot);
    const diff = decorationFor({ baseline })!;

    // Before any further allocation: nothing is gained vs. the baseline.
    expect(diff.haseGained("hull", pilot.mechSkills.hull)).toBe(false);
    expect(diff.skillGained("sk_assault", pilot.skills["sk_assault"] ?? 0)).toBe(false);
    expect(diff.talentGained("t_ace", pilot.talents["t_ace"] ?? 0)).toBe(false);

    // Level up and spend the freed points — the new ranks light up vs. the frozen baseline.
    history.applyCommand({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 2 }, ACTOR);
    history.applyCommand({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 3 }, ACTOR);
    history.applyCommand({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_ace", rank: 2 }, ACTOR);
    const after = history.state.pilots["p1"]!;

    expect(diff.haseGained("hull", after.mechSkills.hull)).toBe(true); // 3 > baseline 2
    expect(diff.talentGained("t_ace", after.talents["t_ace"] ?? 0)).toBe(true); // 2 > baseline 1
    // A skill we never touched stays un-highlighted.
    expect(diff.skillGained("sk_assault", after.skills["sk_assault"] ?? 0)).toBe(false);
    // A brand-new allocation (rank 0 → above) on a fresh key is gained.
    history.applyCommand({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_charm", rank: 1 }, ACTOR);
    const after2 = history.state.pilots["p1"]!;
    expect(diff.skillGained("sk_charm", after2.skills["sk_charm"] ?? 0)).toBe(true);

    // A newly-taken license rank lights up the same way (3.1's allocation leaf).
    expect(diff.licenseGained("blackbeard", 0)).toBe(false); // unowned in the baseline
    history.applyCommand({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 1 }, ACTOR);
    const after3 = history.state.pilots["p1"]!;
    const bbRank = after3.licenses.find((l) => l.id === "blackbeard")?.rank ?? 0;
    expect(diff.licenseGained("blackbeard", bbRank)).toBe(true); // 1 > baseline 0
  });

  test("the baseline snapshot is frozen — later mutation of the live pilot doesn't change it", () => {
    const { history, pilot } = baselinePilot();
    const baseline = snapshotBaseline(pilot);
    history.applyCommand({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 3 }, ACTOR);
    // The captured baseline is a structural copy — it still reads the pre-bump value.
    expect(baseline.mechSkills.hull).toBe(2);
  });
});
