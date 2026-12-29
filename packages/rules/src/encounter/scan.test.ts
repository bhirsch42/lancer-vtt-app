/**
 * Scan (`act_scan`) — the pure-resolver layer proof that a successful Scan is a **mechanical
 * reveal**, not a GM-narrated no-op: `resolveActivate` emits a `disclosure_set` step (the `reveal`
 * atom) setting the target's `disclosure` to `"full"`.
 *
 * The Sensors-range + line-of-sight gate (the room rejects an out-of-range/blocked
 * `act_scan`, mirroring Bolster/Search) is exercised by `backend/src/encounterRoom.test.ts`
 * + the CLI proof (`cli/proofs/quick-tech.test.ts`), not here — this file is the resolver only.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  invertSteps,
  withDisclosureLevel,
  disclosureOf,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveActivate, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";

const EFFECTS: EffectsConfig = {}; // opt in with the loaded seed overlay

function mech(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      sensors: 10,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    ...over,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const SCAN = (over: Partial<RequestActivate> = {}): RequestActivate => ({
  type: "request_activate",
  actor: "A",
  action: "act_scan",
  target: "B",
  ...over,
});

function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("act_scan — the SCAN quick tech action now mechanically reveals (Phase 3)", () => {
  test("a Scan against a never-scanned target emits a disclosure_set step to 'full' (prev undefined — the raw stored field, not disclosureOf's Phase 4 default)", () => {
    const state = arena(mech("A"), mech("B"));
    // `disclosureOf`'s DISPLAY default: a never-set combatant READS
    // `"class"` (RAW's always-public floor). The raw stored field is still genuinely `undefined`
    // — the step's recorded `prev` captures THAT (raw), not the defaulted read, so undo restores
    // the exact prior state losslessly (see `interpret.ts`'s `reveal` handler doc).
    expect(disclosureOf(state.combatants.B!)).toBe("class");
    const r = resolved(
      resolveActivate({ state, intent: SCAN(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    expect(r.steps).toEqual([{ op: "disclosure_set", target: "B", disclosure: "full", prev: undefined }]);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(disclosureOf(applied.state.combatants.B!)).toBe("full");
    // The scanner itself is unaffected — Scan reveals the TARGET, not the caster.
    expect(disclosureOf(applied.state.combatants.A!)).toBe("class");
  });

  test("the applied reveal converges on the SAME withDisclosureLevel helper the GM's manual set_disclosure uses — not a duplicated mutation", () => {
    // Build the expected post-state by calling withDisclosureLevel directly (the GM writer's
    // own mutation) and confirm applyResolved's disclosure_set step lands the IDENTICAL shape.
    const state = arena(mech("A"), mech("B"));
    const r = resolved(
      resolveActivate({ state, intent: SCAN(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    const viaStep = applyResolved(state, r.steps).combatants.B!;
    const viaHelper = withDisclosureLevel(state.combatants.B!, "full");
    expect(viaStep).toEqual(viaHelper);
  });

  test("scanning a target already at 'full' is a no-op — no step, no redundant write", () => {
    const state = arena(mech("A"), mech("B", { disclosure: "full" }));
    const r = resolved(
      resolveActivate({ state, intent: SCAN(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    expect(r.steps).toEqual([]);
  });

  test("undo round-trips the reveal — invertSteps restores the prior disclosure, including 'never scanned' (now reads 'class', Phase 4's RAW default)", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(
      resolveActivate({ state, intent: SCAN(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    const applied = applyResolved(state, r.steps);
    expect(disclosureOf(applied.combatants.B!)).toBe("full");
    const undone = applyResolved(applied, invertSteps(r.steps));
    expect(disclosureOf(undone.combatants.B!)).toBe("class");
    // A redo (invert-of-invert) rebuilds the exact original reveal.
    const redone = applyResolved(undone, invertSteps(invertSteps(r.steps)));
    expect(disclosureOf(redone.combatants.B!)).toBe("full");
  });

  test("undo round-trips from a pre-existing 'class'/'loadout' level too (restores that level, not undefined)", () => {
    const state = arena(mech("A"), mech("B", { disclosure: "loadout" }));
    const r = resolved(
      resolveActivate({ state, intent: SCAN(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    expect(r.steps).toEqual([{ op: "disclosure_set", target: "B", disclosure: "full", prev: "loadout" }]);
    const applied = applyResolved(state, r.steps);
    expect(disclosureOf(applied.combatants.B!)).toBe("full");
    const undone = applyResolved(applied, invertSteps(r.steps));
    expect(disclosureOf(undone.combatants.B!)).toBe("loadout");
  });

  test("scanning without a target (self-omitted target) falls back to self, per every other grounded atom's default", () => {
    // Not a real Scan usage (Scan always names a target in play), but proves the `reveal`
    // atom's `target?:` defaults exactly like `add_status`/`set_hp` — no bespoke fallback.
    const state = arena(mech("A"), mech("B"));
    const r = resolved(
      resolveActivate({ state, intent: SCAN({ target: undefined }), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    expect(r.steps).toEqual([{ op: "disclosure_set", target: "A", disclosure: "full", prev: undefined }]);
  });
});
