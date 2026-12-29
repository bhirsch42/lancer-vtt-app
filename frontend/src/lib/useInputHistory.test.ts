/**
 * Pure-transform proof for `useInputHistory`. No React/DOM
 * rendering is involved — this codebase's established convention for a keydown-driven handler
 * is to test the pure transform the handler drives directly (see `compendiumData.test.ts`'s
 * `moveFocus` / "Models the handler" tests for `CompendiumWindow`'s ArrowUp/ArrowDown roving
 * focus). `pushEntry`/`navigateUp`/`navigateDown` are exactly that transform for terminal-style
 * chat history recall; the hook itself is just a `useRef` wrapper with nothing else to prove.
 */
import { describe, expect, test } from "bun:test";
import { EMPTY_INPUT_HISTORY, navigateDown, navigateUp, pushEntry, type InputHistoryState } from "./useInputHistory";

describe("pushEntry", () => {
  test("a blank/whitespace-only send is skipped (nothing worth recalling)", () => {
    expect(pushEntry(EMPTY_INPUT_HISTORY, "")).toEqual(EMPTY_INPUT_HISTORY);
    expect(pushEntry(EMPTY_INPUT_HISTORY, "   ")).toEqual(EMPTY_INPUT_HISTORY);
  });

  test("a normal send is appended, trimmed", () => {
    const s1 = pushEntry(EMPTY_INPUT_HISTORY, "hello");
    expect(s1.entries).toEqual(["hello"]);
    const s2 = pushEntry(s1, "  /roll 2d6  ");
    expect(s2.entries).toEqual(["hello", "/roll 2d6"]);
  });

  test("an immediate repeat is deduped (sending the same text twice doesn't grow history)", () => {
    const s1 = pushEntry(EMPTY_INPUT_HISTORY, "/roll 2d6");
    const s2 = pushEntry(s1, "/roll 2d6");
    expect(s2.entries).toEqual(["/roll 2d6"]);
  });

  test("a repeat is only deduped if IMMEDIATE — the same text again after something else re-appends", () => {
    let s = pushEntry(EMPTY_INPUT_HISTORY, "hello");
    s = pushEntry(s, "world");
    s = pushEntry(s, "hello");
    expect(s.entries).toEqual(["hello", "world", "hello"]);
  });

  test("a push always cancels an in-progress recall (index → null, stash cleared)", () => {
    const mid: InputHistoryState = { entries: ["a", "b"], index: 1, stashedDraft: "in progress" };
    const next = pushEntry(mid, "c");
    expect(next).toEqual({ entries: ["a", "b", "c"], index: null, stashedDraft: "" });
  });
});

