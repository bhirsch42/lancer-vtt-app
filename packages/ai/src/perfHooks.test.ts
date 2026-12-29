import { afterEach, describe, expect, test } from "bun:test";
import { perfHooks, resetPerfHooks, timePlanning, timeReferee } from "./perfHooks";

afterEach(() => {
  perfHooks.enabled = false;
  resetPerfHooks();
});

describe("perfHooks — opt-in, zero-cost-when-disabled accumulator (Phase 2.5 benchmark diagnostic)", () => {
  test("disabled (the default): timePlanning still returns fn()'s result but records nothing", () => {
    expect(perfHooks.enabled).toBe(false);
    const result = timePlanning(() => 42);
    expect(result).toBe(42);
    expect(perfHooks.planningCalls).toBe(0);
    expect(perfHooks.planningNs).toBe(0);
  });

  test("enabled: timePlanning records a call and a non-negative duration, still returning fn()'s result", () => {
    perfHooks.enabled = true;
    const result = timePlanning(() => "value");
    expect(result).toBe("value");
    expect(perfHooks.planningCalls).toBe(1);
    expect(perfHooks.planningNs).toBeGreaterThanOrEqual(0);

    timePlanning(() => undefined);
    expect(perfHooks.planningCalls).toBe(2);
  });

  test("resetPerfHooks zeroes the counters without touching enabled", () => {
    perfHooks.enabled = true;
    timePlanning(() => 1);
    expect(perfHooks.planningCalls).toBe(1);
    resetPerfHooks();
    expect(perfHooks.planningCalls).toBe(0);
    expect(perfHooks.planningNs).toBe(0);
    expect(perfHooks.enabled).toBe(true);
  });

  test("timeReferee is the same disabled/enabled shape as timePlanning, in its own bucket", () => {
    expect(timeReferee(() => "off")).toBe("off");
    expect(perfHooks.refereeCalls).toBe(0);

    perfHooks.enabled = true;
    expect(timeReferee(() => "on")).toBe("on");
    expect(perfHooks.refereeCalls).toBe(1);
    expect(perfHooks.refereeNs).toBeGreaterThanOrEqual(0);
    // The two buckets stay independent — timing one never touches the other.
    expect(perfHooks.planningCalls).toBe(0);
  });
});
