/**
 * Entry test — `ms_custom_paint_job`: "When you take structure damage, roll 1d6. On a 6, you return
 * to 1 HP and ignore the damage – the hit simply 'scratched your paint'. This system can only be
 * used once before each Full Repair..."
 *
 * **The `kind:"action"` shape is a ruled scope boundary, not a TODO.** The entry is a
 * player-pressed reaction (choose use/save, roll 1d6, on a 6 `set_hp` to 1), not a `track_damage`
 * clause: `decisions/0112` §1 keeps interception windows out of the event families, and "ignore
 * the damage" is an interception. A `track_damage` clause fires only after `resolveDamageCascade`
 * has marked the point. The table path is the structure-loss interception offer
 * (`structureIntercept.ts`), which the drift pin and reachability blocks below tie to this clause.
 *
 * **The charge is the ENGINE ledger.** The clause declares `limitedUses: {max: 1}`. `spawnMech`
 * freezes an affordance record for `ms_custom_paint_job:0` with `cap: {grain:"scene", max:1,
 * limited:true}` (`decisions/0176`). `checkGrantedActionLegality` refuses a second activation off
 * `affordanceState["ms_custom_paint_job:0"].uses`, and `PrintedMechState.limitedSystemUsed`
 * persists the count so only `full_repair` clears it. No fixture here hand-writes a
 * `resources: {custom_paint_job: N}` charge: a test that passes on a hand-written charge proves
 * nothing about a real carrier. The persistence round-trip is proven by
 * `packages/rules/src/encounter/overlayMintedLimitedUses.test.ts`.
 *
 * **Two facts about the PRESSED path; neither is how the ability reaches the table:**
 *   1. **There is no pressable row in the browser, by design.** `"activation": "reaction"` routes
 *      to `route: "reaction"` (`routeForActivation`, `actionRegistry.ts`), and every inspector
 *      shows only `activate`/`attack` rows. The interception window's own PROMPT is the player's
 *      surface (`frontend/e2e/custom-paint-job-intercept.e2e.ts`).
 *   2. **A failed PRESS does not burn the charge.** `refereeIntent` returns early on a zero-step
 *      activation before the `spend_action_use` fold, and the `use` branch emits no step when the
 *      d6 misses (asserted below). The interception path emits its spend as a `resource_set` step,
 *      so there a failed roll burns the charge, which is RAW. The general defect is tracked in
 *      `projects/failed-activation-costs-nothing.md`.
 *
 * **Reachability** (`decisions/0083`): the carrier is a REAL `spawnMech`'d Everest whose loadout
 * equips the system, never a `pilotEffectIds` injection or a hand-stamped resource.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { findAffordance,
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  checkGrantedActionLegality,
  diceInputSource,
  NeedsDecisionSignal,
  resolveDamageCascade,
  STRUCTURE_INTERCEPT_OFFERS,
  structureInterceptPromptId,
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  verifyEntryCarrier,
  type LoadedOverlay,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";

const ENTITY_ID = "ms_custom_paint_job";
/** The overlay-MINTED composite row. Activating the bare id skips the engine economy entirely. */
const ACTION_ID = `${ENTITY_ID}:0`;
const CONSUMED_KEY = ACTION_ID;
const EVEREST = "mf_standard_pattern_i_everest";
const GM = "gm";

// The sidecar carries `npcf_*`-keyed entries, so
// the WHOLE-pack `requireSidecarContent` check below genuinely needs the purchased NPC `.lcp`
// merged in too, unrelated to this entry's own facets — see `pilot-gear/stealth-hardsuit.test.ts`
// for the full reasoning. (No count named on purpose: the roster
// lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate and still throws
// whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT loader per-entry.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);

/**
 * The SHIPPED sidecar, loaded through the whole production chain —
 * `parseSidecar → requireSidecarContent → loadSidecarChain → mergeOverlays` — not by reading one
 * file. A pack-tier entry test that hand-parses a single entry cannot see a manifest/overlay
 * disagreement or a missing-content miss; this one can.
 */
