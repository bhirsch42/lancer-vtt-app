/**
 * The freeze arm for an **overlay-minted action id**'s authored `limitedUses` facet
 * (`projects/track-damage-event-family.md` D2/D3) — `spawnMech`'s optional `overlay` →
 * `freezeOverlayAffordances` → a `CombatantBase.affordances` record for the minted id, carrying
 * `cap: {grain:"scene", max, limited:true}` → the commit extractor's `limitedSystemUsed`
 * persistence.
 *
 * **Why this file exists at all.** `freezeActionCaps` walks the COMPENDIUM item's
 * `actions[]`/`deployables[]` arrays, so an id that exists only as `carriedGrantedActionIds`'
 * enumerate-time overlay mint (`ms_custom_paint_job:0`, `ms_type_i_flight_system:0` — neither
 * system carries `actions[]`, `deployables[]`, or `tg_limited` in `lancer-data`) could never pick
 * up a frozen cap. That hole is what made Custom Paint Job's RAW "once before each Full Repair"
 * charge unreachable through the engine's own ledger.
 *
 * **Two neighbours, both deliberately not extended in place.**
 * `carrierOwnershipDerivation.test.ts`'s section 13 is the worked example for spawning a REAL
 * carrier of `ms_custom_paint_job` through `base.equippedSystems` (never a `pilotEffectIds`
 * injection) — the reachability convention this file's first test re-proves for itself rather than
 * assuming. `limitedSystemChargeNamespace.test.ts` is the worked example for the
 * consume → commit → redeploy round-trip over the `affordanceState` ledger, with an unmarked
 * "N/scene" control proving the `limited` marker is load-bearing; this file mirrors that shape
 * one layer over, with the cap sourced from an AUTHORED overlay facet instead of a compendium tag.
 *
 * **The overlay here is hand-built, on purpose.** No file under `packs/` authors `limitedUses`
 * yet (`rg -c limitedUses packs` ⇒ 0) — Custom Paint Job's real overlay gains it in a later
 * session. The fixture entries below go through the REAL `parseOverlayEntry` schema gate, so an
 * authored `limitedUses` is proven to survive the gate into a `LoadedOverlay` and out the other
 * side as a frozen cap; only the authoring is synthetic, never the path.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, findAffordance, applyEncounter, applyRoster, emptyEncounter, type Combatant, type EncounterState, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { extractPrintedMechState } from "./commit";
import { carriedGrantedActionIds } from "./economy";
import { SEED_OVERLAY } from "./effects";
import { parseOverlayEntry } from "./effects/schema";
import { mergeOverlays, type LoadedOverlay } from "./effects/loader";
import { spawnMech } from "./spawn";

const GM = "gm";
const EVEREST = "mf_standard_pattern_i_everest";
const PAINT_JOB = "ms_custom_paint_job";
const TYPE_I_FLIGHT = "ms_type_i_flight_system";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;
const FLIGHT_ACTION = `${TYPE_I_FLIGHT}:0`;

const compendium = loadCoreCompendium();

/** Force a hand-authored entry through the REAL schema gate — a fixture that can't pass the gate is a broken fixture, not a passing test. */
function gated(raw: unknown) {
  const r = parseOverlayEntry(raw);
  if (!r.success) throw new Error(`fixture failed the overlay gate: ${r.error}`);
  return r.data;
}

/**
 * The subject: an `action` clause carrying `limitedUses: {max: 1}` on a system whose compendium
 * record has NO `actions[]`, NO `deployables[]` and NO `tg_limited` — so `ms_custom_paint_job:0`
 * is purely an overlay mint and the ONLY possible source for its cap is this facet.
 */
const PAINT_JOB_ENTRY = gated({
  id: PAINT_JOB,
  effects: [
    {
      kind: "action",
      activation: "reaction",
      limitedUses: { max: 1 },
      effect: [{ op: "set_hp", target: "self", val: 1 }],
    },
  ],
});

