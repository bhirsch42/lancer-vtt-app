/**
 * Wreck-conversion tests: the pure,
 * dice-free `resolveWreckConversions` — which destroyed mechs/NPCs are eligible right now,
 * the unplace step it hands back, and the wreck combatant's statline. The backend hand-chain
 * that composes these into a real `batch[apply_resolved, add_combatant]` command (and the
 * undo round-trip through the real reducer/history) is covered in
 * `backend/src/encounterRoom.test.ts`'s "mech-destruction: wreck conversion" suite.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  hexCell,
  emptyEncounter,
  applyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { destroyedConversionKind, eligibleForWreck, resolveWreckConversions, wreckIdFor, WRECK_OBJECT_PROFILE } from "./wreckConversion";

type MechArgs = {
  id: string;
  kind?: Combatant["kind"];
  pos?: Cell | null;
  size?: number;
  statuses?: Combatant["statuses"];
  /**
   * The frozen `destructionOutcome` — defaults to `"wreck"`,
   * mirroring `spawnMech`/a non-Biological `spawnNpc`'s real default. A Biological-carrier
   * test passes `"corpse"` explicitly (mirrors `spawnNpc`'s `role`-derived stamp) — the
   * status alone no longer drives `destroyedConversionKind`'s wreck/corpse dispatch.
   */
  destructionOutcome?: Combatant["base"]["destructionOutcome"];
};
function deadMech(args: MechArgs): Combatant {
  const {
    id,
    kind = "mech",
    pos = hexCell(0, 0),
    size = 1,
    statuses = [{ name: "Destroyed", expiry: { kind: "scene" } as const }],
    destructionOutcome = "wreck",
  } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size,
      ...(kind === "mech" ? { maxHeat: 6 } : {}),
      maxStructure: kind === "mech" ? 4 : undefined, maxStress: kind === "mech" ? 4 : undefined,
      destructionOutcome,
      // Only mech/npc/pilot/object/deployable are ever passed as `kind` in this file (no
      // drone), so the generic mech/pilot-vs-else mapping is exact.
      allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
    },
    current: { hp: 0, ...(kind === "mech" ? { heat: 0 } : {}) },
    statuses,
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("eligibleForWreck", () => {
  test("a placed, destroyed mech is eligible", () => {
    expect(eligibleForWreck(deadMech({ id: "M" }))).toBe(true);
  });

  test("a placed, destroyed NPC is eligible", () => {
    expect(eligibleForWreck(deadMech({ id: "N", kind: "npc" }))).toBe(true);
  });

  test("a pilot is never eligible (not a mech/npc kind)", () => {
    expect(eligibleForWreck(deadMech({ id: "P", kind: "pilot" }))).toBe(false);
  });

  test("an object/deployable is never eligible (this seam is for mech/npc wrecks only)", () => {
    expect(eligibleForWreck(deadMech({ id: "O", kind: "object" }))).toBe(false);
    expect(eligibleForWreck(deadMech({ id: "D", kind: "deployable" }))).toBe(false);
  });

  test("a LIVE (non-Destroyed) mech is never eligible", () => {
    expect(eligibleForWreck(deadMech({ id: "M", statuses: [] }))).toBe(false);
  });

  test("a VAPORIZED destroy is skipped — no wreck for an annihilated mech", () => {
    const c = deadMech({
      id: "M",
      statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Vaporized", expiry: { kind: "scene" } }],
    });
    expect(eligibleForWreck(c)).toBe(false);
  });

  test("a Biological carrier is skipped — a destroyed monster is a corpse, not a wreck", () => {
    const c = deadMech({
      id: "N",
      kind: "npc",
      statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Biological", expiry: { kind: "until_removed" } }],
      destructionOutcome: "corpse",
    });
    expect(eligibleForWreck(c)).toBe(false);
  });

  test("an UNPLACED destroyed mech is skipped — the idempotency marker (already converted)", () => {
    expect(eligibleForWreck(deadMech({ id: "M", pos: null }))).toBe(false);
  });
});

