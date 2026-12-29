/**
 * The room-level **two-command-tier proof** for Executioner's Backswing Cut follow-up. The
 * follow-up is
 * authorized as a FREE, half-damage attack — and the reservation consumed — ONLY on a genuine
 * server-derived reservation match (same weapon INSTANCE ∧ target ≠ the excluded partner ∧ the
 * attacker's own acting turn); every near-miss (forged scale on a plain attack, a mismatched
 * weapon, the excluded target, an off-turn attempt) fails server-side. This is the seam that
 * proves constraints (1) same-weapon, (2) different-target, (3) half-damage are enforced at the
 * room wall, never trusted off the wire (mirrors `encounterRoom.reactionDamageScale.test.ts`).
 *
 * "Free" is proven the honest way: the attacker's default action budget is one Skirmish per turn,
 * so a SECOND ordinary `request_attack` is refused by the once-per-turn wall — the Backswing
 * follow-up resolving where that second attack would be rejected is exactly the free-authorization
 * doing its job. The reservation is seeded directly as a status (its PLANTING is `resolve`'s own
 * engine seam, `resolve.reserveFollowup.test.ts` — this file proves only the CASH-IN gate).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, weaponInstanceKey, type Combatant, type StatusInstance, type WeaponProfile } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  /** The reason on the most recent `encounter_command_rejected`, if any. */
  lastRejection(): string | undefined {
    const hit = [...this.received].reverse().find((m) => m.type === "encounter_command_rejected");
    return hit?.type === "encounter_command_rejected" ? hit.reason : undefined;
  }
}

const RESERVATION = "Backswing Cut Ready";

const BLADE: WeaponProfile = { id: "mw_backswing_blade", name: "Heavy Blade", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const OTHER: WeaponProfile = { id: "mw_other_blade", name: "Other Blade", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const BLADE_KEY = weaponInstanceKey(BLADE);

/** `atk` carries both blades + (optionally) a live reservation pinned to BLADE, excluding `T`. Default budget = 1 Skirmish/turn. */
function mech(id: string, statuses: StatusInstance[] = [], weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

/**
 * `atk` (both blades) + two targets `T` (the excluded partner) and `D` (a different character),
 * both evasion/save 0 so d20=15 hits. The named unit (`activate`, default `atk`) is activated,
 * THEN the reservation is planted via a `status_add` resolution step — the order matters: a
 * `source_next_turn_start` reservation seeded BEFORE `atk`'s turn starts would expire the instant
 * it starts (turn-start = the source's next turn start). Planting it while `atk` is already the
 * active unit models the real flow (an on-hit plants it mid-turn; it lives to the NEXT turn start).
 */
function arena(dice: number[], opts: { reservation?: boolean; activate?: string } = {}): { room: EncounterRoom; aid: string; sock: FakeSocket } {
  const { reservation = true, activate = "atk" } = opts;
  const room = new EncounterRoom({ encounterId: "enc-backswing", initial: emptyEncounter("enc-backswing", "enc-backswing"), dice: scriptedDiceSource(dice) });
  const sock = new FakeSocket();
  const aid = room.join(sock, "a");
  const atk = mech("atk", [], [BLADE, OTHER]);
  const T: Combatant = { ...mech("T"), base: { ...mech("T").base, evasion: 0} };
  const D: Combatant = { ...mech("D"), base: { ...mech("D").base, evasion: 0} };
  for (const c of [atk, T, D]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: activate } });
  if (reservation) {
    // Plant the reservation on atk AFTER activation via a status_add step (the only status path that
    // carries the `weapon` pin — `apply_status` can't). Tagged `kind: "seed"` so `resolutionCount`
    // (attacks only) ignores it.
    room.handle(aid, {
      type: "encounter_command",
      seq: 1,
      command: { type: "apply_resolved", actorId: aid, kind: "seed", steps: [{ op: "status_add", target: "atk", status: RESERVATION, source: "atk", partner: "T", weapon: BLADE_KEY, expiry: { kind: "turn", edge: "start", who: "source" } }] },
    });
  }
  return { room, aid, sock };
}

function skirmish(ctx: { room: EncounterRoom; aid: string }, target: string, weapon: string): void {
  // Decline the target's Brace reaction offer so the attack resolves without halting on a prompt
  // (mirrors `encounterRoom.reactionDamageScale.test.ts`'s own `choices` decline).
  ctx.room.handle(ctx.aid, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: "atk", weapon, target: { kind: "unit", id: target }, accuracy: 0, choices: { [`brace:${target}`]: "decline" } },
  });
}

