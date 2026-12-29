/**
 * Core-bonus kit affordance proof — the PILOT sheet's EDIT mode and FORGE's advisor both read
 * this, and it MIRRORS the reducer wall
 * (`set_core_bonus`) rather than re-enforcing it.
 *
 * Two halves, both pinned to the SAME single-source helpers in `@lancer-vtt/domain` the
 * reducer uses (`coreBonusBudget` + `meetsCoreBonusPrereq`):
 *
 *   - **the affordance states** — `coreBonusAffordance` is asserted to track the reducer's
 *     two gates exactly: a GMS bonus is `available` at 0 ranks (budget permitting), a
 *     Big-Four bonus is `locked-prereq` until 3 manufacturer ranks are earned, an unheld
 *     bonus over the per-LL count is `locked-budget`, and a held bonus whose ranks were
 *     dropped after the take is flagged `held-invalid` (a stale warning — NOT auto-removed).
 *   - **the reducer is the wall behind it** — driven through the `LocalRosterController`
 *     (the kit's in-memory backing): a take the affordance greys is hard-rejected; one it
 *     marks `available` succeeds; clearing a stale `held-invalid` bonus round-trips.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  coreBonusBudget,
  meetsCoreBonusPrereq,
  type PilotData,
  type RosterCommand,
} from "@lancer-vtt/domain";
import { LocalRosterController } from "../roster/localRosterController";
import { coreBonusAffordance, type CoreBonusStatus } from "./coreBonusAffordance";

const compendium = loadCoreCompendium();
const ACTOR = "alice";

// Concrete fixtures verified against the core pack (6 core bonuses per source):
const GMS_BONUS = "cb_overpower_caliber"; // GMS — always available
const IPSN_BONUS = "cb_briareos_frame"; // IPS-N — needs 3 IPS-N ranks
const IPSN_BONUS_2 = "cb_fomorian_frame"; // IPS-N — a 2nd IPS-N needs 6 ranks
const BLACKBEARD = "blackbeard"; // an IPS-N license (source IPS-N)

const bonus = (id: string) => compendium.getById("core_bonus", id)!;

/** A pilot at `level`, holding `licenses` (id→rank) and `coreBonuses` (taken ids). */
function pilotAt(level: number, licenses: { id: string; rank: number }[], coreBonuses: string[] = []): PilotData {
  return {
    id: "p1",
    callsign: "ROOK",
    name: "",
    level,
    owner: ACTOR,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [{ id: "gms", rank: 3 }, ...licenses],
    coreBonuses,
    mechs: [],
  } as unknown as PilotData;
}

const statusOf = (pilot: PilotData, id: string): CoreBonusStatus =>
  coreBonusAffordance(pilot, compendium).rows.find((r) => r.id === id)!.status;

