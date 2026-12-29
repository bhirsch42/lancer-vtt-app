/**
 * Roster editor flow test — drives the SAME `RemoteRosterController` the editor **kit**
 * (`frontend/src/lib/editor/`) dispatches into, through the headline flow: create pilot →
 * allocate HASE → pick a frame → mount a weapon → read live computed stats. It also
 * asserts the kit's **affordance predicates** (the booleans the `HaseEditor` /
 * `WeaponSlotEditor` / `SystemEditor` leaves use to enable/disable the "+/-" and to gate
 * the pickers) line up with the reducer's actual accept/reject — i.e. the affordances
 * mirror the reducer, and the reducer stays the authority. The kit is now hosted by the
 * unit sheet's EDIT mode (`routes/home/PilotSheetEdit.tsx`); there is no standalone `/roster` route,
 * and this flow tests the controller + affordance logic the kit renders, not any route.
 *
 * There is exactly one roster path (the server-backed shared room). The
 * controller's **optimistic local apply** (what makes the editor feel instant) is a
 * pure-reducer step that needs no websocket or server, so we drive it directly with
 * a no-op fake connection and an explicit actor id. This exercises the exact
 * dispatch/affordance path the page renders; the full server round-trip (reconcile,
 * cross-client per-actor undo/redo) is proven separately by
 * `lib/roster/remoteRoster.integration.test.ts` against the real backend.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import {
  slotSizesForMount,
  weaponFitsSlot,
  modFitsWeapon,
  computeSpMax,
  computeSpUsed,
  haseBudget,
  skillBudget,
  talentBudget,
  rankSum,
  rankCeilingAtLevel,
  MAX_TRIGGER_RANK,
  RosterHistory,
  emptyRoster,
} from "@lancer-vtt/domain";
import {
  RemoteRosterController,
  type RosterConnection,
} from "../lib/roster/remoteRosterController";
import { loadoutPickLock } from "../lib/editor/loadoutPickLock";

const ACTOR = "local";
let _comp: Compendium | undefined;
const comp = (): Compendium => (_comp ??= loadCoreCompendium());

const EVEREST = "mf_standard_pattern_i_everest"; // mounts: Main, Flex, Heavy

/** A no-op transport — these assertions are about the optimistic local apply, not the wire. */
const NULL_CONN: RosterConnection = { send: () => {}, close: () => {}, token: "test-token" };

/**
 * The shared-mode controller, applying optimistically against a fresh empty roster.
 * No welcome handshake is needed: we pass an explicit `actorId` to every dispatch,
 * which is the same code path the editor runs before the server reconciles.
 */
function controller(): RemoteRosterController {
  return new RemoteRosterController(comp(), NULL_CONN);
}