const resolutionCount = (room: EncounterRoom): number => room.retainedLog().filter((e) => e.tier === "resolution" && e.kind === "attack").length;
const hasReservation = (room: EncounterRoom): boolean => room.state.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION);

describe("EncounterRoom — Backswing Cut follow-up gate (ll0-executioner, decisions/0109)", () => {
  test("genuine match: after the Skirmish is spent, the follow-up at a DIFFERENT target with the SAME weapon resolves FREE + HALF damage, and consumes the reservation", () => {
    // [15,4] first Skirmish at T (full 4), [15,4] the free follow-up at D (halved: ceil(4/2)=2).
    const { room, aid } = arena([15, 4, 15, 4]);
    skirmish({ room, aid }, "T", BLADE.id); // 1st Skirmish (spends the once-per-turn use); T is the excluded partner → NOT a backswing
    expect(resolutionCount(room)).toBe(1);
    expect(room.state.combatants["T"]!.current.hp).toBe(6); // full 4
    expect(hasReservation(room)).toBe(true); // untouched by the attack at the excluded target

    skirmish({ room, aid }, "D", BLADE.id); // the Backswing follow-up — a genuine match
    expect(resolutionCount(room)).toBe(2); // it RESOLVED where a 2nd ordinary Skirmish would be refused (see control below)
    expect(room.state.combatants["D"]!.current.hp).toBe(8); // HALVED: ceil(4/2) = 2
    expect(hasReservation(room)).toBe(false); // consumed as part of the follow-up's own batch
  });

  test("control — the once-per-turn Skirmish wall is real: with NO reservation, a 2nd Skirmish at D is REFUSED (so the match above was the free grant doing its job)", () => {
    const { room, aid } = arena([15, 4, 15, 4], { reservation: false });
    skirmish({ room, aid }, "T", BLADE.id);
    expect(resolutionCount(room)).toBe(1);
    skirmish({ room, aid }, "D", BLADE.id); // no reservation → an ordinary 2nd Skirmish → refused
    expect(resolutionCount(room)).toBe(1); // no second resolution
    expect(room.state.combatants["D"]!.current.hp).toBe(10); // untouched
  });

  test("constraint (1) same-weapon: a follow-up with a DIFFERENT weapon instance does NOT match — refused after the Skirmish is spent", () => {
    const { room, aid, sock } = arena([15, 4, 15, 4]);
    skirmish({ room, aid }, "T", BLADE.id); // opener at the excluded partner → no match, spends the Skirmish
    expect(resolutionCount(room)).toBe(1);
    skirmish({ room, aid }, "D", OTHER.id); // reservation is pinned to BLADE_KEY, not OTHER_KEY
    expect(resolutionCount(room)).toBe(1); // no free authorization → the 2nd Skirmish is refused
    expect(sock.lastRejection()).toContain("once per turn"); // an ordinary 2nd Skirmish — the generic copy stands
    expect(room.state.combatants["D"]!.current.hp).toBe(10);
    expect(hasReservation(room)).toBe(true); // not consumed
  });

  test("constraint (2) different-target: a follow-up at the EXCLUDED partner does NOT match — refused after the Skirmish is spent", () => {
    const { room, aid, sock } = arena([15, 4, 15, 4]);
    skirmish({ room, aid }, "T", BLADE.id); // opener at the excluded partner → no match, spends the Skirmish
    expect(resolutionCount(room)).toBe(1);
    skirmish({ room, aid }, "T", BLADE.id); // target === the reservation's excluded partner → no match
    expect(resolutionCount(room)).toBe(1); // refused
    // …with its OWN reason, not the generic once-per-turn text (`backswing-excluded-target-copy`).
    expect(sock.lastRejection()).toBe("backswing: atk's Backswing Cut follow-up must target a different character than T, the one its triggering hit struck");
    expect(hasReservation(room)).toBe(true);
  });

  test("constraint (3) is server-derived, not wire-trusted: a client-forged damageScale on a plain attack with NO reservation is DROPPED (full damage)", () => {
    const { room, aid } = arena([15, 4], { reservation: false });
    // Forged `damageScale: "half"` on the wire — no reservation grants it, so the server drops it.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: BLADE.id, target: { kind: "unit", id: "T" }, accuracy: 0, damageScale: "half", choices: { "brace:T": "decline" } },
    });
    expect(room.state.combatants["T"]!.current.hp).toBe(6); // full 4, the forged flag never reached resolve()
  });

  test("off-turn: the reservation grants nothing when it is NOT the attacker's acting turn — the follow-up is refused out of turn", () => {
    const { room, aid } = arena([15, 4], { activate: "D" }); // it is D's turn, not atk's
    skirmish({ room, aid }, "D", BLADE.id); // atk (not the acting unit) tries to cash the reservation
    expect(resolutionCount(room)).toBe(0); // refused (out of turn) — the reservation does not bypass the turn wall
    expect(room.state.combatants["D"]!.current.hp).toBe(10);
    expect(hasReservation(room)).toBe(true);
  });

  test("D4 forged-field control: a client-forged consumeReservation on a PLAIN attack with NO reservation does NOT grant a free follow-up — mirrors the damageScale forgery control above, but for the OTHER server-stamped field. A 2nd Skirmish stays refused (matching the once-per-turn wall the genuine-match test proves free authorization against)", () => {
    const { room, aid } = arena([15, 4, 15, 4], { reservation: false });
    skirmish({ room, aid }, "T", BLADE.id); // spends the once-per-turn Skirmish
    expect(resolutionCount(room)).toBe(1);
    // Forge `consumeReservation` directly on the wire intent — no reservation exists anywhere to grant it.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: BLADE.id, target: { kind: "unit", id: "D" }, accuracy: 0, consumeReservation: RESERVATION, choices: { "brace:D": "decline" } },
    });
    expect(resolutionCount(room)).toBe(1); // still refused — the forged field must not survive stampBackswingFollowup's non-match passthrough
    expect(room.state.combatants["D"]!.current.hp).toBe(10); // untouched — not free, not resolved
  });
});