describe("resolveWreckConversions", () => {
  test("no eligible combatant -> empty conversions, no warnings noise", () => {
    const s = arena(deadMech({ id: "M", statuses: [] })); // still alive
    const { conversions } = resolveWreckConversions(s);
    expect(conversions).toEqual([]);
  });

  test("a destroyed mech converts: unplace step + a monolithic wreck at its former anchor", () => {
    const pos = hexCell(2, 3);
    const s = arena(deadMech({ id: "M", pos, size: 1 }));
    const { conversions } = resolveWreckConversions(s);
    expect(conversions).toHaveLength(1);
    const conv = conversions[0]!;
    expect(conv.deadId).toBe("M");
    expect(conv.unplaceStep).toEqual({ op: "move", target: "M", from: pos, to: null });
    expect(conv.wreck).toBeDefined();
    expect(conv.wreck!.kind).toBe("object");
    expect(conv.wreck!.pos).toEqual(pos);
    expect(conv.wreck!.id).toBe(wreckIdFor("M"));
    // RAW object defaults at the dead mech's SIZE (Core p.87): 10 HP per SIZE, 5 Evasion, 0 Armor.
    expect(conv.wreck!.base.maxHp).toBe(10);
    expect(conv.wreck!.base.evasion).toBe(5);
    expect(conv.wreck!.base.armor).toBe(0);
    expect(conv.wreck!.base.size).toBe(1);
    // Hard cover, passable (blocksMovement false), moveCost 2, no blocksSight.
    expect(conv.wreck!.base.objectProfile).toEqual(WRECK_OBJECT_PROFILE);
    expect(conv.wreck!.base.objectProfile?.blocksSight).toBeUndefined();
    // ONE monolithic object, not sections — no objectGroupId.
    expect(conv.wreck!.objectGroupId).toBeUndefined();
  });

  test("a SIZE-2 mech's wreck is SIZE 2 with 20 HP (10 * SIZE)", () => {
    const s = arena(deadMech({ id: "M", size: 2 }));
    const { conversions } = resolveWreckConversions(s);
    expect(conversions[0]!.wreck!.base.size).toBe(2);
    expect(conversions[0]!.wreck!.base.maxHp).toBe(20);
  });

  test("a vaporized destroy converts to an UNPLACE WITHOUT a wreck (the D6 amendment — nothing remains)", () => {
    const pos = hexCell(1, 1);
    const s = arena(
      deadMech({
        id: "M",
        pos,
        statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Vaporized", expiry: { kind: "scene" } }],
      }),
    );
    const { conversions } = resolveWreckConversions(s);
    expect(conversions).toHaveLength(1);
    const conv = conversions[0]!;
    expect(conv.deadId).toBe("M");
    expect(conv.unplaceStep).toEqual({ op: "move", target: "M", from: pos, to: null });
    expect(conv.wreck).toBeUndefined(); // annihilated — no wreck, only the unplace.
    expect(destroyedConversionKind(s.combatants["M"]!)).toBe("unplace");
  });

  test("an already-unplaced vaporized mech is skipped on a re-scan (idempotent, same pos marker)", () => {
    const s = arena(
      deadMech({
        id: "M",
        pos: null,
        statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Vaporized", expiry: { kind: "scene" } }],
      }),
    );
    expect(resolveWreckConversions(s).conversions).toEqual([]);
    expect(destroyedConversionKind(s.combatants["M"]!)).toBeNull();
  });

  test("a Biological carrier converts NOTHING — the corpse stays on the board", () => {
    const s = arena(
      deadMech({
        id: "N",
        kind: "npc",
        statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Biological", expiry: { kind: "until_removed" } }],
        destructionOutcome: "corpse",
      }),
    );
    expect(resolveWreckConversions(s).conversions).toEqual([]);
    expect(destroyedConversionKind(s.combatants["N"]!)).toBeNull();
  });

  test("Vaporized wins over Biological — an annihilated creature is unplaced too (nothing remains of it either)", () => {
    // Unreachable through today's emitters (only a meltdown vaporizes, and only mechs melt
    // down), but the classifier's precedence is pinned so a future emitter can't drift it.
    const pos = hexCell(0, 2);
    const s = arena(
      deadMech({
        id: "N",
        kind: "npc",
        pos,
        statuses: [
          { name: "Destroyed", expiry: { kind: "scene" } },
          { name: "Vaporized", expiry: { kind: "scene" } },
          { name: "Biological", expiry: { kind: "until_removed" } },
        ],
        destructionOutcome: "corpse",
      }),
    );
    const { conversions } = resolveWreckConversions(s);
    expect(conversions).toHaveLength(1);
    expect(conversions[0]!.wreck).toBeUndefined();
    expect(destroyedConversionKind(s.combatants["N"]!)).toBe("unplace");
  });

  test("multiple destroyed mechs convert together, sorted by id (deterministic, replay-stable)", () => {
    const s = arena(
      deadMech({ id: "Zulu", pos: hexCell(5, 0) }),
      deadMech({ id: "Alpha", pos: hexCell(0, 0) }),
    );
    const { conversions } = resolveWreckConversions(s);
    expect(conversions.map((c) => c.deadId)).toEqual(["Alpha", "Zulu"]);
  });

  test("a LIVE mech alongside a destroyed one only converts the destroyed one", () => {
    const s = arena(deadMech({ id: "Dead" }), deadMech({ id: "Alive", statuses: [] }));
    const { conversions } = resolveWreckConversions(s);
    expect(conversions.map((c) => c.deadId)).toEqual(["Dead"]);
  });

  test("an already-converted (unplaced) destroyed mech is skipped on a re-scan (idempotent)", () => {
    const s = arena(deadMech({ id: "M", pos: null }));
    expect(resolveWreckConversions(s).conversions).toEqual([]);
  });
});