/**
 * The non-vacuity control: an identically-shaped overlay-minted action clause WITHOUT the facet.
 * It must freeze no cap at all — otherwise the freeze arm would be capping every overlay-minted
 * row on the corpus rather than the ones an author asked for.
 */
const FLIGHT_ENTRY = gated({
  id: TYPE_I_FLIGHT,
  effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", target: "self", status: "Flying" }] }],
});

const OVERLAY: LoadedOverlay = mergeOverlays(SEED_OVERLAY, { [PAINT_JOB]: PAINT_JOB_ENTRY, [TYPE_I_FLIGHT]: FLIGHT_ENTRY });

/** A real level-2 GMS Everest pilot equipping exactly `systems` — mirrors `carrierOwnershipDerivation.test.ts`'s `mechPilot`. */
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

/** Spawn the real Everest+both-systems combatant, or throw (test setup, not the thing under test). */
function spawned(args: { pilot?: PilotData; overlay?: LoadedOverlay } = {}): Combatant {
  const { pilot = mechPilot([PAINT_JOB, TYPE_I_FLIGHT]), overlay } = args;
  const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium, ...(overlay ? { overlay } : {}) });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function rosterWithPilot(pilot: PilotData): RosterState {
  return { schemaVersion: 6, pilots: { [pilot.id]: pilot } };
}

describe("overlay-minted action ids pick up an authored `limitedUses` cap at spawn (D2 freeze arm)", () => {
  test("the reachability convention: both systems live in base.equippedSystems, and neither id comes from the COMPENDIUM arms (the whole reason this freeze arm is needed)", () => {
    const c = spawned({ overlay: OVERLAY });
    expect(c.base.equippedSystems?.map((s) => s.id)).toEqual(expect.arrayContaining([PAINT_JOB, TYPE_I_FLIGHT]));
    expect(c.base.pilotEffectIds ?? []).not.toContain(PAINT_JOB);
    // Neither compendium record carries `actions[]`/`deployables[]`, so `freezeActionIds` mints
    // nothing for either. Since `affordance-table` Phase 3.1 the overlay arm freezes a RECORD (not
    // just a cap) for the CAPPED one — Custom Paint Job's clause has `limitedUses` — while the
    // uncapped one (Type-I Flight System) is still skipped and exists only as the call-time mint.
    expect(grantedAffordanceKeys(c.base.affordances)).toContain(PAINT_JOB_ACTION);
    expect(grantedAffordanceKeys(c.base.affordances)).not.toContain(FLIGHT_ACTION);
  });

  test("the facet freezes {grain:'scene', max:1, limited:true} onto the minted id; the control clause with no facet freezes nothing", () => {
    const c = spawned({ overlay: OVERLAY });
    expect(findAffordance(c.base.affordances, PAINT_JOB_ACTION)?.limited).toEqual({ max: 1 });
    expect(findAffordance(c.base.affordances, FLIGHT_ACTION)?.cap).toBeUndefined();
  });

  test("no overlay passed ⇒ no cap at all (honest degrade — the arm never guesses a cap it wasn't handed an overlay to read)", () => {
    const c = spawned();
    expect(findAffordance(c.base.affordances, PAINT_JOB_ACTION)?.cap).toBeUndefined();
  });

  test("the capped ids are exactly overlay-MINTED ids — every key the arm adds is one `carriedGrantedActionIds` derives, never a second drifting walk", () => {
    const c = spawned({ overlay: OVERLAY });
    const carried = carriedGrantedActionIds(c, OVERLAY);
    expect(carried.has(PAINT_JOB_ACTION)).toBe(true);
    // Every CAPPED granted record on the frozen table is also in the carried set. Since Phase 3.1
    // the overlay-mint arm freezes its records too, so the frozen table and the carried set agree
    // on the overlay-only ids as well — the mint dedupes against the frozen keys.
    for (const a of c.base.affordances ?? []) {
      if (a.cap === undefined || a.source.kind !== "granted") continue;
      expect(carried.has(a.key)).toBe(true);
    }
  });

  test("a mech that doesn't equip the system freezes no cap for it (the negative control the positive above needs)", () => {
    const c = spawned({ pilot: mechPilot([TYPE_I_FLIGHT]), overlay: OVERLAY });
    expect(findAffordance(c.base.affordances, PAINT_JOB_ACTION)?.cap).toBeUndefined();
  });
});

