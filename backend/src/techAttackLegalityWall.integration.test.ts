/**
 * The tech-attack legality wall, proven at the ONLY seam that matters: the referee boundary
 * (`refereeIntent`, reached here via the real `EncounterRoom.handle`), NOT an entry test. Every
 * existing tech-attack entry test calls `resolve()` directly, below the referee gate, so a wall that
 * rejects every tech attack (or none at all) would leave the whole entry test tier green. Only a test
 * that crosses `EncounterRoom.handle` — the same boundary a real client's `encounter_intent`
 * message crosses — can tell a discriminating wall from a broken one.
 *
 * **The forgery the wall closes.** Without it, `intent.tech === true` skips `checkAttackWeapon`
 * entirely and no other gate examines `intent.weapon`, so a player can name ANY pack entry id and
 * inherit its attack-family clauses via a hand-crafted `request_attack` frame. Four shipped
 * entries carry no `condition` and fire unconditionally on the forged match — this suite forges
 * exactly those four, loading the REAL shipped sidecar artifacts (not synthetic ids) so the proof
 * is against the actual riders a player could exploit, not a stand-in.
 *
 * **The wall is two-directional.** The SYMMETRIC case — a weaponless mech naming a tech-attack
 * carrier id WITHOUT `tech: true` — otherwise falls through `checkAttackWeapon`'s weaponless-mech
 * carve-out (`economy.ts`'s `weapons.length > 0` guard) and resolves as an ordinary attack against
 * Evasion, skipping Sensors range / tech LoS / tech-immunity wholesale. That case gets its own
 * rejection assertion below, not just a changed number — unwalled it resolves successfully, so a
 * test that only checked the defense value would pass either way.
 *
 * **Non-circularity — the positive controls are not optional.** A wall that rejects EVERY tech
 * attack (not just illegal ones) would pass every rejection test above too. `act_invade` end to
 * end, and `request_full_tech`'s Invade option, both MUST still resolve — proven by a genuine
 * resolution log entry, not merely the absence of a rejection message.
 *
 * **The reaction door.** `RequestAttack` carries `reaction` and `tech` as independent booleans, so
 * a tech wall placed inside `refereeIntent`'s `!intent.reaction` gate block re-opens the exact
 * same exploit: a forged frame setting BOTH skips the tech wall (reaction branch) AND slips past
 * `checkAttackWeapon`'s loadout check via the weaponless-mech carve-out the wall itself must not
 * touch. So the tech-direction wall sits ABOVE the reaction/non-reaction split and runs
 * unconditionally on `intent.tech`. The test below asserts the fired clause is ABSENT, not just
 * that the intent was rejected — with the wall mis-placed, Concussion Missiles' on-hit
 * Hull-save/Impaired rider really does land in the forward log on a forced hit.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hasStatus, type Combatant } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message (mirrors `hackerChooseTargetAttribution.integration.test.ts`'s own). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

/**
 * Read + schema-gate a SHIPPED sidecar entry (`packs/core-rulebook/sidecar/overlay/<slug>.json`)
 * — the wire-forgery proof below runs the REAL pack entries with their real riders, not
 * synthetic ids. Duplicated from the pack's own `entries/_helpers/test-helpers.ts` `loadEntry`
 * rather than imported: that helper is pack-internal by the pack's own stated import discipline
 * ("never a relative path reaching outside the pack"), and this file lives in `backend/`, outside
 * it. `slug` is the on-disk filename (colon → dash for ranked ids — `t_brutal:2` ships as
 * `t_brutal-2.json`, `exportSidecar`'s `slugifyEntityId`); the loaded entry's own `.id` field
 * carries the real id unchanged.
 */
function loadShipped(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped sidecar entry ${slug} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

/** A minimal mech fixture. `weapons` omitted by default — several cases below deliberately need
 * a WEAPONLESS attacker (the symmetric-direction hole only opens through `checkAttackWeapon`'s
 * weaponless-mech carve-out). `sensors`/`edef` are overridable for the positive-control cases,
 * which need to actually clear the tech-range/LoS gates and reach a real to-hit roll. */
function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** Places a fixture at a square-grid cell — two placed cells on otherwise-empty terrain always
 * have a clear sightline (mirrors `encounterRoom.test.ts`'s own `at` helper). */
function at(c: Combatant, x: number, y = 0): Combatant {
  return { ...c, pos: { grid: "square", x, y } };
}

/** An ARMED variant of `mech` — carries a real `w_rifle` on its loadout (mirrors
 * `encounterRoom.test.ts`'s `owGunner(..., withRifle: true)` fixture), for the reaction-door
 * cases below that need to tell "armed attacker, still correctly rejected" apart from "weaponless
 * attacker, the reaction-door hole" — and for the ordinary-Overwatch positive control, which needs
 * a real weapon on the loadout to actually resolve. */
function armedMech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return mech(id, {
    weapons: [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] }],
    ...over,
  });
}

