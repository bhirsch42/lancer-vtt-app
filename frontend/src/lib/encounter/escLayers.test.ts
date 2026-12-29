/**
 * The pure Esc layer model (`decisions/0189`): a table of (entries + one Esc → dismissed entry,
 * entries after). `useEscLayers` is a thin ref wrapper around exactly these functions.
 */
import { describe, expect, test } from "bun:test";
import { ESC_LAYERS, escLayerNumber, pressEsc, raiseEntry, registerEntry, unregisterEntry, type EscEntry, type EscLayer } from "./escLayers";

const noop = () => {};
const e = (layer: EscLayer, id: string): EscEntry => ({ layer, id, onDismiss: noop });
const ids = (entries: EscEntry[]) => entries.map((x) => x.id);

describe("the layers carry their 0189 numbers", () => {
  test("popover is 1, annotation is 6", () => {
    expect(ESC_LAYERS.map(escLayerNumber)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("one Esc dismisses the entry in the highest layer, whatever the registration order", () => {
  // Every ordered pair of layers, registered lower layer FIRST and then higher: the higher layer
  // still wins, so recency never orders entries across layers.
  const pairs = ESC_LAYERS.flatMap((hi, i) => ESC_LAYERS.slice(i + 1).map((lo) => [hi, lo] as const));
  test.each(pairs)("%s above %s", (hi, lo) => {
    for (const entries of [
      [e(lo, "lo"), e(hi, "hi")],
      [e(hi, "hi"), e(lo, "lo")],
    ]) {
      const { dismissed, entries: after } = pressEsc(entries);
      expect(dismissed?.id).toBe("hi");
      expect(ids(after)).toEqual(["lo"]);
    }
  });

  test("the empty registry dismisses nothing (the caller clears the selection floor)", () => {
    const entries: EscEntry[] = [];
    const { dismissed, entries: after } = pressEsc(entries);
    expect(dismissed).toBeNull();
    expect(after).toBe(entries);
  });

  test("the 0189 walk: armed, then a window, then an annotation, one per press", () => {
    let entries = [e("annotation", "stroke"), e("window", "units"), e("armed", "armed-action")];
    const walk: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      const r = pressEsc(entries);
      walk.push(r.dismissed?.id);
      entries = r.entries;
    }
    expect(walk).toEqual(["armed-action", "units", "stroke", undefined]);
  });
});

describe("recency orders entries within a layer", () => {
  test("the most recently registered window closes first", () => {
    const { dismissed } = pressEsc([e("window", "a"), e("window", "b")]);
    expect(dismissed?.id).toBe("b");
  });

  test("raising a window makes it the next to close", () => {
    const entries = raiseEntry([e("window", "a"), e("window", "b"), e("armed", "aim")], "a");
    expect(ids(entries)).toEqual(["b", "aim", "a"]);
    const first = pressEsc(entries);
    expect(first.dismissed?.id).toBe("aim");
    expect(pressEsc(first.entries).dismissed?.id).toBe("a");
  });

  test("raising cannot lift a window above a higher layer", () => {
    const entries = raiseEntry([e("armed", "aim"), e("window", "a")], "a");
    expect(pressEsc(entries).dismissed?.id).toBe("aim");
  });

  test("raising the last or an absent entry is a no-op (same reference)", () => {
    const entries = [e("window", "a"), e("window", "b")];
    expect(raiseEntry(entries, "b")).toBe(entries);
    expect(raiseEntry(entries, "ghost")).toBe(entries);
  });
});

describe("a press confined to one layer (the board's right-click)", () => {
  test("dismisses that layer's most recent entry and leaves the layers above it", () => {
    const { dismissed, entries } = pressEsc([e("popover", "term"), e("armed", "draw"), e("armed", "aim"), e("window", "units")], "armed");
    expect(dismissed?.id).toBe("aim");
    expect(ids(entries)).toEqual(["term", "draw", "units"]);
  });

  test("an empty layer dismisses nothing", () => {
    expect(pressEsc([e("window", "units")], "armed").dismissed).toBeNull();
  });
});

describe("standing entries (state held in refs)", () => {
  const standing = (layer: EscLayer, id: string, live: boolean): EscEntry => ({ layer, id, onDismiss: noop, live: () => live });

  test("a standing entry that is not live is passed by", () => {
    const { dismissed } = pressEsc([e("armed", "aim"), standing("gesture", "drag", false)]);
    expect(dismissed?.id).toBe("aim");
  });

  test("a live standing entry wins its layer and stays registered after dismissal", () => {
    const entries = [e("armed", "aim"), standing("gesture", "drag", true)];
    const { dismissed, entries: after } = pressEsc(entries);
    expect(dismissed?.id).toBe("drag");
    expect(after).toBe(entries);
  });

  test("with every entry idle, nothing is dismissed", () => {
    expect(pressEsc([standing("gesture", "drag", false)]).dismissed).toBeNull();
  });
});

describe("register and unregister", () => {
  test("a re-register keeps the entry's place and takes the new dismiss action", () => {
    const fresh = () => {};
    const entries = registerEntry([e("window", "a"), e("window", "b")], { layer: "window", id: "a", onDismiss: fresh });
    expect(ids(entries)).toEqual(["a", "b"]);
    expect(entries[0]?.onDismiss).toBe(fresh);
    expect(pressEsc(entries).dismissed?.id).toBe("b");
  });

  test("unregister drops an entry by id and is a no-op for an absent id", () => {
    const entries = [e("window", "a"), e("armed", "aim")];
    expect(ids(unregisterEntry(entries, "aim"))).toEqual(["a"]);
    expect(unregisterEntry(entries, "ghost")).toBe(entries);
  });
});
