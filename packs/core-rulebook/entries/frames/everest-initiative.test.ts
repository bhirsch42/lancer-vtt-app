/**
 * Entry test — `everest_initiative` (Everest trait Initiative): "1/scene the Everest may take any
 * quick action as a free action."
 *
 * The entry is one FREE `action` clause whose `grant_action_allowance` grants the carrier a bonus
 * use of the reserved `GRANT_FREE_QUICK_ACTION_SENTINEL`. That step keeps `resolveActivate` from
 * returning zero steps, and it is the signal `grantsFreeQuickAction`
 * (`packages/rules/src/encounter/referee/refereeIntent.ts`) reads to fold a `grant_action_allowance`
 * command: +1 Quick action on the turn budget.
 *
 * **This test proves the schema and the reachability/resolution half.** `packs/core-rulebook`
 * carries no `@lancer-vtt/compendium` dependency, so the budget grant landing, the 1/scene cap
 * refusing a second activation, and `enumerateActions` surfacing the id are proven in
 * `packages/rules/src/encounter/spawn.test.ts` ("frame trait usage caps") and
 * `backend/src/encounterRoom.test.ts`'s "EncounterRoom — Initiative" describe block.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  grantedActionAllowanceKey,
  GRANT_FREE_QUICK_ACTION_SENTINEL,
  type Combatant,
  type EncounterState,
  type ResourceDeltaStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  gatherActions,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  type EffectsConfig,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "everest_initiative";

/** A mech combatant carrying `frameEffectIds` — the G.1 seam this trait's id addresses. */
function mech(id: string, opts: { frameEffectIds?: string[] }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      ...(opts.frameEffectIds ? { frameEffectIds: opts.frameEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("everest_initiative — the Everest's 'Initiative' frame trait, 1/scene free quick action", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a FREE action whose effect grants the reserved free-quick-action sentinel to itself", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "free",
          effect: [{ op: "grant_action_allowance", actionId: GRANT_FREE_QUICK_ACTION_SENTINEL }],
        },
      ],
    });
  });

  test("reachable off a real combatant's own frameEffectIds address — gatherActions finds the action, resolveActivate resolves it as a FREE activation with a real recorded step", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID] });
    const state = arena(A);
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const actionId = A.base.frameEffectIds![0]!;
    expect(actionId).toBe(shipped.id);
    const gathered = gatherActions({ ownerId: A.id, entityId: actionId, overlay });
    expect(gathered).toHaveLength(1);
    expect(gathered[0]!.effect.activation).toBe("free");

    const intent: RequestActivate = { type: "request_activate", actor: "A", action: actionId };
    const effects: EffectsConfig = { overlay };
    const r = resolved(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects }));

    // Non-empty steps is load-bearing (see the file header doc): a zero-step activation would
    // never reach the room's grant-folding sibling in the real pipeline.
    expect(r.command.steps.length).toBeGreaterThan(0);
    const grant = r.steps.find((s): s is ResourceDeltaStep => s.op === "resource_delta");
    if (!grant) throw new Error("expected a resource_delta step");
    expect(grant.target).toBe("A");
    expect(grant.key).toBe(grantedActionAllowanceKey(GRANT_FREE_QUICK_ACTION_SENTINEL));
    expect(grant.delta).toBe(1);
  });

  test("control: the SAME arena/intent with NO everest_initiative overlay entry throws (not free-floating engine behavior)", () => {
    const A = mech("A", { frameEffectIds: [ENTITY_ID] });
    const state = arena(A);
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
    expect(gatherActions({ ownerId: A.id, entityId: ENTITY_ID, overlay: SEED_OVERLAY })).toEqual([]);
  });
});
