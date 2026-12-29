/**
 * `groupShots` (`comms-attack-reaction-cards` 3.3): which feed entries render under one multi-shot
 * header. The key is the recorded `about.shot`, never adjacency alone; system entries between two
 * shots (a Brace outcome line, another unit's Overwatch card) render after the group; anything
 * player-authored ends it. `AttackCard.render.test.tsx` renders the result.
 */
import { describe, expect, test } from "bun:test";
import type { FeedEntry, SystemFeedEntry } from "@lancer-vtt/shared";
import { groupShots, type FeedItem } from "./commsShotGroups";

let seq = 0;
type Shot = { action: "barrage" | "skirmish"; index: number };
function res(actor: string, shot?: Shot): SystemFeedEntry {
  seq += 1;
  return { kind: "system", event: "resolution", id: `r${seq}`, authorSlotId: "", ts: seq, text: "", resolution: { steps: [], names: {}, id: `x${seq}`, about: { actor, ...(shot ? { shot } : {}) } } };
}
function decision(): SystemFeedEntry {
  seq += 1;
  return { kind: "system", event: "decision", id: `d${seq}`, authorSlotId: "", ts: seq, text: "Assault · Brace: Brace" };
}
function chat(): FeedEntry {
  seq += 1;
  return { kind: "chat", id: `c${seq}`, authorSlotId: "p1", ts: seq, text: "nice" };
}
const B = (index: number): Shot => ({ action: "barrage", index });

/** Each item as ids: a lone entry is its id, a group is its shot ids. */
const shape = (items: FeedItem[]) => items.map((i) => (i.kind === "entry" ? i.entry.id : i.shots.map((s) => s.id)));

describe("groupShots", () => {
  test("a Brace outcome line between shots 1 and 2 renders after the intact group", () => {
    const s1 = res("cara", B(1)), d = decision(), s2 = res("cara", B(2));
    expect(shape(groupShots([s1, d, s2]))).toEqual([[s1.id, s2.id], d.id]);
  });

  test("another unit's Overwatch card between shots also follows the group, in its own order", () => {
    const s1 = res("cara", B(1)), d = decision(), ow = res("asl"), s2 = res("cara", B(2));
    expect(shape(groupShots([s1, d, ow, s2]))).toEqual([[s1.id, s2.id], d.id, ow.id]);
  });

  test("system entries after the LAST shot are not moved", () => {
    const s1 = res("cara", B(1)), s2 = res("cara", B(2)), d = decision(), next = res("asl");
    expect(shape(groupShots([s1, s2, d, next]))).toEqual([[s1.id, s2.id], d.id, next.id]);
  });

  test("a Skirmish with its Auxiliary rider groups the same way", () => {
    const s1 = res("cara", { action: "skirmish", index: 1 }), s2 = res("cara", { action: "skirmish", index: 2 });
    expect(shape(groupShots([s1, s2]))).toEqual([[s1.id, s2.id]]);
  });

  test("the key is actor + action + the next index: another actor's shot, another action, or a skipped index does not join", () => {
    const a1 = res("cara", B(1)), other = res("asl", B(2));
    expect(shape(groupShots([a1, other]))).toEqual([a1.id, other.id]);
    const b1 = res("cara", B(1)), sk = res("cara", { action: "skirmish", index: 2 });
    expect(shape(groupShots([b1, sk]))).toEqual([b1.id, sk.id]);
    const c1 = res("cara", B(1)), c3 = res("cara", B(3));
    expect(shape(groupShots([c1, c3]))).toEqual([c1.id, c3.id]);
  });

  test("two Barrages back to back are two groups (index 1 opens a new one)", () => {
    const a1 = res("cara", B(1)), a2 = res("cara", B(2)), b1 = res("cara", B(1)), b2 = res("cara", B(2));
    expect(shape(groupShots([a1, a2, b1, b2]))).toEqual([[a1.id, a2.id], [b1.id, b2.id]]);
  });

  test("a chat line between shots ends the group rather than being moved", () => {
    const s1 = res("cara", B(1)), c = chat(), s2 = res("cara", B(2));
    expect(shape(groupShots([s1, c, s2]))).toEqual([s1.id, c.id, s2.id]);
  });

  test("entries without `about.shot` render alone; a lone opener is a plain entry", () => {
    const old1 = res("cara"), old2 = res("cara"), lone = res("cara", B(1));
    expect(shape(groupShots([old1, old2, lone]))).toEqual([old1.id, old2.id, lone.id]);
  });
});
