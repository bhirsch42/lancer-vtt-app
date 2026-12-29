/**
 * Guard: `placementFit.ts` is the only binding of `@lancer-vtt/space`'s `footprintEndpointFits`
 * outside the space package. Idiom of `packages/rules/src/encounter/referee/refereeBoundary.pin.test.ts`
 * — a static source sweep.
 *
 * **The doctrine.** "Does this footprint fit here" was once written privately five times over
 * (`move_token` deploy, `place_token`, `teleport_token`, `deployCellFits`, `pilotFootprintFits`),
 * each re-binding `movementContext` + `footprintEndpointFits` + `inBounds` to an `EncounterState`.
 * They are collapsed onto `placementFit.ts` (projects/cli-invalid-action-errors, D5) so a cause
 * arm added there reaches every caller. A new private copy would silently skip it.
 *
 * **Mechanism.** Every non-test `.ts`/`.tsx` file under the workspace source roots, except
 * `packages/space/**` (the primitive's own home), is checked for an import of
 * `footprintEndpointFits` or a call to it. Only `placementFit.ts` may match. Test files are
 * excluded: exercising the primitive directly from a test is legitimate. A new site should call
 * `placementFits` / `placementFitter` / `endpointFitterIn` instead.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const WRAPPER = "packages/domain/src/encounter/placementFit.ts";
const SPACE_PREFIX = "packages/space/";

const BINDS_PRIMITIVE = /\bfootprintEndpointFits\s*\(|import\s*\{[^}]*\bfootprintEndpointFits\b[^}]*\}\s*from/;

function sourceRoots(): string[] {
  const roots = ["shared/src", "backend/src", "frontend/src", "cli/src"];
  for (const pkg of readdirSync(join(REPO_ROOT, "packages"))) roots.push(`packages/${pkg}/src`);
  return roots.map((r) => join(REPO_ROOT, r)).filter((r) => existsSync(r));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

describe("footprintEndpointFits is bound to an encounter only in placementFit.ts (cli-invalid-action-errors D5)", () => {
  const binders = sourceRoots()
    .flatMap((root) => walk(root))
    .map((f) => relative(REPO_ROOT, f).replaceAll("\\", "/"))
    .filter((rel) => !rel.startsWith(SPACE_PREFIX))
    .filter((rel) => BINDS_PRIMITIVE.test(readFileSync(join(REPO_ROOT, rel), "utf8")));

  test("sanity: the sweep finds the wrapper itself (the scan/regex isn't silently broken)", () => {
    expect(binders).toContain(WRAPPER);
  });

  test("no other source file binds footprintEndpointFits — route new sites through placementFit.ts", () => {
    expect(binders.filter((p) => p !== WRAPPER)).toEqual([]);
  });
});
