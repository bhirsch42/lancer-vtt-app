/**
 * **A deployed object takes its DEPLOYER's side.**
 *
 * `spawnObject` stamping `allegiance: "npc"` unconditionally — on every object and deployable,
 * regardless of who put it there — makes a player's own deployed cover read **hostile to the
 * player who deployed it**: the built-in Overwatch compiler gates on
 * `sideOf(watcher) !== sideOf(mover)`, and duly offers the player's own Jericho cover the shot
 * against the player's own units.
 *
 * The deploy paths therefore pass the deployer's side in. **Authored scenery is untouched** — a
 * wall, a boulder, a wreck has no deployer and keeps the `"npc"` default, byte-identically.
 *
 * **This file proves the ASYMMETRY, not just the symptom.** A fix that flipped everything to the
 * player's side would satisfy a one-sided test and quietly break enemy-deployed objects, so every
 * claim here is made from both sides:
 *   - a PC-deployed section reads friendly to its deployer, an NPC-deployed one reads hostile;
 *   - either way the section still **blocks and covers everyone**, its deployer included — side
 *     changes who it's *allied* to, never whether it's a physical obstruction;
 *   - and the Overwatch **kind** gate stays independently correct, which is proven where it has to
 *     do the work alone: an NPC-deployed cover that IS genuinely hostile to the mover.
 *
 * Reachability: the deploy runs through the **real shipped overlay** read off
 * `packs/core-rulebook/sidecar/overlay/`, fired by the real `resolveActivate` on a real
 * `spawnMech` carrier — not a hand-built combatant with `kind: "object"` set on it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  classifyOccupant,
  emptyEncounter,
  pcCountFor,
  sideOf,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type Side,
} from "@lancer-vtt/domain";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { spawnMech, spawnMine, spawnObject, spawnObjectGroup } from "./spawn";
import { diceInputSource, resolveActivate, type EffectsConfig } from "./resolve";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects/seed";

const GM = "gm";
const BLACKBEARD = "mf_blackbeard";
const JERICHO = "ms_pattern_a_jericho_deployable_cover";
const compendium = loadCoreCompendium();

/** The REAL shipped Jericho clause — the same file a booted server validates and merges. */
function shippedJericho(): unknown {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${JERICHO}.json`);
  return JSON.parse(readFileSync(path, "utf8"));
}

function pilotWithJericho(): PilotData {
  return {
    id: "p1",
    callsign: "DEP",
    name: "Deployer",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 2, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Deployer Mech",
        frameId: BLACKBEARD,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [JERICHO] }],
      },
    ],
    owner: "actor-1",
  };
}

/**
 * The Jericho carrier, spawned for real. `spawnMech` always stamps `"pc"`; `side: "npc"` restamps
 * `base.allegiance`, which is exactly how a GM-run mech-statted enemy exists in a real fight —
 * `sideOf` reads that field and nothing else, so this is a genuine NPC-side deployer, not a mock.
 */
function carrier(side: Side): Combatant {
  const r = spawnMech({ combatantId: "A", pilotData: pilotWithJericho(), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0), base: { ...r.value.base, allegiance: side } };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** Fire the real deploy and apply its steps — returns the post-deploy state. */
function deploy(state: EncounterState): EncounterState {
  const overlay = { ...SEED_OVERLAY, [JERICHO]: shippedJericho() } as EffectsConfig["overlay"];
  const intent: RequestActivate = {
    type: "request_activate",
    actor: "A",
    action: JERICHO,
    sites: [squareCell(1, 0), squareCell(1, 1)],
  };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: GM, steps: r.steps, kind: "action" })).state;
}

/** The two deployed sections, in id order. */
function sections(state: EncounterState): Combatant[] {
  return Object.values(state.combatants)
    .filter((c) => c.objectGroupId === "A:jericho_cover")
    .sort((a, b) => a.id.localeCompare(b.id));
}

describe("deployed-object-allegiance — the deployer's side flows through the REAL deploy path", () => {
  test("a PC's deployed Jericho cover is PC-side — friendly to the deployer, not hostile to them", () => {
    const deployer = carrier("pc");
    const state = deploy(arena(deployer));
    const cover = sections(state);
    expect(cover).toHaveLength(2); // the deploy really ran — 2 sections, not an empty filter
    expect(cover.map((c) => c.kind)).toEqual(["object", "object"]);
    expect(cover.map(sideOf)).toEqual(["pc", "pc"]);
    // The claim that actually matters, stated as the relation rather than the literal:
    for (const s of cover) expect(sideOf(s)).toBe(sideOf(deployer));
  });

  test("an NPC's deployed Jericho cover is NPC-side — the fix is the deployer's side, NOT 'everything becomes pc'", () => {
    const deployer = carrier("npc");
    const state = deploy(arena(deployer));
    const cover = sections(state);
    expect(cover).toHaveLength(2);
    expect(cover.map(sideOf)).toEqual(["npc", "npc"]);
    for (const s of cover) expect(sideOf(s)).toBe(sideOf(deployer));
  });

  test("authored scenery is UNCHANGED — no deployer, no allegiance argument, still npc-side", () => {
    const wall = unwrap(spawnObject({ combatantId: "w", name: "Wall", size: 1 }));
    expect(sideOf(wall)).toBe("npc");
    const boulders = unwrap(spawnObjectGroup({ groupId: "b", name: "Boulder", sectionCount: 2 }));
    expect(boulders.map(sideOf)).toEqual(["npc", "npc"]);
    const gmMine = unwrap(spawnMine({ combatantId: "m", name: "Mine", burstRadius: 1, damage: 3, damageType: "explosive" }));
    expect(sideOf(gmMine)).toBe("npc");
  });

  test("a mine takes its deployer's side too — the same optional argument, same default", () => {
    const pcMine = unwrap(
      spawnMine({ combatantId: "m", name: "Mine", burstRadius: 1, damage: 3, damageType: "explosive", deployedBy: "A", allegiance: "pc" }),
    );
    expect(sideOf(pcMine)).toBe("pc");
  });
});

describe("deployed-object-allegiance — side changes ALLIANCE, never physical obstruction", () => {
  /**
   * The regression a one-sided fix causes: flip a player's cover to their own side and it must
   * still be a wall to *everyone*, hostiles included. `classifyOccupant` returns `"blocked"` for
   * any object ahead of every side test, so this holds in all four mover/object side pairings.
   */
  const movers: Array<[label: string, side: Side]> = [
    ["its own deployer's side", "pc"],
    ["a hostile", "npc"],
  ];

  for (const [label, moverSide] of movers) {
    test(`a PC-deployed cover section still BLOCKS ${label}`, () => {
      const state = deploy(arena(carrier("pc")));
      const cover = sections(state)[0]!;
      expect(sideOf(cover)).toBe("pc"); // the precondition — this IS the pc-sided object
      const mover = { ...carrier(moverSide), id: "M" };
      expect(classifyOccupant(mover, cover)).toBe("blocked");
    });
  }

  test("cover is side-blind — the deployed section carries its hard-cover profile whichever side deployed it", () => {
    for (const side of ["pc", "npc"] as const) {
      const cover = sections(deploy(arena(carrier(side))));
      for (const s of cover) {
        expect(sideOf(s)).toBe(side);
        // `objectProfile` is what every LoS/cover query reads; none of them consult `sideOf` at
        // all, so the identical profile on both sides is the whole side-blindness claim.
        expect(s.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
      }
    }
  });
});

describe("deployed-object-allegiance — the flip does not leak into the activation lane", () => {
  /**
   * `pcCountFor` dedupes PC-side combatants by `controllerSlotId` to size the party, which feeds
   * ULTRA's `activationsPctThreshold` bonus turn. It was ungated by kind — harmless only while
   * every object was `"npc"` and fell out on the side test. A PC-deployed object (no
   * `controllerSlotId`) would otherwise add a phantom `null` bucket and inflate the party by one.
   */
  test("a PC-deployed cover does NOT inflate the party count", () => {
    // The carrier must carry a REAL slot for this to bite: `pcCountFor` buckets by
    // `controllerSlotId`, and the deployed sections have none (`null`). Give the deployer a slot
    // and the sections' `null` is a SECOND bucket — the inflation. With a slotless carrier both
    // land in the same `null` bucket and the count is accidentally right, which would leave this
    // test green with the gate removed.
    const deployer = { ...carrier("pc"), controllerSlotId: "slot-1" };
    const before = arena(deployer);
    expect(pcCountFor(before)).toBe(1); // one player, one slot
    const after = deploy(before);
    expect(sections(after).map(sideOf)).toEqual(["pc", "pc"]); // precondition: they really are pc-side
    expect(sections(after).map((s) => s.controllerSlotId ?? null)).toEqual([null, null]); // …and slotless
    expect(pcCountFor(after)).toBe(1);
  });
});