describe("navigateUp / navigateDown", () => {
  test("Up on empty history is a no-op (returns the draft unchanged)", () => {
    const { state, draft } = navigateUp(EMPTY_INPUT_HISTORY, "still typing");
    expect(state).toEqual(EMPTY_INPUT_HISTORY);
    expect(draft).toBe("still typing");
  });

  test("Down while not navigating is a no-op (returns the draft unchanged)", () => {
    const { state, draft } = navigateDown(EMPTY_INPUT_HISTORY, "still typing");
    expect(state).toEqual(EMPTY_INPUT_HISTORY);
    expect(draft).toBe("still typing");
  });

  test("first Up stashes the current draft and recalls the newest entry", () => {
    let s = pushEntry(EMPTY_INPUT_HISTORY, "hello");
    s = pushEntry(s, "/roll 2d6");
    const r = navigateUp(s, "not yet sent");
    expect(r.draft).toBe("/roll 2d6");
    expect(r.state.index).toBe(0);
    expect(r.state.stashedDraft).toBe("not yet sent");
  });

  test("a second Up steps one further into the past", () => {
    let s = pushEntry(EMPTY_INPUT_HISTORY, "hello");
    s = pushEntry(s, "/roll 2d6");
    let r = navigateUp(s, "draft");
    r = navigateUp(r.state, "draft");
    expect(r.draft).toBe("hello");
    expect(r.state.index).toBe(1);
  });

  test("Up clamps at the oldest entry (no wrap)", () => {
    let s = pushEntry(EMPTY_INPUT_HISTORY, "only one");
    let r = navigateUp(s, "draft");
    r = navigateUp(r.state, "draft");
    r = navigateUp(r.state, "draft");
    expect(r.draft).toBe("only one");
    expect(r.state.index).toBe(0);
  });

  test("Down walks back toward the present, restoring the stashed draft past the newest entry", () => {
    let s = pushEntry(EMPTY_INPUT_HISTORY, "hello");
    s = pushEntry(s, "/roll 2d6");
    const up1 = navigateUp(s, "in progress");
    const up2 = navigateUp(up1.state, "in progress");
    expect(up2.draft).toBe("hello");
    const down1 = navigateDown(up2.state, up2.draft);
    expect(down1.draft).toBe("/roll 2d6");
    expect(down1.state.index).toBe(0);
    const down2 = navigateDown(down1.state, down1.draft);
    expect(down2.draft).toBe("in progress");
    expect(down2.state.index).toBeNull();
  });

  test("draft-stash round trip: Up then immediately Down restores the exact in-progress draft untouched", () => {
    const s = pushEntry(EMPTY_INPUT_HISTORY, "hello");
    const up = navigateUp(s, "half-typed comman");
    const down = navigateDown(up.state, up.draft);
    expect(down.draft).toBe("half-typed comman");
    expect(down.state).toEqual({ entries: ["hello"], index: null, stashedDraft: "" });
  });
});

/**
 * The full modeled flow: send two messages, Up recalls
 * newest then older, Down walks back to the stashed draft, and sending after a recall works
 * (including the recalled text re-populating history without double-counting the immediate
 * repeat). Models exactly the keydown sequence `CommsApp.tsx`'s `onKeyDown` drives.
 */
describe("full flow — send, recall, send-after-recall (models CommsApp's onSubmit + onKeyDown wiring)", () => {
  test("send two, Up/Up/Down/Down round-trips, then send-after-recall", () => {
    let history = EMPTY_INPUT_HISTORY;
    let draft = "";

    // Send #1
    history = pushEntry(history, "hello");
    draft = "";

    // Send #2
    history = pushEntry(history, "/roll 2d6");
    draft = "";

    // Player starts typing a third message, then changes their mind and recalls instead.
    draft = "half-typed";

    // Up — recalls the newest entry, stashing "half-typed".
    let r = navigateUp(history, draft);
    history = r.state;
    draft = r.draft;
    expect(draft).toBe("/roll 2d6");

    // Up again — recalls the older entry.
    r = navigateUp(history, draft);
    history = r.state;
    draft = r.draft;
    expect(draft).toBe("hello");

    // Down — walks back toward the present.
    r = navigateDown(history, draft);
    history = r.state;
    draft = r.draft;
    expect(draft).toBe("/roll 2d6");

    // Down again — past the newest entry, restores the stashed in-progress draft.
    r = navigateDown(history, draft);
    history = r.state;
    draft = r.draft;
    expect(draft).toBe("half-typed");
    expect(history.index).toBeNull();

    // Player instead recalls and resends the roll command verbatim (the motivating `/roll 2d6` case).
    r = navigateUp(history, draft);
    history = r.state;
    draft = r.draft;
    expect(draft).toBe("/roll 2d6");

    // Send-after-recall: pushing the recalled text again is an immediate repeat of the history's
    // last entry — dedupes rather than double-appending — and clears navigation.
    history = pushEntry(history, draft);
    draft = "";
    expect(history.entries).toEqual(["hello", "/roll 2d6"]);
    expect(history.index).toBeNull();

    // History still recalls correctly after that round trip.
    r = navigateUp(history, draft);
    expect(r.draft).toBe("/roll 2d6");
  });
});
