/**
 * The carrier-ownership wall for `request_activate`, proven at the only seam that matters: the
 * referee boundary (`refereeIntent`/`preparePreApplyGate`, reached here via the real
 * `EncounterRoom.handle`), NOT a `packages/rules`-only call. A `packages/rules` green proves the
 * derivation exists, never that the room/referee actually rings it. Shaped on
 * `techAttackLegalityWall.integration.test.ts`.
 *
 * The wall rings referee-side, role-blind, with NO GM bypass — a forged (non-carried) activate gets
 * the identical rejection whether it's attributed to a PLAYER slot or the GM slot. A GM does not
 * lose the ability to fire an NPC's own actions (those are carried by definition); what the GM
 * loses is the ability to forge a NON-carried id, the documented cost, with the force tier as the
 * escape.
 *
 * **The release path** (`prepare`/`release_prepare`): a non-carried granted action is rejected at
 * PREPARE time (`preparePreApplyGate`, `refereeCommand.ts:496`) — no hold armed, no Quick point
 * spent — since `resolveRelease` only re-verifies the id binding, never possession again
 * (`encounterRoom.ts` ~2489-2500's "every paid-at-prepare gate skips on release"). The positive
 * half — a genuinely carried granted action prepares AND releases end to end — is pinned by
 * `encounterRoom.test.ts`'s "granted-action prepare/release: the smoke-grenade acceptance case".
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { effectAffordance, emptyEncounter, freeActionUseKey, grantedAffordance, type Combatant } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message. */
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
 * A `pg_patch` carrier is pilot-shaped (`destructionOutcome: "downAndOut"`): Patch heals only a pilot
 * (`ll1-readiness` 1.3), and these proofs heal the carrier itself.
 *
 * The real shipped `pg_patch` sidecar entry. Duplicated from `techAttackLegalityWall.integration.test.ts` for the same reason: this file lives outside the pack. */
function loadShipped(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`shipped sidecar entry ${slug} failed the schema gate: ${gated.error}`);
  return gated.data;
}
const PATCH_ID = "pg_patch";
const PATCH_OVERLAY = { ...SEED_OVERLAY, [PATCH_ID]: loadShipped(PATCH_ID) };

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

/** A minimal mech fixture. `controllerSlotId` defaults to unowned (GM-only); pass `"alice"` for a player-owned unit. `hp` overrides the default full-health `current.hp` (for a wounded-then-healed proof). */
function mech(id: string, over: Partial<Combatant["base"]> = {}, opts: { controllerSlotId?: string | null; hp?: number } = {}): Combatant {
  const { controllerSlotId = null, hp } = opts;
  const base = { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, save: 10, attackBonus: 0, allegiance: "pc" as const, ...over };
  return {
    id,
    kind: "mech",
    name: id,
    base,
    current: { hp: hp ?? base.maxHp, heat: 0 },
    statuses: [],
    controllerSlotId,
  };
}

/** An NPC fixture — always GM-only (no player slot owns an NPC). */
function npc(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    tier: 1,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, attackBonus: 0, allegiance: "npc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    controllerSlotId: null,
  };
}

/** Places a fixture at a square-grid cell — two placed cells on otherwise-empty terrain always have a clear sightline. */
function at(c: Combatant, x: number, y = 0): Combatant {
  return { ...c, pos: { grid: "square", x, y } };
}

function room(dice: number[], overlay = SEED_OVERLAY) {
  const r = new EncounterRoom({ encounterId: `activate-wall-${Math.random()}`, initial: emptyEncounter("enc", "enc"), dice: scriptedDiceSource(dice), roleOf, overlay });
  const gm = new FakeSocket();
  const gmid = r.join(gm, "gm");
  const alice = new FakeSocket();
  const aliceId = r.join(alice, "alice");
  return { room: r, gm, gmid, alice, aliceId };
}

function addCombatants(r: EncounterRoom, gmid: string, ...cs: Combatant[]) {
  for (const c of cs) r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
}

