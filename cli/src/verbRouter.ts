/**
 * The generic CLI verb-router — the dispatch skeleton shared by every `lvtt
 * <subsystem> <verb>` family.
 *
 * It owns the three steps each subsystem runner (`runRoster`/`runGame`/
 * `runEncounter`/`runDirective`/`runOverlay`) would otherwise hand-roll: pull the
 * verb off the positionals, reject a missing verb with a usage error, look it up
 * in the `*_VERBS` table and reject an unknown one. The per-subsystem runner
 * supplies its verbs table, its already-built ctx, and its `subsystem` label (for
 * the error wording).
 *
 * Every subsystem is ws-driven — the server is the authority — so they all use
 * `dispatchVerbs` directly against a driver; there is no file-mode wrapper.
 */
import { EXIT, type Reporter } from "./report";
import type { ParsedArgs } from "./args";

/** A verb handler: operates on the subsystem ctx, returns the exit code. */
export type VerbHandler<Ctx> = (parsed: ParsedArgs, ctx: Ctx) => Promise<number> | number;

/**
 * Dispatch `lvtt <subsystem> <verb> ...` against a verbs table. `verbPos` is the
 * positional index the verb lives at (1 — after the subsystem name). Surfaces a
 * missing/unknown verb as a usage error through the reporter, with the
 * subsystem-specific wording the runners used.
 */
export type DispatchVerbsArgs<Ctx> = {
  parsed: ParsedArgs;
  ctx: Ctx;
  r: Reporter;
  subsystem: string;
  verbs: Record<string, VerbHandler<Ctx>>;
  verbPos?: number;
};

export async function dispatchVerbs<Ctx>(args: DispatchVerbsArgs<Ctx>): Promise<number> {
  const { parsed, ctx, r, subsystem, verbs, verbPos } = args;
  const opts = { subsystem, verbs, verbPos };
  const verb = parsed.positionals[opts.verbPos ?? 1];
  if (verb === undefined) {
    return r.fail(`${opts.subsystem} needs a verb — run \`lvtt ${opts.subsystem} --help\``, EXIT.usage);
  }
  const handler = opts.verbs[verb];
  if (!handler) {
    return r.fail(
      `unknown ${opts.subsystem} verb "${verb}" — run \`lvtt ${opts.subsystem} --help\``,
      EXIT.usage,
    );
  }
  return handler(parsed, ctx);
}
