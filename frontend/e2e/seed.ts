/**
 * Build a seed `RosterState` for flows that need an already-owned pilot to expand and edit.
 * Built through the **real** `applyRoster` reducer (via `RosterHistory`) rather than
 * hand-writing the nested mech/loadout JSON — so the seed pilot is structurally identical to
 * one the app itself would create (correct schema, a real empty mech), and the browser test
 * then drives the genuine edit/equip/undo on top of it.
 */
import { RosterHistory, emptyRoster, type RosterState } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { PLAYER_SLOT } from "./harness";

/** A roster with one pilot (owned by the player slot) holding one frameless mech. */
export function seedRoster(): RosterState {
  const compendium = loadCoreCompendium();
  const history = new RosterHistory(emptyRoster(), compendium);
  const actorId = PLAYER_SLOT;
  const pilotId = "seed-pilot-1";
  const mechId = "seed-mech-1";
  const loadoutId = "seed-loadout-1";

  history.applyCommand(
    { type: "create_pilot", actorId, pilotId, callsign: "Recon", name: "Ada Vasquez", owner: actorId },
    actorId,
  );
  history.applyCommand(
    { type: "create_mech", actorId, pilotId, mechId, loadoutId, name: "Mech 1" },
    actorId,
  );

  return history.state;
}