function loadProductionOverlay(): { overlay: LoadedOverlay; entry: OverlayEntry; rejected: unknown[] } {
  const root = join(import.meta.dir, "../../sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(root, "overlay"))) {
    if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
  }
  const parsed = parseSidecar(files);
  requireSidecarContent(parsed.entries, compendium);
  const overlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));
  const entry = overlay[ENTITY_ID];
  if (!entry) throw new Error(`${ENTITY_ID} is absent from the merged production overlay`);
  return { overlay, entry, rejected: parsed.rejected };
}

const { overlay: OVERLAY, entry: SHIPPED, rejected: REJECTED } = loadProductionOverlay();

/** A real level-2 GMS Everest pilot equipping exactly `systems` — the carrier vector a system really lives on. */
function mechPilot(systems: string[]): PilotData {
  return {
    id: "p1",
    callsign: "FIRE HORSE",
    name: "Brin",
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
        name: "Fire Horse",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems }],
      },
    ],
    owner: "actor-1",
  };
}

/** Spawn the real carrier. `overlay` omitted ⇒ the honest no-cap degrade (the control below). */
function carrier(args: { overlay?: LoadedOverlay; systems?: string[] } = {}): Combatant {
  const { overlay, systems = [ENTITY_ID] } = args;
  const r = spawnMech({ combatantId: "A", pilotData: mechPilot(systems), mechIdx: 0, compendium, ...(overlay ? { overlay } : {}) });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return state;
}

const activate = (choices?: Record<string, string>): RequestActivate => ({
  type: "request_activate",
  actor: "A",
  action: ACTION_ID,
  ...(choices ? { choices } : {}),
});

describe("ms_custom_paint_job — the shipped clause", () => {
  test("the production load chain accepts the whole sidecar (no rejections) and yields this entry", () => {
    expect(REJECTED).toEqual([]);
    expect(SHIPPED.id).toBe(ENTITY_ID);
  });

  test("the shipped entry is the engine-ledgered choose+roll reaction — no `condition`, no `add_resource`, `limitedUses` present", () => {
    expect(SHIPPED).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "reaction",
          limitedUses: { max: 1 },
          effect: [
            {
              op: "choose",
              prompt: "custom_paint_job",
              options: [
                {
                  id: "use",
                  label: "Scratch the paint (spend the charge, roll 1d6)",
                  effect: [
                    { op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", val: 1, target: "self" }] },
                  ],
                },
                { id: "save", label: "Save it", effect: [] },
              ],
            },
          ],
        },
      ],
    });
  });

  test("the retired phantom-key shape is gone from the shipped JSON text — no `custom_paint_job` resource predicate, no `add_resource`", () => {
    const text = readFileSync(join(import.meta.dir, "../../sidecar/overlay", `${ENTITY_ID}.json`), "utf8");
    expect(text).not.toContain("add_resource");
    expect(text).not.toContain('"op": "resource"');
  });

  test("reachability convention: the real spawned Everest carries the system in base.equippedSystems", () => {
    const state = arena(carrier({ overlay: OVERLAY }));
    expect(verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });
});

describe("the charge is the engine's frozen ledger, never a fixture-injected resource key", () => {
  test("spawn freezes {grain:'scene', max:1, limited:true} on the minted id, and NO bare `custom_paint_job` resource exists anywhere on the combatant", () => {
    const c = carrier({ overlay: OVERLAY });
    expect(findAffordance(c.base.affordances, ACTION_ID)?.limited).toEqual({ max: 1 });
    expect(c.current.resources?.["custom_paint_job"]).toBeUndefined();
    expect(c.current.affordanceState?.[CONSUMED_KEY]?.uses).toBeUndefined();
  });

  test("control: a mech that doesn't equip the system freezes no cap for it", () => {
    expect(findAffordance(carrier({ overlay: OVERLAY, systems: [] }).base.affordances, ACTION_ID)).toBeUndefined();
  });

  test("the wall: the first activation is legal, and after the engine spends the use the SECOND is refused", () => {
    let state = arena(carrier({ overlay: OVERLAY }));
    expect(checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID, overlay: OVERLAY })).toEqual({ ok: true, value: undefined });

    state = unwrap(
      applyEncounter(state, { type: "spend_action_use", actorId: GM, combatantId: "A", actionId: ACTION_ID, grain: "scene", max: 1 }),
    ).state;
    expect(state.combatants["A"]?.current.affordanceState?.[CONSUMED_KEY]?.uses).toBe(1);

    const second = checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID, overlay: OVERLAY });
    expect(second.ok).toBe(false);
  });

  test("control: with no overlay at spawn there is no frozen cap, so the wall cannot gate the row at all — the cap is the ONLY thing holding RAW here", () => {
    const state = arena(carrier());
    expect(findAffordance(state.combatants["A"]?.base.affordances, ACTION_ID)?.cap).toBeUndefined();
    expect(checkGrantedActionLegality({ state, actor: "A", action: ACTION_ID, overlay: OVERLAY })).toEqual({ ok: true, value: undefined });
  });
});

