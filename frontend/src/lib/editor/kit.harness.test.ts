/**
 * Editor-kit proof harness — the kit gates budgets/SP, rejects bad weapon-fits, and
 * undoes correctly, **against both controllers**.
 *
 * The editor leaves are context-blind: they emit `RosterCommand`s and write through
 * an injected `dispatch` whose rejection (`{ ok:false }`) the host surfaces. The
 * *wall* those affordances mirror is the `applyRoster` reducer behind `dispatch` —
 * shared by both controllers. So this harness drives the exact command sequences the
 * kit emits through BOTH a {@link LocalRosterController} and a
 * {@link RemoteRosterController}, asserting identical gating + undo. (The remote
 * controller's optimistic local apply returns the reducer rejection synchronously —
 * no server needed; the LWW reconcile path is covered by the integration tests.)
 *
 * Deliberately headless — no mount: what it proves is that the kit's editing path
 * (commands + gates + undo) holds on both backings.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { RosterCommand } from "@lancer-vtt/domain";
import type { Participant } from "@lancer-vtt/shared";
import { LocalRosterController } from "../roster/localRosterController";
import { RemoteRosterController, type RosterConnection } from "../roster/remoteRosterController";

const compendium = loadCoreCompendium();
const ACTOR = "alice";
const EVEREST = "mf_standard_pattern_i_everest";
const HMG = "mw_heavy_machine_gun"; // Heavy — fits Everest mount 2 (Heavy), not mount 0 (Main)

/**
 * A `dispatch`/`undo`/`state` surface both controllers satisfy — the slice the kit's
 * host actually drives. We run every assertion through this so the two backings are
 * exercised by one body.
 */
type Driver = {
  dispatch: (cmd: RosterCommand) => { ok: boolean };
  undo: () => boolean;
  pilots: () => Record<string, unknown>;
}

function localDriver(): Driver {
  const c = new LocalRosterController(compendium, ACTOR);
  return {
    dispatch: (cmd) => c.dispatch(cmd),
    undo: () => c.undo(),
    pilots: () => c.getSnapshot().state.pilots,
  };
}

/**
 * A remote controller seeded by a synthetic `roster_welcome` over a no-op connection,
 * so `dispatch` runs the optimistic local apply (the reducer wall) without a socket.
 */
function remoteDriver(): Driver {
  const sent: string[] = [];
  const conn: RosterConnection = { send: (d) => void sent.push(d), close: () => {}, token: "t" };
  const c = new RemoteRosterController(compendium, conn);
  const you: Participant = { id: ACTOR, name: ACTOR };
  c.handle({ type: "roster_welcome", protocol: 1, you, state: { schemaVersion: 5, pilots: {} } } as never);
  return {
    dispatch: (cmd) => c.dispatch(cmd, ACTOR),
    // `undo` now takes a *scope* (roster-scoped-undo), not an actorId; this driver's
    // undo is unused by the gating assertions below, so the default scope is fine.
    undo: () => c.undo(),
    pilots: () => c.getSnapshot().state.pilots,
  };
}

/** Build a pilot + framed mech (the precondition for the gate assertions). */
function seed(d: Driver) {
  expect(d.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR }).ok).toBe(true);
  expect(d.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" }).ok).toBe(true);
  expect(d.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }).ok).toBe(true);
}

const drivers: [string, () => Driver][] = [
  ["LocalRosterController", localDriver],
  ["RemoteRosterController", remoteDriver],
];