/**
 * End-to-end from the REAL `t_executioner:1` entry: the plant fires from the
 * shipped entry's own on_hit clause (a Heavy-melee hit), then the follow-up cashes it FREE +
 * half through this same room gate — closing the loop the seeded-reservation tests above open. The
 * entry test (`packs/core-rulebook/entries/talents/executioner.1.test.ts`) owns the
 * engine-side reachability + gating controls; this is its room-side other half.
 */
function realEntryOverlay(): LoadedOverlay {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_executioner-1.json"), "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`t_executioner:1 entry failed the schema gate: ${gated.error}`);
  return { ...SEED_OVERLAY, "t_executioner:1": gated.data };
}

// No explicit `range` (like `BLADE` above) so the room's threat-range gate doesn't require
// positioning these fixtures — the entry's `match` keys on `weaponType`/`mount`, never range.
const HEAVY_BLADE: WeaponProfile = { id: "mw_heavy_blade", name: "Heavy Blade", type: "Melee", mount: "Heavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

describe("EncounterRoom — t_executioner:1 end-to-end from the real entry (plant → cash FREE + HALF)", () => {
  test("a Heavy-melee hit plants via the real on_hit clause; the follow-up at a different target is FREE + HALF and consumes the reservation", () => {
    const room = new EncounterRoom({ encounterId: "enc-exec-e2e", initial: emptyEncounter("enc-exec-e2e", "enc-exec-e2e"), dice: scriptedDiceSource([15, 4, 15, 4]), overlay: realEntryOverlay() });
    const aid = room.join(new FakeSocket(), "a");
    const carrier: Combatant = { id: "atk", kind: "mech", name: "atk", base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [HEAVY_BLADE], pilotEffectIds: ["t_executioner:1"] }, current: { hp: 20, heat: 0 }, statuses: [] };
    for (const c of [carrier, mech("T"), mech("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });

    // Opening Heavy-melee Skirmish at T — the REAL on_hit clause plants "Backswing Cut Ready".
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", weapon: HEAVY_BLADE.id, target: { kind: "unit", id: "T" }, accuracy: 0, choices: { "brace:T": "decline" } } });
    const planted = room.state.combatants["atk"]!.statuses.find((s) => s.name === RESERVATION);
    expect(planted?.weapon).toBe(weaponInstanceKey(HEAVY_BLADE));
    expect(planted?.partner).toBe("T");

    // The Backswing follow-up at a DIFFERENT target B, same weapon — free (Skirmish already spent) + halved + consumed.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", weapon: HEAVY_BLADE.id, target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline" } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution" && e.kind === "attack").length).toBe(2);
    expect(room.state.combatants["B"]!.current.hp).toBe(8); // HALVED: ceil(4/2) = 2 (mech default 10 hp)
    expect(room.state.combatants["atk"]!.statuses.some((s) => s.name === RESERVATION)).toBe(false); // consumed
  });
});