describe("roster editor — headline create→HASE→frame→equip→stats flow", () => {
  test("the full flow produces a live computed stat block", () => {
    const c = controller();

    // 1. create pilot
    expect(
      c.dispatch(
        { type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "Reaper", name: "Jane", owner: ACTOR },
        ACTOR,
      ).ok,
    ).toBe(true);

    // 2. level 2 → grit 1, HASE budget 2 + 2 = 4
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 2 }, ACTOR);
    // 3. allocate HASE exactly to budget: hull 2 / agi 1 / sys 1 = 4. Each dispatch is
    // asserted — an unasserted `dispatch` that the reducer rejects leaves the fixture
    // quietly describing a build the test never actually made.
    for (const [skill, value] of [["hull", 2], ["agi", 1], ["sys", 1]] as const) {
      expect(c.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill, value }, ACTOR).ok).toBe(true);
    }

    // 4. create mech + pick Everest frame
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest" }, ACTOR);
    expect(
      c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }, ACTOR).ok,
    ).toBe(true);

    // 5. mount a Heavy weapon into the Heavy mount (index 2)
    expect(
      c.dispatch(
        { type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" },
        ACTOR,
      ).ok,
    ).toBe(true);

    // live computed stat block — HP = frame.hp + grit + hull*2
    const pilot = c.computePilot("p1")!;
    expect(pilot.grit).toBe(1);
    const mech = pilot.mechs.find((m) => m.id === "m1")!;
    expect(mech.stats.hp).toBeGreaterThan(0);
    // Everest base hp 10 + grit 1 + hull(2)*2 = 15
    expect(mech.stats.hp).toBe(15);
    expect(mech.stats.evasion).toBeGreaterThan(0);
    expect(mech.stats.spMax).toBeGreaterThan(0);

    // the mech's mount layout materialized from the frame (Main, Flex, Heavy)
    const m = c.getSnapshot().state.pilots["p1"]!.mechs[0]!;
    expect(m.loadouts[0]!.mounts.map((mt) => mt.type)).toEqual(["Main", "Flex", "Heavy"]);
    expect(m.loadouts[0]!.mounts[2]!.slots[0]!.weaponId).toBe("mw_heavy_machine_gun");
  });

  test("HASE '+' affordance mirrors the budget: disabled at the cap, reducer rejects past it", () => {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    // level 0 → budget 2
    const skills = () => c.getSnapshot().state.pilots["p1"]!.mechSkills;
    const allocated = () => skills().hull + skills().agi + skills().sys + skills().eng;
    // Read the budget off the shared helper, never a formula re-typed here — a hand-rolled
    // `N + level` in a test is how the HASE off-by-one survived so long (`budgets.levelChart.test.ts`).
    const budget = () => haseBudget(c.getSnapshot().state.pilots["p1"]!);

    c.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 2 }, ACTOR);
    // now allocated == budget (2 == 2): the UI disables every "+"
    expect(allocated()).toBe(budget());
    const atBudget = allocated() >= budget();
    const canIncEng = skills().eng < 6 && !atBudget; // the exact predicate roster.tsx uses
    expect(canIncEng).toBe(false);

    // and the reducer is the wall: a "+" that slipped past is rejected, state untouched
    const res = c.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "eng", value: 1 }, ACTOR);
    expect(res.ok).toBe(false);
    expect(skills().eng).toBe(0);
  });

  test("size-fit affordance excludes oversized weapons; reducer rejects an oversized equip", () => {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "E" }, ACTOR);
    c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }, ACTOR);

    // The Main mount (index 0): its slot fitting size, per the table the UI reads.
    const mainFitting = slotSizesForMount("Main")![0]!; // "Main"
    const hmg = comp().getById("weapon", "mw_heavy_machine_gun") as { mount?: string };
    // The UI's picker filter: a Heavy weapon must NOT appear in a Main slot's options.
    expect(weaponFitsSlot(mainFitting, hmg.mount)).toBe(false);

    // The reducer agrees — equipping the Heavy weapon into the Main mount is rejected.
    const res = c.dispatch(
      { type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: "mw_heavy_machine_gun" },
      ACTOR,
    );
    expect(res.ok).toBe(false);

    // A Main-size weapon the picker WOULD offer fits and is accepted.
    const mains = comp()
      .list("weapon")
      .filter((w) => weaponFitsSlot(mainFitting, (w as { mount?: string }).mount));
    expect(mains.length).toBeGreaterThan(0);
    const okRes = c.dispatch(
      { type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: mains[0]!.id },
      ACTOR,
    );
    expect(okRes.ok).toBe(true);
  });

  test("one-per-slot: an occupied slot's equip is rejected (UI shows unequip instead)", () => {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "E" }, ACTOR);
    c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }, ACTOR);
    c.dispatch(
      { type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" },
      ACTOR,
    );
    // The UI renders an Unequip control for an occupied slot rather than a picker;
    // a second equip into the same slot is a reducer rejection.
    const res = c.dispatch(
      { type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" },
      ACTOR,
    );
    expect(res.ok).toBe(false);
  });

  test("skill triggers: editable through the same reducer; '+' affordance mirrors the 4+level budget", () => {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    // level 0 → skill budget 4
    const pilot = () => c.getSnapshot().state.pilots["p1"]!;
    expect(skillBudget(pilot())).toBe(4);

    // Allocate the same set_skill_trigger commands the UI dispatches. At LL0 the RAW shape
    // is four *distinct* +2 triggers — every key is pinned to rank I — so the 4-rank budget
    // is filled by four keys, not by concentrating ranks in fewer.
    expect(c.dispatch({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_assault", rank: 1 }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_charm", rank: 1 }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_blow_something_up", rank: 1 }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_spot", rank: 1 }, ACTOR).ok).toBe(true);
    // total ranks == budget (4): the editor's chosen-rank map holds exactly the keys we set.
    expect(pilot().skills).toEqual({ sk_assault: 1, sk_charm: 1, sk_blow_something_up: 1, sk_spot: 1 });
    expect(rankSum(pilot().skills)).toBe(skillBudget(pilot()));

    // The UI's "+" affordance for ANY trigger is now off — the exact predicate the component
    // uses, including the LL0 rank ceiling (which alone would already disable it here).
    const atBudget = rankSum(pilot().skills) >= skillBudget(pilot());
    const someRank = pilot().skills["sk_assault"] ?? 0;
    const canIncAssault = someRank < rankCeilingAtLevel(pilot().level, MAX_TRIGGER_RANK) && !atBudget;
    expect(canIncAssault).toBe(false);

    // And the reducer is the wall: a "+" that slipped past budget is rejected, state untouched.
    const over = c.dispatch({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_act_unseen_or_unheard", rank: 1 }, ACTOR);
    expect(over.ok).toBe(false);
    expect(pilot().skills["sk_act_unseen_or_unheard"]).toBeUndefined();

    // rank 0 removes the key (the stepper's "−" to zero), via the same command.
    expect(c.dispatch({ type: "set_skill_trigger", actorId: ACTOR, pilotId: "p1", skillId: "sk_charm", rank: 0 }, ACTOR).ok).toBe(true);
    expect(pilot().skills["sk_charm"]).toBeUndefined();
  });

  test("talents: editable through the same reducer; '+' affordance mirrors the 3+level budget and the per-talent rank ceiling", () => {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 1 }, ACTOR); // talent budget 3 + 1 = 4
    const pilot = () => c.getSnapshot().state.pilots["p1"]!;
    expect(talentBudget(pilot())).toBe(4);

    const ace = comp().getById("talent", "t_ace") as { ranks: unknown[] };
    const aceMax = ace.ranks.length; // 3

    // Allocate via the same set_talent_rank command the UI dispatches.
    expect(c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_ace", rank: 3 }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_bonded", rank: 1 }, ACTOR).ok).toBe(true);
    expect(pilot().talents).toEqual({ t_ace: 3, t_bonded: 1 });
    expect(rankSum(pilot().talents)).toBe(talentBudget(pilot())); // 4 == 4

    // UI "+" for Ace is off because it is BOTH at its per-talent ceiling and at budget — the component's predicate.
    const aceRank = pilot().talents["t_ace"] ?? 0;
    const atBudget = rankSum(pilot().talents) >= talentBudget(pilot());
    const canIncAce = aceRank < aceMax && !atBudget;
    expect(canIncAce).toBe(false);

    // The reducer is the wall on BOTH gates:
    // (a) over-budget: another talent rank past the 3+level total is rejected.
    expect(c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_brawler", rank: 1 }, ACTOR).ok).toBe(false);
    expect(pilot().talents["t_brawler"]).toBeUndefined();
    // (b) over the per-talent rank ceiling: rank > ranks.length is rejected even with budget room.
    c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_ace", rank: 0 }, ACTOR); // free budget
    expect(c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_bonded", rank: aceMax + 1 }, ACTOR).ok).toBe(false);
  });

  // ── Systems + weapon mods ────────────────────────────────────────────────────

  /** Build an Everest (frame SP 6 at level 0) ready to equip systems/mods. */
  function everestController(): RemoteRosterController {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "E" }, ACTOR);
    c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }, ACTOR);
    return c;
  }
  const mechOf = (c: RemoteRosterController) =>
    c.getSnapshot().state.pilots["p1"]!.mechs.find((m) => m.id === "m1")!;
  const pilotOf = (c: RemoteRosterController) => c.getSnapshot().state.pilots["p1"]!;

  test("systems: SP-remaining affordance filters the picker; reducer rejects an over-budget equip", () => {
    const c = everestController();
    // The cloaking field is licensed (Swallowtail III) — earn the rank so the equip
    // gate lets it through. Swallowtail III costs 3 license ranks, so the pilot must be
    // level 3 (per-LL budget = level); at L3 the Everest spMax rises to 8.
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 3 }, ACTOR);
    c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "swallowtail", rank: 3 }, ACTOR);

    // The SP budget is read from the SAME shared helpers the component uses
    // (`computeSpMax`/`computeSpUsed`) — Everest sp 8 at level 3, nothing equipped yet.
    expect(computeSpMax(mechOf(c), pilotOf(c), comp())).toBe(8);
    expect(computeSpUsed(mechOf(c), pilotOf(c), comp())).toBe(0);

    // Fill the budget: 4 + 1 + 1 + 1 + 1 = 8 SP exactly (the extra fillers are GMS).
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_lb_oc_cloaking_field" }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_personalizations" }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_custom_paint_job" }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_expanded_compartment" }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_manipulators" }, ACTOR).ok).toBe(true);
    expect(mechOf(c).loadouts[0]!.systems).toEqual(["ms_lb_oc_cloaking_field", "ms_personalizations", "ms_custom_paint_job", "ms_expanded_compartment", "ms_manipulators"]);

    // Budget is now full — the exact `spRemaining` the component computes is 0.
    const spRemaining = computeSpMax(mechOf(c), pilotOf(c), comp()) - computeSpUsed(mechOf(c), pilotOf(c), comp());
    expect(spRemaining).toBe(0);

    // The picker's affordance predicate (offer a system only if its sp fits the
    // remaining budget) now excludes a 3-SP system… (GMS, so it's the SP gate being
    // tested here, not the license gate).
    const pricey = comp().getById("system", "ms_type_i_flight_system") as { sp: number };
    const offered = ((pricey.sp ?? 0) <= spRemaining); // the component's filter
    expect(offered).toBe(false);

    // …and the reducer is the wall: an over-budget equip that slipped past is rejected.
    const res = c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_type_i_flight_system" }, ACTOR);
    expect(res.ok).toBe(false);
    expect(mechOf(c).loadouts[0]!.systems).toHaveLength(5); // state untouched
  });

  test("system bonus flows into the computed stat block; SP used reflects the equip", () => {
    const c = everestController();
    const hp0 = c.computePilot("p1")!.mechs[0]!.stats.hp;
    const spUsed0 = c.computePilot("p1")!.mechs[0]!.stats.spUsed;

    // ms_personalizations grants hp +2 (sp 1) — the bonus seam.
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_personalizations" }, ACTOR).ok).toBe(true);

    const computed = c.computePilot("p1")!.mechs[0]!;
    expect(computed.stats.hp).toBe(hp0 + 2);          // bonus flowed through compute.ts
    expect(computed.stats.spUsed).toBe(spUsed0 + 1);  // SP charged
  });

  test("mods: type-fit affordance offers only Cannon-compatible mods; reducer rejects an incompatible one", () => {
    const c = everestController();
    // wm_supermassive_mod is licensed (Caliban I) — earn the rank so the equip gate
    // lets it through (level 1 affords the single Caliban rank).
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 1 }, ACTOR);
    c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "caliban", rank: 1 }, ACTOR);
    // Mount a Heavy machine gun (type Cannon) into the Heavy mount (index 2).
    c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" }, ACTOR);
    const hostType = (comp().getById("weapon", "mw_heavy_machine_gun") as { type?: string }).type;
    expect(hostType).toBe("Cannon");

    // The component's mod picker filters by `modFitsWeapon(hostType, mod.allowed_types)`.
    // A Cannon-allowed mod is offered; a Melee-only mod is excluded.
    const cannonMod = comp().getById("mod", "wm_supermassive_mod") as { allowed_types?: string[] };
    const meleeMod = comp().getById("mod", "wm_thermal_charge") as { allowed_types?: string[] };
    expect(modFitsWeapon(hostType, cannonMod.allowed_types)).toBe(true);
    expect(modFitsWeapon(hostType, meleeMod.allowed_types)).toBe(false);

    // The reducer agrees: the incompatible (Melee-only) mod is rejected on the Cannon.
    expect(c.dispatch({ type: "attach_mod", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, modId: "wm_thermal_charge" }, ACTOR).ok).toBe(false);
    expect(mechOf(c).loadouts[0]!.mounts[2]!.slots[0]!.modId ?? null).toBeNull();

    // The compatible mod attaches, charging its SP through the host weapon.
    expect(c.dispatch({ type: "attach_mod", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, modId: "wm_supermassive_mod" }, ACTOR).ok).toBe(true);
    expect(mechOf(c).loadouts[0]!.mounts[2]!.slots[0]!.modId).toBe("wm_supermassive_mod");
    // wm_supermassive_mod sp 1, charged through the host weapon (TotalSP).
    expect(c.computePilot("p1")!.mechs[0]!.stats.spUsed).toBe(1);
  });

  test("a mod's SP is gated against the remaining budget (the picker's affordance)", () => {
    const c = everestController();
    // Both the SP-burn system (cloaking → Swallowtail III) and the over-budget mod
    // (uncle-class comp/con → Raleigh III) are licensed; earn both ranks so the only
    // wall the over-budget mod hits is the SP gate, not the license gate. 3 + 3 = 6
    // license ranks ⇒ level 6, where the Everest spMax is 9.
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 6 }, ACTOR);
    c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "swallowtail", rank: 3 }, ACTOR);
    c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "raleigh", rank: 3 }, ACTOR);
    c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" }, ACTOR);
    // Burn 8 of 9 SP across systems so only 1 SP remains (cloaking 4 + 1 + GMS 3).
    c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_lb_oc_cloaking_field" }, ACTOR);  // sp 4
    c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_personalizations" }, ACTOR);       // sp 1
    c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_type_i_flight_system" }, ACTOR);   // sp 3 (GMS)
    const spRemaining = computeSpMax(mechOf(c), pilotOf(c), comp()) - computeSpUsed(mechOf(c), pilotOf(c), comp());
    expect(spRemaining).toBe(1);

    // wm_supermassive_mod (sp 1, Cannon-allowed) still fits; a 3-SP Cannon mod does not.
    const cheap = comp().getById("mod", "wm_supermassive_mod") as { sp: number; allowed_types?: string[] };
    const pricey = comp().getById("mod", "wm_uncle_class_comp_con") as { sp: number; allowed_types?: string[] };
    const hostType = "Cannon";
    // The component offers a mod only when it BOTH type-fits AND its sp fits remaining.
    expect(modFitsWeapon(hostType, cheap.allowed_types) && cheap.sp <= spRemaining).toBe(true);
    expect(modFitsWeapon(hostType, pricey.allowed_types) && pricey.sp <= spRemaining).toBe(false);

    // The reducer is the wall: the over-budget mod is rejected.
    expect(c.dispatch({ type: "attach_mod", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, modId: "wm_uncle_class_comp_con" }, ACTOR).ok).toBe(false);
  });

  test("undo/redo ride the command bus for system equip + mod attach", () => {
    // The /roster Undo/Redo buttons dispatch to the SAME per-actor command authority
    // the server runs (`RosterHistory` over `applyRoster` — the controller wraps it,
    // the server owns the live stacks). The optimistic controller's undo is a server
    // round-trip (proven over real ws in `lib/roster/remoteRoster.integration.test.ts`);
    // here we drive that authority directly to prove system equip + mod attach get a
    // working inverse "for free" off the command bus.
    const h = new RosterHistory(emptyRoster(), comp());
    const ev = (cmd: Parameters<RosterHistory["applyCommand"]>[0]) =>
      expect(h.applyCommand(cmd, ACTOR).ok).toBe(true);

    ev({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR });
    // wm_supermassive_mod is licensed (Caliban I) — earn the rank (level 1 affords it)
    // so the attach_mod below passes the equip gate.
    ev({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 1 });
    ev({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "E" });
    ev({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST });
    ev({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "caliban", rank: 1 });
    ev({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" });
    ev({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: "ms_personalizations" });
    ev({ type: "attach_mod", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, modId: "wm_supermassive_mod" });

    const loadout = () => h.state.pilots["p1"]!.mechs[0]!.loadouts[0]!;
    expect(loadout().systems).toEqual(["ms_personalizations"]);
    expect(loadout().mounts[2]!.slots[0]!.modId).toBe("wm_supermassive_mod");

    // attach_mod and equip_system are both mech build edits → the `mech:m1` scope
    // (roster-scoped-undo). Undo the mod attach → modId clears, system stays.
    const MECH = "mech:m1";
    expect(h.undo(ACTOR, MECH).ok).toBe(true);
    expect(loadout().mounts[2]!.slots[0]!.modId ?? null).toBeNull();
    expect(loadout().systems).toEqual(["ms_personalizations"]);

    // Undo the system equip → systems empty.
    expect(h.undo(ACTOR, MECH).ok).toBe(true);
    expect(loadout().systems).toEqual([]);

    // Redo both → back to system equipped + mod attached.
    expect(h.redo(ACTOR, MECH).ok).toBe(true);
    expect(loadout().systems).toEqual(["ms_personalizations"]);
    expect(h.redo(ACTOR, MECH).ok).toBe(true);
    expect(loadout().mounts[2]!.slots[0]!.modId).toBe("wm_supermassive_mod");
  });

  test("stats recompute live as HASE changes (the headline payoff)", () => {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 4 }, ACTOR);
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "E" }, ACTOR);
    c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }, ACTOR);

    const hp0 = c.computePilot("p1")!.mechs[0]!.stats.hp;
    c.dispatch({ type: "set_mech_skill", actorId: ACTOR, pilotId: "p1", skill: "hull", value: 2 }, ACTOR);
    const hp1 = c.computePilot("p1")!.mechs[0]!.stats.hp;
    // +2 hull → +4 HP (hull*2)
    expect(hp1 - hp0).toBe(4);
  });
});

