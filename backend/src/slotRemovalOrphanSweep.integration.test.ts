/**
 * **A removed slot must not orphan its units**, at the tier where the sweep actually lands.
 *
 * The invariant, stated once: *a slot removed while it both **owned** and **co-drove**
 * units leaves no unit pointing at the dead id in **either** field, and `restore_slot`
 * restores both exactly.* Both halves live in one test on purpose — a scalar-only sweep
 * passes a scalar-only test, and a departed player left in a co-list keeps co-driving
 * every unit they were ever added to (two carrier fields, two shapes).
 *
 * **Why this is a driver test and not a reducer test.** A reducer-tier seam
 * (`packages/domain/src/game/reducer.test.ts`) is structurally impossible: `GameState`
 * holds slots / password / table scene and no combatants at all, so the pure game
 * reducer has nothing to sweep. The sweep is driver-side, in `GameRoom`, through the
 * injected `ControlAssignmentIO` — the same driver-captured-payload shape `CapturedRoom`
 * uses, and for the same reason its docstring gives. So this boots the REAL machinery
 * (`WorldRooms` over an `InMemoryWorldStore` → a real `GameRoom` wired to real
 * `EncounterRoom`s) and drives the real `game_command` / `game_undo` / `game_redo` wire
 * messages. No websockets: `GameRoom.handle` takes the verified slot id directly, and
 * the transport is not what is under test here.
 *
 * It also pins the two things most likely to be quietly broken later: the sweep spans
 * EVERY encounter room (not just the active one), and undo/redo of a removal round-trips
 * with no cumulative drift.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";

const compendium = loadCoreCompendium();

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A minimal placed mech; only the three control fields are read by anything here. */
function unit(id: string, controllerSlotId: string | null, coControllerSlotIds?: string[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1,
      attackBonus: 0, allegiance: "pc", weapons: [],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: null,
    controllerSlotId,
    ...(coControllerSlotIds === undefined ? {} : { coControllerSlotIds }),
  };
}

/** The same unit with a visibility grant on it (`decisions/0179`) — a wrapper rather than a
 * fourth parameter, which the repo's `max-params-3` lint gate rejects. */
function seenBy(c: Combatant, visibilityGrantSlotIds: string[]): Combatant {
  return { ...c, visibilityGrantSlotIds };
}

function encounter(id: string, ...combatants: Combatant[]): { snapshot: { state: EncounterState } } {
  return {
    snapshot: {
      state: {
        ...emptyEncounter(id, id, "2d-square"),
        combatants: Object.fromEntries(combatants.map((c) => [c.id, c])),
      },
    },
  };
}

const ALPHA = "enc-alpha";
const BETA = "enc-beta";

/**
 * Alice OWNS `alice-mech` in the live fight and `far-mech` in a second room,
 * CO-DRIVES `bobs-mech` beside Carol, and holds a VIEW GRANT on `watched-mech` she does not
 * drive at all (`decisions/0179` — the third field, and the one shape that only the view
 * list can express). `bystander` names her nowhere — it is the control that distinguishes a
 * scoped sweep from a blanket clear.
 */
function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Orphan-sweep Test",
        passwordHash: null,
        tableScene: { kind: "encounter", encounterId: ALPHA },
        savedRulings: {},
        backdrop: null,
        slots: {
          gm: slot("gm", "GM", "gm"),
          alice: slot("alice", "Alice", "player"),
          bob: slot("bob", "Bob", "player"),
          carol: slot("carol", "Carol", "player"),
        },
      },
      tokens: { gm: "tok-gm", alice: "tok-alice", bob: "tok-bob", carol: "tok-carol" },
    },
    encounters: {
      [ALPHA]: encounter(
        ALPHA,
        unit("alice-mech", "alice"),
        unit("bobs-mech", "bob", ["alice", "carol"]),
        seenBy(unit("watched-mech", "bob", ["carol"]), ["alice", "carol"]),
        seenBy(unit("bystander", "bob", ["carol"]), ["carol"]),
      ),
      [BETA]: encounter(BETA, unit("far-mech", "alice")),
    },
  });
}

