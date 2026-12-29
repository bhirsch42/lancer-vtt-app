/**
 * Guard: pins `frontend/e2e` inside `frontend/tsconfig.json`'s `include`, so this directory stays
 * under the type gate.
 *
 * **Why this exists.** Until 2026-09-01 the `include` was `["src", "vite.config.ts"]` and the ~142
 * files in this directory were compiled by nothing. That is not a theoretical gap — it hid five
 * live defects, found only by pointing tsc at the directory and fixing what it named:
 *
 *   - a `CombatantBase` missing the required `allegiance` (`combat-holo-surface.e2e.ts`), the field
 *     whose own doc says an omitted stamp "needs to be a compile error, not a silent absence";
 *   - a `PilotData` missing the required `printedMechs`, live and unnoticed through a measurement
 *     taken specifically to enumerate what this hole was hiding;
 *   - a command literal carrying a `loadoutId` the command never had (`seed-forge.ts`);
 *   - a status seeded as a bare string against an object union (`shutdown-bootup-hud.e2e.ts`);
 *   - a call to `armedCellSightlines` missing its required `weapon` (`player-wall-and-cover.e2e.ts`).
 *
 * Plus 29 dead `base.save` writes that survived `save-bonus-vs-save-target`'s 354-file sweep purely
 * because the compiler could not see them. See `projects/completed/combatant-cast-suppression.md`.
 *
 * **Why a test rather than trust.** The `include` array is one line, and one line is one
 * conflict-resolution away from being quietly reverted — by a merge that takes the wrong side, or
 * by anyone who finds the gate inconvenient during a red push. A revert would restore the hole in
 * silence: the tree would go green, every flow would still run, and nothing would announce that
 * ~142 files had stopped being compiled. That silence is exactly the failure this directory already
 * suffered once. Three sibling pins already live here (`flowRegistry`, `degraded`, `expectedRed`),
 * so the pattern is established.
 *
 * **What this does NOT prove.** That the directory has zero type errors — `bun run typecheck` and
 * `.githooks/pre-push` enforce that, and they are the real gate. This test only asserts that the
 * gate is still pointed at this directory. It also cannot catch a runtime failure inside a flow
 * (an ambiguous selector, a stale copy string); no compiler can, and nothing here should be read as
 * claiming otherwise.
 *
 * Cheap by construction: one `readFileSync` and a parse. No browser, no backend. It carries the
 * `.test.ts` suffix, not `.e2e.ts`, so it runs in the ordinary `bun run test` frontend shard and
 * never in the browser tier.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** `frontend/tsconfig.json`, parsed. Sits one level up from this directory. */
function frontendTsconfig(): { include?: unknown } {
  const path = join(import.meta.dir, "..", "tsconfig.json");
  // The file is plain JSON today (no comments, no trailing commas). If that ever changes this
  // throws loudly, which is the correct outcome for a pin — a guard that silently stops parsing is
  // a guard that silently stops guarding.
  return JSON.parse(readFileSync(path, "utf8")) as { include?: unknown };
}

describe("typecheck coverage pin — frontend/e2e stays inside frontend/tsconfig.json's include", () => {
  test("the include array names \"e2e\"", () => {
    const include = frontendTsconfig().include;
    expect(Array.isArray(include)).toBe(true);
    expect(include as string[]).toContain("e2e");
  });

  test("the include array still names \"src\" (the pin must not be satisfied by a rewrite that drops the app)", () => {
    expect(frontendTsconfig().include as string[]).toContain("src");
  });
});
