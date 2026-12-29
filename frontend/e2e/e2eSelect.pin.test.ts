/**
 * Pins `scripts/e2e-select.ts`, the pure core of `bun run e2e --changed` (`decisions/0199`), on a
 * small synthetic table: FULL and unclassified paths fall back to the full suite, docs, tests and
 * IGNORE paths select nothing, a changed flow selects itself, a first hop selects its importers, and FULL beats
 * IGNORE and areas. The real table is pinned separately in `e2eAreas.pin.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { parseRelativeImports, resolveImports, selectFlows, type SelectOptions } from "../../scripts/e2e-select";

const opts: SelectOptions = {
  areas: {
    "combat-board": { paths: ["frontend/src/routes/home/pixi*.ts"], flows: ["hover-intel", "token-snapback"] },
    dice: { paths: ["frontend/src/lib/dice/**"], flows: ["dice-compound-roll"] },
    "cli-driven": { paths: ["cli/src/game-cli.ts"], flows: ["narrative-dice"] },
  },
  full: ["frontend/e2e/harness.ts", "shared/src/**"],
  ignore: ["cli/**"],
  flows: ["hover-intel", "token-snapback", "dice-compound-roll", "narrative-dice", "deployables", "combat-windows"],
  flowImports: {
    deployables: ["frontend/src/lib/encounter/deploy.ts"],
    "combat-windows": ["frontend/src/lib/encounter/deploy.ts", "frontend/src/lib/encounter/windows.ts"],
  },
};

const names = (paths: string[]) => selectFlows(paths, opts).flows.map((f) => f.name);

describe("selectFlows", () => {
  test("a FULL-list path sends the diff to the full suite", () => {
    const s = selectFlows(["frontend/src/lib/dice/cube.ts", "frontend/e2e/harness.ts"], opts);
    expect(s.full).toEqual({ rule: "FULL list", path: "frontend/e2e/harness.ts" });
  });

  test("an unclassified path sends the diff to the full suite and names itself", () => {
    const s = selectFlows(["frontend/src/lib/dice/cube.ts", "tools/new.ts"], opts);
    expect(s.full).toEqual({ rule: "unclassified", path: "tools/new.ts" });
    expect(s.unclassified).toEqual(["tools/new.ts"]);
  });

  test("a docs, tests and IGNORE diff selects nothing", () => {
    const s = selectFlows(["README.md", "frontend/src/routes/home/labelLayout.test.ts", "cli/src/main.ts"], opts);
    expect(s).toEqual({ full: null, flows: [], unclassified: [] });
  });

  test("a changed flow file selects itself", () => {
    const s = selectFlows(["frontend/e2e/hover-intel.e2e.ts"], opts);
    expect(s.flows).toEqual([{ name: "hover-intel", reasons: ["changed flow ← frontend/e2e/hover-intel.e2e.ts"] }]);
  });

  test("a changed flow file outside the registry selects nothing", () => {
    expect(names(["frontend/e2e/unregistered.e2e.ts"])).toEqual([]);
  });

  test("an area path selects the area's flows with the area as the reason", () => {
    const s = selectFlows(["frontend/src/routes/home/pixiCombatBoard.ts"], opts);
    expect(s.flows).toEqual([
      { name: "hover-intel", reasons: ["area combat-board ← frontend/src/routes/home/pixiCombatBoard.ts"] },
      { name: "token-snapback", reasons: ["area combat-board ← frontend/src/routes/home/pixiCombatBoard.ts"] },
    ]);
  });

  test("a first-hop import selects its importers", () => {
    expect(names(["frontend/src/lib/encounter/deploy.ts"])).toEqual(["deployables", "combat-windows"]);
    expect(names(["frontend/src/lib/encounter/windows.ts"])).toEqual(["combat-windows"]);
  });

  test("FULL beats IGNORE and areas", () => {
    const s = selectFlows(["cli/src/game-cli.ts"], { ...opts, full: [...opts.full, "cli/src/game-cli.ts"] });
    expect(s.full).toEqual({ rule: "FULL list", path: "cli/src/game-cli.ts" });
  });

  test("a unit test or a doc under a FULL or area glob selects nothing", () => {
    expect(selectFlows(["shared/src/codec.test.ts", "frontend/src/lib/dice/README.md"], opts)).toEqual({ full: null, flows: [], unclassified: [] });
  });

  test("IGNORE yields to an area that claims the path", () => {
    expect(names(["cli/src/game-cli.ts"])).toEqual(["narrative-dice"]);
  });

  test("a fallback area claims only what no other area or first hop claims", () => {
    const withFallback: SelectOptions = {
      ...opts,
      areas: { ...opts.areas, smoke: { fallback: true, paths: ["frontend/src/lib/**"], flows: ["narrative-dice"] } },
    };
    const sel = (paths: string[]) => selectFlows(paths, withFallback).flows.map((f) => f.name);
    expect(sel(["frontend/src/lib/dice/cube.ts"])).toEqual(["dice-compound-roll"]);
    expect(sel(["frontend/src/lib/encounter/deploy.ts"])).toEqual(["deployables", "combat-windows"]);
    expect(sel(["frontend/src/lib/prose.ts"])).toEqual(["narrative-dice"]);
  });

  test("flows come back in registry order, reasons accumulated across paths", () => {
    const s = selectFlows(["frontend/src/lib/encounter/deploy.ts", "frontend/e2e/deployables.e2e.ts"], opts);
    expect(s.flows).toEqual([
      { name: "deployables", reasons: ["imports frontend/src/lib/encounter/deploy.ts", "changed flow ← frontend/e2e/deployables.e2e.ts"] },
      { name: "combat-windows", reasons: ["imports frontend/src/lib/encounter/deploy.ts"] },
    ]);
  });
});

describe("first-hop import extraction", () => {
  test("reads single-line, multi-line, type-only and side-effect relative imports; skips packages", () => {
    const src = [
      'import { bootStack } from "./harness";',
      "import {",
      "  deployUnit,",
      "  placeUnit,",
      '} from "../src/lib/encounter/deploy";',
      'import type { RoomSocket } from "../../backend/src/commandRoom";',
      'import "./sideEffect";',
      'import { expect } from "bun:test";',
      'import { reduce } from "@lancer-vtt/domain";',
    ].join("\n");
    expect(parseRelativeImports(src)).toEqual(["./harness", "../src/lib/encounter/deploy", "../../backend/src/commandRoom", "./sideEffect"]);
  });

  test("resolves .ts, .tsx and index files and never a package barrel", () => {
    const tracked = new Set([
      "frontend/e2e/harness.ts",
      "frontend/src/routes/home/ForgeKey.tsx",
      "frontend/src/lib/roster/index.ts",
      "packages/domain/src/index.ts",
    ]);
    const resolved = resolveImports(
      "frontend/e2e/forge-build.e2e.ts",
      ["./harness", "../src/routes/home/ForgeKey", "../src/lib/roster", "../../packages/domain/src", "./missing"],
      (p) => tracked.has(p),
    );
    expect(resolved).toEqual(["frontend/e2e/harness.ts", "frontend/src/routes/home/ForgeKey.tsx", "frontend/src/lib/roster/index.ts"]);
  });
});
