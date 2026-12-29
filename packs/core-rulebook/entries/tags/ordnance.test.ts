/**
 * Entry test — `tg_ordnance` (Anti-Materiel Rifle / Howitzer / Rocket Propelled Grenade).
 *
 * **Diverges from the `tg_inaccurate` template on purpose.** Ordnance's THREE RAW clauses
 * (RAW Core p.105 — the fire-before-move/actions window, the can't-target-engaged reject, the
 * no-Overwatch ban) are already **fully engine-native**: `weapon-tag-mechanics` Phase 3
 * (decisions 6-9) built all three as pre-dice ROOM-level gates —
 * {@link checkOrdnance}/{@link checkOrdnanceWindow} (the turn-virgin firing window),
 * {@link checkOrdnanceEngagement} (pairwise attacker↔target adjacency, never the blanket
 * `Engaged` STATUS), and {@link checkOverwatchRange}'s flat `w?.ordnance` ban — all keyed off
 * the frozen `WeaponProfile.ordnance` boolean ({@link freezeWeaponProfile}, derived from the
 * raw `tg_ordnance` tag's mere PRESENCE, no `{VAL}`). None of these gates run through
 * `resolve()`/`interpretEffect` — the overlay effect interpreter never touches Ordnance at all.
 *
 * So the authored overlay entry is a **recorded tag rider** — pure provenance, no atoms of its
 * own — the same pattern the pre-existing seed entries use for AP/Overkill/Reliable/Limited/
 * Knockback (`packages/rules/src/encounter/effects/seedEntries.ts`): "a tag whose mechanism
 * already rides the frozen weapon profile authors only as a recorded tag rider — NOT a second
 * copy of the mechanism (it would double-apply)" (`AUTHORING-PLAYBOOK.md`). Re-authoring any of
 * the three clauses as `triggered`/`action` atoms would be a **double-apply bug**: the room
 * already rejects the illegal intent before any dice are drawn, so an overlay-side copy would
 * either never fire (the illegal case is already blocked) or duplicate the ban with no player-
 * visible mechanism to hang it on (there's no atom for "reject this resolution intent").
 *
 * The entry test therefore keeps `tg_inaccurate`'s core discipline (load the SHIPPED sidecar +
 * schema-gate it, a real-tag GMS-carrier-shaped fixture, end-state assertions, isolate with a
 * non-Ordnance control) but proves the end-state through the **room-level gate functions**
 * instead of a resolved `to_hit` step, and proves the tag→flag derivation itself
 * ({@link freezeWeaponProfile}) rather than assuming a hand-built `ordnance: true` literal.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RawWeapon } from "@lancer-vtt/rules";
import {
  checkOrdnance,
  checkOrdnanceEngagement,
  checkOverwatchRange,
  freezeWeaponProfile,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/**
 * The Howitzer's raw compendium shape (real GMS carrier; no core LCP is vendored, so this is a
 * fixture stat block — the seed's `mw_sledgehammer` precedent) — carries `tg_ordnance` flat (no
 * `{VAL}`), the same way every published Ordnance weapon does.
 */
const HOWITZER_RAW: RawWeapon = {
  id: "mw_howitzer",
  name: "Howitzer",
  damage: [{ type: "Explosive", val: "3d6+2" }],
  range: [{ type: "Range", val: 8 }, { type: "Blast", val: 3 }],
  tags: [{ id: "tg_ordnance" }],
};

/** The Howitzer's frozen profile, derived through the SAME freeze path shipped data takes. */
const HOWITZER: WeaponProfile = freezeWeaponProfile(HOWITZER_RAW, "fallback", "m:0");

/** A plain (non-Ordnance) rifle at the same instance slot — the control weapon for every clause. */
const PLAIN_RIFLE: WeaponProfile = {
  id: "w_plain_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "m:1",
};

function mech(id: string, weapons: WeaponProfile[], pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { allegiance: "npc", maxHp: 8, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1},
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos,
  };
}

/** An activated `loadout` — `a` is placed mid-turn (a fresh, virgin `activate`-reset budget). */
function activatedLoadout(weapons: WeaponProfile[]): EncounterState {
  let s: EncounterState = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
  return s;
}