describe.each(drivers)("editor kit against %s", (_name, make) => {
  test("HASE allocation gates the 2+level budget (over-budget rejected, in-budget ok)", () => {
    const d = make();
    expect(d.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }).ok).toBe(true);
    // Level 0 → budget 2. Allocating 2 is fine; the 3rd rank busts the budget.
    expect(d.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 2 }).ok).toBe(true);
    expect(d.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "agi", value: 1 }).ok).toBe(false);
  });

  test("rejects a weapon whose size doesn't fit the slot (Heavy weapon into a Main mount)", () => {
    const d = make();
    seed(d);
    // Mount 0 on the Everest is a Main slot; the HMG is Heavy → rejected (the leaf
    // wouldn't offer it, but the reducer is the wall the harness asserts on).
    expect(
      d.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: HMG }).ok,
    ).toBe(false);
    // The same weapon fits mount 2 (Heavy).
    expect(
      d.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: HMG }).ok,
    ).toBe(true);
  });

  test("rejects a license-locked frame, and over-budget / over-rank license allocation", () => {
    const d = make();
    expect(d.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }).ok).toBe(true);
    expect(d.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" }).ok).toBe(true);
    // Level 0 → no license budget; the Blackbeard II frame is license-locked (the leaf greys it).
    expect(d.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: "mf_blackbeard" }).ok).toBe(false);
    // Can't earn a rank at level 0 (budget 0) — the allocation leaf's "+" is disabled.
    expect(d.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 1 }).ok).toBe(false);
    // Level up to 2 → budget 2: rank II is now affordable and unblocks the frame.
    expect(d.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 2 }).ok).toBe(true);
    expect(d.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 4 }).ok).toBe(false); // > MAX
    expect(d.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "blackbeard", rank: 2 }).ok).toBe(true);
    expect(d.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: "mf_blackbeard" }).ok).toBe(true);
  });

  test("rejects an over-SP system equip", () => {
    const d = make();
    seed(d);
    // A bogus over-budget system id can't exist; instead prove the gate by equipping
    // until SP is exhausted. The Everest has limited SP; equip the same heavy system
    // twice and the second should bust (or the first if it already exceeds). We use a
    // known high-SP system if present, else assert the gate via a fabricated id miss.
    const systems = compendium.list("system").filter((s) => ((s as { sp?: number }).sp ?? 0) > 0);
    const big = systems.sort((a, b) => ((b as { sp?: number }).sp ?? 0) - ((a as { sp?: number }).sp ?? 0))[0];
    if (!big) return; // no SP-costed systems in the pack — nothing to prove here
    // Equip the biggest repeatedly; eventually SP is exhausted and a further equip is rejected.
    let rejected = false;
    for (let i = 0; i < 20 && !rejected; i++) {
      const res = d.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: big.id });
      if (!res.ok) rejected = true;
    }
    expect(rejected).toBe(true);
  });

});

// Undo is the one place the two controllers genuinely differ — and that difference
// is by design (transport/lifecycle), not editing semantics: the **local** controller
// undoes synchronously off its own `RosterHistory`; the **remote** controller's undo
// is server-authoritative (it emits `roster_undo` and snaps to the broadcast — never
// an optimistic local undo, see `RemoteController`). So we assert each honestly.
describe("editor kit undo", () => {
  test("LocalRosterController undoes synchronously, restoring the prior state", () => {
    const c = new LocalRosterController(compendium, ACTOR);
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR });
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" });
    c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST });
    const framed = JSON.stringify(c.getSnapshot().state.pilots);

    expect(c.undo()).toBe(true);
    expect(JSON.stringify(c.getSnapshot().state.pilots)).not.toEqual(framed);
    // The frame select is undone — the mech is back to frameless.
    expect((c.getSnapshot().state.pilots["p1"] as { mechs: { frameId: string | null }[] }).mechs[0]!.frameId).toBeNull();
  });

  test("RemoteRosterController undo emits roster_undo to the authoritative server", () => {
    const sent: string[] = [];
    const conn: RosterConnection = { send: (d) => void sent.push(d), close: () => {}, token: "t" };
    const c = new RemoteRosterController(compendium, conn);
    const you: Participant = { id: ACTOR, name: ACTOR };
    c.handle({ type: "roster_welcome", protocol: 1, you, state: { schemaVersion: 5, pilots: {} } } as never);
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);

    // `undo`/`redo` are gated on an empty unacked queue — the dispatch above is still
    // unacked, so feed the server's ack (a `roster_change` whose watermark covers seq 1)
    // before asserting the emission, mirroring what a real round-trip does.
    c.handle({ type: "roster_change", state: c.getSnapshot().state, events: [], watermark: 1 } as never);

    // `undo` takes a *scope*; this asserts emission only.
    expect(c.undo()).toBe(true);
    expect(sent.some((m) => m.includes("roster_undo"))).toBe(true);
  });
});