describe("the clause body: choose use/save, roll 1d6, on a 6 set HP to 1", () => {
  test("choose 'use' + a rolled 6: HP is set to 1 — and NO resource_delta, because the charge is not an overlay resource any more", () => {
    const c = carrier({ overlay: OVERLAY });
    const r = resolveActivate({
      state: arena(c),
      intent: activate({ custom_paint_job: "use" }),
      input: diceInputSource(scriptedDiceSource([6])),
      actorId: "authority",
      effects: { overlay: OVERLAY },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.map((s) => s.op)).toEqual(["hp_delta"]);
    expect(r.steps.find((s) => s.op === "hp_delta")).toMatchObject({ target: "A", delta: 1 - c.current.hp });
  });

  test("choose 'use' but rolled a 3 (not a 6): no HP restore, and no steps at all — the measured gap 2 in this file's header", () => {
    const r = resolveActivate({
      state: arena(carrier({ overlay: OVERLAY })),
      intent: activate({ custom_paint_job: "use" }),
      input: diceInputSource(scriptedDiceSource([3])),
      actorId: "authority",
      effects: { overlay: OVERLAY },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([]);
  });

  test("choose 'save': no roll, no steps", () => {
    const r = resolveActivate({
      state: arena(carrier({ overlay: OVERLAY })),
      intent: activate({ custom_paint_job: "save" }),
      input: diceInputSource(scriptedDiceSource([])),
      actorId: "authority",
      effects: { overlay: OVERLAY },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps).toEqual([]);
  });
});

/**
 * **THE DRIFT PIN.**
 *
 * Custom Paint Job's *effect* lives in code — `packages/rules/src/encounter/structureIntercept.ts`'s
 * built-in structure-loss interception offer — while its *existence and charge count* stay authored,
 * read off the frozen affordance record's `cap` this file's clause produces. That is a two-homes
 * situation, and the workspace's rule is that a pinned one is a documented trade while an unpinned
 * one is a defect. This is the pin, placed at the highest boundary that can see BOTH halves: the
 * shipped entry, loaded through the production chain above, and the exported offer registry.
 *
 * Re-author the clause's threshold, its die, its restored HP, or its option ids/labels without
 * changing the offer, and this block goes red. Delete the clause and the cap stops freezing, which
 * takes the offer dark on its own — that half needs no pin.
 */
describe("drift pin: the built-in interception offer and the shipped authored clause agree", () => {
  const offers = STRUCTURE_INTERCEPT_OFFERS.filter((o) => o.carrierItemId === ENTITY_ID);

  test("exactly one built-in offer names this entry as its carrier", () => {
    expect(offers.map((o) => o.id)).toEqual(["custom_paint_job"]);
  });

  test("the offer's options are the authored `choose` options, id for id and label for label", () => {
    const clause = SHIPPED.effects[0];
    if (clause?.kind !== "action") throw new Error("the shipped clause is not an `action` clause");
    const choose = clause.effect[0];
    if (choose?.op !== "choose") throw new Error("the shipped clause does not open with a `choose`");
    // The authored `label` is optional in the schema, so both sides are widened to `string |
    // undefined` — an offer label against an authored option that dropped its own is still drift.
    const authored = choose.options.map((o) => ({ id: o.id, label: o.label }));
    expect(offers[0]!.options.map((o) => ({ id: o.id, label: o.label as string | undefined }))).toEqual(authored);
  });

  test("the offer's die, threshold and restored HP are the authored `roll`/`set_hp` values", () => {
    const clause = SHIPPED.effects[0];
    if (clause?.kind !== "action") throw new Error("the shipped clause is not an `action` clause");
    const choose = clause.effect[0];
    if (choose?.op !== "choose") throw new Error("the shipped clause does not open with a `choose`");
    const use = choose.options.find((o) => o.id === "use");
    const roll = use?.effect[0];
    if (roll?.op !== "roll") throw new Error("the authored `use` branch does not open with a `roll`");
    const setHp = roll.on_hit?.[0];
    if (setHp?.op !== "set_hp") throw new Error("the authored `roll` does not set HP on a hit");

    // `cmp: "=="` at `threshold === sides` is the only authored form the offer's own `>= threshold`
    // is faithful to on a single die. Pinned so a re-author to `>=`/`<=` or a threshold below the
    // die's top face is caught here rather than silently widening the built-in success band.
    expect({ cmp: roll.cmp, count: roll.count }).toEqual({ cmp: "==", count: 1 });
    expect(roll.threshold).toBe(roll.sides);
    expect(offers[0]!.spec).toEqual({ sides: roll.sides, threshold: roll.threshold, hpOnSuccess: setHp.val });
  });

  test("the charge the offer gates on is the authored `limitedUses.max`, frozen onto the minted id", () => {
    const clause = SHIPPED.effects[0];
    if (clause?.kind !== "action") throw new Error("the shipped clause is not an `action` clause");
    const max = clause.limitedUses?.max;
    expect(max).toBeDefined();
    expect(findAffordance(carrier({ overlay: OVERLAY }).base.affordances, ACTION_ID)?.limited).toEqual({ max: max! });
  });
});

/**
 * The reachability half: the SHIPPED overlay, a REAL `spawnMech`'d Everest, and the real
 * `resolveDamageCascade` — no hand-stamped cap, no hand-built overlay entry. The behaviour matrix
 * lives at the engine tier (`packages/rules/src/encounter/structureIntercept.test.ts`); this block
 * proves the shipped content reaches it.
 */
describe("the shipped clause reaches the structure-loss interception window", () => {
  const PROMPT_AT = (remainingStructure: number) => structureInterceptPromptId("custom_paint_job", "A", remainingStructure);

  test("taking structure damage raises the Custom Paint Job prompt, having drawn no dice yet", () => {
    const c = carrier({ overlay: OVERLAY });
    let raised: { promptId: string; who?: string } | undefined;
    try {
      // Zero scripted dice: a draw before the prompt would exhaust the source and throw a different
      // error, so this doubles as the "the die is rolled only after the answer" witness.
      resolveDamageCascade({ target: c, amount: c.base.maxHp, dice: scriptedDiceSource([]), interactive: true, turnOrdinal: 0 });
    } catch (e) {
      if (!(e instanceof NeedsDecisionSignal)) throw e;
      raised = { promptId: e.promptId, who: e.who };
    }
    expect(raised).toEqual({ promptId: PROMPT_AT(c.base.maxStructure! - 1), who: "A" });
  });

  test("answering 'use' on a 6 spends the frozen charge, returns the mech to 1 HP, and gives the structure point back", () => {
    const c = carrier({ overlay: OVERLAY });
    const r = resolveDamageCascade({
      target: c,
      amount: c.base.maxHp,
      dice: scriptedDiceSource([6]),
      interactive: true,
      turnOrdinal: 0,
      choices: { [PROMPT_AT(c.base.maxStructure! - 1)]: "use" },
    });
    expect(r.destroyed).toBe(false);
    expect(r.steps.map((s) => s.op)).toEqual(["hp_delta", "structure_delta", "affordance_use_set", "intercept", "hp_delta", "structure_delta"]);
    expect(r.steps[2]).toEqual({ op: "affordance_use_set", target: "A", key: CONSUMED_KEY, uses: 1 });
    // The record-only witness (`resolution-narration` 3.3): the SHIPPED clause's die and threshold,
    // read back off the recorded step rather than off the offer's own constants, so a re-authored
    // `roll` that the drift pin above accepts still has to show up correctly on the record.
    expect(r.steps[3]).toEqual({
      op: "intercept", target: "A", source: { name: "Custom Paint Job", id: ENTITY_ID },
      sides: 6, threshold: 6, roll: 6, ignored: true,
    });
    expect(r.steps.some((s) => s.op === "table_check")).toBe(false);
  });
});
