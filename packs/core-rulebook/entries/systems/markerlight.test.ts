/**
 * Entry test — `ms_markerlight`, Full Tech: the on-hit 2 heat, Lock On and the `Markerlit` mark,
 * and the mark's soft-cover denial while the Lock On holds (`ll1-readiness` 2.7). The ally-hit crit
 * upgrade and the once-per-window cap remain open demands; a green run of this file does not mean
 * "Markerlight mechanized."
 *
 * **Non-circular.** The positive case builds its `request_attack.weapon` from the
 * `enumerateActions` descriptor the real spawned carrier produces, never a hand-written
 * `"ms_markerlight:0"` literal, so it proves the bar's own row fires.
 * `packages/rules/src/encounter/resolve.systemGrantedTechAttack.test.ts` proves the engine half
 * with a synthetic clause; this file proves the real pack entry.
 *
 * **The probe matrix** (what fails if `gatherHandlers` ever grows the composite→bare fallback
 * `gatherActions` has):
 *   - composite + equipped ⇒ EXACTLY ONE application (2 heat, one Lock On).
 *   - composite + unequipped ⇒ ZERO (the anti-forgery negative).
 *   - an ordinary weapon attack by the SAME equipped carrier ⇒ ZERO heat. This is what
 *     `match.actionId` buys; without it this case applies 2 heat.
 *
 * The carrier lives in `base.equippedSystems`, never a `pilotEffectIds` injection. **No license
 * step is needed here**: the test spawns straight off `PilotData`, which never re-checks license
 * gates (only the roster reducer does). Don't "fix" it by adding one.
 */
import { describe, expect, test } from "bun:test";
import { grantedAffordanceKeys,
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type ResolvedStep,
  type ToHitStep,
  weaponInstanceKey,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  diceInputSource,
  enumerateActions,
  refereeCommand,
  refereeIntent,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  type Resolved,
  type ResolveResult,
} from "@lancer-vtt/rules";
import { loadEntry } from "../_helpers/test-helpers";

const EVEREST_FRAME = "mf_standard_pattern_i_everest";
const MARKERLIGHT = "ms_markerlight";
const RIFLE = "mw_assault_rifle";
const compendium = loadCoreCompendium();

const MARKERLIT = "Markerlit";
const shipped = loadEntry(MARKERLIGHT);
const overlay = { ...SEED_OVERLAY, [MARKERLIGHT]: shipped, [MARKERLIT]: loadEntry(MARKERLIT) };

/** A real, level-2 GMS Everest pilot — spawned through the REAL `spawnMech` mint, never a
 *  hand-injected `pilotEffectIds`/`actionIds` fixture. */
function everestPilot(opts: { weapon?: string; systems?: string[] } = {}): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Test Mech",
        frameId: EVEREST_FRAME,
        activeLoadoutIndex: 0,
        loadouts: [
          {
            id: "l1",
            name: "Default",
            mounts: opts.weapon ? [{ type: "Main", slots: [{ weaponId: opts.weapon }] }] : [],
            systems: opts.systems ?? [],
          },
        ],
      },
    ],
    owner: "actor-1",
  };
}