// ── Loadout-invariant pick affordance (unique-tag-enforcement + superheavy-bracing) ──
//
// The kit's weapon/system/mod pickers grey out a pick that would install a 2nd copy of a
// Unique item, a 2nd AI system, or break Superheavy bracing, via `loadoutPickLock` — which
// REUSES the SAME `checkLoadoutInvariants` seam the reducer's three equip rules call (it
// tentatively builds `nextMech` and asks if the result is legal; no parallel rule). These
// tests pin the affordance predicate the pickers use against the reducer's actual
// accept/reject: a greyed pick is exactly the equip the wall rejects, and an un-greyed pick
// is accepted.
describe("editor — loadout pick affordance mirrors checkLoadoutInvariants", () => {
  // mw_autopod: Goblin@1 (license, granted below), mount Main, tg_unique — fits Everest
  // mount 0 (Main) + 1 (Flex). NOT talent-gear — swapped from the OLD fixture weapon
  // mw_fuel_rod_gun, which `talent-integrated-gear-auto-grant`'s D3 gate now hard-blocks
  // from manual equip entirely (talent-**integrated**, auto-granted at spawn — never
  // manually equippable at any rank), so it can no longer serve as a "manually equip a
  // Unique weapon" fixture. mw_autopod is the only other core `tg_unique` weapon.
  const W_UNIQUE = "mw_autopod";
  // ms_personalizations: GMS, tg_unique (NOT tg_ai) — isolates the Unique tenant.
  const SYS_UNIQUE = "ms_personalizations";
  // ms_cable_winch_system: Lancaster@1 (license, granted in the one test that uses it), tags: []
  // — NOT tg_unique / NOT tg_ai — the control (a 2nd copy is legal). `ms_walking_armory_1` can't
  // serve here: the talent-integrated systems gate hard-blocks it from manual equip entirely
  // (talent-**integrated**, auto-granted at spawn — never manually equippable at any rank,
  // mirroring the weapon-side W_UNIQUE choice above). Every core GMS-license system carries
  // `tg_unique`, so the plain control has to be a licensed-manufacturer item instead;
  // `ms_cable_winch_system` is the cheapest (sp 1, license_level 1) with an empty tag list.
  const SYS_PLAIN = "ms_cable_winch_system";
  // Two DIFFERENT GMS AI systems (tg_ai) — different ids, so the AI tenant (not Unique) bites.
  const AI_1 = "ms_technophile_1";
  const AI_2 = "ms_technophile_2";
  // Weapons for the Superheavy-bracing tenant. W_SUPER only fits the Heavy mount (2); bracing
  // then needs one of the other two Everest mounts left empty.
  const W_MAIN = "mw_assault_rifle"; // size Main → Main mount (0)
  const W_AUX = "mw_missile_rack"; // size Auxiliary → Flex mount (1)
  const W_SUPER = "mw_cyclone_pulse_rifle"; // size Superheavy → Heavy mount (2)

  function everest(): RemoteRosterController {
    const c = controller();
    c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "R", name: "", owner: ACTOR }, ACTOR);
    // AI_1/AI_2 (ms_technophile_1/2) and SYS_PLAIN (ms_walking_armory_1) are ALSO
    // talent-gear (Technophile r1+r2 / Walking Armory r1, talent-gear-gating) — grant
    // both up front so the invariant tenants under test (Unique/AI/Superheavy) are what
    // a rejection is attributed to, not the talent-rank gate. W_UNIQUE (mw_autopod) is
    // license-gated (Goblin), not talent-gated — its rank is granted separately below.
    c.dispatch({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 3 }, ACTOR);
    c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_technophile", rank: 2 }, ACTOR);
    c.dispatch({ type: "set_talent_rank", actorId: ACTOR, pilotId: "p1", talentId: "t_walking_armory", rank: 1 }, ACTOR);
    c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "goblin", rank: 1 }, ACTOR);
    c.dispatch({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "E" }, ACTOR);
    c.dispatch({ type: "select_frame", actorId: ACTOR, pilotId: "p1", mechId: "m1", frameId: EVEREST }, ACTOR);
    return c;
  }
  const mech = (c: RemoteRosterController) => c.getSnapshot().state.pilots["p1"]!.mechs[0]!;
  const pilot = (c: RemoteRosterController) => c.getSnapshot().state.pilots["p1"]!;

  test("a 2nd copy of a Unique system is greyed; the reducer rejects it; a non-unique 2nd copy is not", () => {
    const c = everest();
    // SYS_PLAIN (ms_cable_winch_system) needs Lancaster@1 — granted here only, not in the
    // shared `everest()` fixture, so the other tests' SP/license state stays untouched.
    c.dispatch({ type: "set_license_rank", actorId: ACTOR, pilotId: "p1", licenseId: "lancaster", rank: 1 }, ACTOR);
    // First copy is free — the affordance does NOT grey it.
    expect(loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate: { surface: "system", id: SYS_UNIQUE }, compendium: comp() })).toBeNull();
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: SYS_UNIQUE }, ACTOR).ok).toBe(true);

    // A 2nd copy: the affordance greys it (Unique reason) AND the reducer is the wall.
    const lock = loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate: { surface: "system", id: SYS_UNIQUE }, compendium: comp() });
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Unique");
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: SYS_UNIQUE }, ACTOR).ok).toBe(false);

    // Control: a NON-unique system has no lock and a 2nd copy is accepted by the reducer.
    expect(loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate: { surface: "system", id: SYS_PLAIN }, compendium: comp() })).toBeNull();
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: SYS_PLAIN }, ACTOR).ok).toBe(true);
    expect(loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate: { surface: "system", id: SYS_PLAIN }, compendium: comp() })).toBeNull();
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: SYS_PLAIN }, ACTOR).ok).toBe(true);
  });

  test("a 2nd (different) AI system is greyed with the AI reason; the reducer rejects it", () => {
    const c = everest();
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: AI_1 }, ACTOR).ok).toBe(true);

    // The 2nd AI system: a DIFFERENT id, so it's the AI tenant — not Unique — that bites.
    const lock = loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate: { surface: "system", id: AI_2 }, compendium: comp() });
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("AI");
    expect(c.dispatch({ type: "equip_system", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", systemId: AI_2 }, ACTOR).ok).toBe(false);
  });

  test("a 2nd copy of a Unique weapon in a DIFFERENT mount slot is greyed; the reducer rejects it", () => {
    const c = everest();
    // First copy into the Main mount (index 0).
    expect(c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: W_UNIQUE }, ACTOR).ok).toBe(true);

    // The picker for the (empty) Flex mount (index 1) greys the same Unique weapon —
    // the affordance tests the candidate IN that slot, matching the reducer's nextMech.
    const lock = loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate: { surface: "weapon", mountIdx: 1, slotIdx: 0, id: W_UNIQUE }, compendium: comp() });
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Unique");
    expect(c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 1, slotIdx: 0, weaponId: W_UNIQUE }, ACTOR).ok).toBe(false);

    // No-op: the Flex slot stays empty (the wall held).
    expect(mech(c).loadouts[0]!.mounts[1]!.slots[0]!.weaponId ?? null).toBeNull();
  });

  test("a Superheavy with no other mount free is greyed (bracing); the reducer rejects it; freeing a mount un-greys it", () => {
    const c = everest();
    // Fill Main (0) and Flex (1) — every other mount is now occupied, none free to brace.
    expect(c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN }, ACTOR).ok).toBe(true);
    expect(c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 1, slotIdx: 0, weaponId: W_AUX }, ACTOR).ok).toBe(true);

    // The Heavy mount (2) picker greys the Superheavy — no mount left to brace — and the wall rejects.
    const candidate = { surface: "weapon" as const, mountIdx: 2, slotIdx: 0, id: W_SUPER };
    const lock = loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate, compendium: comp() });
    expect(lock).not.toBeNull();
    expect(lock!.label).toContain("Superheavy");
    expect(c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER }, ACTOR).ok).toBe(false);

    // Free the Flex mount (1): now there's a mount to brace → the affordance un-greys and the equip is accepted.
    expect(c.dispatch({ type: "unequip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 1, slotIdx: 0 }, ACTOR).ok).toBe(true);
    expect(loadoutPickLock({ pilot: pilot(c), mech: mech(c), candidate, compendium: comp() })).toBeNull();
    expect(c.dispatch({ type: "equip_weapon", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER }, ACTOR).ok).toBe(true);
    expect(mech(c).loadouts[0]!.mounts[2]!.slots[0]!.weaponId).toBe(W_SUPER);
  });
});