/**
 * **Wreck ids replay identically** (`projects/silent-equipment-autopick.md` Phase 1 validation).
 *
 * `decisions/0164` Decision 1 makes hazard chains halt-and-replay-capable, and those chains run
 * `spawnDestructionConsequences` — so a mine detonation or meltdown that kills a mech and then
 * halts for a System Trauma pick re-runs the conversion on the answered re-submit. If the wreck's
 * id were minted off anything but the dead combatant (a counter, a uuid, the map's key order), the
 * two runs would spawn two DIFFERENT tokens and the replay would diverge silently.
 *
 * The project's rot-check reasoned that `resolveWreckConversions` is pure and mints off the dead
 * id, so ids replay. That reasoning is correct; this pins it rather than leaving it as a belief,
 * because nothing else in the file asserts the id at all — the existing coverage checks WHICH
 * combatants convert and in what order, never what the spawned wreck is called.
 *
 * Non-vacuity, measured: giving `wreckIdFor` a random suffix took all three cases below red (plus
 * one pre-existing case in this file). Reverted.
 */
describe("wreck ids are replay-stable", () => {
  const wreckIds = (s: EncounterState): (string | undefined)[] => resolveWreckConversions(s).conversions.map((c) => c.wreck?.id);

  test("two runs over the same state mint identical wreck ids", () => {
    const s = arena(deadMech({ id: "Zulu", pos: hexCell(5, 0) }), deadMech({ id: "Alpha", pos: hexCell(0, 0) }));
    expect(wreckIds(s)).toEqual(["Alpha:wreck", "Zulu:wreck"]);
    expect(wreckIds(s)).toEqual(wreckIds(s));
    // Not just equal twice: nothing about the id depends on call count or wall-clock.
    const runs = Array.from({ length: 50 }, () => wreckIds(s));
    expect(new Set(runs.map((r) => r.join(","))).size).toBe(1);
  });

  test("the id is a pure function of the DEAD combatant's id, not of map order or spawn order", () => {
    // Same combatants, opposite insertion order — the `Object.values` sweep sees a different key
    // order, which must not reach the minted ids.
    const forward = arena(deadMech({ id: "Alpha", pos: hexCell(0, 0) }), deadMech({ id: "Zulu", pos: hexCell(5, 0) }));
    const reversed = arena(deadMech({ id: "Zulu", pos: hexCell(5, 0) }), deadMech({ id: "Alpha", pos: hexCell(0, 0) }));
    expect(Object.keys(forward.combatants)).not.toEqual(Object.keys(reversed.combatants));
    expect(wreckIds(reversed)).toEqual(wreckIds(forward));
    // And each id is exactly what `wreckIdFor` mints — the seam a replay would have to agree on.
    expect(wreckIds(forward)).toEqual([wreckIdFor("Alpha"), wreckIdFor("Zulu")]);
  });

  test("a Vaporized carrier mints no wreck at all, on every run", () => {
    const s = arena(
      deadMech({ id: "Alpha", pos: hexCell(0, 0), statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Vaporized", expiry: { kind: "scene" } }] }),
      deadMech({ id: "Zulu", pos: hexCell(5, 0) }),
    );
    expect(wreckIds(s)).toEqual([undefined, "Zulu:wreck"]);
    expect(wreckIds(s)).toEqual(wreckIds(s));
  });
});