function realCarrier(id: string, opts: { weapon?: string; systems?: string[]; pos?: Cell } = {}): Combatant {
  const r = spawnMech({ combatantId: id, pilotData: everestPilot(opts), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${JSON.stringify(r)}`);
  return { ...r.value, pos: opts.pos ?? squareCell(0, 0) };
}

/** A hand-built, defenseless target — legitimate here (the CARRIER under test is always the
 *  real `spawnMech`'d combatant) because this is just a deterministic backstop so a modest
 *  scripted d20 always hits regardless of the real carrier's spawn-derived attack bonus. */
function target(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 1, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ResolveResult): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${JSON.stringify(r)}`);
  return r;
}

function heatDeltas(steps: ResolvedStep[]): Extract<ResolvedStep, { op: "heat_delta" }>[] {
  return steps.filter((s): s is Extract<ResolvedStep, { op: "heat_delta" }> => s.op === "heat_delta");
}

function statusAdds(steps: ResolvedStep[]): Extract<ResolvedStep, { op: "status_add" }>[] {
  return steps.filter((s): s is Extract<ResolvedStep, { op: "status_add" }> => s.op === "status_add");
}

const ATTACK = (over: Partial<RequestAttack> & Pick<RequestAttack, "weapon">): RequestAttack => ({
  type: "request_attack",
  attacker: "atk",
  target: { kind: "unit", id: "tgt" },
  accuracy: 0,
  ...over,
});

describe("ms_markerlight — Piece 1, 2 heat + Lock On on hit, sourced off the real bar row", () => {
  test("the shipped entry schema-validates and is the composite-actionId-gated on-hit clause", () => {
    expect(shipped).toEqual({
      id: MARKERLIGHT,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, actionId: "ms_markerlight:0" },
          effect: [
            { op: "add_heat", amount: 2, target: "target" },
            { op: "add_status", status: "Lock On", until: { kind: "until_removed" }, target: "target" },
            { op: "add_status", status: MARKERLIT, until: { kind: "while_status", status: "Lock On" }, target: "target" },
          ],
        },
      ],
    });
  });

  test("the bar row: real spawnMech + real compendium routes 'attack' and now reads resolvable:true, now that Piece 1 is authored (D7's advisory degrade flips)", () => {
    const carrier = realCarrier("atk", { weapon: RIFLE, systems: [MARKERLIGHT] });
    expect(grantedAffordanceKeys(carrier.base.affordances)).toEqual(["ms_markerlight:0"]);
    const list = enumerateActions({ combatant: carrier, compendium, overlay });
    const d = list.find((x) => x.id === "ms_markerlight:0");
    expect(d).toBeDefined();
    expect(d).toMatchObject({ source: "granted", route: "attack", targeting: "single", resolvable: true });
  });

  test("composite + equipped ⇒ EXACTLY ONE application (2 heat, one Lock On) — the intent's weapon id is sourced from the enumerateActions descriptor, never hand-typed", () => {
    const carrier = realCarrier("atk", { weapon: RIFLE, systems: [MARKERLIGHT] });
    const s = arena([carrier, target("tgt", squareCell(1, 0))]);
    // Non-circular: read the weapon id off the SAME descriptor the bar row test above proved
    // exists — this is what "sourced from the real row" means, not a `weapon: "ms_markerlight:0"`
    // literal invented by this test.
    const descriptor = enumerateActions({ combatant: carrier, compendium, overlay }).find((x) => x.id.startsWith(MARKERLIGHT));
    if (!descriptor) throw new Error("expected a Markerlight granted-action descriptor");

    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: descriptor.id, tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay },
    }));
    expect(heatDeltas(r.steps)).toEqual([{ op: "heat_delta", target: "tgt", delta: 2 }]);
    // `cause: "tech"` is the shutdown.ts provenance stamp every tech attack lands on a status it
    // grants (so Shut Down can later end it by provenance, decision 5) — real, documented
    // behavior, not specific to this entry; see `resolve.ts`'s tech-attack status-add path.
    expect(statusAdds(r.steps)).toEqual([
      { op: "status_add", target: "tgt", status: "Lock On", expiry: { kind: "until_removed" }, source: "atk", cause: "tech" },
      { op: "status_add", target: "tgt", status: MARKERLIT, expiry: { kind: "while_status", status: "Lock On" }, source: "atk", cause: "tech" },
    ]);
  });

  test("composite + UNEQUIPPED ⇒ ZERO — the anti-forgery negative (a carrier without Markerlight naming the same composite id gets nothing)", () => {
    const carrier = realCarrier("atk", { weapon: RIFLE }); // no systems — not equipped
    const s = arena([carrier, target("tgt", squareCell(1, 0))]);
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: "ms_markerlight:0", tech: true }),
      input: diceInputSource(scriptedDiceSource([15])),
      effects: { overlay },
    }));
    expect(heatDeltas(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).toEqual([]);
  });

  test("the OVER-GRANT negative — an ORDINARY weapon attack by the SAME equipped carrier applies ZERO heat (proves match.actionId, the drained attack_action_id_match demand, is earning its keep)", () => {
    const carrier = realCarrier("atk", { weapon: RIFLE, systems: [MARKERLIGHT] });
    const s = arena([carrier, target("tgt", squareCell(1, 0))]);
    const r = resolved(resolve({
      state: s,
      intent: ATTACK({ weapon: weaponInstanceKey(carrier.base.weapons![0]!) }),
      input: diceInputSource(scriptedDiceSource([15, 4])),
      effects: { overlay },
    }));
    expect(heatDeltas(r.steps)).toEqual([]);
    expect(statusAdds(r.steps)).toEqual([]);
  });
});

