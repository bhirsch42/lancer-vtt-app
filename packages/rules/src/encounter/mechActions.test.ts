import { describe, expect, test } from "bun:test";
import { MECH_ACTIONS, mechActionValueLabel, type MechActionCost } from "./mechActions";

const COSTS: readonly MechActionCost[] = ["Quick", "Full", "Reaction", "Free", "Protocol"];

describe("MECH_ACTIONS — the RAW mech (PC) action catalog (the engine-pending seam)", () => {
  test("every entry is well-formed (stable id, name, RAW cost class, non-empty blurb)", () => {
    expect(MECH_ACTIONS.length).toBeGreaterThan(0);
    for (const a of MECH_ACTIONS) {
      expect(a.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(a.name.length).toBeGreaterThan(0);
      expect(COSTS).toContain(a.cost);
      expect(a.blurb.length).toBeGreaterThan(0);
      expect(["live", "engine-pending"]).toContain(a.status);
    }
  });

  test("ids are unique (each is a usable React/list key + future engine handle)", () => {
    const ids = MECH_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("Skirmish, Boost, Barrage, Ram, Grapple, Improvised Attack, Stabilize, Overcharge, Engage COMP/CON, Take Back Control, Quick Tech, Full Tech, Hide, Search, Prepare, Disengage, Shut Down, Boot Up, Self-Destruct, Dismount, Eject, and Brace are the live actions today", () => {
    // Skirmish (single-weapon attack), Boost (+Speed of move budget), Barrage (the FULL attack —
    // up to two weapons), Ram (the melee control action), Grapple (the melee bind action — the
    // exact `act_ram` attack-spine shape minus the Size gate + damage, on-hit binds both parties:
    // real Engaged + the invented `Grappled` overlay, mutually partner-stamped), Improvised Attack
    // (the melee action attack that DOES deal real weapon damage — 1d6 kinetic on a hit, a FULL
    // action, no Size gate — RAW Core p.71), Stabilize (the FULL self-maintenance action),
    // Overcharge (the reactor push — a one-click free action firing `request_overcharge`), the
    // TECH actions — Quick Tech (arm → pick one of {Bolster, Invade, Lock On, Scan} → target,
    // routed via `quickTechIntent`) + Full Tech (two Quick Tech options, may repeat the same one →
    // one `request_full_tech` bundle) — Hide (a one-click self-only Quick action firing
    // `request_hide`) + Search (arm → the in-panel `SearchChooser` lists Hidden targets within
    // Sensors range → fire `request_search`, the RAW opposed contest) — Disengage (a one-click,
    // self-only Full action firing `request_disengage`) — Shut Down (a one-click, self-only Quick
    // action firing `request_shutdown`) + Boot Up (a one-click, self-only Full action firing
    // `request_boot_up`) + Self-Destruct (a one-click, self-only Quick action firing
    // `request_self_destruct` — arms/re-arms the reactor-meltdown countdown) — Prepare (the RAW
    // hold: arm -> the in-panel `PrepareChooser` collects a readied quick verb + trigger -> one
    // `prepare` command, `projects/prepare-hold-browser-arming.md` Phase 1) — and Brace (the
    // defender's damage-interception Reaction; the built-in reaction registry prompts the
    // defender/GM cross-actor at resolve) — Dismount + Eject (one-click, self-only actions firing
    // `request_dismount`/`request_eject`) — and Engage COMP/CON (a one-click, self-only Protocol
    // firing `request_engage_compcon`, 0 action points, RAW Core p.71) and its undo Take Back
    // Control (`request_take_back_compcon`, Core p.106) are wired to real engine
    // paths; every other verb still resolves manually until the mech turn engine lands.
    const live = MECH_ACTIONS.filter((a) => a.status === "live").map((a) => a.id).sort();
    expect(live).toEqual(["barrage", "boost", "boot_up", "brace", "disengage", "dismount", "eject", "engage_compcon", "full_tech", "grapple", "hide", "improvised_attack", "overcharge", "prepare", "quick_tech", "ram", "search", "self_destruct", "shut_down", "skirmish", "stabilize", "take_back_compcon"]);
  });

  test("the rest of the vocabulary is engine-pending until the mech turn engine lands it", () => {
    const pending = MECH_ACTIONS.filter((a) => a.status === "engine-pending");
    expect(pending.length).toBe(MECH_ACTIONS.length - 22); // all but the 22 live: Skirmish + Boost + Barrage + Ram + Grapple + Improvised Attack + Stabilize + Overcharge + Engage COMP/CON + Take Back Control + Quick Tech + Full Tech + Hide + Search + Prepare + Disengage + Shut Down + Boot Up + Self-Destruct + Dismount + Eject + Brace
  });

  test("carries the PC-only verbs the NPC set lacks (Brace, Overcharge)", () => {
    for (const id of ["brace", "overcharge"]) {
      expect(MECH_ACTIONS.some((a) => a.id === id)).toBe(true);
    }
  });

  test("Boost's value badge resolves to the mech's speed (the one base-derived figure)", () => {
    const boost = MECH_ACTIONS.find((a) => a.id === "boost");
    expect(boost?.value).toBe("speed");
    expect(mechActionValueLabel("speed", { speed: 6 })).toBe("SPD 6");
  });
});
