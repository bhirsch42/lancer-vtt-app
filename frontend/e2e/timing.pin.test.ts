// Unit-tests the TIMING-marker parser behind `scripts/e2e.ts`'s per-flow breakdown. Like
// `degraded.pin.test.ts`, what it pins is the contract between the harness emitter
// (`frontend/e2e/timing.ts`) and the runner's parser, which never import each other at runtime.
import { describe, expect, test } from "bun:test";
import { SLOW_FLOW_MS, TIMING_PREFIX, orderLongestFirst, parseTestTimings, parseTimingMarks, slowFlows, summarizeFlow } from "../../scripts/e2e-timing";

const line = (mark: string, t: number) => `${TIMING_PREFIX} ${mark} ${t}`;

describe("parseTimingMarks", () => {
  test("extracts marks from ordinary flow output, in order", () => {
    const output = ["bun test v1.3.11", line("backend_start", 1000), "noise", line("backend_end", 1300), " 2 pass"].join("\n");
    expect(parseTimingMarks(output)).toEqual([
      { mark: "backend_start", t: 1000 },
      { mark: "backend_end", t: 1300 },
    ]);
  });

  test("ignores a malformed marker rather than inventing a timestamp", () => {
    expect(parseTimingMarks(`${TIMING_PREFIX} backend_start notanumber`)).toEqual([]);
  });
});

describe("summarizeFlow", () => {
  test("the phases sum to the flow's wall time", () => {
    const marks = parseTimingMarks(
      [
        line("backend_start", 200),
        line("backend_end", 500),
        line("chrome_start", 500),
        line("chrome_end", 700),
        line("teardown_start", 4700),
        line("teardown_end", 5200),
      ].join("\n"),
    );
    const t = summarizeFlow(0, 5400, marks);
    expect(t).toEqual({ totalMs: 5400, startupMs: 200, backendMs: 300, chromeMs: 200, bodyMs: 4000, teardownMs: 500, exitTailMs: 200 });
    expect(t.startupMs + t.backendMs + t.chromeMs + t.bodyMs + t.teardownMs + t.exitTailMs).toBe(t.totalMs);
  });

  test("a flow that boots two stacks sums both", () => {
    const marks = [
      { mark: "backend_start", t: 100 },
      { mark: "backend_end", t: 400 },
      { mark: "backend_start", t: 2000 },
      { mark: "backend_end", t: 2250 },
    ];
    expect(summarizeFlow(0, 3000, marks).backendMs).toBe(550);
  });

  test("a flow that launches its own Chrome (no teardown mark) counts the time after its last mark as body", () => {
    const marks = [
      { mark: "backend_start", t: 100 },
      { mark: "backend_end", t: 130 },
    ];
    expect(summarizeFlow(0, 59000, marks)).toEqual({ totalMs: 59000, startupMs: 100, backendMs: 30, chromeMs: 0, bodyMs: 58870, teardownMs: 0, exitTailMs: 0 });
  });

  test("a flow with no marks is all body", () => {
    expect(summarizeFlow(10, 1010, [])).toEqual({ totalMs: 1000, startupMs: 0, backendMs: 0, chromeMs: 0, bodyMs: 1000, teardownMs: 0, exitTailMs: 0 });
  });
});

describe("slowFlows", () => {
  test("lists only flows over the budget, slowest first", () => {
    const results = [
      { name: "quick", durationMs: 3000 },
      { name: "slow", durationMs: 20_000 },
      { name: "slower", durationMs: 90_000 },
      { name: "at-budget", durationMs: SLOW_FLOW_MS },
    ];
    expect(slowFlows(results, SLOW_FLOW_MS).map((r) => r.name)).toEqual(["slower", "slow"]);
  });

  test("a suite inside the budget warns about nothing", () => {
    expect(slowFlows([{ name: "quick", durationMs: 3000 }], SLOW_FLOW_MS)).toEqual([]);
  });
});

describe("orderLongestFirst", () => {
  test("slowest first, flows with no recorded duration ahead of all, ties in registry order", () => {
    const flows = ["a", "b", "new", "c", "d"].map((name) => ({ name }));
    const durations = new Map([["a", 3000], ["b", 90_000], ["c", 3000], ["d", 20_000]]);
    expect(orderLongestFirst(flows, durations).map((f) => f.name)).toEqual(["new", "b", "d", "a", "c"]);
  });
});

describe("parseTestTimings", () => {
  test("reads bun's per-test lines, slowest first", () => {
    const output = [
      "(pass) flow #1 > HASE allocation persists [1296.18ms]",
      "noise",
      "(fail) flow #1 > impale pick [45001.04ms]",
      "(pass) flow #1 > caption [792.72ms]",
      " 2 pass",
    ].join("\n");
    expect(parseTestTimings(output)).toEqual([
      { name: "flow #1 > impale pick", ms: 45001.04 },
      { name: "flow #1 > HASE allocation persists", ms: 1296.18 },
      { name: "flow #1 > caption", ms: 792.72 },
    ]);
  });
});