describe("Markerlit — the marked target can't benefit from soft cover while the Lock On holds", () => {
  /** An ally of the Markerlight user fires a rifle at a target standing in a Soft Cover status. */
  function coverOnShot(statuses: Combatant["statuses"], withMark = true): ToHitStep["cover"] {
    const shooter = realCarrier("ally", { weapon: RIFLE });
    const tgt = { ...target("tgt", squareCell(3, 0)), statuses };
    const r = resolved(resolve({
      state: arena([shooter, tgt]),
      intent: { type: "request_attack", attacker: "ally", target: { kind: "unit", id: "tgt" }, weapon: weaponInstanceKey(shooter.base.weapons![0]!), accuracy: 0 },
      input: diceInputSource(scriptedDiceSource([15, 4, 4, 4])),
      effects: { overlay: withMark ? overlay : { ...SEED_OVERLAY } },
    }));
    return r.steps.find((st): st is ToHitStep => st.op === "to_hit")?.cover;
  }
  const SOFT: Combatant["statuses"][number] = { name: "Soft Cover", expiry: { kind: "until_removed" } };
  const LOCK: Combatant["statuses"][number] = { name: "Lock On", expiry: { kind: "until_removed" }, source: "atk" };
  const MARK: Combatant["statuses"][number] = { name: MARKERLIT, expiry: { kind: "until_removed" }, source: "atk" };

  test("unmarked, the Soft Cover status gives soft cover", () => {
    expect(coverOnShot([SOFT, LOCK])).toBe("soft");
  });

  test("marked and Locked On, the same shot gets no soft cover", () => {
    expect(coverOnShot([SOFT, LOCK, MARK])).toBeUndefined();
  });

  test("marked but the Lock On is cleared: soft cover is back", () => {
    expect(coverOnShot([SOFT, MARK])).toBe("soft");
  });

  test("control: without the Markerlit entry in the overlay, the mark does nothing", () => {
    expect(coverOnShot([SOFT, LOCK, MARK], false)).toBe("soft");
  });
});


// ll1-readiness 3.7: RAW "cannot benefit from soft cover until the Lock On is cleared". The mark
// goes when the Lock On does, however it clears: consumed by an attack, or removed by the GM.
describe("Markerlit clears with the Lock On", () => {
  /** A real Markerlight hit lands Lock On + Markerlit on `tgt`; an ally with a rifle stands by. */
  function marked(): EncounterState {
    const carrier = realCarrier("atk", { weapon: RIFLE, systems: [MARKERLIGHT] });
    const ally = realCarrier("ally", { weapon: RIFLE, pos: squareCell(0, 2) });
    const s = arena([carrier, ally, target("tgt", squareCell(1, 0))]);
    const descriptor = enumerateActions({ combatant: carrier, compendium, overlay }).find((x) => x.id.startsWith(MARKERLIGHT))!;
    const r = resolved(resolve({ state: s, intent: ATTACK({ weapon: descriptor.id, tech: true }), input: diceInputSource(scriptedDiceSource([15])), effects: { overlay } }));
    const after = unwrap(applyEncounter(s, r.command)).state;
    expect(after.combatants.tgt!.statuses.map((st) => st.name).sort()).toEqual(["Lock On", MARKERLIT]);
    return after;
  }
  const names = (s: EncounterState) => s.combatants.tgt!.statuses.map((st) => st.name);

  test("an ally's attack that consumes the Lock On takes the mark with it", () => {
    const s = marked();
    const ally = s.combatants.ally!;
    const plan = refereeIntent(s, { type: "request_attack", attacker: "ally", target: { kind: "unit", id: "tgt" }, weapon: weaponInstanceKey(ally.base.weapons![0]!), accuracy: 0, choices: { "consume:Lock On": "consume" } }, { actorId: "gm", dice: scriptedDiceSource([15, 4, 4, 4, 4, 4]), overlay, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(names(plan.finalState)).not.toContain("Lock On");
    expect(names(plan.finalState)).not.toContain(MARKERLIT);
  });

  test("the GM removing the Lock On takes the mark with it", () => {
    const plan = refereeCommand(marked(), { type: "remove_status", actorId: "gm", combatantId: "tgt", status: "Lock On" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(plan.rejection).toBeUndefined();
    expect(names(plan.finalState)).toEqual([]);
  });

  test("control: an attack that keeps the Lock On keeps the mark", () => {
    const s = marked();
    const ally = s.combatants.ally!;
    const plan = refereeIntent(s, { type: "request_attack", attacker: "ally", target: { kind: "unit", id: "tgt" }, weapon: weaponInstanceKey(ally.base.weapons![0]!), accuracy: 0, choices: { "consume:Lock On": "keep" } }, { actorId: "gm", dice: scriptedDiceSource([15, 4, 4, 4, 4, 4]), overlay, checkpointConsumers: [] });
    expect(names(plan.finalState).sort()).toEqual(["Lock On", MARKERLIT]);
  });
});