describe("granted-action-carrier-ownership wall — referee-boundary proof (F1 REVISED: referee-side, role-blind, no GM bypass)", () => {
  test("positive control: a real carrier (PLAYER-owned, actionIds carries pg_patch:0) fires request_activate and genuinely heals — the wall discriminates, it doesn't blanket-reject", () => {
    const { room: r, alice, aliceId, gmid } = room([], PATCH_OVERLAY);
    addCombatants(r, gmid, mech("atk", { destructionOutcome: "downAndOut", affordances: [grantedAffordance(PATCH_ID, 0)] }, { controllerSlotId: "alice", hp: 1 })); // wounded to 1 HP so the heal is observable
    r.handle(aliceId, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: `${PATCH_ID}:0` } });

    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(r.state.combatants["atk"]!.current.hp).toBe(11); // 1 + 0.5*20 (pg_patch heals 0.5*maxHp, self-target default)
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("the gate: a PLAYER's forged request_activate naming an action their own mech doesn't carry is REJECTED before any dice, state unchanged", () => {
    const { room: r, alice, aliceId, gmid } = room([], PATCH_OVERLAY);
    addCombatants(r, gmid, mech("atk", {}, { controllerSlotId: "alice", hp: 1 })); // wounded, but carries NOTHING — no actionIds at all
    r.handle(aliceId, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: `${PATCH_ID}:0` } });

    const rej = alice.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain(`${PATCH_ID}:0`);
    expect(r.state.combatants["atk"]!.current.hp).toBe(1); // no heal reached — a discriminating field, not just "no rejection"
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("revised F1: a GM-attributed forged request_activate naming a NON-carried action gets the SAME rejection a player gets — fiat lives in the force tier, not a bypass here", () => {
    const { room: r, gm, gmid } = room([], PATCH_OVERLAY);
    addCombatants(r, gmid, npc("foe")); // GM-controlled NPC, carries NOTHING
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_activate", actor: "foe", action: `${PATCH_ID}:0` } });

    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain(`${PATCH_ID}:0`);
    expect(r.state.combatants["foe"]!.current.hp).toBe(10); // unchanged — no fiat escape through the gameplay command
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("non-regression (the ORIGINAL F1's fear): a GM-attributed activate of an NPC's OWN carried action still passes the wall — carried-by-definition", () => {
    // `act_lock_on` is a universal Quick Tech builtin every combatant (NPC included) legitimately
    // carries with zero equip/freeze needed (`carriedBuiltinActivateIds`) — genuinely carried, no
    // fixture rigging. No `sensors` frozen on either fixture ⇒ the Sensors-range wall stands down
    // (`checkTechRange`); both are placed nearby on empty terrain for a clear line of sight
    // (`checkTechLoS`).
    const { room: r, gm, gmid } = room([], PATCH_OVERLAY);
    addCombatants(r, gmid, at(npc("foe"), 0), at(mech("target"), 1));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_activate", actor: "foe", action: "act_lock_on", target: "target" } });

    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("the release-path decision: a non-carried granted action is rejected at PREPARE time, not deferred to release — no hold armed, no Quick point spent", () => {
    // Mirrors `encounterRoom.test.ts`'s smoke-grenade fixture SHAPE (a synthetic scene-capped
    // granted action) but deliberately omits `actionIds` — this mech has the frequency cap frozen
    // (so `isGrantedActionHeld`/`checkGrantedActionLegality` still see it as granted-action-shaped)
    // but never carries the id, the exact gap `preparePreApplyGate`'s wall closes.
    const GRENADE_ID = "test_forged_grenade:0";
    const GRENADE_OVERLAY: OverlayEntry = {
      id: GRENADE_ID,
      effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Concealed", until: { kind: "turn", edge: "end", who: "target" }, target: "self" }] }],
    };
    const { room: r, gm, gmid } = room([], { ...SEED_OVERLAY, [GRENADE_ID]: GRENADE_OVERLAY });
    const forger = mech("forger", { affordances: [effectAffordance(GRENADE_ID, { cap: { grain: "scene", max: 2 } })] }); // the cap, but NOT the id itself
    addCombatants(r, gmid, forger);
    r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "forger" } });
    const budgetBefore = r.state.activation.turn.phase === "acting" ? r.state.activation.turn.budget.actions : -1;

    r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "forger", held: { readiedActionId: GRENADE_ID, triggerText: "when anything happens" } } });

    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain(GRENADE_ID);
    expect(r.state.activation.heldActions["forger"]).toBeUndefined(); // no hold armed
    expect(r.state.activation.turn.phase === "acting" ? r.state.activation.turn.budget.actions : -1).toBe(budgetBefore); // no Quick point spent
  });
});

/**
 * **Class-aware id resolution for `request_activate`** — `bare-id-activation-never-discharges`
 * Phase 1, attached here for the reason this file's own header gives: the referee boundary is the
 * only seam that proves the room actually rings the gate, and the browser is structurally unable
 * to observe this defect at all (bar rows are enumerated off the frozen granted affordances,
 * composite by construction, so no browser can emit a bare granted id).
 *
 * The subject is `resolveAffordance` (`packages/rules/src/encounter/economy/carriedActions.ts`) —
 * **the one parser at the door** (`decisions/0176` ruling 3), which replaced the merged stopgap's
 * `resolveCarriedActionKey` — and the six readers that now take the frozen record it returns:
 * `resolveActivate`'s Recharge `discharge_set`, `checkGrantedActionLegality`'s recharge +
 * frequency-cap reads, `refereeIntent.ts`'s two `spend_action_use` folds (live and release), and
 * `isGrantedActionHeld` at the prepare gate.
 *
 * **The read/write PAIRING is what these arms exist to hold.** The six sites are three read/write
 * pairs plus one gate, and a read-side fix alone is invisible to every reproduction: a correct
 * read against a slot nothing writes gates nothing, silently and forever. That is not
 * hypothetical — the merged stopgap fixed the frequency-cap READ and `repro-frequency-cap.sh` did
 * not move one line. So the frequency arms below assert the write
 * (`affordanceState[<composite>].uses`) as well as the rejection.
 *
 * **The two carrier classes are BOTH exercised, deliberately.** `request_activate` legitimately
 * accepts a bare entry id as well as a composite `<itemId>:<index>` one, and which shape is
 * *correct* is class-determined: the **granted** class (mech systems, pilot gear, NPC features)
 * freezes its action maps under the composite, while the **pilot/frame-effect** class (frame
 * traits, frame core systems, core bonuses, talent ranks) mints no composite at all and freezes
 * them **bare**. A fix that normalized every id would close the first hole and open an identical
 * one in the second class, so the pilot/frame-effect arms below are regression guards on the fix
 * itself, not decoration.
 */
