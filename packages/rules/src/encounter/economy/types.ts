/**
 * The verdict every action-economy gate returns.
 */

import type { Result } from "@lancer-vtt/shared";

/**
 * The verdict of a budget check: allowed (`ok(undefined)`), or rejected with a
 * human-readable reason on the `error` channel — the shared {@link Result} idiom
 * (an `err(reason)` is the expected-rejection arm, read off `.error`).
 */
export type BudgetVerdict = Result<void>;

