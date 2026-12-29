/**
 * Shared CLI argument helpers — the option-validation + ref-resolution skeleton
 * every `lvtt` subsystem driver builds on.
 *
 * `need`/`needInt`/`needEnum` each pull a `--key value` off the parsed
 * args, validate it, and on failure emit a usage error through the subsystem's
 * {@link Reporter} (returning `null` so the caller can `if (x === null) return
 * EXIT.usage`). They take the `Reporter` directly (not a per-subsystem `ctx`) so
 * roster/game/encounter all share one implementation regardless of their ctx
 * shape.
 *
 * `resolveByRef<T>` is the **parameterized** id-or-substring lookup shared by all
 * four subsystems. The matching *skeleton* is shared; the parts that genuinely
 * differ between domains stay seams:
 *   - `byId` — the exact-id lookup (a keyed map read);
 *   - `candidates` — the iteration order for substring matches (turn order vs
 *     insertion order);
 *   - `fields` — which string field(s) the substring matches (pilots match
 *     callsign + name; combatants/slots match name only);
 *   - `onAmbiguous` — the policy when >1 candidate matches. Roster + encounter
 *     deliberately take the FIRST match (an id is the precise selector; a script
 *     threads the id from `add`/`create`'s JSON output); game deliberately treats
 *     ambiguity as an error (slots are few + GM-named). Folding these into one
 *     fixed policy would change observable CLI behavior, so it's a seam, not a
 *     flatten.
 *
 * The result is `{ match }` (the resolved item) or `{ ambiguous }` (the matching
 * ids, when the caller's policy wants to error) or `undefined` (no match) — the
 * caller maps that onto its own error wording + exit code.
 *
 * **Reserved flags.** `--server` (every subsystem) and `--url` (the encounter subsystem) are read
 * as the server address, before any verb sees them. A verb option with either name is silently
 * taken as the server URL, so pick another name.
 */
import { optionValue, type ParsedArgs } from "./args";
import { EXIT, type Reporter } from "./report";

/** Args for the `--key value` option helpers — the reporter, parsed args, option key, and verb (for error wording). */
export type NeedArgs = {
  r: Reporter;
  parsed: ParsedArgs;
  key: string;
  verb: string;
};

/** Require a `--key value` option, or null after a usage error. */
export function need(args: NeedArgs): string | null {
  const { r, parsed, key, verb } = args;
  const v = optionValue(parsed, key);
  if (v === undefined) {
    r.fail(`${verb} requires --${key} <value>`, EXIT.usage);
    return null;
  }
  return v;
}

/** Parse a required integer option, or null (with a usage error) if missing/non-numeric. */
export function needInt(args: NeedArgs): number | null {
  const { r, parsed, key, verb } = args;
  const raw = need(args);
  if (raw === null) return null;
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    r.fail(`${verb}: --${key} must be an integer (got "${raw}")`, EXIT.usage);
    return null;
  }
  return n;
}

/**
 * Require a `--key value` option constrained to `allowed`, returning the value
 * (narrowed to `T`) or null after a usage error. The error lists the allowed set
 * joined with `|`.
 */
export function needEnum<T extends string>(args: NeedArgs & { allowed: readonly T[] }): T | null {
  const { r, parsed, key, verb, allowed } = args;
  const raw = optionValue(parsed, key);
  if (raw === undefined || !(allowed as readonly string[]).includes(raw)) {
    r.fail(`${verb}: --${key} must be one of ${allowed.join("|")}`, EXIT.usage);
    return null;
  }
  return raw as T;
}

/** The outcome of a {@link resolveByRef} lookup: a hit, an ambiguity, or a miss. */
export type RefResolution<T> =
  | { match: T }
  | { ambiguous: string[] }
  | undefined;

/**
 * Resolve a `ref` (an exact id OR a case-insensitive substring of one of
 * `fields`) to an item, sharing the matching skeleton across subsystems while
 * keeping the per-domain seams (see the module header).
 *
 *  - exact id wins (`byId(ref)`);
 *  - otherwise the first candidate (in `candidates`' order) whose any `field`
 *    contains the lowercased ref;
 *  - when `onAmbiguous: "error"` and >1 candidate matches, returns the matching
 *    ids so the caller can error; the default (`"first"`) takes the first.
 */
export function resolveByRef<T>(
  ref: string,
  opts: {
    byId: (ref: string) => T | undefined;
    candidates: () => Iterable<T>;
    fields: (item: T) => string[];
    idOf: (item: T) => string;
    onAmbiguous?: "first" | "error";
  },
): RefResolution<T> {
  const byId = opts.byId(ref);
  if (byId) return { match: byId };
  const needle = ref.toLowerCase();
  const matches: T[] = [];
  for (const item of opts.candidates()) {
    if (opts.fields(item).some((f) => f.toLowerCase().includes(needle))) {
      matches.push(item);
      if (opts.onAmbiguous !== "error") break; // first-wins: stop early
    }
  }
  if (matches.length === 0) return undefined;
  if (opts.onAmbiguous === "error" && matches.length > 1) {
    return { ambiguous: matches.map(opts.idOf) };
  }
  return { match: matches[0]! };
}
