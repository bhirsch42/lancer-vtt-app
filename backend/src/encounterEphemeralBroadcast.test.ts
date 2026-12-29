/**
 * The shared Measure ruler's server leg (`measurement-tool` Phase 4): `broadcastMeasure` relays a
 * well-formed ruler to everyone but its sender, drops a malformed one, and a departed slot's
 * presence clear includes a `null` ruler. Pure over a recording context, like the module itself.
 */
import { describe, expect, test } from "bun:test";
import { broadcastMeasure, broadcastPresenceClear, type EphemeralBroadcastContext } from "./encounterEphemeralBroadcast";

function recorder() {
  const all: unknown[] = [];
  const except: { by: string; msg: unknown }[] = [];
  const ctx: EphemeralBroadcastContext = {
    sendAll: (raw) => void all.push(JSON.parse(raw)),
    sendAllExcept: (by, raw) => void except.push({ by, msg: JSON.parse(raw) }),
    logPrefix: () => "encounter test",
  };
  return { ctx, all, except };
}

describe("broadcastMeasure", () => {
  test("relays a ruler to everyone but the sender, stamped with the bound slot", () => {
    const { ctx, except, all } = recorder();
    broadcastMeasure(ctx, { from: { unit: "a" }, to: { cell: { grid: "square", x: 2, y: 3 } } }, "p1");
    broadcastMeasure(ctx, null, "p1");
    expect(all).toEqual([]);
    expect(except).toEqual([
      { by: "p1", msg: { type: "encounter_measure_event", measure: { from: { unit: "a" }, to: { cell: { grid: "square", x: 2, y: 3 } } }, by: "p1" } },
      { by: "p1", msg: { type: "encounter_measure_event", measure: null, by: "p1" } },
    ]);
  });

  test("drops a malformed end rather than relaying it, and strips extra fields", () => {
    const { ctx, except } = recorder();
    const bad = [
      { from: { unit: 7 }, to: { unit: "b" } },
      { from: { unit: "a" }, to: { cell: { grid: "square", x: 1.5, y: 2 } } },
      { from: { unit: "a" }, to: { cell: { grid: "square", x: Infinity, y: 2 } } },
      { from: { unit: "x".repeat(200) }, to: { unit: "b" } },
      { from: { unit: "a" } },
    ];
    for (const m of bad) broadcastMeasure(ctx, m as never, "p1");
    expect(except).toEqual([]);
    broadcastMeasure(ctx, { from: { unit: "a", junk: "y".repeat(10) } as never, to: { cell: { grid: "square", x: 1, y: 2, extra: 1 } } as never }, "p1");
    expect(except.at(-1)?.msg).toEqual({ type: "encounter_measure_event", measure: { from: { unit: "a" }, to: { cell: { grid: "square", x: 1, y: 2 } } }, by: "p1" });
  });
  test("keeps a unit end's pointed cell `at`, and drops a malformed one while keeping the unit", () => {
    const { ctx, except } = recorder();
    const at = { grid: "square", x: 4, y: 5 } as const;
    broadcastMeasure(ctx, { from: { unit: "a", at: { ...at, extra: 1 } as never }, to: { unit: "b", at: { grid: "square", x: 0.5, y: 1 } as never } }, "p1");
    expect(except.at(-1)?.msg).toEqual({ type: "encounter_measure_event", measure: { from: { unit: "a", at }, to: { unit: "b" } }, by: "p1" });
  });
});

describe("broadcastPresenceClear", () => {
  test("clears the departed slot's cursor, move preview and ruler for everyone", () => {
    const { ctx, all } = recorder();
    broadcastPresenceClear(ctx, "p1");
    expect(all).toEqual([
      { type: "encounter_cursor_event", at: null, by: "p1" },
      { type: "encounter_move_preview_event", preview: null, by: "p1" },
      { type: "encounter_measure_event", measure: null, by: "p1" },
    ]);
  });
});
