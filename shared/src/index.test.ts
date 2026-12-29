import { describe, expect, test } from "bun:test";
import {
  apply,
  applyWithReducer,
  err,
  ok,
  unwrap,
  CommandError,
  encode,
  decode,
  type ApplyCtx,
  type Batch,
  type Command,
  type LeafReducer,
  type PresenceState,
} from "./index";

const seed = (): PresenceState => ({
  participants: [
    { id: "1", name: "Pilot-1" },
    { id: "2", name: "Pilot-2" },
  ],
});

describe("apply: set_name", () => {
  test("renames the targeted participant and broadcasts presence", () => {
    const { state, events } = unwrap(apply(seed(), {
      type: "set_name",
      actorId: "1",
      name: "Sherman",
    }));
    expect(state.participants).toEqual([
      { id: "1", name: "Sherman" },
      { id: "2", name: "Pilot-2" },
    ]);
    expect(events).toEqual([{ type: "presence", participants: state.participants }]);
  });

  test("does not mutate the input state (purity)", () => {
    const before = seed();
    apply(before, { type: "set_name", actorId: "1", name: "Sherman" });
    expect(before.participants[0]!.name).toBe("Pilot-1");
  });

  test("inverse restores the prior name (round-trip)", () => {
    const s0 = seed();
    const fwd = unwrap(apply(s0, { type: "set_name", actorId: "1", name: "Sherman" }));
    const back = unwrap(apply(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("truncates to 40 chars; empty name keeps the prior name", () => {
    const long = "x".repeat(60);
    const r = unwrap(apply(seed(), { type: "set_name", actorId: "1", name: long }));
    expect(r.state.participants[0]!.name).toBe("x".repeat(40));

    const empty = unwrap(apply(seed(), { type: "set_name", actorId: "1", name: "" }));
    expect(empty.state.participants[0]!.name).toBe("Pilot-1");
  });

  test("rejects an unknown actor", () => {
    const r = apply(seed(), { type: "set_name", actorId: "999", name: "Nobody" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBeInstanceOf(CommandError);
  });
});

describe("apply: batch", () => {
  test("applies children in order, atomically", () => {
    const batch: Command = {
      type: "batch",
      commands: [
        { type: "set_name", actorId: "1", name: "Alpha" },
        { type: "set_name", actorId: "2", name: "Bravo" },
      ],
    };
    const { state, events } = unwrap(apply(seed(), batch));
    expect(state.participants).toEqual([
      { id: "1", name: "Alpha" },
      { id: "2", name: "Bravo" },
    ]);
    // One presence event per child.
    expect(events).toHaveLength(2);
  });

  test("inverse undoes the whole batch atomically (reversed child inverses)", () => {
    const s0 = seed();
    const batch: Command = {
      type: "batch",
      commands: [
        { type: "set_name", actorId: "1", name: "Alpha" },
        { type: "set_name", actorId: "2", name: "Bravo" },
      ],
    };
    const fwd = unwrap(apply(s0, batch));
    expect(fwd.inverse).toEqual({
      type: "batch",
      commands: [
        // Reversed: undo Bravo first, then Alpha.
        { type: "set_name", actorId: "2", name: "Pilot-2" },
        { type: "set_name", actorId: "1", name: "Pilot-1" },
      ],
    });
    const back = unwrap(apply(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("a failing child aborts the batch without committing partial state", () => {
    // The load-bearing invariant: the batch fold short-circuits on the first
    // child `err` and commits NOTHING — even though the first child (Alpha) would
    // have succeeded, the second child's rejection discards the whole accumulated
    // state. Atomicity is structural (the fold never returns the partial `ok`),
    // not a throw-unwind.
    const s0 = seed();
    const batch: Command = {
      type: "batch",
      commands: [
        { type: "set_name", actorId: "1", name: "Alpha" }, // would succeed
        { type: "set_name", actorId: "999", name: "Nobody" }, // rejects → aborts
      ],
    };
    const r = apply(s0, batch);
    // The batch returns the failing child's `err` as a value — no throw.
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBeInstanceOf(CommandError);
    // No partial commit: the first child's successful "Alpha" rename is discarded.
    // (The reducer is pure too, so the caller's input is untouched regardless.)
    expect(s0.participants[0]!.name).toBe("Pilot-1");
  });

  test("nested batches round-trip", () => {
    const s0 = seed();
    const batch: Command = {
      type: "batch",
      commands: [
        { type: "set_name", actorId: "1", name: "Alpha" },
        {
          type: "batch",
          commands: [{ type: "set_name", actorId: "2", name: "Bravo" }],
        },
      ],
    };
    const fwd = unwrap(apply(s0, batch));
    const back = unwrap(apply(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });
});

describe("apply: exhaustiveness", () => {
  test("an unknown command type is rejected as a CommandError, not a crash", () => {
    // Off-the-wire / malformed input: a `type` the union doesn't cover. Cast
    // through unknown since the type system would otherwise forbid constructing
    // it — the point is the runtime guard for data that bypasses the types.
    const bogus = { type: "frobnicate", actorId: "1" } as unknown as Command;
    const r = apply(seed(), bogus);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBeInstanceOf(CommandError);
  });
});

describe("commands are JSON-round-trippable", () => {
  test("a command message survives encode/decode unchanged", () => {
    const cmd: Command = {
      type: "batch",
      commands: [
        { type: "set_name", actorId: "1", name: "Alpha" },
        { type: "set_name", actorId: "2", name: "Bravo" },
      ],
    };
    const wire = encode({ type: "command", command: cmd });
    const round = decode<{ type: "command"; command: Command }>(wire);
    expect(round).toEqual({ type: "command", command: cmd });
  });
});

// ── Generic command bus exercised with a *second* state domain ───────────────
//
// The whole point of `applyWithReducer<State, Cmd, Event>` is that the same
// batch/inverse/undo machinery drives any domain — not just `PresenceState`.
// Here we stand up a tiny throwaway "counter" domain and prove the generic bus
// gives it atomic batches, reversed inverses, and ctx threading for free, with
// the domain only writing its leaf cases. A throwaway domain rather than a real
// one so this test never depends on a package that lives downstream.

type CounterState = {
  value: number;
}
type SetCounter = {
  type: "set_counter";
  value: number;
}
type CounterEvent = {
  type: "counter_changed";
  value: number;
}
type CounterCommand = SetCounter | Batch<CounterCommand>;

const counterReducer: LeafReducer<CounterState, CounterCommand, CounterEvent> = (
  state,
  command,
  _ctx,
) => {
  switch (command.type) {
    case "set_counter":
      return ok({
        state: { value: command.value },
        inverse: { type: "set_counter", value: state.value },
        events: [{ type: "counter_changed", value: command.value }],
      });
    default:
      return err(
        new CommandError(
          `unknown command type: ${(command as { type?: unknown }).type}`,
        ),
      );
  }
};

const applyCounter = (
  state: CounterState,
  command: CounterCommand,
  ctx?: ApplyCtx,
) => applyWithReducer({ reducer: counterReducer, state, command, ctx });

describe("generic bus: a second state domain", () => {
  test("the same machinery drives a non-Presence state type", () => {
    const r = unwrap(applyCounter({ value: 0 }, { type: "set_counter", value: 5 }));
    expect(r.state).toEqual({ value: 5 });
    expect(r.events).toEqual([{ type: "counter_changed", value: 5 }]);
  });

  test("inverse round-trips for the second domain", () => {
    const s0: CounterState = { value: 3 };
    const fwd = unwrap(applyCounter(s0, { type: "set_counter", value: 9 }));
    const back = unwrap(applyCounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("batch is generic: atomic apply + reversed inverses, written once", () => {
    const s0: CounterState = { value: 0 };
    const batch: CounterCommand = {
      type: "batch",
      commands: [
        { type: "set_counter", value: 1 },
        { type: "set_counter", value: 2 },
      ],
    };
    const fwd = unwrap(applyCounter(s0, batch));
    expect(fwd.state).toEqual({ value: 2 });
    // Reversed child inverses: undo the value:2 set first (→1), then value:1 (→0).
    expect(fwd.inverse).toEqual({
      type: "batch",
      commands: [
        { type: "set_counter", value: 1 },
        { type: "set_counter", value: 0 },
      ],
    });
    const back = unwrap(applyCounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("an unknown leaf in the second domain is rejected as a CommandError", () => {
    const bogus = { type: "nope" } as unknown as CounterCommand;
    const r = applyCounter({ value: 0 }, bogus);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBeInstanceOf(CommandError);
  });
});

// ── ctx threading ────────────────────────────────────────────────────────────
//
// The read-only `ctx` (carrying the compendium handle) must reach every reducer
// call — including each child of a batch — so reference-dependent rules can read
// authoritative data. We prove it threads through with a reducer that *reads*
// ctx, and that the session reducer ignores it (callers may omit it).

describe("ctx threading", () => {
  type CtxState = {
    seen: string[];
  }
  type CtxCommand = { type: "record" } | Batch<CtxCommand>;

  const ctxReducer: LeafReducer<CtxState, CtxCommand, never> = (
    state,
    command,
    ctx,
  ) => {
    if (command.type === "record") {
      // Read the compendium handle out of ctx and record what we saw.
      const tag = String((ctx.compendium as { tag?: unknown } | undefined)?.tag);
      return ok({
        state: { seen: [...state.seen, tag] },
        inverse: { type: "record" as const }, // inverse shape is irrelevant to this test
        events: [],
      });
    }
    return err(new CommandError("unknown"));
  };

  test("ctx reaches a leaf reducer", () => {
    const r = unwrap(
      applyWithReducer({
        reducer: ctxReducer,
        state: { seen: [] },
        command: { type: "record" },
        ctx: { compendium: { tag: "pack-A" } },
      }),
    );
    expect(r.state.seen).toEqual(["pack-A"]);
  });

  test("the same ctx threads into every child of a batch", () => {
    const r = unwrap(
      applyWithReducer({
        reducer: ctxReducer,
        state: { seen: [] },
        command: { type: "batch", commands: [{ type: "record" }, { type: "record" }] },
        ctx: { compendium: { tag: "pack-B" } },
      }),
    );
    expect(r.state.seen).toEqual(["pack-B", "pack-B"]);
  });

  test("ctx defaults to {} when omitted (compendium undefined)", () => {
    const r = unwrap(applyWithReducer({ reducer: ctxReducer, state: { seen: [] }, command: { type: "record" } }));
    expect(r.state.seen).toEqual(["undefined"]);
  });

  test("the session reducer accepts a ctx and ignores it (behavior unchanged)", () => {
    const seeded = seed();
    const withCtx = unwrap(apply(
      seeded,
      { type: "set_name", actorId: "1", name: "Sherman" },
      { compendium: { anything: true } },
    ));
    const without = unwrap(apply(seeded, {
      type: "set_name",
      actorId: "1",
      name: "Sherman",
    }));
    expect(withCtx.state).toEqual(without.state);
  });
});
