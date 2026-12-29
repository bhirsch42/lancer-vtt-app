/**
 * Entry test — `tg_loading` (Missile Rack vertical slice).
 *
 * **Loading is engine-native, not overlay-driven** — the load-bearing finding this entry test
 * proves, not just documents. `weaponProfile.ts`'s `freezeProfileCore` reads `tg_loading`
 * off the raw tag list ONCE, at freeze time, into the frozen `WeaponProfile.loading` flag
 * (`weapon-tag-mechanics` Phase 1); the fire-time consequences — unconditional
 * consume-on-fire (`resolve.ts` emits `resource_set loaded:<key> = 0` on hit OR miss) and
 * the pre-dice fire gate (`economy.ts`'s `checkLoaded`, rejecting a second shot until a
 * mech Stabilizes or a pilot Reloads, `reload.ts`) — never consult the overlay/effects
 * interpreter at all. So the authored entry here is a **recorded `tag` rider** (`mod: {
 * tag: { name: "loading" } }`), the SAME pattern `RECORDED_TAG_RIDERS` already uses for
 * AP/Overkill/Reliable/Limited (`seedEntries.ts` `TAG_AP`/`TAG_OVERKILL`) — auditable
 * provenance for a frozen flag whose mechanism lives elsewhere, never a second gate that
 * would double-apply. The control test below is the proof: the SAME fire-then-reject
 * sequence happens identically with the tg_loading entry ABSENT from the overlay entirely,
 * because `checkLoaded` reads `weapon.loading` + `current.resources` directly and never
 * touches the overlay.
 *
 * Shape mirrors `entries/tags/inaccurate.test.ts` (the H3 reference,
 * `TESTING.md`): reads the SHIPPED sidecar artifact through the schema gate, fixtures a
 * real GMS Loading weapon (the Missile Rack — Auxiliary, 1d3+1 explosive, Blast 1,
 * `tg_loading` its only tag, no core LCP vendored so the stat block is a fixture), fires
 * with scripted dice, and asserts end-state.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { checkLoaded, diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/** The Missile Rack's frozen profile (real GMS stats: 1d3+1 explosive, Blast 1, `tg_loading` its only tag). */
const MISSILE_RACK: WeaponProfile = {
  id: "mw_missile_rack",
  name: "Missile Rack",
  damage: { count: 1, sides: 3, bonus: 1, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
  instanceId: "m:0",
  range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }],
};

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

function placed(id: string, pos: Cell, weapons: WeaponProfile[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** Fire A's Missile Rack at B under a given overlay, apply the steps, return the resulting state. */
function fireMissileRack(overlay: Record<string, OverlayEntry>): EncounterState {
  const state = arena(placed("A", sq(0, 0), [MISSILE_RACK]), placed("B", sq(3, 0), []));
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "m:0", accuracy: 0 }; // MISSILE_RACK's instance key
  // Blast draws its shared damage pools once up front (base 1d3 = 3, crit extension 1d3 = 3), then the d20 (10).
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([3, 3, 10])), actorId: "authority", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return applyResolved(state, r.steps);
}

describe("tg_loading — the Missile Rack consumes on fire and rejects a second shot", () => {
  const shipped = loadEntry("tg_loading");

  test("the shipped entry schema-validates and is a recorded `tag` rider (mechanism rides the frozen profile)", () => {
    expect(shipped).toEqual({ id: "tg_loading", effects: [{ kind: "modifier", mod: { tag: { name: "loading" } } }] });
  });

  test("a pristine Missile Rack is loaded (checkLoaded ok) before firing", () => {
    const state = arena(placed("A", sq(0, 0), [MISSILE_RACK]), placed("B", sq(3, 0), []));
    expect(checkLoaded({ state, attacker: "A" })).toEqual({ ok: true, value: undefined });
  });

  test("firing consumes the Loading state — checkLoaded rejects a second shot with the SAME weapon", () => {
    const overlay = { ...SEED_OVERLAY, tg_loading: shipped };
    const afterFire = fireMissileRack(overlay);
    expect(afterFire.combatants.A!.current.resources).toEqual({ "loaded:m:0": 0 });
    const verdict = checkLoaded({ state: afterFire, attacker: "A" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.error).toMatch(/not loaded \(Loading\)/);
  });

  // ── the load-bearing control: the tag rider is provenance, not the mechanism ──────
  test("control: the SAME fire-then-reject sequence happens with tg_loading ABSENT from the overlay entirely", () => {
    // No `tg_loading` key at all — not even in the seed overlay — proving `checkLoaded` and
    // the consume-on-fire `resource_set` never consult the overlay/effects interpreter;
    // both read the frozen `WeaponProfile.loading` flag and `current.resources` directly.
    const overlayWithoutEntry: Record<string, OverlayEntry> = {};
    const afterFire = fireMissileRack(overlayWithoutEntry);
    expect(afterFire.combatants.A!.current.resources).toEqual({ "loaded:m:0": 0 });
    const verdict = checkLoaded({ state: afterFire, attacker: "A" });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.error).toMatch(/not loaded \(Loading\)/);
  });
});
