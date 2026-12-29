/**
 * `usePostedRoll` (`railDice.ts`): a roll the app keeps posts a labelled, request-tagged `/roll`
 * card and resolves with that card's total. Pins the correlation: only this request's own card
 * (this slot, this tag) resolves it, so another slot's card, another label's and a same-label roll
 * from another request are ignored; a refused post resolves `null` at once.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import type { FeedEntry, RollFeedEntry } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import type { GameSession } from "../../../lib/game/useGameSession";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { GameSessionContext } = await import("../../../lib/game/GameSessionProvider");
const { usePostedRoll } = await import("./railDice");

const ME = "alice";

function card({ id, total, label, author = ME }: { id: string; total: number; label?: string; author?: string }): RollFeedEntry {
  return { kind: "roll", id, authorSlotId: author, ts: 0, notation: "1d6+2", groups: [], total, ...(label ? { label } : {}) };
}

let container: HTMLDivElement;
let root: Root;
let posted: string[];
let accept: boolean;
let roll: ReturnType<typeof usePostedRoll>;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  posted = [];
  accept = true;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function Probe() {
  roll = usePostedRoll();
  return null;
}
function render(feed: FeedEntry[]) {
  const session = {
    actorId: ME,
    feed,
    postChat: (text: string) => {
      posted.push(text);
      return accept;
    },
  } as Partial<GameSession> as GameSession;
  act(() => root.render(<GameSessionContext.Provider value={session}><Probe /></GameSessionContext.Provider>));
}

/** The label the n-th post asked the server to carry (after `# `). */
const postedLabel = (n: number) => posted[n]!.slice(posted[n]!.indexOf(" # ") + 3);

test("resolves with this request's own card: another slot's, another label's and an untagged one are ignored", async () => {
  render([]);
  const p = roll("1d6+2", "PROTOTYPE LIMITED · EVEREST");
  expect(posted[0]).toMatch(/^\/roll 1d6\+2 # PROTOTYPE LIMITED · EVEREST · [0-9A-Z]{4}$/);
  const mine = postedLabel(0);
  let total: number | null | undefined;
  void p.then((t) => (total = t));
  const noise = [
    card({ id: "bob", total: 8, label: mine, author: "bob" }),
    card({ id: "agi", total: 6, label: "AGILITY" }),
    card({ id: "bare", total: 5, label: "PROTOTYPE LIMITED · EVEREST" }),
  ];
  render(noise);
  await Promise.resolve();
  expect(total).toBeUndefined();
  render([...noise, card({ id: "mine", total: 7, label: mine })]);
  expect(await p).toBe(7);
});

test("two rolls under one label each take their own card, whatever order the cards land in", async () => {
  render([]);
  const first = roll("1d6+2", "PROTOTYPE LIMITED · EVEREST");
  const second = roll("1d6+2", "PROTOTYPE LIMITED · EVEREST");
  expect(postedLabel(0)).not.toBe(postedLabel(1));
  render([card({ id: "b", total: 8, label: postedLabel(1) }), card({ id: "a", total: 4, label: postedLabel(0) })]);
  expect(await first).toBe(4);
  expect(await second).toBe(8);
});

test("a long label is cut so the tag survives the server's cap", async () => {
  render([]);
  const p = roll("2d6", "  PROTOTYPE LIMITED · A VERY LONG MECH NAME INDEED OVER FORTY  ");
  const kept = postedLabel(0);
  expect(kept.length).toBeLessThanOrEqual(40);
  expect(kept).toMatch(/^PROTOTYPE LIMITED · A VERY .* · [0-9A-Z]{4}$/);
  render([card({ id: "mine", total: 9, label: kept })]);
  expect(await p).toBe(9);
});

test("a refused post resolves null without waiting", async () => {
  accept = false;
  render([]);
  expect(await roll("1d6+2", "X")).toBeNull();
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
