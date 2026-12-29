import { describe, expect, test } from "bun:test";
import { resolveSfxTarget, type SfxCandidate } from "./uiFeedback";

/**
 * A DOM-free {@link SfxCandidate} fake — the repo ships no jsdom, so we test
 * {@link resolveSfxTarget}'s decision logic (disabled / opt-out / precedence), not the browser's
 * `closest` tree-walk. `closest` answers from a per-selector map (`"self"` returns this node)
 * and attributes from a record.
 */
function fakeNode(opts: {
  closest?: Record<string, SfxCandidate | "self" | null>;
  attrs?: Record<string, string>;
}): SfxCandidate {
  const self: SfxCandidate = {
    closest(selectors) {
      const hit = opts.closest?.[selectors];
      return hit === "self" ? self : (hit ?? null);
    },
    hasAttribute: (name) => opts.attrs !== undefined && name in opts.attrs,
    getAttribute: (name) => opts.attrs?.[name] ?? null,
  };
  return self;
}

const BUTTON = 'button, [role="button"]';
const OPT_OUT = "[data-no-sfx]";

describe("resolveSfxTarget", () => {
  test("a plain enabled button plays sfx (e.g. a window's ✕ close, outside any opt-out)", () => {
    const btn = fakeNode({ closest: { [BUTTON]: "self" } });
    expect(resolveSfxTarget(btn)).toBe(btn);
  });

  test("a non-button target plays no sfx (e.g. bare window drag-bar chrome)", () => {
    expect(resolveSfxTarget(fakeNode({ closest: { [BUTTON]: null } }))).toBeNull();
  });

  test("a button with the `disabled` attribute plays no sfx", () => {
    const btn = fakeNode({ closest: { [BUTTON]: "self" }, attrs: { disabled: "" } });
    expect(resolveSfxTarget(btn)).toBeNull();
  });

  test('a button with `aria-disabled="true"` plays no sfx', () => {
    const btn = fakeNode({ closest: { [BUTTON]: "self" }, attrs: { "aria-disabled": "true" } });
    expect(resolveSfxTarget(btn)).toBeNull();
  });

  test('a button with `aria-disabled="false"` still plays sfx', () => {
    const btn = fakeNode({ closest: { [BUTTON]: "self" }, attrs: { "aria-disabled": "false" } });
    expect(resolveSfxTarget(btn)).toBe(btn);
  });

  test("a `data-no-sfx` opt-out silences even a button nested inside it (general escape hatch)", () => {
    const region = fakeNode({});
    const btn = fakeNode({ closest: { [OPT_OUT]: region, [BUTTON]: "self" } });
    expect(resolveSfxTarget(btn)).toBeNull();
  });
});