let world: WorldRooms;

beforeEach(async () => {
  world = await WorldRooms.boot(freshStore(), { hostKey: "gm", compendium });
});

/** The live control fields of one combatant, read off the authoritative room state. */
function control(
  encounterId: string,
  combatantId: string,
): { owner: string | null | undefined; co: string[] | undefined; view: string[] | undefined } {
  const c = world.resolveEncounter(encounterId).state.combatants[combatantId];
  return { owner: c?.controllerSlotId, co: c?.coControllerSlotIds, view: c?.visibilityGrantSlotIds };
}

/** Every combatant, in every room, that still names `slotId` in ANY of the three control fields. */
function stillNaming(slotId: string): string[] {
  const hits: string[] = [];
  for (const id of world.encounterIds()) {
    for (const c of Object.values(world.resolveEncounter(id).state.combatants)) {
      const named =
        c.controllerSlotId === slotId ||
        (c.coControllerSlotIds ?? []).includes(slotId) ||
        (c.visibilityGrantSlotIds ?? []).includes(slotId);
      if (named) hits.push(`${id}/${c.id}`);
    }
  }
  return hits;
}

const removeAlice = () =>
  world.game.handle("gm", {
    type: "game_command",
    actorId: "gm",
    command: { type: "remove_slot", actorId: "gm", slotId: "alice" },
  });

