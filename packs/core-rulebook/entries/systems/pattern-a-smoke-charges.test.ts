/**
 * Entry test — `ms_pattern_a_smoke_charges`. Clause 0, the Smoke Grenade: "Throw a Smoke Grenade
 * within Range 5. All characters and objects within a Blast 2 area benefit from soft cover until
 * the end of your next turn, at which point the smoke disperses." A `create_area` mints a standing
 * Blast-2 `AreaEffect` at the thrown site, not a stamped status. Clause 1, the Smoke Mine: "This
 * mine detonates when any allied character moves over or adjacent to it. All characters and
 * objects within a Burst 3 area benefit from soft cover until the end of the detonating character's
 * next turn, at which point the smoke disperses." A `deploy_mine` with no damage, whose whole
 * payload is the area grant. It comes after the grenade (`decisions/0123` D3), so the mint's
 * `ms_pattern_a_smoke_charges:1` selects it.
 *
 * This test pins the shipped clauses, the row separation, and that resolving the mine clause
 * deploys a real, damageless, ally-triggered, area-granting mine. The walk-in/walk-out,
 * non-stacking and overlapping-cloud proofs live in
 * `packages/rules/src/encounter/smokeAreaCoverFold.test.ts`, and the `deploy_mine` atom's own proof
 * in `packages/rules/src/encounter/effects/interpret.deployMine.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type AreaEffect,
  type Combatant,
  type EncounterState,
  type SpawnObjectStep,
} from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

function actor(id: string, pos: ReturnType<typeof hexCell>): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_pattern_a_smoke_charges — Blast 2 grenade (create_area, D8) + Burst 3 Smoke Mine (deploy_mine, deployable-mine-affordances 2.4), grenade FIRST then mine (decisions/0123 D3's ordering convention)", () => {
  const shipped = loadEntry("ms_pattern_a_smoke_charges");

  test("the shipped entry schema-validates and carries BOTH clauses, grenade FIRST then mine", () => {
    expect(shipped).toEqual({
      id: "ms_pattern_a_smoke_charges",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "create_area", origin: "site", shape: "disk", size: 2, grants: "soft_cover", until: { kind: "turn", edge: "end", who: "source" } },
          ],
        },
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "deploy_mine", name: "Smoke Mine", burstRadius: 3, trigger: "ally", areaGrants: "soft_cover", groupId: "smoke_mine" },
          ],
        },
      ],
    });
  });

  test("firing the grenade row (:0) mints a live AreaEffect at the site, sourced on the thrower, and deploys NO mine — no `for_each` objects warning", () => {
    const state = arena(actor("A", hexCell(0, 0, 0)));
    const site = hexCell(2, 0, -2);
    const sites = [hexCell(1, 0, -1)]; // adjacent + free — a legal mine placement, supplied on the SAME intent
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_pattern_a_smoke_charges:0", site, sites };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, ms_pattern_a_smoke_charges: shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    // No `for_each: selector "..." includes objects/terrain...` advisory anywhere — the
    // create_area atom needs no select at all, so that warning class is dead for this entry.
    expect(r.warnings.filter((w) => w.includes("includes objects/terrain"))).toEqual([]);

    const areaAdds = r.steps.filter((s) => s.op === "area_add") as { op: "area_add"; area: AreaEffect }[];
    expect(areaAdds).toHaveLength(1);
    const area = areaAdds[0]!.area;
    expect(area.origin).toEqual(site);
    expect(area.shape).toBe("disk");
    expect(area.size).toBe(2);
    expect(area.grants).toBe("soft_cover");
    expect(area.source).toBe("A"); // defaults to the activator (the thrower) — `until` keys off THEIR next turn.
    expect(area.expiry).toEqual({ kind: "turn", edge: "end", who: "source" });

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(Object.values(applied.areaEffects ?? {})).toHaveLength(1);
    // No status was stamped anywhere (D4) — the throw creates an area record, not a status add.
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);

    // The mine clause did NOT leak, even though a legal `sites` pick was right there for it to
    // consume if it did — the load-bearing, adversarial-input half of the row-separation proof.
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false);
  });

  test("firing the mine row (:1) deploys a REAL Smoke Mine — Burst 3, NO damage/damageType, ally-triggered, soft-cover area, unarmed+concealed — and does NOT create the grenade's area", () => {
    const state = arena(actor("A", hexCell(0, 0, 0)));
    const site = hexCell(2, 0, -2); // the grenade's origin, supplied on the SAME intent
    const sites = [hexCell(1, 0, -1)]; // adjacent + free — a legal directed-deploy placement (D6)
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_pattern_a_smoke_charges:1", site, sites };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, ms_pattern_a_smoke_charges: shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned).toHaveLength(1);
    const mine = spawned[0]!.combatant;
    expect(mine.id).toBe("A:smoke_mine");
    expect(mine.pos).toEqual(sites[0]);
    expect(mine.concealed).toBe(true);
    expect(mine.mineProfile).toMatchObject({
      burstRadius: 3,
      trigger: "ally",
      areaGrants: "soft_cover",
      deployedBy: "A",
      armed: false, // mid-turn deployer — arms at THIS combatant's own turn-end
    });
    // No damage of any kind was authored — the Smoke Mine deals none at all (D2.1/2.4).
    expect(mine.mineProfile).not.toHaveProperty("damage");
    expect(mine.mineProfile).not.toHaveProperty("damageType");

    // The grenade clause did NOT leak, even though its `site` was right there to resolve
    // against — the load-bearing, adversarial-input half of the row-separation proof.
    expect(r.steps.some((s) => s.op === "area_add")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
  });

  test("control: the SAME arena/intent with NO ms_pattern_a_smoke_charges overlay entry throws (not free-floating engine behavior)", () => {
    const state = arena(actor("A", hexCell(0, 0, 0)));
    const site = hexCell(2, 0, -2);
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_pattern_a_smoke_charges:0", site };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
  });
});
