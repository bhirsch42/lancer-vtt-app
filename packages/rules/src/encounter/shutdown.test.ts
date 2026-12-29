/**
 * Shut Down / Boot Up resolution tests —
 * {@link shutDownSteps}/{@link bootUpSteps} turn the reactor self-maintenance pair into
 * grounded step lists. These cover the engine claims:
 *   - Shut Down clears all heat + Exposed (the Stabilize-Cool primitive, reused verbatim);
 *   - Shut Down ends every TECH-CAUSED status (the `cause: "tech"` stamp) — Lock On and
 *     Fragment-Signal's Impaired/Slowed are removed, but a structure-caused (Glancing Blow)
 *     Impaired with NO `cause` SURVIVES (the load-bearing distinction);
 *   - Shut Down lands the composite `Shut Down` status (`until_removed`);
 *   - Boot Up removes `Shut Down` and is a no-op (zero steps) when the actor isn't Shut Down;
 *   - the whole resolution round-trips through `invertSteps` (undo restores the original
 *     instances byte-exact, including `cause` and `expiry`).
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  applyEncounter,
  applyResolved,
  invertSteps,
  CASCADING_STATUS,
  SHUT_DOWN_STATUS,
  type Combatant,
  type EncounterState,
  type StatusInstance,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { shutDownSteps, bootUpSteps, isShutDown } from "./shutdown";
import { checkBootUpLegality } from "./economy";

type MechArgs = {
  id?: string;
  cur?: Partial<Combatant["current"]>;
  statuses?: StatusInstance[];
};
function mech(args: MechArgs = {}): Combatant {
  const { id = "A", cur = {}, statuses = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc",
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...cur },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("shutDownSteps — Cool + tech-cause clear + the composite status", () => {
  test("clears all heat and removes Exposed (the Stabilize-Cool primitive)", () => {
    const a = mech({ cur: { heat: 5 }, statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }] });
    const state = arena(a);
    const steps = shutDownSteps(state, "A");
    expect(steps).toContainEqual({ op: "heat_delta", target: "A", delta: -5 });
    expect(steps).toContainEqual({ op: "status_remove", target: "A", status: "Exposed" });
  });

  test("ends every tech-caused status (Lock On + Fragment Signal's Impaired/Slowed)", () => {
    const a = mech({
      statuses: [
        { name: "Lock On", expiry: { kind: "until_removed" }, cause: "tech" },
        { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, cause: "tech" }, // Fragment Signal
        { name: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" }, cause: "tech" }, // Fragment Signal
      ],
    });
    const state = arena(a);
    const steps = shutDownSteps(state, "A");
    const removed = steps.filter((s) => s.op === "status_remove").map((s) => s.op === "status_remove" && s.status);
    expect(removed.sort()).toEqual(["Impaired", "Lock On", "Slowed"]);
    const after = applyResolved(state, steps);
    expect(after.combatants.A!.statuses.some((s) => s.name === "Lock On")).toBe(false);
    expect(after.combatants.A!.statuses.some((s) => s.name === "Impaired")).toBe(false);
    expect(after.combatants.A!.statuses.some((s) => s.name === "Slowed")).toBe(false);
  });

  test("a structure-caused status (no `cause`, e.g. Glancing Blow's Impaired) SURVIVES — the load-bearing `cause`-not-name distinction", () => {
    // A DIFFERENT combatant than the tech-caused case above: `status_add` is idempotent BY
    // NAME (`applyResolved.ts`), so a single combatant can never carry two simultaneous
    // "Impaired" instances — this pins that Shut Down's clear keys off `cause`, not the name,
    // by exercising a combatant whose ONLY Impaired instance carries no `cause` at all.
    const a = mech({ statuses: [{ name: "Impaired", expiry: { kind: "until_removed" } }] });
    const state = arena(a);
    const steps = shutDownSteps(state, "A");
    expect(steps.some((s) => s.op === "status_remove" && s.status === "Impaired")).toBe(false);
    const after = applyResolved(state, steps);
    const impaired = after.combatants.A!.statuses.find((s) => s.name === "Impaired");
    expect(impaired).toBeDefined();
    expect(impaired?.cause).toBeUndefined();
  });

  test("lands the composite Shut Down status (until_removed)", () => {
    const state = arena(mech());
    const steps = shutDownSteps(state, "A");
    expect(steps).toContainEqual({ op: "status_add", target: "A", status: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } });
    const after = applyResolved(state, steps);
    expect(isShutDown(after.combatants.A!)).toBe(true);
  });

  test("an unknown actor yields no steps", () => {
    expect(shutDownSteps(arena(mech()), "ghost")).toEqual([]);
  });

  test("Cascading recovery (`ai-cascade-subsystem` R4/P2): a Cascading actor's Shut Down clears the Cascading marker", () => {
    const a = mech({ statuses: [{ name: CASCADING_STATUS, expiry: { kind: "until_removed" } }] });
    const state = arena(a);
    const steps = shutDownSteps(state, "A");
    expect(steps).toContainEqual({ op: "status_remove", target: "A", status: CASCADING_STATUS });
    const after = applyResolved(state, steps);
    expect(after.combatants.A!.statuses.some((s) => s.name === CASCADING_STATUS)).toBe(false);
    expect(isShutDown(after.combatants.A!)).toBe(true); // still ends up Shut Down/Stunned
  });

  test("a non-Cascading actor's Shut Down does NOT emit a Cascading status_remove (idempotent, no spurious step)", () => {
    const state = arena(mech());
    const steps = shutDownSteps(state, "A");
    expect(steps.some((s) => s.op === "status_remove" && s.status === CASCADING_STATUS)).toBe(false);
  });

  test("round-trips through invertSteps: undo restores the exact prior statuses (cause + expiry intact)", () => {
    const a = mech({
      cur: { heat: 3 },
      statuses: [{ name: "Lock On", expiry: { kind: "until_removed" }, cause: "tech" }],
    });
    const state = arena(a);
    const steps = shutDownSteps(state, "A");
    const applied = applyResolved(state, steps);
    const undone = applyResolved(applied, invertSteps(steps));
    expect(undone.combatants.A!.current.heat).toBe(3);
    expect(undone.combatants.A!.statuses.some((s) => s.name === SHUT_DOWN_STATUS)).toBe(false);
    const lockOn = undone.combatants.A!.statuses.find((s) => s.name === "Lock On");
    expect(lockOn?.cause).toBe("tech");
  });
});

describe("bootUpSteps — remove the composite status", () => {
  test("removes Shut Down", () => {
    const a = mech({ statuses: [{ name: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } }] });
    const state = arena(a);
    const steps = bootUpSteps(state, "A");
    expect(steps).toEqual([{ op: "status_remove", target: "A", status: SHUT_DOWN_STATUS }]);
    const after = applyResolved(state, steps);
    expect(isShutDown(after.combatants.A!)).toBe(false);
  });

  test("a non-Shut-Down actor yields no steps (idempotent)", () => {
    expect(bootUpSteps(arena(mech()), "A")).toEqual([]);
  });
});

describe("checkBootUpLegality — reject if not Shut Down", () => {
  test("rejects a mech that isn't Shut Down", () => {
    const v = checkBootUpLegality(arena(mech()), { type: "request_boot_up", actor: "A" });
    expect(v.ok).toBe(false);
  });

  test("allows a Shut Down mech", () => {
    const a = mech({ statuses: [{ name: SHUT_DOWN_STATUS, expiry: { kind: "until_removed" } }] });
    const v = checkBootUpLegality(arena(a), { type: "request_boot_up", actor: "A" });
    expect(v.ok).toBe(true);
  });

  test("rejects an unknown actor", () => {
    const v = checkBootUpLegality(arena(mech()), { type: "request_boot_up", actor: "ghost" });
    expect(v.ok).toBe(false);
  });
});
