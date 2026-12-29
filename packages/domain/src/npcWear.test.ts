/**
 * `apply_npc_wear` / `clear_npc_wear` — the roster's allied-NPC wear ledger (`decisions/0196`),
 * and the undo scope its direct edits file under.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { applyRoster } from "./reducer";
import { emptyRoster } from "./migrate";
import { npcWearScope, scopeOfRosterCommand } from "./history";
import type { RosterCommand } from "./commands";
import type { NpcWear } from "./types";

const apply = (key: string, wear: NpcWear): RosterCommand => ({ type: "apply_npc_wear", actorId: "gm", key, wear });
const clear = (key: string): RosterCommand => ({ type: "clear_npc_wear", actorId: "gm", key });

describe("apply_npc_wear", () => {
  test("seeds a key, and its inverse clears it so the field disappears", () => {
    const r = unwrap(applyRoster(emptyRoster(), apply("rocket", { hp: 27 })));
    expect(r.state.npcWear).toEqual({ rocket: { hp: 27 } });
    expect(r.inverse).toEqual(clear("rocket"));
    expect(unwrap(applyRoster(r.state, r.inverse)).state).toEqual(emptyRoster());
  });

  test("replaces the whole entry, and its inverse puts the prior entry back", () => {
    const seeded = unwrap(applyRoster(emptyRoster(), apply("rocket", { hp: 27, stress: 1 }))).state;
    const r = unwrap(applyRoster(seeded, apply("rocket", { hp: 18 })));
    expect(r.state.npcWear).toEqual({ rocket: { hp: 18 } });
    expect(r.inverse).toEqual(apply("rocket", { hp: 27, stress: 1 }));
  });

  test("an empty wear removes the entry (pristine is absent)", () => {
    const seeded = unwrap(applyRoster(emptyRoster(), apply("rocket", { hp: 27 }))).state;
    expect("npcWear" in unwrap(applyRoster(seeded, apply("rocket", {}))).state).toBe(false);
  });

  test("keeps the destroyed marker and drops undefined fields", () => {
    const r = unwrap(applyRoster(emptyRoster(), apply("rocket", { destroyed: true, hp: undefined })));
    expect(r.state.npcWear).toEqual({ rocket: { destroyed: true } });
  });

  test("rejects a blank key and a negative or fractional track", () => {
    expect(applyRoster(emptyRoster(), apply("  ", { hp: 3 })).ok).toBe(false);
    expect(applyRoster(emptyRoster(), apply("rocket", { hp: -1 })).ok).toBe(false);
    expect(applyRoster(emptyRoster(), apply("rocket", { structure: 1.5 })).ok).toBe(false);
  });
});

describe("clear_npc_wear", () => {
  test("clears one key, leaves the others, and its inverse restores it", () => {
    const two = unwrap(applyRoster(unwrap(applyRoster(emptyRoster(), apply("rocket", { hp: 27 }))).state, apply("mule", { stress: 2 }))).state;
    const r = unwrap(applyRoster(two, clear("rocket")));
    expect(r.state.npcWear).toEqual({ mule: { stress: 2 } });
    expect(r.inverse).toEqual(apply("rocket", { hp: 27 }));
  });

  test("clearing an absent key is a no-op", () => {
    const r = unwrap(applyRoster(emptyRoster(), clear("rocket")));
    expect(r.state).toEqual(emptyRoster());
    expect(r.inverse).toEqual(clear("rocket"));
  });
});

test("apply and clear report a roster_ledger_changed event, even as a no-op", () => {
  const event = { type: "roster_ledger_changed", ledger: "npcWear", key: "rocket" } as const;
  expect(unwrap(applyRoster(emptyRoster(), apply("rocket", { hp: 3 }))).events).toEqual([event]);
  expect(unwrap(applyRoster(emptyRoster(), clear("rocket"))).events).toEqual([event]);
});

test("a direct wear edit files under the key's scope", () => {
  expect(scopeOfRosterCommand(apply("rocket", { hp: 1 }))).toBe(npcWearScope("rocket"));
  expect(scopeOfRosterCommand(clear("rocket"))).toBe("npc-wear:rocket");
});