function room(dice: number[], overlay = SEED_OVERLAY) {
  const r = new EncounterRoom({ encounterId: `tech-wall-${Math.random()}`, initial: emptyEncounter("enc", "enc"), dice: scriptedDiceSource(dice), roleOf, overlay });
  const gm = new FakeSocket();
  const gmid = r.join(gm, "gm");
  return { room: r, gm, gmid };
}

function addCombatants(r: EncounterRoom, gmid: string, ...cs: Combatant[]) {
  for (const c of cs) r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
}

describe("tech-attack legality wall (effects-gather-and-legality-defects Phase 1, D2/D3) — referee-boundary proof", () => {
  // ── The four unconditional entries: forge tech:true + the real shipped weapon id, expect REJECTED ──

  const FORGED_ENTRIES: { label: string; slug: string; id: string }[] = [
    { label: "Power Knuckles (Hull save or Prone, on_crit)", slug: "mw_power_knuckles", id: "mw_power_knuckles" },
    { label: "Concussion Missiles (Hull save or Impaired, on_hit)", slug: "mw_concussion_missiles", id: "mw_concussion_missiles" },
    { label: "Brutal 2 (Knockback 1 forced_move, on_crit)", slug: "t_brutal-2", id: "t_brutal:2" },
    { label: "Skirmisher 1 (remove_status, declared phase)", slug: "t_skirmisher-1", id: "t_skirmisher:1" },
  ];

  for (const { label, slug, id } of FORGED_ENTRIES) {
    test(`wire-forgery: request_attack{tech:true, weapon:"${id}"} (${label}) is REJECTED before any dice`, () => {
      const shipped = loadShipped(slug);
      expect(shipped.id).toBe(id); // sanity: the loaded artifact really is this entry, not a stale slug mapping.
      const { room: r, gm, gmid } = room([15, 15, 15], { ...SEED_OVERLAY, [id]: shipped });
      addCombatants(r, gmid, at(mech("atk"), 0), at(mech("def"), 3));
      r.handle(gmid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true, weapon: id } });

      const rej = gm.last("encounter_command_rejected");
      expect(rej?.category).toBe("illegal");
      expect(rej?.reason).toContain(id);
      expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    });
  }

  // ── Positive control 1: act_invade (the only v1-legal tech-attack id) still resolves end to end ──

  test("positive control: act_invade (tech:true) still resolves end-to-end — the wall discriminates, it doesn't blanket-reject", () => {
    // d20=1 vs edef 20 -> a clean miss, so the resolution completes without halting on the
    // FRAGMENT SIGNAL `choose` (on-hit only) — the assertion only needs to see a resolution
    // entry land, not the hit's own effect.
    const { room: r, gm, gmid } = room([1]);
    addCombatants(r, gmid, at(mech("atk", { sensors: 10 }), 0), at(mech("def", { edef: 20, allegiance: "npc" }), 3));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true, weapon: "act_invade" } });

    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  // ── Positive control 2: request_full_tech's Invade option resolves unchanged ──

  test("positive control: request_full_tech{option:\"invade\"} still resolves unchanged — the synthesized sub-intent stays legal by construction", () => {
    const { room: r, gm, gmid } = room([1]);
    addCombatants(r, gmid, at(mech("atk", { sensors: 10 }), 0), at(mech("def", { edef: 20, allegiance: "npc" }), 3));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_full_tech", actor: "atk", option: "invade", target: "def", accuracy: 0 } });

    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  // ── Symmetric direction: a WEAPONLESS mech naming a tech-attack id WITHOUT tech:true is REJECTED ──

  test("symmetric direction: a weaponless mech firing request_attack{weapon:\"act_invade\"} with tech ABSENT is REJECTED (not silently resolved against Evasion)", () => {
    // `atk` carries no `weapons` — pre-fix, `checkAttackWeapon`'s `weapons.length > 0` guard let
    // an unknown weapon id through unexamined, and this intent would have resolved as an
    // ORDINARY attack against Evasion, skipping Sensors range / tech LoS / tech-immunity
    // wholesale. Assert the REJECTION itself, not a changed defense value — a test that only
    // checked the roll would pass whether or not the wall exists.
    const { room: r, gm, gmid } = room([15, 15]);
    addCombatants(r, gmid, at(mech("atk"), 0), at(mech("def", { allegiance: "npc" }), 3));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, weapon: "act_invade" } });

    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("tech-attack id");
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  // ── The reaction door: if reaction:true skipped the tech-direction wall, a forged reaction+tech
  // frame would reopen the forgery through the Overwatch branch's weaponless-mech carve-out.
  // See this file's header comment for the mechanism.

  test("reaction door: a WEAPONLESS attacker firing request_attack{reaction:true, tech:true, weapon:<forged>} is REJECTED and its on-hit rider never fires", () => {
    // Force a clean hit — d20=20 vs the default mech's edef 8 — so a mis-placed wall would let
    // Concussion Missiles' Hull-save/Impaired rider actually land, making the check discriminating
    // rather than paper. `atk` carries no `weapons`: the reaction door's hole is specifically that
    // a weaponless attacker's forged reaction+tech frame skips BOTH a reaction-only tech wall AND
    // `checkAttackWeapon`'s loadout check (its weaponless-mech carve-out lets an unknown id through
    // unexamined).
    // Overwatch's OWN range gate is THREAT range (melee, defaults to 1 even for a weaponless
    // attacker) — not this pack entry's Sensors range. Placing adjacent means the tech-direction
    // wall is the ONLY thing that can reject this frame; a non-adjacent placement would let the
    // reaction branch's OWN range check reject it first (for the wrong reason) even pre-fix,
    // which would make this test pass without ever exercising the hole.
    const shipped = loadShipped("mw_concussion_missiles");
    const id = "mw_concussion_missiles";
    const { room: r, gm, gmid } = room([20, 20, 20], { ...SEED_OVERLAY, [id]: shipped });
    // `def`'s HULL axis — the bonus a mech actually rolls on a HULL save (`decisions/0163`;
    // this was a flat `base.save` until `save-bonus-vs-save-target` Phase 2) — is driven to a
    // guaranteed FAIL against the fixed DC-10 save: d20=20 + (-15) = 5 < 10. Without it the
    // fixture freezes no HULL axis at all and lands on `saveBonusFor`'s `+0` floor, where the
    // scripted 20 PASSES, so the rider's "Hull save or Impaired" would silently no-op on a
    // pass and the `hasStatus(…, "Impaired") === false` assertion below would prove nothing
    // about whether the rider CAN fire.
    addCombatants(r, gmid, at(mech("atk"), 0), at(mech("def", { hull: -15 }), 1));
    r.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, reaction: true, tech: true, weapon: id },
    });

    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain(id);
    // Not merely "rejected" — the entry's forced-hit rider must not have fired. A `status_add`
    // step only ever exists nested inside a `tier:"resolution"` forward-log entry (there is no
    // separate rider-only entry class), so zero resolution entries already entails zero fired
    // riders; the `hasStatus` check is the belt-and-suspenders read of live state.
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(r.state.combatants["def"]!.statuses, "Impaired")).toBe(false);
  });

  test("reaction door: an ARMED attacker firing request_attack{reaction:true, tech:true, weapon:<forged>} stays REJECTED (unchanged by the fix — pinning why)", () => {
    // An ARMED attacker's reaction+tech forgery is rejected twice over: the Overwatch branch's
    // `checkAttackWeapon` loadout check catches an unknown id when the attacker has real weapons
    // (no weaponless carve-out applies), and the hoisted tech-direction wall catches it earlier
    // still, before the Overwatch branch runs at all. This pins that both remain in force.
    const shipped = loadShipped("mw_concussion_missiles");
    const id = "mw_concussion_missiles";
    const { room: r, gm, gmid } = room([20, 20, 20], { ...SEED_OVERLAY, [id]: shipped });
    addCombatants(r, gmid, at(armedMech("atk"), 0), at(mech("def"), 3));
    r.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, reaction: true, tech: true, weapon: id },
    });

    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(r.state.combatants["def"]!.statuses, "Impaired")).toBe(false);
  });

  test("positive control: an ordinary armed Overwatch reaction attack (reaction:true, tech absent, real loadout weapon) still resolves normally", () => {
    // The non-circularity check: the tech-direction wall sitting above the reaction/non-reaction
    // split must not touch NON-tech reaction attacks at all — a wall that rejected every reaction
    // attack would pass the two rejection tests above too. `def` carries a
    // real `w_rifle` (armedMech), the intent omits `tech` entirely, and the attack must land.
    // Overwatch's range gate is THREAT range (melee, `w_rifle` here threats 1), not the weapon's
    // printed Range — adjacent placement, mirroring `encounterRoom.test.ts`'s own `owGunner`
    // reaction fixture, not the 3-cell spacing the other cases in this file use for Sensors/tech
    // range.
    const { room: r, gm, gmid } = room([15, 4]);
    addCombatants(r, gmid, at(mech("atk"), 0), at(armedMech("def"), 1));
    r.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, weapon: "w_rifle", accuracy: 0, reaction: true },
    });

    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(r.state.combatants["atk"]!.current.hp).toBeLessThan(10); // the default mech fixture's maxHp
  });
});
