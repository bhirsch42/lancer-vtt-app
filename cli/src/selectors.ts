/**
 * Selectors — turn a human/agent's targeting intent into a concrete list of
 * actor ids against the *real* presence state.
 *
 * The command architecture imagines rich targeting ("all player characters",
 * "by tag", "the north edge"). Almost none of that backing state exists yet:
 * today the only authoritative state is `participants` (id + name). So a
 * selector here resolves to **participant ids** — the honest version of what
 * we can target now. The mechanism (parse a selector spec → resolve against
 * state → ids) is built to extend: when pilots/NPCs/tags/regions land, add new
 * `SelectorSpec` variants and resolver cases; callers and the CLI surface stay
 * the same.
 *
 * Selectors are pure: `resolve(spec, state)` is a deterministic function of the
 * spec and a snapshot of state. No websockets, no I/O — unit-testable.
 */
import type { PresenceState } from "@lancer-vtt/shared";

/**
 * A parsed targeting intent. Today three shapes, all resolving to participant
 * ids:
 *  - `all`     — every participant in the presence room.
 *  - `id`      — exact participant id(s).
 *  - `name`    — case-insensitive substring match on participant name.
 *
 * Extension point: future variants (`tag`, `owner`, `region`, `kind: "pc"`)
 * slot in here once the domain state they target exists.
 */
export type SelectorSpec =
  | { kind: "all" }
  | { kind: "id"; ids: string[] }
  | { kind: "name"; query: string };

export class SelectorError extends Error {}

/**
 * Build a `SelectorSpec` from the CLI selector flags. Exactly one selector must
 * be given; mixing or omitting them is an error so targeting intent is never
 * ambiguous. (When more selector kinds land, intersection/union semantics are a
 * deliberate later design — keep "exactly one" until then.)
 */
export function specFromFlags(flags: {
  all?: boolean;
  id?: string[];
  name?: string;
}): SelectorSpec {
  const given: SelectorSpec[] = [];
  if (flags.all) given.push({ kind: "all" });
  if (flags.id && flags.id.length > 0) given.push({ kind: "id", ids: flags.id });
  if (flags.name !== undefined) given.push({ kind: "name", query: flags.name });

  if (given.length === 0) {
    throw new SelectorError(
      "no target selector given — use one of --all, --id <id>, --name <substring>",
    );
  }
  if (given.length > 1) {
    throw new SelectorError(
      "more than one selector given — use exactly one of --all, --id, --name",
    );
  }
  return given[0]!;
}

/**
 * Resolve a selector against a state snapshot to the matching participant ids,
 * in participant order. Throws `SelectorError` if a selector matches nothing
 * (or an explicit id doesn't exist) — an empty target set is almost always a
 * mistake the caller wants surfaced, not a silent no-op.
 */
export function resolve(spec: SelectorSpec, state: PresenceState): string[] {
  switch (spec.kind) {
    case "all": {
      const ids = state.participants.map((p) => p.id);
      if (ids.length === 0) {
        throw new SelectorError("--all matched no participants (presence room is empty)");
      }
      return ids;
    }

    case "id": {
      const present = new Set(state.participants.map((p) => p.id));
      const missing = spec.ids.filter((id) => !present.has(id));
      if (missing.length > 0) {
        throw new SelectorError(`unknown participant id(s): ${missing.join(", ")}`);
      }
      // Preserve participant order, dedupe.
      const want = new Set(spec.ids);
      return state.participants.filter((p) => want.has(p.id)).map((p) => p.id);
    }

    case "name": {
      const q = spec.query.toLowerCase();
      const ids = state.participants
        .filter((p) => p.name.toLowerCase().includes(q))
        .map((p) => p.id);
      if (ids.length === 0) {
        throw new SelectorError(`--name ${JSON.stringify(spec.query)} matched no participants`);
      }
      return ids;
    }
  }
}