/** A square-grid arena: `a` (pc, the Ordnance carrier) at (0,0), `adjacent` (npc, hostile) at (1,0), `distant` (npc, hostile) at (5,0). */
function engagementArena(weapons: WeaponProfile[]): EncounterState {
  let s: EncounterState = emptyEncounter("e", "e", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a", weapons, squareCell(0, 0)) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("adjacent", squareCell(1, 0)) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("distant", squareCell(5, 0)) })).state;
  return s;
}

describe("tg_ordnance — the AMR/Howitzer/RPG's three RAW clauses are engine-native (RAW p.105)", () => {
  const shipped = loadEntry("tg_ordnance");

  test("the shipped entry schema-validates and is the recorded tag rider (no atoms of its own)", () => {
    expect(shipped).toEqual({ id: "tg_ordnance", effects: [{ kind: "modifier", mod: { tag: { name: "ordnance" } } }] });
  });

  test("freezeWeaponProfile derives ordnance: true from the bare tg_ordnance tag — the SAME tag→flag journey shipped data takes", () => {
    expect(HOWITZER.ordnance).toBe(true);
    // Control: a weapon with no tg_ordnance tag freezes with the field omitted entirely.
    const nonOrdnance = freezeWeaponProfile({ id: "w", name: "Bare", damage: [{ type: "Kinetic", val: "1d6" }] }, "fallback");
    expect(nonOrdnance.ordnance).toBeUndefined();
  });

  describe("clause 1 — fires only before the user moves or takes any other action (excepting Protocols)", () => {
    test("fires on a fresh (virgin) turn", () => {
      const s = activatedLoadout([HOWITZER]);
      expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
    });

    test("REJECTED after any action-point spend this turn, naming Ordnance", () => {
      let s = activatedLoadout([HOWITZER]);
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
      const v = checkOrdnance({ state: s, attacker: "a", weapon: "m:0" });
      expect(v.ok).toBe(false);
      if (!v.ok) {
        expect(v.error).toContain("Ordnance");
        expect(v.error).toContain("moves or takes any other action");
      }
    });

    test("REJECTED after a move (Boost)", () => {
      let s = activatedLoadout([HOWITZER]);
      s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "a" })).state;
      expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:0" }).ok).toBe(false);
    });

    test("control: a weapon carrying no tg_ordnance tag is never gated by the firing window", () => {
      let s = activatedLoadout([PLAIN_RIFLE]);
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
      expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
    });
  });

  describe("clause 2 — can't target a unit in engagement with the user's mech (pairwise, never the blanket Engaged status)", () => {
    test("REJECTS targeting a unit adjacent+hostile to the attacker, naming Ordnance + engagement", () => {
      const s = engagementArena([HOWITZER]);
      const v = checkOrdnanceEngagement({ state: s, attacker: "a", target: "adjacent", weapon: "m:0" });
      expect(v.ok).toBe(false);
      if (!v.ok) {
        expect(v.error).toContain("Ordnance");
        expect(v.error).toContain("engagement");
      }
    });

    test("ALLOWS targeting a hostile that is NOT adjacent to the attacker", () => {
      const s = engagementArena([HOWITZER]);
      expect(checkOrdnanceEngagement({ state: s, attacker: "a", target: "distant", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
    });

    test("control: a weapon carrying no tg_ordnance tag is never gated by engagement", () => {
      const s = engagementArena([PLAIN_RIFLE]);
      expect(checkOrdnanceEngagement({ state: s, attacker: "a", target: "adjacent", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
    });
  });

  describe("clause 3 — can never be used for Overwatch", () => {
    test("REJECTS an Overwatch reaction outright, citing RAW p.105 — before range is even measured", () => {
      const s = engagementArena([HOWITZER]);
      const v = checkOverwatchRange({ state: s, attacker: "a", target: "adjacent", weapon: "m:0" });
      expect(v.ok).toBe(false);
      if (!v.ok) {
        expect(v.error).toContain("Ordnance");
        expect(v.error).toContain("Overwatch");
      }
    });

    test("control: a non-Ordnance weapon at the same instance slot Overwatches normally (the ban is Ordnance-specific, not blanket)", () => {
      const s = engagementArena([PLAIN_RIFLE]);
      expect(checkOverwatchRange({ state: s, attacker: "a", target: "adjacent", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
    });
  });
});