describe("coreBonusAffordance — the 3.1 pick affordance mirrors the reducer's two gates", () => {
  test("budget header tracks coreBonusBudget = floor(level/3)", () => {
    expect(coreBonusAffordance(pilotAt(0, []), compendium).budget).toBe(0);
    expect(coreBonusAffordance(pilotAt(2, []), compendium).budget).toBe(0);
    expect(coreBonusAffordance(pilotAt(3, []), compendium).budget).toBe(1);
    expect(coreBonusAffordance(pilotAt(6, []), compendium).budget).toBe(2);
    // The header `used` is the count of held bonuses.
    expect(coreBonusAffordance(pilotAt(6, [], [GMS_BONUS]), compendium).used).toBe(1);
  });

  test("a GMS bonus is available at 0 ranks (no rank gate); prereq mirror holds", () => {
    const p = pilotAt(3, []); // budget 1, no Big-Four ranks
    expect(statusOf(p, GMS_BONUS).state).toBe("available");
    // The affordance's "not prereq-locked" is exactly the reducer predicate.
    expect(meetsCoreBonusPrereq({ pilot: p, bonus: bonus(GMS_BONUS), compendium, alreadyHeld: 0 })).toBe(true);
  });

  test("a Big-Four bonus is locked-prereq until 3 manufacturer ranks are earned", () => {
    const noRank = pilotAt(3, []); // budget 1, 0 IPS-N ranks
    const lock = statusOf(noRank, IPSN_BONUS);
    expect(lock.state).toBe("locked-prereq");
    expect((lock as { reason: string }).reason).toContain("3 IPS-N");
    // Mirror: the reducer predicate is false at 0 ranks, true at 3.
    expect(meetsCoreBonusPrereq({ pilot: noRank, bonus: bonus(IPSN_BONUS), compendium, alreadyHeld: 0 })).toBe(false);

    const rank3 = pilotAt(3, [{ id: BLACKBEARD, rank: 3 }]);
    expect(statusOf(rank3, IPSN_BONUS).state).toBe("available");
    expect(meetsCoreBonusPrereq({ pilot: rank3, bonus: bonus(IPSN_BONUS), compendium, alreadyHeld: 0 })).toBe(true);
  });

  test("a 2nd same-manufacturer bonus needs 6 ranks (cumulative)", () => {
    // 3 IPS-N ranks, already holding one IPS-N bonus → the 2nd is prereq-locked (needs 6),
    // budget permitting (level 6 → budget 2).
    const p = pilotAt(6, [{ id: BLACKBEARD, rank: 3 }], [IPSN_BONUS]);
    const lock = statusOf(p, IPSN_BONUS_2);
    expect(lock.state).toBe("locked-prereq");
    expect((lock as { reason: string }).reason).toContain("6 IPS-N");
    // 6 ranks unlocks the 2nd.
    const p6 = pilotAt(6, [{ id: BLACKBEARD, rank: 3 }, { id: "drake", rank: 3 }], [IPSN_BONUS]);
    expect(statusOf(p6, IPSN_BONUS_2).state).toBe("available");
  });

  test("an unheld bonus over the per-LL count is locked-budget", () => {
    // Level 3 → budget 1, already holding the GMS bonus → every other unheld bonus is over budget.
    const p = pilotAt(3, [{ id: BLACKBEARD, rank: 3 }], [GMS_BONUS]);
    expect(statusOf(p, GMS_BONUS).state).toBe("held");
    const lock = statusOf(p, IPSN_BONUS);
    expect(lock.state).toBe("locked-budget"); // budget is the first wall, even though prereq is met
    expect((lock as { reason: string }).reason).toContain("1/1");
  });

  test("a held bonus whose ranks were dropped is held-invalid (stale warning, not removed)", () => {
    // Held an IPS-N bonus, then the IPS-N rank fell to 2 (no cross-field cascade).
    const stale = pilotAt(3, [{ id: BLACKBEARD, rank: 2 }], [IPSN_BONUS]);
    const status = statusOf(stale, IPSN_BONUS);
    expect(status.state).toBe("held-invalid");
    expect((status as { reason: string }).reason).toContain("3 IPS-N");
    // Still in the held set — surfaced, not stripped.
    expect(stale.coreBonuses).toContain(IPSN_BONUS);
    // A GMS hold is never stale.
    const gms = pilotAt(3, [], [GMS_BONUS]);
    expect(statusOf(gms, GMS_BONUS).state).toBe("held");
  });
});

describe("the reducer is the wall behind the affordance (3.1)", () => {
  /** Seed a level-N pilot on the kit's in-memory controller. */
  function seed(level: number): LocalRosterController {
    const c = new LocalRosterController(compendium, ACTOR);
    const ok = (cmd: RosterCommand) => expect(c.dispatch(cmd).ok).toBe(true);
    ok({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
    ok({ type: "set_level", actorId: ACTOR, pilotId: "p1", level });
    return c;
  }
  const take = (c: LocalRosterController, id: string) =>
    c.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId: "p1", bonusId: id, taken: true });

  test("a prereq-locked take is rejected; earning the rank unblocks it", () => {
    const c = seed(3); // budget 1, no IPS-N ranks
    expect(take(c, IPSN_BONUS).ok).toBe(false); // the row the affordance greys locked-prereq
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: BLACKBEARD, rank: 3 }).ok).toBe(true);
    expect(take(c, IPSN_BONUS).ok).toBe(true); // now "available"
  });

  test("a take over the per-LL budget is rejected", () => {
    const c = seed(3); // budget 1
    expect(take(c, GMS_BONUS).ok).toBe(true);
    expect(take(c, "cb_auto_stabilizing_hardpoints").ok).toBe(false); // a 2nd GMS bonus busts budget 1
  });

  test("clearing a stale held-invalid bonus round-trips", () => {
    const c = seed(3);
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: BLACKBEARD, rank: 3 }).ok).toBe(true);
    expect(take(c, IPSN_BONUS).ok).toBe(true);
    // Drop the rank — the hold goes stale but is NOT auto-removed (no cascade).
    expect(c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: BLACKBEARD, rank: 2 }).ok).toBe(true);
    const pilot = c.getSnapshot().state.pilots["p1"] as PilotData;
    expect(pilot.coreBonuses).toContain(IPSN_BONUS);
    expect(statusOf(pilot, IPSN_BONUS).state).toBe("held-invalid");
    // The player clears it themselves — a clear never gates.
    expect(c.dispatch({ type: "set_core_bonus", actorId: ACTOR, pilotId: "p1", bonusId: IPSN_BONUS, taken: false }).ok).toBe(true);
    const after = c.getSnapshot().state.pilots["p1"] as PilotData;
    expect(after.coreBonuses).not.toContain(IPSN_BONUS);
  });
});