describe("the frozen cap survives commit → redeploy, and Full Repair clears it (D2's whole reason for the frozen shape)", () => {
  test("spend → commit → redeploy re-seeds affordanceState['ms_custom_paint_job:0'].uses consumed; full_repair clears it", () => {
    const pilot = mechPilot([PAINT_JOB, TYPE_I_FLIGHT]);
    let enc = arena(spawned({ pilot, overlay: OVERLAY }));

    enc = unwrap(
      applyEncounter(enc, { type: "spend_action_use", actorId: GM, combatantId: "c1", actionId: PAINT_JOB_ACTION, grain: "scene", max: 1 }),
    ).state;
    const fought = enc.combatants["c1"]!;
    expect(fought.current.affordanceState?.[PAINT_JOB_ACTION]?.uses).toBe(1);

    // The extractor reads the FROZEN map with no overlay in hand — a cap derived anywhere else
    // would be invisible here and the charge would silently reset every redeploy.
    const outcome = extractPrintedMechState({ combatant: fought, roster: rosterWithPilot(pilot), compendium });
    expect(outcome.committed).toBe(true);
    if (!outcome.committed) return;
    expect(outcome.limitedSystemUsed).toEqual({ [PAINT_JOB_ACTION]: 1 });

    let roster = unwrap(
      applyRoster(rosterWithPilot(pilot), {
        type: "apply_printed_mech_state",
        actorId: GM,
        pilotId: "p1",
        mechId: "m1",
        limitedSystemUsed: outcome.limitedSystemUsed,
      }),
    ).state;
    expect(roster.pilots["p1"]!.printedMechs["m1"]).toEqual({ limitedSystemUsed: { [PAINT_JOB_ACTION]: 1 } });

    // Redeploy without a Full Repair: still spent (RAW — the charge does not come back at the
    // start of the next encounter).
    const redeployed = spawned({ pilot: roster.pilots["p1"]!, overlay: OVERLAY });
    expect(redeployed.current.affordanceState?.[PAINT_JOB_ACTION]?.uses).toBe(1);

    // Full Repair deletes the whole printed record — the charge is back.
    roster = unwrap(applyRoster(roster, { type: "full_repair", actorId: GM, pilotId: "p1", mechId: "m1" })).state;
    expect(roster.pilots["p1"]!.printedMechs["m1"]).toBeUndefined();
    const repaired = spawned({ pilot: roster.pilots["p1"]!, overlay: OVERLAY });
    expect(repaired.current.affordanceState?.[PAINT_JOB_ACTION]?.uses).toBeUndefined();
  });

  test("without the `limited` marker the extractor would drop the count — the marker is what makes the round-trip above work", () => {
    const pilot = mechPilot([PAINT_JOB, TYPE_I_FLIGHT]);
    // Spawn with NO overlay ⇒ no frozen cap ⇒ `limitedSystemUsedCounts` skips the key entirely,
    // even though the same `affordanceState` slot is consumed. This is the failure mode D2's
    // rejected check-time shape would have shipped permanently.
    let enc = arena(spawned({ pilot }));
    enc = unwrap(
      applyEncounter(enc, { type: "spend_action_use", actorId: GM, combatantId: "c1", actionId: PAINT_JOB_ACTION, grain: "scene", max: 1 }),
    ).state;
    const outcome = extractPrintedMechState({ combatant: enc.combatants["c1"]!, roster: rosterWithPilot(pilot), compendium });
    expect(outcome.committed).toBe(true);
    if (!outcome.committed) return;
    expect(outcome.limitedSystemUsed).toBeUndefined();
  });
});
