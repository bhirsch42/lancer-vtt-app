/**
 * Command construction — the pure heart of the CLI.
 *
 * CLI-first means: a CLI command *is* "construct a `Command` from the shared
 * model and submit it to the bus." Nothing here mutates state or talks to a
 * socket; it turns parsed args + a list of resolved target ids into the exact
 * same `Command` the webapp would build. The driver (`session.ts`) sends it.
 *
 * Every command type we expose imports its shape from `@lancer-vtt/shared` —
 * never an inline JSON shape — so the CLI can't drift from the protocol.
 */
import type { Command, SetNameCommand } from "@lancer-vtt/shared";

/**
 * Build a `set_name` command for a single target. The shared reducer renames by
 * `actorId`; the CLI fills `actorId` from a resolved selector (not from its own
 * socket identity — the CLI acts on the GM's behalf on *other* actors).
 */
export function setName(actorId: string, name: string): SetNameCommand {
  return { type: "set_name", actorId, name };
}

/**
 * Build a command for "rename these N targets to `name`". One target → a plain
 * `set_name`; many → a single `batch` so the rename undoes as one unit (matches
 * the "deal burn to all PCs" batch story). An empty target list is a caller bug
 * — selectors reject empty matches before we get here.
 */
export function setNameForTargets(targetIds: string[], name: string): Command {
  if (targetIds.length === 0) {
    throw new Error("setNameForTargets: empty target list");
  }
  if (targetIds.length === 1) {
    return setName(targetIds[0]!, name);
  }
  return { type: "batch", commands: targetIds.map((id) => setName(id, name)) };
}
