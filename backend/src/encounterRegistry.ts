import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { randomDiceSource, type DiceSource } from "@lancer-vtt/rules";
import { EncounterRoom } from "./encounterRoomCore";

/**
 * The in-memory registry of encounter rooms, keyed by `encounterId`. A joining client
 * names the room it wants; the registry resolves it or creates it on first reference.
 *
 * All rooms share one server-loaded `Compendium` (loaded once, lazily, on first room
 * creation) so every room advertises the same pack set and a future reference-dependent
 * rule reads identical reference data.
 */
export class EncounterRegistry {
  private readonly rooms = new Map<string, EncounterRoom>();
  private compendium?: Compendium;
  /**
   * Factory for each new room's authority dice source. Defaults to a fresh live
   * `randomDiceSource()` per room. A test (or the scripted acceptance session, via the
   * backend's `LVTT_DICE_SEED`/`LVTT_DICE` env) injects a deterministic factory so an
   * attack's outcome is reproducible.
   */
  private readonly diceFor: (encounterId: string) => DiceSource;

  constructor(diceFor: (encounterId: string) => DiceSource = () => randomDiceSource()) {
    this.diceFor = diceFor;
  }

  /** Resolve the room for `encounterId`, creating it (lazily loading the compendium) if absent. */
  resolve(encounterId: string): EncounterRoom {
    let room = this.rooms.get(encounterId);
    if (room === undefined) {
      if (this.compendium === undefined) this.compendium = loadCoreCompendium();
      room = new EncounterRoom({ encounterId, compendium: this.compendium, dice: this.diceFor(encounterId) });
      this.rooms.set(encounterId, room);
    }
    return room;
  }

  /** Number of live rooms (test/diagnostic read). */
  get size(): number {
    return this.rooms.size;
  }
}
