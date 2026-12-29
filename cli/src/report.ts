/**
 * The shared CLI reporter — the one home for the agent-facing output contract
 * every `lvtt` subsystem speaks.
 *
 * Every subsystem driver (`index.ts`, `roster-cli.ts`, `game-cli.ts`, `encounter-cli.ts`,
 * `directive-cli.ts`, `overlay-cli.ts`) needs the same two functions — an `out(human, json)` that
 * prints either the human line or the `--json` struct, and a `fail(message, code, extra)` that
 * emits the error (JSON on stderr in `--json` mode, a `lvtt <prefix>: …` line otherwise) and
 * returns the exit code. Only the stderr prefix differs (`lvtt`, `lvtt roster`, `lvtt encounter`,
 * …), so `makeReporter` is one factory parameterized on `(json, prefix)`.
 *
 * `EXIT` is the single source of truth for the stable exit-code contract
 * (0 ok, 1 op failed, 2 usage, 3 transport, 4 needs decision) — part of the agent-facing surface.
 * Not every family can produce every code, but the space is shared so a script can switch families
 * without re-learning it.
 *
 * `needsDecision` (4) is deliberately distinct from `failed` (1): a command that halts on an
 * unanswered `needs_decision` prompt neither succeeded nor was rejected — it applied nothing and
 * is waiting to be re-run with `--choice`/`--react-toward`. A script that legitimately
 * demonstrates a prompt can then guard on exactly 4, which structurally cannot swallow a genuine
 * rejection the way a `|| true` around a shared exit 1 would.
 */

/** Stable exit codes — part of the agent-facing contract. */
export const EXIT = { ok: 0, failed: 1, usage: 2, transport: 3, needsDecision: 4 } as const;

/** A reporter pair bound to a `--json` mode + an stderr prefix. */
export type Reporter = {
  /** Emit the human rendering or the `--json` struct (to stdout). */
  out(human: () => void, json: unknown): void;
  /**
   * Emit an error (`--json`: `{ ok:false, error, ...extra }` on stderr;
   * otherwise `lvtt <prefix>: <message>`) and return the exit code, so a handler
   * can `return fail(...)`.
   */
  fail(message: string, code: number, extra?: Record<string, unknown>): number;
}

/**
 * Build the reporter pair for a subsystem. `json` selects machine vs human
 * output; `prefix` is the stderr label after `lvtt` (empty for the top-level
 * presence family, `"roster"`/`"game"`/`"encounter"`/… for the sub-families).
 */
export function makeReporter(json: boolean, prefix: string): Reporter {
  const label = prefix ? `lvtt ${prefix}` : "lvtt";
  return {
    out(human, jsonValue) {
      if (json) console.log(JSON.stringify(jsonValue));
      else human();
    },
    fail(message, code, extra = {}) {
      if (json) console.error(JSON.stringify({ ok: false, error: message, ...extra }));
      else console.error(`${label}: ${message}`);
      return code;
    },
  };
}
