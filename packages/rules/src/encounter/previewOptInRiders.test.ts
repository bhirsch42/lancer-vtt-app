/**
 * The pure ENUMERATION proof for `previewOptInRiders` (`resolve.ts`), kept deliberately SEPARATE
 * from any real `resolve()` application (as `resolve.optIn.test.ts`'s own header echoes): a
 * projection that
 * enumerates a `requiresOptIn` rider correctly while the engine gate ignores the key, or vice
 * versa, must not be able to pass as one green. This file only calls `previewOptInRiders` — it
 * never fires an attack.
 *
 * The fixture is deliberately a PILOT-borne (talent) handler, not a weapon-borne one — mirroring
 * `t_stormbringer:1`'s real shape (a talent, gathered via `gatherPilotHandlers`, which carries NO
 * per-weapon knowledge of its own). `gatherHandlers` (the weapon-borne gather) already narrows to
 * a specific weapon's own overlay entry; a pilot-borne clause is reachable for EVERY weapon the
 * attacker owns unless `previewOptInRiders` itself filters by the clause's `match.weaponType` —
 * so this fixture is what actually exercises `attackMatchAdmitsWeapon` (`family.ts`), not the
 * weaker case a weapon-borne clause would give for free.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { previewOptInRiders } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

const LAUNCHER: WeaponProfile = {
  id: "mw_test_launcher",
  name: "Test Launcher",
  type: "Launcher",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};
const RIFLE: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  type: "Rifle",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

const TALENT_ID = "t_test_optin_talent:1";
const RIDER_NAME = "test_optin_launcher_rider";
function talentEntry(optInDefault?: boolean): OverlayEntry {
  return {
    id: TALENT_ID,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", hit: true, weaponType: "Launcher" },
        requiresOptIn: true,
        name: RIDER_NAME,
        ...(optInDefault !== undefined ? { optInDefault } : {}),
        effect: [{ op: "add_status", status: "Prone", target: "target" }],
      },
    ],
  };
}

function mech(id: string, weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc",
      weapons,
      pilotEffectIds: [TALENT_ID],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("previewOptInRiders — pure enumeration (optional-effect-prompts Phase 2)", () => {
  test("a Launcher weapon gets the rider projected; the weapon's own key is the answer key", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: talentEntry() };
    const s = arena(mech("A", [LAUNCHER, RIFLE]));
    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: "mw_test_launcher", overlay });
    expect(riders).toEqual([{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: false }]);
  });

  test("NEGATIVE CONTROL — the same attacker's non-Launcher weapon gets NOTHING projected: this is what proves weapon `match` is honoured, not every rider listed unconditionally", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: talentEntry() };
    const s = arena(mech("A", [LAUNCHER, RIFLE]));
    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: "mw_test_rifle", overlay });
    expect(riders).toEqual([]);
  });

  test("optInDefault: true round-trips into the preview (D9 — the UI pre-fill value, not an engine assumption)", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: talentEntry(true) };
    const s = arena(mech("A", [LAUNCHER]));
    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: "mw_test_launcher", overlay });
    expect(riders).toEqual([{ key: `optIn:${RIDER_NAME}`, name: RIDER_NAME, optInDefault: true }]);
  });

  test("a plain (non-requiresOptIn) attack-family talent handler is never surfaced here", () => {
    const plainEntry: OverlayEntry = {
      id: TALENT_ID,
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true, weaponType: "Launcher" }, effect: [{ op: "add_status", status: "Prone", target: "target" }] }],
    };
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: plainEntry };
    const s = arena(mech("A", [LAUNCHER]));
    const riders = previewOptInRiders({ state: s, attackerId: "A", weapon: "mw_test_launcher", overlay });
    expect(riders).toEqual([]);
  });

  test("an unknown attacker id returns an empty array rather than throwing", () => {
    const overlay = { ...SEED_OVERLAY, [TALENT_ID]: talentEntry() };
    const s = arena(mech("A", [LAUNCHER]));
    expect(previewOptInRiders({ state: s, attackerId: "GHOST", weapon: "mw_test_launcher", overlay })).toEqual([]);
  });
});