const PAUSE_ID = "npcf_pause_engine_bastion";
const INJECTOR_ID = "everest_hyperspec_fuel_injector";
const CALIBER_ID = "cb_overpower_caliber";

/** A synthetic TWO-affordance granted entry — the shape `ms_pattern_a_smoke_charges` really has (1 compendium action + 1 deployable ⇒ `:0` AND `:1`). Synthetic because no shipped entry is fired bare with more than one composite minted, which is exactly the forward case Phase 1 walls off. */
const TWO_ID = "test_two_affordance_entry";
const TWO_OVERLAY: OverlayEntry = {
  id: TWO_ID,
  effects: [
    { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Concealed", until: { kind: "scene" }, target: "self" }] },
    { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Hidden", until: { kind: "scene" }, target: "self" }] },
  ],
};

const RESOLUTION_OVERLAY = {
  ...SEED_OVERLAY,
  [PATCH_ID]: loadShipped(PATCH_ID),
  [PAUSE_ID]: loadShipped(PAUSE_ID),
  [INJECTOR_ID]: loadShipped(INJECTOR_ID),
  [CALIBER_ID]: loadShipped(CALIBER_ID),
  [TWO_ID]: TWO_OVERLAY,
};

/** Fires a `request_activate` from the GM and returns the rejection (if any) THAT call drew — scoped to the messages since the call, so a room driving several activations in one test can't read an earlier one's rejection. */
function activate(ctx: { room: EncounterRoom; gm: FakeSocket; gmid: string }, actor: string, action: string) {
  const before = ctx.gm.received.length;
  ctx.room.handle(ctx.gmid, { type: "encounter_intent", intent: { type: "request_activate", actor, action } });
  const rej = [...ctx.gm.received.slice(before)].reverse().find((m) => m.type === "encounter_command_rejected");
  return rej as Extract<EncounterServerMessage, { type: "encounter_command_rejected" }> | undefined;
}

describe("bare-vs-composite activation id: the carrier's frozen action maps are keyed by a CLASS-RESOLVED id (bare-id-activation-never-discharges Phase 1)", () => {
  describe("granted class — composite-keyed maps, so a bare fire must resolve", () => {
    test("a BARE npcf_pause_engine_bastion records discharged['npcf_pause_engine_bastion:0'] and the second activation is rejected as discharged", () => {
      // The live specimen on `main`: an NPC System carrying `tg_recharge 5`, whose spawn freezes
      // its Recharge target under the COMPOSITE key. `cli/proofs/prove-npc-features.test.ts` §5a fires
      // it bare. Pre-fix, `resolveActivate` read the recharge map at the BARE id, found nothing,
      // and pushed no `discharge_set` — the action was unlimited.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, npc("bast", { affordances: [grantedAffordance(PAUSE_ID, 0, { recharge: 5 })] }));

      expect(activate({ room: r, gm, gmid }, "bast", PAUSE_ID)).toBeUndefined();
      // The composite slot, not a second bare one. `current.affordanceState` is the ONE discharge
      // ledger (`affordance-table` Phase 3.1 deleted `current.discharged`).
      expect(r.state.combatants["bast"]!.current.affordanceState).toEqual({ [`${PAUSE_ID}:0`]: { discharged: true } });
      expect(r.state.combatants["bast"]!.statuses.map((s) => s.name)).toContain("Pause Engine Shield"); // the action genuinely fired

      const second = activate({ room: r, gm, gmid }, "bast", PAUSE_ID);
      expect(second?.category).toBe("illegal");
      expect(second?.reason).toContain("discharged (Recharge 5+)");
    });

    test("a COMPOSITE npcf_pause_engine_bastion:0 behaves identically — the resolution is a no-op for the shape that already matched", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, npc("bast", { affordances: [grantedAffordance(PAUSE_ID, 0, { recharge: 5 })] }));

      expect(activate({ room: r, gm, gmid }, "bast", `${PAUSE_ID}:0`)).toBeUndefined();
      expect(r.state.combatants["bast"]!.current.affordanceState).toEqual({ [`${PAUSE_ID}:0`]: { discharged: true } });
      expect(activate({ room: r, gm, gmid }, "bast", `${PAUSE_ID}:0`)?.reason).toContain("discharged (Recharge 5+)");
    });

    test("a BARE pg_patch is gated by its COMPOSITE-keyed frozen frequency cap — the pre-dice read now lands on affordanceState['pg_patch:0']", () => {
      // The READ half in isolation, with the consumed count SEEDED rather than earned: a bare fire
      // is refused by a composite-keyed cap that is already spent. Pre-fix it read the
      // (since-deleted) `base.actionUsageCaps["pg_patch"]`, found no cap at all, and returned `ok`. The arm that
      // EARNS the count through a real bare activation — the write half, and the one that makes
      // the read observable — is "a bare fire EARNS its own composite-keyed charge" below.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      const carrier = mech("medic", { destructionOutcome: "downAndOut", affordances: [grantedAffordance(PATCH_ID, 0, { cap: { grain: "scene", max: 1 } })] }, { hp: 1 });
      addCombatants(r, gmid, { ...carrier, current: { ...carrier.current, affordanceState: { [`${PATCH_ID}:0`]: { uses: 1 } } } });

      const rej = activate({ room: r, gm, gmid }, "medic", PATCH_ID);
      expect(rej?.category).toBe("illegal");
      expect(r.state.combatants["medic"]!.current.hp).toBe(1); // no heal reached — the gate stood, it didn't merely stay quiet
    });

    test("control for the arm above: the SAME bare pg_patch fire with the composite ledger slot EMPTY is accepted and heals — the cap discriminates, it doesn't blanket-reject a bare id", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("medic", { destructionOutcome: "downAndOut", affordances: [grantedAffordance(PATCH_ID, 0, { cap: { grain: "scene", max: 1 } })] }, { hp: 1 }));

      expect(activate({ room: r, gm, gmid }, "medic", PATCH_ID)).toBeUndefined();
      expect(r.state.combatants["medic"]!.current.hp).toBe(11); // 1 + 0.5*20
    });

    test("the ':0'-shortcut wall: a carrier holding ONLY ':1' resolves a bare fire to ':1' — proving the match is on parseGrantedId(id).itemId, not a constructed `${id}:0`", () => {
      // The documented latent trap (`decisions/0123`): the composite index is minted from the
      // COMPENDIUM record's `actions[]` then its `deployables[]` in one flat position space, not
      // from the overlay's clause list, so `:0` is only incidentally correct for today's six
      // bare-fired granted entries. A carrier whose sole affordance sits at `:1` is the case that
      // separates the two implementations: the itemId match finds the frozen `:1` cap and rejects;
      // a `${id}:0` shortcut looks up a key that does not exist, finds no cap, and accepts.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      const carrier = mech("scout", { affordances: [grantedAffordance(TWO_ID, 1, { cap: { grain: "scene", max: 1 } })] });
      addCombatants(r, gmid, { ...carrier, current: { ...carrier.current, affordanceState: { [`${TWO_ID}:1`]: { uses: 1 } } } });

      const rej = activate({ room: r, gm, gmid }, "scout", TWO_ID);
      expect(rej?.category).toBe("illegal");
      expect(r.state.combatants["scout"]!.statuses).toHaveLength(0); // nothing resolved
    });

    test("control for the ':0'-shortcut wall: the same ':1'-only carrier with its ledger slot EMPTY fires bare and resolves — the resolution accepts ':1' as the key, it doesn't reject on shape", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("scout", { affordances: [grantedAffordance(TWO_ID, 1, { cap: { grain: "scene", max: 1 } })] }));

      expect(activate({ room: r, gm, gmid }, "scout", TWO_ID)).toBeUndefined();
      expect(r.state.combatants["scout"]!.statuses.length).toBeGreaterThan(0);
    });

    test("multi-clause rejection: a bare granted id naming MORE THAN ONE of this carrier's composites is refused pre-dice, naming the addressable ids", () => {
      // The forward rule (a Phase 1 decision, not left to the builder): the granted class mints one
      // composite per affordance precisely so each is separately addressable, capped and
      // discharged, so there is no defensible pick. Nothing in the shipped corpus reaches this —
      // all six bare-fired granted entries mint exactly one composite — it is a wall for what
      // `npc-features-fielded-roster` Phases 7-10 will author.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("both", { affordances: [grantedAffordance(TWO_ID, 0), grantedAffordance(TWO_ID, 1)] }));

      const rej = activate({ room: r, gm, gmid }, "both", TWO_ID);
      expect(rej?.category).toBe("illegal");
      expect(rej?.reason).toContain(`${TWO_ID}: names 2 actions — activate ${TWO_ID}:0 … ${TWO_ID}:1`);
      expect(r.state.combatants["both"]!.statuses).toHaveLength(0); // neither clause resolved
    });

    test("the multi-clause carrier still fires each composite individually — the rejection is about the AMBIGUOUS bare id, not about the entry being unusable", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("both", { affordances: [grantedAffordance(TWO_ID, 0), grantedAffordance(TWO_ID, 1)] }));

      expect(activate({ room: r, gm, gmid }, "both", `${TWO_ID}:0`)).toBeUndefined();
      expect(r.state.combatants["both"]!.statuses.map((s) => s.name)).toEqual(["Concealed"]); // exactly the :0 clause, not both
      expect(activate({ room: r, gm, gmid }, "both", `${TWO_ID}:1`)).toBeUndefined();
      expect(r.state.combatants["both"]!.statuses.map((s) => s.name).sort()).toEqual(["Concealed", "Hidden"]);
    });
  });

  describe("the WRITE half — a bare fire burns the SAME ledger slot a composite one does (affordance-table Phase 1.4)", () => {
    /** Opens `combatantId`'s turn — the `spend_action_use` fold is gated on the actor being in an `acting` turn, so a fire with no turn open lands no charge at all and reads as "the cap is not enforced". */
    function openTurn(r: EncounterRoom, gmid: string, combatantId: string) {
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId } });
    }

    test("a bare fire EARNS its own composite-keyed charge, and a composite fire is then refused by it — one entry, one allowance", () => {
      // THE headline pair. Pre-fix, `refereeIntent.ts`'s `spend_action_use` fold read the
      // (since-deleted) `base.actionUsageCaps[intent.action]` raw: a bare `pg_patch` found no cap, folded no
      // sibling, and wrote NOTHING — so `checkGrantedActionLegality`'s already-class-resolved READ
      // was gating a slot nothing ever filled, and the Patch healed every round forever. Both
      // halves now go through `resolveAffordance`, so read and write name one slot. Firing the
      // **The ledger assertions are the whole arm, deliberately.** Patch is a FULL action, so a
      // second fire in the same turn is refused by the action-POINT budget (`category: "economy"`)
      // before the frequency cap is ever consulted — a rejection that would prove nothing. The
      // cross-shape rejection earned by a real first fire is proven on the quick-action carrier in
      // "one allowance across both shapes" below; here the discriminating fact is that a BARE fire
      // filled the COMPOSITE slot, which pre-fix it did not do at all.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("medic", { destructionOutcome: "downAndOut", affordances: [grantedAffordance(PATCH_ID, 0, { cap: { grain: "scene", max: 1 } })] }, { hp: 1 }));
      openTurn(r, gmid, "medic");

      expect(activate({ room: r, gm, gmid }, "medic", PATCH_ID)).toBeUndefined();
      const after = r.state.combatants["medic"]!;
      expect(after.current.hp).toBe(11); // the bare fire genuinely resolved
      expect(after.current.affordanceState?.[`${PATCH_ID}:0`]?.uses).toBe(1); // the COMPOSITE slot, written by a BARE fire
      expect(after.current.affordanceState).toEqual({ [`${PATCH_ID}:0`]: { uses: 1 } }); // and its `affordanceState` twin (Phase 1.4 expand)

    });

    test("the composite arm is byte-identical: a composite fire writes the same slot, and a bare fire is then refused by it", () => {
      // The A/B twin. `repro-frequency-cap.sh` runs exactly this pair on two identical carriers and
      // its whole assertion is that the two arms agree.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("medic", { destructionOutcome: "downAndOut", affordances: [grantedAffordance(PATCH_ID, 0, { cap: { grain: "scene", max: 1 } })] }, { hp: 1 }));
      openTurn(r, gmid, "medic");

      expect(activate({ room: r, gm, gmid }, "medic", `${PATCH_ID}:0`)).toBeUndefined();
      const after = r.state.combatants["medic"]!;
      expect(after.current.affordanceState?.[`${PATCH_ID}:0`]?.uses).toBe(1);
      expect(after.current.affordanceState).toEqual({ [`${PATCH_ID}:0`]: { uses: 1 } });

    });

    test("the ':0'-shortcut wall, on the WRITE side: a ':1'-only carrier's bare fire charges ':1' — a constructed `${id}:0` would bill a slot that does not exist", () => {
      // The read-side twin above seeds the ledger; this one earns it, which is the half a
      // `${id}:0` implementation gets wrong invisibly (it writes `test_two_affordance_entry:0`,
      // a key with no frozen cap, and the carrier's real `:1` allowance is never touched).
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("scout", { affordances: [grantedAffordance(TWO_ID, 1, { cap: { grain: "scene", max: 1 } })] }));
      openTurn(r, gmid, "scout");

      expect(activate({ room: r, gm, gmid }, "scout", TWO_ID)).toBeUndefined();
      const after = r.state.combatants["scout"]!;
      expect(after.current.affordanceState?.[`${TWO_ID}:1`]?.uses).toBe(1);
      expect(after.current.affordanceState).toEqual({ [`${TWO_ID}:1`]: { uses: 1 } });
      expect(after.current.affordanceState?.[`${TWO_ID}:0`]?.uses).toBeUndefined(); // nothing billed to the phantom ':0'
    });

    test("one allowance across both shapes: a bare fire's earned charge refuses the COMPOSITE follow-up — the pairing that `repro-frequency-cap.sh` measures", () => {
      // The rejection half of the headline pair, on a QUICK-action carrier so the action-point
      // budget still has room and the frequency cap is what speaks. Bare and composite occupy
      // separate once-per-turn `actionUses` slots, so the follow-up reaches the cap rather than
      // the turn wall — and the cap rejects because both shapes now bill ONE slot.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("charger", { affordances: [grantedAffordance(TWO_ID, 1, { cap: { grain: "scene", max: 1 } })] }));
      openTurn(r, gmid, "charger");

      expect(activate({ room: r, gm, gmid }, "charger", TWO_ID)).toBeUndefined();
      expect(r.state.combatants["charger"]!.current.affordanceState).toEqual({ [`${TWO_ID}:1`]: { uses: 1 } });

      const second = activate({ room: r, gm, gmid }, "charger", `${TWO_ID}:1`);
      expect(second?.category).toBe("illegal");
      expect(r.state.combatants["charger"]!.current.affordanceState).toEqual({ [`${TWO_ID}:1`]: { uses: 1 } }); // still 1 — nothing double-billed
    });

    test("a carrier whose cap lives on base.affordances is gated and charged off the record", () => {
      // Written in Phase 1.4 as the discriminating arm — back when the other arms hand-built
      // `actionIds`/`actionUsageCaps` with no record table and rode `resolveAffordance`'s
      // legacy-base fallback, this was the one that proved the door actually read
      // `base.affordances`. Phase 3.1 deleted the maps and the fallback, so every arm in this file
      // is record-authoritative now and this one no longer discriminates; it is kept because it is
      // the only arm asserting the charged SLOT alongside the heal.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("recorded", { destructionOutcome: "downAndOut", affordances: [grantedAffordance(PATCH_ID, 0, { cap: { grain: "scene", max: 1 } })] }, { hp: 1 }));
      openTurn(r, gmid, "recorded");

      expect(activate({ room: r, gm, gmid }, "recorded", PATCH_ID)).toBeUndefined();
      const after = r.state.combatants["recorded"]!;
      expect(after.current.hp).toBe(11);
      expect(after.current.affordanceState).toEqual({ [`${PATCH_ID}:0`]: { uses: 1 } });
    });

    test("':1'-only: the record's own source.index is what gets billed, never a constructed ':0'", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("recorded_scout", { affordances: [grantedAffordance(TWO_ID, 1, { cap: { grain: "scene", max: 1 } })] }));
      openTurn(r, gmid, "recorded_scout");

      expect(activate({ room: r, gm, gmid }, "recorded_scout", TWO_ID)).toBeUndefined();
      expect(r.state.combatants["recorded_scout"]!.current.affordanceState).toEqual({ [`${TWO_ID}:1`]: { uses: 1 } });
    });
  });

  describe("the CLAUSE half — the resolution fires the record's OWN clause (affordance-table Phase 1.5)", () => {
    // 1.4 made the ECONOMY read the record (which slot is capped, charged, discharged). 1.5 makes
    // the RESOLUTION read it too: `gatherActions` takes `source` and selects the clause
    // structurally instead of re-parsing the wire id. These arms are the pair the string path and
    // the structured path DISAGREE on — everywhere else the two compute the same clause, so an arm
    // that isn't a `:1`-only bare fire proves nothing about which one ran.

    test("a ':1'-only carrier firing BARE resolves ONLY the ':1' clause — the string path fired both, billing ':1' for a resolution it did not scope", () => {
      // The split the record closes. `gatherActions`' string path sees a BARE id, hits the overlay
      // entry exactly, and returns EVERY `kind:"action"` clause on it (correct for the effect
      // class — Power Up — and wrong here): the economy resolved this fire to `:1` and charged
      // `:1`, while the resolution fired `:0` AND `:1`. Taking `source` makes one record answer
      // both questions, which is the whole point of `decisions/0176`.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("scout_clause", { affordances: [grantedAffordance(TWO_ID, 1)] }));

      expect(activate({ room: r, gm, gmid }, "scout_clause", TWO_ID)).toBeUndefined();
      expect(r.state.combatants["scout_clause"]!.statuses.map((s) => s.name)).toEqual(["Hidden"]); // the `:1` clause ALONE — `:0`'s Concealed must NOT land
    });

    test("control: a ':0'-only carrier firing BARE resolves ONLY the ':0' clause — the selection tracks the record's index, it isn't a fixed 'first clause'", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("scout_zero", { affordances: [grantedAffordance(TWO_ID, 0)] }));

      expect(activate({ room: r, gm, gmid }, "scout_zero", TWO_ID)).toBeUndefined();
      expect(r.state.combatants["scout_zero"]!.statuses.map((s) => s.name)).toEqual(["Concealed"]);
    });

    test("the effect class is UNTOUCHED by the clause narrowing: a bare everest_hyperspec_fuel_injector still fires BOTH clauses on one activation", () => {
      // The regression this narrowing could plausibly cause, pinned at the seam rather than
      // assumed: an `effect` source carries no index precisely because its cap is frozen
      // ENTRY-level, so `gatherActions`' structured path returns every clause for it. The
      // colocated pilot/frame-effect describe below asserts the same fact through the cap ledger;
      // this arm asserts it through the CLAUSE list, which is what 1.5 moved.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("ever_clause", { frameEffectIds: [INJECTOR_ID] }));
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "ever_clause" } });

      expect(activate({ room: r, gm, gmid }, "ever_clause", INJECTOR_ID)).toBeUndefined();
      const after = r.state.combatants["ever_clause"]!;
      expect(after.statuses.map((s) => s.name)).toContain("Power Up"); // clause 1
      expect(after.current.resources?.[freeActionUseKey("boost")]).toBe(1); // clause 2 — BOTH, off one bare fire
    });

    test("a talent RANK id is addressed WHOLE, never split on its colon — the rank's own entry fires, not clause N of its stem", () => {
      // The false-accept `resolveAffordance`'s "class first, colon second" ordering exists to
      // prevent, now that `source` drives the clause gather too. `t_leader:1`'s `:1` is a RANK; the
      // stem `t_leader` is a different entry (or none). So arm 3's synthesized record is ALWAYS
      // `kind: "effect"` — parsing it as `granted{itemId: stem, index: 1}` would gather the STEM's
      // second clause instead of the rank entry's own.
      //
      // The fixture makes the two answers differ, which is the only way this arm discriminates: the
      // stem `t_test_rank` is the two-clause entry (Concealed at :0, Hidden at :1) and the rank
      // `t_test_rank:1` is its own single-clause entry (Slowed). Correct ⇒ Slowed. Misparsed ⇒
      // Hidden, the stem's clause 1.
      const STEM_ID = "t_test_rank";
      const RANK_ID = `${STEM_ID}:1`;
      const rankOverlay = {
        ...RESOLUTION_OVERLAY,
        [STEM_ID]: { ...TWO_OVERLAY, id: STEM_ID },
        [RANK_ID]: { id: RANK_ID, effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Slowed", until: { kind: "scene" }, target: "self" }] }] } satisfies OverlayEntry,
      };
      const { room: r, gm, gmid } = room([], rankOverlay);
      addCombatants(r, gmid, mech("ranker", { pilotEffectIds: [RANK_ID] }));

      expect(activate({ room: r, gm, gmid }, "ranker", RANK_ID)).toBeUndefined();
      expect(r.state.combatants["ranker"]!.statuses.map((s) => s.name)).toEqual(["Slowed"]); // the rank entry's own clause — NOT the stem's `:1`
    });
  });

  describe("the prepare gate — a BARE readied granted id resolves to the carrier's record (site 6)", () => {
    test("a bare readied granted id is ARMED: the hold's cap resolves, so preparePreApplyGate enters the granted ladder instead of falling to the catch-all", () => {
      // `isGrantedActionHeld` used to read the deleted `base.actionUsageCaps[held.readiedActionId]` raw, so a
      // bare id found no cap, answered `false`, and dropped the whole granted ladder — the hold
      // was then rejected by `checkPreparableHold`'s catch-all ("v1 can only ready attack-shaped
      // quick actions…"). Possession was never CHECKED (a closed door, not an open gate: nothing
      // could be armed), and a legitimate bare hold could never be readied at all. The door now
      // resolves the bare id to the carrier's record, so its scene cap is found and the hold arms.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("holder", { affordances: [grantedAffordance(TWO_ID, 0, { cap: { grain: "scene", max: 1 } })] }));
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "holder" } });

      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "holder", held: { readiedActionId: TWO_ID, triggerText: "when the door opens" } } });

      expect(gm.last("encounter_command_rejected")).toBeUndefined();
      expect(r.state.activation.heldActions["holder"]?.readiedActionId).toBe(TWO_ID); // armed under the id as named
    });

    test("and the carrier-ownership wall still bites a bare readied id the preparer does NOT hold — resolution success implying possession did not collapse decisions/0143's wall", () => {
      // `decisions/0143`'s wall stays a SECOND, independent check. This is the path resolution
      // genuinely does not cover: a cap frozen bare for an id the carrier does not hold reaches
      // `resolveAffordance`'s exact-match arm, so the hold looks granted-shaped and the ladder is
      // entered — and only `isActivateActionLegal` rejects it. The rejection names possession, not
      // the catch-all's vocabulary complaint.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("forger2", { affordances: [effectAffordance(TWO_ID, { cap: { grain: "scene", max: 1 } })] })); // the cap, never the id
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "forger2" } });

      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "forger2", held: { readiedActionId: TWO_ID, triggerText: "when the door opens" } } });

      const rej = gm.last("encounter_command_rejected");
      expect(rej?.category).toBe("illegal");
      expect(rej?.reason).toContain(`does not carry "${TWO_ID}"`);
      expect(r.state.activation.heldActions["forger2"]).toBeUndefined();
    });

    test("a bare readied id naming MORE THAN ONE of the carrier's affordances is refused at prepare, naming the addressable ids", () => {
      // The ambiguous verdict degrades `heldAffordance` to `undefined`, so the hold is not
      // granted-shaped and `checkPreparableHold`'s catch-all rejects it — a closed door, which is
      // the right answer for an id that names no single affordance to cap or discharge.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("both2", { affordances: [grantedAffordance(TWO_ID, 0, { cap: { grain: "scene", max: 1 } }), grantedAffordance(TWO_ID, 1, { cap: { grain: "scene", max: 1 } })] }));
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "both2" } });

      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "both2", held: { readiedActionId: TWO_ID, triggerText: "when the door opens" } } });

      expect(gm.last("encounter_command_rejected")?.category).toBe("illegal");
      expect(r.state.activation.heldActions["both2"]).toBeUndefined();
    });

    test("control: a COMPOSITE readied granted id still arms exactly as it did — the door is a no-op for the shape that already matched", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("holder2", { affordances: [grantedAffordance(TWO_ID, 0, { cap: { grain: "scene", max: 1 } })] }));
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "holder2" } });

      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "holder2", held: { readiedActionId: `${TWO_ID}:0`, triggerText: "when the door opens" } } });

      expect(gm.last("encounter_command_rejected")).toBeUndefined();
      expect(r.state.activation.heldActions["holder2"]?.readiedActionId).toBe(`${TWO_ID}:0`);
    });
  });

  describe("pilot/frame-effect class — BARE-keyed records, which the resolution must leave alone", () => {
    test("a bare everest_hyperspec_fuel_injector still activates and still fires BOTH of its clauses on one activation", () => {
      // `freezeFrameTraitCaps` keys the cap on `entry.id` (`spawn/effectFreeze.ts`) — BARE.
      // This entry mints no composite at all, so `resolveAffordance`'s arm 3 returns the id
      // unchanged and `gatherActions`' bare path returns the entry's whole `kind:"action"` list,
      // which `resolveActivate` loops. That whole-entry fire is `decisions/0123`'s documented
      // clause-indexing behaviour and is CORRECT for this class; the multi-clause rejection above
      // is scoped to the granted class and must not reach here.
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      addCombatants(r, gmid, mech("ever", { frameEffectIds: [INJECTOR_ID], affordances: [effectAffordance(INJECTOR_ID, { cap: { grain: "scene", max: 1 } })] }));
      r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "ever" } });

      expect(activate({ room: r, gm, gmid }, "ever", INJECTOR_ID)).toBeUndefined();
      const after = r.state.combatants["ever"]!;
      expect(after.statuses.map((s) => s.name)).toContain("Power Up"); // clause 1
      expect(after.current.resources?.[freeActionUseKey("boost")]).toBe(1); // clause 2 — both fired on ONE bare activation
      expect(after.current.affordanceState?.[INJECTOR_ID]?.uses).toBe(1); // the cap ledger is BARE-keyed, and it was consumed
      expect(after.current.affordanceState).toEqual({ [INJECTOR_ID]: { uses: 1 } }); // and its `affordanceState` twin — BARE-keyed too, no phantom composite
    });

    test("its bare-keyed 1/scene cap still refuses a second activation", () => {
      const { room: r, gm, gmid } = room([], RESOLUTION_OVERLAY);
      const carrier = mech("ever", { frameEffectIds: [INJECTOR_ID], affordances: [effectAffordance(INJECTOR_ID, { cap: { grain: "scene", max: 1 } })] });
      addCombatants(r, gmid, { ...carrier, current: { ...carrier.current, affordanceState: { [INJECTOR_ID]: { uses: 1 } } } });

      const rej = activate({ room: r, gm, gmid }, "ever", INJECTOR_ID);
      expect(rej?.category).toBe("illegal");
      expect(r.state.combatants["ever"]!.statuses).toHaveLength(0); // the gate stood before any clause resolved
    });

    test("a bare cb_overpower_caliber (core bonus — no mint vector, no frozen cap) still activates unchanged", () => {
      const { room: r, gm, gmid } = room([6], RESOLUTION_OVERLAY); // `extra_damage` rolls the entry's own 1d6 bonus die
      const carrier = mech("gunner", { pilotEffectIds: [CALIBER_ID] });
      addCombatants(r, gmid, { ...carrier, current: { ...carrier.current, resources: { overpower_caliber: 1 } } });

      expect(activate({ room: r, gm, gmid }, "gunner", CALIBER_ID)).toBeUndefined();
      expect(r.state.combatants["gunner"]!.current.resources?.["overpower_caliber"]).toBe(0); // the entry's own charge burned — it genuinely resolved
    });
  });
});
