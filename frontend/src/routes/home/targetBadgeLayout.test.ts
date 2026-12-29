/**
 * Unit coverage for the mini-forecast badge placement (`projects/target-mini-forecasts.md` 1.3): a
 * badge never overlaps a token, a drawn name label, a token decoration, another badge, or the tip of
 * its own target's pulsing ring. The name labels are solved first by the real `solveLabelLayout`,
 * as the board does.
 */
import { describe, expect, test } from "bun:test";
import { solveLabelLayout, type LabelItem, type Rect } from "./labelLayout";
import { badgeRect, placeTargetBadges, targetRingOverhang, type TargetBadgeItem } from "./targetBadgeLayout";

const CELL = 40;
const LABEL = { w: 60, h: 16 };
const BADGE = { w: 84, h: 15 };

function tokenAt(col: number, row: number, size = 1): Rect {
  return { x: col * CELL, y: row * CELL, w: size * CELL, h: size * CELL };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** The board's two-pass solve: names first, then badges against the names. */
function board(tokens: Record<string, Rect>, targets: string[], obstacles: Rect[] = []) {
  const labelItems: LabelItem[] = Object.entries(tokens).map(([id, token]) => ({ id, token, label: LABEL, footprintCells: token.w / CELL }));
  const names = solveLabelLayout(labelItems, obstacles);
  const labels: Rect[] = [];
  for (const it of labelItems) {
    const p = names.get(it.id)!;
    if (p.where !== "hidden") labels.push({ x: it.token.x + p.dx, y: it.token.y + p.dy, w: LABEL.w, h: LABEL.h });
  }
  const badges: TargetBadgeItem[] = targets.map((id) => ({ id, token: tokens[id]!, badge: BADGE }));
  const placed = placeTargetBadges({ badges, tokens: Object.values(tokens), labels, obstacles });
  const rects = new Map<string, Rect>();
  for (const b of badges) {
    const p = placed.get(b.id)!;
    if (p.where !== "hidden") rects.set(b.id, badgeRect(b.token, b.badge, p));
  }
  return { placed, rects, labels };
}

/** Every drawn badge avoids every token, label, obstacle, other badge and its own ring. */
function expectClear(tokens: Record<string, Rect>, out: ReturnType<typeof board>, obstacles: Rect[] = []) {
  const all = [...out.rects];
  for (const [id, r] of all) {
    for (const t of Object.values(tokens)) expect(overlaps(r, t)).toBe(false);
    for (const l of out.labels) expect(overlaps(r, l)).toBe(false);
    for (const o of obstacles) expect(overlaps(r, o)).toBe(false);
    for (const [other, r2] of all) if (other !== id) expect(overlaps(r, r2)).toBe(false);
    const t = tokens[id]!;
    const pad = targetRingOverhang(t.w);
    expect(overlaps(r, { x: t.x - pad, y: t.y - pad, w: t.w + pad * 2, h: t.h + pad * 2 })).toBe(false);
  }
}

describe("placeTargetBadges", () => {
  test("a lone target: the name keeps the south slot, the badge takes the north, clear of the ring", () => {
    const tokens = { h: tokenAt(5, 5) };
    const out = board(tokens, ["h"]);
    const p = out.placed.get("h")!;
    expect(p.where).not.toBe("hidden");
    const r = out.rects.get("h")!;
    // Above the token, centred on it.
    expect(r.y + r.h).toBeLessThanOrEqual(tokens.h.y - targetRingOverhang(CELL));
    expect(r.x + r.w / 2).toBeCloseTo(tokens.h.x + CELL / 2);
    expectClear(tokens, out);
  });

  test("three adjacent targets and the attacker: every badge is placed and nothing overlaps", () => {
    const tokens = { a: tokenAt(2, 6), h1: tokenAt(6, 5), h2: tokenAt(7, 5), h3: tokenAt(6, 6) };
    const out = board(tokens, ["h1", "h2", "h3"]);
    for (const id of ["h1", "h2", "h3"]) expect(out.placed.get(id)!.where).not.toBe("hidden");
    expectClear(tokens, out);
  });

  test("a size-3 target: the badge clears its footprint and its larger ring", () => {
    const tokens = { big: tokenAt(4, 4, 3), a: tokenAt(0, 0) };
    const out = board(tokens, ["big"]);
    expect(out.placed.get("big")!.where).not.toBe("hidden");
    expectClear(tokens, out);
  });

  test("a token decoration above the target pushes the badge elsewhere", () => {
    const tokens = { h: tokenAt(5, 5) };
    const free = board(tokens, ["h"]).rects.get("h")!;
    // A decoration exactly where the badge would go.
    const deco = { ...free };
    const out = board(tokens, ["h"], [deco]);
    expect(out.placed.get("h")!.where).not.toBe("hidden");
    expect(overlaps(out.rects.get("h")!, deco)).toBe(false);
    expectClear(tokens, out, [deco]);
  });

  test("boxed in on every side: the badge is hidden, never drawn over something", () => {
    const tokens: Record<string, Rect> = {};
    for (let x = 0; x < 9; x++) for (let y = 0; y < 9; y++) tokens[`t${x}${y}`] = tokenAt(x, y);
    const out = board(tokens, ["t44"]);
    expect(out.placed.get("t44")!.where).toBe("hidden");
    expect(out.rects.size).toBe(0);
  });

  test("a settled badge keeps its candidate when fed back", () => {
    const tokens = { h: tokenAt(5, 5), n: tokenAt(9, 9) };
    const first = board(tokens, ["h"]).placed.get("h")!;
    const again = placeTargetBadges({ badges: [{ id: "h", token: tokens.h, badge: BADGE, prevSlot: first.slot! }], tokens: Object.values(tokens), labels: [] });
    expect(again.get("h")!.slot).toBe(first.slot);
  });
});
