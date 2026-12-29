/**
 * The shared vocabulary every spawn adapter returns.
 */

import type { Combatant } from "@lancer-vtt/domain";
import type { Result } from "@lancer-vtt/shared";

/**
 * The outcome of a spawn attempt: the built `Combatant` on the value arm, or a
 * typed rejection message (a frameless mech can't deploy; an NPC class doesn't
 * resolve). The unified {@link Result} rather than a thrown error, so a driver can surface
 * "can't deploy this" as a clean UI/CLI message — the same `Result` discipline the reducers and
 * dispatch surface use — without a try/catch.
 */
export type SpawnResult = Result<Combatant>;