describe("unit-control-assignment Phase B — a removed slot orphans nothing", () => {
  test("the fixture starts with Alice genuinely owning AND co-driving units (the window this test asserts inside)", () => {
    // A hollow negative otherwise: "no unit names alice" is trivially true if the
    // fixture never gave her any. Establish the positive first.
    expect(stillNaming("alice").sort()).toEqual([
      `${ALPHA}/alice-mech`,
      `${ALPHA}/bobs-mech`,
      `${ALPHA}/watched-mech`,
      `${BETA}/far-mech`,
    ]);
  });

  test("removing the slot leaves no unit pointing at the dead id in ANY of the three fields", async () => {
    await removeAlice();

    expect(world.game.state.slots.alice).toBeUndefined();
    expect(stillNaming("alice")).toEqual([]);
    // The owner of record is NULLED (GM-owned — the absence of a controlling slot).
    expect(control(ALPHA, "alice-mech").owner).toBeNull();
    // The co-list is FILTERED, not cleared: Carol keeps co-driving, Bob keeps owning. The
    // `view: []` is the capture's documented `undefined → []` canonicalization (see
    // `CapturedControlAssignment`'s doc) — this unit never had a view list, and a swept unit
    // comes back carrying an explicit empty one. Indistinguishable everywhere it is read.
    expect(control(ALPHA, "bobs-mech")).toEqual({ owner: "bob", co: ["carol"], view: [] });
    // The VIEW list sweeps the same way (`decisions/0179`): a departed slot must not keep
    // SEEING a unit any more than it keeps driving one, and Carol's grant survives.
    expect(control(ALPHA, "watched-mech")).toEqual({ owner: "bob", co: ["carol"], view: ["carol"] });
    // …and the sweep reaches every room, not just the one on the table.
    expect(control(BETA, "far-mech").owner).toBeNull();
  });

  /**
   * The Phase G half, stated on its own so the claim survives an edit to the broader tests
   * above (`decisions/0179`). `watched-mech` is the shape only the view list can express:
   * Alice can SEE it and cannot drive it — she is in neither the owner slot nor the co-list.
   * A sweep that handled only the two control fields would leave a departed player watching
   * every unit they were ever shown, and `decisions/0146`'s same-name re-mint would hand that
   * view straight to whoever took the seat next.
   */
  test("a removed slot vanishes from the VIEW list too, and the restore brings it back", async () => {
    expect(control(ALPHA, "watched-mech").view).toEqual(["alice", "carol"]); // the window
    expect(control(ALPHA, "watched-mech").co).toEqual(["carol"]); // …and she never drove it

    await removeAlice();
    expect(control(ALPHA, "watched-mech").view).toEqual(["carol"]);

    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    expect(control(ALPHA, "watched-mech").view).toEqual(["alice", "carol"]);
  });

  test("a unit that never named the removed slot is untouched", async () => {
    await removeAlice();
    expect(control(ALPHA, "bystander")).toEqual({ owner: "bob", co: ["carol"], view: ["carol"] });
  });

  test("undo restores ALL THREE fields exactly — the sweep is invertible, not one-way", async () => {
    await removeAlice();
    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });

    expect(world.game.state.slots.alice).toBeDefined();
    expect(control(ALPHA, "alice-mech").owner).toBe("alice");
    expect(control(ALPHA, "bobs-mech")).toEqual({ owner: "bob", co: ["alice", "carol"], view: [] });
    expect(control(ALPHA, "watched-mech")).toEqual({ owner: "bob", co: ["carol"], view: ["alice", "carol"] });
    expect(control(BETA, "far-mech").owner).toBe("alice");
  });

  test("redo re-sweeps, and a second undo/redo cycle drifts nowhere", async () => {
    await removeAlice();
    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    await world.game.handle("gm", { type: "game_redo", actorId: "gm" });
    expect(stillNaming("alice")).toEqual([]);
    expect(control(ALPHA, "bobs-mech").co).toEqual(["carol"]);

    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    await world.game.handle("gm", { type: "game_redo", actorId: "gm" });
    expect(stillNaming("alice")).toEqual([]);
    expect(control(ALPHA, "bobs-mech").co).toEqual(["carol"]);

    await world.game.handle("gm", { type: "game_undo", actorId: "gm" });
    expect(control(ALPHA, "bobs-mech")).toEqual({ owner: "bob", co: ["alice", "carol"], view: [] });
  });

  test("the sweep persists — a reboot off the same store sees the swept state", async () => {
    const store = freshStore();
    const first = await WorldRooms.boot(store, { hostKey: "gm", compendium });
    await first.game.handle("gm", {
      type: "game_command",
      actorId: "gm",
      command: { type: "remove_slot", actorId: "gm", slotId: "alice" },
    });
    const rebooted = await WorldRooms.boot(store, { hostKey: "gm", compendium });
    const c = rebooted.resolveEncounter(ALPHA).state.combatants["bobs-mech"];
    expect(c?.controllerSlotId).toBe("bob");
    expect(c?.coControllerSlotIds).toEqual(["carol"]);
    expect(rebooted.resolveEncounter(ALPHA).state.combatants["alice-mech"]?.controllerSlotId).toBeNull();
  });

  test("a rejected removal sweeps nothing — the capture is a pure read, taken before the reducer rules", async () => {
    // The GM slot owns a unit here, then removing it is rejected (last GM slot). If the
    // capture mutated as it read — the shape `captureAndDrop` uses — the rejection would
    // leave that unit stripped with the slot still in place.
    await world.resolveEncounter(ALPHA).handle("gm", {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_controller", actorId: "gm", combatantId: "bystander", controllerSlotId: "gm" },
    });
    expect(control(ALPHA, "bystander").owner).toBe("gm");

    await world.game.handle("gm", {
      type: "game_command",
      actorId: "gm",
      command: { type: "remove_slot", actorId: "gm", slotId: "gm" },
    });

    expect(world.game.state.slots.gm).toBeDefined();
    expect(control(ALPHA, "bystander").owner).toBe("gm");
  });

  test("a re-minted same-name slot inherits NOTHING — only the explicit inverse restores (decisions/0146)", async () => {
    await removeAlice();
    await world.game.handle("gm", {
      type: "game_command",
      actorId: "gm",
      command: { type: "define_slot", actorId: "gm", slotId: "alice", name: "Alice", role: "player" },
    });
    expect(world.game.state.slots.alice).toBeDefined();
    expect(stillNaming("alice")).toEqual([]);
  });
});
